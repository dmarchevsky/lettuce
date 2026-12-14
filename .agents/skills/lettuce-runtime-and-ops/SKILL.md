---
name: lettuce-runtime-and-ops
description: 'lettuce runtime/ops mechanics: the LLM timeout bounds prefill not generation (env names, parse rules, dead createLocalProviderFetch, a change recreates app-server); the agent web-app port block (AGENT_APPS_PUBLISHED off by default, AGENT_APP_PORTS the one range, docker/agent-app-ports.yml the conditional mapping), the serving-web-apps skill and its off stub, shared cookies, and never bind-mounting repo files; agent-installed tools in /opt/agent-tools (image ENV, appended PATH, login-shell re-append, cron env, system-cron); and "Subagent process exited with code unknown" = a failed spawn (init: true, pids.max, spawn-diagnostics). Read before touching LLM timeout env, app-server env in docker/compose.yml, docker/agent-app-ports.yml, AGENT_APP_PORTS, the agent-tools ENV in docker/codex/Dockerfile, or debugging subagent spawns.'
---

# App-server runtime limits and ops traps

## LLM timeout

- **It bounds prefill, not generation; there is no idle timeout.** A streaming fetch resolves on headers, so
  the clock covers connect + queueing + prompt eval; a long generation is never cut and a stalled stream never
  rescued. `docker/compose.yml` raises the 5-minute default to 30.
- Env, most specific first: `LETTA_CODE_OPENAI_COMPATIBLE_TIMEOUT_MS`, `OPENAI_COMPATIBLE_TIMEOUT_MS`,
  `LETTA_CODE_LOCAL_PROVIDER_TIMEOUT_MS`; a stored `timeout` on the provider record outranks all. Values: ms,
  `600s`, `10m`, or `false`; **an unparseable value throws**.
- A timeout is retryable (`RETRYABLE_LOCAL_PROVIDER_DETAIL_PATTERNS`); a GPU fault
  (`vk::Queue::submit: ErrorDeviceLost`) is `local_backend_error` and ends the turn.
- `createLocalProviderFetch` is dead code — do not "fix" timeouts there
  (docs/upstream-notes.md#llm-timeout-internals). Changing this env recreates `app-server`, dropping the BFF's
  connection.

## Agent web apps

- **The port block is conditional and its default is none.** `AGENT_APPS_PUBLISHED=on` publishes it
  (`AGENT_APPS_BIND`, default `0.0.0.0`, says where); unset publishes no agent-app port at all. Compose cannot
  make a `ports:` entry conditional, so the mapping sits in `docker/agent-app-ports.yml` as two services named
  `on` and `off` and `app-server` extends whichever `AGENT_APPS_PUBLISHED` names — read that file before
  touching either side. `AGENT_APP_PORTS` (default `3000-3099`) is the one range for the container side, the
  host side, and what agents are told; `bff/src/config.ts` parses the same variables and
  `bff/src/auth/origin.ts` guards the host side, so no literal range is baked into the app.
- An agent's server runs inside the app-server. No auth in front of the published ports; processes die with the
  container.
- Agents learn this from the global skill `docker/agent-skills/serving-web-apps` (every skill's name and
  description is in context each turn, so it reaches cron and channel turns without touching memory). It ships
  in the **bff image**; `bff/src/agent-skills.ts` writes it into `/root/.letta/skills/` on every connect
  (`write_file` creates directories), overwriting agent edits. **With the block off, a stub is written in its
  place** — the file protocol has no delete, so an old copy could only ever be overwritten, and a skill naming
  unreachable ports is worse than one saying the feature is off. A skill's frontmatter `name` must match its
  directory.
- **Shared plain-http host = shared cookies** (cookies ignore ports: `:8090` and `:3005` exchange the session).
  The BFF gets `AGENT_APP_HOST` only to warn at boot when it equals `PUBLIC_ORIGIN`'s host over http (or is
  unset with a loopback origin). The fix is the operator's (a second hostname, or https); the request-origin
  check (`lettuce-access-and-signin`) stops forged requests regardless.
