package main

import (
	"crypto/rand"
	"encoding/json"
	"fmt"
	"slices"
	"strings"
	"sync"
	"time"

	"ganigeorgiev.com/pocketbase/dbx"
	"ganigeorgiev.com/pocketbase/pocketbase/core"
	"ganigeorgiev.com/pocketbase/pocketbase/tools/hook"
	"ganigeorgiev.com/pocketbase/pocketbase/tools/routine"
	"ganigeorgiev.com/pocketbase/pocketbase/tools/subscriptions"
)

const (
	serverTimeHeader = "X-Canutin-Time"
	subscribedTopic  = "canutin/subscribed"
)

// everyone stands for all users, for records without an owner such as the shared exchange rates.
const everyone = ""

// registerChanges tells a page whether it missed anything before its realtime events started, as
// PocketBase never replays them. Every API response carries the server's clock, and a connection that
// also subscribes to subscribedTopic is told when something its user can read last changed.
//
// Both live in memory. A restart changes the run id, and times from different runs never compare.
func registerChanges(e *core.ServeEvent) {
	run, start := rand.Text(), time.Now()
	// Only moves forward, even when the system clock is set back
	now := func() int64 { return start.UnixMicro() + time.Since(start).Microseconds() }
	format := func(moment int64) string { return fmt.Sprintf("%s.%d", run, moment) }

	var mu sync.Mutex
	lastChange := map[string]int64{everyone: now()}

	changed := &hook.Handler[*core.ModelEvent]{
		Func: func(e *core.ModelEvent) error {
			if record, ok := e.Model.(*core.Record); ok && !record.Collection().System {
				readers := readersOf(e.App, record)
				mu.Lock()
				moment := now()
				for _, reader := range readers {
					lastChange[reader] = moment
				}
				mu.Unlock()
			}
			return e.Next()
		},
		// PocketBase sends the event at -99. Going first means a connection that subscribes too late for
		// the event is always told about the change.
		Priority: -100,
	}
	e.App.OnModelAfterCreateSuccess().Bind(changed)
	e.App.OnModelAfterUpdateSuccess().Bind(changed)
	e.App.OnModelAfterDeleteSuccess().Bind(changed)

	e.Router.BindFunc(func(re *core.RequestEvent) error {
		// Read before the request runs, so whatever it returns is at least this recent
		if strings.HasPrefix(re.Request.URL.Path, "/api/") {
			re.Response.Header().Set(serverTimeHeader, format(now()))
		}
		return re.Next()
	})

	e.App.OnRealtimeSubscribeRequest().BindFunc(func(e *core.RealtimeSubscribeRequestEvent) error {
		if err := e.Next(); err != nil || !slices.Contains(e.Subscriptions, subscribedTopic) {
			return err
		}
		// The subscriptions are in place now, so anything later than this reaches the page as an event
		userID := ""
		if e.Auth != nil {
			userID = e.Auth.Id
		}
		mu.Lock()
		moment := max(lastChange[everyone], lastChange[userID])
		mu.Unlock()
		data, err := json.Marshal(map[string]any{
			"topics":     e.Subscriptions,
			"lastChange": format(moment),
		})
		if err != nil {
			return fmt.Errorf("encode the last change: %w", err)
		}
		routine.FireAndForget(func() {
			e.Client.Send(subscriptions.Message{Name: subscribedTopic, Data: data})
		})
		return nil
	})
}

// readersOf lists who can read a record, before or after the write that just happened. It follows the
// list rules of the collections: an owner, and the people an account or asset is shared with.
func readersOf(app core.App, record *core.Record) []string {
	readers := []string{record.GetString("owner")}
	if previous := record.Original().GetString("owner"); previous != "" {
		readers = append(readers, previous)
	}
	var shared dbx.Expression
	switch record.Collection().Name {
	case "users":
		return []string{record.Id}
	case "accountShares", "assetShares":
		return []string{record.GetString("grantedBy"), record.GetString("recipient")}
	case "accounts", "assets":
		shared = dbx.HashExp{"parent": record.Id}
	case "transactions", "accountBalances", "securityBalances", "securityTransactions":
		shared = dbx.In("parent", record.GetString("account"), record.Original().GetString("account"))
	case "assetBalances":
		shared = dbx.In("parent", record.GetString("asset"), record.Original().GetString("asset"))
	case "balanceTypes", "securities", "transactionLabels":
		// Read through any shared record that uses them, so count everyone the owner shares with
		shared = dbx.HashExp{"grantedBy": record.GetString("owner")}
	default:
		return readers
	}

	var recipients []string
	err := app.DB().Select("recipient").
		From("(SELECT recipient, grantedBy, account AS parent FROM accountShares UNION ALL SELECT recipient, grantedBy, asset FROM assetShares) shares").
		Where(shared).
		Column(&recipients)
	if err != nil {
		logEvent("changes", "failed to list who a changed record is shared with", err)
		return []string{everyone}
	}
	return append(readers, recipients...)
}
