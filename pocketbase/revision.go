package main

import (
	"crypto/rand"
	"strings"
	"sync/atomic"

	"ganigeorgiev.com/pocketbase/pocketbase/core"
	"ganigeorgiev.com/pocketbase/pocketbase/tools/hook"
)

const revisionHeader = "X-Canutin-Revision"

// registerRevision stamps every API response with a value that is replaced each time a record is
// written. Two responses carrying the same value mean nothing changed between them, which lets the
// app confirm that the data it already loaded is current without downloading it again. The value is
// random, so a restart never repeats one and nobody can tell from it how much is being written.
func registerRevision(e *core.ServeEvent) {
	var revision atomic.Value
	revision.Store(rand.Text())

	replaceRevision := &hook.Handler[*core.ModelEvent]{
		Func: func(e *core.ModelEvent) error {
			// Signing in writes to system collections, which hold no financial data
			if record, ok := e.Model.(*core.Record); ok && !record.Collection().System {
				revision.Store(rand.Text())
			}
			return e.Next()
		},
		// PocketBase announces the write at -99. Replacing the value first means a client that starts
		// listening too late for the announcement always finds a different value.
		Priority: -100,
	}
	e.App.OnModelAfterCreateSuccess().Bind(replaceRevision)
	e.App.OnModelAfterUpdateSuccess().Bind(replaceRevision)
	e.App.OnModelAfterDeleteSuccess().Bind(replaceRevision)

	e.Router.BindFunc(func(re *core.RequestEvent) error {
		// Read before the request runs, so a write that lands meanwhile is never taken as included
		if strings.HasPrefix(re.Request.URL.Path, "/api/") {
			re.Response.Header().Set(revisionHeader, revision.Load().(string))
		}
		return re.Next()
	})
}
