# coding-workers

## Purpose

Two external coding CLIs — Codex and Claude Code — run as workers for the agent: letta-code spawns the
real binary and talks to it, and everything this repo owns makes the thing fit the container and decide
whether it may run at all. That is a `docker/codex/` shim on PATH, which rewrites Codex's sandbox
declaration to name the container as the boundary and refuses every execution while the Settings switch
is off; the endpoint, model and key rendered into `CODEX_HOME` / `CLAUDE_CONFIG_DIR` from Settings; and
the run viewer, which reconstructs each worker's session from the rollout and transcript files the CLIs
append to themselves. The capability is that arrangement: what a worker is told about its sandbox, what
a disabled worker still answers, what a Settings save writes and never echoes back, and where a finished
run can be read afterwards.

## Where it lives

- `docker/codex/Dockerfile` — installs the real CLIs under `/opt/codex` and `/opt/claude-code`
  unconditionally, symlinks the shims to `/usr/local/bin/codex` and `/usr/local/bin/claude`, writes the
  `/opt/lettuce/features` marker, and keeps agent-installed tools in `/opt/agent-tools`.
- `docker/codex/codex-shim.mjs` + `shim-core.mjs` — `isEnabled`, `isVersionInvocation` (`--version`,
  `-V`), `isAppServerInvocation` (first non-option argument), `rewriteLine` →
  `EXTERNAL_SANDBOX_POLICY`, `DISABLED_MESSAGE`.
- `docker/codex/claude-shim.mjs` + `claude-shim-core.mjs` — `buildEnv` (`endpoint` / `subscription`),
  `PLACEHOLDER_AUTH_TOKEN`, `SUBSCRIPTION_UNSAFE_ENV`, `isVersionInvocation` (`--version`, `-v`, `-V`).
- `bff/src/codex/settings.ts` — `CODEX_HOME` (`/root/.letta/codex`), `lettuce.json` (+ legacy
  `letta-ui.json`), `renderCodexConfigToml` (provider `lettuce`, `wire_api = "responses"`),
  `renderCodexAuthJson`, `suggestCodexBaseUrl`.
- `bff/src/codex/service.ts` / `routes.ts` — `saveCodexSettings`, `reapplyCodexSettings`, `GET`/`PUT
  /api/codex/settings`, `GET /api/codex/runs[/:threadId]`.
- `bff/src/codex/rollout.ts` — `parseRollout`, `candidateDayDirs` (the day comes from the UUIDv7 thread
  id), `isCodexThreadId`, `summarizeRun`, `parseSessionIndex`.
- `bff/src/claude/settings.ts` — `CLAUDE_HOME` (`/root/.letta/claude`), `mode`, per-mode
  `authToken`/`model` and `oauthToken`/`subscriptionModel`, `toPublicClaudeSettings`.
- `bff/src/claude/service.ts` / `routes.ts` / `transcript.ts` — `reapplyClaudeSettings`,
  `GET`/`PUT /api/claude/settings`, `GET /api/claude/runs[/:sessionId]`, `parseTranscript`,
  `RUNNING_WINDOW_MS`.
- `bff/src/codex/policy-mod.ts` — the agent-policy mod that denies a blocked agent's worker launch for
  both spellings (`harness:` and `subagent_type:`) and asks the BFF about ids the baked list has never
  seen (`/internal/agent-access/`).
- `docker/compose.yml` — `CODEX_HOME`, `CLAUDE_CONFIG_DIR`, the `CODEX_VERSION` / `CLAUDE_CODE_VERSION`
  build args, the `codex` / `claude` virtual profile tokens (see `feature-profiles`).
- Web: Settings → Codex workers, Settings → Claude Code workers, and the Tasks → runs viewer.

## Upstream boundary

- letta-code owns the worker: a model reaches one with a `Handoff` naming `harness: "codex"` or
  `"claude-code"` (before 0.34.90 the field was `subagent_type`, which still arrives on the wire path),
  and it spawns `codex app-server --stdio` or `claude --print --input-format stream-json …` from PATH
  with a prompt and a cwd. We add no fork delta — the shim is what PATH resolves to.
- Two upstream calls decide whether a worker is usable, and both go through the shim: `codex --version`
  and `claude auth status --json` (which needs `loggedIn: true`). Everything the Settings switch governs
  happens one step later, at the spawn.
