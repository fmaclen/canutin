---
name: deployment
description: Docker-based deployment, release workflow, semantic-release
---

# Deployment

## Overview

Canutin ships as a Docker image that bundles the static SvelteKit app and the custom PocketBase binary that serves it. Releases are cut by semantic-release based on conventional commits.

## Files

| File                 | Purpose                                                                  |
| -------------------- | ------------------------------------------------------------------------ |
| `Dockerfile`         | Multi-stage build: Go (PB) + Bun (SK); takes the `APP_VERSION` build arg |
| `docker-compose.yml` | Local / dev compose file                                                 |
| `.releaserc.json`    | semantic-release config                                                  |
| `.github/workflows/` | CI workflows (tests, release, image)                                     |

## Build

```bash
bun run build
```

Writes the static frontend to `build/`. The Docker build additionally compiles the PocketBase Go binary from `pocketbase/`.

## Release

Handled by semantic-release via the release workflow. Conventional commits drive the version bump:

- `feat:` → minor
- `fix:` → patch
- `BREAKING CHANGE:` footer → major

The footer is what counts: the commit parser cannot read `feat!:`, so that title without a footer releases nothing. Check the footer is still in the squash message before merging.

See [commits and PRs](../commits-and-prs/SKILL.md#type-prefix-decides-whether-the-change-deploys) for the supported types.

| Branch   | GitHub release             | Image tags                  |
| -------- | -------------------------- | --------------------------- |
| `master` | Stable, `X.Y.Z`            | `:X.Y.Z` and `:latest`      |
| `next`   | Prerelease, `X.Y.Z-next.N` | `:X.Y.Z-next.N` and `:next` |

### Prereleases of the next major

`next` exists only while a major version is in progress. Leave it unprotected: the workflow pushes its release commit there with the default token.

1. **Open.** Create `next` from the current `master`. Its first run ends with "no new version is released".
2. **Start the major.** Merge the breaking PR into `next` before any other `feat:` or `fix:`; a fix that lands first is published as a prerelease of the current major. Done when `X.0.0-next.1` is a GitHub prerelease and `:latest` still has the digest of the last stable version.
3. **Keep stable separate.** Stable fixes go to `master` and release as usual. Bring them over by merging `master` into `next` with a merge commit, keeping `next`'s `version` when `package.json` conflicts.
4. **Promote.** Merge `master` into `next` one last time, then open a PR from `next` to `master`. A merge commit carries the footers across; a squash needs `BREAKING CHANGE:` in its message. Done when `X.0.0` is the latest release, then delete `next`.

## Updates

Every release publishes a new image, but nothing in this repo updates a running deployment. Each host decides when to pull, and how it does that is host configuration, not repo configuration. The README documents the manual `docker compose pull` and an optional maintained Watchtower fork for anyone who wants updates applied automatically.

New environment variables must stay optional with a safe default, because a host that pulls unattended gets the new image without anyone touching its `.env`. A variable that cannot degrade gracefully belongs in a breaking-change release, where the notes call it out.

## Runtime

The container runs one process, the PocketBase binary with the project's compiled Go hooks, from `/app/pocketbase` on `:42070`. It serves the static frontend, API, realtime updates, and admin UI. There is no Node or Bun server in the image. The database lives in `/app/pocketbase/pb_data`; the frontend is in `/app/build`, matching the default `--publicDir ../build`.

A reverse proxy forwards the whole app domain to that port, including `/api/` and `/_/`, and supports long-lived realtime connections. Browser API requests use the same origin. Every host that reaches the container exposes the admin UI, so access rules for `/_`, `/_/*`, and `/api/collections/_superusers/*` belong on all of them.

Moving a host off the old two-service deployment is a coordinated cutover, documented in the [README](../../../README.md#migrating-an-existing-two-service-deployment). Keep external host documentation describing what is actually running until that host is switched.

## Environment Variables

None is required, and no browser backend URL or frontend origin variable exists. PocketBase reads these at runtime and returns them from `/api/canutin/config`:

- `PUBLIC_DEMO_ENABLED` — `true` enables the demo account and its daily reset
- `PUBLIC_PLAUSIBLE_DOMAIN` — site domain registered in Plausible
- `PUBLIC_PLAUSIBLE_SCRIPT_URL` — full URL of the Plausible tracker script

Analytics loads only when both the domain and script URL are set.

At build time the image takes one optional build arg:

- `APP_VERSION` — the version displayed in Settings. Defaults to `package.json`'s `version`; the release workflow passes the freshly published version because the Docker build checks out the commit before semantic-release bumps it.
  The same value is stamped into the PocketBase binary (`main.appVersion`); a build without it never sends anonymous usage stats to the default endpoint.

Additional variables depend on your deployment target and any custom Go hooks you've added; inspect the compose files.

### Plaid

The PocketBase container reads the Plaid credentials. Set these in the `.env` file beside the deployment's `docker-compose.yml`:

```dotenv
PLAID_CLIENT_ID=<client-id>
PLAID_SECRET=<secret>
PLAID_ENV=production
```

Set all three values to enable Plaid. Use `sandbox` for development and `production` for live data; credentials without an explicit environment are rejected.

Compose's `.env` file supplies substitution values; the `pocketbase.environment` mappings in the compose file pass them into the container. After changing them, recreate PocketBase with `docker compose up -d --force-recreate pocketbase`.

### Usage stats

Release builds ping `https://telemetry.canutin.com/ping` daily (`docs/telemetry.md`). That host is the `telemetry/` Cloudflare Worker on the fmaclen account, attached to the `canutin.com` zone as a custom domain. It forwards each ping to the self-hosted Plausible on Greyhound through the `management.fernando.is` proxy, as a `ping` event on the `telemetry.canutin.com` site (admin at `plausible.fernando.is`).

- Deploy with `CLOUDFLARE_API_TOKEN=… bunx wrangler deploy` from `telemetry/`, using a short-lived token from the "Edit Cloudflare Workers" template scoped to the `canutin.com` zone. Delete the token afterwards.
- A payload change touches four places at once: `telemetryPayload` in `pocketbase/telemetry.go`, the worker's schema, `docs/telemetry.md`, and the site's custom properties in Plausible. Released installs keep sending the old shape, so bump `schema`, keep the worker accepting the old one, and deploy the worker before the release.
- The project's own instances on Greyhound (`~/projects/canutin/demo` and `next-canuto`) set `TELEMETRY_DISABLED: 'true'` in their compose files so they stay out of the numbers.

## Anti-patterns

- **Hand-editing production pb_data** — use the PocketBase admin UI or import API
- **Skipping conventional commits** — breaks semantic-release version inference
- **Shipping dev superadmin credentials** — override `PB_SUPERUSER_EMAIL` / `PB_SUPERUSER_PASSWORD` in production

## See Also

- [pocketbase.md](../pocketbase/SKILL.md) - Backend runtime
- [code-quality.md](../code-quality/SKILL.md) - Conventional commits
