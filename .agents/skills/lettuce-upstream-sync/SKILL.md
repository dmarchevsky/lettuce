---
name: lettuce-upstream-sync
description: 'Run `bun run sync-upstream v<x.y.z>` to move lettuce to a new letta-code release: published tags only, how to adjudicate watched-file drift (typed vs behavioural), the current state of every upstream file typecheck cannot police and what to re-check, the six version literal sites and the stale-pin trap, why the reference checkout must not lag, LETTA_CODE_DIR from a worktree, and why a bump is a full redeploy. Read when bumping LETTA_CODE_VERSION or running sync-upstream.'
---

# Upstream sync and version pinning

`bun run sync-upstream v<version>` fetches upstream tags, reports protocol and behavioural drift from the
checkout's current tag to the target, checks the target out (detached), re-pins every version site and
typechecks. It accepts only `v<x.y.z>`: everything the stack runs is a **published artifact**
(`letta/letta:$LETTA_CODE_VERSION` on Docker Hub, `@letta-ai/letta-code@<v>` on npm, both asserted to exist
before re-pinning); a commit past a tag has nothing to pin to.

## How to adjudicate a range

- **`bun run check-pin-upstream` first** for any version survey — it checks `LETTA_CODE`, `CODEX`,
  `CLAUDE_CODE`, `WORKSPACE_MCP`, `DDG_MCP`, `SEARXNG`, `GH`, `CLOUDFLARED` in one pass. Hand probes lie: the
  reference clone's `origin` mirror has no tags (`git ls-remote --tags origin` is empty *and exits 0*), and
  npm's `/<pkg>/latest` can lag a publish by hours. Working probes: `npm view @letta-ai/letta-code versions`,
  `git ls-remote --tags https://github.com/letta-ai/letta-code`, the GitHub tags/compare API.
- **Take the watched set from the script's "Watched-file drift" section** (tag-to-tag diff ∩ its
  `PROTOCOL_FILES` / `BEHAVIOR_FILES`), never a hand-picked subset — hand picks have filed 8 of 11 moved files
  as unchanged. The GitHub compare API caps `files` at 300; a big range needs `git diff --name-only`.
- **Judge substance on a comment-and-whitespace-stripped diff** of each watched file (one range moved 2,065
  files, almost all a comment purge).
- **Name files that matter but are not watched**, and add them to the arrays (`app-server-client.ts`,
  `send-agent-message.ts` and the two local provider records were found that way). A range that moves none of
  the watched files still says so in the plan.
- **An upstream release note is a claim about upstream's app.** Adjudicate it against the local path it
  reaches (`file:line` or the BFF route); a route the BFF never speaks, cloud-only auth or an unrendered UI is
  **Cloud-only here** — drop or mark it.
- **Typed drift**: `web/` and `bff/` import `@letta-ai/letta-code` pinned to the image's release, so
  `bun run typecheck` catches breaking protocol shapes. **Behavioural drift** is the table below.

## Watched upstream files — current state (as of 0.34.101)

