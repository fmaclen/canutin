package main

// Covers what the server says about changes when it cannot find out who to tell, to a page that has
// stopped reading its events, and when what it says can arrive in any order. Playwright can neither make
// a lookup fail on a healthy database nor open a connection and leave it unread.

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
	"time"

	"ganigeorgiev.com/pocketbase/pocketbase/apis"
	"ganigeorgiev.com/pocketbase/pocketbase/core"
	"ganigeorgiev.com/pocketbase/pocketbase/tools/subscriptions"
)

func TestChangesSurviveFailedLookupsAndUnreadConnections(t *testing.T) {
	app := core.NewBaseApp(core.BaseAppConfig{DataDir: t.TempDir()})
	if err := app.Bootstrap(); err != nil {
		t.Fatal(err)
	}
	defer app.ResetBootstrapState()
	router, err := apis.NewRouter(app)
	if err != nil {
		t.Fatal(err)
	}
	registerChanges(&core.ServeEvent{App: app, Router: router})
	mux, err := router.BuildMux()
	if err != nil {
		t.Fatal(err)
	}

	users, err := app.FindCollectionByNameOrId("users")
	if err != nil {
		t.Fatal(err)
	}
	alice := core.NewRecord(users)
	alice.SetEmail("alice@example.com")
	alice.SetPassword("123qweasdzxc")
	if err := app.Save(alice); err != nil {
		t.Fatal(err)
	}
	token, err := alice.NewAuthToken()
	if err != nil {
		t.Fatal(err)
	}

	client := subscriptions.NewDefaultClient()
	app.SubscriptionsBroker().Register(client)
	subscribe := func(topics ...string) {
		t.Helper()
		body, err := json.Marshal(map[string]any{
			"clientId":      client.Id(),
			"subscriptions": append(topics, subscribedTopic),
		})
		if err != nil {
			t.Fatal(err)
		}
		request := httptest.NewRequest(http.MethodPost, "/api/realtime", bytes.NewReader(body))
		request.Header.Set("Content-Type", "application/json")
		request.Header.Set("Authorization", token)
		answered := make(chan int, 1)
		go func() {
			response := httptest.NewRecorder()
			mux.ServeHTTP(response, request)
			answered <- response.Code
		}()
		select {
		case code := <-answered:
			if code != http.StatusNoContent {
				t.Fatalf("subscribing returned status %d", code)
			}
		case <-time.After(5 * time.Second):
			t.Fatal("subscribing waited for the page to read its events")
		}
	}
	readTopics := func() ([]string, string) {
		t.Helper()
		select {
		case message := <-client.Channel():
			var event struct {
				Topics     []string
				LastChange string
			}
			if err := json.Unmarshal(message.Data, &event); err != nil {
				t.Fatal(err)
			}
			return event.Topics, event.LastChange
		case <-time.After(5 * time.Second):
			t.Fatal("the page was never told")
			return nil, ""
		}
	}
	read := func() string {
		t.Helper()
		_, lastChange := readTopics()
		return lastChange
	}
	serverTime := func() string {
		response := httptest.NewRecorder()
		mux.ServeHTTP(response, httptest.NewRequest(http.MethodGet, "/api/health", nil))
		return response.Header().Get(serverTimeHeader)
	}
	runOf := func(moment string) string { return strings.Split(moment, ".")[0] }

	// Nobody is reading yet, and none of these requests may wait for that. Opening a page, staying on
	// it, leaving it and coming back starts its events twice, whatever order the page hears of it in.
	const pageTopic = "transactions/*"
	subscribe(pageTopic)
	subscribe(pageTopic)
	subscribe()
	subscribe(pageTopic)
	starts := 0
	for range 4 {
		if topics, _ := readTopics(); slices.Contains(topics, pageTopic) {
			starts++
		}
	}
	if starts != 2 {
		t.Fatalf("the events of the page started twice, but the server said %d times", starts)
	}

	// There is no table of shares to look the readers up in
	loadedBefore := serverTime()
	accounts := core.NewBaseCollection("accounts")
	accounts.Fields.Add(&core.TextField{Name: "owner"})
	if err := app.Save(accounts); err != nil {
		t.Fatal(err)
	}
	account := core.NewRecord(accounts)
	account.Set("owner", alice.Id)
	if err := app.Save(account); err != nil {
		t.Fatal(err)
	}
	subscribe()
	if runOf(read()) == runOf(loadedBefore) {
		t.Fatal("a page loaded before the failure was told it is up to date")
	}

	// Whatever loads after the failure is trusted again
	loadedAfter := serverTime()
	subscribe()
	if lastChange := read(); runOf(lastChange) != runOf(loadedAfter) || lastChange >= loadedAfter {
		t.Fatalf("a page loaded at %s was told of a change at %s", loadedAfter, lastChange)
	}
}
