import { isToday } from 'date-fns';
import { ClientResponseError } from 'pocketbase';

import { browser } from '$app/environment';

// Trailing edge for a burst of realtime events, so a bulk import settles into one refetch.
const DEBOUNCE_MS = 200;
// First retry after a failed refresh, then doubling. Unbounded in attempts, capped in delay: a
// session that stays offline for an hour costs one small probe every 30s and still converges the
// moment the backend answers.
const FIRST_RETRY_MS = 1000;
const MAX_RETRY_MS = 30000;

// The slice of PocketBaseContext a sync needs: a session check, the server's latest known data
// revision, a shared reachability probe and the deduped connection-error toast. Structural so this
// module stays free of context imports.
type SyncClient = {
	hasSession: () => boolean;
	revision: string | null;
	probeBackend: () => Promise<{ revision: string | null } | null>;
	handleConnectionError: (error: unknown, context: string, operation: string) => void;
};

// Durable per-store staleness. A store that missed an update stays marked stale until a refresh
// actually commits, so a transient failure can never leave finance data quietly out of date.
// Signals - realtime events, reconnects, `online`, `visibilitychange` - only mark a store stale and
// poke its retry; none of them carries correctness on its own.
export class StaleSync {
	// Counts refreshes. One takes the next number and bails as soon as isCurrent(token) turns false,
	// because a newer refresh, or a store going away, has moved the count on.
	private sequence = 0;
	private timer: ReturnType<typeof setTimeout> | null = null;
	private isStale = false;
	// Counts every "you may have missed something" signal. A refresh only clears the flag if no new
	// signal arrived while it was in flight - a refresh that was already running when the socket
	// dropped read the server before the update it is supposed to catch up on.
	private markCount = 0;
	private retryDelayMs = FIRST_RETRY_MS;
	// The server's data revision before the latest refresh started, while that refresh is still good.
	// If the server reports the same one later, nothing changed in between.
	private revision: string | null = null;
	private refreshedAt = new Date();

	constructor(
		private client: SyncClient,
		private context: string,
		private operation: string,
		private refresh: (token: number) => Promise<void>
	) {}

	// For a refresh the store runs on its own, so it is dropped once a full refresh or a dispose has
	// superseded it.
	get current() {
		return this.sequence;
	}

	isCurrent(token: number) {
		return token === this.sequence;
	}

	// A realtime event: the store may have missed something, and the event itself is evidence the
	// socket is alive, so the backoff restarts and the refetch runs ungated.
	invalidate() {
		this.markStale();
		this.retryDelayMs = FIRST_RETRY_MS;
		this.schedule(DEBOUNCE_MS, false);
	}

	// The socket dropped: everything the store holds is possibly stale. Marking is idempotent and the
	// flag outlives any single recovery round, so a signal arriving mid-round can never be lost.
	markStale() {
		this.revision = null;
		this.isStale = true;
		this.markCount++;
	}

	// The server just started sending events, and never announces what changed before that. Refetches
	// unless the server confirms that nothing did.
	recheck() {
		this.isStale = true;
		this.markCount++;
		this.retryNow();
	}

	// A "the backend may be reachable again" trigger. Only a store that knows it missed something
	// does any work; the backoff restarts because the world just told us the network changed.
	retryNow() {
		// A store that has not started its first load has nothing to catch up on
		if (!this.isStale || this.sequence === 0) return;
		this.retryDelayMs = FIRST_RETRY_MS;
		this.schedule(DEBOUNCE_MS, true);
	}

	// Refresh straight away, dropping any pending run so the same refetch is not issued twice. Used
	// for the initial load and for a user's own write, where waiting out the debounce would show
	// stale data back to the person who just changed it.
	async refreshNow() {
		this.clearTimer();
		await this.run(false);
	}

	// Drop everything in flight and forget the staleness: the store is about to reload from scratch
	// or is going away.
	cancel() {
		this.clearTimer();
		this.sequence++;
		this.isStale = false;
		this.markCount = 0;
		this.retryDelayMs = FIRST_RETRY_MS;
		this.revision = null;
	}

	private schedule(delayMs: number, gated: boolean) {
		this.clearTimer();
		this.timer = setTimeout(() => {
			this.timer = null;
			// A refresh that ran meanwhile has already caught up
			if (this.isStale) void this.run(gated);
		}, delayMs);
	}

	private clearTimer() {
		if (this.timer) clearTimeout(this.timer);
		this.timer = null;
	}

	private async run(gated: boolean) {
		if (gated) {
			// A hidden tab is deliberately left alone; the visibilitychange trigger picks its retry back
			// up when the user returns, so a backgrounded session burns nothing.
			if (browser && document.hidden) return;
			// One shared health probe gates the whole retry round, so a tick while the backend is
			// unreachable costs a single small request instead of a doomed refetch per store.
			const token = this.sequence;
			const marksAtProbe = this.markCount;
			const answer = await this.client.probeBackend();
			// The store went away, or a newer refresh took over, while the probe was out
			if (!this.isCurrent(token)) return;
			if (!answer) {
				this.scheduleRetry();
				return;
			}
			// Nothing was missed, so what is loaded, or still loading, stands. Refreshes read date ranges
			// that move with the calendar, so one from an earlier day is never good enough.
			if (
				answer.revision !== null &&
				answer.revision === this.revision &&
				this.markCount === marksAtProbe &&
				isToday(this.refreshedAt)
			) {
				this.isStale = false;
				return;
			}
		}

		if (!this.client.hasSession()) return;
		const marksAtStart = this.markCount;
		const token = ++this.sequence;
		this.revision = this.client.revision;
		this.refreshedAt = new Date();
		try {
			await this.refresh(token);
			// A superseded run belongs to the newer run, which will clear or keep the flag itself.
			// Re-marking here would resurrect staleness the newer run is about to resolve.
			if (!this.isCurrent(token)) return;
			if (this.markCount === marksAtStart) this.isStale = false;
			this.retryDelayMs = FIRST_RETRY_MS;
		} catch (error) {
			if (!this.isCurrent(token)) return;
			this.isStale = true;
			this.revision = null;
			this.client.handleConnectionError(error, this.context, this.operation);
			// Asking again cannot turn a refusal into an answer; the next event or return still will ask
			if (error instanceof ClientResponseError && error.status === 403) return;
			this.scheduleRetry();
		}
	}

	private scheduleRetry() {
		const delayMs = this.retryDelayMs;
		this.retryDelayMs = Math.min(this.retryDelayMs * 2, MAX_RETRY_MS);
		this.schedule(delayMs, true);
	}
}
