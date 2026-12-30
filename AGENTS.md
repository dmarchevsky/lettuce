# lettuce — Project Guide

Self-hosted personal assistant: a local Letta agent (memory, crons, skills) driven from a mobile-first web UI
we own end to end. No Letta Cloud, no cloud LLM providers.

This file is `AGENTS.md`; `CLAUDE.md` is a symlink to it (harnesses load one context file per directory).
It is in every session's context, so it holds only what every task needs. Area mechanics live in
`.agents/skills/` ("Where the details live"), stage mechanics in `.dev-flow/project.md`, incident stories in
`docs/upstream-notes.md#<anchor>`. `bun run check-docs` keeps the pointers real and this file in budget.

## Hard rules

1. **Upstream is not ours to patch.** `letta-code/` carries no local changes and is compiled into nothing;
   every capability we need is in its app-server protocol (check `letta-code/src/types/protocol_v2.ts`).
2. **Exactly one upstream WebSocket, owned by the BFF.** Never open a second, never close it, never forward
   a browser disconnect upstream in any form.
3. **All durable state is under `LETTA_STATE_DIR`**, set absolutely in `docker/.env`.
4. **Never recreate `app-server` on its own** — its network namespace holds `bff` and `channel-gateway`.
   Review deploys are `flow verify`'s; an agent's only hand `up` is `up -d --no-deps bff` on the machine's
   own stack at the release tail; a full `up -d` is the operator's. Rule: `.dev-flow/project.md` `## global`.
5. **Never push `main` or a tag without the operator's word for that flow** — its Release? answer, or a yolo
   given in it. Feature-branch pushes are routine. Production deploy is the operator's alone.
6. **Done means the operator tested it in the container** ("Definition of done"). A docs-only change stops
   at `bun run check-docs`. UI changes also need approved mockups before and a visual pass after
   (`lettuce-ui-verification`).
7. **Every change happens in a worktree on a feature branch** (`flow approve` creates
   `.dev-flow/<slug>/worktree`; `flow start <slug> --docs` for docs-only). The main checkout stays on
   `main`, clean.
8. **Never remove a worktree or delete a branch by hand** — `flow finish` does it with its own checks.

## Workspace layout

```
~/work/
  lettuce/        this repo (the app is **Lettuce**); worktrees in .dev-flow/<slug>/worktree (ignored,
                  kept out of build contexts by .dockerignore)
  letta-code/     read-only clone of letta-ai/letta-code at the pinned release tag; a sibling because
                  scripts/sync-upstream.sh assumes ${LETTA_CODE_DIR:-<repo parent>/letta-code}
                  (it clones one on a fresh machine). Its own AGENTS.md is upstream's — leave it.
  <state dir>     LETTA_STATE_DIR from docker/.env
```

**The clone is dev tooling, not a build input**: `channel-gateway` runs upstream's `letta/letta:<version>`,
`app-server` is a thin image `FROM` it (coding CLIs, shims, agent-tools env), the UI uses
`@letta-ai/letta-code` from npm. There is no fork; a prod host needs only `git` and `docker`.

## Architecture

```
browser ──WSS+cookie──> bff (Bun/Hono) ──ws + Bearer──> letta app-server (docker)
                                                              ├── llama.cpp /v1
                                                              └── mods (native tools) ─> bff /internal/tools/<name>
                                                                    ├─ web_search / fetch_webpage ─> searxng, ddg-mcp
                                                                    ├─ gmail_* / calendar_* / tasks_* ─> google-mcp
                                                                    └─ mcp_search / mcp_call[_write] ─> shared MCP list
```

### The BFF is a session multiplexer, not a proxy

**The most important invariant.** Browser sessions multiplex over the one BFF-owned socket, invisible to the
app-server. Why: when the last *subscribed* connection
for an `(agent_id, conversation_id)` closes, the app-server cancels the in-flight turn, rejects its pending
approvals and kills its terminals (`listener/connection-lifecycle.ts`; queued messages survive since 0.34.2).
A phone backgrounding a tab drops its socket in seconds. Corollaries:
- The BFF allocates `request_id`s; browser ids are translated, never passed through.
- The BFF's own syncs (reconnect `resubscribe()`, the scope sweep) carry `resume_interrupted_turn: true` —
  it is every conversation's execution owner, so after an app-server restart a turn with only replay-unsafe
  calls pending resumes at once (those calls denied). Browser syncs never carry the flag.
