package main

import (
	"context"
	"hash/maphash"
	"sync/atomic"
	"time"
)

// A hint miss always falls through to PostgreSQL's durable token check.
// Cache writes are best effort, bounded, and never precede a commit.
var hints [1 << 18]atomic.Int64
var seed = maphash.MakeSeed()

func hint(key string) *atomic.Int64 { return &hints[maphash.String(seed, key)%uint64(len(hints))] }

type replayEntry struct{ key, value string }

var updates = make(chan replayEntry, 1024)

func warmCache() {
	for first := range updates {
		pipe := cache.Pipeline()
		ctx, cancel := context.WithTimeout(context.Background(), 120*time.Millisecond)
		batch := []replayEntry{first}
		for len(batch) < 64 && len(updates) > 0 {
			batch = append(batch, <-updates)
		}
		for _, x := range batch {
			pipe.Set(ctx, x.key, x.value, time.Minute)
		}
		_, err := pipe.Exec(ctx)
		cancel()
		if err != nil {
			bypassUntil.Store(time.Now().Add(3 * time.Second).UnixMilli())
			continue
		}
		until := time.Now().Add(time.Minute).UnixMilli()
		for _, x := range batch {
			hint(x.key).Store(until)
		}
	}
}
