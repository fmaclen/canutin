import { spawnSync } from 'node:child_process';
import { expect, test } from '@playwright/test';
import PocketBase from 'pocketbase';

import { getServers } from '../scripts/servers';
import { DEFAULT_PASSWORD, PB_URL } from './pocketbase.helpers';

test('resetting data is refused outside the test server', async () => {
	const { dev, preview, test: testServer } = getServers();

	// Each database accepts only its own superuser, so a reset aimed at the wrong server cannot sign in
	for (const { superuserEmail } of [dev, preview]) {
		const signIn = new PocketBase(PB_URL)
			.collection('_superusers')
			.authWithPassword(superuserEmail, DEFAULT_PASSWORD);
		await expect(signIn).rejects.toMatchObject({ status: 400 });
	}

	// PB_PORT points the development target at the test server, so a regression here empties test data
	const reset = spawnSync(
		'bun',
		['-e', "await (await import('./e2e/pocketbase.helpers')).resetDatabase()"],
		{
			encoding: 'utf8',
			env: { ...process.env, SEED_TARGET: 'dev', PB_PORT: String(testServer.port) }
		}
	);
	expect(reset.status).not.toBe(0);
	expect(reset.stderr).toContain('resetDatabase only runs against the test server');
});
