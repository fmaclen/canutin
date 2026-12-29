// Builds ./canutin (canutin.exe for Windows): one executable carrying the frontend and migrations.
// GOOS and GOARCH pick another platform; APP_VERSION stamps a release.
import { spawnSync } from 'node:child_process';
import { cpSync, rmSync } from 'node:fs';
import path from 'node:path';

const projectRoot = path.join(import.meta.dirname, '..');
const pbDir = path.join(projectRoot, 'pocketbase');

function run(command: string, args: string[], cwd: string) {
	const { error, status } = spawnSync(command, args, {
		cwd,
		stdio: 'inherit',
		env: { ...process.env, CGO_ENABLED: '0' }
	});
	if (error) throw error;
	if (status !== 0) process.exit(status ?? 1);
}

run('bun', ['run', 'build'], projectRoot);

// Go can only embed files from inside its own package
const frontendDir = path.join(pbDir, 'frontend');
rmSync(frontendDir, { recursive: true, force: true });
cpSync(path.join(projectRoot, 'build'), frontendDir, { recursive: true });

const targetOs = process.env.GOOS || (process.platform === 'win32' ? 'windows' : process.platform);
const version = process.env.APP_VERSION || 'dev';
run(
	'go',
	[
		'build',
		'-trimpath',
		'-tags',
		'standalone',
		'-ldflags',
		`-s -w -X main.appVersion=${version}`,
		'-o',
		path.join(projectRoot, targetOs === 'windows' ? 'canutin.exe' : 'canutin'),
		'.'
	],
	pbDir
);
