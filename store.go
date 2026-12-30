package main

import (
	"context"

	"errors"
	"fmt"
	"github.com/lib/pq"
	"github.com/segmentio/kafka-go"
	"log"

	"os"
	"strings"
	"time"
)

var unavailable = errors.New("Storage unavailable. Retry with the same idempotency key")

func storage(err error) error {
	log.Print(err)
	return unavailable
}

func flush(w *kafka.Writer) (int, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 6*time.Second)
	defer cancel()
	rows, err := db.QueryContext(ctx, "select q.id,e.body from (select id from outbox order by id limit 256) q join events e on e.id=q.id order by q.id")
	if err != nil {
		return 0, err
	}
	defer rows.Close()
	var ids []int64
	var messages []kafka.Message
	for rows.Next() {
		var id int64
		var b []byte
		if err = rows.Scan(&id, &b); err != nil {
			return 0, err
		}
		ids = append(ids, id)
		messages = append(messages, kafka.Message{Key: []byte(fmt.Sprint(id)), Value: b})
	}
	if err = rows.Err(); err != nil || len(ids) == 0 {
		return 0, err
	}
	if err = w.WriteMessages(ctx, messages...); err != nil {
		return 0, err
	}
	// IDs can commit out of sequence. Only acknowledge the actual batch.
	_, err = db.ExecContext(ctx, "delete from outbox where id=any($1)", pq.Array(ids))
	return len(ids), err
}
func publish() {
	w := kafka.Writer{Addr: kafka.TCP(brokers()...), Topic: "payments", AllowAutoTopicCreation: true, BatchSize: 256, BatchTimeout: time.Millisecond, RequiredAcks: kafka.RequireAll, MaxAttempts: 2, WriteTimeout: 2 * time.Second}
	for {
		n, err := flush(&w)
		if err != nil {
			log.Print(err)
			time.Sleep(time.Second)
		} else if n < 256 {
			time.Sleep(50 * time.Millisecond)
		}
	}
}

func brokers() []string {
	if b := os.Getenv("KAFKA_BROKERS"); b != "" {
		return strings.Split(b, ",")
	}
	return []string{"kafka:9092"}
}
