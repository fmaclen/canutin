package main

// Covers what the server says about changes when it cannot find out who to tell, and to a page that
// has stopped reading its events. Playwright can neither make a lookup fail on a healthy database nor
// open a connection and leave it unread.

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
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

	client := subscriptions.NewDefaultClient()
	app.SubscriptionsBroker().Register(client)
	subscribe := func() {
		t.Helper()
		body := `{"clientId":"` + client.Id() + `","subscriptions":["` + subscribedTopic + `"]}`
		request := httptest.NewRequest(http.MethodPost, "/api/realtime", strings.NewReader(body))
		request.Header.Set("Content-Type", "application/json")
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
	read := func() string {
		t.Helper()
		select {
		case message := <-client.Channel():
			var event struct{ LastChange string }
			if err := json.Unmarshal(message.Data, &event); err != nil {
				t.Fatal(err)
			}
			return event.LastChange
		case <-time.After(5 * time.Second):
			t.Fatal("the page was never told")
			return ""
		}
	}
	serverTime := func() string {
		response := httptest.NewRecorder()
		mux.ServeHTTP(response, httptest.NewRequest(http.MethodGet, "/api/health", nil))
		return response.Header().Get(serverTimeHeader)
	}
	runOf := func(moment string) string { return strings.Split(moment, ".")[0] }

	// Nobody is reading yet, and neither request may wait for that
	subscribe()
	subscribe()
	read()
	read()

	// There is no table of shares to look the readers up in
	loadedBefore := serverTime()
	accounts := core.NewBaseCollection("accounts")
	accounts.Fields.Add(&core.TextField{Name: "owner"})
	if err := app.Save(accounts); err != nil {
		t.Fatal(err)
	}
	account := core.NewRecord(accounts)
	account.Set("owner", "alice")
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
