---
name: verify
description: Local verification workflow - quality checks, running Playwright tests against local PocketBase
---

# Verify

## Overview

Before handing work off (see [commits-and-prs.md](../commits-and-prs/SKILL.md)), verify locally; Canutin has no preview-deployment system.

## Local Servers

Manual QA uses the task's one `bun run dev` server, with hot reload, seeded data, and one-click sign-in. Leave it running: Playwright, builds, and quality checks do not touch its data or its open pages. Start command, link, and when a packaged preview is warranted: [local-servers](../local-servers/SKILL.md).

## Quality Check

```bash
bun run quality
```

This runs Prettier, ESLint, and svelte-check. Resolve all errors before committing. On a fresh worktree, run `bunx @inlang/paraglide-js compile --project ./project.inlang --outdir ./src/lib/paraglide` once if svelte-check can't find `$lib/paraglide/messages` — `bun run dev` compiles its own copy elsewhere.

## Running Tests

```bash
bun run test --project=desktop -- e2e/your-test.test.ts
bun run test --project=mobile  -- e2e/your-test.test.ts
```

Both projects are required before pushing. See [testing.md](../testing/SKILL.md) for conventions.

## Reset When Needed

```bash
bun run pb:reset
```

Wipes the PocketBase dev database. The next `bun run dev` recreates it with the superuser and the demo account.

## See Also

- [testing.md](../testing/SKILL.md) - Playwright conventions
- [commits-and-prs.md](../commits-and-prs/SKILL.md) - PR handoff
- [failure-discipline.md](../failure-discipline/SKILL.md) - What to do when something fails