- **Never bind-mount repo files into a service**: the prod deploy manager runs compose in its own container, so
  a relative `./…` source is an empty host directory, silently. Build contexts are fine; repo content travels
  in an image.

## Agent-installed tools (`/opt/agent-tools`)

- A recreate wipes the container layer, so `docker/codex/Dockerfile` ENV points `NPM_CONFIG_PREFIX`,
  `CARGO_HOME`, `GOBIN` and the `UV_*` dirs at `/opt/agent-tools` (the `tools/` mount) and **appends** its bin
  dirs to `PATH` — never prepends, or an agent's `npm i -g @letta-ai/letta-code` would replace the pinned
  server and the shims on the next start. ENV, not compose, so `docker exec` shells see it too.
- **Login shells lose the PATH part** (Debian's `/etc/profile` resets root's `PATH`; `exec_command` and coding
  workers run `bash -lc`), so `/etc/profile.d/agent-tools.sh` re-appends `AGENT_TOOLS_PATH`.
- **The image also puts `rg` on `PATH` itself** (`docker/codex/Dockerfile`): `/usr/local/bin/rg` is a symlink
  to the ripgrep inside the pinned letta-code install (`@vscode/ripgrep`), and `/opt/lettuce/features` holds
  its `ripgrep <version>` line. Without it, letta-code's `rg --version` PATH probe failed once per 30-second
  cache window — one `spawn-diag` line each — and a cron job through `agent-env` or a coding worker's shell
  had no `rg`. A baked binary has to live in a system folder: `/opt/agent-tools` and `/root/.letta` are both
  bind mounts, so a file put there in the image is invisible to a running container.
- uv is `only-managed` (never `/usr/bin/python3`). Caches stay off the mount (`~/.cache/uv` with
  `UV_LINK_MODE=copy`; Go's default `GOPATH`), so backups hold only what cannot be re-downloaded. Changes reach
  hosts with the next release's image.
- **Cron jobs get none of this** (`PATH=/usr/bin:/bin`, no `node`): `/usr/local/bin/agent-env`
  (`docker/codex/agent-env`) re-runs a command with PID 1's env (image ENV + compose) — for cron only; agent
  shells take theirs from letta-code's `getShellEnv` (per-agent values PID 1 lacks).
- **System cron**: at each start the base entrypoint copies `/root/.letta/system-cron/` into `/etc/cron.d`
  (never deleting — stopping a job means removing both copies) and replaces root's crontab with
  `/root/.letta/system-crontab/root`, else `crontab -r` (so `crontab -e` does not survive). The Tasks tab lists
  that folder read-only (`GET /api/system-cron`, `bff/src/system-cron.ts`); a job's `# agent:` header names
  its owner, mapped to the top-level agent.
- What no variable covers (verified release downloads, the Go toolchain replaced whole, uv for Python, Rust
  only prebuilt via cargo-binstall — no C linker, `Wake` vs cron, no apt) is in
  `docker/agent-skills/installing-tools`.

## "Subagent process exited with code unknown before returning a result"

It means the **spawn failed**: subagents are child `letta` processes (`executeSubagent`); a null exit code
*and* signal comes only from the child's `error` event, which `spawnSubagentProcess` discards (empty stderr,
no errno).
- `init: true` on `app-server` makes PID 1 reap orphans; without it zombies pile up against the cgroup's
  `pids.max` and spawns fail with `EAGAIN` (docs/upstream-notes.md#zombie-eagain-diagnosis-2026-09-29).
- `docker/codex/spawn-diagnostics.cjs` is preloaded into every node process (`ENV NODE_OPTIONS=--require …` in
  the Dockerfile, never compose — a missing `--require` target kills every node process). It logs
  `[lettuce spawn-diag] spawn failed: <errno> file=… cwd=… pids=<current>/<max> zombies=<n>` to stderr
  (`docker logs`, or a failing child's parent "stderr tail"). Observe-only: it wraps
  `ChildProcess.prototype.emit` and adds no `error` listener.
