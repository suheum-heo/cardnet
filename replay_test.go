package main

import (
	"strconv"
	"testing"
)

func TestHintCollision(t *testing.T) {
	type seen struct {
		key  string
		hash uint64
	}
	keys := map[uint64]seen{}
	for i := 0; i <= len(hints); i++ {
		k := strconv.Itoa(i)
		slot, h := hint(k)
		idx := h % uint64(len(hints))
		if first, ok := keys[idx]; ok && first.hash != h {
			prior := slot.Swap(first.hash)
			defer slot.Store(prior)
			if !possiblyCached(first.key) || possiblyCached(k) {
				t.Fatal("unrelated token matched a warm slot")
			}
			return
		}
		keys[idx] = seen{k, h}
	}
	t.Fatal("no collision found")
}
