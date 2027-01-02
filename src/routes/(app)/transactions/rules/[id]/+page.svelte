<script lang="ts">
	import { error } from '@sveltejs/kit';
	import { toast } from 'svelte-sonner';

	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import { getAccountsContext } from '$lib/accounts.svelte';
	import Page from '$lib/components/page.svelte';
	import RecordDangerZone from '$lib/components/record-danger-zone.svelte';
	import SectionTitle from '$lib/components/section-title.svelte';
	import Section from '$lib/components/section.svelte';
	import { Skeleton } from '$lib/components/ui/skeleton/index.js';
	import { logError } from '$lib/logger';
	import { m } from '$lib/paraglide/messages';
	import { getPocketBaseContext } from '$lib/pocketbase.svelte';
	import { getTransactionRulesContext } from '$lib/transaction-rules.svelte';

	import RuleForm from '../rule-form.svelte';

	const pb = getPocketBaseContext();
	const accountsContext = getAccountsContext();
	const rulesContext = getTransactionRulesContext();

	let isDeleted = $state(false);
	const rule = $derived(rulesContext.rules.find(({ id }) => id === page.params.id));

	$effect(() => {
		if (!rulesContext.isLoading && !rule && !isDeleted) {
			error(404, m.transactions_rules_not_found());
		}
	});

	async function handleDelete() {
		if (!rule) return;
		try {
			await pb.authedClient.collection('transactionRules').delete(rule.id);
			isDeleted = true;
			toast.success(m.transactions_rules_delete_success());
			await rulesContext.refresh();
			await goto(resolve('/transactions/rules'));
		} catch (error) {
			logError('transactionRules', 'delete', error);
			toast.error(m.transactions_rules_delete_failed());
		}
	}
</script>

<Page
	pageTitle={m.transactions_rules_edit_page_title()}
	crumbs={[
		{ label: m.sidebar_transactions(), href: resolve('/transactions') },
		{ label: m.transactions_rules_title(), href: resolve('/transactions/rules') },
		{ label: m.transactions_rules_edit_page_title() }
	]}
>
	{#if !rule || accountsContext.isLoading}
		<Section>
			<SectionTitle title={m.transactions_section_details()} />
			<Skeleton class="h-64" />
		</Section>
	{:else}
		{#key rule.id}
			<RuleForm ruleId={rule.id} initial={rule} />
		{/key}
		<RecordDangerZone
			isLoading={false}
			action={{
				description: m.transactions_rules_delete_description(),
				subtext: m.transactions_delete_subtext(),
				buttonLabel: m.transactions_delete_button(),
				confirmTitle: m.transactions_delete_confirm_title(),
				confirmDescription: m.transactions_rules_delete_confirm_description(),
				confirmCancelLabel: m.transactions_delete_confirm_cancel(),
				confirmContinueLabel: m.transactions_delete_confirm_continue(),
				onConfirm: handleDelete
			}}
		/>
	{/if}
</Page>
