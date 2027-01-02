import { existsSync } from 'node:fs';
import { defineConfig, devices } from '@playwright/test';

import { plaidFakePort } from './e2e/plaid.helpers';
import { getServers } from './scripts/servers';

// Worktrees pin their ports in a repo-local .env; load it here so an unsourced
// shell still targets this checkout's servers instead of the defaults below.
// loadEnvFile never overrides variables already in the environment, so explicit
// exports still win.
const envFile = new URL('.env', import.meta.url);
if (existsSync(envFile)) process.loadEnvFile(envFile);

const isCI = process.env.CI === 'true';

// Recording a trace for every test costs time across the whole CI matrix, where only a
// retried test is worth inspecting. Locally retries are off, so a failure has to keep its
// own trace or there is nothing left to debug.
const trace = isCI ? 'on-first-retry' : 'retain-on-failure';

// API-tier specs assert over HTTP and never open a browser, so a viewport cannot change
// their outcome. They run once under the api project; desktop and mobile ignore them.
const API_TESTS = '**/*.api.test.ts';

const { port: TEST_PORT } = getServers().test;
const BASE_URL = `http://127.0.0.1:${TEST_PORT}`;

export default defineConfig({
	globalSetup: 'e2e/global.setup.ts',
	webServer: [
		{
			command: 'bun e2e/plaid.server.ts',
			port: plaidFakePort(),
			reuseExistingServer: false
		},
		{
			command: 'bun run build:binary && bun scripts/pb-server.ts test',
			port: TEST_PORT,
			// Compiling the executable without a Go cache takes longer than the default minute
			timeout: 180_000,
			reuseExistingServer: false,
			// The Plaid values come last on purpose: they must beat whatever credentials the
			// developer's .env holds so a test can never reach a real Plaid environment.
			env: {
				...process.env,
				PUBLIC_PLAYWRIGHT_TESTING: 'true',
				PUBLIC_DEMO_ENABLED: 'true',
				FX_FETCH_DISABLED: 'true',
				PLAID_CLIENT_ID: 'fake-client-id',
				PLAID_SECRET: 'fake-secret',
				PLAID_ENV: 'sandbox',
				PLAID_BASE_URL: `http://127.0.0.1:${plaidFakePort()}`
			}
		}
	],
	testDir: 'e2e',
	retries: isCI ? 2 : 0,
	// Two is what an ubuntu-latest runner sustains. Four oversubscribes its 4 vCPUs: the
	// headed WebKit mobile project starves against PocketBase and
	// xvfb, and mobile specs start failing on 30s action timeouts.
	workers: isCI ? 2 : undefined,
	projects: [
		{
			name: 'api',
			testMatch: API_TESTS
		},
		{
			name: 'desktop',
			testIgnore: API_TESTS,
			use: {
				...devices['Desktop Chrome'],
				baseURL: BASE_URL,
				trace,
				permissions: ['clipboard-read', 'clipboard-write']
			}
		},
		{
			name: 'mobile',
			testIgnore: API_TESTS,
			use: {
				...devices['iPhone 13'],
				baseURL: BASE_URL,
				trace,
				// WebKit crashes on headless Linux CI (EGL_NOT_INITIALIZED at page.goto); run it
				// headed under xvfb instead (see .github/workflows/test.yml).
				headless: !isCI
			}
		}
	]
});
