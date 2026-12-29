---
name: deployment
description: The standalone executable, its build and release workflow, runtime settings, and moving hosts off Docker 2.x
---

# Deployment

## Overview

Canutin ships as one executable, `canutin`, with the static SvelteKit app and the database migrations embedded in the custom PocketBase binary. GitHub Releases is the only place it is published; Docker images ended with 2.x. Releases are cut by semantic-release based on conventional commits.

## Files

| File                      | Purpose                                  |
| ------------------------- | ---------------------------------------- |
| `scripts/build-binary.ts` | Builds the executable that releases ship |
| `.releaserc.json`         | semantic-release config                  |
| `.github/workflows/`      | CI workflows (tests, release)            |

## Build

```bash
bun run build:binary
```

Writes `canutin` (`canutin.exe` for Windows) to the repository root. It builds the static frontend, copies it to `pocketbase/frontend/` because Go only embeds files inside its own package, and compiles with the `standalone` build tag and CGO off. `GOOS` and `GOARCH` cross-compile; `APP_VERSION`, without a leading `v`, stamps the version that `canutin --version`, Settings, and usage stats report.

The tag chooses between `pocketbase/files_standalone.go` and `pocketbase/files_dev.go`. Without it the binary reads the frontend and migrations from the checkout, so never ship one built with a plain `go build`.

## Release

Handled by semantic-release via the release workflow. Conventional commits drive the version bump:

- `feat:` → minor
- `fix:` → patch
- `BREAKING CHANGE:` footer → major

The footer is what counts: the commit parser cannot read `feat!:`, so that title without a footer releases nothing. Check the footer is still in the squash message before merging.

See [commits and PRs](../commits-and-prs/SKILL.md#type-prefix-decides-whether-the-change-deploys) for the supported types.

| Branch   | GitHub release             |
| -------- | -------------------------- |
| `master` | Stable, `X.Y.Z`            |
| `next`   | Prerelease, `X.Y.Z-next.N` |

Each release gets executables for Linux, macOS, and Windows on `amd64` and `arm64`, and a `checksums.txt`. They are attached only after every one has passed the workflow's smoke test on its own system, so the release exists for several minutes without them. If a job fails, use **Re-run failed jobs**; a full re-run finds nothing new to release. To test the executables without publishing, run the workflow by hand on a feature branch. On `master` or `next` a manual run publishes whatever is pending.

### Prereleases of the next major

`next` exists only while a major version is in progress. Leave it unprotected: the workflow pushes its release commit there with the default token.

1. **Open.** Create `next` from the current `master`. Its first run ends with "no new version is released".
2. **Start the major.** Merge the breaking PR into `next` before any other `feat:` or `fix:`; a fix that lands first is published as a prerelease of the current major. Done when `X.0.0-next.1` is a GitHub prerelease and the release marked Latest is still the last stable version.
3. **Keep stable separate.** Stable fixes go to `master` and release as usual. Bring them over by merging `master` into `next` with a merge commit, keeping `next`'s `version` when `package.json` conflicts.
4. **Promote.** Merge `master` into `next` one last time, drop the preview wording from `README.md` and `docs/installing.md`, then open a PR from `next` to `master`. A merge commit carries the footers across; a squash needs `BREAKING CHANGE:` in its message. Done when `X.0.0` is the latest release, then delete `next`.

## Updates

Nothing in this repo updates a running deployment. [Backups and upgrades](../../../docs/backups-and-upgrades.md) covers replacing the executable by hand.

New environment variables must stay optional with a safe default, because people replace the executable without touching their settings. A variable that cannot degrade gracefully belongs in a breaking-change release, where the notes call it out.

## Runtime

`canutin serve` is the whole server: static frontend, API, realtime updates, and admin UI from one process. It needs no other file or tool and writes only to its data directory, `pb_data` beside the executable wherever it is started from, or the one passed as `--dir`. It listens on PocketBase's default, `127.0.0.1:8090`, unless given `--http`.

A reverse proxy forwards the whole app domain to that port, including `/api/` and `/_/`, and supports long-lived realtime connections. Browser API requests use the same origin. Every host that reaches it exposes the admin UI, so access rules for `/_`, `/_/*`, and `/api/collections/_superusers/*` belong on all of them.

Moving a host off 2.x Docker is documented in [Migrating from v2](../../../docs/migrating-from-v2.md). Keep external host documentation describing what is actually running until that host is switched.

## Environment Variables

None is required, and no browser backend URL or frontend origin variable exists. Canutin reads these at startup and returns them from `/api/canutin/config`:

- `PUBLIC_DEMO_ENABLED` — `true` enables the demo account and its daily reset
- `PUBLIC_PLAUSIBLE_DOMAIN` — site domain registered in Plausible
- `PUBLIC_PLAUSIBLE_SCRIPT_URL` — full URL of the Plausible tracker script

Analytics loads only when both the domain and script URL are set.

At build time, `APP_VERSION` falls back to `package.json`'s version in Settings and to `dev` in the binary, and a `dev` binary never sends usage stats to the default endpoint. The release workflow passes the published version.

`PLAID_CLIENT_ID`, `PLAID_SECRET`, and `PLAID_ENV` must all be set to enable Plaid, as the [Plaid guide](../../../docs/plaid.md) describes. Use `sandbox` for development; credentials without an explicit environment are rejected.

### Usage stats

Release builds ping `https://telemetry.canutin.com/ping` daily (`docs/telemetry.md`). That host is the `telemetry/` Cloudflare Worker on the fmaclen account, attached to the `canutin.com` zone as a custom domain. It forwards each ping to the self-hosted Plausible on Greyhound through the `management.fernando.is` proxy, as a `ping` event on the `telemetry.canutin.com` site (admin at `plausible.fernando.is`).

- Deploy with `CLOUDFLARE_API_TOKEN=… bunx wrangler deploy` from `telemetry/`, using a short-lived token from the "Edit Cloudflare Workers" template scoped to the `canutin.com` zone. Delete the token afterwards.
- A payload change touches four places at once: `telemetryPayload` in `pocketbase/telemetry.go`, the worker's schema, `docs/telemetry.md`, and the site's custom properties in Plausible. Released installs keep sending the old shape, so bump `schema`, keep the worker accepting the old one, and deploy the worker before the release.
- The project's own instances on Greyhound (`~/projects/canutin/demo` and `next-canuto`) set `TELEMETRY_DISABLED` so they stay out of the numbers.

## Anti-patterns

- **Hand-editing production pb_data** — use the PocketBase admin UI or import API
- **Skipping conventional commits** — breaks semantic-release version inference
- **Running `bun run preview` or `bun run pb` in production** — they create the dev superuser; the executable on its own creates none

## See Also

- [pocketbase.md](../pocketbase/SKILL.md) - Backend runtime
- [code-quality.md](../code-quality/SKILL.md) - Conventional commits
