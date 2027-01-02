package main

import (
	"encoding/json"
	"fmt"
	"reflect"
	"sort"
	"strings"

	"ganigeorgiev.com/pocketbase/pocketbase/core"
)

const skillFrontmatter = `---
name: canutin-api
description: 'Live reference for reading and writing Canutin data through its PocketBase API'
---
`

const skillOverview = `# Canutin API

Canutin stores personal-finance data in PocketBase and exposes it over a REST API.
This document is generated live from the running schema, so the collections, fields,
and access rules below reflect the current backend exactly. Use it as the reference
for reading and writing Canutin records programmatically.
`

const skillAuthSection = `## Base URL & authentication

The base URL is the Canutin origin. PocketBase serves the frontend, API, and
administrator dashboard at ` + "`/_/`" + ` from the same address.

Send credentials as ` + "`Authorization: Bearer <token>`" + ` on every request. The token is either an API key
or a session token.

### API key

Use an API key when you were given one: it starts with ` + "`canutin_`" + `, needs no sign-in or renewal, and works
until it expires or its owner revokes it. Send it only in the header, never in a URL.

- Start with ` + "`GET /api/canutin/whoami`" + `, which returns ` + "`{ id, scope }`" + `. ` + "`id`" + ` is the value to send as
  ` + "`owner`" + ` when creating records.
- A key sees and changes only what its owner can, shared records included. ` + "`read`" + ` keys can list and view;
  ` + "`write`" + ` keys can also create, update, delete, import, and revert.
- A 401 means the key is unknown, expired, or revoked. A 403 means the key cannot make that request, so ask
  the user instead of retrying.
- Keys work on every collection below except ` + "`users`" + `, ` + "`plaidConnections`" + `, and ` + "`transactionRules`" + `. ` + "`accountShares`" + `,
  ` + "`assetShares`" + `, ` + "`importSessions`" + `, and the ` + "`latest*Balances`" + ` views are read-only.
- Shares come without ` + "`recipientEmail`" + `, which a key cannot filter or sort by either. Use the
  ` + "`recipient`" + ` and ` + "`grantedBy`" + ` ids, ` + "`perspective`" + `, and ` + "`includeInNetWorth`" + ` to value shared records.
- ` + "`expand`" + `, ` + "`filter`" + `, and ` + "`sort`" + ` cannot pass through ` + "`users`" + ` or ` + "`plaidConnections`" + ` records.
  ` + "`owner = '<id>'`" + ` works; ` + "`expand=owner`" + ` does not. ` + "`@request`" + ` and ` + "`@collection`" + ` are not available either.
- An account's ` + "`connection`" + `, ` + "`externalId`" + `, and ` + "`externalMask`" + ` fields cannot be changed. An account
  with any of them set, a shared account or asset, or an account or label used by a transaction rule cannot
  be deleted, nor can an import that created such an account or asset be reverted. The user has to do that
  while signed in.
- Outside the collections, keys work on ` + "`/api/health`" + `, ` + "`/api/canutin/config`" + `, ` + "`/api/canutin/skill`" + `,
  ` + "`/api/canutin/whoami`" + `, import, import revert, and ` + "`securities/with-initial-transaction`" + `. Everything
  else needs a session: sign-in, managing keys and shares, Plaid, file tokens, batch, and realtime.

### Session token

Authenticate a user with:

` + "```" + `
POST /api/collections/users/auth-with-password
{ "identity": "user@example.com", "password": "…" }
` + "```" + `

The response includes a ` + "`token`" + `. It is scoped to the authenticated user; the API rules below
decide what that user can see and change.

New user sessions last 14 days. A successful auth refresh before expiry issues a new
14-day token; already-issued tokens retain their original expiry until renewed.

Owned and shared financial records require valid authentication. Any request sent with
an expired or invalid token fails with a 401, public endpoints included; authenticate again
without the ` + "`Authorization`" + ` header. Requests sent with no token are treated as anonymous:
collection list rules filter out inaccessible records, so they get an empty list, not an error.
`

