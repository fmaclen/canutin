---
name: commits-and-prs
description: 'How to commit, push, and open PRs in this repo'
---

# Commits and PRs

Use the `gh` CLI for all GitHub operations. The repo is private and the client is authenticated.

For destructive operations, get explicit approval naming the target.

## Type prefix decides whether the change deploys

Semantic-release only cuts a release - and therefore a production deploy and tag - for `feat:` and `fix:`. A `chore:` PR merges but **does not deploy and does not get tagged**.

| Type     | Use for                                             | Deploys + tags? |
| -------- | --------------------------------------------------- | --------------- |
| `feat:`  | New user-visible behavior or capability             | Yes             |
| `fix:`   | Bug fix that corrects existing behavior             | Yes             |
| `chore:` | Internal-only changes: skills, dev docs, CI, config | No              |

If the change needs to reach production, it must be `feat:` or `fix:`. Reserve `chore:` for maintenance that genuinely should not deploy.

Do not use `refactor`, `docs`, `test`, `perf`, `style`, or other conventional-commit types unless the repo configuration changes to support them.

This applies to commit messages and PR titles equally; PRs are squash-merged and the PR title becomes the merge commit.

## Commit hygiene

- Never mention AI tools in commits.
- Never add `Co-Authored-By` lines.
- Never commit secrets. If one slipped in, stop and tell the user before pushing.

## PR title

Same `type: description` format as commits. Before writing, run `gh pr list --state merged --limit 5` and match the existing style.

## PR description

- Four to six high-level bullets describing what the PR is about.
- No section headings - no `## Summary`, no `## Verification`, no `## Testing`.
- No file-by-file change lists, flow diagrams, or test commands. Detailed reasoning belongs in inline PR comments on specific files, not in the description.
- If the PR was initiated from an issue, the last line of the body must be `Closes #<issue>` (or `Refs #<issue>` for partial work). Not in the title. Not at the top. Plain line, not a bullet.
- If there is no linked issue, end with `No linked issue`.

After creating the PR, verify the body with `gh pr view --json body` and fix with `gh pr edit` if anything is off.

## Monitoring CI after a push

Optional, but if you do monitor CI, use `gh run watch` - it blocks until the run finishes and exits with the run's status.

## New environment variables

If the PR introduces new env vars, the reviewer must add them manually to deployment targets before the preview or production environment will work. Call this out at the top of the PR body using a GitHub alert:

```markdown
> [!WARNING]
> This PR adds new environment variables. Add `FOO_API_KEY` and `BAR_SECRET` before merging.
```

## After merge

- Delete the remote branch: `git push origin --delete <branch-name>`.
- Keep the worktree alive for reuse unless the user asks to tear it down. Setting up worktrees is expensive; reusing them is cheap.
