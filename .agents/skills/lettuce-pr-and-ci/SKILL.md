---
name: lettuce-pr-and-ci
description: 'lettuce PR and CI mechanics: the PR lifecycle (human test before push, merge commit), branch protection, bump:* labels, Tier A ci.yml jobs, advisory Tier B live.yml, publish.yml image publishing, gates CI cannot run, no secrets in CI, PR-body editing and check-watch traps, merging main into branches, and how flow-guard rules match. Read before opening, updating or merging a PR, or touching .github/workflows/ or merge guard rules.'
---

# PR flow and CI

## The lifecycle

```
flow approve → worktree + branch            (dev-flow's; never branch in the main checkout)
flow check green → /flow-review → fixes
flow verify → operator clicks the flow's own review instance → Verified?   ← the gate, before any push
pre-release: VERSION bump + changelog rename in one commit
flow release (on Release?) → push, PR from pr-body.md → ci green → --merge → tag on that merge → recorded
flow finish
```

**Untested code never leaves the machine.** The PR records a change the operator already verified; CI is an
independent re-check, so a red check after Verified? means environment drift or the workflow-file trap below.

- **Commit and push are separate calls.** A guard refusal of any segment kills the whole line, so a chained
  `git add … && git commit … && git push` can silently run none of it.
- **The PR body** is `.dev-flow/<slug>/pr-body.md` from `.github/pull_request_template.md`; its container-test
  section (who ran it, what they answered) is a precondition, and the gate refuses to synthesize a body. With
  no gate or no `gh`, a hand `git push -u origin <branch>` + `gh pr create --body-file` is the fallback.
- **Release? authorizes the merge**; `flow release` merges, tags and records. A standing "continue" or a
  reviewer's `Approved` is not authorization. Outside a flow **the operator types the merge**.
- **Merge = merge commit** (`--merge`, the only enabled method), so a landed branch is an ancestor of `main`.
  Report the worktree merged; `flow finish` removes it.
- **Update a PR branch by merging** (`git merge origin/main` in the worktree), never rebase + force push
  (force pushes need the operator's `DEV_FLOW_ALLOW_REWRITE=1`; `gh pr update-branch` does nothing on the
  installed `gh`).

**Editing an open PR body:** `gh pr edit --body-file` exits 1 with the edit unapplied here (Projects-classic
GraphQL error). Use `gh api -X PATCH repos/<owner>/<repo>/pulls/<n> -F body=@<file>` (or `--input <json>`),
then `gh pr view <n> --json body` and quote what is there. **`gh pr edit --add-label` fails the same way** and
leaves the label off: replace them with
`gh api -X PUT repos/<owner>/<repo>/issues/<n>/labels -f labels[]=bump:none` and read them back. Never chain a
watch or report behind an edit whose exit code you have not read.

**Hand-polling checks** (the gate handles these itself — `publish waiting`, a queued run):
- `gh pr checks --watch` right after `gh pr create` can exit at once with "no checks reported" — poll until
  checks appear before trusting green.
- A run stuck `queued` long after later runs finished is a stuck slot: push a new head commit.
- A **stale check-run** (`in_progress` while its job reports `success`): check
  `gh api repos/<owner>/<repo>/actions/jobs/<job-id>`; on `conclusion=success` push the due head commit.
  (dev-flow ≥0.95.2 does this after 5 min pending.)

**Why a PR reports no checks:** `pull_request` workflows run from the PR head branch; a branch cut before
`.github/workflows/` existed shows none and looks green. Merge `main` in. Read the checks list, not the
absence of red.

## What stays local

CI has no stack and no secret. Local only: the operator's container test, `bun run deploy-check` (needs the
running stack and `origin`), real `bun run ui-check` (needs agents), `bun run smoke` (mutates state, needs an
agent), anything deploy-manager or Google. `check-worktree` exits 0 under `CI=true`.

## Tier A (`ci.yml`)

One job per signal plus an aggregate `ci` job — the one protection requires (so a path-filtered skip cannot
hang a PR).

