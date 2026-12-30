---
name: realtime
description: PocketBase realtime subscriptions, debouncing, subscription lifecycle in context stores
---

# Realtime Conventions

## Overview

PocketBase realtime subscriptions drive live data updates. Context stores in `src/lib/*.svelte.ts`
subscribe to collection changes and refresh UI state accordingly. Every realtime store follows one
model: **realtime events and reconnects are pure invalidation signals** — each marks the store stale
and schedules a debounced, latest-request-wins full refetch, and the fresh snapshot replaces the
whole cache. Events are never patched into local state.

Staleness is **durable**: a store that missed an update stays marked stale until a refetch actually
commits. A refetch that fails is never discarded — it keeps the flag and retries on a backoff. No
signal carries correctness on its own; signals only mark stores stale and poke their retries.

## Store sync contract

### Sync vs projection

Each store has two layers, and only the first is governed by this contract:

- **Sync layer** — how server truth reaches the store's in-memory cache. Subscriptions, reconnects,
  fetches, and cache commits live here. This is what "invalidation-only" governs: the sync layer never
  reads an event payload into state; it only discards its cache and refetches. (Inspecting the payload
  to decide relevance is fine — account-cashflow filters transaction events to its mounted account —
  but never to patch state.)
- **Projection layer** — `$derived` work over the cache: perspective/currency conversion, aggregation,
  sorting, filtering, pagination slicing. Fully reactive, incremental, network-free, and **out of the
  contract's scope**.

Confusing the two is the main way to misread this. Canonical example: cashflow's `accounts`-driven
effect (`cashflow.svelte.ts`) recomputes averages from the _already-cached_ transaction map when
balances or perspective change — no network. That is projection and MUST stay incremental; converting
it to a refetch reintroduces the regression that gated it. Only cashflow's transaction-event path is
sync, and only it invalidates.

### The seven obligations

Every realtime store must satisfy all seven. A store lives for one user: the auth guard rebuilds the app
when the user changes, so a store never handles a user change itself. `src/lib/securities.svelte.ts` is the reference shape;
`src/lib/realtime-sync.ts` holds the one canonical helper, `StaleSync`.

1. **Register before the initial fetch.** Call `pb.registerRealtimeSync(sync, collections)` in the
   constructor, then issue the first refresh. Registering only routes events: every connection already
   asks for everything in `REALTIME_COLLECTIONS`, so a collection new to realtime goes there first.
2. **Name every collection that can change the snapshot.** Any event on them marks the store stale and
   schedules the refetch on the shared 200ms trailing debounce, so bursts coalesce. Views emit no events;
   name their base collection. Include `accountShares` when access to an account decides which rows are
   readable, because gaining access changes nothing else.
3. **One `StaleSync` per independently-stale collection.** Construct it with
   `new StaleSync(pb, context, operation, (token) => this.refreshAll(token))`. Most stores need exactly
   one; add a second only when two collections go stale independently (`transactions.svelte.ts` keeps its
   label dictionary separate, because a transaction mutation can never change labels).
4. **Latest-request-wins commit.** The refresh function receives the run's token; on _every_ path that
   touches state — the success commit and any `finally` — re-check `sync.isCurrent(token)` and bail if it
   fails. This is what makes an event arriving mid-fetch safe: the stale in-flight fetch is discarded
   and the follow-up refetch wins.
   **The refresh must throw on failure** — never swallow the error. `StaleSync` catches it, routes it
   through `pb.handleConnectionError`, keeps the store stale and retries. A superseded run is dropped
   without re-marking, because the newer run owns the outcome.
5. **Whole-cache replace, never event-payload patching.** A refresh replaces the entire cache from the
   fresh snapshot. Never upsert, merge, or read `e.record` into state. Deletes and cascades are handled
   for free — the removed rows are simply absent from the next snapshot.
6. **Complete dispose.** `dispose()` calls `pb.unregisterRealtimeSync(sync)`, which supersedes any run in
   flight and stops routing events to that store.
7. **`isLoading` covers only the first load.** It starts `true` and turns `false` on the guarded commit;
   invalidations refetch silently.

A user's own write, or an initial load, calls `sync.refreshNow()`: it skips the debounce, and a
successful run clears the stale flag just like a scheduled one.

## Connection recovery

Reference: `src/lib/pocketbase.svelte.ts` (`connectRealtime`, `probeBackend`).

The SDK owns sessions and requests; the app owns the one `EventSource`. SDK 0.30.0 keeps connections and
subscriptions it cannot be told to drop, so stores never call its `subscribe`. Setup follows PocketBase's
protocol: the server names the connection in `PB_CONNECT`, then one POST with that name lists every topic.

