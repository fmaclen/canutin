<script lang="ts">
	import { toast } from 'svelte-sonner';

	import { resolve } from '$app/paths';
	import { getAccountsContext } from '$lib/accounts.svelte';
	import Empty from '$lib/components/empty.svelte';
	import Link from '$lib/components/link.svelte';
	import Page from '$lib/components/page.svelte';
	import RecordLink from '$lib/components/record-link.svelte';
	import SectionTitle from '$lib/components/section-title.svelte';
	import Section from '$lib/components/section.svelte';
	import SubNav from '$lib/components/sub-nav.svelte';
	import { Badge } from '$lib/components/ui/badge/index.js';
	import { Button } from '$lib/components/ui/button/index.js';
	import { Skeleton } from '$lib/components/ui/skeleton/index.js';
	import * as Table from '$lib/components/ui/table/index';
	import { logError } from '$lib/logger';
	import { m } from '$lib/paraglide/messages';
	import { getPocketBaseContext } from '$lib/pocketbase.svelte';
	import { getTransactionRulesContext } from '$lib/transaction-rules.svelte';

	const pb = getPocketBaseContext();
	const accountsContext = getAccountsContext();
	const rulesContext = getTransactionRulesContext();

	type Rule = (typeof rulesContext.rules)[number];

	let busyRuleId: string | null = $state(null);

	async function handlePausedChange(rule: Rule) {
		if (busyRuleId) return;
		busyRuleId = rule.id;
		const paused = !rule.paused;

		try {
			await pb.authedClient.collection('transactionRules').update(rule.id, { paused });
			toast.success(
				paused ? m.transactions_rules_pause_success() : m.transactions_rules_resume_success()
			);
			await rulesContext.refresh();
		} catch (error) {
			logError('transactionRules', 'update_paused', error);
			toast.error(m.transactions_rules_edit_failed());
		} finally {
			busyRuleId = null;
		}
	}
</script>

{#snippet actionsOf(rule: Rule)}
	<div class="flex min-w-0 flex-wrap items-center gap-x-1 gap-y-1">
		{#if rule.excludeFromTotals}
			<span>{m.transactions_rules_action_exclude()}{rule.label ? ',' : ''}</span>
		{/if}
		{#if rule.label}
			<span class="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
				<span class="whitespace-nowrap">{m.transactions_rules_label_apply_label()}</span>
				<Badge variant="outline" class="max-w-full shrink">
					<span class="truncate" title={rule.expand?.label?.name}
						>{rule.expand?.label?.name ?? '~'}</span
					>
				</Badge>
			</span>
		{/if}
	</div>
{/snippet}

{#snippet account(rule: Rule)}
	{#if rule.expand?.account}
		<RecordLink
			type="account"
			id={rule.account}
			name={rule.expand.account.name}
			isShared={accountsContext.getAccount(rule.account)?.isShared}
			class="text-foreground/80 text-sm"
		/>
	{:else}
		{rule.account ? '~' : m.transactions_filter_account_all()}
	{/if}
{/snippet}

{#snippet status(rule: Rule)}
	<Badge variant={rule.paused ? 'outline' : 'positive'}>
		{rule.paused ? m.transactions_rules_status_paused() : m.transactions_rules_status_active()}
	</Badge>
{/snippet}

{#snippet actions()}
	<Link href={resolve('/transactions/rules/add')} class="text-sm">
		{m.transactions_rules_add_page_title()}
	</Link>
{/snippet}

{#snippet subNav()}
	<SubNav
		items={[
			{ label: m.nav_overview(), href: resolve('/transactions'), active: false },
			{ label: m.transactions_rules_title(), href: resolve('/transactions/rules'), active: true }
		]}
	/>
{/snippet}

<Page
	pageTitle={m.sidebar_transactions()}
	crumbs={[
		{ label: m.sidebar_transactions(), href: resolve('/transactions') },
		{ label: m.transactions_rules_title() }
	]}
	{actions}
	{subNav}
>
	<Section>
		<SectionTitle title={m.transactions_rules_section_title()} />
		{#if rulesContext.isLoading}
			<Skeleton class="h-64" showSpinner />
		{:else if rulesContext.rules.length === 0}
			<Empty class="full-bleed">
				{m.transactions_rules_empty()}
			</Empty>
		{:else}
			<div class="full-bleed bg-background @container overflow-hidden rounded-sm shadow-md">
				<Table.Root>
					<Table.Header class="hidden @3xl:table-header-group">
						<Table.Row>
							<Table.Head>{m.transactions_table_header_description()}</Table.Head>
							<Table.Head>{m.transactions_table_header_account()}</Table.Head>
							<Table.Head>{m.transactions_rules_table_header_actions()}</Table.Head>
							<Table.Head>{m.transactions_rules_table_header_status()}</Table.Head>
							<Table.Head class="w-0"></Table.Head>
						</Table.Row>
					</Table.Header>
					<Table.Body>
						{#each rulesContext.rules as rule (rule.id)}
							{@const isBusy = busyRuleId === rule.id}
							<Table.Row class={rule.paused ? 'bg-muted/30' : ''}>
								<Table.Cell class="py-3 text-sm wrap-anywhere max-sm:whitespace-normal @3xl:py-2">
									<Link
										href={resolve(`/transactions/rules/${rule.id}`)}
										class="text-foreground/90 font-medium"
									>
										{rule.descriptionContains}
									</Link>
									<dl
										class="text-muted-foreground mt-2 grid grid-cols-[auto_1fr] items-center gap-x-3 gap-y-1 @3xl:hidden"
									>
										<dt>{m.transactions_table_header_account()}</dt>
										<dd class="text-foreground/80">{@render account(rule)}</dd>
										<dt class="self-start">{m.transactions_rules_table_header_actions()}</dt>
										<dd class="text-foreground/80 min-w-0">{@render actionsOf(rule)}</dd>
										<dt>{m.transactions_rules_table_header_status()}</dt>
										<dd class="flex">{@render status(rule)}</dd>
									</dl>
								</Table.Cell>
								<Table.Cell class="text-foreground/80 hidden text-sm @3xl:table-cell">
									{@render account(rule)}
								</Table.Cell>
								<Table.Cell class="text-foreground/80 hidden text-sm @3xl:table-cell">
									{@render actionsOf(rule)}
								</Table.Cell>
								<Table.Cell class="hidden @3xl:table-cell">
									{@render status(rule)}
								</Table.Cell>
								<Table.Cell class="w-0 py-3 text-right align-top @3xl:py-2 @3xl:align-middle">
									<Button
										variant="secondary"
										size="sm"
										class="relative after:absolute after:-inset-2 @3xl:after:hidden"
										disabled={isBusy}
										onclick={() => handlePausedChange(rule)}
									>
										{rule.paused
											? m.transactions_rules_resume_button()
											: m.transactions_rules_pause_button()}
									</Button>
								</Table.Cell>
							</Table.Row>
						{/each}
					</Table.Body>
				</Table.Root>
			</div>
		{/if}
	</Section>
</Page>
