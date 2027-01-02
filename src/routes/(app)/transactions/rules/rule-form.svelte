<script lang="ts">
	import LoaderCircleIcon from '@lucide/svelte/icons/loader-circle';
	import { ClientResponseError } from 'pocketbase';
	import { untrack } from 'svelte';
	import { toast } from 'svelte-sonner';

	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import { getAccountsContext } from '$lib/accounts.svelte';
	import { getAuthContext } from '$lib/auth.svelte';
	import AccountPicker from '$lib/components/account-picker.svelte';
	import CheckboxLabel from '$lib/components/checkbox-label.svelte';
	import ClearButton from '$lib/components/clear-button.svelte';
	import Currency from '$lib/components/currency.svelte';
	import Empty from '$lib/components/empty.svelte';
	import Fieldset from '$lib/components/fieldset.svelte';
	import FormFieldRow from '$lib/components/form-field-row.svelte';
	import SectionTitle from '$lib/components/section-title.svelte';
	import Section from '$lib/components/section.svelte';
	import * as AlertDialog from '$lib/components/ui/alert-dialog/index.js';
	import { Badge } from '$lib/components/ui/badge/index.js';
	import { Button } from '$lib/components/ui/button/index.js';
	import { Combobox } from '$lib/components/ui/combobox/index.js';
	import { Input } from '$lib/components/ui/input/index.js';
	import { Label } from '$lib/components/ui/label/index.js';
	import { Skeleton } from '$lib/components/ui/skeleton/index.js';
	import * as Table from '$lib/components/ui/table/index';
	import { getExchangeRatesContext } from '$lib/exchange-rates.svelte';
	import { logError } from '$lib/logger';
	import { m } from '$lib/paraglide/messages';
	import type {
		AccountsResponse,
		TransactionLabelsResponse,
		TransactionsResponse
	} from '$lib/pocketbase.schema';
	import { getPocketBaseContext } from '$lib/pocketbase.svelte';
	import { getTransactionRulesContext } from '$lib/transaction-rules.svelte';
	import { formatDate, sanitizeFromParam } from '$lib/utils';

	type Preview = {
		total: number;
		changes: number;
		labelAdditions: number;
		exclusions: number;
		fingerprint: string;
		transactions: TransactionsResponse<{
			account?: AccountsResponse;
			labels?: TransactionLabelsResponse[];
		}>[];
	};

	const PREVIEW_DEBOUNCE_MS = 300;

	let {
		ruleId,
		initial
	}: {
		ruleId: string | null;
		initial: {
			descriptionContains: string;
			account: string;
			label: string;
			excludeFromTotals: boolean;
		};
	} = $props();

	const pb = getPocketBaseContext();
	const auth = getAuthContext();
	const accountsContext = getAccountsContext();
	const exchangeRatesContext = getExchangeRatesContext();
	const rulesContext = getTransactionRulesContext();

	let descriptionContains = $state(untrack(() => initial.descriptionContains));
	let accountId = $state(untrack(() => initial.account));
	let labelId = $state(untrack(() => initial.label));
	let excludeFromTotals = $state(untrack(() => initial.excludeFromTotals));
	let isSaving = $state(false);

	let labelPicker: HTMLDivElement;

	let preview = $state<(Preview & { filters: string }) | null>(null);
	let previewRequest = $state(0);
	let isPreviewLoading = $state(false);
	let hasPreviewFailed = $state(false);
	let isConfirming = $state(false);
	let isApplying = $state(false);

	const text = $derived(descriptionContains.trim());
	const accounts = $derived(
		accountsContext.accounts.filter(
			(account) => account.canWrite && (!account.closed || account.id === initial.account)
		)
	);
	const isAccountValid = $derived(!accountId || accounts.some(({ id }) => id === accountId));
	const selectedAccount = $derived(accounts.find(({ id }) => id === accountId));
	const selectedLabel = $derived(rulesContext.labels.find(({ id }) => id === labelId));
	const isLabelValid = $derived(!labelId || Boolean(selectedLabel));
	const canSave = $derived(
		Boolean(text) &&
			isAccountValid &&
			isLabelValid &&
			(excludeFromTotals || Boolean(labelId)) &&
			!isSaving &&
			!isApplying
	);
	const filters = $derived(JSON.stringify([text, accountId]));
	// The actions only change how many matches an update would touch, so their rows stay on screen
	const isMatchesLoading = $derived(isPreviewLoading && preview?.filters !== filters);
	const canApply = $derived(
		Boolean(preview?.changes) && !isPreviewLoading && isAccountValid && isLabelValid && !isSaving
	);
	const previewTitle = $derived.by(() => {
		if (isMatchesLoading || !preview?.total) return m.transactions_rules_preview_section_title();
		return preview.total === 1
			? m.transactions_rules_preview_section_title_one()
			: m.transactions_rules_preview_section_title_other({ count: preview.total });
	});
	const isAlreadyApplied = $derived(
		Boolean(preview?.total) &&
			!preview?.changes &&
			!isPreviewLoading &&
			(excludeFromTotals || Boolean(labelId))
	);
	const applySummary = $derived.by(() => {
		if (!preview) return '';
		const { changes, labelAdditions, exclusions } = preview;
		const label = selectedLabel?.name ?? '';
		const scope = selectedAccount
			? m.transactions_rules_apply_confirm_scope_account({ account: selectedAccount.name })
			: m.transactions_rules_apply_confirm_scope_all();
		if (!exclusions) return m.transactions_rules_apply_confirm_label({ label, scope });
		if (!labelAdditions) return m.transactions_rules_apply_confirm_exclude({ scope });
		if (labelAdditions === changes && exclusions === changes) {
			return m.transactions_rules_apply_confirm_both({ label, scope });
		}
		return m.transactions_rules_apply_confirm_mixed({
			labeled: labelAdditions,
			label,
			excluded: exclusions,
			scope
		});
	});
	const returnPath = $derived(
		sanitizeFromParam(page.url.searchParams.get('from')) ?? resolve('/transactions/rules')
	);

	$effect(() => {
		void previewRequest;
		const body = {
			descriptionContains: text,
			account: accountId,
			label: labelId,
			excludeFromTotals
		};
		const requestedFilters = filters;
		hasPreviewFailed = false;
		if (!body.descriptionContains) {
			preview = null;
			isPreviewLoading = false;
			return;
		}

		isPreviewLoading = true;
		let isCurrent = true;
		const timer = setTimeout(async () => {
			try {
				const result = await pb.authedClient.send<Preview>(
					'/api/canutin/transaction-rules/preview',
					{ method: 'POST', body, requestKey: 'transactionRules:preview' }
				);
				if (!isCurrent) return;
				preview = { ...result, filters: requestedFilters };
			} catch (error) {
				if (!isCurrent || (error instanceof ClientResponseError && error.isAbort)) return;
				logError('transactionRules', 'preview', error);
				preview = null;
				hasPreviewFailed = true;
			}
			isPreviewLoading = false;
		}, PREVIEW_DEBOUNCE_MS);

		return () => {
			isCurrent = false;
			clearTimeout(timer);
		};
	});

	async function handleApply() {
		if (!canApply || !preview || isApplying) return;
		isApplying = true;

		try {
			const { updated } = await pb.authedClient.send<{ updated: number }>(
				'/api/canutin/transaction-rules/apply',
				{
					method: 'POST',
					body: {
						descriptionContains: text,
						account: accountId,
						label: labelId,
						excludeFromTotals,
						fingerprint: preview.fingerprint
					}
				}
			);
			toast.success(
				updated === 1
					? m.transactions_batch_update_success_one()
					: m.transactions_batch_update_success_other({ count: updated })
			);
		} catch (error) {
			if (error instanceof ClientResponseError && error.status === 409) {
				toast.warning(m.transactions_rules_apply_stale());
			} else {
				logError('transactionRules', 'apply', error);
				toast.error(m.transactions_rules_apply_failed());
			}
		} finally {
			isConfirming = false;
			isApplying = false;
			previewRequest++;
		}
	}

	async function handleSubmit() {
		if (!canSave) return;
		isSaving = true;

		try {
			const collection = pb.authedClient.collection('transactionRules');
			const rule = {
				descriptionContains: text,
				account: accountId,
				label: labelId,
				excludeFromTotals
			};
			if (ruleId) {
				await collection.update(ruleId, rule);
				toast.success(m.transactions_rules_edit_success());
			} else {
				await collection.create({ ...rule, owner: auth.currentUserId });
				toast.success(m.transactions_rules_add_success());
			}
			await rulesContext.refresh();
			// eslint-disable-next-line svelte/no-navigation-without-resolve -- sanitized dynamic ?from= redirect
			await goto(returnPath);
		} catch (error) {
			logError('transactionRules', 'save', error);
			toast.error(ruleId ? m.transactions_rules_edit_failed() : m.transactions_rules_add_failed());
		} finally {
			isSaving = false;
		}
	}
