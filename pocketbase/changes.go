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
	"ganigeorgiev.com/pocketbase/pocketbase/apis"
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
// also subscribes to subscribedTopic is told, for the topics whose events just started, when something
// its user can read last changed.
//
// Both live in memory. A restart changes the run id, and times from different runs never compare, so
// everything loaded before it loads again on the next connection.
func registerChanges(e *core.ServeEvent) {
	run, start := rand.Text(), time.Now()
	// Only moves forward, even when the system clock is set back
	now := func() int64 { return start.UnixMicro() + time.Since(start).Microseconds() }
	format := func(moment int64) string { return fmt.Sprintf("%s.%d", run, moment) }

	var mu sync.Mutex // guards run and lastChange
	lastChange := map[string]int64{everyone: now()}

	changed := &hook.Handler[*core.ModelEvent]{
		Func: func(e *core.ModelEvent) error {
			if record, ok := e.Model.(*core.Record); ok && !record.Collection().System {
				readers, err := readersOf(e.App, record)
				mu.Lock()
				if err != nil {
					// Anyone may have missed this, so forget like a restart does, without saying who wrote
					logEvent("changes", "failed to find who can read a changed record", err)
					run = rand.Text()
				}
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
			mu.Lock()
			serverTime := format(now())
			mu.Unlock()
			re.Response.Header().Set(serverTimeHeader, serverTime)
		}
		return re.Next()
	})

	e.App.OnRealtimeSubscribeRequest().BindFunc(func(e *core.RealtimeSubscribeRequestEvent) error {
		previous := e.Client.Subscriptions()
		if auth, _ := e.Client.Get(apis.RealtimeClientAuthKey).(*core.Record); auth == nil {
			// Nothing private was sent before the connection had a user
			clear(previous)
		}
		if err := e.Next(); err != nil || !slices.Contains(e.Subscriptions, subscribedTopic) {
			return err
		}
		// The subscriptions are in place now, so anything later than this reaches the page as an event
		userID := ""
		if e.Auth != nil {
			userID = e.Auth.Id
		}
		started := slices.DeleteFunc(slices.Clone(e.Subscriptions), func(topic string) bool {
			_, wasSent := previous[topic]
			return wasSent
		})
		mu.Lock()
		moment := format(max(lastChange[everyone], lastChange[userID]))
		mu.Unlock()
		data, err := json.Marshal(map[string]any{
			"user":       userID,
			"topics":     started,
			"lastChange": moment,
		})
		if err != nil {
			return fmt.Errorf("encode the last change: %w", err)
		}
		// A page that stopped reading its events would hold up the request for as long as it stays
		// connected. These can overtake each other, so each has to make sense without the others.
		routine.FireAndForget(func() {
			e.Client.Send(subscriptions.Message{Name: subscribedTopic, Data: data})
		})
		return nil
	})
}

// readersOf lists who can read a record, before or after the write that just happened: its owner, and
// the people its account or asset is shared with.
func readersOf(app core.App, record *core.Record) ([]string, error) {
	readers := []string{record.GetString("owner")}
	if previous := record.Original().GetString("owner"); previous != "" {
		readers = append(readers, previous)
	}
	var shared dbx.Expression
	isIndirect := false
	switch record.Collection().Name {
	case "users":
		return []string{record.Id}, nil
	case "accountShares", "assetShares":
		return []string{record.GetString("grantedBy"), record.GetString("recipient")}, nil
	case "accounts", "assets":
		shared = dbx.HashExp{"parent": record.Id}
	case "transactions", "accountBalances", "securityBalances", "securityTransactions":
		shared = dbx.In("parent", record.GetString("account"), record.Original().GetString("account"))
	case "assetBalances":
		shared = dbx.In("parent", record.GetString("asset"), record.Original().GetString("asset"))
	case "balanceTypes", "securities", "transactionLabels":
		shared = dbx.HashExp{"grantedBy": record.GetString("owner")}
		isIndirect = true
	default:
		return readers, nil
	}

	var recipients []string
	err := app.DB().Select("recipient").Distinct(true).
		From("(SELECT recipient, grantedBy, account AS parent FROM accountShares UNION ALL SELECT recipient, grantedBy, asset FROM assetShares) shares").
		Where(shared).
		Column(&recipients)
	if err != nil || !isIndirect {
		return append(readers, recipients...), err
	}

	// These are only shared through the records that use them, so ask their list rule. Whoever loses one
	// is told about the change to the record that used it.
	for _, id := range recipients {
		recipient, err := app.FindRecordById("users", id)
		if err != nil {
			return nil, err
		}
		canRead, err := app.CanAccessRecord(record, &core.RequestInfo{Auth: recipient}, record.Collection().ListRule)
		if err != nil {
			return nil, err
		}
		if canRead {
			readers = append(readers, id)
		}
	}
	return readers, nil
}