**EventSource has no liveness detection.** A dropped network or a slept laptop routinely leaves the
socket in `readyState === OPEN` forever: no `error` event, and therefore no reconnect, which only an error
or a new token causes. The socket can even keep delivering events while the network is down, and every
refetch they schedule fails.

That is why staleness is durable rather than trigger-driven: a failed refetch keeps the store marked
stale and retries on its own backoff (first at ~1s, doubling, capped at 30s, paused while the tab is
hidden). The registry's triggers only make convergence _faster_; none of them is load-bearing for
correctness.

- **Subscription accepted → mark every registered store stale and retry.** Events are never replayed, so
  every new connection means something may have been missed. That includes the first: a store loads without
  waiting for the server to start sending events.
- **Token changes, in this tab or another → the connection is closed at once**, and replaced while someone
  is signed in. The server keeps sending a connection the events of the user who subscribed on it.
- **Error, refused subscription, or 15 seconds without an accepted one → replaced after 2 seconds**, for as
  long as someone is signed in. Browsers disagree on which errors they reconnect after, so the app always
  does it. The server also ends a connection that has been quiet for 5 minutes.
- **Closing a connection also cancels its subscription request**, and anything late from it is ignored:
  compare its `EventSource` with the current one.
- **`window` `online` while visible → mark every registered store stale and retry**, resetting
  backoff. A silent socket can miss events without marking any store stale.
- **`document` `visibilitychange` → visible → same.** Returning to the app always fetches a fresh
  snapshot, even if the last fetch succeeded and the socket never reported a disconnect. Retries
  pause while hidden and resume here.

A session that ended meanwhile answers that first request with a 401, which returns the user to login. See
[saved sessions](../auth-system/SKILL.md#saved-sessions).

An `online` event precedes real connectivity, so a retry round asks `pb.probeBackend()` first: one
small `health.check` answers for every store, so a tick while the backend is down costs one request
instead of a doomed refetch per store. It is a **gate the retry awaits, not a latch** — marking a
store stale is idempotent, so triggers arriving mid-round coalesce for free and none can be dropped.

Testing this: dispatching an `error` event on the EventSource only exercises the error path — it
injects the very signal whose absence is the real-world failure. A genuine offline needs CDP
(`Network.emulateNetworkConditions`); Playwright's `context.setOffline()` tears the socket down and
so exercises the error path as well. Both cases are covered in `e2e/shared-records.test.ts`.
`e2e/realtime-foreground.test.ts` covers missed events with no disconnect or failed refetch, so
foreground and online recovery cannot rely on stores already being marked stale.

## Server-side debouncing (Go hooks)

Balance calculations are debounced server-side to batch rapid transaction mutations, so a bulk import
of N transactions across A accounts produces ~A balance writes, not N:

Reference: `pocketbase/main.go`, `pocketbase/balance.go`

- 250ms trailing-edge debounce per account
- Worker checks the pending queue every 50ms
- Prevents N balance records for N transactions in a bulk import

This is what keeps the client's per-store debounced refetch cheap: a burst settles into a handful of
refetches, not one per row.

## Anti-patterns

- **Patching state from an event payload** — reintroduces snapshot-clobber and delete-resurrection; the
  whole-cache replace exists to make those impossible, not merely guarded
- **Forgetting `requestKey: null`** on a `getFullList`/`getList` that may run during a bulk operation —
  the SDK auto-cancels the in-flight request and data disappears mid-operation
- **Converting a `$derived` projection into a refetch** — projection is network-free by design; see
  the sync/projection split above
- **Dropping a mid-flight event as "already fetching"** — obligations 2 and 4 together require a
  follow-up refetch so the newer server state wins
- **Swallowing a refresh failure** — a discarded refetch is exactly how a store goes quietly stale
  forever; let it throw so the sync keeps the flag and retries
- **Treating a signal as correctness** — the reconnect never fires when the socket stays OPEN,
  and `online` fires before the network works. Signals only mark and poke; the durable flag decides
- **Subscribing per page** — every change to a connection's topics is a request that can be refused or
  answered late; route events in the client instead
- **No debouncing** — causes UI flicker and excessive API calls during bulk operations

## See Also

- [pocketbase.md](../pocketbase/SKILL.md) - Backend, Go hooks, API
- [svelte5.md](../svelte5/SKILL.md) - Runes and reactivity
- [PocketBase realtime protocol](https://pocketbase.io/docs/api-realtime/)
