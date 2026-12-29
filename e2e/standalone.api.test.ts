import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import PocketBase from 'pocketbase';

import { DEFAULT_PASSWORD } from './pocketbase.helpers';

const EXECUTABLE = process.platform === 'win32' ? 'canutin.exe' : 'canutin';

test('the executable runs alone, keeps its data beside it and writes nothing else', async () => {
	// A download: one file in an empty folder, started from somewhere else
	const root = mkdtempSync(path.join(tmpdir(), 'canutin-standalone-'));
	const installDir = path.join(root, 'install');
	const workingDir = path.join(root, 'elsewhere');
	mkdirSync(installDir);
	mkdirSync(workingDir);
	const executable = path.join(installDir, EXECUTABLE);
	copyFileSync(EXECUTABLE, executable);

	// Nothing from the developer's environment, so a tool or setting it leans on would be missing
	const options = {
		cwd: workingDir,
		env: { TELEMETRY_DISABLED: 'true', FX_FETCH_DISABLED: 'true' }
	};
	const portFinder = createServer().listen(0, '127.0.0.1');
	await once(portFinder, 'listening');
	const address = portFinder.address();
	if (!address || typeof address === 'string') throw new Error('No free port');
	portFinder.close();
	const url = `http://127.0.0.1:${address.port}`;

	async function start() {
		const server = spawn(executable, ['serve', '--http', url.slice('http://'.length)], options);
		await expect
			.poll(() =>
				fetch(`${url}/api/health`).then(
					(response) => response.status,
					() => 0
				)
			)
			.toBe(200);
		return server;
	}

	const email = 'agatha@example.com';
	const superuser = spawnSync(
		executable,
		['superuser', 'upsert', 'owner@example.com', DEFAULT_PASSWORD],
		options
	);
	expect(superuser.status).toBe(0);

	let server = await start();
	try {
		// The frontend, including a deep link and the `_app` files it loads, comes from the executable
		const page = await (await fetch(url)).text();
		expect(await (await fetch(`${url}/settings/agents`)).text()).toBe(page);
		const scripts = [...page.matchAll(/"([^"]*\/_app\/immutable\/[^"]+\.js)"/g)];
		expect(scripts.length).toBeGreaterThan(0);
		for (const [, script] of scripts) {
			const asset = await fetch(new URL(script, url));
			expect(asset.status).toBe(200);
			expect(asset.headers.get('content-type')).toContain('javascript');
			expect(asset.headers.get('cache-control')).toContain('immutable');
		}
		expect((await fetch(`${url}/_app/immutable/missing.js`)).status).toBe(404);
		expect(await (await fetch(`${url}/_/`)).text()).toContain('PocketBase');
		expect(await (await fetch(`${url}/api/canutin/config`)).json()).toMatchObject({
			setupReady: true
		});

		// The migrations created the schema
		const admin = new PocketBase(url);
		await admin.collection('_superusers').authWithPassword('owner@example.com', DEFAULT_PASSWORD);
		await admin.collection('users').create({
			email,
			password: DEFAULT_PASSWORD,
			passwordConfirm: DEFAULT_PASSWORD
		});
		expect((await admin.collection('transactions').getList(1, 1)).totalItems).toBe(0);

		// In development a schema change is written out as a migration file; here it must not be
		await admin.collections.create({ name: 'scratch', type: 'base' });

		// Data outlives a restart
		server.kill();
		await once(server, 'exit');
		server = await start();
		await new PocketBase(url).collection('users').authWithPassword(email, DEFAULT_PASSWORD);
	} finally {
		server.kill();
		await once(server, 'exit');
	}

	expect(readdirSync(workingDir)).toEqual([]);
	expect(readdirSync(installDir).sort()).toEqual([EXECUTABLE, 'pb_data']);
	const dataFiles = readdirSync(path.join(installDir, 'pb_data'));
	expect(dataFiles).toContain('data.db');
	// `.notify` is PocketBase's own signal between processes that share a data directory
	expect(dataFiles.filter((file) => !/^((data|auxiliary)\.db|\.notify$)/.test(file))).toEqual([]);
	rmSync(root, { recursive: true });
});
