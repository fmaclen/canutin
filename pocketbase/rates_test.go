package main

// The test suite for this repo is Playwright (e2e/). These Go tests exist only to prove which dates
// ensureRatesForEntity requests and how fetchUSDRate classifies outbound exchange-rate responses -
// lowercased lookup codes, an absent currency, and a failed request - against stubbed HTTP
// transports swapped into fxHTTPClient. Playwright cannot intercept the Go server's outbound
// requests, and the e2e run sets FX_FETCH_DISABLED=true so live fetching never happens, so neither
// has a surface Playwright reaches. Do not add Go tests here for anything a Playwright test could cover; the
// owner-immutability rules that once lived here moved to e2e/rates.api.test.ts.

import (
	"errors"
	"io"
	"net/http"
	"regexp"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/pocketbase/pocketbase/core"
	"github.com/pocketbase/pocketbase/plugins/jsvm"
)

type roundTripFunc func(*http.Request) (*http.Response, error)

func (fn roundTripFunc) RoundTrip(req *http.Request) (*http.Response, error) {
	return fn(req)
}

func withFXHTTPClient(client *http.Client, fn func()) {
	original := fxHTTPClient
	fxHTTPClient = client
	defer func() { fxHTTPClient = original }()
	fn()
}

func TestFetchUSDRateLowercasesLookupCode(t *testing.T) {
	withFXHTTPClient(&http.Client{Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) {
		return &http.Response{
			StatusCode: http.StatusOK,
			Body:       io.NopCloser(strings.NewReader(`{"usd":{"eur":0.92}}`)),
		}, nil
	})}, func() {
		rate, err := fetchUSDRate("EUR", "2026-01-02")
		if err != nil {
			t.Fatalf("unexpected error: %v", err)
		}
		if rate != 0.92 {
			t.Fatalf("rate = %v, want 0.92", rate)
		}
	})
}

func TestFetchUSDRateClassifiesCodeUnavailable(t *testing.T) {
	withFXHTTPClient(&http.Client{Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) {
		return &http.Response{
			StatusCode: http.StatusOK,
			Body:       io.NopCloser(strings.NewReader(`{"usd":{"eur":0.92}}`)),
		}, nil
	})}, func() {
		_, err := fetchUSDRate("NOPE", "2026-01-02")
		if !errors.Is(err, errFXCodeUnavailable) {
			t.Fatalf("error = %v, want errFXCodeUnavailable", err)
		}
	})
}

func TestFetchUSDRateClassifiesRequestFailure(t *testing.T) {
	withFXHTTPClient(&http.Client{Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) {
		return nil, errors.New("dial failed")
	})}, func() {
		_, err := fetchUSDRate("EUR", "2026-01-02")
		if !errors.Is(err, errFXRequestFailed) {
			t.Fatalf("error = %v, want errFXRequestFailed", err)
		}
	})
}

func TestEnsureRatesRequestsOnlyMissingDates(t *testing.T) {
	app := core.NewBaseApp(core.BaseAppConfig{DataDir: t.TempDir()})
	jsvm.MustRegister(app, jsvm.Config{MigrationsDir: "pb_migrations"})
	if err := app.Bootstrap(); err != nil {
		t.Fatalf("bootstrap: %v", err)
	}
	defer app.ResetBootstrapState()
	if err := app.RunAllMigrations(); err != nil {
		t.Fatalf("migrate: %v", err)
	}

	// Validation is skipped so each record carries only the fields the date lookup reads.
	save := func(collectionName string, fields map[string]any) string {
		t.Helper()
		collection, err := app.FindCollectionByNameOrId(collectionName)
		if err != nil {
			t.Fatalf("find %s: %v", collectionName, err)
		}
		record := core.NewRecord(collection)
		record.Load(fields)
		if err := app.SaveNoValidate(record); err != nil {
			t.Fatalf("save %s: %v", collectionName, err)
		}
		return record.Id
	}

	save("currencies", map[string]any{"owner": "alice", "code": "EUR", "autoUpdate": true})
	// 2026-01-06 has a global rate. The user's own rate, another currency's rate, and the global rate
	// for a neighboring day must not make 2026-01-05 count as stored.
	save("exchangeRates", map[string]any{"currency": "EUR", "date": "2026-01-06 00:00:00.000Z", "rate": 1, "source": "fetched"})
	save("exchangeRates", map[string]any{"owner": "alice", "currency": "EUR", "date": "2026-01-05 00:00:00.000Z", "rate": 1, "source": "manual"})
	save("exchangeRates", map[string]any{"currency": "GBP", "date": "2026-01-05 00:00:00.000Z", "rate": 1, "source": "fetched"})

	requestedDate := regexp.MustCompile(`currency-api@([^/]+)/`)
	tomorrow := time.Now().UTC().AddDate(0, 0, 1)

	for _, tc := range []struct {
		container string
		linkField string
		children  map[string]string
	}{
		{"accounts", "account", map[string]string{"transactions": "date", "accountBalances": "asOf"}},
		{"assets", "asset", map[string]string{"assetBalances": "asOf"}},
		{"securities", "security", map[string]string{"securityBalances": "asOf", "securityTransactions": "date"}},
	} {
		t.Run(tc.container, func(t *testing.T) {
			containerID := save(tc.container, map[string]any{"owner": "alice", "name": tc.container, "normalizedName": tc.container, "currency": "EUR"})
			day := 7
			want := []string{"2026-01-05", "latest"}
			for collection, dateField := range tc.children {
				for _, date := range []any{
					"2026-01-05T23:30:00-00:00", // two records on one missing day, at either end of it
					"2026-01-05 00:00:00.000Z",
					"2026-01-06 23:59:59.999Z",  // stored day, late in the day
					"2026-01-07T01:00:00+02:00", // 2026-01-06 in UTC
					"",
					tomorrow,
				} {
					save(collection, map[string]any{tc.linkField: containerID, dateField: date})
				}
				// One date only this collection holds proves that every child collection is read.
				ownDate := time.Date(2026, 1, day, 12, 0, 0, 0, time.UTC)
				save(collection, map[string]any{tc.linkField: containerID, dateField: ownDate})
				want = append(want, ownDate.Format("2006-01-02"))
				day++
			}
			// A record under another container must not contribute its date.
			for collection, dateField := range tc.children {
				save(collection, map[string]any{tc.linkField: "other", dateField: "2026-01-20 00:00:00.000Z"})
			}

			var requested []string
			withFXHTTPClient(&http.Client{Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) {
				if match := requestedDate.FindStringSubmatch(req.URL.Path); match != nil {
					requested = append(requested, match[1])
				}
				return nil, errors.New("dial failed")
			})}, func() {
				if err := ensureRatesForEntity(app, rateEntity{collection: tc.container, id: containerID}); err != nil {
					t.Fatalf("ensure rates: %v", err)
				}
			})

			slices.Sort(requested)
			slices.Sort(want)
			if !slices.Equal(requested, want) {
				t.Fatalf("requested %v, want %v", requested, want)
			}
		})
	}
}
