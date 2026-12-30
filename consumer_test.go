package main

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"os"
	"strconv"
	"testing"
	"time"

	"github.com/segmentio/kafka-go"
)

// Publish duplicates through the actual topic on an idle lab. Verify that
// offsets advance but neither the inbox size nor any monetary total changes.
func TestDuplicateDelivery(t *testing.T) {
	if os.Getenv("REPLAY_LAB") != "yes" {
		t.Skip("requires idle HA lab")
	}
	conn, err := sql.Open("postgres", "postgres://postgres@db/postgres?sslmode=disable")
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
	defer cancel()
	var first, dupes int64
	var totals string
	get := func() (int64, int64, string) {
		var a, b int64
		var c string
		if e := conn.QueryRowContext(ctx, `select next_offset,duplicates,
 (select json_agg(s order by status)::text from status_totals s)
 from consumer_cursor where partition_id=0`).Scan(&a, &b, &c); e != nil {
			t.Fatal(e)
		}
		return a, b, c
	}
	first, dupes, totals = get()
	var messages []kafka.Message
	rows, err := conn.QueryContext(ctx, "select e.id,e.body from events e join consumer_inbox i on i.event_id=e.id order by e.id desc limit 64")
	if err != nil {
		t.Fatal(err)
	}
	for rows.Next() {
		var id int64
		var value []byte
		if err = rows.Scan(&id, &value); err != nil {
			t.Fatal(err)
		}
		messages = append(messages, kafka.Message{Key: []byte(strconv.FormatInt(id, 10)), Value: value})
	}
	if err = rows.Err(); err != nil {
		t.Fatal(err)
	}
	rows.Close()
	if len(messages) != 64 {
		t.Fatal("need 64 processed events")
	}
	// A conflicting payload must not move the cursor.
	bad := messages[0]
	bad.Value = []byte(`{"Status":"Refunded","USD":1}`)
	bad.Offset = first
	if err = applyDeliveries(ctx, conn, []kafka.Message{bad}); err == nil {
		t.Fatal("inconsistent replay accepted")
	}
	if x, _, _ := get(); x != first {
		t.Fatal("advanced past invalid event")
	}
	w := kafka.Writer{Addr: kafka.TCP(brokers()...), Topic: "payments", RequiredAcks: kafka.RequireAll, BatchTimeout: time.Millisecond}
	defer w.Close()
	if err = w.WriteMessages(ctx, append(messages, messages...)...); err != nil {
		t.Fatal(err)
	}
	for ctx.Err() == nil {
		next, duplicates, after := get()
		if next >= first+128 {
			if after != totals || duplicates-dupes != next-first {
				t.Fatal("duplicate changed an effect or counter")
			}
			t.Logf("Rejected conflicting payload, skipped %d replays, status counts and amounts unchanged", duplicates-dupes)
			return
		}
		time.Sleep(200 * time.Millisecond)
	}
	t.Fatal(ctx.Err())
}

func TestConcurrentPayments(t *testing.T) {
	if os.Getenv("REPLAY_LAB") != "yes" {
		t.Skip("requires idle HA lab")
	}
	var err error
	db, err = sql.Open("postgres", "postgres://postgres@db/postgres?sslmode=disable")
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	go writeLoop()
	key := fmt.Sprintf("race-%d", time.Now().UnixNano())
	auth := Request{Action: "Authorize", Card: "4242", Amount: 300000, Currency: "USD"}
	race := func(r Request, prefix string, unique bool) []answer {
		ch := make(chan answer, 20)
		for i := 0; i < 20; i++ {
			go func(i int) {
				k := prefix
				if unique {
					k += strconv.Itoa(i)
				}
				b, e := process(context.Background(), r, k, time.Now())
				ch <- answer{b, e}
			}(i)
		}
		out := make([]answer, 20)
		for i := range out {
			out[i] = <-ch
		}
		return out
	}
	copies := race(auth, key, false)
	for _, a := range copies {
		if a.err != nil || a.body != copies[0].body {
			t.Fatal("duplicate results", a)
		}
	}
	var id struct{ ID, Status string }
	if err = json.Unmarshal([]byte(copies[0].body), &id); err != nil || id.Status != "Authorized" {
		t.Fatal(id, err)
	}
	release := Request{Action: "Reverse", ID: id.ID}
	wins := 0
	for _, a := range race(release, key+"r", true) {
		if a.err == nil {
			wins++
		} else if a.err == unavailable {
			t.Fatal(a.err)
		}
	}
	if wins != 1 {
		t.Fatal("wrong reversal count", wins)
	}
	if b, e := process(context.Background(), auth, key, time.Now()); e != nil || b != copies[0].body {
		t.Fatal("stale replay", e)
	}
	auth.Amount++
	if _, e := process(context.Background(), auth, key, time.Now()); e == nil || e == unavailable {
		t.Fatal("key conflict", e)
	}
	wins = 0
	for _, a := range race(auth, key+"c", true) {
		if a.err != nil {
			t.Fatal(a.err)
		}
		if err = json.Unmarshal([]byte(a.body), &id); err != nil {
			t.Fatal(err)
		}
		if id.Status == "Authorized" {
			wins++
			release.ID = id.ID
		} else if id.Status != "Declined" {
			t.Fatal(id)
		}
	}
	if wins != 1 {
		t.Fatal("credit limit", wins)
	}
	if _, e := process(context.Background(), release, key+"cleanup", time.Now()); e != nil {
		t.Fatal(e)
	}
}
