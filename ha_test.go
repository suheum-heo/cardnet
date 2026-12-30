package main

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"fmt"
	"hash"
	"os"
	"strconv"
	"strings"
	"testing"
	"time"
)

// Verify the five-step soak workload independently of the write path.
// Check intermediate positions, not just zero net balances after refunds.
func verifyJournal(t *testing.T, p Payment, step int) {
	t.Helper()
	usd := (p.Amount*map[string]int64{"USD": 100, "CAD": 74, "GBP": 127, "EUR": 108}[p.Currency] + 50) / 100
	if p.USD != usd || usd == 0 {
		t.Fatalf("bad conversion for %s", p.ID)
	}
	fee, bp := (usd*15+5000)/10000, int64(165)
	if p.MCC == "5411" {
		bp = 120
	}
	interchange := (usd*bp + 5000) / 10000
	if step >= 2 && (p.Fee != fee || p.Interchange != interchange) {
		t.Fatalf("bad fees for %s", p.ID)
	}
	expected := []int{0, 0, 3, 4, 8}[step]
	if len(p.Journal) != expected {
		t.Fatalf("bad journal length for %s, step %d", p.ID, step)
	}
	net := map[string]int64{}
	for _, j := range p.Journal {
		if j.Cents <= 0 || j.Debit == j.Credit {
			t.Fatalf("invalid posting for %s", p.ID)
		}
		net[j.Debit] += j.Cents
		net[j.Credit] -= j.Cents
	}
	if step == 2 || step == 3 {
		net["Cardholder receivable"] -= usd
		net["Issuer interchange"] += interchange
		net["Network revenue"] += fee
		account := "Acquirer payable"
		if step == 3 {
			account = "Settlement cash"
		}
		net[account] += usd - fee - interchange
	}
	for account, delta := range net {
		if delta != 0 {
			t.Fatalf("%s %s off by %d at step %d", p.ID, account, delta, step)
		}
	}
}

func TestSoakReconciliation(t *testing.T) {
	path := os.Getenv("SOAK_LOG")
	if path == "" {
		t.Skip("requires a finished soak log")
	}
	b, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	var result struct {
		Run                   string
		Operations, Completed int
		Digests               []string
	}
	for _, line := range strings.Split(strings.TrimSpace(string(b)), "\n") {
		if strings.Contains(line, `"event":"summary"`) {
			if err = json.Unmarshal([]byte(line), &result); err != nil {
				t.Fatal(err)
			}
		}
	}
	if result.Completed == 0 || result.Operations != 5*result.Completed || len(result.Digests) != 12 {
		t.Fatal("incomplete run")
	}
	for _, host := range []string{"pg1", "pg2", "pg3"} {
		t.Run(host, func(t *testing.T) {
			ctx, cancel := context.WithTimeout(context.Background(), 4*time.Minute)
			defer cancel()
			conn, err := sql.Open("postgres", "postgres://postgres@"+host+"/postgres?sslmode=disable")
			if err != nil {
				t.Fatal(err)
			}
			defer conn.Close()
			rows, err := conn.QueryContext(ctx, "select token,body from events where token like $1 order by id", "client:"+result.Run+":%")
			if err != nil {
				t.Fatal(err)
			}
			defer rows.Close()
			digests := make([]hash.Hash, len(result.Digests))
			pos := make([]int, len(digests))
			current := make([]string, len(digests))
			final := make(map[string][32]byte, result.Completed)
			for i := range digests {
				digests[i] = sha256.New()
			}
			count := 0
			for rows.Next() {
				var token string
				var body []byte
				if err = rows.Scan(&token, &body); err != nil {
					t.Fatal(err)
				}
				parts := strings.Split(token, ":")
				if len(parts) != 5 {
					t.Fatal(token)
				}
				i, err := strconv.Atoi(parts[2])
				if err != nil || i < 0 || i >= len(pos) {
					t.Fatal(token)
				}
				seq, step := pos[i]/5, pos[i]%5
				if token != fmt.Sprintf("client:%s:%d:%d:%d", result.Run, i, seq, step) {
					t.Fatalf("missing or extra request before %s", token)
				}
				var p Payment
				if err = json.Unmarshal(body, &p); err != nil {
					t.Fatal(err)
				}
				if step == 0 {
					current[i] = p.ID
				}
				if p.ID != current[i] || len(p.History) != step+1 {
					t.Fatal(token)
				}
				verifyJournal(t, p, step)
				fmt.Fprintf(digests[i], "%s %s %s\n", strings.TrimPrefix(token, "client:"), p.ID, p.Status)
				if step == 4 {
					final[p.ID] = sha256.Sum256(body)
				}
				count++
				pos[i]++
			}
			if err = rows.Err(); err != nil {
				t.Fatal(err)
			}
			if count != result.Operations || len(final) != result.Completed {
				t.Fatalf("unexpected totals %d %d", count, len(final))
			}
			for i, h := range digests {
				if fmt.Sprintf("%x", h.Sum(nil)) != result.Digests[i] {
					t.Fatalf("client %d mismatch", i)
				}
			}
			payments, err := conn.QueryContext(ctx, "select id,body,status,usd,card from payments where status in ('Refunded','Chargeback')")
			if err != nil {
				t.Fatal(err)
			}
			defer payments.Close()
			for payments.Next() {
				var id, status, card string
				var body []byte
				var usd int64
				if err = payments.Scan(&id, &body, &status, &usd, &card); err != nil {
					t.Fatal(err)
				}
				if want, ok := final[id]; ok {
					var p Payment
					if sha256.Sum256(body) != want || json.Unmarshal(body, &p) != nil || p.Status != status || p.USD != usd || p.Card != card {
						t.Fatal(id)
					}
					delete(final, id)
				}
			}
			if err = payments.Err(); err != nil {
				t.Fatal(err)
			}
			if len(final) != 0 {
				t.Fatalf("%d missing payments", len(final))
			}
			t.Logf("matched %d acknowledged operations and %d final payments", count, result.Completed)
		})
	}
}
