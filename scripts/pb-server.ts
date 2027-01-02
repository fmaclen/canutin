// PocketBase setup and server launcher

import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fscore, { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { getServers } from './servers';

const projectRoot = process.cwd();
const pbDir = path.join(projectRoot, 'pocketbase');
const migrationsDir = path.join(pbDir, 'pb_migrations');
const TYPEGEN_OUT = path.join(projectRoot, 'src', 'lib', 'pocketbase.schema.ts');

const mode = process.argv[2];
if (mode !== 'dev' && mode !== 'preview' && mode !== 'test') {
	throw new Error('Usage: bun scripts/pb-server.ts <dev|preview|test>');
}
const { port, dataDir: dataDirName, superuserEmail } = getServers()[mode];
const dataDir = path.join(pbDir, dataDirName);

function log(msg: string) {
	console.log(`[pocketbase] ${msg}`);
}

function error(msg: string) {
	console.error(`[pocketbase] ERROR: ${msg}`);
}

function getBinaryName() {
	return process.platform === 'win32' ? 'pocketbase-custom.exe' : 'pocketbase-custom';
}

function getBinaryPath() {
	return path.join(pbDir, getBinaryName());
}

function goModHash() {
	try {
		const goMod = path.join(pbDir, 'go.mod');
		if (!existsSync(goMod)) return null;

		const hash = createHash('sha256');
		hash.update(readFileSync(goMod));

		const entries = readdirSync(pbDir);
		for (const entry of entries.sort()) {
			if (entry.endsWith('.go')) {
				hash.update(readFileSync(path.join(pbDir, entry)));
			}
		}

		return hash.digest('hex').slice(0, 16);
	} catch {
		return null;
	}
}

function readBuildHash() {
	try {
		const hashFile = path.join(pbDir, '.build-hash');
		if (!existsSync(hashFile)) return null;
		return readFileSync(hashFile, 'utf8').trim();
	} catch {
		return null;
	}
}

function writeBuildHash(hash: string) {
	try {
		const hashFile = path.join(pbDir, '.build-hash');
		writeFileSync(hashFile, hash);
	} catch {
		/* ignore */
	}
}

function buildPocketBase() {
	log('Building custom PocketBase binary...');
	const res = spawnSync('go', ['build', '-o', getBinaryName()], {
		cwd: pbDir,
		stdio: 'inherit'
	});
	if (res.error) {
		throw new Error(`Failed to run go build: ${res.error.message}`);
	}
	if (res.status !== 0) {
		throw new Error(`go build failed with exit code ${res.status}`);
	}
	log('Build complete.');
}

async function ensurePocketBase() {
	const binPath = getBinaryPath();
	const currentHash = goModHash();
	const savedHash = readBuildHash();

	if (existsSync(binPath) && currentHash && currentHash === savedHash) {
		log(`Found up-to-date PocketBase binary at ${path.relative(projectRoot, binPath)}`);
		return binPath;
	}

	if (!existsSync(binPath)) {
		log('PocketBase binary not found. Building...');
	} else {
		log('Source files changed. Rebuilding...');
	}

	buildPocketBase();

	if (currentHash) {
		writeBuildHash(currentHash);
	}

	if (!existsSync(binPath)) {
		throw new Error('Build succeeded but binary not found.');
	}

	return binPath;
}

async function startPocketBase(binPath: string) {
	const host = process.env.PB_HOST || '127.0.0.1';
	const httpAddr = `${host}:${port}`;

	log(`Starting PocketBase server on http://${httpAddr}...`);
	const child = spawn(binPath, ['serve', '--http', httpAddr, '--dir', dataDir], {
		stdio: 'inherit',
		cwd: pbDir
	});

	const handleExit = (code?: number) => {
		try {
			child.kill('SIGINT');
		} catch {
			/* ignore */
		}
		process.exit(code ?? 0);
	};

	process.on('SIGINT', () => handleExit(130));
	process.on('SIGTERM', () => handleExit());
	process.on('exit', () => handleExit());

	child.on('exit', (code) => {
		process.exit(code ?? 0);
	});
}

function runMigrations(binPath: string) {
	log('Running database migrations...');
	const res = spawnSync(binPath, ['migrate', 'up', '--dir', dataDir], {
		cwd: pbDir,
		encoding: 'utf8'
	});
	if (res.status !== 0) {
		const out = `${res.stdout ?? ''}${res.stderr ?? ''}`.trim();
		throw new Error(`Failed to run migrations. ${out ? 'Details: ' + out : ''}`);
	}
}

async function upsertSuperuser(binPath: string) {
	const password = process.env.PB_SUPERUSER_PASSWORD || '123qweasdzxc';

	log('Ensuring superuser account exists (idempotent upsert)...');
	const res = spawnSync(
		binPath,
		['superuser', 'upsert', superuserEmail, password, '--dir', dataDir],
		{
			cwd: pbDir,
			encoding: 'utf8'
		}
	);
	if (res.status !== 0) {
		const out = `${res.stdout ?? ''}${res.stderr ?? ''}`.trim();
		throw new Error(`Failed to upsert superuser. ${out ? 'Details: ' + out : ''}`);
	}
}

function getTypegenBin() {
	const bin = process.platform === 'win32' ? 'pocketbase-typegen.cmd' : 'pocketbase-typegen';
	const candidate = path.join(projectRoot, 'node_modules', '.bin', bin);
	if (!existsSync(candidate)) {
		throw new Error(
			'pocketbase-typegen binary not found. Ensure it is installed in devDependencies.'
		);
	}
	return candidate;
}

function generateTypesFromServer() {
	const typegen = getTypegenBin();
	const host = process.env.PB_HOST || '127.0.0.1';
	const baseUrl = `http://${host}:${port}`;
	const password = process.env.PB_SUPERUSER_PASSWORD || '123qweasdzxc';

	log(`Generating types from ${baseUrl} -> ${path.relative(projectRoot, TYPEGEN_OUT)}`);
	const res = spawnSync(
		typegen,
		['--url', baseUrl, '--email', superuserEmail, '--password', password, '--out', TYPEGEN_OUT],
		{ stdio: 'inherit' }
	);
	return res.status ?? 1;
}

async function generateTypesWithRetry(retries = 20, delayMs = 750) {
	for (let i = 0; i < retries; i++) {
		const status = generateTypesFromServer();
		if (status === 0) return;
		await new Promise((r) => setTimeout(r, delayMs));
	}
	throw new Error('Failed to generate PocketBase types after multiple attempts.');
}

function watchMigrationsAndTypegen() {
	if (!existsSync(migrationsDir)) {
		log('No migrations directory found to watch for typegen updates.');
		return;
	}
	log(`Watching migrations for schema changes: ${path.relative(projectRoot, migrationsDir)}`);
	let timer: NodeJS.Timeout | null = null;
	const debounce = () => {
		if (timer) clearTimeout(timer);
		timer = setTimeout(async () => {
			try {
				await generateTypesWithRetry(5, 500);
			} catch (e) {
				error(`Typegen on change failed: ${(e as Error).message}`);
			}
		}, 300);
	};
	try {
		fscore.watch(migrationsDir, { persistent: true }, () => {
			debounce();
		});
	} catch (e) {
		error(`Failed to watch migrations: ${(e as Error).message}`);
	}
}

(async () => {
	try {
		log(`Host: ${os.platform()} ${os.arch()}`);
		// Outside development, run the packaged executable that `build:binary` leaves at the root
		const binPath =
			mode === 'dev'
				? await ensurePocketBase()
				: path.join(projectRoot, process.platform === 'win32' ? 'canutin.exe' : 'canutin');
		runMigrations(binPath);
		await upsertSuperuser(binPath);
		await startPocketBase(binPath);

		if (mode === 'dev') {
			try {
				await generateTypesWithRetry();
			} catch (e) {
				error((e as Error).message);
			}

			watchMigrationsAndTypegen();
		}
	} catch (e) {
		error((e as Error).message);
		process.exit(1);
	}
})();