const skillConventionsSection = `## CRUD, filtering & expand conventions

Every collection is reachable through the standard PocketBase record endpoints:

- ` + "`GET /api/collections/{name}/records`" + ` — list/search (paginated)
- ` + "`POST /api/collections/{name}/records`" + ` — create
- ` + "`GET /api/collections/{name}/records/{id}`" + ` — read one
- ` + "`PATCH /api/collections/{name}/records/{id}`" + ` — update
- ` + "`DELETE /api/collections/{name}/records/{id}`" + ` — delete

Query parameters:

- ` + "`filter=`" + ` — a filter DSL: ` + "`field='value'`" + `, combine with ` + "`&&`" + ` and ` + "`||`" + `, compare with
  ` + "`=`, `!=`, `>`, `>=`, `<`, `<=`, `~`" + ` (contains). Back-relations are queried as
  ` + "`x_via_y`" + ` (records of collection ` + "`x`" + ` that relate back through field ` + "`y`" + `).
- ` + "`expand=`" + ` — expand relation fields into nested records (e.g. ` + "`expand=account`" + `).
- ` + "`sort=`" + ` — order results (e.g. ` + "`sort=-created`" + ` for newest first).
- ` + "`page`" + ` / ` + "`perPage`" + ` — pagination controls.

Lists of 1 KB or more are gzipped for ` + "`users`" + ` tokens and API keys when ` + "`Accept-Encoding`" + ` accepts gzip and does not prefer ` + "`identity`" + `; anonymous and superuser lists never are.

System fields present on every record of a regular collection: ` + "`id`" + ` (15-char identifier),
` + "`created`" + `, and ` + "`updated`" + ` (timestamps). They are read-only and are not repeated in the
per-collection tables below. The ` + "`latest*Balances`" + ` views are the exception: their rows carry
` + "`id`" + ` but no ` + "`created`" + ` or ` + "`updated`" + `, so sort them by ` + "`asOf`" + ` or ` + "`id`" + ` instead.

Reading the rule strings below:

- ` + "`@request.auth.id`" + ` is the id of the authenticated caller. A rule like
  ` + "`owner = @request.auth.id`" + ` means the caller may only touch records they own.
- An empty rule (` + "`\"\"`" + `) is open to any caller; a missing rule (locked) is
  superuser-only and not reachable through a normal user token.
- ` + "`*_via_*`" + ` clauses walk a back-relation to authorize through a related record (for
  example, authorizing a balance through the account it belongs to).

The read-only view collections ` + "`latestAccountBalances`" + `, ` + "`latestAssetBalances`" + `, and
` + "`latestSecurityBalances`" + ` hold one row per account, asset, or holding (account + security): its
newest balance by ` + "`asOf`" + `, then ` + "`created`" + `, then ` + "`id`" + `. ` + "`latestSecurityBalances`" + ` returns
` + "`value`" + ` and ` + "`costBasis`" + ` already carried forward as described under behavioral constraints.
Views support list and view requests only and emit no realtime events; subscribe to the base
balance collection instead.
`

const skillSafetySection = `## Safe reads vs. writes that need approval

Reads are generally safe: listing and viewing records only returns rows the
authenticated user is already allowed to see, and never changes state.

Writes need care:

- Collections whose create/update/delete rules are **locked** (superuser-only) cannot
  be written through a user token at all. Treat these as read-only from the API.
- Collections with **user-scoped** write rules (typically ` + "`owner = @request.auth.id`" + `)
  are writable, but only for the caller's own records. Creating, updating, or deleting
  these records mutates real financial data, so treat writes as approval-required rather
  than routine.

The per-collection rules above are the source of truth for which bucket each collection
falls into.
`

