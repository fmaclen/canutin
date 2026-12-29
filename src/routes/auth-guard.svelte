<script lang="ts">
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import { getAuthContext } from '$lib/auth.svelte';
	import { getDemoContext } from '$lib/demo/demo.svelte';

	let { children } = $props();

	const auth = getAuthContext();
	const demo = getDemoContext();

	const pathname = $derived(page.url.pathname);
	const isAuthenticated = $derived(Boolean(auth.currentUserId));
	const isDemo = $derived(pathname === '/demo');
	const isGuestRoute = $derived(isDemo || pathname === '/auth' || pathname.startsWith('/auth/'));

	$effect(() => {
		const isRoot = pathname === '/';

		// Don't redirect away from /demo while demo is starting
		if (isDemo && demo.isStarting) {
			return;
		}

		// Decide desired target based on auth state and current location
		type Target = '/auth' | '/big-picture' | null;
		let target: Target = null;
		if (isAuthenticated) {
			// If already authenticated, avoid staying on guest routes or root
			if (isGuestRoute || isRoot) target = '/big-picture';
		} else {
			// If not authenticated, keep guest routes accessible; redirect others
			if (!isGuestRoute) target = '/auth';
		}

		if (target && pathname !== target) {
			goto(resolve(target), { replaceState: true });
		}
	});
</script>

<!-- Rebuilt for every user, so nothing one user loaded can still be on screen for the next -->
{#key auth.currentUserId}
	{#if isAuthenticated !== isGuestRoute}
		{@render children?.()}
	{/if}
{/key}
