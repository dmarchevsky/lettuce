---
name: lettuce-coding-workers
description: 'lettuce external coding-worker mechanics: a `Handoff` naming `harness: "codex"` / "claude-code" (before 0.34.90: `subagent_type`), the docker/codex shims on PATH, the workspaceWrite → externalSandbox rewrite, preflight commands (`codex --version`, `claude auth status --json`), CODEX_HOME / CLAUDE_CONFIG_DIR config rendering, Claude subscription (`claude setup-token`) vs endpoint auth, rollout and transcript files behind GET /api/codex/runs and /api/claude/runs, the codex_<thread>/claude_<session> agent ids, cwd of cron/channel workers, and the CODEX_VERSION / CLAUDE_CODE_VERSION pin sites. Read before touching docker/codex/, bff/src/codex/, bff/src/claude/, Settings → Codex/Claude Code workers, or the app-server Dockerfile.'
---

# Codex and Claude Code workers

Loaded from `AGENTS.md`. letta-code spawns the real CLIs; a shim makes them fit this container, and the Settings switch decides whether they run at all.

- **Codex workers: letta-code runs them, a shim makes them fit this container.** Since 0.33,
  a worker launch accepts Codex and spawns `codex app-server --stdio` from PATH
  (`tools/impl/external-coding-agent.ts`, `codex-app-server.ts`); since 0.34.90 the tool spelling is
  `Handoff` with `harness: "codex"` (`subagent_type: "codex"` survives only on the wire launch, which
  upstream translates — see `lettuce-upstream-sync`). Our
  app-server image (`docker/codex/Dockerfile`) installs the real CLI under `/opt/codex` **always**
  — there is no build-time coding token any more (`CODING_FEATURES` is gone), so a local image holds
  what the published one holds and a profile token is only the Settings gate — and always puts
  `docker/codex/codex-shim.mjs` on PATH as `codex` — with an image old enough to lack the
  CLI the shim's preflight fails with ENOENT and the task reports it. Upstream
  unmodified.
  - The shim's one rewrite: letta sends a `sandboxPolicy` on every `turn/start`, and the shim
    replaces **whatever value it carries** with `{type: "externalSandbox", networkAccess:
    "enabled"}` (`rewriteLine` matches on the field, not its value) and passes every other byte
    through. The original reason was upstream's `workspaceWrite`, which Codex builds with bubblewrap
    and Docker's default seccomp/AppArmor refuse; since 0.34.14 upstream asks for
    `{type: "dangerFullAccess"}` instead, so the bubblewrap refusal is history and the rewrite now
    just keeps the policy ours whatever upstream asks for. Either way a worker has the same reach as
    an agent shell (the whole container, other agents' memory included) and Codex enforces nothing,
    network included — the UI offers no network toggle. Spike detail (`use_legacy_landlock`,
    `requirements.toml` `allowed_sandbox_modes`, the placeholder `auth.json`):
    docs/upstream-notes.md#codex-spike-findings-2026-09-27-codex-01571-measured-in-the-container.
  - **The preflight is `codex --version`** (since 0.33.3), and the shim answers it **whatever the
    Settings switch says**: naming the CLI is not execution, and it is how the image marker (written
    by the Dockerfile, which runs the real binary) and an operator read what is here. So with
    workers disabled the preflight passes and the refusal lands one step later, on the
    `codex app-server` spawn — upstream puts that stderr in the task error, which reads "Codex
    app-server closed (exit code 1): <our disabled message>". Version flags measured on 0.169.1:
    `--version` and `-V`; `-v` is a CLI error, so the shim does not treat it as one.
  - **The spawn is not always `app-server` first.** Since 0.34.44 letta-code can prepend Codex CLI
    overrides (`-c key=value`) when it proxies a worker's model calls for tracing — a Cloud-only path
    that cannot fire on the local backend — so the shim finds its subcommand in the first **non-option**
    argument (`isAppServerInvocation`), not `argv[1]`. Miss that and the sandbox rewrite stops silently.
  - **Configuration is Settings → Codex workers, owned by the BFF** (`bff/src/codex/`). It
    stores `lettuce.json` in `CODEX_HOME=/root/.letta/codex` (persisted, so threads survive
    recreates and `SendAgentMessage` follow-ups can resume them) and renders `config.toml`
    (provider `lettuce`, `wire_api = "responses"` — the endpoint must serve `/v1/responses`,
    which llama.cpp does) and `auth.json` from it, on every save and every upstream connect.
    The API key never goes back to a browser. `lettuce.json` is also the switch: the shim
    refuses to run until it says `enabled`, and that refusal is what a task reports. With the
    `codex` token off the connect-time reapply writes `enabled: false` regardless of the stored
    switch and the settings save route 404s — the endpoint and key survive, only the switch
    resets.
  - **The settings file was renamed from `letta-ui.json`, and both names are live on purpose.**
    The shim that reads it ships inside the app-server image, which is only rebuilt when
    letta-code is bumped, so the BFF reads new-then-old and mirrors every write into the old
    name (`bff/src/internal-tools/legacy.ts`, the `*_LEGACY_PATH` constants). Same for
    `/opt/lettuce/features` (written by the image, read by the BFF, old path tried second) and
    `LETTUCE_SPAWN_DIAG_OFF` (which still accepts `LETTA_UI_SPAWN_DIAG_OFF`). Do not delete the
    fallbacks until the pinned image postdates the rename.
  - **letta keeps only a worker's final message.** The full run lives in Codex's rollout,
    `$CODEX_HOME/sessions/YYYY/MM/DD/rollout-<time>-<thread id>.jsonl`, appended live. Thread
    ids are UUIDv7, so the day directory comes from the id. `GET /api/codex/runs[/:threadId]`
    parse it (`codex/rollout.ts`); the viewer polls while a run is going. The task notification
    carries `agent_id=codex_<thread id>` (success only), which is how a transcript entry links
    to its run. The live `update_subagent_state` snapshot does **not** carry it (`agent_url`
    stays null for external workers), hence the "Codex runs" list in Tasks.
  - **cwd is whatever the parent runtime's is:** `/work/<agent-id>` for UI conversations, but
    `/work` for a runtime started without a cwd (cron- and channel-fired ones).
  - Upstream drift to watch: the shim depends on letta's `turn/start` shape and the preflight
    command; re-verify both on every letta-code or Codex bump (`CODEX_VERSION` is pinned in
    compose, never floated).
  - **The worker's PATH is no longer just the image's.** Since 0.34.26 upstream wraps the spawn env
    in `withNativeCliPath` (`utils/native-cli-env.ts`), which *appends* `$HOME/.local/bin` to PATH
    and copies the env rather than rebuilding it — so the `docker/codex/Dockerfile` ENV that keeps
    agent-installed CLIs in `/opt/agent-tools` still wins, and nothing is sourced from a login shell.
    0.34.37 made **resumes** take the same wrapped env as launch. A worker that suddenly cannot find
    `codex` after a bump is a PATH question, not a shim bug.
  - Upstream accepts **four** worker types now (`claude-code | codex | opencode | cursor`,
    `external-coding-agent.ts`; Cursor landed in 0.34.26 and authenticates with `CURSOR_API_KEY`).
    We ship two. There is also a native model catalog per worker (`external-worker-models.ts`,
    `--worker …`, since 0.34.27) which our Settings sections do not use yet — it is the difference
    between a model picker and a free-text field.
- **Claude Code workers: the same arrangement, minus the sandbox rewrite.** Since 0.33 upstream
  also accepts a claude-code worker (`harness: "claude-code"` on a `Handoff` since 0.34.90) and spawns
  `claude --print --input-format
  stream-json --output-format stream-json …` with the prompt on stdin
  (`tools/impl/claude-stream-session.ts`). The image installs the real CLI under
  `/opt/claude-code` always, like Codex above, and puts `docker/codex/claude-shim.mjs` on PATH as
  `claude`; the shim rewrites
  nothing (argv and stdin pass through verbatim) — its whole job is env injection and the
  switch.
  - **Two auth modes, `mode` in `lettuce.json`** (in `CLAUDE_CONFIG_DIR=/root/.letta/claude`,
    on the letta-home mount; absent `mode` = `endpoint`, which is what every file saved before
    the mode existed holds). There is no config file to render; the shim injects env, each
    variable only if not already in the env (`claude-shim-core.mjs` `buildEnv`).
    - `subscription`: the long-lived OAuth token `claude setup-token` prints (run on any machine
      with a browser; nothing logs in inside the container), injected as
      `CLAUDE_CODE_OAUTH_TOKEN`, plus `ANTHROPIC_MODEL` only when `subscriptionModel` is set. The
      shim sets **no** `ANTHROPIC_BASE_URL` (it would send the subscription token to a proxy) and
      **no** placeholder `ANTHROPIC_AUTH_TOKEN` (it outranks the OAuth token in Claude Code's auth
      order and would shadow it). It also **deletes** any of `ANTHROPIC_BASE_URL`,
      `ANTHROPIC_AUTH_TOKEN` and `ANTHROPIC_API_KEY` it inherited (`SUBSCRIPTION_UNSAFE_ENV`), the
      one exception to "the environment wins".
    - `endpoint`: Claude Code speaks only the Anthropic Messages API, which llama.cpp does not
      serve, so this takes a user-supplied Anthropic-compatible base URL (a LiteLLM-style proxy
      or any Anthropic-API gateway), a model id and an optional token → `ANTHROPIC_BASE_URL`,
      `ANTHROPIC_MODEL`, `ANTHROPIC_AUTH_TOKEN`.
    - Each mode keeps its own write-only token and model (`authToken` + `model`, `oauthToken` +
      `subscriptionModel`), so a switch never sends one mode's model id to the other's API. The
      browser sees only `hasAuthToken` / `hasOauthToken`, and its Save sends only the visible
      mode's fields.
    - The subscription token is readable by every command a worker runs (it is in the worker's
      env) and by every agent shell (`lettuce.json`). Claude Code's own
      `CLAUDE_CODE_SUBPROCESS_ENV_SCRUB` needs bubblewrap, which the image deliberately lacks
      (see the sandbox note in `AGENTS.md`), so it cannot help here. The exposure is documented
      in Settings and `docs/CONFIGURATION.md`, not mitigated.
  - **The preflight is `claude auth status --json`** and needs `{"loggedIn": true}` on stdout
    with exit 0 — measured on 2.1.285, 2.1.289 and 2.1.337: any `ANTHROPIC_AUTH_TOKEN` value satisfies it,
    so in endpoint mode the shim injects a placeholder when none was configured (a proxy that
    checks the token fails honestly at request time); `CLAUDE_CODE_OAUTH_TOKEN` alone satisfies it
    too (`authMethod: "oauth_token"`), unvalidated, so a bad or expired subscription token also
    fails only at the first request. Disabled workers: the shim refuses every call that could run a
    worker with our message, which the task reports as "claude-code authentication is not ready: …".
    `--version` (measured: also `-v` and `-V`) is the exception and answers with the switch off, on
    the inherited env with nothing injected — the gate is on execution, not on naming the CLI.
  - **Runs live in Claude's own transcripts**, `$CLAUDE_CONFIG_DIR/projects/<cwd-slug>/
    <session-id>.jsonl` (slug = absolute cwd, non-alphanumerics → `-`), appended live. Session
    ids are plain UUIDv4 — not Codex's UUIDv7 — and the listing has no mtimes, so recency comes
    from each file's newest entry timestamp and "running" is a 5-minute-since-last-entry
    heuristic. `GET /api/claude/runs[/:sessionId]` parse it leniently (`claude/transcript.ts`;
    the format is internal to Claude Code and may change between versions). The task
    notification carries `agent_id=claude_<session id>`.
  - Pin site: `CLAUDE_CODE_VERSION` in compose (a build arg) plus the same literal in the
    `docs/CONFIGURATION.md` defaults table — `check-version-pin` asserts those two agree, and
    `check-pin-upstream` compares the compose one against npm's **`latest`** dist-tag, which is
    the channel we follow. The package also publishes `stable` (behind `latest` today) and `next`
    (level with or ahead of it), so reading either of those names the wrong version. It is
    separate from `LETTA_CODE_VERSION`. The shim depends on the preflight shape and the
    stream-json flags; re-verify on every bump.
  - **A shim change ships with the next release, not with a pin bump.** Locally the image tag names
    version pins rather than shim content, so `compose up` without `--build` keeps the old image; the
    release rebuilds and publishes it either way. Either way it recreates `app-server`, and a
    `CLAUDE_CODE_VERSION` bump re-verifies the preflight shape anyway (subscription mode came with
    2.1.289).

## Proving a CLI bump without touching the running stack

Both CLIs are provable in a throwaway image, so a bump never needs the shared stack (and never kills anyone's
turn):

1. **`bun run check-pin-upstream` first** — it reports `CODEX` and `CLAUDE_CODE` (with every other pin)
   against their registries. A hand probe lies both ways: npm's `latest` lags a fresh publish by hours, and
   the upstream mirror's tags lag too.
2. **Scratch-build the app-server image** from the `docker/codex` context — that is the context the
   Dockerfile expects, since it `COPY`s the shims and `spawn-diagnostics.cjs` by relative path — under a
   throwaway tag: `docker build -f docker/codex/Dockerfile docker/codex --tag lettuce-app-server:probe
   --build-arg LETTA_CODE_VERSION=<pin> --build-arg GH_VERSION=<pin> --build-arg CODEX_VERSION=<new>
   --build-arg CLAUDE_CODE_VERSION=<new>`. `LETTA_CODE_VERSION` and `GH_VERSION` have no defaults (compose
   supplies both), so the build only works with them spelled out. It asserts each CLI installs and answers
   `--version` and writes `/opt/lettuce/features` — one `<name> <version>` line per CLI the image holds,
   coding CLIs and `gh`, whatever any token says — all without touching a container. Read it back with
   `docker run --rm --entrypoint cat lettuce-app-server:probe /opt/lettuce/features`.
3. **Run the two preflights the way letta-code does**, through the shims in that image, with a stub config
   so the worker switch reads on: `{"enabled": true}` at `CODEX_HOME/lettuce.json` (resp.
   `CLAUDE_CONFIG_DIR/lettuce.json`). `codex --version` and `claude auth status --json` — which must answer
   `{"loggedIn": true}` — are exactly the two calls upstream makes. For the **shape** question — did the
   preflight's JSON change, are our stream-json flags still accepted — the same two calls answer one level
   cheaper with no image at all: `npm install --prefix <tmp> @anthropic-ai/claude-code@<new>` and run
   `<tmp>/node_modules/.bin/claude` with `HOME` and `CLAUDE_CONFIG_DIR` pointed at a scratch dir, old and new
   side by side, with the full argv letta-code passes and one stream-json message on stdin against a dead
   `ANTHROPIC_BASE_URL` — with `ANTHROPIC_AUTH_TOKEN` set to any value (with no auth env at all it stops
   before the handshake) and under `timeout`, because against a dead URL it retries until it is killed.
   Both emit `system/init` and the `command_lifecycle` `started` line that
   `acknowledgeInput` waits for, which is the whole handshake short of a real model call.
4. **For the Codex handshake, keep stdin open.** `{ cat init.ndjson; sleep 6; } | codex app-server --stdio`
   with newline-delimited JSON-RPC; feed it and close stdin and the process returns nothing, which reads like
   a broken CLI rather than like a closed pipe.
5. **What is never skippable:** a real worker turn needs the operator's endpoint and key, so a bump is proven
   locally up to the handshake and the turn itself stays the operator's pass — say which you did.