- Missed frames replay from the BFF's per-conversation ring buffer (monotonic sequence);
  `conversation_messages_list` (`next_before` / `has_more`) is the cold-start fallback.
- The same connection boots the cron scheduler and Telegram adapters: app-server process services start on
  first client attach (`listener/lifecycle.ts` → `startConnectedListenerRuntime`).

**A `bff` redeploy drains first** — the one time the connection closes. `bff/src/shutdown.ts` holds SIGTERM
until `ActivityTracker` reports no turn (`SHUTDOWN_DRAIN_TIMEOUT_SECONDS`, 9 min; a second signal skips),
which `stop_grace_period: 10m` in `docker/compose.yml` allows; both must fit the deploy manager's own
timeout. A missed drain shows as an error push `BUSY_RUN_WAIT_TIMEOUT_MS` (5 min) after a BFF restart —
docs/upstream-notes.md#bff-redeploy-drain. A refused handshake is not fatal (permanent socket listener +
`bff/src/process-guards.ts`): docs/upstream-notes.md#bff-ws-error-crash-story.

**`web/dist` is baked into the bff image** (its `web-build` stage), never mounted: a local `bun run build`
changes nothing the container serves; `bun run deploy-check` compares the served `assets/index-*.js`.

**A prod deploy pulls published images; the host builds nothing.** A release publishes the five images we
build to GHCR (`.github/workflows/publish.yml`, public); compose's `LETTA_IMAGE_TAG` default is the release
literal, moved with `VERSION` and asserted by `check-release-hygiene`. The namespace default is empty, so a
dev checkout builds from source via the kept `build:` sections.

### All durable state lives under one host root

```
$LETTA_STATE_DIR/
  letta-home/     -> /root/.letta   settings.json, mcp-home/ (shared MCP list), global skills
  letta-data/     -> /data          conversations + agent memory (memfs git repos)
  workspaces/     -> /work          agent working directories
  task-logs/      -> /var/lettuce/task-logs  task log dirs, BFF rw
  whatsapp-auth/  -> /root/.letta/channels/whatsapp/auth  a linked WhatsApp device's keys:
                    gateway rw, BFF ro, never mounted where an agent shell can read them
  tools/          -> /opt/agent-tools  what agents install, via image ENV
```

Its compose default `../..` is a trap in a worktree (resolves to `.dev-flow/<slug>`), hence the absolute path
in `docker/.env`. Named volumes: `bff-data` (web-push endpoints, pin/archive lists, avatars, image key, MCP
tokens), `bff-auth` (password hash, the ChatGPT login), `google-policy` / `google-creds` (never mountable by app-server). A
backup is a `tar` of `LETTA_STATE_DIR` plus those volumes. `bun run migrate-state` moves older installs off
named volumes (copies, verifies, never deletes — memfs history is the only record of what an agent learned).

### Compose profiles are the one feature list

`COMPOSE_PROFILES` decides what the app offers, not what the image holds. Sidecars are opt-in: `google-mcp`
→ `google`, `searxng` + `ddg-mcp` → `search`, `channel-gateway` → `telegram`, `slack` **or** `whatsapp` (any token,
one container: `lettuce-channels`), `cloudflared` → `cloudflared`. Prod runs `COMPOSE_PROFILES=cloudflared,google,search,codex,claude,images`.
Nothing `depends_on` a sidecar; dropping the profile is the off switch, removal is
`--profile <p> rm -sf …`. **Virtual tokens** start nothing: `codex`, `claude` (both CLIs are in every image;
`lettuce-coding-workers`), `pi` (Remote Pi), `images`. Tokens match as exact comma-delimited entries
(`bff/src/config.ts` `hasProfile`); `LETTA_MODE` carries the list to the BFF; `config.features`: `web`⇐`search`,
and `google`, `codex`, `claude`, `pi`, `images`, `telegram`, `slack`, `whatsapp` each ⇐ its own token.
- **Effective-enabled = token AND the stored Settings switch** (Telegram: AND a configured account), applied
  at every availability decision. Token off → that feature's Settings and routes answer 404, `web/` hides
  its sections from `features` in `/api/status` (absent = all on), and codex/claude's connect-time reapply
  writes `enabled: false` to `lettuce.json` (stored endpoint/model/key survive).
