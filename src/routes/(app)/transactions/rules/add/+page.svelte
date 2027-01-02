<script lang="ts">
	import { toast } from 'svelte-sonner';

	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import { getAccountsContext } from '$lib/accounts.svelte';
	import { getAuthContext } from '$lib/auth.svelte';
	import Page from '$lib/components/page.svelte';
	import SectionTitle from '$lib/components/section-title.svelte';
	import Section from '$lib/components/section.svelte';
	import { Skeleton } from '$lib/components/ui/skeleton/index.js';
	import { logError } from '$lib/logger';
	import { m } from '$lib/paraglide/messages';
	import { getPocketBaseContext } from '$lib/pocketbase.svelte';
	import { getTransactionRulesContext } from '$lib/transaction-rules.svelte';

	import RuleForm from '../rule-form.svelte';

	const pb = getPocketBaseContext();
	const auth = getAuthContext();
	const accountsContext = getAccountsContext();
	const rulesContext = getTransactionRulesContext();

	const transactionId = page.url.searchParams.get('transaction');

	let initial = $state({
		descriptionContains: '',
		account: '',
		label: '',
		excludeFromTotals: false
	});
	let isTransactionLoading = $state(transactionId !== null);

	$effect(() => {
		if (transactionId) void loadTransaction(transactionId);
	});

	async function loadTransaction(id: string) {
		try {
			const transaction = await pb.authedClient
				.collection('transactions')
				.getOne(id, { requestKey: null });
			if (transaction.owner === auth.currentUserId) {
				initial = {
					descriptionContains: transaction.description.trim().slice(0, 256),
					account: transaction.account,
					label: transaction.labels.length === 1 ? transaction.labels[0] : '',
					excludeFromTotals: Boolean(transaction.excluded)
				};
			}
		} catch (error) {
			logError('transactionRules', 'load_transaction', error);
			toast.error(m.transactions_edit_error_loading());
		} finally {
			isTransactionLoading = false;
		}
	}
</script>

<Page
	pageTitle={m.transactions_rules_add_page_title()}
	crumbs={[
		{ label: m.sidebar_transactions(), href: resolve('/transactions') },
		{ label: m.transactions_rules_title(), href: resolve('/transactions/rules') },
		{ label: m.transactions_rules_add_page_title() }
	]}
>
	{#if isTransactionLoading || rulesContext.isLoading || accountsContext.isLoading}
		<Section>
			<SectionTitle title={m.transactions_section_details()} />
			<Skeleton class="h-64" />
		</Section>
	{:else}
		<RuleForm ruleId={null} {initial} />
	{/if}
</Page>
