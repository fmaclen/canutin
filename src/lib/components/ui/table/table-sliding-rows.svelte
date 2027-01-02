<script lang="ts" generics="T extends { id: string }">
	import type { Snippet } from 'svelte';

	import { slideToPlace } from '$lib/components/live-motion';
	import { cn } from '$lib/utils.js';

	import { tableRowClasses } from './table-row.svelte';

	let {
		rows,
		isSettled,
		rowClass,
		children
	}: { rows: T[]; isSettled: boolean; rowClass?: (row: T) => string; children: Snippet<[T]> } =
		$props();
</script>

{#each rows as row (`${row.id}|${isSettled}`)}
	<tr
		data-slot="table-row"
		class={cn(tableRowClasses, 'bg-background', rowClass?.(row))}
		animate:slideToPlace
	>
		{@render children(row)}
	</tr>
{/each}
