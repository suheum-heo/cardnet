package main

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"strconv"
	"time"

	"github.com/segmentio/kafka-go"
)

// Partition zero has one ordered cursor in PostgreSQL. The durable cursor,
// event receipts, and downstream status totals commit atomically.
const consumeSQL = `
with incoming as materialized (
 select * from jsonb_to_recordset($1::jsonb) as v(id bigint, fingerprint text, status text, cents bigint)
), accepted as materialized (
 select i.* from incoming i join events e on e.id=i.id
 where sha256(convert_to(e.body,'UTF8'))=decode(i.fingerprint,'hex')
), fresh as (
 insert into consumer_inbox(event_id) select id from accepted
 on conflict do nothing returning event_id
), effects as (
 insert into status_totals(status,event_count,usd_cents)
 select status,count(*),sum(cents) from fresh
 join (select distinct id,status,cents from accepted) a on a.id=fresh.event_id
 group by status
 on conflict(status) do update set
 event_count=status_totals.event_count+excluded.event_count,
 usd_cents=status_totals.usd_cents+excluded.usd_cents
)
update consumer_cursor set next_offset=$2,
 duplicates=duplicates+$3-(select count(*) from fresh)
where partition_id=0 and next_offset=$4
and (select count(*) from accepted)=$3
returning next_offset`

type incomingEvent struct {
	ID          int64  `json:"id"`
	Fingerprint string `json:"fingerprint"`
	Status      string `json:"status"`
	Cents       int64  `json:"cents"`
}

func applyDeliveries(ctx context.Context, conn *sql.DB, batch []kafka.Message) error {
	if len(batch) == 0 {
		return nil
	}
	offset := batch[0].Offset
	values := make([]incomingEvent, len(batch))
	for i, m := range batch {
		id, e := strconv.ParseInt(string(m.Key), 10, 64)
		if e != nil || id < 1 || m.Partition != 0 || m.Offset != offset+int64(i) {
			return fmt.Errorf("unexpected key or gap at offset %d", m.Offset)
		}
		var p struct {
			Status string
			USD    int64
		}
		if e = json.Unmarshal(m.Value, &p); e != nil {
			return e
		}
		hash := sha256.Sum256(m.Value)
		values[i] = incomingEvent{id, hex.EncodeToString(hash[:]), p.Status, p.USD}
	}
	tx, err := conn.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	var next int64
	err = tx.QueryRowContext(ctx, consumeSQL, encode(values), offset+int64(len(values)), len(values), offset).Scan(&next)
	if err == sql.ErrNoRows {
		return errors.New("cursor changed or message does not match a committed event")
	}
	if err != nil {
		return err
	}
	return tx.Commit()
}

func consumeFromCursor() error {
	var offset int64
	if err := db.QueryRow("select next_offset from consumer_cursor where partition_id=0").Scan(&offset); err != nil {
		return err
	}
	reader := kafka.NewReader(kafka.ReaderConfig{Brokers: brokers(), Topic: "payments", Partition: 0, MaxBytes: 4 << 20, MaxWait: 100 * time.Millisecond, ReadLagInterval: -1})
	defer reader.Close()
	if err := reader.SetOffset(offset); err != nil {
		return err
	}
	for {
		first, err := reader.FetchMessage(context.Background())
		if err != nil {
			return err
		}
		if first.Offset != offset {
			return fmt.Errorf("expected Kafka offset %d, received %d", offset, first.Offset)
		}
		batch := []kafka.Message{first}
		ctx, cancel := context.WithTimeout(context.Background(), 100*time.Millisecond)
		for len(batch) < 512 {
			m, e := reader.FetchMessage(ctx)
			if errors.Is(e, context.DeadlineExceeded) {
				break
			}
			if e != nil {
				cancel()
				return e
			}
			batch = append(batch, m)
		}
		cancel()
		commit, stop := context.WithTimeout(context.Background(), 10*time.Second)
		err = applyDeliveries(commit, db, batch)
		stop()
		if err != nil {
			return err
		}
		offset += int64(len(batch))
	}
}
func consume() {
	for {
		if err := consumeFromCursor(); err != nil {
			log.Print("consumer restarting at persisted cursor: ", err)
		}
		time.Sleep(time.Second)
	}
}
