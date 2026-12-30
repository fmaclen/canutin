<script lang="ts">
	import CheckIcon from '@lucide/svelte/icons/check';
	import CopyIcon from '@lucide/svelte/icons/copy';
	import EyeIcon from '@lucide/svelte/icons/eye';
	import EyeOffIcon from '@lucide/svelte/icons/eye-off';
	import { toast } from 'svelte-sonner';

	import { Input } from '$lib/components/ui/input/index.js';
	import { logError } from '$lib/logger';
	import { m } from '$lib/paraglide/messages';

	let { id, value, isSecret }: { id: string; value: string; isSecret: boolean } = $props();

	let copied = $state(false);
	let isShown = $state(false);

	async function copyValue() {
		try {
			await navigator.clipboard.writeText(value);
			copied = true;
			setTimeout(() => (copied = false), 2000);
		} catch (error) {
			// The clipboard API only exists in secure contexts, so a server reached over plain HTTP
			// from another machine lands here; the field can be selected and copied by hand, once a
			// secret is shown
			logError('copyField', 'copy_value', error);
			toast.error(m.ui_copy_failed());
		}
	}
</script>

<!-- Browsers save what form fields hold so they can restore a closed tab, which would write a
     secret shown here to disk; `autocomplete="off"` keeps the field out of that -->
<div class="relative">
	<Input
		{id}
		type={isSecret && !isShown ? 'password' : 'text'}
		readonly
		{value}
		autocomplete="off"
		spellcheck="false"
		class={isSecret ? 'pr-16' : 'pr-9'}
	/>
	{#if isSecret}
		<button
			type="button"
			onclick={() => (isShown = !isShown)}
			aria-label={isShown ? m.ui_hide() : m.ui_show()}
			class="text-muted-foreground hover:text-foreground absolute top-1/2 right-9.5 flex -translate-y-1/2 cursor-pointer items-center"
		>
			{#if isShown}
				<EyeOffIcon class="size-4" />
			{:else}
				<EyeIcon class="size-4" />
			{/if}
		</button>
	{/if}
	<button
		type="button"
		onclick={copyValue}
		aria-label={copied ? m.ui_copied() : m.ui_copy()}
		class="text-muted-foreground hover:text-foreground absolute top-1/2 right-2.5 flex -translate-y-1/2 cursor-pointer items-center"
	>
		{#if copied}
			<CheckIcon class="size-4" />
		{:else}
			<CopyIcon class="size-4" />
		{/if}
	</button>
</div>
