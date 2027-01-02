<script module lang="ts">
	export const tableRowClasses =
		'hover:[&,&>svelte-css-wrapper]:[&>td]:bg-brand-secondary odd:[&>td]:bg-sidebar transition-colors [&>td]:h-11 [&>td]:border-b [&>td]:border-dashed last:[&>td]:border-b-0 last:[&>td:first-child]:rounded-bl-md last:[&>td:last-child]:rounded-br-md';
</script>

<script lang="ts">
	import type { HTMLAttributes } from 'svelte/elements';

	import { cn, type WithElementRef } from '$lib/utils.js';

	let {
		ref = $bindable(null),
		class: className,
		children,
		...restProps
	}: WithElementRef<HTMLAttributes<HTMLTableRowElement>> = $props();
</script>

<tr bind:this={ref} data-slot="table-row" class={cn(tableRowClasses, className)} {...restProps}>
	{@render children?.()}
</tr>
