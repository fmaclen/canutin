---
name: local-servers
description: The task's one hot-reload QA server, its seeded data and link; ports and databases for dev, tests and packaged previews; server ownership
---

# Local servers

## Ownership

In a checkout under `/.worktrees/` the slot's servers are yours: start, stop, and restart them as the work needs, following the fleet `worktree-dev` skill. Everywhere else, and for any listener whose process cwd is another checkout, the listener is the user's. Reuse it if healthy and never stop it.

## One QA server per task

QA runs on `bun run dev`: one server per task, left running until the task is done, tests included. Start it detached and publish only the Vite port:

```bash
set -a; source .env; set +a
mkdir -p temp
nohup bun run dev > temp/dev.log 2>&1 < /dev/null &
dev-link "$VITE_PORT"
```

Give the user that URL. **Try the demo** on the sign-in page signs in to the seeded example account; any `@example.com` user in the dev database also gets a one-click button there. To add one:

```bash
SEED_TARGET=dev bun -e "import('./e2e/pocketbase.helpers').then(m => m.seedUser('alice').then(u => console.log(u.email)))"
```

- Svelte, TypeScript, CSS, and message edits hot reload. A new route's `./$types` reach the editor after `bun run check`.
- A Go edit needs a restart of `bun run dev`, which rebuilds the binary. So does a migration file you did not create through the API.
- Every PocketBase start, and a daily job at 04:00 UTC, recreates the demo account's data. Put QA data that must survive under an `@example.com` user.

## Servers and data

Each server has its own port and its own database under `pocketbase/`, so they can run side by side. `PB_PORT` and `VITE_PORT` come from the checkout's generated `.env` (see [setup](../setup/SKILL.md)) and default to `42070` and `5173`; `scripts/servers.ts` derives the rest.

| Server              | Command           | Port          | Database          |
| ------------------- | ----------------- | ------------- | ----------------- |
| Vite                | `bun run dev`     | `VITE_PORT`   | proxies to dev    |
| Dev PocketBase      | `bun run dev`     | `PB_PORT`     | `pb_data`         |
| Fake Plaid          | `bun run test`    | `PB_PORT + 1` | in memory         |
| Test executable     | `bun run test`    | `PB_PORT + 2` | `pb_data_test`    |
| Packaged executable | `bun run preview` | `PB_PORT + 3` | `pb_data_preview` |

`bun run pb` starts the dev PocketBase without Vite, and `bun run pb:reset` deletes the dev database.

## Packaged preview

Use `bun run preview` only to check something the dev server cannot show: embedded files, the production bundle, startup of the executable. Stop it, and run `dev-link off` on its port if you published it, as soon as the check is done. Start it while no test run is building, because both write `build/` and `./canutin`.