const skillCustomEndpointsSection = "## Custom endpoints\n\n" +
	"Beyond the standard record endpoints, Canutin exposes a few custom routes. These are " +
	"not derivable from the schema.\n\n" +
	"- `GET /api/canutin/config` — public, no body, not cached. Returns " +
	"`{ setupReady, demoEnabled, plausibleDomain, plausibleScriptUrl }`. " +
	"`setupReady` indicates whether an administrator has been provisioned. " +
	"The remaining fields expose the demo flag and public analytics settings from the running server; no credentials are returned.\n" +
	"- `GET /api/canutin/whoami` — returns `{ id, scope }` for the authenticated user. `scope` is `read` or " +
	"`write` for an API key and empty for a session.\n" +
	"- `GET /api/canutin/keys` — requires a `users` session. Returns `{ items }`, newest first, where each key is " +
	"`{ id, name, scope, expiresAt, lastUsedAt, created }`. Dates are UTC ISO 8601 strings, or empty for no expiry " +
	"or a key that was never used. `lastUsedAt` is accurate to about a minute.\n" +
	"- `POST /api/canutin/keys` — requires a `users` session. Body is `{ name, scope, expiresAt }`: `name` is " +
	"required and holds up to 100 characters, `scope` is `read` (default) or `write`, and `expiresAt` is a future " +
	"RFC 3339 date, or empty to last until revoked. Returns `{ key, secret }`; the secret is never shown again. " +
	"The shared demo account gets a 403.\n" +
	"- `DELETE /api/canutin/keys/{id}` — requires a `users` session. Revokes the user's own key at once and returns " +
	"204, or 404 for any other key. Changing the password does not revoke keys.\n" +
	"- `POST /api/canutin/import` — requires a `users` session or a `write` API key. Body is an import " +
	"payload with a required `sessionLabel` and optional per-collection arrays; the exact field " +
	"shape of each array is generated under **Import payload shape** below. At least one quote is " +
	"required per `currencies` object and quotes are stored as owner-scoped manual `exchangeRates` " +
	"rows. The optional `currency` on `accounts`, `assets`, and `securities` is an uppercase code " +
	"matching `^[A-Z0-9]{2,10}$` and defaults to `USD`; the code must already exist in the importer's " +
	"`currencies` registry or be declared in `currencies` with a quote. Transactions and balances " +
	"inherit their parent's currency. Import exchange-rate quotes follow the standard direction " +
	"(units of the currency per 1 USD). Unknown JSON fields are silently dropped, and `externalId` " +
	"is honored only on cash `transactions`. Records are deduplicated per collection (accounts by " +
	"name+institution+balanceGroup, cash transactions by externalId or account+date+value+description, " +
	"assets by name only, securityBalances by account+security+day plus matching non-null numbers); an " +
	"account is resolved by owned `accountId`, then a name+institution+balanceGroup tuple, then a unique " +
	"bare name (ambiguous names error the row), while securityBalances/securityTransactions resolve " +
	"accounts by accountId or unique bare name only. The import is not wrapped in a transaction: rows " +
	"fail independently, are counted in `recordsFailed`, and partial results persist — only revert is " +
	"atomic. Limits: 64 MiB body, 200k total records, 100k per collection. Returns " +
	"`{ sessionId, status, recordsFailed, … }` with per-collection `{ created, existing, skipped }` " +
	"counts; `status` is `completed`, `completed_with_errors`, `failed`, or `rolled_back`.\n" +
	"- `POST /api/canutin/transaction-rules/preview` — requires a `users` session. Body is " +
	"`{ descriptionContains, account, label, excludeFromTotals }`, an unsaved rule where an empty `account` means " +
	"every owned account and the last two are optional. Returns `{ total, changes, labelAdditions, exclusions, fingerprint, transactions }`: " +
	"how many of the user's existing transactions match, how many of them the actions would change, how many of those " +
	"would newly get the label and how many would be newly excluded (one transaction can count in both), a value identifying those exact changes and the account, date, and amount of each, and up to 5 matches as `transactions` records " +
	"with `account` and `labels` expanded, favoring different descriptions. Changes nothing. Blank text returns 400 " +
	"and a missing or foreign account or label returns 404.\n" +
	"- `POST /api/canutin/transaction-rules/apply` — requires a `users` session. Takes the preview body plus its " +
	"`fingerprint` and applies the label, the exclusion, or both to every matching transaction of any date, manual " +
	"entries included. It only adds: existing labels and exclusions stay, and transactions that would not change are " +
	"left untouched. All changes are saved together or not at all, there is no undo, and no rule is created, changed, " +
	"or activated. Returns `{ updated }`, or 409 without changing anything when those changes, accounts, dates, or " +
	"amounts are no longer the previewed ones, so preview again. Neither action returns 400.\n" +
	"- `POST /api/canutin/import/revert` — requires a `users` session or a `write` API key. Body is " +
	"`{ sessionId }`. Returns `{ sessionId, deleted }`. Revert deletes import-session-tagged " +
	"financial rows and then the owner's labels that no transaction or transaction rule uses, but does not remove import-created `currencies` rows or their manual " +
	"`exchangeRates` quotes because those rows do not carry an `importSession` tag. Reverting a " +
	"Plaid sync session also clears its connection cursor and last sync time so the next sync refetches history. " +
	"A write key cannot revert a Plaid sync while its connection exists. After unlinking, ordinary import " +
	"rules apply to past syncs. A key cannot revert an import that created an account with a current or past " +
	"bank link, an account or asset that is now shared, or an account that a transaction rule uses. These requests return 403 and leave all records unchanged.\n" +
	"- `POST /api/canutin/plaid/connections/{id}/sync` — requires a `users` session and an owned Plaid " +
	"connection. Synchronizes posted cash transactions from the connection's saved cursor, stores Plaid's original " +
	"transaction description when available, and translates Plaid personal finance primary categories into sentence-case " +
	"labels for newly created transactions. New transfer-in and transfer-out transactions are excluded from cashflow; " +
	"later Plaid modifications preserve the transaction's existing labels and exclusion state. On the first sync, a Plaid " +
	"transaction reuses exactly one existing transaction with the same account, owner, calendar date, value, and normalized " +
	"description, attaching the Plaid transaction ID while preserving its labels, exclusion state, notes, and original import session; " +
	"ambiguous matches remain separate. " +
	"It applies adds, modifications, and removals to matched accounts, and imports current balance snapshots for " +
	"non-investment accounts. For matched investment accounts with complete balance and holding values, " +
	"it stores cash as Plaid's current total minus the summed holding values, and imports current holdings " +
	"snapshots. Cash and holding snapshots are stamped at midnight UTC on the sync date so they supersede together. It imports " +
	"investment transactions from 30 days before the previous sync (or from 1990-01-01 on the " +
	"first sync). Missing current balances or holding values preserve the previous cash snapshot and are reported as failures. " +
	"The cursor advances after every page and all added, modified, and removed cash transactions " +
	"apply successfully; balance, currency, holding, and investment-transaction failures are reported without " +
	"holding it back. The investment sync time advances only after investments are fetched and holdings and transactions " +
	"apply without failures, or when there are no investment accounts; cash data-quality failures do not hold it back, " +
	"while unavailable investment data preserves the previous window. " +
	"Returns `{ sessionId, created, skipped, failed, status }`; concurrent syncs of the " +
	"same connection return `{ error: \"plaid_sync_in_progress\" }` with status 409, " +
	"and a connection requiring renewed Plaid login completes with status `failed` and is marked " +
	"`reauth_required`. A missing or foreign connection returns status 404. Returns " +
	"`{ error: \"plaid_not_configured\" }` with status 503 when any required Plaid setting is missing or invalid, or " +
	"`{ error: \"plaid_request_failed\", message: \"Plaid is temporarily unavailable\" }` with status 502 " +
	"when Plaid rejects or cannot complete an upstream request.\n" +
	"- `DELETE /api/canutin/plaid/connections/{id}` — requires a `users` session and an owned Plaid " +
	"connection. Best-effort removes the item from Plaid, then always unlinks it locally; linked accounts " +
	"and their imported data remain, with `connection` cleared and `externalId` preserved. Returns " +
	"`{ accounts }`, where `accounts` is the number of linked accounts. A concurrent sync " +
	"returns `{ error: \"plaid_sync_in_progress\" }` with status 409, and a missing or foreign connection " +
	"returns status 404.\n" +
	"- `POST /api/canutin/securities/with-initial-transaction` — requires a `users` session or a `write` API key. Body is " +
	"`{ security: { name, symbol, owner, currency }, transaction: { account, owner, date, type, subtype, description, quantity, price, amount, fees, notes } }`. " +
	"`security.currency` is optional (free-form uppercase code matching `^[A-Z0-9]{2,10}$`, defaults to `USD`). " +
	"Creates both records atomically and returns the created `securities` record. A duplicate normalized " +
	"security name returns `security_name_exists` on the `name` field.\n" +
	"- `POST /api/shares/accounts` — requires a `users` session. Body is " +
	"`{ accountId, recipientEmail, perspective }` where perspective is `NORMAL` or `INVERSE`. " +
	"Returns `{ id }`.\n" +
	"- `POST /api/shares/assets` — requires a `users` session. Body is " +
	"`{ assetId, recipientEmail, perspective }`. Returns `{ id }`.\n"

