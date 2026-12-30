<script lang="ts">
	import LoaderCircleIcon from '@lucide/svelte/icons/loader-circle';
	import { endOfDay, format, isPast, isValid, parseISO } from 'date-fns';
	import { ClientResponseError } from 'pocketbase';
	import { toast } from 'svelte-sonner';

	import CopyField from '$lib/components/copy-field.svelte';
	import Empty from '$lib/components/empty.svelte';
	import Fieldset from '$lib/components/fieldset.svelte';
	import FormFieldRow from '$lib/components/form-field-row.svelte';
	import SectionTitle from '$lib/components/section-title.svelte';
	import Section from '$lib/components/section.svelte';
	import * as AlertDialog from '$lib/components/ui/alert-dialog/index.js';
	import { Badge } from '$lib/components/ui/badge/index.js';
	import { Button } from '$lib/components/ui/button/index.js';
	import { Input } from '$lib/components/ui/input/index.js';
	import { Label } from '$lib/components/ui/label/index.js';
	import * as Select from '$lib/components/ui/select/index.js';
	import { Skeleton } from '$lib/components/ui/skeleton/index.js';
	import * as Table from '$lib/components/ui/table/index';
	import { DEMO_EMAIL } from '$lib/demo/demo.svelte';
	import { logError } from '$lib/logger';
	import { m } from '$lib/paraglide/messages';
	import { getPocketBaseContext } from '$lib/pocketbase.svelte';
	import { formatDateTime } from '$lib/utils';

	type ApiKeyScope = 'read' | 'write';

	// Dates are empty strings when the key never expires or was never used
	type ApiKey = {
		id: string;
		name: string;
		scope: ApiKeyScope;
		expiresAt: string;
		lastUsedAt: string;
		created: string;
	};

	const scopeLabels: Record<ApiKeyScope, () => string> = {
		read: m.settings_api_keys_scope_read,
		write: m.settings_api_keys_scope_write
	};

	const pb = getPocketBaseContext();

	const agentAccessUrl = $derived(pb.authedClient.buildURL('/api/canutin/skill'));
	const isDemoAccount = $derived(pb.authedClient.authStore.record?.email === DEMO_EMAIL);

	let keys: ApiKey[] = $state([]);
	let isLoading = $state(true);
	let hasFailed = $state(false);
	let isRevoking = $state(false);

	let name = $state('');
	let scope: ApiKeyScope = $state('read');
	let expiresOn = $state('');
	let isCreating = $state(false);
	// Held only while its dialog is open. Never log it, store it or put it in a URL.
	let secret = $state('');

	// A key works through the whole of the day picked, as that day falls where the user is
	const expiresAt = $derived(expiresOn ? endOfDay(parseISO(expiresOn)) : null);
	// Date fields can hold years of more than four digits, which don't parse
	const isExpiryValid = $derived(!expiresAt || isValid(expiresAt));

	$effect(() => {
		if (!isDemoAccount) void loadKeys();
	});

	async function loadKeys() {
		try {
			// The shared request key cancels an older load, so its answer can't replace a newer one
			const { items } = await pb.authedClient.send<{ items: ApiKey[] }>('/api/canutin/keys', {
				method: 'GET',
				requestKey: 'settingsAgents:list'
			});
			// The SDK turns a success whose body was cut short into an empty object
			if (!Array.isArray(items)) throw new Error('The answer holds no list of keys');
			keys = items;
			hasFailed = false;
		} catch (error) {
			if (error instanceof ClientResponseError && error.isAbort) return;
			// A list that may be out of date can't be trusted to show which keys still work
			hasFailed = true;
			pb.handleConnectionError(error, 'settingsAgents', 'load_keys');
		}
		isLoading = false;
	}

	async function handleCreate() {
		if (isCreating) return;
		isCreating = true;
		const userId = pb.authedClient.authStore.record?.id;

		try {
			const result = await pb.authedClient.send<{ key: ApiKey; secret: string }>(
				'/api/canutin/keys',
				{
					method: 'POST',
					body: { name: name.trim(), scope, expiresAt: expiresAt?.toISOString() ?? '' }
				}
			);
			if (typeof result.secret !== 'string' || !result.secret) {
				throw new Error('The answer holds no key');
			}
			secret = result.secret;
			name = '';
			scope = 'read';
			expiresOn = '';
			await loadKeys();
		} catch (error) {
			if (error instanceof ClientResponseError && error.isAbort) return;
			// Someone else may have signed in while the request was failing
			if (pb.authedClient.authStore.record?.id !== userId) return;
			logError('settingsAgents', 'create_key', error);
			if (error instanceof ClientResponseError && error.status >= 400 && error.status < 500) {
				toast.error(m.settings_api_keys_create_failed());
				return;
			}
			// Without a clear refusal the key may exist, and then it has to be revocable. The message
			// says what to do about it, so it stays long enough to be read.
			toast.error(m.settings_api_keys_create_unconfirmed(), { duration: 20_000 });
			await loadKeys();
		} finally {
			isCreating = false;
		}
	}

	async function handleRevoke(keyId: string) {
		if (isRevoking) return;
		isRevoking = true;

		try {
			await pb.authedClient.send(`/api/canutin/keys/${keyId}`, { method: 'DELETE' });
			toast.success(m.settings_api_keys_revoke_success());
			await loadKeys();
		} catch (error) {
			if (error instanceof ClientResponseError && error.isAbort) return;
			// Already revoked from another tab or device
			if (error instanceof ClientResponseError && error.status === 404) {
				await loadKeys();
				return;
			}
			logError('settingsAgents', 'revoke_key', error);
			toast.error(m.settings_api_keys_revoke_failed());
		} finally {
			isRevoking = false;
		}
	}
