import { existsSync } from 'node:fs';
import path from 'node:path';
import { paraglideVitePlugin } from '@inlang/paraglide-js';
import { sveltekit } from '@sveltejs/kit/vite';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'vite';

import pkg from './package.json';

// Vite runs under Node, which never sees the ports a worktree pinned in .env; load it
// here like playwright.config.ts does. Variables already in the environment still win.
const envFile = new URL('.env', import.meta.url);
if (existsSync(envFile)) process.loadEnvFile(envFile);

const messagesDir = path.resolve('src/lib/paraglide');
const devMessagesDir = process.env.DEV_OUT_DIR
	? path.resolve(process.env.DEV_OUT_DIR, 'generated/paraglide')
	: null;

export default defineConfig({
	envPrefix: ['VITE_', 'PUBLIC_PLAYWRIGHT_TESTING'],
	define: {
		// Release builds pass the version they publish; other builds use the one in package.json.
		__APP_VERSION__: JSON.stringify(process.env.APP_VERSION || pkg.version)
	},
	plugins: [
		devMessagesDir
			? {
					name: 'dev-messages',
					enforce: 'pre',
					resolveId(source, importer, options) {
						const target = path.resolve(path.dirname(importer ?? ''), source);
						if (!target.startsWith(messagesDir + path.sep)) return;
						return this.resolve(target.replace(messagesDir, devMessagesDir), importer, options);
					}
				}
			: null,
		tailwindcss(),
		sveltekit(),
		paraglideVitePlugin({
			project: './project.inlang',
			outdir: devMessagesDir ?? messagesDir
		})
	],
	// Loopback IPv4 with strict ports: a slot collision fails instead of drifting, and
	// `dev-link` can proxy the port to the tailnet, whose Host header Vite must accept.
	server: {
		host: '127.0.0.1',
		port: Number(process.env.VITE_PORT ?? 5173),
		strictPort: true,
		allowedHosts: ['.ts.net'],
		watch: { ignored: [path.resolve('.svelte-kit/**')] },
		proxy: {
			'/api': `http://127.0.0.1:${process.env.PB_PORT ?? 42070}`,
			'^/_($|/)': `http://127.0.0.1:${process.env.PB_PORT ?? 42070}`
		}
	}
});
