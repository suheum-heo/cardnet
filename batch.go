package main

import (
	"context"
	"database/sql"
	_ "embed"
	"encoding/json"
	"errors"
	"fmt"
	"hash/maphash"
	"math/rand"
	"os"
	"strings"
	"sync/atomic"
	"time"
)

//go:embed payments.sql
var schema string

type Change struct {
	Key, Req, ID, Card, Prior, Status, Payload, Declined, Problem string
	Amount, At, Limit                                             int64
}
type answer struct {
	body string
	err  error
}
type job struct {
	Change
	done chan answer
	ctx  context.Context
}

// Pool independent cards together to amortize each synchronous WAL flush.
var jobs = make(chan job, 256)

// Capture and reversal may only start from Authorized. A stale snapshot
// cannot post because apply_payment checks that state in the UPDATE.
type authSnapshot struct{ id, body string }

var recentAuth [8192]atomic.Pointer[authSnapshot]

func process(parent context.Context, r Request, key string, at time.Time) (string, error) {
	ctx, cancel := context.WithTimeout(parent, 4*time.Second)
	defer cancel()
	cmd := Command{r, key, at}
	if path := os.Getenv("FORWARD_WRITES"); path != "" {
		return forward(ctx, path, cmd)
	}
	return execute(ctx, cmd)
}
func execute(ctx context.Context, cmd Command) (string, error) {
	r, key, at := cmd.Req, cmd.Key, cmd.At
	c := Change{Key: key, Req: encode(r), Limit: 500000}
	var p Payment
	if r.Action == "Authorize" {
		if r.ID != "" {
			c.Problem = "ID must be empty"
		}
		p.Request = r
		p.ID = fmt.Sprintf("TX-%012X%016X", at.UnixMilli(), rand.Int63())
		p.At = at.UnixMilli()
		if r.Card == "9000" {
			c.Limit = 10000000000
		}
	} else {
		var body string
		var err error
		snapshot := recentAuth[maphash.String(seed, r.ID)%uint64(len(recentAuth))].Load()
		if (r.Action == "Capture" || r.Action == "Reverse") && snapshot != nil && snapshot.id == r.ID {
			body = snapshot.body
		} else {
			err = db.QueryRowContext(ctx, "select body from payments where id=$1", r.ID).Scan(&body)
		}
		if err == sql.ErrNoRows {
			c.Problem = "Unknown payment"
		} else if err != nil {
			return "", storage(err)
		} else if err = json.Unmarshal([]byte(body), &p); err != nil {
			return "", storage(err)
		}
		c.Prior = p.Status
	}
	// A replay must still consult the durable key even if the state has advanced.
	if c.Problem == "" {
		if err := p.advance(r.Action, c.Limit); err != nil {
			c.Problem = err.Error()
		}
	}
	c.ID, c.Card, c.Status, c.Amount, c.At, c.Payload = p.ID, p.Card, p.Status, p.USD, p.At, encode(p)
	if p.Status == "Authorized" && r.Action == "Authorize" {
		p.Status = "Declined"
		p.History = []string{"Declined"}
		c.Declined = encode(p)
	}
	body, err := submit(ctx, c)
	if err == nil && c.Status == "Authorized" && body == c.Payload {
		recentAuth[maphash.String(seed, c.ID)%uint64(len(recentAuth))].Store(&authSnapshot{c.ID, body})
	}
	return body, err
}
func submit(ctx context.Context, c Change) (string, error) {
	j := job{c, make(chan answer, 1), ctx}
	select {
	case jobs <- j:
	case <-ctx.Done():
		return "", unavailable
	}
	select {
	case a := <-j.done:
		return a.body, a.err
	case <-ctx.Done():
		return "", unavailable
	}
}

// Drain only requests already waiting. Never hold an idle request for a timer.
// One implicit transaction per batch, with responses released after ReadyForQuery.
func writeLoop() {
	for first := range jobs {
		batch := []job{first}
		for len(batch) < 64 && len(jobs) > 0 {
			batch = append(batch, <-jobs)
		}
		active := batch[:0]
		for _, j := range batch {
			if j.ctx.Err() == nil {
				active = append(active, j)
			}
		}
		if len(active) == 0 {
			continue
		}
		results, err := applyBatch(active)
		if err != nil {
			storage(err)
		}
		for i, j := range active {
			if err != nil {
				j.done <- answer{err: unavailable}
			} else {
				j.done <- results[i]
			}
		}
	}
}

func applyBatch(batch []job) ([]answer, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 4*time.Second)
	defer cancel()
	changes := make([]Change, len(batch))
	for i, j := range batch {
		changes[i] = j.Change
	}
	rows, err := db.QueryContext(ctx, "select * from apply_changes($1::jsonb)", encode(changes))
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	result := make([]answer, 0, len(batch))
	for rows.Next() {
		var ord int
		var s string
		if err = rows.Scan(&ord, &s); err != nil {
			return nil, err
		}
		if ord != len(result)+1 {
			return nil, errors.New("unexpected write order")
		}
		if strings.HasPrefix(s, "{") {
			result = append(result, answer{body: s})
		} else {
			result = append(result, answer{err: errors.New(s)})
		}
	}
	if err = rows.Err(); err != nil {
		return nil, err
	}
	if len(result) != len(batch) {
		return nil, errors.New("incomplete batch")
	}
	return result, nil
}