const skillConstraintsSection = `## Behavioral constraints

Backend hooks enforce invariants that are not visible in the access rules:

- Security names are trimmed, internal whitespace is collapsed, and names are unique per owner
  without regard to case. Every security create or update path rejects a duplicate with
  ` + "`security_name_exists`" + ` on the ` + "`name`" + ` field.
- Writing a ` + "`securityBalances`" + ` or ` + "`securityTransactions`" + ` record whose account is
  closed is rejected. (Imports are exempt so they can restore a closed account's history.)
- An account's displayed value is cash plus security positions, summed in the UI rather than stored
  in one column: cash comes from the latest ` + "`accountBalances`" + ` snapshot, positions from
  ` + "`securityBalances`" + ` holding snapshots. Holdings come exclusively from ` + "`securityBalances`" + `;
  ` + "`securityTransactions`" + ` are display-only trade history that never affect balances. Writing
  portfolio value into an account balance double-counts it. Plaid reports an investment account's
  current balance as its total value, so sync stores cash as that total minus the sum of the account's
  reported holding values. If the current balance or any holding value is unknown, sync reports an
  account-balance failure and preserves the previous cash snapshot.
- Number fields on ` + "`securityBalances`" + ` and ` + "`securityTransactions`" + ` are nullable:
  ` + "`null`" + ` (or an omitted field) means unknown, while ` + "`0`" + ` is a known zero. When resolving
  ` + "`securityBalances`" + ` snapshots, market value (` + "`value`" + `) carries forward from the most recent
  known value, while ` + "`price`" + ` does not carry forward. ` + "`costBasis`" + ` carries forward only while
  the current and prior quantities are both known and unchanged. After a quantity-changing event,
  importers must explicitly provide the resulting basis when known, including after a split; otherwise
  leave it ` + "`null`" + `. ` + "`quantity = 0`" + `
  closes the position, resolves value and basis to zero, and stops carry-forward at that lot boundary, so
  a later re-buy cannot reuse the old lot's data. Never send ` + "`0`" + ` for a value you do not know.
- Setting ` + "`autoCalculated`" + ` on an account makes the engine recompute its latest cash balance by
  summing imported cash transactions into a new ` + "`source = derived`" + ` row stamped with the current
  time, which overrides any imported cash snapshot and re-fires on later transaction edits. Leave it
  off to preserve an imported snapshot. When an auto-calculated account is first linked to Plaid, the
  engine materializes its running non-excluded transaction balance at each transaction date while
  forcing auto-calculation off, preserving the account's cash history while Plaid snapshots become authoritative.
- Every active ` + "`transactionRules`" + ` record whose ` + "`descriptionContains`" + ` text appears in the description changes
  new transactions created by import or bank sync. It adds its ` + "`label`" + `, next to any labels they arrive with, and
  excludes them from totals when ` + "`excludeFromTotals`" + ` is true. When several rules match, all of them apply, and none
  undoes an exclusion. Matching ignores case and repeated spaces and is otherwise literal. An empty ` + "`account`" + `
  covers every owned account. Rules never touch duplicates, later bank modifications, manual entries, or existing
  transactions, whether the rule is created, edited, paused, or deleted; only a separate
  ` + "`transaction-rules/apply`" + ` request changes those. A rule needs a label, the exclusion, or
  both; otherwise it is rejected with ` + "`transaction_rule_action_required`" + ` on ` + "`label`" + `. Its account and label must belong to
  its owner. Deleting the account deletes the rule. Deleting the label deletes the rule unless it also excludes.
- Share records (` + "`accountShares`" + `, ` + "`assetShares`" + `) can only be updated by the recipient,
  and only the ` + "`includeInNetWorth`" + ` field may change. The sharer must revoke and recreate
  a share to change anything else.
- The ` + "`owner`" + ` of a security, balance, or transaction is immutable once set; attempting to
  change it is rejected.
- User-token updates cannot change ` + "`owner`" + ` on accounts, assets, balance types, labels, currencies, or
  exchange rates; attempts are rejected with a 400. Superuser and engine writes are exempt.
- The ` + "`currency`" + ` of an account, asset, or security is immutable once set; an update that
  changes it is rejected with a 400. It defaults to ` + "`USD`" + ` when omitted on create.
- Currencies (` + "`currencies`" + `) are per-user registry rows. Every new user gets a deletable ` + "`USD`" + `
  row. ` + "`code`" + ` is immutable after creation, while ` + "`name`" + ` and ` + "`autoUpdate`" + ` can be edited.
  Creating a non-USD currency with ` + "`autoUpdate = true`" + ` validates the code by fetching the current
  rate unless ` + "`FX_FETCH_DISABLED=true`" + ` is set. A failed upstream request rejects the create with
  ` + "`currency_auto_update_request_failed`" + ` on ` + "`autoUpdate`" + `; an unavailable code rejects it with
  ` + "`currency_auto_update_code_unavailable`" + `.
  Deleting a currency while its owner exists is rejected with a 400 if any owned account, asset, or
  security references its code. Deleting the owner cascades through currencies and their references;
  successful direct currency deletion also deletes that user's manual quotes for the code.
- Exchange rates (` + "`exchangeRates`" + `) are a two-tier store. Rows with empty ` + "`owner`" + ` are the
  global fetched cache (` + "`source = fetched`" + `) and are visible to all users but engine-written only.
  Rows with ` + "`owner = @request.auth.id`" + ` are the user's manual quotes (` + "`source = manual`" + `).
  A rate written through a user token is always stamped ` + "`source = manual`" + ` regardless of the
  payload, and its ` + "`rate`" + ` must be a positive, finite number (otherwise rejected with a 400).
  User manual rows override same-day fetched rows in conversion views.
- Automatic exchange-rate fetching is controlled per currency by ` + "`currencies.autoUpdate`" + `. The
  engine fetches distinct non-USD codes that at least one user has enabled, writes only global
  fetched rows, and never updates owner-scoped manual rows. ` + "`FX_FETCH_DISABLED=true`" + ` is the only
  runtime kill-switch. The scheduled refresh runs daily at 05:00 UTC.
- Plaid connections sync sequentially every night at 06:00 UTC. Connections marked
  ` + "`reauth_required`" + ` are skipped, as is the whole job when Plaid is not configured.
- Plaid requires ` + "`PLAID_CLIENT_ID`" + `, ` + "`PLAID_SECRET`" + `, and an explicit ` + "`PLAID_ENV`" + `
  (` + "`sandbox`" + ` or ` + "`production`" + `). Requests go to the selected host unless ` + "`PLAID_BASE_URL`" + `
  overrides it with another origin. The override lets automated tests run the whole linking and syncing flow
  against a local stand-in for the Plaid API.
- Once a day, at a random time picked when the server starts, the server sends one anonymous usage ping
  (coarse install-wide counts and feature flags, never personal or financial data) and retries a failed
  ping after 1 minute, 10 minutes, and 1 hour. It never sends when ` + "`TELEMETRY_DISABLED=true`" + `, in demo
  mode, or from builds without a release version unless ` + "`TELEMETRY_URL`" + ` overrides the endpoint.
`