| Job | What it is |
|---|---|
| `lint-and-types`, `test`, `build` | `biome`, typecheck (the protocol-drift detector), `bun test`, the SPA build |
| `hygiene` | `check-version-pin`, `check-docs`, `check-prod-info`, and `check-release-hygiene --pr` fed with the PR's labels and title |
| `compose-config` | `docker compose config` bare and with every profile token |
| `image` | builds `docker/bff.Dockerfile` twice with a layer cache and pushes nothing: once stamped (asserts the image names this commit) and once from an export with **no `.git`** (asserts it succeeds and stamps `+unknown`); then builds `google-mcp` through compose, whose Dockerfile runs the recipient-guard tests against the pinned workspace-mcp |
| `actionlint` | the workflows themselves, from the pinned image |
| `secrets-scan` | gitleaks, **required** since 2026-10-24; the committed test fake is allowlisted in `.gitleaks.toml` |

- **No job gets a secret** — fork PRs get a read-only token and no secrets.
- **The `image` job's no-`.git` build** mirrors a fallback deploy builder (the deploy manager's tree has no
  `.git`; a `COPY .git/` once aborted a prod deploy — docs/upstream-notes.md#prod-builds-without-git). A
  Dockerfile change must pass it; an unstamped deployment is checked with
  `bun run deploy-check <origin> --allow-unstamped`.
- **`.gitleaks.toml` keeps `[extend] useDefault = true`** — without it the config *replaces* the built-in
  rules and the scan passes everything (the job greps for the stanza). Allowlist a new fake line-wise on its
  value, never by path (`paths` and `regexes` are a union). Local repro: `docker run --rm -v "$PWD:/repo" -w
  /repo zricethezav/gitleaks:latest detect --redact --no-banner`.
- **Actions are pinned to commit SHAs**, tag in a trailing comment:
  `gh api repos/<owner>/<repo>/git/ref/tags/<tag> --jq .object.sha`. Validate locally:
  `docker run --rm -v "$PWD:/work:ro" -w /work rhysd/actionlint:1.7.7 -color`.
- `bun install --frozen-lockfile --ignore-scripts` mirrors the image (letta-code's native postinstall needs a
  toolchain neither has).

## Tier B (`live.yml`) — advisory

