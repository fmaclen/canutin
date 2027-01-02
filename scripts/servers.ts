// Offsets from PB_PORT rather than more .env entries, so existing worktrees need no new setup.
export function serverPorts(pocketbase: number) {
	return {
		dev: pocketbase,
		fakePlaid: pocketbase + 1,
		test: pocketbase + 2,
		preview: pocketbase + 3
	};
}

export function getServers() {
	const ports = serverPorts(Number(process.env.PB_PORT || 42070));
	const superuserEmail = process.env.PB_SUPERUSER_EMAIL || 'superadmin@example.com';
	return {
		dev: { port: ports.dev, dataDir: 'pb_data', superuserEmail },
		preview: { port: ports.preview, dataDir: 'pb_data_preview', superuserEmail },
		// Tests wipe whatever they sign in to. This superuser exists in no other database, so a
		// misdirected run is refused instead of emptying it.
		test: {
			port: ports.test,
			dataDir: 'pb_data_test',
			superuserEmail: 'playwright@example.com'
		}
	};
}
