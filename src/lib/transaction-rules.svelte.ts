import { getContext, setContext } from 'svelte';

import type {
	AccountsResponse,
	TransactionLabelsResponse,
	TransactionRulesResponse
} from './pocketbase.schema';
import type { PocketBaseContext } from './pocketbase.svelte';
import { StaleSync } from './realtime-sync';

type TransactionRule = TransactionRulesResponse<{
	account?: AccountsResponse;
	label?: TransactionLabelsResponse;
}>;

class TransactionRulesContext {
	rules: TransactionRule[] = $state([]);
	labels: TransactionLabelsResponse[] = $state([]);
	isLoading: boolean = $state(true);

	private _pb: PocketBaseContext;
	private sync: StaleSync;

	constructor(pb: PocketBaseContext, ownerId: string) {
		this._pb = pb;
		this.sync = new StaleSync(pb, 'transactionRules', 'refresh', (token) =>
			this.refreshAll(token, ownerId)
		);
		this._pb.registerRealtimeSync(this.sync, ['transactionRules', 'transactionLabels', 'accounts']);
		void this.sync.refreshNow();
	}

	private async refreshAll(token: number, ownerId: string) {
		const [rules, labels] = await Promise.all([
			this._pb.authedClient.collection('transactionRules').getFullList<TransactionRule>({
				sort: '-created,-id',
				expand: 'account,label',
				requestKey: null
			}),
			// Labels on shared accounts are readable too, but a rule can only add its owner's
			this._pb.authedClient.collection('transactionLabels').getFullList<TransactionLabelsResponse>({
				filter: `owner = '${ownerId}'`,
				sort: 'name',
				requestKey: null
			})
		]);
		if (!this.sync.isCurrent(token)) return;
		this.rules = rules;
		this.labels = labels;
		this.isLoading = false;
	}

	async refresh() {
		await this.sync.refreshNow();
	}

	dispose() {
		this._pb.unregisterRealtimeSync(this.sync);
	}
}

const CONTEXT_KEY = 'transaction-rules';

export function setTransactionRulesContext(pb: PocketBaseContext, ownerId: string) {
	return setContext(CONTEXT_KEY, new TransactionRulesContext(pb, ownerId));
}

export function getTransactionRulesContext() {
	return getContext<ReturnType<typeof setTransactionRulesContext>>(CONTEXT_KEY);
}