Boots the shipped compose file on a runner (state in runner temp, no profiles), `build`, `up -d`, waits on
`/readyz` (answers only once the upstream WebSocket is up — standing in for `deploy-check`'s health), tears
down; on PRs, `main`, nightly (~2 min cold). Not in the required `ci` aggregate, no `continue-on-error`: red is
loud but does not block.
- **`ui-check` runs (`env.UI_CHECK: "on"`)**: before its first section ui-check self-seeds one agent,
  two conversations and a fixture provider through the app's own verbs (`scripts/seed-stack.ts`, the
  same `create_agent` path a person's clicks take) — a fresh stack no longer has nothing to draw.
  The step is `continue-on-error` for now: two lean-stack console defects keep a clean green (the app
  prefetches the images settings route when the token is off; CI-runner slowness trips the BFF rate
  limiter) and neither is a layout failure. A section needing more than an agent, rows and a provider
  (a scripted model turn, a real key) stays seed-limited and says so. The Chromium install is gated
  on `UI_CHECK`.
- CI-env facts: `SESSION_SECRET` ≥32 chars; `BFF_BIND` is the host side of the port while the BFF binds
  `0.0.0.0` in-container whenever `LETTA_HOST_BIND` is declared (a loopback bind looks like a dead server); the
  container listens on 8080, the runner reaches `BFF_PORT`. `smoke` is in neither tier.

## Publish (`publish.yml`)

A `v*` tag push builds **all five images** (`app-server bff searxng ddg-mcp google-mcp`) and pushes the tag,
then `latest`; a merge to `main` publishes `latest` only. `linux/amd64`, no build cache.
- **The build is the compose file** (`docker compose build --push`, `LETTA_IMAGE_TAG` = the tag,
  `COMPOSE_PROFILES=codex,claude`, `GIT_SHA=$GITHUB_SHA`). Push uses the job's `GITHUB_TOKEN` (`packages:
  write`); packages are public, so no secret anywhere. Compose interpolates the whole file, so the step passes
  a throwaway `SESSION_SECRET` (runtime env, never baked).
- **A tag must match `VERSION`**, and a `v*` tag publishes only from its own ref (branch dispatch refused;
  `scripts/update.sh` trusts the tag). Republish by dispatching on the tag.
- **`latest` is retagged server-side** (`docker buildx imagetools create`), never rebuilt;
  `cancel-in-progress: false`.
- **`docker compose build --push` exits 0 when every push fails** (Compose v5.5.1) — hence the resolved-name
  assertion before (compare the whole `docker compose config --images` set) and the registry receipt step after.
- A new workflow is not dispatchable until it is on the default branch (404); prove its first run (the merge)
  with `DOCKER_CONFIG=$(mktemp -d) docker buildx imagetools inspect ghcr.io/<owner>/lettuce-bff:latest` before
  tagging.

## Labels

`bump:minor` / `bump:patch` / `bump:none` declare what a merged PR means for the release.
`check-release-hygiene.ts` fails a PR touching `bff/`, `web/` or `docker/` with neither a `[Unreleased]`
entry nor `bump:none`; test files and `fixtures/` do not count (so a test-only fork PR can go green), and it
warns when the label contradicts the section added. With no label it derives from the Conventional Commit
title (`feat` → minor, `docs` → none, else patch). Heading rules: `.dev-flow/project.md` `## pre-release`.

## Branch protection

Read it live: `gh api repos/dmarchevsky/lettuce/branches/main/protection -q '{approvals:
.required_pull_request_reviews.required_approving_review_count, checks: .required_status_checks.contexts,
strict: .required_status_checks.strict, force: .allow_force_pushes.enabled, admins:
.enforce_admins.enabled}'`. As it stands:
- A PR is required; `ci` green on a branch current with `main` (`strict`).
- **Zero approving reviews, deliberately**: the operator and the agent's token are one identity and GitHub
  refuses self-approval, so a review requirement made every merge an admin bypass. The gate is `ci` plus the
  operator's Release? (the guard no longer intercepts `gh pr merge`).
- Conversation resolution required; merge commit the only enabled method (repo settings).
- Force-push and deleting `main` forbidden. `enforce_admins` is false — an agent uses `--admin` only when told
  to override, and says so.
- `delete_branch_on_merge`: merged branches vanish from `origin` but stay at `refs/pull/<N>/head`
  (`git fetch origin pull/<N>/head:<name>`); PRs are the record, never tidied.

## After merge: `flow finish`

`flow finish` refuses a dirty main checkout or a `HEAD` off `origin/main`, blocks on uncommitted worktree
changes, notes commits that never reached `main`, then removes the worktree and local branch and deletes
`origin/<branch>` only on proof (ancestry) it was released. Finish only your own slug — it does not detect
another session's live process (`flow status` names the claim holder). Abandoned branches: the weekly
`stale-report` workflow lists them, never deletes. Orphan worktrees/branches: `flow init`'s doctor.

## How `flow-guard` rules match

The rules are the block in `.dev-flow/project.md` `## global`, judged ahead of stage rules.
- A rule matches one **segment** (`&&`, `||`, `;`, `|`, newline) whose head verb *does* something; read-only
  heads (`grep "git push --force" AGENTS.md`, `git log --grep=--force`) are free.
- A quoted body is still shell text for a doing-verb (`gh pr create --body "…docker compose stop…"` trips the
  compose rule): write the body with the file tools and pass `--body-file`.
- Path rules (`protect`, `forbid`) apply to the `edit`/`write` tools only; a shell redirect or `sed -i` is
  invisible to them.
- A rule sees what an agent types, never what a script does — `flow finish` deleting a branch is checked, not
  guarded.
