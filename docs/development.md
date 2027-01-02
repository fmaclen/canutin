# Developing Canutin

Canutin is built with SvelteKit, PocketBase, and Bun. Install [Bun](https://bun.sh) and [Go](https://go.dev/dl/), then check that everything works:

```bash
bun install && bunx playwright install && bun run test
```

For local development, run `bun run dev`. To run Canutin the way it ships, use `bun run preview`. Both use development ports, set in `.env`, instead of `8090`. Development, previews, and tests each keep their own database, so they can run at the same time.

| Command                | Description                                                                |
| ---------------------- | -------------------------------------------------------------------------- |
| `bun run dev`          | Start PocketBase and Vite with a same-origin API proxy                     |
| `bun run build`        | Build the static app into `build/`                                         |
| `bun run build:binary` | Build the `canutin` executable                                             |
| `bun run preview`      | Build the executable and run it on a preview database                      |
| `bun run check`        | Type-check with svelte-check                                               |
| `bun run lint`         | Prettier check + ESLint                                                    |
| `bun run verify`       | Non-mutating gate: lint, type-check, and build                             |
| `bun run format`       | Auto-format with Prettier (writes files)                                   |
| `bun run quality`      | Format, lint, and type-check (writes files via format)                     |
| `bun run test`         | Build the executable and run Playwright against it                         |
| `bun run pb`           | Ensure and start PocketBase locally (dev)                                  |
| `bun run pb:import`    | Import a Canutin v1 vault, see the [migration guide](migrating-from-v1.md) |
| `bun run pb:reset`     | Reset (delete) the PocketBase dev database                                 |