</script>

{#snippet lastUsed(key: ApiKey)}
	{key.lastUsedAt ? formatDateTime(key.lastUsedAt) : m.settings_api_keys_last_used_never()}
{/snippet}

{#snippet expires(key: ApiKey)}
	{#if !key.expiresAt}
		{m.settings_api_keys_expires_never()}
	{:else if isPast(key.expiresAt)}
		<Badge variant="warning">{m.settings_api_keys_expired()}</Badge>
	{:else}
		{formatDateTime(key.expiresAt)}
	{/if}
{/snippet}

<Section>
	<SectionTitle title={m.settings_agent_access_api_title()} />
	<div class="full-bleed border-border overflow-hidden rounded border">
		<Fieldset isFirst={true}>
			<FormFieldRow>
				<Label for="agent-access-url" class="justify-start pr-0 md:justify-end"
					>{m.settings_agent_access_url_label()}</Label
				>
				<CopyField id="agent-access-url" value={agentAccessUrl} />
			</FormFieldRow>
		</Fieldset>
	</div>
</Section>

<Section>
	<SectionTitle title={m.settings_api_keys_section_title()} />
	{#if isDemoAccount}
		<Empty class="full-bleed">
			{m.settings_api_keys_demo_unavailable()}
		</Empty>
	{:else if isLoading}
		<Skeleton class="h-32" showSpinner />
	{:else if hasFailed}
		<Empty class="full-bleed">
			{m.settings_api_keys_load_failed()}
		</Empty>
	{:else if keys.length === 0}
		<Empty class="full-bleed">
			{m.settings_api_keys_empty()}
		</Empty>
	{:else}
		<!-- Where the columns don't fit, their contents move under the key's name so that Revoke is always
		     on screen. The space left depends on the sidebar, so the table's own width decides. -->
		<div class="full-bleed bg-background @container overflow-hidden rounded-sm shadow-md">
			<Table.Root>
				<Table.Header class="hidden @4xl:table-header-group">
					<Table.Row>
						<Table.Head>{m.settings_api_keys_label_name()}</Table.Head>
						<Table.Head>{m.settings_api_keys_label_scope()}</Table.Head>
						<Table.Head>{m.settings_api_keys_table_header_last_used()}</Table.Head>
						<Table.Head>{m.settings_api_keys_label_expires()}</Table.Head>
						<Table.Head>{m.settings_api_keys_table_header_created()}</Table.Head>
						<Table.Head class="w-0"></Table.Head>
					</Table.Row>
				</Table.Header>
				<Table.Body>
					{#each keys as key (key.id)}
						<Table.Row>
							<Table.Cell class="py-3 text-sm wrap-anywhere max-sm:whitespace-normal @4xl:py-2">
								<span class="text-foreground/90 font-medium">{key.name}</span>
								<div class="text-foreground/80 mt-1 @4xl:hidden">{scopeLabels[key.scope]()}</div>
								<dl
									class="text-muted-foreground mt-1 grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 @4xl:hidden"
								>
									<dt>{m.settings_api_keys_table_header_last_used()}</dt>
									<dd>{@render lastUsed(key)}</dd>
									<dt>{m.settings_api_keys_label_expires()}</dt>
									<dd>{@render expires(key)}</dd>
									<dt>{m.settings_api_keys_table_header_created()}</dt>
									<dd>{formatDateTime(key.created)}</dd>
								</dl>
							</Table.Cell>
							<Table.Cell
								class="text-foreground/80 hidden text-sm whitespace-nowrap @4xl:table-cell"
							>
								{scopeLabels[key.scope]()}
							</Table.Cell>
							<Table.Cell
								class="text-muted-foreground hidden text-sm whitespace-nowrap @4xl:table-cell"
							>
								{@render lastUsed(key)}
							</Table.Cell>
							<Table.Cell
								class="text-muted-foreground hidden text-sm whitespace-nowrap @4xl:table-cell"
							>
								{@render expires(key)}
							</Table.Cell>
							<Table.Cell
								class="text-muted-foreground hidden text-sm whitespace-nowrap @4xl:table-cell"
							>
								{formatDateTime(key.created)}
							</Table.Cell>
							<Table.Cell class="w-0 py-3 text-right align-top @4xl:py-2 @4xl:align-middle">
								<AlertDialog.Root>
									<AlertDialog.Trigger disabled={isRevoking}>
										{#snippet child({ props })}
											<!-- The invisible edge makes the button 44px tall to a finger -->
											<Button
												{...props}
												variant="secondary"
												size="sm"
												class="relative after:absolute after:-inset-2 @4xl:after:hidden"
											>
												{m.settings_api_keys_revoke_button()}
											</Button>
										{/snippet}
									</AlertDialog.Trigger>
									<!-- A revocation can't be called back once sent, so the dialog stays until it ends -->
									<AlertDialog.Content escapeKeydownBehavior={isRevoking ? 'ignore' : 'close'}>
										<AlertDialog.Header>
											<AlertDialog.Title class="wrap-anywhere">
												{m.settings_api_keys_revoke_confirm_title({ name: key.name })}
											</AlertDialog.Title>
											<AlertDialog.Description>
												{m.settings_api_keys_revoke_confirm_description()}
											</AlertDialog.Description>
										</AlertDialog.Header>
										<AlertDialog.Footer>
											<AlertDialog.Cancel disabled={isRevoking} aria-disabled={isRevoking}>
												{m.settings_api_keys_revoke_confirm_cancel()}
											</AlertDialog.Cancel>
											<AlertDialog.Action
												class="relative"
												aria-disabled={isRevoking}
												aria-busy={isRevoking}
												onclick={() => handleRevoke(key.id)}
											>
												<span class={isRevoking ? 'opacity-0' : ''}>
													{m.settings_api_keys_revoke_button()}
												</span>
												{#if isRevoking}
													<span class="absolute inset-0 grid place-items-center">
														<LoaderCircleIcon class="animate-spin" />
													</span>
												{/if}
											</AlertDialog.Action>
										</AlertDialog.Footer>
									</AlertDialog.Content>
								</AlertDialog.Root>
							</Table.Cell>
						</Table.Row>
					{/each}
				</Table.Body>
			</Table.Root>
		</div>
	{/if}
</Section>

{#if !isDemoAccount}
	<Section>
		<SectionTitle title={m.settings_api_keys_create_section_title()} />
		<div class="full-bleed border-border overflow-hidden rounded border">
			<form
				onsubmit={(e) => {
					e.preventDefault();
					handleCreate();
				}}
				class="space-y-0"
			>
				<Fieldset isFirst={true}>
					<FormFieldRow>
						<Label for="key-name" class="justify-start pr-0 md:justify-end"
							>{m.settings_api_keys_label_name()}</Label
						>
						<Input id="key-name" bind:value={name} autocomplete="off" maxlength={100} required />
					</FormFieldRow>

					<FormFieldRow itemsAlignment="items-start">
						<Label
							id="key-scope-label"
							for="key-scope"
							class="justify-start pr-0 md:justify-end md:pt-2.5"
							>{m.settings_api_keys_label_scope()}</Label
						>
						<div class="space-y-1.5">
							<Select.Root type="single" bind:value={scope}>
								<Select.Trigger
									id="key-scope"
									aria-labelledby="key-scope-label"
									aria-describedby="key-scope-description"
									class="bg-background w-full"
								>
									{scopeLabels[scope]()}
								</Select.Trigger>
								<Select.Content>
									<Select.Item value="read">{m.settings_api_keys_scope_read()}</Select.Item>
									<Select.Item value="write">{m.settings_api_keys_scope_write()}</Select.Item>
								</Select.Content>
							</Select.Root>
							<p id="key-scope-description" class="text-muted-foreground text-sm">
								{scope === 'write'
									? m.settings_api_keys_scope_write_description()
									: m.settings_api_keys_scope_read_description()}
							</p>
						</div>
					</FormFieldRow>

					<FormFieldRow itemsAlignment="items-start">
						<div
							class="flex flex-row items-baseline gap-2 md:flex-col md:items-end md:gap-1 md:pt-2.5"
						>
							<Label for="key-expires" class="justify-start pr-0 md:justify-end"
								>{m.settings_api_keys_label_expires()}</Label
							>
							<span class="text-muted-foreground text-sm">{m.accounts_text_optional()}</span>
						</div>
						<div class="space-y-1.5">
							<Input
								id="key-expires"
								type="date"
								bind:value={expiresOn}
								min={format(new Date(), 'yyyy-MM-dd')}
								max="9999-12-31"
								aria-describedby="key-expires-description"
							/>
							<p id="key-expires-description" class="text-muted-foreground text-sm">
								{#if !expiresAt}
									{m.settings_api_keys_expires_never_description()}
								{:else if isExpiryValid}
									{m.settings_api_keys_expires_description({ moment: formatDateTime(expiresAt) })}
								{/if}
							</p>
						</div>
					</FormFieldRow>
				</Fieldset>

				<footer class="border-border bg-border border-t p-2 max-md:px-4">
					<div class="flex justify-end">
						<Button type="submit" disabled={!name.trim() || !isExpiryValid || isCreating}
							>{m.settings_api_keys_create_button()}</Button
						>
					</div>
				</footer>
			</form>
		</div>
	</Section>
{/if}

<!-- Closing this loses the key for good, so Escape doesn't -->
<AlertDialog.Root open={secret !== ''}>
	<AlertDialog.Content escapeKeydownBehavior="ignore">
		<AlertDialog.Header>
			<AlertDialog.Title>{m.settings_api_keys_secret_title()}</AlertDialog.Title>
			<AlertDialog.Description>
				{m.settings_api_keys_secret_description()}
			</AlertDialog.Description>
		</AlertDialog.Header>
		<div class="space-y-1.5">
			<Label for="key-secret">{m.settings_api_keys_secret_label()}</Label>
			<CopyField id="key-secret" value={secret} />
		</div>
		<AlertDialog.Footer>
			<Button onclick={() => (secret = '')}>{m.settings_api_keys_secret_done()}</Button>
		</AlertDialog.Footer>
	</AlertDialog.Content>
</AlertDialog.Root>
