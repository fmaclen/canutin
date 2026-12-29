import { getContext, setContext } from 'svelte';

import type { ImportSessionsResponse } from './pocketbase.schema';
import type { PocketBaseContext } from './pocketbase.svelte';
import { StaleSync } from './realtime-sync';

class ImportSessionsContext {
	sessions: ImportSessionsResponse[] = $state([]);
	isLoading: boolean = $state(true);

	private _pb: PocketBaseContext;
	private sync: StaleSync;

	constructor(pb: PocketBaseContext) {
		this._pb = pb;
		this.sync = new StaleSync(pb, 'importSessions', 'refresh', (token) => this.refreshAll(token));
		this._pb.registerRealtimeSync(this.sync);
		this.realtimeSubscribe();
		void this.sync.refreshNow();
	}

	// Realtime events and reconnects are pure invalidation signals: they mark the store stale and
	// schedule a full refetch sorted '-created', which reproduces the newest-first order without
	// patching the payload.
	private async refreshAll(token: number) {
		try {
			const sessions = await this._pb.authedClient
				.collection('importSessions')
				.getFullList<ImportSessionsResponse>({ sort: '-created', requestKey: null });
			if (!this.sync.isCurrent(token)) return;
			this.sessions = sessions;
		} finally {
			if (this.sync.isCurrent(token)) this.isLoading = false;
		}
	}

	private realtimeSubscribe() {
		this._pb.authedClient
			.collection('importSessions')
			.subscribe('*', () => this.sync.invalidate())
			.catch((error) => this._pb.handleSubscriptionError(error, 'importSessions', 'subscribe'));
	}

	private unsubscribeRealtime() {
		this._pb.authedClient.collection('importSessions').unsubscribe('*');
	}

	dispose() {
		this.sync.cancel();
		this._pb.unregisterRealtimeSync(this.sync);
		this.unsubscribeRealtime();
	}
}

const CONTEXT_KEY = 'import-sessions';

export function setImportSessionsContext(pb: PocketBaseContext) {
	return setContext(CONTEXT_KEY, new ImportSessionsContext(pb));
}

export function getImportSessionsContext() {
	return getContext<ReturnType<typeof setImportSessionsContext>>(CONTEXT_KEY);
}
