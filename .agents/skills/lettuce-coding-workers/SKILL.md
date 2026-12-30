---
name: lettuce-coding-workers
description: 'lettuce Codex and Claude Code worker mechanics: `Handoff` with `harness: "codex"` / "claude-code", the docker/codex shims on PATH, the sandboxPolicy → externalSandbox rewrite, preflights (`codex --version`, `claude auth status --json`), CODEX_HOME / CLAUDE_CONFIG_DIR config, Codex and Claude subscription vs endpoint auth, the ChatGPT login and its proxy, rollout and transcript files behind /api/codex/runs and /api/claude/runs, codex_<thread>/claude_<session> ids, worker cwd, pin sites, and proving a CLI bump without the shared stack. Read before touching docker/codex/, bff/src/codex/, bff/src/claude/, Settings → Codex/Claude Code workers, or the app-server Dockerfile.'
---

# Codex and Claude Code workers

letta-code spawns the real CLIs (upstream unmodified); our shims make them fit the container, and the
Settings switch decides whether they run.

## Shared arrangement

- **Launch**: a `Handoff` with `harness: "codex"` or `"claude-code"` (0.34.90+; `subagent_type` survives only
  on the wire). Follow-ups are `SendAgentMessage` to the worker's id. Upstream also accepts `opencode` and
  `cursor` (`external-coding-agent.ts`); we ship two, and do not use its per-worker model catalog
  (`external-worker-models.ts`) — it would turn a free-text model field into a picker.
- **Every image installs both CLIs** (`/opt/codex`, `/opt/claude-code`, explicit `npm install --global
  --prefix`) and puts the shims on PATH as `codex` / `claude`; there is no build-time coding token
  (`CODING_FEATURES` is gone), so a profile token is only the Settings gate. An image too old to hold a CLI
  fails the shim's preflight with ENOENT.
- **The switch is `lettuce.json`** in each config dir: the shim refuses to run a worker until it says
  `enabled`, and that refusal is the task's error. With the token off, the connect-time reapply writes
  `enabled: false` and the save route 404s; endpoint, model and key survive.
- **`--version` always answers** (naming the CLI is not executing it): the image marker and operators read it.
  So with workers disabled the preflight passes for Codex and the refusal lands on the spawn.
- **The settings file was `letta-ui.json`; both names are live on purpose**: the shim ships in the app-server
  image, rebuilt only on a bump, so the BFF reads new-then-old and mirrors writes into the old name
  (`bff/src/internal-tools/legacy.ts`, `*_LEGACY_PATH`). Same for `/opt/lettuce/features` (old path second)
  and `LETTUCE_SPAWN_DIAG_OFF` (still accepts `LETTA_UI_SPAWN_DIAG_OFF`). Keep the fallbacks until the pinned
  image postdates the rename.
- **cwd = the parent runtime's**: `/work/<agent-id>` for UI conversations, `/work` for runtimes started
  without one (cron- and channel-fired).
- **Worker PATH**: `withNativeCliPath` (`utils/native-cli-env.ts`, launch and resume) *appends*
  `$HOME/.local/bin` to a copied env, so the image ENV still wins; a worker losing `codex` after a bump is a
  PATH question.
- **letta keeps only the final message**; the run lives in the CLI's own files, parsed by the BFF. The live
  `update_subagent_state` has `agent_url: null` for external workers, so the task notification's `agent_id`
  (success only) is the only link from a transcript entry to its run.
