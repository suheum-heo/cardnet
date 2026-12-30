package main

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"

	"github.com/redis/go-redis/v9"

	"log"
	"math/rand"
	"net/http"
	"os"
	"sync/atomic"
	"time"
)

var db *sql.DB

func trafficEnabled(ctx context.Context) bool {
	var on bool
	return db.QueryRowContext(ctx, "select live from simulation where singleton").Scan(&on) == nil && on
}

var bypassUntil atomic.Int64
var cache = redis.NewClient(&redis.Options{Addr: "redis:6379", MaxRetries: -1, DialTimeout: 100 * time.Millisecond, ReadTimeout: 100 * time.Millisecond, WriteTimeout: 100 * time.Millisecond, ContextTimeoutEnabled: true})

func must(e error) {
	if e != nil {
		panic(e)
	}
}
func simulate(at time.Time) {
	n := rand.Intn(8)
	a := int64(250 + rand.Intn(17000))
	if rand.Intn(20) == 0 {
		a = 725000 + rand.Int63n(250000)
	}
	r := Request{Action: "Authorize", Card: "9000", Merchant: n, Amount: a, Currency: []string{"USD", "USD", "USD", "EUR", "GBP", "CAD"}[rand.Intn(6)]}
	if a >= 725000 {
		r.Card = "8156"
	}
	key := fmt.Sprintf("auto-%d", at.UnixNano())
	b, err := process(context.Background(), r, key, at)
	if err != nil {
		return
	}
	var p Payment
	json.Unmarshal([]byte(b), &p)
	if p.Status == "Declined" {
		return
	}
	steps := rand.Intn(6)
	for i, s := range []string{"Capture", "Clear", "Settle"} {
		if steps <= i {
			break
		}
		process(context.Background(), Request{Action: s, ID: p.ID}, key+s, at)
	}
}
func snapshot(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := context.WithTimeout(r.Context(), 3*time.Second)
	defer cancel()
	rows, e := db.QueryContext(ctx, "select body from payments order by at desc limit 1000")
	if e != nil {
		http.Error(w, unavailable.Error(), 503)
		return
	}
	defer rows.Close()
	list := []json.RawMessage{}
	for rows.Next() {
		var b []byte
		if rows.Scan(&b) != nil {
			http.Error(w, unavailable.Error(), 503)
			return
		}
		list = append(list, json.RawMessage(b))
	}
	if rows.Err() != nil {
		http.Error(w, unavailable.Error(), 503)
		return
	}
	var pending int
	if db.QueryRowContext(ctx, "select count(*) from outbox").Scan(&pending) != nil {
		http.Error(w, unavailable.Error(), 503)
		return
	}
	json.NewEncoder(w).Encode(map[string]any{"rows": list, "live": trafficEnabled(r.Context()), "merchants": merchants, "pending": pending})
}
func main() {
	var e error
	db, e = sql.Open("postgres", "postgres://postgres@db/postgres?sslmode=disable&connect_timeout=2&binary_parameters=yes")
	must(e)
	db.SetMaxOpenConns(32)
	db.SetMaxIdleConns(16)
	go writeLoop()
	go warmCache()
	if os.Getenv("API_ONLY") != "1" {
		_, e = db.Exec(schema)
		must(e)
		var count int
		must(db.QueryRow("select case when exists(select 1 from payments) then 1 else 0 end").Scan(&count))
		if count == 0 {
			for i := 180; i > 0; i-- {
				simulate(time.Now().Add(-time.Duration(i) * 3 * time.Second))
			}
		}
		_, e = db.Exec("insert into simulation values(true,$1) on conflict(singleton) do nothing", os.Getenv("NO_TRAFFIC") != "1")
		must(e)
		if path := os.Getenv("WRITER_SOCKET"); path != "" {
			must(serveWriter(path))
		}
		go publish()
		go consume()
		go func() {
			for at := range time.Tick(3 * time.Second) {
				if trafficEnabled(context.Background()) {
					simulate(at)
				}
			}
		}()
	}
	// Routing must not eject all APIs on a shared dependency stall.
	http.HandleFunc("GET /livez", func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(http.StatusOK) })
	http.HandleFunc("GET /ready", func(w http.ResponseWriter, r *http.Request) {
		ctx, cancel := context.WithTimeout(r.Context(), 400*time.Millisecond)
		defer cancel()
		var ready bool
		if db.QueryRowContext(ctx, "select not pg_is_in_recovery() and to_regprocedure('apply_changes(jsonb)') is not null").Scan(&ready) != nil || !ready {
			w.WriteHeader(503)
		}
	})
	http.HandleFunc("GET /api/state", snapshot)
	http.HandleFunc("POST /api/live", func(w http.ResponseWriter, r *http.Request) {
		if _, err := db.ExecContext(r.Context(), "update simulation set live=$1 where singleton", r.URL.Query().Get("on") == "true"); err != nil {
			w.WriteHeader(503)
		}
	})
	http.HandleFunc("POST /api/payment", func(w http.ResponseWriter, r *http.Request) {
		key := r.Header.Get("Idempotency-Key")
		var req Request
		if key == "" || len(key) > 120 || json.NewDecoder(http.MaxBytesReader(w, r.Body, 2048)).Decode(&req) != nil || req.Card == "9000" {
			http.Error(w, "Check input and idempotency key", 400)
			return
		}
		key = "client:" + key
		ctx := r.Context()
		useCache := time.Now().UnixMilli() >= bypassUntil.Load()
		if useCache && hint(key).Load() > time.Now().UnixMilli() {
			cc, cancel := context.WithTimeout(ctx, 120*time.Millisecond)
			b, e := cache.Get(cc, key).Result()
			cancel()
			if e != nil && e != redis.Nil {
				useCache = false
				bypassUntil.Store(time.Now().Add(3 * time.Second).UnixMilli())
			}
			if e == nil {
				var pair [2]string
				if json.Unmarshal([]byte(b), &pair) == nil && pair[0] == encode(req) {
					fmt.Fprint(w, pair[1])
					return
				}
			}
		}
		b, err := process(ctx, req, key, time.Now())
		if err != nil {
			if errors.Is(err, unavailable) {
				w.Header().Set("Retry-After", "1")
				http.Error(w, err.Error(), 503)
				return
			}
			http.Error(w, err.Error(), 409)
			return
		}
		if useCache {
			select {
			case updates <- replayEntry{key, encode([2]string{encode(req), b})}:
			default:
			}
		}
		fmt.Fprint(w, b)
	})
	http.Handle("/", http.FileServer(http.Dir("public")))
	log.Fatal(http.ListenAndServe(":8080", http.NewCrossOriginProtection().Handler(http.DefaultServeMux)))
}