// canutinSkillHandler serves a live, SKILL.md-formatted reference of the Canutin API,
// generated from the current PocketBase schema at request time. The route is public.
func canutinSkillHandler(app core.App) func(*core.RequestEvent) error {
	return func(re *core.RequestEvent) error {
		collections, err := app.FindAllCollections(core.CollectionTypeBase, core.CollectionTypeAuth, core.CollectionTypeView)
		if err != nil {
			return re.InternalServerError("Failed to read schema", err)
		}

		collectionNameByID := map[string]string{}
		for _, collection := range collections {
			collectionNameByID[collection.Id] = collection.Name
		}

		var doc strings.Builder
		doc.WriteString(skillFrontmatter)
		doc.WriteString("\n")
		doc.WriteString(skillOverview)
		doc.WriteString("\n")
		doc.WriteString(skillAuthSection)
		doc.WriteString("\n")
		doc.WriteString(skillConventionsSection)
		doc.WriteString("\n")
		doc.WriteString("## Collections reference\n\n")

		sort.Slice(collections, func(i, j int) bool {
			return collections[i].Name < collections[j].Name
		})

		for _, collection := range collections {
			// API keys are managed through custom endpoints; the collection itself is unreachable.
			if collection.System || collection.Name == "apiKeys" {
				continue
			}
			if err := writeCollectionReference(&doc, collection, collectionNameByID); err != nil {
				return re.InternalServerError("Failed to render schema", err)
			}
		}

		doc.WriteString(skillSafetySection)
		doc.WriteString("\n")
		doc.WriteString(skillCustomEndpointsSection)
		doc.WriteString("\n")
		doc.WriteString("### Import payload shape\n\n")
		doc.WriteString("These field lists are generated from the server's import payload definitions, so they " +
			"always match the accepted shape. `sessionLabel` is required and every array is optional; a field " +
			"marked `(nullable)` may be omitted or sent as `null`.\n\n")
		writeImportShape(&doc, "", reflect.TypeOf(importPayload{}))
		doc.WriteString(skillConstraintsSection)

		return re.Blob(200, "text/markdown; charset=utf-8", []byte(doc.String()))
	}
}