- The full run lives in the CLI's own files, not in letta-code: `$CODEX_HOME/sessions/YYYY/MM/DD/
  rollout-<time>-<thread id>.jsonl` (UUIDv7 ids) and `$CLAUDE_CONFIG_DIR/projects/<cwd-slug>/
  <session id>.jsonl` (UUIDv4). letta-code keeps only the worker's final message, and the synthetic
  follow-up ids are `codex_<thread id>` / `claude_<session id>`.
- The sandbox is the container: the agent filesystem sandbox is off by decision, so Codex is told the
  sandbox is external rather than asked to build its own, and a worker has the reach of an agent shell.

## Requirements

### Requirement: A worker is started by naming a harness, and both CLIs are in every image

A worker SHALL be launched by a `Handoff` naming `harness: "codex"` or `harness: "claude-code"` (the
older `subagent_type` spelling SHALL still be recognised where it arrives), and both CLIs SHALL be
installed in every app-server image — enabling a worker SHALL be a Settings change, never a rebuild.

#### Scenario: An agent hands work to Codex

- **WHEN** an agent's `Handoff` names `harness: "codex"`
- **THEN** letta-code spawns `codex` from PATH — the shim — which passes the prompt through to the real
  CLI under `/opt/codex`, and the task's follow-up id is `codex_<thread id>`

#### Scenario: A deployment stops offering the workers

- **WHEN** the `codex` token is dropped from `COMPOSE_PROFILES`
- **THEN** the CLI is still installed and still answers its version; what changes is that the connect-time
  reapply writes `enabled: false` into the settings the shim reads, so runs refuse while the saved
  endpoint, model and key survive (see `feature-profiles`)

### Requirement: The shim gates execution and never gates naming the CLI

With workers disabled the shim SHALL refuse every invocation that could run a worker — writing its
message to stderr and exiting non-zero — and SHALL answer a bare version flag whatever the switch says.

#### Scenario: A worker is switched off

- **WHEN** `lettuce.json` is absent, unreadable or says `enabled: false` and letta-code spawns
  `codex app-server --stdio`
- **THEN** the spawn fails with "Codex workers are disabled. Enable them in the web UI under
  Settings → Codex.", and the task reports that stderr as its error

#### Scenario: An operator asks what is actually installed

- **WHEN** `codex --version` (or `-V`), or `claude --version` / `-v` / `-V`, is run in the container with
  the workers off
- **THEN** the shim prints the real CLI's version and exits 0, so `/opt/lettuce/features` is not the only
  record of what the image holds

#### Scenario: A disabled Claude worker fails its own preflight

- **WHEN** Claude Code workers are disabled and letta-code runs `claude auth status --json`
- **THEN** that call is refused with the disabled message — it is not a version flag — and the task
  reports the worker as not ready

### Requirement: Codex is told the container is the sandbox

For every Codex app-server session the shim SHALL replace the `sandboxPolicy` on a `turn/start` with
`{type: "externalSandbox", networkAccess: "enabled"}` and pass every other byte through unchanged,
identifying the session by the first non-option argument rather than `argv[1]`.

#### Scenario: Whatever upstream asks for, the policy stays ours

- **WHEN** letta-code sends a turn carrying any other sandbox policy
- **THEN** the line reaching the real CLI carries `externalSandbox`, and a message that is not JSON or
  carries no `sandboxPolicy` is forwarded byte for byte

#### Scenario: The subcommand is not the first argument

- **WHEN** the invocation begins with Codex CLI overrides such as `-c key=value` before `app-server`
- **THEN** the shim still recognises it as an app-server session and rewrites, rather than silently
  forwarding upstream's policy

#### Scenario: A worker is not more confined than a shell

- **WHEN** a Codex worker runs a command or reaches the network
- **THEN** it has the reach of an agent shell in the same container — Codex enforces nothing itself under
  an external sandbox, and the UI offers no network toggle for it

### Requirement: Worker configuration is rendered into the CLI's own home, and its key never goes back to the browser

The BFF SHALL keep each worker's saved settings as `lettuce.json` under `CODEX_HOME` /
`CLAUDE_CONFIG_DIR` on the letta-home mount and render from them on every save and every upstream
connect — Codex's `config.toml` (provider `lettuce`, `wire_api = "responses"`) and `auth.json`; Claude
Code's env at spawn time — and the public settings SHALL carry only whether a secret is set.

#### Scenario: A save writes the files in the safe order

- **WHEN** the operator saves the Codex endpoint, model and key
- **THEN** `config.toml` and `auth.json` are written before `lettuce.json`, so the shim never sees
  `enabled: true` beside a config describing something else
- **AND** the response and every later GET report `hasApiKey`, never the key

#### Scenario: Enabling without an endpoint is refused

- **WHEN** a save turns Codex on with no base URL or no model, or Claude on in subscription mode with no
  OAuth token
- **THEN** the save answers 400 naming what is missing and writes nothing

#### Scenario: A BFF upgrade changes the rendering

- **WHEN** the BFF reconnects to an app-server that has not been recreated
- **THEN** it re-renders every worker file from the stored settings, so a rendering change reaches an
  existing install; with nothing stored it writes nothing and the shim stays disabled

### Requirement: Claude Code authenticates in exactly one of two modes, each with its own token and model

`mode` SHALL be `endpoint` (an Anthropic-compatible base URL, model and bearer token injected as
`ANTHROPIC_BASE_URL`, `ANTHROPIC_MODEL`, `ANTHROPIC_AUTH_TOKEN`) or `subscription` (the long-lived token
`claude setup-token` printed, injected as `CLAUDE_CODE_OAUTH_TOKEN`), and the two modes SHALL keep
separate token and model fields so switching back and forth loses neither.

#### Scenario: A subscription worker starts

- **WHEN** `mode` is `subscription`
- **THEN** the shim injects the OAuth token (and the subscription model if set) and removes any inherited
  `ANTHROPIC_BASE_URL`, `ANTHROPIC_AUTH_TOKEN` and `ANTHROPIC_API_KEY` — the one exception to "the
  environment wins", because each would redirect or shadow the OAuth token

#### Scenario: An endpoint worker starts with no token configured

- **WHEN** `mode` is `endpoint` and no `authToken` was saved
- **THEN** the shim injects a placeholder bearer so the `auth status` preflight passes honestly, and a
  proxy that checks the token fails at request time rather than at startup

#### Scenario: The browser saves one mode

- **WHEN** the settings form is saved
- **THEN** only the visible mode's fields are sent, and each token is write-only — omitted keeps the
  saved value, blank or null clears it

### Requirement: A worker's run is readable from the CLI's own files

`GET /api/codex/runs[/:threadId]` and `GET /api/claude/runs[/:sessionId]` SHALL list and parse the
rollout and transcript files the CLIs append to, so a run can be read while it is going and long after,
and SHALL refuse an id that is not a real thread or session id.

#### Scenario: Reading one finished run

- **WHEN** the runs viewer asks for a Codex thread id
- **THEN** the BFF finds the rollout under the day directory derived from that UUIDv7 id and returns the
  parsed steps, or 404 when no rollout exists
- **AND** an id that is not a Codex thread id is a 400, not a failed lookup

#### Scenario: Deciding whether a Claude run is still going

- **WHEN** the list is built from `projects/` transcripts, which carry no mtimes
- **THEN** recency comes from each file's newest entry timestamp and a run is "running" only within five
  minutes of it, with unknown entry types skipped rather than fatal

#### Scenario: The Runs pane is scoped to one agent

- **WHEN** the list is asked with `?agent=<id>`
- **THEN** only that agent's runs come back, plus a count of the ones the filter dropped, and an
  unknown agent id is a 400

### Requirement: An agent blocked from a worker cannot start one by another spelling

The permission mod the BFF renders SHALL deny a worker launch for agents blocked in Agent → Tools,
matching on the arguments rather than the tool name and covering both the `harness:` and
`subagent_type:` spellings plus the `codex_` / `claude_` follow-up id prefixes — and its denial SHALL
hold in every permission mode, Unrestricted included.

#### Scenario: A blocked agent tries anyway

- **WHEN** an agent whose Codex access is off hands work to the Codex harness
- **THEN** the call is refused with a reason telling the agent to tell the user and not to try another
  way, and the refusal is the same under Unrestricted

#### Scenario: A subagent of a blocked agent starts a worker

- **WHEN** the mod sees an agent id its baked list has never heard of
- **THEN** it asks the BFF `/internal/agent-access/<id>` — walking the parent chain — before allowing the
  launch, so the block reaches past the first generation

#### Scenario: Nothing is blocked

- **WHEN** no agent is blocked from either worker
- **THEN** the rendered mod registers nothing — the protocol cannot delete the file

### Requirement: A delegated run keeps reporting while it waits on background work

While a delegated worker run is waiting on background work, its progress reports SHALL still be recorded,
so the run's transcript and its Tasks row keep telling the truth about what it is doing instead of going
silent until the wait ends. A run whose transport drops or whose backend reports failure SHALL still end with
that error rather than hang, and the error SHALL NOT carry a secret the worker had in its environment.

#### Scenario: A waiting run is not a silent run

- **WHEN** a Codex or Claude Code worker run waits on background work before finishing
- **THEN** its progress reports keep appearing in its transcript while it waits
- **AND** the run still ends with a report of what it produced

#### Scenario: A failed run says so

- **WHEN** a worker's transport drops or its backend reports the turn failed
- **THEN** the run ends with that error, and the text handed back has any token or key from the worker's
  environment replaced rather than repeated

### Requirement: Delegation skills teach the current launch keys

The shipped delegation skills SHALL show `Agent` and `Handoff` launches with the keys upstream accepts:
`title` for the short label and `task` for the job. Since 0.34.103 upstream rejects a launch that carries
no `title`, and it has no compatibility path for the old `description`/`prompt` spelling, so a skill that
teaches the old keys would send a launch upstream refuses.

#### Scenario: No skill teaches the retired launch keys

- **WHEN** the shipped delegation skill files are grepped for a launch example line
- **THEN** none passes `description:` or `prompt:` as launch arguments
- **AND** the Handoff launch guidance names `title` and `task`

### Requirement: The rebuilt image answers the worker preflight

After each upstream sync rebuilds the app-server image, the image SHALL still carry the coding CLIs:
`codex --version` SHALL exit 0 inside the app-server container, and `claude auth status --json` SHALL
answer `loggedIn: true` through its shim with a temporary enabled worker setting in place. The Codex
spawn argv SHALL stay `[...configArgs, "app-server", "--stdio"]`, unchanged by #6365, and a real worker
launch SHALL still finish a turn.

#### Scenario: The preflight passes in the rebuilt image

- **WHEN** the sync deploys its rebuilt app-server image
- **THEN** `codex --version` exits 0 inside the app-server container

#### Scenario: The Claude preflight answers with a temporary setting

- **WHEN** a temporary enabled worker setting is written in the flow instance's container and `claude auth status --json` runs through the shim
- **THEN** it answers `loggedIn: true`, and the temporary setting is removed again

#### Scenario: A real worker still runs a turn

- **WHEN** the operator launches a Codex worker on their own endpoint after the release redeploy
- **THEN** it starts through the shim and returns its final message

### Requirement: A worker launch with no model inherits the parent agent's model

Since 0.34.105 a delegated launch that names no model inherits the parent agent's model; since 0.34.107
upstream first loads the model catalog before resolving an inherited or explicit model. A launch with no
model SHALL still run on the parent agent's model on the synced release.

#### Scenario: A live launch inherits the parent's model

- **WHEN** the operator launches a delegated worker that names no model
- **THEN** the run answers on the parent agent's own model

### Requirement: A bumped worker CLI answers its preflight from the built image

After a `CODEX_VERSION` or `CLAUDE_CODE_VERSION` bump, the app-server image SHALL answer both worker
preflights through the shims — `codex --version` prints the pinned version, and
`claude auth status --json` answers `loggedIn: true` when the settings the shim reads enable workers —
and the `/opt/lettuce/features` marker SHALL list the pinned `codex`, `claude` and `gh` versions.

#### Scenario: The preflights answer in the flow's own instance

- **WHEN** the flow's review instance is deployed after a coding-CLI bump
- **THEN** `codex --version` prints the pinned version through the shim
- **AND** `claude auth status --json` answers `loggedIn: true` with a temporary enabled stub in place
- **AND** `/opt/lettuce/features` lists the pinned `codex`, `claude` and `gh` versions

#### Scenario: A real worker still runs a turn

- **WHEN** the operator launches a Codex and a Claude Code worker on their own endpoint
- **THEN** each run starts and returns its final message
