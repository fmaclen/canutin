<script lang="ts">
	import { onDestroy } from 'svelte';

	import { getAuthContext } from '$lib/auth.svelte';
	import { getPocketBaseContext } from '$lib/pocketbase.svelte';
	import { setTransactionRulesContext } from '$lib/transaction-rules.svelte';

	const rulesContext = setTransactionRulesContext(
		getPocketBaseContext(),
		getAuthContext().currentUserId
	);

	onDestroy(() => {
		rulesContext.dispose();
	});

	let { children } = $props();
</script>

{@render children()}