- A worker reaches what an agent shell reaches (whole container, other agents' memory); Codex enforces
  nothing, network included.
- **A shim change ships with the next release** (the local image tag names pins, not shim content) and
  recreates `app-server`. Re-verify each shim's upstream dependencies on every letta-code or CLI bump.

## Per worker

| | Codex | Claude Code |
|---|---|---|
| Spawn | `codex app-server` (`codex-app-server-transport.ts`; #6520 dropped `--stdio` in 0.34.126) | `claude --print --input-format stream-json --output-format stream-json …`, prompt on stdin (`claude-stream-session.ts`) |
| Shim | `docker/codex/codex-shim.mjs` — rewrites `sandboxPolicy` | `docker/codex/claude-shim.mjs` — env injection and the switch only; argv/stdin verbatim |
| Config dir | `CODEX_HOME=/root/.letta/codex` (persisted: threads survive recreates and `SendAgentMessage` can resume) | `CLAUDE_CONFIG_DIR=/root/.letta/claude` |
| BFF config | `bff/src/codex/` renders `config.toml` (endpoint mode: provider `lettuce`, `wire_api = "responses"` — the endpoint must serve `/v1/responses`, as llama.cpp does) and `auth.json` on every save and connect; the key never reaches a browser | `bff/src/claude/`; no config file, the shim injects env (`claude-shim-core.mjs` `buildEnv`) |
| Preflight | `codex --version` (`-V` too; `-v` is a CLI error) | `claude auth status --json` → `{"loggedIn": true}`, exit 0 (`-v`/`-V`/`--version` answer on the inherited env, switch ignored) |
| Disabled | refusal on spawn: "Codex app-server closed (exit code 1): <our message>" | "claude-code authentication is not ready: …" |
| Runs | `$CODEX_HOME/sessions/YYYY/MM/DD/rollout-<time>-<thread>.jsonl` (UUIDv7 → day dir from the id); `GET /api/codex/runs[/:threadId]` (`codex/rollout.ts`); thread names from append-only `$CODEX_HOME/session_index.jsonl` (`{id, thread_name}`, newest wins) titled the Runs row, prompt as fallback | `$CLAUDE_CONFIG_DIR/projects/<cwd-slug>/<session>.jsonl` (slug = cwd, non-alphanumerics → `-`; UUIDv4; recency from the newest entry; "running" = an entry in the last 5 min); `GET /api/claude/runs[/:sessionId]` (`claude/transcript.ts`, lenient — internal format) |
| Agent id | `codex_<thread id>` | `claude_<session id>` |
| Pin | `CODEX_VERSION` in compose | `CLAUDE_CODE_VERSION` in compose + `docs/CONFIGURATION.md` (`check-version-pin` holds both); `check-pin-upstream` follows npm's **`latest`** (`stable` lags, `next` leads) |

**Codex sandbox rewrite**: on every `turn/start` the shim replaces `sandboxPolicy` — **whatever value**
(`rewriteLine` matches the field) — with `{type: "externalSandbox", networkAccess: "enabled"}` and passes
every other byte. Originally upstream's `workspaceWrite` needed bubblewrap, which Docker's seccomp/AppArmor
refuse; since 0.34.14 upstream asks for `dangerFullAccess`, and the rewrite keeps the policy ours. Since 0.34.44
the spawn may lead with `-c key=value` overrides (Cloud tracing only), so the shim finds its subcommand at the
first **non-option** argument (`isAppServerInvocation`) — otherwise the rewrite silently stops.
0.34.126 (#6520) also dropped `--stdio` from the spawn argv (in `codex-app-server-transport.ts` and
`external-coding-agent.ts` alike); recognition keys on the subcommand, so the rewrite follows —
regression-tested in `docker/codex/shim-core.test.ts`. Spike detail:
docs/upstream-notes.md#codex-spike-findings-2026-09-27-codex-01571-measured-in-the-container.

**Codex auth modes** (`mode` in `lettuce.json`; absent = `endpoint`, whose files are pinned byte for byte in
`bff/src/codex/settings.test.ts`).
- `subscription`: the BFF holds a Codex device login (`bff/src/chatgpt/login.ts`) on `bff-auth`, never
  under `LETTA_STATE_DIR`. `config.toml` gets a second provider, `lettuce_chatgpt`, whose base URL is the BFF's
  loopback proxy (`bff/src/codex/chatgpt/proxy.ts`) and whose token is a placeholder. The proxy forwards only
  `POST …/responses`, only from loopback, only while workers are enabled in this mode (else 400 with the reason); everything else is 404. It reads
  that switch from `bff-auth` (`bff/src/chatgpt/switch.ts`), written by the settings save: `lettuce.json` is writable by
  every agent shell, so never gate the plan on it. Under `SIGNIN=none` a session proves nobody asked, so turning
  the subscription on, signing in and signing out answer 403 (`chatGptWritable`); endpoint saves are untouched.
- **The login has a second consumer**: the ChatGPT plan as a main-model provider
  (`bff/src/chatgpt/provider-sync.ts`), which hands the app-server the access token and never the refresh
  token. One sign-in serves both, at `/api/chatgpt` with no `codex` profile in front of it; signing out ends
  both, and `usedBy` in the status says which are on. Why it renews at 8 days:
  docs/upstream-notes.md#chatgpt-plan-provider.
- **One owner per login**: a refresh token works once, and presenting it twice ends the login. Never copy the
  file, or run a second BFF on a copy of `bff-auth`. For the same reason `shutdown()` waits for a renewal
  under way (`ChatGptLogin.idle`), and one renewal never sets off the next within 30 s.
- **Keep the `lettuce` provider block while an endpoint is saved**: a thread remembers its provider, and Codex
  refuses to resume one whose provider is gone (so a subscription thread cannot resume in endpoint mode).
  Known limit: `model_context_window` is one setting for the whole file and is left out in subscription mode, so
  an endpoint thread resumed there gets Codex's guess (258,400 measured at 0.180.0). The screen says so.
- The proxy lifts Bun's 10 s idle timeout (`server.timeout(request, 0)`) or a slow answer is cut, and the
  shutdown drain waits for its open streams plus a minute after the last one (`WORKER_GRACE_MS`); a worker
  running a longer command at that moment can still be cut. A dead login answers a plain-text **400**: Codex shows the body as is
  and does not retry, whereas it retries a 401 or 404 five times.
- Client id and endpoints are Codex's own: re-check them against `codex-rs/login` on a `CODEX_VERSION` bump.

**Claude auth modes** (`mode` in `lettuce.json`; absent = `endpoint`). The shim sets each variable only if
unset, except as noted.
- `subscription`: the long-lived token from `claude setup-token` (run anywhere with a browser) →
  `CLAUDE_CODE_OAUTH_TOKEN`, plus `ANTHROPIC_MODEL` only when `subscriptionModel` is set. No
  `ANTHROPIC_BASE_URL` (it would send the token to a proxy) and no placeholder `ANTHROPIC_AUTH_TOKEN` (it
  outranks OAuth); it **deletes** inherited `ANTHROPIC_BASE_URL`/`_AUTH_TOKEN`/`_API_KEY`
  (`SUBSCRIPTION_UNSAFE_ENV`). The token alone satisfies the preflight unvalidated, so a bad one fails at the
  first request.
- `endpoint`: Claude Code speaks only the Anthropic Messages API (llama.cpp does not), so a user-supplied
  Anthropic-compatible base URL, model and optional token → `ANTHROPIC_BASE_URL`, `ANTHROPIC_MODEL`,
  `ANTHROPIC_AUTH_TOKEN`. Any token satisfies the preflight, so the shim injects a placeholder when none is
  configured (a checking proxy fails honestly later).
- Each mode keeps its own write-only token and model (`authToken`+`model`, `oauthToken`+`subscriptionModel`);
  the browser sees `hasAuthToken`/`hasOauthToken` and Save sends only the visible mode's fields.
- The subscription token is readable by every worker command and every agent shell (`lettuce.json`);
  `CLAUDE_CODE_SUBPROCESS_ENV_SCRUB` needs bubblewrap, which the image lacks. Documented in Settings and
  `docs/CONFIGURATION.md`, not mitigated. Measured preflight behaviour: 2.1.285, 2.1.289, 2.1.337.

## Proving a CLI bump without the shared stack

1. `bun run check-pin-upstream` first (hand probes lag both ways).
2. Scratch-build the app-server image from the `docker/codex` context (it `COPY`s the shims and
   `spawn-diagnostics.cjs` relatively): `docker build -f docker/codex/Dockerfile docker/codex --tag
   lettuce-app-server:probe --build-arg LETTA_CODE_VERSION=<pin> --build-arg GH_VERSION=<pin> --build-arg
   CODEX_VERSION=<new> --build-arg CLAUDE_CODE_VERSION=<new>` (the first two have no defaults). The build
   asserts each CLI installs and answers `--version` and writes `/opt/lettuce/features` (one `<name> <version>`
   line per CLI and `gh`): `docker run --rm --entrypoint cat lettuce-app-server:probe /opt/lettuce/features`.
3. Run both preflights through the shims with a stub `{"enabled": true}` at `CODEX_HOME/lettuce.json` /
   `CLAUDE_CONFIG_DIR/lettuce.json`. For **shape** questions (preflight JSON, stream-json flags) skip the
   image: `npm install --prefix <tmp> @anthropic-ai/claude-code@<new>`, run it with `HOME` and
   `CLAUDE_CONFIG_DIR` in a scratch dir, old and new side by side, with letta-code's full argv and one
   stream-json message on stdin, a dead `ANTHROPIC_BASE_URL`, any `ANTHROPIC_AUTH_TOKEN` (none stops before the
   handshake) and under `timeout` (it retries forever). Both must emit `system/init` and the
   `command_lifecycle` `started` line `acknowledgeInput` waits for.
4. Codex handshake: keep stdin open — `{ cat init.ndjson; sleep 6; } | codex app-server --stdio`
   (newline-delimited JSON-RPC); a closed stdin returns nothing and looks broken.
5. A real worker turn needs the operator's endpoint and key: say how far you proved it.
