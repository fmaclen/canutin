package main

// The test suite for this repo is Playwright (e2e/). These Go tests exist because neither a save that
// fails halfway through nor one that lands between a bank sync's read and its write can be provoked
// through the HTTP surface Playwright reaches.

import (
	"bytes"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"slices"
	"testing"

	"ganigeorgiev.com/pocketbase/pocketbase/core"
	"ganigeorgiev.com/pocketbase/pocketbase/plugins/jsvm"
)

type transactionRulesFixture struct {
	t     *testing.T
	app   core.App
	user  *core.Record
	draft transactionRuleDraft
}

func newTransactionRulesFixture(t *testing.T) *transactionRulesFixture {
	app := core.NewBaseApp(core.BaseAppConfig{DataDir: t.TempDir()})
	jsvm.MustRegister(app, jsvm.Config{MigrationsDir: "pb_migrations"})
	if err := app.Bootstrap(); err != nil {
		t.Fatalf("bootstrap: %v", err)
	}
	t.Cleanup(func() { app.ResetBootstrapState() })
	if err := app.RunAllMigrations(); err != nil {
		t.Fatalf("migrations: %v", err)
	}
	f := &transactionRulesFixture{t: t, app: app}
	f.user = f.save("users", map[string]any{"email": "alice@example.com", "password": "123qweasdzxc"})
	label := f.save("transactionLabels", map[string]any{"owner": f.user.Id, "name": "Rides"})
	f.draft = transactionRuleDraft{DescriptionContains: "uber", Label: label.Id, ExcludeFromTotals: true}
	return f
}

func (f *transactionRulesFixture) save(collection string, fields map[string]any) *core.Record {
	target, err := f.app.FindCollectionByNameOrId(collection)
	if err != nil {
		f.t.Fatalf("find %s: %v", collection, err)
	}
	record := core.NewRecord(target)
	record.Load(fields)
	if err := f.app.SaveNoValidate(record); err != nil {
		f.t.Fatalf("save %s: %v", collection, err)
	}
	return record
}

func (f *transactionRulesFixture) findMatches() *transactionRuleMatches {
	matches, err := findTransactionRuleMatches(f.app, f.user.Id, f.draft)
	if err != nil {
		f.t.Fatalf("find matches: %v", err)
	}
	return matches
}

func (f *transactionRulesFixture) apply() (int, error) {
	body, err := json.Marshal(map[string]any{
		"descriptionContains": f.draft.DescriptionContains, "label": f.draft.Label,
		"excludeFromTotals": f.draft.ExcludeFromTotals, "fingerprint": f.findMatches().fingerprint,
	})
	if err != nil {
		f.t.Fatalf("encode: %v", err)
	}
	request := httptest.NewRequest(http.MethodPost, "/", bytes.NewReader(body))
	request.Header.Set("Content-Type", "application/json")
	response := httptest.NewRecorder()
	event := &core.RequestEvent{App: f.app, Auth: f.user}
	event.Request = request
	event.Response = response
	err = applyTransactionRuleHandler(f.app)(event)
	return response.Code, err
}

func TestApplyTransactionRuleIsAllOrNothing(t *testing.T) {
	f := newTransactionRulesFixture(t)
	account := f.save("accounts", map[string]any{"owner": f.user.Id, "name": "Checking", "currency": "USD"})
	for range 3 {
		f.save("transactions", map[string]any{
			"owner": f.user.Id, "account": account.Id, "description": "UBER TRIP", "value": -5, "date": "2026-05-10",
		})
	}

	saves := 0
	failing := f.app.OnRecordUpdate("transactions").BindFunc(func(e *core.RecordEvent) error {
		if saves++; saves == 3 {
			return errors.New("disk full")
		}
		return e.Next()
	})
	if _, err := f.apply(); err == nil {
		t.Fatal("apply succeeded although its last save failed")
	}
	if left := len(f.findMatches().changes); saves != 3 || left != 3 {
		t.Fatalf("after %d saves %d transactions are left to change, want 3 and 3", saves, left)
	}

	f.app.OnRecordUpdate("transactions").Unbind(failing)
	if status, err := f.apply(); err != nil || status != http.StatusOK {
		t.Fatalf("apply = %d, %v; want 200", status, err)
	}
	if left := len(f.findMatches().changes); left != 0 {
		t.Fatalf("%d transactions are left to change, want 0", left)
	}
}

func TestBankSyncKeepsRuleAppliedBeforeItsSave(t *testing.T) {
	for _, c := range []struct {
		name, externalID, change, description string
		amount                                float64
	}{
		{"modified transaction", "ride", "modified", "UBER TRIP CHANGED", 15},
		{"adopted transaction", "", "added", "Uber Trip", 5},
	} {
		t.Run(c.name, func(t *testing.T) {
			bank := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				json.NewEncoder(w).Encode(map[string]any{"next_cursor": "done", c.change: []any{map[string]any{
					"account_id": "fake-checking", "transaction_id": "ride", "date": "2026-05-10",
					"name": c.description, "amount": c.amount,
				}}})
			}))
			defer bank.Close()
			for key, value := range map[string]string{
				"PLAID_CLIENT_ID": "fake", "PLAID_SECRET": "fake", "PLAID_ENV": "sandbox", "PLAID_BASE_URL": bank.URL,
			} {
				t.Setenv(key, value)
			}

			f := newTransactionRulesFixture(t)
			connection := f.save("plaidConnections", map[string]any{
				"owner": f.user.Id, "accessToken": "fake", "itemId": "fake", "status": "ok",
			})
			account := f.save("accounts", map[string]any{
				"owner": f.user.Id, "name": "Checking", "currency": "USD",
				"connection": connection.Id, "externalId": "fake-checking",
			})
			transaction := f.save("transactions", map[string]any{
				"owner": f.user.Id, "account": account.Id, "externalId": c.externalID,
				"description": "UBER TRIP", "value": -5, "date": "2026-05-10",
			})

			applied := false
			f.app.OnRecordUpdate("transactions").BindFunc(func(e *core.RecordEvent) error {
				if !applied {
					applied = true
					if status, err := f.apply(); err != nil || status != http.StatusOK {
						t.Errorf("apply = %d, %v; want 200", status, err)
					}
				}
				return e.Next()
			})
			summary, err := syncConnection(f.app, connection)
			if err != nil || summary.Failed != 0 || !applied {
				t.Fatalf("sync = %+v, %v (applied %t); want no failures", summary, err, applied)
			}

			synced, err := f.app.FindRecordById("transactions", transaction.Id)
			if err != nil {
				t.Fatalf("find transaction: %v", err)
			}
			if synced.GetString("description") != c.description || synced.GetFloat("value") != -c.amount ||
				synced.GetString("externalId") != "ride" {
				t.Errorf("bank changes are missing: %v", synced.FieldsData())
			}
			if !slices.Equal(synced.GetStringSlice("labels"), []string{f.draft.Label}) ||
				synced.GetDateTime("excluded").IsZero() {
				t.Errorf("applied label and exclusion are missing: %v", synced.FieldsData())
			}
		})
	}
}
