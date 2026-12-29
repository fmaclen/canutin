import { logError } from '$lib/logger';
import { SERVER_TIME_HEADER } from '$lib/pocketbase.svelte';

import type { LayoutLoad } from './$types';

export const ssr = false;

// A null config sends the layout to its failure screen. Throwing instead would skip the layout and
// land on SvelteKit's static error page, which cannot be translated.
export const load = (async ({ fetch }) => {
	try {
		const response = await fetch('/api/canutin/config');
		if (!response.ok) throw new Error(`Configuration request returned status ${response.status}`);

		const config: unknown = await response.json();
		if (
			typeof config !== 'object' ||
			config === null ||
			!('demoEnabled' in config) ||
			typeof config.demoEnabled !== 'boolean' ||
			!('plausibleDomain' in config) ||
			typeof config.plausibleDomain !== 'string' ||
			!('plausibleScriptUrl' in config) ||
			typeof config.plausibleScriptUrl !== 'string' ||
			!('setupReady' in config) ||
			typeof config.setupReady !== 'boolean'
		) {
			throw new Error('Invalid app configuration');
		}

		return {
			config: {
				demoEnabled: config.demoEnabled,
				plausibleDomain: config.plausibleDomain,
				plausibleScriptUrl: config.plausibleScriptUrl,
				setupReady: config.setupReady
			},
			serverTime: response.headers.get(SERVER_TIME_HEADER)
		};
	} catch (error) {
		logError('layout', 'load_config', error);
		return { config: null, serverTime: null };
	}
}) satisfies LayoutLoad;
