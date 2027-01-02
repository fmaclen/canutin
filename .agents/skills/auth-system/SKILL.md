---
name: auth-system
description: PocketBase-based auth - users collection, context store, protected route guard
---

# Authentication System

## Overview

Canutin uses PocketBase's built-in `users` auth collection. The frontend auth state lives in `src/lib/auth.svelte.ts`. There is no external IdP. Scripts authenticate with [API keys](#api-keys) instead of a session.

## Key Files

| File                                | Purpose                                   |
| ----------------------------------- | ----------------------------------------- |
| `src/lib/auth.svelte.ts`            | Auth context store (login, logout, state) |
| `src/lib/pocketbase.svelte.ts`      | PocketBase client wrapper                 |
| `src/routes/(guest)/auth/`          | Login and signup pages                    |
| `src/routes/auth-guard.svelte`      | Protected route guard                     |
| `src/routes/(guest)/+layout.svelte` | Guest route layout                        |
| `pocketbase/api_keys.go`            | API key checks and management routes      |

## Collections

- `users` — PocketBase auth collection. Email + password with `emailVisibility` controlled per record.
- `apiKeys` — one row per API key, with every rule locked. Holds a SHA-256 digest, never the key.
- `_superusers` — PocketBase built-in administrators, who sign in at `/_/`. Never used by the app itself.

Types are generated in `src/lib/pocketbase.schema.ts`.

## Route Protection

- `src/routes/(app)/` — requires an authenticated user. `auth-guard.svelte` redirects to the auth page when nobody is signed in.
- `src/routes/(guest)/` — public routes (auth forms, landing).

## Login Flow

1. User submits email + password on the auth form.
2. `auth.login(email, password)` calls `pb.collection('users').authWithPassword(...)`.
3. The SDK saves the session in `localStorage` and announces the change.
4. `auth.currentUserId` follows it, and `auth-guard.svelte` redirects into the app.

## Signup Flow

1. User submits email + password + confirmation.
2. `pb.collection('users').create(...)`, then the user is sent to the login page.

## Saved sessions

The SDK owns the session, with its defaults on. `AuthContext` only mirrors the signed-in user's ID from
`authStore.onChange`, which fires on login, logout, renewal, a rejected token, and any of those in
another tab. Never copy session state anywhere else.

- **Per-user screens.** The guard rebuilds the whole app when `currentUserId` changes, so a store lives
  for exactly one user and needs no user-change handling. A renewal keeps the ID and rebuilds nothing.
  Svelte builds the next user's app before destroying the previous one, so the two briefly overlap:
  clean up only what you own, and tag anything kept in a module with its user, as `link-session` does.
- **Renewal.** User tokens last 14 days. The SDK renews once, about 6 seconds before expiry, if the tab is
  open and awake then. Otherwise the user logs in again; opening the app does not extend a session.
- **Expired or revoked.** The SDK drops an expired token at startup and clears the session on any 401,
  including health checks and realtime subscriptions. PocketBase checks the token on every route.
- **Wiped storage.** Clearing site data removes the token without the SDK noticing, and PocketBase answers
  signed-out requests with empty lists. `hasSession()` ends the session before a store refreshes.
- **403 is not a session problem.** The user is signed in but not allowed to do that, so they stay in.
- **Late responses.** The SDK acts on every response however late: a renewal would restore a session after
  logout, and an old 401 would end the next user's. The `afterSend` hook in `pocketbase.svelte.ts`
  rejects any response whose request was sent as someone other than the current user, and any 401 for a
  token that has since been replaced. Send
  authenticated requests through the SDK, never raw `fetch`, or they skip both this and the 401 handling.

Only `getAdminPB` and `pb-import.ts` turn renewal off, because its timer keeps a one-shot command from
exiting.

## API keys

`authenticateAPIKey` resolves `Authorization: Bearer canutin_…` to the key's owner on every request, so
collection rules and handlers see an ordinary `users` record in `e.Auth`, plus `apiKeyScope` as custom data.
Nothing is cached: revoking, expiring, or deleting the owner applies to the next request.

- **Default deny.** `authorizeAPIKey` rejects any route or collection missing from `apiKeyRoutes` and
  `apiKeyCollections`. A new route or collection stays closed to keys until it is listed there; when you
  list one, update the API key section of `pocketbase/skill.go`.
- **Relations count.** `expand`, `filter`, and `sort` may only pass through listed collections, because a
  relation would otherwise reach `users` and `plaidConnections`.
- **Shares without emails.** Keys read shares because valuing shared records needs them, minus
  `recipientEmail`. A field hidden from keys needs both the enrich hook and the check in `apiKeyFieldGuard`,
  or filtering would still reveal it.
- **Bank links, shares and transaction rules stay interactive.** A key cannot edit an account's bank link, revert
  a Plaid sync whose connection still exists, or remove a linked or shared account or asset, or an account or
  label used by a transaction rule, by deletion or by reverting the import that created it. A new route that
  deletes any of them must call `checkAPIKeyDelete` first.
- **Never issue a session from a key.** Keep auth, key, share, Plaid, file-token, batch, and realtime routes
  off the lists.
- **Status codes.** 401 for an unknown, expired, or revoked key; 403 for anything the key may not do.

## Dev Credentials

- Superadmin (auto-upserted by `scripts/pb-server.ts`): `superadmin@example.com` / `123qweasdzxc`
- Test users created via `seedUser(name)` in `e2e/pocketbase.helpers.ts` use `DEFAULT_PASSWORD` (`123qweasdzxc`) and a generated email like `alice.<8-char-id>@example.com`.

## Testing

- E2E tests use `seedUser` + the `login` helper in `e2e/playwright.helpers.ts`.
- Never hardcode passwords in tests — always reference `DEFAULT_PASSWORD`.

## Anti-patterns

- **Rolling a custom session store** — trust the PocketBase SDK's auth store
- **Storing tokens outside the SDK** — it handles persistence and refresh
- **Protecting a route via manual checks** — `auth-guard.svelte` covers the whole `(app)` group
- **Using `superadmin@example.com` in production** — dev only, never ship

## See Also

- [pocketbase.md](../pocketbase/SKILL.md) - Backend context
- [testing.md](../testing/SKILL.md) - Seeding users for E2E tests
- [realtime.md](../realtime/SKILL.md) - Auth-aware subscriptions in stores
