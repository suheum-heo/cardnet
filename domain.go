package main

import (
	"encoding/json"
	"errors"
)

var merchants = []string{"Blue Bottle Coffee", "Apple Store", "Uber", "Whole Foods", "Airbnb", "Nike", "Spotify", "Delta Air Lines"}
var codes = []string{"5814", "5732", "4121", "5411", "7011", "5661", "4899", "4511"}
var rates = map[string]int64{"USD": 100, "EUR": 108, "GBP": 127, "CAD": 74}

type Request struct {
	ID, Action, Currency, Card string
	Merchant                   int
	Amount                     int64
}
type Entry struct {
	Debit, Credit string
	Cents         int64
}
type Payment struct {
	Request
	Name, MCC, Issuer, Acquirer, Status string
	USD, Interchange, Fee, At           int64
	Journal                             []Entry
	History                             []string
}

func (p *Payment) advance(action string, available int64) error {
	post := func(d, c string, n int64) {
		if n > 0 {
			p.Journal = append(p.Journal, Entry{d, c, n})
		}
	}
	switch {
	case action == "Authorize" && p.Status == "":
		if p.Amount <= 0 || p.Amount > 100000000 || rates[p.Currency] == 0 || p.Merchant < 0 || p.Merchant >= len(codes) || (p.Card != "4242" && p.Card != "8156" && p.Card != "9000") {
			return errors.New("Invalid payment details")
		}
		p.Name = merchants[p.Merchant]
		p.MCC = codes[p.Merchant]
		p.Acquirer = []string{"Pacific Bank", "Union Bank"}[p.Merchant%2]
		p.Issuer = "Atlas Bank"
		if p.Card == "8156" {
			p.Issuer = "Summit Bank"
		}
		p.USD = (p.Amount*rates[p.Currency] + 50) / 100
		p.Status = "Authorized"
		if p.USD > available {
			p.Status = "Declined"
		}
	case action == "Reverse" && p.Status == "Authorized":
		p.Status = "Reversed"
	case action == "Capture" && p.Status == "Authorized":
		p.Status = "Captured"
	case action == "Clear" && p.Status == "Captured":
		p.Status = "Cleared"
		bp := int64(165)
		if p.MCC == "5411" {
			bp = 120
		}
		p.Interchange = (p.USD*bp + 5000) / 10000
		p.Fee = (p.USD*15 + 5000) / 10000
		post("Cardholder receivable", "Acquirer payable", p.USD-p.Interchange-p.Fee)
		post("Cardholder receivable", "Issuer interchange", p.Interchange)
		post("Cardholder receivable", "Network revenue", p.Fee)
	case action == "Settle" && p.Status == "Cleared":
		p.Status = "Settled"
		post("Acquirer payable", "Settlement cash", p.USD-p.Interchange-p.Fee)
	case (action == "Refund" || action == "Chargeback") && p.Status == "Settled":
		p.Status = "Refunded"
		if action == "Chargeback" {
			p.Status = "Chargeback"
		}
		for i := len(p.Journal) - 1; i >= 0; i-- {
			e := p.Journal[i]
			post(e.Credit, e.Debit, e.Cents)
		}
	default:
		return errors.New("Invalid transition. Refresh the payment.")
	}
	p.History = append(p.History, p.Status)
	return nil
}
func encode(v any) string { b, _ := json.Marshal(v); return string(b) }
