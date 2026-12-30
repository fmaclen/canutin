<script lang="ts">
	import CheckIcon from '@lucide/svelte/icons/check';
	import CopyIcon from '@lucide/svelte/icons/copy';
	import { toast } from 'svelte-sonner';

	import { Input } from '$lib/components/ui/input/index.js';
	import { logError } from '$lib/logger';
	import { m } from '$lib/paraglide/messages';

	let { id, value }: { id: string; value: string } = $props();

	let copied = $state(false);

	async function copyValue() {
		try {
			await navigator.clipboard.writeText(value);
			copied = true;
			setTimeout(() => (copied = false), 2000);
		} catch (error) {
			// The clipboard API only exists in secure contexts, so a server reached over plain HTTP
			// from another machine lands here; the field stays selectable for copying by hand
			logError('copyField', 'copy_value', error);
			toast.error(m.ui_copy_failed());
		}
	}
</script>

<!-- Browsers save what form fields hold so they can restore a closed tab, which would write a
     secret shown here to disk; `autocomplete="off"` keeps the field out of that -->
<div class="relative">
	<Input {id} readonly {value} autocomplete="off" spellcheck="false" class="pr-9" />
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
