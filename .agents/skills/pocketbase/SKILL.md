---
name: pocketbase
description: PocketBase backend - schema, Go hooks, admin API, dev credentials, collections
---

# PocketBase Conventions

## Overview

Backend runtime and database for canutin. Custom Go hooks extend PocketBase with balance-calculation logic and custom API routes. A single binary serves the static frontend, API, realtime, and admin UI. Development builds read the frontend and migrations from the checkout; the shipped executable embeds both (see [deployment](../deployment/SKILL.md#build)). Application deep links fall back to `index.html`; API/admin paths and missing assets do not.

## Dev Environment

- Local base URL: `http://127.0.0.1:$PB_PORT`. Read `PB_PORT` from the checkout's generated `.env`. Browser clients use the app origin.
- Server ownership, ports, and start/reset commands: see [local-servers](../local-servers/SKILL.md)
- Types auto-generated in `src/lib/pocketbase.schema.ts` on schema changes

## Authentication

- Superuser (dev only): `superadmin@example.com` / `123qweasdzxc` — auto-upserted on server start via `scripts/pb-server.ts`
- Regular user auth: `POST /api/collections/users/auth-with-password`
- Superuser auth: `POST /api/collections/_superusers/auth-with-password`
- Include token in `Authorization: Bearer <token>` for subsequent requests
- API keys for scripts, and what they can reach: see [auth-system](../auth-system/SKILL.md#api-keys)
- Test helpers in `e2e/pocketbase.helpers.ts` already handle auth — use them instead of reimplementing

PocketBase answers 401 to any request carrying an unknown or expired `Authorization` token, on every route. Requests without the header stay anonymous. `main.go` drops `Basic` credentials first, because a password-protected reverse proxy forwards its own.

## Collections

Source of truth: `src/lib/pocketbase.schema.ts` (generated from live schema).

Core collections: `users`, `apiKeys`, `accounts`, `transactions`, `assets`, `accountBalances`, `assetBalances`, `balanceTypes`, `transactionLabels`, `transactionRules`, `accountShares`, `assetShares`.

- All collections are queryable by superadmins
- Regular users are scoped via collection API rules (see the admin UI)
- Filter syntax: `field='value'`, `&&`, `||`, `>=`, etc.

List and view rules that authorize through reverse relations must begin with
`@request.auth.id != '' && (...)`, wrapping the entire owner/sharing expression.
PocketBase treats a missing relation and missing auth ID as equal, so an unguarded
sharing clause can admit anonymous reads of records with no shares. Cover both
list and direct-record access when changing these rules.

The `latestAccountBalances`, `latestAssetBalances`, and `latestSecurityBalances`
views copy the list and view rules of `accountBalances`, `assetBalances`, and
`securityBalances`. When a balance collection's rule changes, change its view's
rule in the same migration flow.

## Available APIs

All PocketBase APIs are available to authenticated clients with the appropriate scope:

| API         | Docs                                        |
| ----------- | ------------------------------------------- |
| Records     | https://pocketbase.io/docs/api-records/     |
| Realtime    | https://pocketbase.io/docs/api-realtime/    |
| Files       | https://pocketbase.io/docs/api-files/       |
| Collections | https://pocketbase.io/docs/api-collections/ |
| Settings    | https://pocketbase.io/docs/api-settings/    |
| Logs        | https://pocketbase.io/docs/api-logs/        |
| Crons       | https://pocketbase.io/docs/api-crons/       |
| Backups     | https://pocketbase.io/docs/api-backups/     |
| Health      | https://pocketbase.io/docs/api-health/      |

The public `/api/canutin/config` endpoint returns `setupReady`, `demoEnabled`, `plausibleDomain`, and `plausibleScriptUrl`. These are runtime values; secrets stay on the backend.

## Custom Go Hooks

Location: `pocketbase/main.go` (split into `balance.go`, `shares.go`, `import.go`, `api_keys.go`, `transaction_rules.go`).

Current hooks:

- **Balance calculation** — after transaction create/update/delete, enqueues affected account(s) for balance recalculation with a 250ms trailing-edge debounce
- **Shares** — ownership/permission extensions on accounts and assets
- **API keys** — authentication, default-deny authorization, and `/api/canutin/keys`
- **Bulk import** — `/api/canutin/import` and `/api/canutin/import/revert` (see [pb-import.md](../pb-import/SKILL.md))
- **Transaction rules** — label transactions that import and bank sync create, or exclude them from totals. Deleting a label deletes the rules left without an action. The apply route runs an unsaved draft once on existing transactions, and skips the balance recalculation for those that only gain a label. It and the preview route share the rules' matcher in Go, because SQLite's `LIKE` only ignores case for ASCII
- **Response compression** — gzips record lists of 1 KB or more for regular users and API keys. A compressed size can reveal a secret that shares the response with attacker-chosen text, so check what a route returns before adding it, and keep `apis.Gzip()` off the router as a whole: auth, file-token, Plaid, and superuser responses carry secrets, and realtime must stream unbuffered

Pattern for new hooks:

- Use `OnRecordAfter*Success` hooks for post-mutation logic
- Debounce expensive operations using the worker + ticker pattern
- Handle account reassignment in update hooks (old and new account)
- Split into multiple files when `main.go` becomes unwieldy

## Served Skill Reference

`pocketbase/skill.go` hand-maintains the behavioral semantics — custom endpoints, behavioral constraints, auth — of the `/api/canutin/skill` reference; the import payload shape is generated from the Go structs. Update the hand-maintained sections whenever custom routes or backend hooks change. CI enforces this: a change under `pocketbase/**/*.go` without a matching `pocketbase/skill.go` or `.agents/skills/` update fails the PR unless labeled `skip-skill-check`.

## Schema Changes

- **Never** write migration files by hand
- Migrations are auto-generated via the admin API (`POST /api/collections`, `PATCH /api/collections/<id>`) because `Automigrate: true` is set with `TemplateLangJS` — see [pb-migrate.md](../pb-migrate/SKILL.md)
- Migrations land in `pocketbase/pb_migrations/` as JS files. Only the development server writes them, and their file names are how databases know what is applied, so never rename one that has shipped

## Anti-patterns

- **Dev credentials in production** — these are for local development only
- **Hand-written migrations** — always go through the admin API
- **Starting PocketBase by default** — follow the ownership rules in [local-servers](../local-servers/SKILL.md)
- **Raw `app.Save()` Go calls for schema** — use the collection API endpoints so automigrate hooks fire
- **Original Ozzo validation module** — use PocketBase's maintained fork (`ganigeorgiev.com/pocketbase/ozzo-validation/v4`) so custom validation errors use the same types PocketBase recognizes

## See Also

- [realtime.md](../realtime/SKILL.md) - Client-side subscription patterns
- [testing.md](../testing/SKILL.md) - Test helpers for seeding/querying data
- [pb-import.md](../pb-import/SKILL.md) - Bulk import API
- [pb-migrate.md](../pb-migrate/SKILL.md) - Schema-change workflow
- PocketBase docs: https://pocketbase.io/docs/
