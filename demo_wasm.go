//go:build js && wasm

// The public demo runs the same payment transitions entirely in tab memory.
package main

import (
	"encoding/json"
	"fmt"
	"math/rand"
	"syscall/js"
	"time"
)

var demoRows []*Payment
var demoLive = true
var sequence int
var receipts = map[string][2]string{}

func demoPay(r Request, at int64) (*Payment, error) {
	p := &Payment{Request: r, At: at}
	available := int64(500000)
	if r.Action == "Authorize" {
		sequence++
		p.ID = fmt.Sprintf("TX-%08X", sequence+0xCA100000)
		for _, v := range demoRows {
			if v.Card == r.Card && (v.Status == "Authorized" || v.Status == "Captured" || v.Status == "Cleared" || v.Status == "Settled") {
				available -= v.USD
			}
		}
		if r.Card == "9000" {
			available = 10000000000
		}
	} else {
		p = nil
		for _, v := range demoRows {
			if v.ID == r.ID {
				p = v
				break
			}
		}
		if p == nil {
			return nil, fmt.Errorf("Unknown payment")
		}
	}
	if err := p.advance(r.Action, available); err != nil {
		return nil, err
	}
	if r.Action == "Authorize" {
		demoRows = append([]*Payment{p}, demoRows...)
	}
	return p, nil
}
func generate(at int64) {
	r := Request{Action: "Authorize", Card: "9000", Merchant: rand.Intn(8), Amount: int64(350 + rand.Intn(21500)), Currency: []string{"USD", "USD", "GBP", "EUR", "CAD"}[rand.Intn(5)]}
	if rand.Intn(17) == 0 {
		r.Card = "8156"
		r.Amount = 800000
	}
	p, err := demoPay(r, at)
	if err != nil || p.Status == "Declined" {
		return
	}
	steps := rand.Intn(6)
	for i, action := range []string{"Capture", "Clear", "Settle"} {
		if i < steps {
			_ = p.advance(action, 0)
		}
	}
}
func handle(_ js.Value, args []js.Value) any {
	path := args[0].String()
	switch path {
	case "/api/state":
		return encode(map[string]any{"rows": demoRows[:min(len(demoRows), 1000)], "live": demoLive, "merchants": merchants, "pending": 0})
	case "/api/live?on=true", "/api/live?on=false":
		demoLive = path == "/api/live?on=true"
		return "{}"
	case "/tick":
		if demoLive {
			generate(time.Now().UnixMilli())
		}
		return "{}"
	case "/api/payment":
		var r Request
		body, key := args[1].String(), args[2].String()
		if json.Unmarshal([]byte(body), &r) != nil || key == "" || r.Card == "9000" {
			return "Invalid request"
		}
		if old, ok := receipts[key]; ok {
			if old[0] != body {
				return "Key conflict"
			}
			return old[1]
		}
		p, err := demoPay(r, time.Now().UnixMilli())
		if err != nil {
			return err.Error()
		}
		receipts[key] = [2]string{body, encode(p)}
		return receipts[key][1]
	}
	return "Unknown endpoint"
}
func main() {
	now := time.Now().UnixMilli()
	for i := 299; i >= 0; i-- {
		generate(now - int64(3000*i))
	}
	js.Global().Set("cardnet", js.FuncOf(handle))
	select {}
}