func writeCollectionReference(doc *strings.Builder, collection *core.Collection, collectionNameByID map[string]string) error {
	fmt.Fprintf(doc, "### %s (%s)\n\n", collection.Name, collection.Type)
	doc.WriteString("| Field | Type | Required | Relation / values |\n")
	doc.WriteString("| --- | --- | --- | --- |\n")

	for _, field := range collection.Fields {
		if field.Type() == core.FieldTypeAutodate {
			continue
		}

		marshaled, err := json.Marshal(field)
		if err != nil {
			return err
		}
		var meta map[string]any
		if err := json.Unmarshal(marshaled, &meta); err != nil {
			return err
		}

		if asBool(meta["hidden"]) || asBool(meta["system"]) {
			continue
		}

		name := asString(meta["name"])
		fieldType := field.Type()
		required := "no"
		if asBool(meta["required"]) {
			required = "yes"
		}

		fmt.Fprintf(doc, "| %s | %s | %s | %s |\n", name, fieldType, required, relationOrValues(meta, collectionNameByID))
	}

	doc.WriteString("\n")
	doc.WriteString(renderRule("List", collection.ListRule))
	doc.WriteString(renderRule("View", collection.ViewRule))
	doc.WriteString(renderRule("Create", collection.CreateRule))
	doc.WriteString(renderRule("Update", collection.UpdateRule))
	doc.WriteString(renderRule("Delete", collection.DeleteRule))
	doc.WriteString("\n")

	return nil
}

