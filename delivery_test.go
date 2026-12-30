package main

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"os"
	"strconv"
	"testing"
	"time"

	"github.com/segmentio/kafka-go"
)

// Only run in the isolated, paused, single-partition lab. Compare the
// actual broker stream with the outbox, including messages before a crash.
func TestDelivery(t *testing.T) {
	if os.Getenv("VERIFY_LAB") != "yes" {
		t.Skip("requires a paused lab")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Minute)
	defer cancel()
	conn, err := sql.Open("postgres", "postgres://postgres@db/postgres?sslmode=disable")
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	rows, err := conn.QueryContext(ctx, "select id,body from events")
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	type expected struct {
		hash [32]byte
		seen bool
	}
	want := map[int64]expected{}
	for rows.Next() {
		var id int64
		var b []byte
		if err = rows.Scan(&id, &b); err != nil {
			t.Fatal(err)
		}
		want[id] = expected{hash: sha256.Sum256(b)}
	}
	if err = rows.Err(); err != nil {
		t.Fatal(err)
	}
	count := len(want)
	if count == 0 {
		t.Fatal("empty lab")
	}
	reader := kafka.NewReader(kafka.ReaderConfig{Brokers: brokers(), Topic: "payments", Partition: 0, StartOffset: kafka.FirstOffset, MaxBytes: 4 << 20})
	defer reader.Close()
	unique, duplicates := 0, 0
	for {
		m, err := reader.ReadMessage(ctx)
		if err != nil {
			t.Fatalf("%d of %d missing: %v", count-unique, count, err)
		}
		id, parseErr := strconv.ParseInt(string(m.Key), 10, 64)
		if parseErr != nil || id < 1 || strconv.FormatInt(id, 10) != string(m.Key) {
			t.Fatalf("noncanonical event key at offset %d", m.Offset)
		}
		b, ok := want[id]
		if !ok || b.hash != sha256.Sum256(m.Value) {
			t.Fatalf("unknown or mismatched event %d", id)
		}
		if b.seen {
			duplicates++
		} else {
			unique++
			b.seen = true
			want[id] = b
		}
		if m.HighWaterMark > 0 && m.Offset+1 >= m.HighWaterMark {
			break
		}
	}
	if unique != count {
		t.Fatalf("%d missing at high watermark", count-unique)
	}
	t.Logf("verified %d distinct PostgreSQL events in Kafka, %d duplicate deliveries", count, duplicates)
}