- A profile a check needs is `profiles = …` in the plan's `flow-verify` block, never an edit to
  `docker/.env`. Compose warnings about unknown profiles are fine.

## Where the details live

Read the skill before touching its area (pi also reads them from `.pi/skills/`); each `description` names
files and traps.

| You are touching | Read the skill |
|---|---|
| `channel-gateway`, Telegram pairing, the Slack app's agent binding, compose profiles for channels | `lettuce-channels` |
| `bff/src/mcp/`, `bff/src/mcp-bridge/`, `bff/src/internal-tools/`, Settings → MCP / Web search | `lettuce-mcp-and-mods` |
| `bff/src/skills/`, `docker/agent-skills/`, Settings → Global skills, `skill_enable` | `lettuce-skill-discovery` |
| `docker/codex/`, `bff/src/codex/`, `bff/src/claude/`, `bff/src/chatgpt/`, Settings → Codex / Claude Code workers | `lettuce-coding-workers` |
| `bff/src/google/`, `docker/google-mcp/`, OAuth scopes, Settings → Google Workspace | `lettuce-google-integration` |
| `bff/src/agents/tool-access.ts`, the policy mod, the Agent tab's Tools chip, `bff/src/pi/agent-settings.ts` | `lettuce-per-agent-tool-access` |
| `ACCESS`/`SIGNIN`, `bff/src/auth/`, the password store, Settings → Access / Sign-in | `lettuce-access-and-signin` |
| `web/src/lib/messages.ts`, question/approval cards, `turn-errors.ts`, `turn-usage.ts`, `push/turn-watcher.ts` | `lettuce-transcript-and-streaming` |
| LLM timeout env, agent app ports, failing subagent spawns, the agent-tools ENV in `docker/codex/Dockerfile` | `lettuce-runtime-and-ops` |
| Memory tab, `persona.md`, "the system prompt did not update" | `lettuce-memory-and-system-prompt` |
| `AgentMenu`, the nav rail and conversation panel, the phone bottom bar, pin/archive lists, Settings vs Agent tab layout | `lettuce-ui-conventions` |
| Any `web/` UI change: mockups before implementing, visual pass after | `lettuce-ui-verification` |
| PRs, `.github/workflows/`, `bump:*` labels, branch protection, CI tiers | `lettuce-pr-and-ci` |
| `bun run sync-upstream`, `LETTA_CODE_VERSION` | `lettuce-upstream-sync` |
| `VERSION`, `CHANGELOG.md`, tagging, the bump labels | `lettuce-releasing` |

## Facts that are easy to get wrong

- **Browsers cannot reach the app-server.** Auth is `Authorization: Bearer` only (unsettable on a browser
  WebSocket) and unauthenticated upgrades carrying `Origin` are refused; the BFF is mandatory.
- **No per-user isolation; v1 is single-user by decision.** One runtime, every socket sees every event, so
  agent-id filtering stays in the BFF frame router. `ALLOWED_USERS` is env-only and stays a list: required
  for `SIGNIN=cf-access`/`google`, unused by `none`/`password`; under `cf-access` it is the defense left when
  the Access policy is wrong — docs/upstream-notes.md#allowlist-env-only-story.
- **Access (`ACCESS`, the route) and sign-in (`SIGNIN`, the method) are separate axes**, reconciled by boot
  checks; the password hash lives on `bff-auth`, never under `LETTA_STATE_DIR` (agent shells mount that tree
  rw as uid 0). Details: `lettuce-access-and-signin`.
- **No agent-to-agent isolation**: `permissions/cross-agent-guard.ts` covers file tools only; shells are
  unconfined.
- **Provider connection state is `connected.is_connected`**, not `connected.connected`.
- **A `generate_image` result in a transcript is a preview**, not the picture (`bff/src/images/preview.ts`);
  the full file is on disk under `generated/` and named in the tool's own "Saved to …" sentence, which
  `web/src/lib/generated-images.ts` reads back for the full-size view. Old conversations are bounded at read
  time (`bff/src/session/history-images.ts`), never rewritten: what the browser is handed is not what the
  store holds.
- **Settings are split by scope, and the split is the UI's only statement of it.** Keyed by `agent_id` →
  the **Agent** tab (`web/src/tabs/AgentTab.tsx`); a BFF file or an app-server-wide command → **Settings**
  (providers, web search, MCP, Google, coding workers, global skills, plus this device's notifications and
  About); `runtime` scope → next to the conversation. Layout: `lettuce-ui-conventions`.