func relationOrValues(meta map[string]any, collectionNameByID map[string]string) string {
	if collectionID := asString(meta["collectionId"]); collectionID != "" {
		target, ok := collectionNameByID[collectionID]
		if !ok {
			target = collectionID
		}
		if maxSelect, ok := meta["maxSelect"].(float64); ok && maxSelect == 1 {
			return "→ " + target
		}
		return "→ " + target + " (multiple)"
	}

	if rawValues, ok := meta["values"].([]any); ok && len(rawValues) > 0 {
		options := make([]string, 0, len(rawValues))
		for _, value := range rawValues {
			options = append(options, asString(value))
		}
		return "one of: " + strings.Join(options, ", ")
	}

	return ""
}

func renderRule(label string, rule *string) string {
	if rule == nil {
		return fmt.Sprintf("- **%s**: locked — superuser only, not reachable with a user token.\n", label)
	}
	if *rule == "" {
		return fmt.Sprintf("- **%s**: open to any caller.\n", label)
	}
	return fmt.Sprintf("- **%s**: gated by `%s`.\n", label, *rule)
}

func asString(value any) string {
	if s, ok := value.(string); ok {
		return s
	}
	return ""
}

func asBool(value any) bool {
	b, ok := value.(bool)
	return ok && b
}

// writeImportShape renders the JSON shape of an import payload struct as a markdown table, then
// recurses into any nested element structs (slice elements, pointer-to-struct fields). Field names,
// types, and nullability come from the struct's `json` tags and Go types via reflection, so the
// served shape can never drift from the structs the import endpoint actually decodes. path is the
// dotted JSON path to the current struct ("" for the top-level payload); it prefixes the labels of
// nested sub-structs so a reader can locate each object in the payload.
func writeImportShape(doc *strings.Builder, path string, typ reflect.Type) {
	label := "Payload"
	if path != "" {
		label = path
	}
	fmt.Fprintf(doc, "**%s**\n\n", label)
	doc.WriteString("| Field | Type |\n| --- | --- |\n")

	type nestedStruct struct {
		path string
		typ  reflect.Type
	}
	var nested []nestedStruct

	for i := 0; i < typ.NumField(); i++ {
		field := typ.Field(i)
		name, _, _ := strings.Cut(field.Tag.Get("json"), ",")
		if name == "" || name == "-" {
			continue
		}

		fieldType := field.Type
		nullable := ""
		if fieldType.Kind() == reflect.Ptr {
			nullable = " (nullable)"
			fieldType = fieldType.Elem()
		}

		childPath := name
		if path != "" {
			childPath = path + "." + name
		}

		switch fieldType.Kind() {
		case reflect.Slice:
			element := fieldType.Elem()
			if element.Kind() == reflect.Struct {
				fmt.Fprintf(doc, "| %s | array of objects%s |\n", name, nullable)
				nested = append(nested, nestedStruct{childPath + "[]", element})
			} else {
				fmt.Fprintf(doc, "| %s | array of %ss%s |\n", name, simpleImportType(element, ""), nullable)
			}
		case reflect.Struct:
			fmt.Fprintf(doc, "| %s | object%s |\n", name, nullable)
			nested = append(nested, nestedStruct{childPath, fieldType})
		default:
			fmt.Fprintf(doc, "| %s | %s%s |\n", name, simpleImportType(fieldType, name), nullable)
		}
	}
	doc.WriteString("\n")

	for _, child := range nested {
		writeImportShape(doc, child.path, child.typ)
	}
}

// simpleImportType maps a scalar Go kind to the type label used in the import shape tables. String
// fields whose JSON name is a date carry a `date-string` label because the import validator parses
// them as dates, a distinction Go's string type cannot express.
func simpleImportType(typ reflect.Type, name string) string {
	switch typ.Kind() {
	case reflect.String:
		if name == "date" || name == "asOf" {
			return "date-string"
		}
		return "string"
	case reflect.Bool:
		return "boolean"
	case reflect.Float32, reflect.Float64,
		reflect.Int, reflect.Int8, reflect.Int16, reflect.Int32, reflect.Int64,
		reflect.Uint, reflect.Uint8, reflect.Uint16, reflect.Uint32, reflect.Uint64:
		return "number"
	}
	return typ.Kind().String()
}