</script>

<Section>
	<SectionTitle title={m.transactions_section_details()} />
	<div class="full-bleed border-border overflow-hidden rounded border">
		<form
			onsubmit={(event) => {
				event.preventDefault();
				handleSubmit();
			}}
			class="space-y-0"
		>
			<Fieldset isFirst={true}>
				<FormFieldRow>
					<Label for="description" class="justify-start pr-0 md:justify-end"
						>{m.transactions_label_description()}</Label
					>
					<Input
						id="description"
						bind:value={descriptionContains}
						autocomplete="off"
						maxlength={256}
						placeholder={m.transactions_search_placeholder()}
						required
					/>
				</FormFieldRow>

				<FormFieldRow>
					<Label for="account" class="justify-start pr-0 md:justify-end"
						>{m.transactions_label_account()}</Label
					>
					<AccountPicker
						{accounts}
						bind:value={accountId}
						id="account"
						placeholder={isAccountValid
							? m.transactions_filter_account_all()
							: m.transactions_account_select_placeholder()}
						clearLabel={m.transactions_filter_account_clear()}
						onClear={() => (accountId = '')}
					/>
				</FormFieldRow>
			</Fieldset>

			<Fieldset>
				<FormFieldRow>
					<Label class="justify-start pr-0 md:justify-end">{m.transactions_label_mark_as()}</Label>
					<CheckboxLabel
						id="exclude-from-totals"
						bind:checked={excludeFromTotals}
						label={m.transactions_label_excluded_from_totals()}
					/>
				</FormFieldRow>

				<FormFieldRow>
					<div class="flex flex-row items-baseline gap-2 md:flex-col md:items-end md:gap-1">
						<Label for="label" class="justify-start pr-0 md:justify-end"
							>{m.transactions_rules_label_apply_label()}</Label
						>
						<span class="text-muted-foreground text-sm">{m.transactions_text_optional()}</span>
					</div>
					<div bind:this={labelPicker} class="relative min-w-0">
						<Combobox
							type="single"
							id="label"
							bind:value={labelId}
							items={rulesContext.labels.map(({ id, name }) => ({ value: id, label: name }))}
							placeholder={m.transactions_rules_label_placeholder()}
							emptyText={m.transactions_rules_label_empty()}
							triggerClass={labelId ? '*:first:pr-6' : undefined}
						/>
						{#if labelId}
							<ClearButton
								class="absolute top-1/2 right-8.25 -translate-y-1/2"
								onclick={() => {
									labelId = '';
									labelPicker.querySelector('button')?.focus();
								}}
								aria-label={m.transactions_rules_label_clear()}
							/>
						{/if}
					</div>
				</FormFieldRow>
			</Fieldset>

			<footer
				class="border-border bg-border flex justify-between gap-2 border-t p-2 max-md:px-4 max-sm:flex-col"
			>
				<div class="flex items-center gap-3">
					<AlertDialog.Root bind:open={isConfirming}>
						<AlertDialog.Trigger disabled={!canApply}>
							{#snippet child({ props })}
								<Button
									{...props}
									variant="secondary"
									aria-describedby={isAlreadyApplied ? 'already-applied' : undefined}
								>
									{m.transactions_rules_apply_button()}
								</Button>
							{/snippet}
						</AlertDialog.Trigger>
						<AlertDialog.Content escapeKeydownBehavior={isApplying ? 'ignore' : 'close'}>
							<AlertDialog.Header>
								<AlertDialog.Title>
									{preview?.changes === 1
										? m.transactions_rules_apply_confirm_title_one()
										: m.transactions_rules_apply_confirm_title_other({
												count: preview?.changes ?? 0
											})}
								</AlertDialog.Title>
								<AlertDialog.Description class="wrap-anywhere">
									{applySummary}
									{#if preview?.exclusions}
										{m.transactions_rules_apply_confirm_balances()}
									{/if}
									{m.transactions_rules_apply_confirm_warning()}
								</AlertDialog.Description>
							</AlertDialog.Header>
							<AlertDialog.Footer>
								<AlertDialog.Cancel disabled={isApplying} aria-disabled={isApplying}>
									{m.transactions_rules_button_cancel()}
								</AlertDialog.Cancel>
								<Button
									class="relative"
									aria-disabled={isApplying}
									aria-busy={isApplying}
									onclick={handleApply}
								>
									<span class={isApplying ? 'opacity-0' : ''}>{m.transactions_batch_apply()}</span>
									{#if isApplying}
										<span class="absolute inset-0 grid place-items-center">
											<LoaderCircleIcon class="animate-spin" />
										</span>
									{/if}
								</Button>
							</AlertDialog.Footer>
						</AlertDialog.Content>
					</AlertDialog.Root>
					{#if isAlreadyApplied}
						<p id="already-applied" class="text-muted-foreground text-sm" role="status">
							{m.transactions_rules_apply_unchanged()}
						</p>
					{/if}
				</div>
				<div class="flex justify-end gap-2">
					<Button variant="secondary" href={returnPath}
						>{m.transactions_rules_button_cancel()}</Button
					>
					<Button type="submit" disabled={!canSave}
						>{ruleId ? m.transactions_button_save() : m.transactions_button_add()}</Button
					>
				</div>
			</footer>
		</form>
	</div>
</Section>

<Section>
	<SectionTitle title={previewTitle} />
	{#if !text}
		<Empty class="full-bleed">{m.transactions_rules_preview_no_text()}</Empty>
	{:else if hasPreviewFailed}
		<Empty class="full-bleed">{m.transactions_rules_preview_failed()}</Empty>
	{:else if isMatchesLoading || !preview}
		<Skeleton class="h-64" showSpinner />
	{:else if preview.total === 0}
		<Empty class="full-bleed">{m.transactions_rules_preview_empty()}</Empty>
	{:else}
		<div class="full-bleed bg-background overflow-hidden rounded-sm shadow-md">
			<Table.Root class="pin-last-column">
				<Table.Header>
					<Table.Row>
						<Table.Head>{m.transactions_table_header_date()}</Table.Head>
						<Table.Head>{m.transactions_table_header_description()}</Table.Head>
						<Table.Head>{m.transactions_table_header_labels()}</Table.Head>
						<Table.Head>{m.transactions_table_header_account()}</Table.Head>
						<Table.Head class="text-right">{m.transactions_table_header_amount()}</Table.Head>
					</Table.Row>
				</Table.Header>
				<Table.Body>
					{#each preview.transactions as transaction (transaction.id)}
						{@const account = transaction.expand?.account}
						{@const currency = account?.currency ?? 'USD'}
						{@const conversion = exchangeRatesContext.convert(
							transaction.value,
							currency,
							transaction.date
						)}
						<Table.Row class={transaction.excluded ? 'bg-muted/30' : ''}>
							<Table.Cell
								class="text-muted-foreground font-mono whitespace-nowrap uppercase tabular-nums"
							>
								{formatDate(transaction.date)}
							</Table.Cell>
							<Table.Cell>
								<span
									class="cell-truncate text-foreground/90 text-sm font-medium"
									title={transaction.description}>{transaction.description}</span
								>
							</Table.Cell>
							<Table.Cell>
								{#if transaction.expand?.labels?.length}
									<div class="flex flex-wrap gap-2 max-sm:max-w-[18ch]">
										{#each transaction.expand.labels as { id, name } (id)}
											<Badge variant="outline">{name}</Badge>
										{/each}
									</div>
								{:else}
									<span class="text-muted-foreground text-xs">~</span>
								{/if}
							</Table.Cell>
							<Table.Cell>
								<span class="cell-truncate text-foreground/80 text-sm" title={account?.name}
									>{account?.name ?? '~'}</span
								>
							</Table.Cell>
							<Table.Cell
								class={[
									'text-right whitespace-nowrap tabular-nums',
									transaction.excluded || transaction.value === 0
										? 'text-muted-foreground'
										: transaction.value > 0
											? 'text-cash'
											: 'text-debt'
								]}
							>
								<Currency
									value={conversion.value}
									decimalScale={2}
									isConverted={conversion.isConverted}
									isUnconverted={conversion.isUnconverted}
									missingCurrency={conversion.missingCurrency}
									nativeCurrency={currency}
									nativeValue={transaction.value}
								/>
							</Table.Cell>
						</Table.Row>
					{/each}
				</Table.Body>
			</Table.Root>
		</div>
	{/if}
</Section>
