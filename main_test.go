package main

import "testing"

func TestLifecycle(t *testing.T) {
	for _, end := range []string{"Refund", "Chargeback"} {
		p := Payment{Request: Request{Amount: 10000, Merchant: 3, Currency: "EUR", Card: "4242"}}
		if p.advance("Settle", 0) == nil {
			t.Fatal("settled before authorization")
		}
		balances := map[string]int64{}
		for _, step := range []string{"Authorize", "Capture", "Clear", "Settle", end} {
			if e := p.advance(step, 10800); e != nil {
				t.Fatal(e)
			}
			if step == "Clear" && (p.Interchange != 130 || p.Fee != 16 || p.Journal[0].Cents != 10654) {
				t.Fatal(p)
			}
			if e := p.advance(step, 10800); e == nil {
				t.Fatal("duplicate", step)
			}
		}
		if len(p.Journal) != 8 {
			t.Fatal(p)
		}
		for _, j := range p.Journal {
			balances[j.Debit] += j.Cents
			balances[j.Credit] -= j.Cents
		}
		for _, n := range balances {
			if n != 0 {
				t.Fatal(balances)
			}
		}
	}
}
func TestLimits(t *testing.T) {
	for _, n := range []int64{999, 1000} {
		p := Payment{Request: Request{Amount: 1000, Currency: "USD", Card: "8156"}}
		if err := p.advance("Authorize", n); err != nil {
			t.Fatal(err)
		}
		if n < 1000 && p.Status != "Declined" {
			t.Fatal(p)
		}
		if (p.advance("Reverse", 0) == nil) != (n == 1000) {
			t.Fatal(p)
		}
		if p.advance("Capture", 0) == nil {
			t.Fatal("capture allowed")
		}
	}
}
