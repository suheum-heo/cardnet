package main

import (
	"context"
	"hash/maphash"
	"sync/atomic"
	"time"
)

// A hint miss always falls through to PostgreSQL's durable token check.
// Cache writes are best effort, bounded, and never precede a commit.
var hints [1 << 18]atomic.Uint64
var seed = maphash.MakeSeed()

// A time-only slot falsely sends every key colliding with a warm slot
// to Redis. Store the full hash instead. Redis owns expiry and verifies
// the full token and payload. Evictions simply fall back to SQL.
func hint(key string) (*atomic.Uint64, uint64) {
	h := maphash.String(seed, key)
	return &hints[h%uint64(len(hints))], h
}
func possiblyCached(key string) bool {
	slot, h := hint(key)
	return slot.Load() == h
}

type replayEntry struct{ key, value string }

var updates = make(chan replayEntry, 1024)

func warmCache() {
	// Cache warming is off the durable response path. Bound the number
	// of round trips even when requests arrive individually.
	tick := time.NewTicker(5 * time.Millisecond)
	defer tick.Stop()
	for range tick.C {
		if len(updates) == 0 {
			continue
		}
		first := <-updates
		pipe := cache.Pipeline()
		ctx, cancel := context.WithTimeout(context.Background(), 120*time.Millisecond)
		batch := []replayEntry{first}
		for len(batch) < 128 && len(updates) > 0 {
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
		for _, x := range batch {
			slot, h := hint(x.key)
			slot.Store(h)
		}
	}
}