| Upstream file(s) | What matters to us now | Re-check on a sync |
|---|---|---|
| `websocket/listener/connection-lifecycle.ts` | Last subscribed close cancels the turn (`cause: "transport"`); queues are per-connection owned (`connection-owners`, `moveOwnedQueueItems`) — inert on the one BFF socket; `resume_interrupted_turn` honoured (`listener/message-router.ts`) | That a close still only cancels; ring-buffer dedup if queues replay |
| `listener/state/journal-requested.ts`, `types/turn-finished-protocol.ts` | Journaled recovery only with `LETTA_LISTENER_STATE_JOURNAL=1` (compose never sets it; state under `$HOME/.letta/listener-state*`, failure = `process.exit(1)`); terminal journal dormant — the BFF sends no `terminal_consumer_id`. Accepted-input cap 21 MiB since 0.34.9 (was 1 MiB: inline photos dropped silently) | Turning either on is its own decision |
| `websocket/app-server.ts`, `app-server-client.ts` (wrapped by `bff/src/upstream/connection.ts`) | 503 on HTTP and WS until app-server info resolves (`/healthz`, `/readyz` exempt). Client keeps a permanent no-op `error` listener; a failed handshake rejects once, after `close`, with its reason; request timeout = `AppServerRequestTimeoutError` | One rejection per failed handshake (the process guard relies on it) |
| `channels/gateway-supervisor.ts`, `gateway-local.ts`, `gateway-core.ts`, `utils/letta-cli-launcher.ts` | Gateway sends no bearer (why the shared netns exists); re-registers with `mode_is_default: true` so a chosen mode survives | Gateway gaining `--ws-auth` would let the netns workaround go |
| channel state writers (accounts, credential store, routing, pairing, access control) | Shapes our Settings → Telegram and Settings → Slack write (`bff/src/channels/state.ts`) | Shape tests against upstream writers |
| `tools/toolset-catalog.ts`, `utils/subagent-tool-names.ts`, `tools/impl/task-agent-selection.ts` | Launchers: `Handoff` (coding CLI, `harness: "codex" \| "claude-code"`), `Agent` (local, `subagent_type`), `ListAgents`; `Task` aliases `Handoff`. A **model** passing `subagent_type: "codex"` is refused (the wire launch still translates it in `listener/subagent-protocol-inbound.ts`). `Memory` = read-only memfs-v2 discovery; `Wake` = durable follow-ups in the local cron scheduler (fire only because the BFF keeps it running; in `cron_list`); `WatchPR` shells out to `gh` (image carries pinned `GH_VERSION`, login in `GH_CONFIG_DIR=/root/.letta/gh` — [setup](../../../docs/CONFIGURATION.md#github-watchpr)); `AskUserQuestion` offered only via `client_preferences.toolset.include`; `CodeMode` deliberately not advertised (renders as an unlabeled row — do not "fix"), and since 0.34.98 `CodeModeWait` sits in the same three tool lists (same unlabeled row, still unfixed on purpose) while the new `codemode` toolset is `is_featured: false`, so our picker's featured filter keeps it out (`web/src/components/ModelPicker.tsx`) | New tools need a verb/summary in `web/src/lib/working.ts` / `tool-summary.ts`; `isDelegationTool` knows all three launcher names; `docker/agent-skills/delegating-to-*`, Agent → Tools copy and `bff/src/codex/policy-mod.ts` must teach/match the current spelling. CodeMode: a per-agent-disabled mod stays unreachable from a script (`mods/tool-registry.ts`). Since 0.34.98 a **CodeMode** script can reach an `approval: "ask"` tool and the listener turn **prompts** for it (`code-mode.ts` passes the callback `turn-approval.ts` put in its runtime context down to `script-tool-scope.ts`, which emits the ordinary `can_use_tool` frame); a workflow or `Monitor` script gets no such callback and still refuses, and headless `-p`, with no socket to ask, still refuses — which is what this row claimed for every path until 0.34.98 |
| `tools/manager.ts`, `tools/impl/task.ts`, `tools/toolset.ts`, `types/subagent-protocol.ts`, `subagent-events.ts`, `task-transcript.ts` | Receipt carries the launcher's tool-call id (`TOOL_CALL_ID_TOOLS`); transcript header `[subagent_type: codex]` (read by `bff/src/runs/task-logs.ts`, `web/src/lib/task-runs.ts`). `read_subagent_events` reads an in-process RAM store (dies with the process, 32 MiB) for caller-notified launches only; the durable log is `log.eventsFile` (256 MiB). External tools (none registered by the BFF) may be cancelled mid-call (`ExternalToolCallCancelMessage`). Ephemeral subagents refused on the local backend. `file_paths` on launch and on a follow-up (0.34.98) is additive and unused here, and `validateAgentFiles(undefined)` returns `[]`, so a launch that sends none behaves as before; background-process capacity is counted per conversation since 0.34.98. Since 0.34.101 a turn-capped subagent ends `success: true, partial: true`: the result header gains `subagent_status=partial` while the log still closes `[Task completed]`, so our file-proved Tasks chip reads Completed (a Partial chip is a roadmap item); `reserveSubagentSlot` refuses a launch only when `LETTA_MAX_CONCURRENT_SUBAGENTS` is set (nothing here sets it, so it is inert); `isModToolParallelSafeForContext` became `registeredToolParallelSafety` and now also reads an external tool's `parallelSafe`, and a tool return may carry `launchReceipt` — no code of ours names either | Allowlist additions (`read_subagent_events`, `subagent_message`) need UI for `"queued"` |
| `listener/commands/subagent-control.ts`, `control-inputs.ts` | Local `codex_<thread>`/`claude_<session>` ids are steerable; ownership is by parent **agent**, so `subagent_stop` (allowlisted) from another conversation of that agent is accepted — a widening, recorded here; `@computer` ids refused. `subagent_stop` kills the native session and awaits a 10 s lease (throws unless confirmed); with no `worker_session_id` it can since 0.34.101 also cancel a still-pending **cloud-repo** launch (keyed by `cloud_skill_repositories` — Cloud-only here, the BFF never registers one); a browser `abort_message` stays fire-and-forget | The `@computer` guard is the browser boundary |
| `types/background-process-protocol.ts` | `readBackgroundProcesses` hand-parses kinds and drops unknown ones; `workflow` is native, with optional `progress` | A new kind vanishes from Tasks without a type error |
| `types/schedule-protocol.ts` | `CronRunOutcome` has `delivered`, `CronRunReason` has `dequeued` | Anything that renders outcomes exhaustively |
| `utils/settings-path.ts`, `mods/paths.ts` | `resolveGlobalConfigDir` = `LETTA_CONFIG_DIR` (absolute) else `$HOME/.letta`; `resolveGlobalStateDir` also honours `LETTA_HOME`. settings.json and mods ignore `LETTA_HOME`; mods honour `LETTA_MODS_DIR` / `LETTA_EXTENSIONS_DIR` first. `LETTA_CONFIG_DIR` **not adopted** (moving it moves the shared MCP list's `HOME` too). Since 0.34.98 a fifth switch, `LETTA_SANDBOX_READONLY_CONFIG=1`, makes upstream refuse to persist settings at all — nothing in this stack sets it (only a sandboxed child gets it), and if it ever appears every settings write goes silent rather than failing | Where BFF-written mods are discovered |
| `mods/mod-engine.ts`, `mod-sources.ts`, `types.ts`, `mod-diagnostics-file.ts` | Render/reload contract stable; engine uses object-identity owner liveness | Contract files moving |
| `agent/skills.ts`, `agent/client-skills.ts`, `client-skills-baseline*.ts` | Bundled skills in `<package>/skills/shared` + `<package>/skills/letta` (our discovery walks both, keys `letta/<name>`, flat root as fallback); global root via `getGlobalSkillsDir()` — `bff/src/skills/` assumes `/root/.letta/skills`. `runtime_start` takes `bundled_skills`. `client_skills` frozen per conversation until compaction; catalog changes arrive as a skill-delta reminder | Both roots moving together; `web/src/lib/messages.ts` folds the reminder; `LOCAL_AGENT_EXCLUDED_BUNDLED` still matches ids |
| `permissions/checker.ts`, `permissions/mode.ts` | Paths expanded before checks; shell rules must match every compound segment; `ListAgents` auto-allowed; safe-preset auto-approve on `Agent` with no ids; `Handoff` asks. Since 0.34.101 a Bash call matching the destructive-command hazard (`src/permissions/destructive-command.ts`: `/`, `$HOME`, `/home/<u>`, mount/volume roots, cwd itself, disk-wipe shapes, unwrapped past `sudo`/`env`/`nohup`) is denied **before the mode check**, bypass included; the opt-out `LETTA_CODE_DISABLE_DESTRUCTIVE_COMMAND_GUARD=1` is the operator's edit and this stack sets it nowhere (Agent → Tools does not expose it — it is a checker rule, not a tool) | Whether the hazard set still catches only what no legitimate agent work targets |
| local backend: `backend/dev/pi-request-headers.ts`, `pi-stream-adapter.ts`, `pi-model-factory.ts`, `provider-turn-executor.ts`, `local/compaction.ts`, `compaction-settings.ts`, `pi-llama-cpp-provider.ts`, `pi-local-endpoint-provider.ts` | `x-letta-request-kind: turn\|compaction`; sampling (`max_tokens`, `temperature`, `sampling_params`) reaches llama.cpp; bad tool args end the stream with error chunks; compaction only before a request, with a recompiled system prompt; per-agent `compaction_settings` (`all \| sliding_window \| self_compact_*`, default `sliding_window` 0.3) via `create_agent`/`agent_update`; summariser = the agent's own model | Shapes `bff/src/session/turn-usage.ts` / `turn-errors.ts` parse |
| `tools/impl/codex-app-server.ts`, `external-coding-agent.ts`, `claude-stream-session.ts` | Spawn may lead with `-c key=value` (Cloud tracing only) — the shim finds the first non-option arg; the Codex spawn lives in `codex-app-server-transport.ts` (it did at 0.34.98 too) and the 0.34.101 refactor left its argv `[...configArgs, "app-server", "--stdio"]` unchanged, while #6300 made a cancelled Codex launch stop cleanly and its startup reads overlap; workers get `LETTA_PARENT_CONVERSATION_ID`; slow Codex steer reports `queued` after 10 s; a steer racing completion starts a new turn. Since 0.34.98 the worker env also carries `LETTA_BASE_URL`, and `LETTA_API_KEY` when a session or settings key resolves, and since 0.34.101 `LETTA_SESSION_ID` — none reaches anything of ours, but a worker that suddenly cannot reach its endpoint is that line | Spawn argv and preflight (`lettuce-coding-workers`) |
| `tools/impl/send-agent-message.ts` | Works on the local backend (since 0.34.50) — the follow-up path `delegating-to-*` skills teach and the policy mod guards | — |
| Bash tool / `shell-runner.ts` | With no `timeout`, a foreground command that cannot auto-background (no queue consumer: headless `-p`) dies at 120000 ms; interactive turns still auto-background (600000 ms foreground cap). Mirrored in `docker/agent-skills/installing-tools` | Keep that skill's wording in step |
| `reminders/engine.ts` (not watched) | No "MCP servers with available tools: None" reminder when the list is empty — the one `bff/src/mcp/skill.ts` documents | — |
| `cli/subcommands/mcp.ts` | Since 0.34.101 a tool run forwards a conversation id (context id, else `LETTA_CONVERSATION_ID`/`CONVERSATION_ID`; `"default"` dropped) and the local-server list is computed once (#6267). The skill wrapper's verbs (`HOME=MCP_HOME letta mcp "$@" --agent …`) are unchanged; a bare `letta mcp list` in a container exits 1 without agent context and `LETTA_API_KEY`, so only a live agent turn proves the relay | Settings → MCP still lists and relays through the wrapper |
| `@earendil-works/pi-ai` (a dependency, not a pin; the script prints only ranges) | Its catalog is Settings → Providers' model list. Recount from the lockfile-resolved copy `node_modules/.bun/@earendil-works+pi-ai@<v>*/…/pi-ai/dist/providers/data/openrouter.json` (chat = `anthropic-messages` + `openai-completions`; a bump leaves the old copy beside it). Neither `docs/CONFIGURATION.md` nor `bff/src/providers/registry.ts` quotes counts | The registry's `connection` types = offered types whose ids hold a `/` |


## Version pinning

**The letta-code literal lives in six tracked places, moved together by the script and asserted by
`scripts/check-version-pin.ts` (first in `bun run verify`):**

| File | Form |
|---|---|
| `docker/compose.yml` | `LETTA_CODE_VERSION: ${LETTA_CODE_VERSION:-<v>}` — app-server build arg (its `FROM`) |
| `docker/compose.yml` | `image: letta/letta:${LETTA_CODE_VERSION:-<v>}` — channel-gateway |
| `package.json` | `"@letta-ai/letta-code": "<v>"` |
| `bff/package.json` | same |
| `web/package.json` | same |
| `docs/CONFIGURATION.md` | the `LETTA_CODE_VERSION` row of its defaults table — what a reader is told |

- The app-server image tag is the **release** tag (`${LETTA_IMAGE_TAG:-v…-letta_…}`): the script leaves it
  alone (it moves with `VERSION`, held by `check-release-hygiene`). The checker's app-server patterns are
  fenced to that service's block. `GH_VERSION`, `CODEX_VERSION`, `CLAUDE_CODE_VERSION` and sidecar pins are
  separate.
- **`docker/.env` must not set `LETTA_CODE_VERSION`** — it outranks compose's default and freezes the host;
  the checker prints it as `!`, the script deletes it (even before its "already synced" exit). An override
  goes in the shell env.
- **A shell `LETTA_CODE_VERSION` outranks `docker/.env`** — how a pin once sat a cycle behind unseen; the
  checker warns (docs/upstream-notes.md#stale-pin-story).
- **The reference checkout must not lag the pin**: the script diffs from wherever `letta-code/` sits. Check
  `git -C ../letta-code describe --tags`. It matches `VERSION`'s suffix only once the release is cut.
- **From a worktree set `LETTA_CODE_DIR`** (`LETTA_CODE_DIR=<main checkout's parent>/letta-code bun run
  sync-upstream v<x.y.z>`), or the default resolves under `.dev-flow/<slug>/` and clones a second copy.
- **A bump is a full redeploy of the flow's own review instance**: the pin hits `fullDeployPaths`, so `flow
  verify` runs `devFull`; never type `up -d --build`. Recreating the machine's own `app-server` on the new
  release is the operator's, after the release — it drops the BFF's connection, losing in-flight turns and
  restarting crons and the Telegram gateway.
