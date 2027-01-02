<script lang="ts">
	import { curveBumpX, line } from 'd3-shape';
	import { untrack } from 'svelte';
	import { cubicOut } from 'svelte/easing';
	import { prefersReducedMotion, Tween } from 'svelte/motion';

	import { LIVE_UPDATE_DURATION_MS } from './live-motion';

	let {
		points,
		layoutKey,
		color
	}: { points: Array<[number, number]>; layoutKey: string; color: string } = $props();

	const options = { duration: LIVE_UPDATE_DURATION_MS, easing: cubicOut };
	let drawn = $state.raw(new Tween(points, options));
	let drawnLayoutKey = '';
	$effect.pre(() => {
		if (layoutKey === drawnLayoutKey && !prefersReducedMotion.current) {
			untrack(() => drawn).set(points);
			return;
		}
		drawnLayoutKey = layoutKey;
		// A Tween set with no duration keeps running its older moves, which then win
		drawn = new Tween(points, options);
	});
</script>

<path d={line().curve(curveBumpX)(drawn.current)} fill="none" stroke={color} stroke-width={1.25} />
