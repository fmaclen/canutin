import { flip } from 'svelte/animate';
import { prefersReducedMotion } from 'svelte/motion';

export const LIVE_UPDATE_DURATION_MS = 500;

// Plain `flip` would stretch the text of an element whose size changed
export function slideToPlace(node: Element, { from, to }: { from: DOMRect; to: DOMRect }) {
	return flip(
		node,
		{ from: new DOMRect(from.x, from.y, to.width, to.height), to },
		{
			duration: (distance) =>
				distance && !prefersReducedMotion.current ? LIVE_UPDATE_DURATION_MS : 0
		}
	);
}