- **File protocol gotchas**: `get_tree` returns paths relative to its root while every other file command
  wants absolute ones; `grep_in_files` takes `query`, not `pattern` — the wrong key gets **no response at
  all**; it follows ripgrep defaults (hidden and ignored files skipped).
- **No delete, rename or move verb** in the workspace file protocol (`write_file`'s `move_to` renames only
  the file it just wrote). Files' trash is ours (`bff/src/files/delete.ts`, over the BFF's own `workspaces`
  bind, hence not read-only).
- **Conversations have a native `archived` field** (`conversation_update {body:{archived}}`), but
  `conversation_list` ignores an `archived` filter, so the list is filtered client-side. Rename =
  `conversation_update {body:{summary}}`; a fresh conversation has `summary: null`.
- **Deleting a conversation is ours, and it is not instantaneous.** The protocol has no
  `conversation_delete` (upstream refused it — docs/upstream-notes.md#no-conversation-delete), so
  the BFF records the id and queues a marker in `$LETTA_STATE_DIR/purge-queue`; the app-server
  container's own start-up step removes the transcript before its store scans the tree
  (`bff/src/conversations/deletions.ts`, `docker/codex/app-server-entrypoint.sh`). Deleting under
  the running process would leave a live ghost: the store lists from a one-shot scan. Until the bytes
  leave, the conversation is gone because the BFF says so: a list answer is narrowed before any
  browser sees it, a command naming it is refused, and every
  session is nudged to refetch with `__bff_conversation_deleted`.
- **`create_agent` presets** are exactly `memo | tutorial | blank | linus | kawaii`; no `default`.
- **A WhatsApp "linked" status is a file read, not a socket**: `whatsapp-auth/<id>/creds.json` → `me.id`, read
  `:ro`, so a phone that unlinks the device leaves the pane reading linked (skill: `lettuce-channels`).

## Git workflow

Worktree per branch → **PR into `main`, landed as a merge commit**, so `git branch --merged main` stays
truthful. Nothing reaches `main` except a merged PR — releases and docs-only changes included. Release? is
the authorization: `flow release` pushes, opens the PR, waits for `ci`, merges, tags and records
(`lettuce-pr-and-ci`). `check-worktree` refuses work in the main checkout (two sessions collided there:
docs/upstream-notes.md#main-checkout-collision-story-2026-09-29). The PR body
(`.github/pull_request_template.md`) is the gate list.

**Docs-only** = touches none of `bff/`, `web/`, `docker/`: `AGENTS.md`, `docs/`, `README.md`,
`CHANGELOG.md`, `.agents/skills/`, `.pi/`. It reaches no image and rides the next release's tag.
`docker/agent-skills/` is **not** docs-only (the bff image carries it and `bff/src/agent-skills.ts` installs
it on connect, so it needs `build:bff`); `scripts/` is gate code (tier-1 checks apply). A plan doc rides its
work's branch and PR, never its own.

**Versioning:** `VERSION` holds the whole tag, `v<MAJOR>.<MINOR>.<PATCH>-letta_<LETTA_CODE_VERSION>`; every
shipping feature cuts its own release in one `pre-release` commit. Format, voice and labels:
`lettuce-releasing`; the steps: `.dev-flow/project.md`.

**Upstream sync:** `bun run sync-upstream v<version>` moves to a published release tag (never `main`),
reports drift, re-pins and typechecks — read `lettuce-upstream-sync` first.

## Definition of done

Every change runs through dev-flow (`flow` for an agent, `/flow` for the operator): **plan → implement →
pre-release → release → done**, one worktree and feature per session. Each stage's commands and checklist are
`.dev-flow/project.md`; its guard refuses work outside the stage or worktree.

**Running in the container is done** — typecheck, tests and CI are not. Each stage hands off to one human
word: **Approve?** (the plan), **Verified?** (after clicking through the change on the flow's own review
instance, deployed by `flow verify`), **Release?**, **Finish?**. A yolo is that word for the rest of its own
flow; it skips no gate stop, and the `look` steps it did not see are recorded as owed. Untested code does not
leave the machine — docs/upstream-notes.md#definition-of-done-origin-story. A docs-only flow (`--docs`) has
no plan file or tier-1 checks, so `bun run check-docs` is the agent's own job; it ships unversioned when the
operator says so.

### Stop before publishing

Pushing is the one step that leaves the machine, and `origin` (`dmarchevsky/lettuce`) is the only other copy.
Approval does not carry over between changes, and a "go ahead" given before the commits were shown is not
one. `docker/.env` and `docker/secrets/` are gitignored; re-check no secret is in a configuration change.

**Prod is the operator's**: this repo keeps no prod hostname, address, container list or deploy-manager
detail; `bun run check-prod-info` fails private IPv4 and personal mail domains (use RFC 5737's
`192.0.2.0/24`). Prod builds from `origin/main` at the tag.

On the machine's own stack an agent rebuilds only `bff` (the only service with our code). `app-server` and
`channel-gateway` change only with `LETTA_CODE_VERSION` or their compose config, a sidecar only with its own
pin or `docker/<name>/`; call out any `app-server` recreate the operator's `up` will cause — it kills every
in-flight turn with no drain, and cron/Telegram turns do not show in the BFF log. `bun run lint` fails on
Biome errors only (`biome.jsonc` names the load-bearing warnings).

## Commands

| Command | What it does |
|---|---|
| `bun run verify` | **The offline gate.** Every stage that needs no running stack, cheapest first |
| `bun run check-docs` | Asserts `AGENTS.md` and the skills are honest: anchors, paths, command table, frontmatter, size budget |
| `bun run check-release-hygiene` | `VERSION` ↔ `CHANGELOG.md`; with `--pr`, that the change added its entry and its `bump:*` label agrees |
| `bun run check-version-pin` | Assert every letta-code version literal agrees |
| `bun run check-pin-upstream` | Report every upstream pin vs its registry (needs network; never fails) |
| `bun run check-prod-info` | Fails if a tracked file holds a private IPv4 address or a personal mail domain |
| `bun run check-worktree` | Feature work is not happening in the main checkout |
| `bun run deploy-check` | The running container serves the merged code, and is healthy |
| `bun run ui-check` | Layout/interaction assertions in a real browser; screenshots to `.ui-check/` |
| `bun run check-tokens` | Raw colour/font/spacing values outside `web/src/tokens.css`, per surface (a report; `--strict --surface` for a migrated one) |
| `bun run design-audit` | Every raw design value with counts and locations, the evidence for a token; `--coverage`: what the catalog does not show |
| `bun run design-catalog` | Regenerate the generated half of `web/design-system/catalog.html`; the release-prep commit re-runs it after bumping `VERSION` (it embeds the tag) |
| `bun run smoke` | Live acceptance suite against a running stack — mutates state |
| `bun run build:bff` | Rebuild the bff image (it bakes `web/dist`); for review, `flow verify` runs it |
| `bun run sync-upstream v<x.y.z>` | Move the upstream checkout to a release, report drift, re-pin |
| `flow` / `/flow` | The stage gates: `start`, `use`, `status`, `check`, `approve`, `verify`, `release` (`--no-version`), `release-done`, `finish` |
| `bun run migrate-state` | Older installs only: copy the old `letta-home`/`letta-data` named volumes onto the host |
| `docker compose -f docker/compose.yml up -d` | Operator's: the full stack with its profiles. An agent's only hand form is `up -d --no-deps bff`, at the release tail |
| `git push origin v<x>` | The release-stage tag push, at the merge that just landed on `main`; **only on that flow's Release? or yolo** |

The obvious ones are not listed: `lint`, `format`, `typecheck`, `test`, `build`, `dev`, `build-info`,
`screenshots`. `check-docs` asserts every `package.json` script appears here.

## Project harness

Gate messages cite this file **by section name, never by rule number**.
- **dev-flow** (`pi install git:github.com/dmarchevsky/dev-flow`, recorded in the gitignored
  `.pi/settings.json`) owns stages, worktrees and the `flow-guard` rules in the operator-owned, tracked
  `.dev-flow/project.md` (`flow doctor` validates it). Rules see what an agent types, not what a script does.
- `.pi/prompts/sync-upstream.md` is the one runbook left.
- Per-machine and gitignored: `.pi/remote-pi/`, `.pi/npm/`, `.pi/git/` (pi's package cache), `.pi/sessions/`,
  `.pi/goals/`, `.pi/skills/`, `.pi/plans/`, `.pi/settings.json`, `.pendant/`.
