# Configuration

Every setting lives in one file: **`docker/.env`**, next to
`docker/compose.yml`. Compose reads it automatically, and the BFF reads the
same values through the environment. On a fresh host a wizard writes it for
you: it asks where you will open the app, where your data lives, who has to
sign in, and which features to turn on — in plain words — and refuses the
combinations the server itself refuses at boot:

```bash
scripts/setup.sh            # answer the questions, confirm, done
scripts/setup.sh --check    # review an existing docker/.env at any time
```

Prefer to edit it by hand? The template is still the starting point:

```bash
cp docker/.env.example docker/.env
```

`docker/.env` is gitignored and is the only place these belong. Nothing here
is read from a file by the app itself, and a value you leave commented out is
a value you are **not** setting — every one of them has a default in
`docker/compose.yml` or in `bff/src/config.ts`.

This document is the reference: what each variable does, which mode needs
it, and the full deployment walkthroughs. The engineering guide
([`AGENTS.md`](../AGENTS.md)) holds the invariants instead, and the
`.agents/skills/` beside it hold the task-scoped mechanics.

## Required

| Variable | What it is |
|---|---|
| `PUBLIC_ORIGIN` | The origin people actually open the app on. Not cosmetic: the session cookie's `Secure` flag, the CSP's websocket allowance and the Google OAuth redirect are all derived from it. A trailing `/` is stripped. |
| `SESSION_SECRET` | Signs the session cookie (HMAC-SHA256 over `{email, exp, via, epoch}`). Generate with `openssl rand -hex 32`. |
| `LETTA_STATE_DIR` | Absolute path anchoring `letta-home/`, `letta-data/`, `workspaces/` and `tools/`. |

`SESSION_SECRET` is checked at boot and the BFF **refuses to start** if it is
shorter than 32 characters, one character repeated, or a short pattern tiled
to reach the minimum. That is the floor, not the recommendation: a guessable
secret lets anyone forge a session for any address in `ALLOWED_USERS`.

There is no server-side session store, but sessions can be taken back: every
cookie carries a **session epoch**, a counter kept beside the password hash on
the `bff-auth` volume. **Signing out, or changing the password, signs out every
device** — the counter moves on, every cookie carrying the old number is refused,
and open tabs are disconnected. Rotating `SESSION_SECRET` does the same from the
host.
`LETTA_APP_SERVER_URL` is also required by the BFF, but
`docker/compose.yml` sets it; you only override it when running the BFF
outside Docker.

## App server

| Variable | What it is |
|---|---|
| `LETTA_APP_SERVER_URL` | The app-server's WebSocket URL. Compose sets it to `ws://127.0.0.1:4500` because `bff` joins the app-server's network namespace; you set it yourself only outside Docker. |
| `LETTA_APP_SERVER_TOKEN` | The capability token an app-server started with `--ws-auth capability-token` demands, sent as `Authorization: Bearer …` on the WebSocket upgrade — the trimmed contents of the `--ws-token-file` it was given. Trimmed; unset or blank means no token, which is the container's own shape (loopback, no auth) and stays the recommendation. See "Remote app-server" under "Without Docker (development)". |

A few more are set in `docker/compose.yml` and are worth knowing about rather
than setting. Each is measured or deliberate, and changing any of them recreates
`app-server` — which drops the one upstream connection and every turn in flight.

| Variable | Default | Effect |
|---|---|---|
| `LETTA_CODE_LOCAL_PROVIDER_TIMEOUT_MS` | `1800000` (30 min) | How long a call to your model server may take **before any token arrives** — connect, queueing and prompt evaluation. It is not a generation limit: once the stream starts it is unbounded, so a slow model is never cut off mid-answer. Upstream's own default is 5 minutes, which a large prompt on a busy machine walks straight through. |
| `LETTA_STREAM_STALL_RECONCILE_MS` | `600000` | How long a run's event stream may go silent — the app-server relaying the run to whoever is watching it, not your model's stream — before upstream tries to recover it. Once a run id has reached the reader it first asks that run's status endpoint and only drops the client read and replays the tail when the answer is non-active or inconclusive; **before the first streamed chunk there is no run id**, so a prefill that runs past this window is recovered with no status check at all. That path makes this number effectively the longest prefill you tolerate: upstream's 60 s default trips over a cold multi-minute prefill repeatedly. The run itself is never cancelled, so a longer window costs nothing on real failures. |
| `LETTA_STREAM_STALL_STATUS_TIMEOUT_MS` | `15000` | The budget for that lookup itself, so a loaded host answering slowly is not read as a second failure. Upstream defaults to 5 s. |
| `LETTA_FS_SANDBOX` | `0` | letta-code's bubblewrap filesystem sandbox, **off on purpose**. Measured in this container, it needed privileges that weakened the container-to-host boundary in exchange for a cross-agent boundary that did not hold. In-process file tools keep upstream's own cross-agent guard, which does not depend on this flag; real isolation between agents means one app-server per agent. |

Several others are Compose's own wiring and have no business in
`docker/.env`: `LETTA_LOCAL_BACKEND_EXPERIMENTAL` and `LETTA_LOCAL_BACKEND_DIR`
(where conversations live, under `/data`), `USER_CWD` (`/work`), `GH_CONFIG_DIR`,
`CODEX_HOME` and `CLAUDE_CONFIG_DIR` (worker state on the state root),
`SIGNIN_DIR` (the password hash and the ChatGPT login,
deliberately on their own named volume), and
`PUSH_SUBSCRIPTIONS_FILE`.

## Modes and profiles

One setting decides which optional containers exist, which features the app
offers, and even what the app-server image installs: `COMPOSE_PROFILES`.
Compose passes it through to the BFF as `LETTA_MODE`, so there is nothing to
keep in sync by hand.

| `COMPOSE_PROFILES` | Adds | Must agree with |
|---|---|---|
| unset (default) | nothing | `ACCESS=lan` |
| `cloudflared` | the Cloudflare Tunnel container | `ACCESS=cloudflared` |

Other profiles are orthogonal to access:

| Profile | Adds |
|---|---|
| `google` | the Gmail / Calendar / Tasks / Contacts sidecar + Settings → Google Workspace |
| `search` | SearXNG + `ddg-mcp`, behind the agents' web tools + Settings → Web |
| `telegram` | the messaging channel gateway + Settings → Telegram |
| `slack` | the same gateway container, for Slack + Settings → Slack |
| `codex` | virtual: Settings → Codex workers — the CLI is in every app-server image, the token only decides whether the worker may run |
| `claude` | virtual: Settings → Claude Code workers, same arrangement |
| `pi` | virtual: Settings → Remote Pi — agents dispatch coding tasks to a `pi` install on another host over SSH (nothing installs on that host, and the program itself is configurable — `pi-bolt`, an absolute path, plus fixed flags); Tools gives an agent its own folder, command or host |
| `images` | virtual: Settings → Image generation — the agents' `generate_image` tool, drawing through any OpenAI-compatible `/images/generations` endpoint or a stable-diffusion.cpp server you configure (nothing installs; the endpoint may be local or cloud) |

Combine them with commas and keep any profile you already have when adding
another: `COMPOSE_PROFILES=cloudflared,google,search,codex,claude,pi,images`.

A token must match exactly as a comma-delimited entry — `searchy` is not
`search`. A profile whose token is off is off everywhere: the stored Settings
switch is treated as disabled, the matching Settings section disappears from
the app, and the save routes refuse. The stored settings themselves survive,
so re-adding the token restores the setup.

The two **virtual** coding tokens install nothing at **build** time: every
app-server image carries both CLIs and records them (`/opt/lettuce/features`,
read as `coding_installed`), so adding or removing one is a Settings flip and
needs no rebuild — locally or in prod. **One exception, and it costs once:** an
image built before that arrangement holds no coding CLI at all, so the first
rebuild after it is the one that pulls both (roughly 1 GB downloaded and
installed, and it recreates `app-server`, so do it between turns). After that
image is in place, turning a coding worker on or off is a Settings flip and
nothing else ever rebuilds. The BFF still logs a mismatch warning when
a token is on but the CLI is not in the image it talks to, which only an image
built before that arrangement can trigger.

`cloudflared` only creates the tunnel; what it means for who gets in is
[`ACCESS`](#access) and [`SIGNIN`](#sign-in) — two settings, because "where is it
reachable from" and "who has to sign in" are different questions. Whoever reaches
an instance that asks for nothing *is* the owner, and that owner's agent has your
shell, your files and your integrations. See
[Security model](#security-model) before opening the port.

## Access

Two settings decide who can get in, and they are independent on purpose.
**`ACCESS` is how the instance is reached; [`SIGNIN`](#sign-in) is how you prove
who you are.** They used to be a single `mode`, which is why a laptop install
could not ask for a password and a tunneled one could not ask for anything but
Access.

| `ACCESS` | Reached through | Boot rule |
|---|---|---|
| `lan` (default) | an address — this machine, or your network | a bind beyond loopback needs a sign-in method |
| `cloudflared` | the Cloudflare Tunnel, and nothing else | the port may not be published beyond loopback |

`ACCESS` must agree with the `cloudflared` token in `COMPOSE_PROFILES` in both
directions — a token with `ACCESS=lan` is a public door the app was not
configured for, and `ACCESS=cloudflared` with no token is a route that does not
exist. Both refuse to boot rather than pick one silently. Unset derives from the
token, so a `docker/.env` written for the old setup keeps behaving as it did.

| Variable | Default | Effect |
|---|---|---|
| `ACCESS` | from the profile token | `lan` or `cloudflared`. |
| `SIGNIN=cf-access` | — | also needs `CF_ACCESS_TEAM_DOMAIN` and `CF_ACCESS_AUD`; see [Cloudflare Access](#cloudflare-access-signincf-access). |
| `BFF_BIND` | `127.0.0.1` | Host interface the UI port is published on. `0.0.0.0` is how you say "let my phone reach this from the LAN"; with `ACCESS=cloudflared` the tunnel reaches the BFF over Docker's own network, so a wide bind is a second door and boot refuses it. |

Settings → Access in the app reports what all of this resolved to, including
where the port is listening.

## Sign-in

| `SIGNIN` | The credential | Requires | Who gets in |
|---|---|---|---|
| `none` | nothing — whoever reaches the port is the owner | loopback `BFF_BIND` | nobody is checked (`ALLOWED_USERS` goes unused) |
| `password` | one password, typed in the browser | the hash volume `bff-auth` | whoever knows the password |
| `cf-access` | Cloudflare Access, ahead of the tunnel | `ACCESS=cloudflared`, the `CF_ACCESS_*` trio, `ALLOWED_USERS` | the Access policy, then `ALLOWED_USERS` |
| `google` | a Google account, over OAuth | `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET`, `ALLOWED_USERS` | a verified address in `ALLOWED_USERS` |

Unset derives: `cf-access` when the tunnel token is present, `password` without
it — a deliberate change of behaviour on upgrade, since the bypass an older file
relied on authenticated nobody. Setting `ALLOWED_USERS` for a method that
receives no address is warned about at boot — it reads like protection and is
not any.

| Goal | Set |
|---|---|
| This machine only | the defaults: loopback `PUBLIC_ORIGIN`, `BFF_BIND=127.0.0.1`, and the first-run password |
| Your phone on the LAN | `SIGNIN=password`, `BFF_BIND=0.0.0.0`, `PUBLIC_ORIGIN=http://<lan-ip>:8090` |
| The internet, one owner | `COMPOSE_PROFILES=cloudflared`, `SIGNIN=cf-access`, `ALLOWED_USERS=you@example.com` |
| The internet, family Google accounts | the above with `SIGNIN=google` and the client below |

**First run with a password.** Open the app and it asks you to choose one (ten
characters or more) and signs you in from the same page. Nothing is generated for
you and nothing goes in `.env` — until it is claimed, whoever reaches that page
sets the password, so set it before you open `BFF_BIND`. Settings → Sign-in
changes it later and asks for the current one.

Only a scrypt hash is kept, on the `bff-auth` volume — deliberately *not* under
`LETTA_STATE_DIR`, which the app-server mounts read-write as root and agent shells
run inside. Losing that volume means choosing a new password, not recovering the
old one, and signing in to ChatGPT again if [Codex workers](#codex-workers) or the
[ChatGPT plan provider](#chatgpt-plan) use it. Five wrong attempts pause sign-in for a minute, doubling up to fifteen.

**One Google client signs in and grants Workspace.** `GOOGLE_CLIENT_ID` and
`GOOGLE_CLIENT_SECRET` serve sign-in *and* the Google Workspace consent in
Settings: env rather than Settings because signing in happens before anyone could
reach Settings, and the workspace side prefers env and falls back to the pair
Settings holds. Register **both** redirect URIs per origin in the Google console:

```text
https://your-origin/auth/google/callback          # sign-in
https://your-origin/api/google/oauth/callback     # Settings → Google Workspace
```

Google accepts https only (plus `localhost`), so a plain-http LAN origin needs
`GOOGLE_OAUTH_REDIRECT_URI` — see
[Google Workspace](#google-gmail-calendar-tasks-contacts). Google also names the
half that is wrong: `invalid_client` is the pair in `.env`, and
`redirect_uri_mismatch` is the console entry — matched against the address in the
browser bar, which is why a phone reaching a LAN IP can never finish this flow.

Under `SIGNIN=none` an agent shell shares this container's network namespace and
can reach the loopback port, so changing Google access from an unauthenticated
session is refused unless `GOOGLE_ALLOW_INSECURE_SIGNIN=true`.

## Networking

| Variable | Default | Effect |
|---|---|---|
| `BFF_PORT` | `8090` | Host port the app is published on. |
| `PORT` | `8080` | The BFF's own listen port, inside the container. Rarely worth changing. |

## Timezone

Every container runs in one timezone, set with `TZ`. It drives the cron
scheduler (so "brief me at 7" fires at 7 *there*), the timestamps on
conversations and memory, and the clock on every container's logs. Docker's
default is UTC; this stack defaults to **Pacific**.

| Variable | Default | Effect |
|---|---|---|
| `TZ` | `America/Los_Angeles` | IANA timezone name for every container, e.g. `Europe/Berlin`, `Asia/Tokyo`. |

Every image in the stack ships `tzdata`, so the value takes effect everywhere.
Changing it recreates the containers it is set on — including `app-server`,
which drops the BFF's upstream connection, so run
`docker compose -f docker/compose.yml up -d` unscoped (by hand — an agent's playbook denies a bare `up`).

## Session and tuning

| Variable | Default | Effect |
|---|---|---|
| `SESSION_TTL_SECONDS` | `2592000` (30 days) | Session cookie lifetime. |
| `FRAME_BUFFER_SIZE` | `5000` | Total streaming frames retained for session resume, across all conversations. |
| `RUNTIME_START_CACHE` | on | Re-opening a conversation this BFF connection already has running is answered by the BFF instead of going upstream, so it skips the app-server's state replay — the thing that freezes every conversation for seconds at a time on a slow disk. The BFF replays the live state it has been routing anyway (processing, loop, queue, running subagents); a different working directory, any extra parameter, a reconnect, an approval waiting to be clicked, a turn that has ended, or a minute of silence on a supposedly-busy turn all go upstream instead. Set `off` (also `0`, `false`, `no`) to forward every start, which is how it worked before. |
| `SHUTDOWN_DRAIN_TIMEOUT_SECONDS` | `540` (9 min) | How long `SIGTERM` waits for in-flight turns before closing upstream. Must stay below the container's `stop_grace_period` (10m), and drain + image build under the deploy manager's 900 s `compose up` timeout. |
| `TASK_LOG_RETENTION_DAYS` | `14` | How long a finished run's directory is kept under `$LETTA_STATE_DIR/task-logs/` — one directory per process that runs background work (the app-server itself, and each subagent child), holding each task's log and event log, which is what **Runs → subagent runs** opens after that process is gone. The BFF deletes a directory once nothing inside it has been written for this long, and only ever one named the way upstream's `mkdtemp` names it; the newest directory is never touched, and `0` keeps everything. `TASK_LOG_DIR` is not a knob — compose sets it to the path both containers mount. |
| `CONTEXT_WATCHDOG_RATIO` | `0.9` | Share of the declared context window at which the BFF compacts a conversation itself, once its turn has ended, instead of waiting for the next request to fail. It also compacts after a provider refusal that smells like a full context (`exceeds the available context size`, `n_ctx`, `prompt is too long`, …) whatever the share. `0` switches it off. See [Model capabilities](#model-capabilities-vision-thinking-real-context-window) for why letta-code's own trigger is not enough. |
| `CONTEXT_USAGE_FILE` | `/app/data/context-usage.json` | On the `bff-data` volume: the last finished turn per conversation, so the context gauge survives a BFF restart instead of reading `—` until the next turn. Losing it costs nothing but the number. |
| `CONTEXT_SIZE_FILE` | `/app/data/context-size.json` | On the `bff-data` volume: the context sizes recorded per agent or conversation — what you typed in the **Context** sheet, plus a conversation's own window when it matches nothing current, which is read as the size its owner meant. A raw window equal to the model's declaration is never recorded here: the declaration already states that size. Empty means every agent takes its size from its model's declaration. Losing it only loses those overrides. |
| `AGENT_STEP_LIMIT_FILE` | `/app/data/agent-step-limits.json` | On the `bff-data` volume: each agent's **Model call limit** from Agent → General, the most model calls one turn may make. Only agents with a limit are listed; the rest have none. The BFF enforces it on every turn, chats, crons and Telegram alike, by stopping the turn once a step at the limit asks for another tool; the turn ends with "Model call limit reached (n/N calls)". Losing the file removes every limit. |
| `AGENT_AUTO_ARCHIVE_FILE` | `/app/data/agent-auto-archive.json` | On the `bff-data` volume: each agent's **Auto-archive old conversations** rule from Agent → General — `days` (a conversation is old when its last message is older than this) and/or `keepOpen` (at most this many conversations stay open after archiving). Only agents with a rule are listed; the rest archive nothing. The BFF sweeps hourly and on first connect: with both numbers it archives old conversations past the keep-open count, oldest first, and with one number alone that rule decides on its own. A conversation with a turn running is never archived. Losing the file turns every agent's auto-archive off. |
| `MCP_CREDENTIALS_FILE` | `/app/data/mcp/credentials.json` | On the `bff-data` volume, 0600: the bearer tokens and custom headers of http and sse MCP servers from Settings → MCP servers. Kept here and not in the shared MCP list on letta-home, because every agent shell can read that tree; the BFF adds them when it connects, so agents never see a token — and subagents, which reach MCP through `letta mcp`, cannot use a server that needs one. A saved token is tied to its server's host: point the URL elsewhere and it must be entered again. Losing the file means re-entering the tokens. A stdio server's env values stay in the shared list, write-only in the UI but readable by agent shells. |
| `AVATAR_PREFS_FILE` | `/app/data/avatar-prefs.json` | On the `bff-data` volume: which agent chose which colour, glyph or face. Only agents that chose something are listed; the rest draw their own initial on the colour their id hashes to. |
| `AVATAR_IMAGE_DIR` | `/app/data/avatars` | On the `bff-data` volume: the faces, uploaded or drawn, one file per picture named from the hash of its bytes, so the same image offered twice is stored once and its URL can be cached forever. At most 40 faces, each 512 KiB and 512 px or smaller (the browser resizes before uploading). This is the one file on that volume nothing can rebuild — losing it means asking everyone to upload their face again. |
| `AVATAR_RECENTS_FILE` | `/app/data/avatar-recents.json` | On the `bff-data` volume: the twelve most recently saved glyphs, shared so a phone offers what the laptop picked. Losing it loses the **Recent** row. |

## Cloudflare Access (`SIGNIN=cf-access`)

All of this comes from the Zero Trust dashboard; the walkthrough is
[Cloudflare Tunnel (recommended for remote)](#cloudflare-tunnel-recommended-for-remote).

| Variable | Example |
|---|---|
| `CLOUDFLARE_TUNNEL_TOKEN` | tunnel token from Zero Trust |
| `CF_ACCESS_TEAM_DOMAIN` | `acme` — the `<team>` in `<team>.cloudflareaccess.com` |
| `CF_ACCESS_AUD` | the Access application's Audience (AUD) tag |
| `CF_ACCESS_ISSUER` | only during a Zero Trust team rename, while old tokens still name the old team |

`CF_ACCESS_TEAM_DOMAIN` and `CF_ACCESS_AUD` are required whenever
`SIGNIN=cf-access`, and read by nothing else — the other methods never see them.

## Version pins

Every third-party thing the stack runs is pinned. `bun run check-version-pin`
verifies every copy agrees; leave these alone unless you are deliberately
upgrading. Settings → About reports the version of each of these for the running
install — the coding CLIs by `--version` inside the app-server image, letta-code from
the app-server's own handshake, the sidecars from the tag compose pulled.

| Variable | Default | Pins |
|---|---|---|
| `LETTA_CODE_VERSION` | `0.34.127` | the letta-code release — app-server image, channel gateway image, and the `@letta-ai/letta-code` the UI was built against. Set it in the environment if you must, never in `docker/.env`: Compose reads that file ahead of these defaults, so a leftover there wins quietly and survives every later sync |
| `CODEX_VERSION` | `0.180.0` | the Codex CLI worker |
| `CLAUDE_CODE_VERSION` | `2.1.358` | the Claude Code CLI worker |
| `GH_VERSION` | `2.108.0` | GitHub CLI, used by the `WatchPR` tool |
| `WORKSPACE_MCP_VERSION` | `2.10.0` | the workspace MCP server |
| `SEARXNG_VERSION` | `2026.12.23-83df62b08` | `searxng/searxng` image tag |
| `DDG_MCP_VERSION` | `0.8.0` | `duckduckgo-mcp-server` release |
| `CLOUDFLARED_VERSION` | `2026.12.2` | the tunnel container |

## Update checks

Settings → About can report whether a newer release is published. It is a
notification and nothing more: the container never downloads, never restarts, and
cannot recreate the stack it is running in — upgrading is
[`scripts/update.sh`](#production-any-compose-deploy-manager) on the host.

When it is on (the default), opening About asks GitHub's `releases/latest` for
this repository at most once every six hours, and `Check now` may force one more
ask every five minutes — the anonymous quota is sixty requests an hour per
address, so a forced re-check is deliberately slow. A failed ask is held for
fifteen minutes rather than six hours, so one dead minute does not pin the row at
`couldn't check` until the next working day — and if the last good answer had found a
newer release, a failed ask keeps saying so (the button's tooltip says how old the
answer is), because a release cannot become unavailable without this build being
replaced. The request carries no credential and nothing identifying beyond the host's
address and a `lettuce-update-check` user agent, and the answer is cached in the
BFF's memory, so a host that never opens About never asks.

One row of Settings → About says all of it: the newer tag as a link to that
release's page when there is one — `v0.52.0-letta_0.34.9` — and otherwise the words
`up to date`, `couldn't check`, or `development build` for a checkout with no release
tag to compare. `Check now` forces an ask, and its tooltip is how old the answer is.
The box at the end of the row is the switch: switched off, the row shows nothing but
the empty box and the requests stop, across restarts.

| Variable | Default | Purpose |
|---|---|---|
| `UPDATE_SETTINGS_FILE` | `/app/data/update-settings.json` | Where the switch is stored, on the `bff-data` volume. A write that fails answers as a failed save rather than as if it had been stored, so an off switch on screen is an off switch on disk |

Comparing the tags is ours, not GitHub's: our release tags (`v0.51.1-letta_0.34.70`)
are not valid semver, and the running version carries build metadata
(`v0.51.1-letta_0.34.70+e41026bd`), which says who built it, not how new it is.

## Codex workers

With the `codex` profile on, Settings → Codex workers decides what agents' Codex
workers (subagent type `codex`) run on:

- **ChatGPT subscription.** Press *Sign in to ChatGPT*, open the page on any
  device, sign in and enter the one-time code. It works for 15 minutes. If ChatGPT
  refuses it, turn on device code login in ChatGPT's security settings; on a
  workspace account an admin may have to allow it. Workers share your plan's usage
  limits with your own ChatGPT and Codex use. The model is optional: leave it empty
  for Codex's default, or give the full id (`gpt-6-luna`, not `luna`).
- **OpenAI-compatible endpoint.** A base URL that serves the OpenAI Responses API
  (llama.cpp does), a model id, and an optional API key.

Each mode keeps its own model, so switching between them loses neither.

**Where the ChatGPT login is kept.** On the `bff-auth` volume, next to the
password hash and outside `LETTA_STATE_DIR`, so no agent shell can read it. Codex
is given a placeholder and sends its requests to the BFF over loopback; the BFF
adds the login and passes them on to ChatGPT. The BFF also renews the login. When
OpenAI ends it, workers fail with "Sign in again" and so does this screen. Signing
out ends the login at OpenAI and deletes it here. It is the same sign-in the
[ChatGPT plan provider](#chatgpt-plan) uses, so signing out stops both. That
provider, unlike workers, does put an access token where agents can read it.

**Switching between the two.** Leaving the subscription, or switching workers off,
stops the workers running on it. A worker can be continued only in the mode it
started in, with one exception: an endpoint worker still runs on its endpoint while
the subscription is selected, but without your context window setting, so a long one
may no longer fit your model. Switch back first to continue it safely.

**What an agent can still do.** While workers are allowed in this mode, any agent
shell can send requests through that address and use up your plan's allowance. It
cannot copy the login or use it for anything else on your account. Switching the
subscription on takes a signed-in session, so under `SIGNIN=none`, where nobody
signs in, it is read-only: set `SIGNIN=password`, or use an endpoint.

**This is not a documented OpenAI integration.** It signs in the way the Codex CLI
does (`codex login --device-auth`) and runs the real CLI, but OpenAI does not
describe another app holding that login, and could change or stop it. Going back is
one choice: run on an endpoint instead.

## Claude Code workers

With the `claude` profile on, Settings → Claude Code decides what agents' Claude
Code workers (subagent type `claude-code`) sign in with:

- **Claude subscription.** On any computer with a browser and Claude Code
  installed, run `claude setup-token`, sign in, and paste the token it prints
  (`sk-ant-oat01-…`) into the OAuth token field. The token lasts a year; when it
  expires, workers fail at their first request and you paste a new one. No
  login happens inside the container. Workers share your subscription's usage
  limits with your own Claude use. The model is optional (`sonnet`, `opus`, or
  a full id).
- **Anthropic-compatible endpoint.** A base URL that serves the Anthropic
  Messages API (a LiteLLM-style proxy in front of your own model), a model id,
  and an optional bearer token.

Each mode keeps its own token and model, so switching between them loses
neither. Both tokens are stored in `$LETTA_STATE_DIR/letta-home/claude/lettuce.json`
and never sent back to a browser.

**What can read the subscription token.** Claude Code needs the token in its
environment, so every command a worker runs can read it, and every agent shell can
read `lettuce.json`. Agent shells are unconfined inside the app-server container.
An agent, or a prompt injection in something a worker reads, could therefore copy
the token out. The same is true of the endpoint token and the Codex API key, but
this one is a credential for your own Claude account and stays valid for a year.
Use subscription mode only for agents and workspaces you trust, and keep the
state directory's backups as private as the token. Claude Code's own credential
scrubbing for commands it runs (`CLAUDE_CODE_SUBPROCESS_ENV_SCRUB`) depends on
bubblewrap, which this image deliberately does not ship, so it is not available
here.

## Web search

Needs the `search` profile. Agents get `web_search` and `fetch_webpage` as
native tools; SearXNG answers searches, `ddg-mcp` reads pages and is the
search fallback. Neither publishes a port. Settings → Web has the switch,
backend status and a test search.

| Variable | Default | Effect |
|---|---|---|
| `SEARXNG_URL` | `http://searxng:8080` | empty switches SearXNG off |
| `DDG_MCP_URL` | `http://ddg-mcp:8000/mcp` | empty switches page reading and the fallback off |
| `DDG_REGION` | `us-en` | results region |
| `DDG_SAFE_SEARCH` | `OFF` | `STRICT`, `MODERATE` or `OFF` |
| `DDG_REF_URL_THRESHOLD` | `0` (its own default is 120 chars) | keep result URLs whole. Above that length the server hands long URLs back as `ref://` tokens for the client to expand, and the BFF passes results straight to the model. |

Without the profile the tools stay registered and every call fails with the
backend's error, so switch them off in Settings → Web.

## Image generation

Needs the `images` profile — virtual: nothing installs, the whole feature is
Settings configuration. Agents get `generate_image` (and `image_models` on a
stable-diffusion.cpp host) as native tools, and the BFF draws through either
dialect: `POST {endpoint}/images/generations` to any OpenAI-compatible server
(OpenAI itself, LocalAI, a proxy — endpoint root, optional bearer key, model id,
default size), or a **stable-diffusion.cpp** `sd-server`, whose model catalog,
samplers, schedulers and own defaults the Settings pane reads and which takes
per-call parameters — negative prompt, steps, CFG (guidance), sampler, scheduler,
model recipe — carried in the server's documented extra-args extension. Settings
keeps per-host generation defaults (blank fields stay the server's own), its
**Test draw** renders at a smaller preview size as the reachability probe, and
**Request timeout** covers slow hosts — over ten minutes is allowed. The key is
stored on the `bff-data` volume owner-only, is never sent back to the browser, and
is never sent to a stable-diffusion.cpp server, which has no auth. Drawn pictures
land in the agent's workspace under `generated/` and appear in the conversation
itself; the shipped `image-generation` skill carries the per-family parameter
guidance (Z-Image-Turbo, Qwen Image 2.1, Flux, SD-style checkpoints).

The same endpoint also draws **agent avatars**: Agent → Avatar → **Draw** takes a
description, and the face joins the shared face library like an uploaded one does.
The tab is hidden while no endpoint is configured, and it asks for a small square
size first and falls back through smaller, larger, then no size at all — servers
disagree about which sizes they serve, so there is nothing to configure here, and
whatever comes back is cropped and shrunk in the browser. The face is drawn on one
flat colour and that colour is cut away in the browser too, so an agent's colour
shows through it — a drawing server has no alpha channel to give you, so the cut-out
happens where the pixels already are.

## Providers that name models `vendor/model`

Settings → Providers & models → **Add provider** registers a provider you name
(`llama 3b` serves `llama-3b/<model>`) through the BFF's providers mod. letta-code
refuses any model id holding a `/` in a mod registration, and the id is the name
sent to the endpoint, so it cannot be rewritten. Eight types name (nearly) every
model that way: **OpenRouter, Together AI, Fireworks, Hugging Face, NVIDIA NIM,
Vercel AI Gateway, Baseten and Groq**.

For those, **Add provider** asks for the base URL and the key and connects the
app-server's own connection instead (`connect_provider`), then opens a model picker.
What that means:

- **One connection per type.** Upstream keys a connection on its provider id, so
  there is one OpenRouter connection per Lettuce, not one per name. A second
  **Add provider** for the same type is refused; **Edit** on its row changes the
  base URL, the key (typed again to change the URL — upstream never reads a key
  back) and the picked models.
- **Leave Base URL blank unless you need another endpoint**; blank means the
  catalog's own, shown as the placeholder. A typed URL is
  stored with the connection and replaces every catalog model's own base, and
  letta-code holds one URL per connection. OpenRouter's catalog uses two: its
  Claude models go through the Anthropic API at `https://openrouter.ai/api`, the
  rest through `…/api/v1`. On a custom endpoint those Claude models fail with a
  404, and the sheet says so under the field. The default is never stored.
  Clearing a custom URL with **Edit** (key typed again) disconnects and connects
  the host once, because letta-code keeps a stored URL on an update; agents on it
  cannot start a turn for that moment, and the picked models are kept.
- **The handle prefix is the type id**, not a name you choose:
  `openrouter/z-ai/glm-5.3-flash`. An agent set to an `openrouter/…` model before
  keeps its handle.
- **The models are the catalog bundled with letta-code** (pi-ai's), with the
  capabilities and context windows it records. The OpenRouter chat-model count is
  deliberately not written here: it moves every time the pinned pi-ai catalog
  moves, and every count written down has rotted once (image-generation and
  `typesafe-system-one` catalog entries are not served by a chat connection). A model the host added after that
  letta-code release appears with the next upgrade.
- **Picking models is a filter in the BFF.** The picker lists everything the
  connection serves; with nothing picked yet, it ticks what is served *and* still
  listed by the host's live `/models`, and says how many live models the catalog
  lacks. The BFF trims the model list the browsers see to the picks, shown as
  **Models (N of M)** on the row. It is presentation only: an agent already set to
  a model left out keeps working. What is stored is what you unticked, so a model
  a letta-code upgrade adds shows up ticked, and one it drops leaves the count. A
  model the host stops listing later stays picked, marked "not listed any more",
  until you untick it.
- Capabilities cannot be declared on these models — their rows have no **Edit**; the declaration
  is a mod registration too.

A provider saved with such ids before this change (it served nothing) stays
listed with a warning: **Remove** it and add the type again. One saved before
with only ids it can register (a Groq provider on its ids without a slash) still
loads, and its **Edit** keeps it a provider you name. A plain
OpenAI-compatible endpoint that serves `org/model` ids (vLLM serving Hugging Face
names, for instance) has the same limit: **Test** lists only the ids it can
register and says how many it skipped. The background is in
[upstream-notes](upstream-notes.md#provider-mod-slash-ids).

## ChatGPT plan

Settings → Providers & models → **Add provider** → **ChatGPT plan** lets any agent
run on the models of your ChatGPT plan. It is offered on every install and needs no
compose profile. Sign in once with a one-time code (the same sign-in
[Codex workers](#codex-workers) use), then pick which models to show. They are
handled as `openai-codex/<model>`, and there is one ChatGPT plan per Lettuce. Turns
count against your plan's usage limits, shared with your own ChatGPT and Codex use.

**An agent can read the access token.** The BFF keeps the login itself, but the
app-server has to hold an access token to make the calls, and agent shells can read
the app-server's provider store. That is also true of every other provider's key.
What differs here:

- The token belongs to your personal ChatGPT account and has no spending limit of
  its own.
- It works for up to **10 days**. The BFF renews it when it is 8 days old, and checks
  every hour that ChatGPT still accepts it.
- **Signing out does not cut off a token that is already out.** In a test, ChatGPT
  still accepted one minutes after the sign-out. It stops when it expires.

The refresh token, which could renew the login forever, never leaves the BFF's
`bff-auth` volume. If you do not want a token within agents' reach, do not add this
provider: Codex workers on the subscription do not need it.

**Removing it, or signing out,** disconnects the plan. Agents on one of its models
move to the [default model](#refreshing-model-lists-and-the-default-model). Without
a default they keep a model that no longer answers, and so does an agent that is busy
at that moment. While you are signed out, the plan's row says how many are left.

Under `SIGNIN=none` nobody signs in, so the plan cannot be added and the sign-in is
read-only: set `SIGNIN=password`. A ChatGPT connection made earlier with
`letta connect` is left alone; disconnect it before adding the plan here.

Like the Codex workers' subscription, this is not a documented OpenAI integration,
and OpenAI could change or stop it.

## Model capabilities (vision, thinking, real context window)

| Variable | Default | Effect |
|---|---|---|
| `VISION_PROVIDERS` | empty | **first-boot seed only** — JSON array of provider declarations, imported into the Settings store once |
| `DEFAULT_MODEL_FILE` | `/app/data/default-model.json` | Where the **default model** lives (on `bff-data`); set it in **Settings → Providers & models**, not here |

letta-code can only detect vision from a provider's native capability schema
(llama.cpp's `/props` / native `/models`, Ollama's `/api/tags`). A model behind a
plain OpenAI-compatible `/v1/models` endpoint is always resolved text-only — the
image is silently replaced with an "(image omitted)" placeholder before the call,
even when the server reads images fine — and its context window clamps to the
harness default of 128 000.

**The declarations live in the UI**, on the model. Every model a provider publishes
has an **Edit** action where you tick *Vision* and *Thinking* and give the **real**
`contextWindow` and completion `maxTokens` (e.g. a 262 144-token window with a
32 768 `max_tokens_cap` — `/health` on the actual endpoint reports both live
numbers). Nothing asks for them per provider, because one endpoint routinely
serves models that answer differently. Until a model is declared it gets what
auto-discovery would have given it: text-only, harness-default window. The BFF
stores them (`bff-data/vision-models.json`) and renders the provider mod — the
one sanctioned capability override upstream — so a model keeps its handle and
gains its capabilities from the agents' next turn, with no restart and no
container recreate. A connection the app-server holds itself still discovers its
own models, and a model of one that reports nothing keeps the same **Edit**
action.

A model row under a llama.cpp-style endpoint also shows the window the server
itself reports: the BFF reads its native `/models` (`n_ctx` and `n_ctx_train`) and
the row reads `served 16k · train 128k` when the two differ, `served 16k` when the
endpoint reports one window, and today's plain number when it reports none. This is
a display fact, read through a short-lived cache (and re-read by **Refresh models**);
what a turn compacts against is still the published window — the declaration above
remains the one that retunes agents.

## Refreshing model lists, and the default model

**Refresh models** (Settings → Providers & models) asks every provider's endpoint
what it serves *now* and makes what is published match: an id that appeared is
published, an id that disappeared is retired along with its capability declaration,
and an endpoint that does not answer keeps its list whole and is named as
unreachable. The answer is one line per provider in the pane, because a verb that
reports nothing is a verb nobody trusts.

This is the only way a model added to a llama.cpp-style endpoint reaches the
pickers: for a provider you added, the BFF's providers mod *is* the app-server's
model list for that prefix, and a registration is static — a forced re-read can
never add or drop one on its own. **Fetch models** in the provider's edit window is
the same probe, shown before anything is written: what the endpoint dropped sits
under *No longer served*, unticked, and saving stops offering it.

Unticking a model in that window holds it back rather than deleting it: the row stays
in the form, unticked, so changing your mind is one click and not another probe, and
the provider keeps the id without offering it. A refresh will not publish a model you
held back — the endpoint serving it is not you asking for it back — and ticking it
again on the next save publishes it and clears it from the held list.

The **default model** is what an agent is moved onto when the model it points at
stops existing — after a provider was removed, or its endpoint dropped that id.
It is one handle for the whole deployment (an agent's own model is that agent's
default), and the move happens on an action (a refresh, an edit, a removal, choosing
the default) and never on a timer. A model this BFF process never saw served moves
nothing: a restart and a slow endpoint are not evidence that a model is gone.

A handle qualifies two ways, and the pane says which one you have: **an endpoint is
serving it right now**, or **one of your providers publishes it** while nothing is
connected to it. The sheet only lets you pick the first, and only among the models you
have ticked on: a model you left out of a provider is not offered as the fallback at
all — an endpoint still answering for it is not you asking for it back — and a published
model nothing answers is listed but says nothing is serving it and cannot be chosen. If
the fallback in force is one you have since left out, the row says so rather than
trusting you to remember. What the API refuses
outright is a handle no provider publishes and nothing serves at all — a fallback that
answers nothing, forever, is worse than no default. An agent is only ever moved onto a
default something is serving at that moment, so a default on a provider that goes down
stands and waits rather than stranding the agent on a model that cannot answer.

```
DEFAULT_MODEL_FILE=/app/data/default-model.json
```

**Thinking** on that same edit is what the conversation's model sheet is made of. letta-code mints
one catalog entry per level a model supports, and the sheet lists exactly those under **Thinking**
— the one in force named in its header, or *Endpoint default* while nobody has chosen. The row
appears when the model's entries carry more than one level and not otherwise, so a model with
nothing to choose gets no control: declaring **Thinking** is how an endpoint that reports nothing
gets levels, and a model that discovers its own reports them without a declaration. The choice is
stored on the conversation — on the agent, where a conversation is the virtual `default` scope —
and read back from the app-server, so the sheet says what the endpoint agreed to rather than what
was tapped, and the composer's model button carries the same level in its tooltip and accessible
name.

`VISION_PROVIDERS` remains as a **one-time seed** for existing installs: on the
first boot with no store file yet, its entries are imported and the env is never
read again. Per entry: `id` (lowercase, becomes the handle prefix — a provider
the UI cannot see keeps working standalone), `baseUrl` (OpenAI-compatible, `/v1`
included), optional `name`, `description`, `apiKey`, and `models[]` with `id`,
optional `name`, `reasoning: true`, `input` (default `["text","image"]`), and
the real `contextWindow` / `maxTokens`. An unparsable value is logged and
ignored.

The declared window is **not** handed to letta-code as it stands. Upstream derives
its own threshold from the window alone — `window − min(16 384, 20 % of the
window)` — and takes no account of what a request promises to generate, while the
server must leave room for exactly that: it refuses a request at
`context − maxTokens`. A model whose `maxTokens` (32 768 is common) is bigger than
the 16 384-token reserve therefore runs out before the compaction is even
considered, and the summariser is itself such a request — it carries the whole
transcript and is allowed the model's own `maxTokens` — so it needs that room too.

So Lettuce **derives** the window rather than storing the number you typed. The
**context size** — the Context sheet's one editable figure, defaulting to the
model's declaration — minus `max(maxTokens + 4 096, reserve)` is where the
conversation compacts, and letta-code is given the window whose own threshold
lands exactly there: a 262 144-token model with a 32 768 output compacts at
225 280 and is given 241 664. Upstream's compaction does the work, a little
earlier than it would have, and nothing is left to a timer. Agents are sized when
the BFF connects, whenever a model's caps are saved, and on the first look at an
agent that has not been sized. A conversation carrying its **own** window is sized
on the first look at it too — when it is opened in this BFF process, and whenever its
**Context** sheet is fetched — because a window written before the reserve arithmetic
existed arms compaction past the point where the server stops fitting the request.

A **model switch** re-sizes the scope it landed on as well, which is what makes the
number move with the model: upstream either keeps the old window or writes the new
model's declared number there, and neither is the derived one. It rewrites only a
window it can account for — one this BFF wrote, or the declared number upstream just
wrote — and a window that matches neither may be a slot somebody measured, so the
**Context** sheet says the window disagrees with the size above it and offers
**Fix the window** rather than guessing. The same rule holds in both directions: a
window smaller than the size implies is left and shown, never silently widened.

`CONTEXT_WATCHDOG_RATIO` is the backstop for whatever those numbers still miss:
the BFF compacts the conversation after the turn that filled it, using the same
verb `/compact` does.

```
VISION_PROVIDERS=[{"id":"vision-box","name":"Vision Box","description":"Qwen3-VL on a Strix Halo box via Olla","baseUrl":"http://192.0.2.10:8080/olla/openai/v1","models":[{"id":"Qwen3-VL-8B","name":"Qwen3-VL-8B","contextWindow":262144,"maxTokens":32768}]}]
```

## Google (Gmail, Calendar, Tasks, Contacts)

Needs the `google` profile. The per-service permission levels are entered in
**Settings → Google Workspace**; the OAuth client comes from the environment —
`GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET`, the same pair
[sign-in](#sign-in) uses — and falls back to whatever Settings holds when those
are unset.

When Gmail can send or Calendar can create events, Settings also offers **Allowed
recipients**: addresses and whole `@domain`s that agents may email or invite. The
Google sidecar enforces it on every request it makes, so an agent cannot get
around it by calling the sidecar directly; empty means anyone. What an agent does
by itself is quiet by default — answering an invitation and moving an event mail
nobody — and a change that would reach an address off that list is refused with
the way to retry it without telling anyone.

| Variable | Default | Effect |
|---|---|---|
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | unset | the one Google OAuth client, shared with sign-in. Unset means Settings → Google Workspace uses its own stored pair. |
| `GOOGLE_OAUTH_REDIRECT_URI` | `${PUBLIC_ORIGIN}/api/google/oauth/callback` | override; must match a redirect URI on the OAuth client exactly. Google accepts only `https` or `localhost`, so a plain-http LAN origin needs `http://localhost:8090/...` plus a browser on the host. |
| `GOOGLE_ALLOW_INSECURE_SIGNIN` | `false` | lets a session that signed in with `SIGNIN=none` change Google access. Off by default because agent shells share the BFF's network namespace and could change the levels themselves; every other method signs the visitor in first, and then they cannot. |

## Push notifications

Fully optional and self-gating: all three or none. With any one missing,
push is off silently — a typo in one name looks exactly like "not
configured".

| Variable | Effect |
|---|---|
| `PUSH_VAPID_PUBLIC_KEY` | VAPID public key |
| `PUSH_VAPID_PRIVATE_KEY` | VAPID private key |
| `PUSH_VAPID_CONTACT_EMAIL` | the VAPID `sub` claim; bare address, the BFF adds `mailto:` |

Generate a keypair once with `cd bff && bunx web-push generate-vapid-keys`.
Rotating the keys invalidates every existing subscription; each device must
re-subscribe from Settings → Notifications.

A push fires for three events — a turn completed, a turn failed, a tool
approval needed — and only while no **visible** browser session has that
conversation on screen. "Visible" is literal: a backgrounded desktop tab
keeps its WebSocket open for hours, so "still connected" is not evidence
anyone is looking. The browser reports the conversation on screen plus
`document.visibilityState`, and that is the only input to the check
(`SessionRegistry.isScopeWatched`). Each device opts in or out of each event
under Settings → Notifications, all three on by default.

**Send a test notification** there, once subscribed, delivers one to that
device immediately, skipping both the watching check and the per-event
preferences — it is how you tell "delivery is broken" apart from "suppressed
because you were watching". One decision per line in the BFF log:
`docker compose -f docker/compose.yml logs bff | grep Push`.

## Web apps agents serve

Agents can run small web apps inside the app-server container, and the ports
that makes reachable from your network are **published only if you ask**. Nothing
in front of those ports authenticates anybody, so the default publishes none: set
`AGENT_APPS_PUBLISHED=on` to let agents serve URLs the network can reach.

| Variable | Default | Effect |
|---|---|---|
| `AGENT_APPS_PUBLISHED` | `off` | `on` publishes the block, `off` publishes no agent-app port at all. Any other value is refused at boot — Compose by the missing name, the BFF by the value. |
| `AGENT_APP_PORTS` | `3000-3099` | the range: what gets published and what agents are told, from the one variable (`$AGENT_APP_PORTS` in their shell, the container and host sides of the mapping, and the ports the BFF treats as agent apps). A port (`3005`) or a range (`3000-3009`); at most 1024 of them. |
| `AGENT_APPS_BIND` | `0.0.0.0` | published interface, when published at all. Use the LAN IP to keep it off other interfaces, or `127.0.0.1` to keep it on the machine. |
| `AGENT_APP_HOST` | unset | the address people open apps on, e.g. the server's LAN IP. Agents put it in the URLs they hand you; unset, they ask you to fill it in. |
| `AGENT_APPS_HOST_PORTS` | = `AGENT_APP_PORTS` | moves the host side alone, same length. A second stack on one machine uses it to sit beside the first; you probably do not need it. |

The mechanism is not a plain `ports:` line: Compose cannot include a port mapping
on a condition, so `docker/compose.yml` picks the block by name from
`docker/agent-app-ports.yml`. Edit that file's comment before adding a third
state.

Two ways to point the range at something that is not an agent app, and they fail
differently: a **container** range covering 8080 publishes the app's own API on
`AGENT_APPS_BIND` beside the agent apps — nothing complains, that is the problem,
it is the second way in that `ACCESS=cloudflared` refuses for `BFF_BIND`. A
**host** range covering the port the app is published on (`BFF_PORT`) is refused
loudly: Docker cannot bind it ("address already in use") and `app-server` does not
come up. Keep the range clear of both.

With the block off, agents are told it is off: the `serving-web-apps` skill they
read is replaced by a stub that says so and names this variable, rather than
naming ports that reach nobody.

**Give the apps a different hostname from the app itself, or serve the app over
https.** Cookies are scoped by host, not by port: with the app at
`http://<host>:8090` and an agent's app at `http://<host>:3005`, the browser
sends your session cookie to the agent's app, and the agent that wrote it can
read the cookie off its own server. Set `AGENT_APP_HOST` to a name or address
that is not the host in `PUBLIC_ORIGIN` (a second DNS name, or the bare IP when
the app is opened by name), or put the app behind https — a `Secure` cookie is
never sent over plain http. The BFF logs a warning at boot when the two share a
plain-http host, and says out loud when a published block is a second way in: with
`SIGNIN=none`, which asks no credential of anyone, and with `ACCESS=cloudflared`,
which says the tunnel is the only door. A block published on the LAN beside a
tunneled app is the ordinary case and stays quiet — you will see those lines only
when there is something to narrow (`AGENT_APPS_BIND`, or `AGENT_APPS_PUBLISHED=off`).
Separately, a request that would change something is refused unless it comes from
the app's own origin, so a page on an agent's port cannot act on the app through
your browser even while the cookie is shared.

Changing any of this recreates `app-server`: run
`docker compose -f docker/compose.yml up -d` unscoped (by hand — an agent's playbook denies a bare `up`).
An agent's rebuild touches `bff` alone, and a `bff`-only recreate after you change
the block is the one way to end up guarded by a configuration nothing publishes:
the still-running `app-server` holds the old ports while the BFF has moved on.

## Tools agents install

A recreate starts `app-server` from its image again, so anything an agent
installed into the container itself (`/usr/local`, `~/.local`) is gone. The
image points the package managers at `/opt/agent-tools` instead, the `tools/`
directory under `LETTA_STATE_DIR`, so `npm install -g`, `go install`,
`uv tool install` and Rust's `cargo-binstall` survive a recreate. Caches stay
in the container, so a backup of the state directory holds only the tools.
The bundled `installing-tools` skill tells agents the rest: downloaded binaries
are checked against the release's sha256 and go in `/opt/agent-tools/bin`, Go
installs into the same folder, Python goes through uv (with its own Python,
downloaded into the folder on first use), and Rust tools come prebuilt because
the image has no C linker. Its bin directories come last on `PATH`, so nothing
installed there replaces a command the image ships.

Every agent shares the folder, and whatever lands there runs for all of them
and survives every update, so look at `$LETTA_STATE_DIR/tools/bin` now and
then. `tools/INSTALLS.log` says which agent installed, upgraded or removed
what, and when; the agents write it themselves, so it is a record, not an
audit trail. `apt-get install` still does not survive: it writes to system
directories. A tool that stops working after an upgrade (a new Node.js or base
image) needs reinstalling. The folder has no size limit, and uv's Pythons and
a Go toolchain land there too: `du -sh "$LETTA_STATE_DIR/tools"` shows what it
takes. A recreate no longer resets what agents installed; to start clean, stop the stack and delete the folder as root (Docker creates
it, and the app-server writes it, as root): `sudo rm -rf "$LETTA_STATE_DIR/tools"`.

Plain commands an agent schedules with cron survive too. Each job is one file
in `letta-home/system-cron/`, which the container copies into `/etc/cron.d` at
every start, and runs its script through `/usr/local/bin/agent-env`, which
gives it the container's environment. Work that needs the agent itself is its
own scheduled turn instead, not a cron job.

## Telegram

Needs the `telegram` profile, and is then configured in **Settings →
Telegram** — the same shape as every other integration: the token makes the
feature exist, the Settings switch and the bot live on top of it. (`slack`
brings up the same container for [Slack](#slack); one gateway serves both.)

Turn the profile on by adding `telegram` to `COMPOSE_PROFILES` in
`docker/.env` (or the deploy manager's stack variables), keeping whatever is
already there — e.g. `COMPOSE_PROFILES=cloudflared,telegram` — then
`docker compose -f docker/compose.yml up -d` by hand. To turn it off again, remove
the profile **and** stop the container: `up -d` merely stops managing a
running one:

```bash
docker compose -f docker/compose.yml --profile telegram rm -sf channel-gateway
```

Then, in the web UI: put the bot token from @BotFather into Settings →
Telegram and save. The channel writes upstream's own state under
`/root/.letta/channels/telegram/` (`accounts.json`, `routing.json`,
`pairing.yaml`), the runtime dependency installs itself when the gateway
starts (`--install-channel-runtimes`), and the supervise wrapper
(`docker/channel-gateway-supervise.sh`) restarts the gateway within seconds
when that account file changes — no container steps, and the enable toggle
stops the bot just as quietly. Now message the bot once; the pairing appears
under **Pending pairings** with its code, and approving it binds the chat to
an agent and a conversation. Removal works the same way from the Chats list.

One chat, one front door. A route binds a chat to a single agent-conversation,
and Telegram output stays inside it: `MessageChannel` answers a chat only from
the routed agent *and* conversation, and Telegram has no explicit outbound
target for anyone else. So the agent you paired is the whole app's voice in that
chat — which is why the shipped `delegating-to-other-agents` skill exists: it
tells that agent to hand a request that belongs to a specialist to one, say "on
it" meanwhile, and post what the specialist reports back. Any other agent with
something to tell you sends it to the front door rather than posting to the Bot
API from a shell. The report arrives in a later turn of that same conversation,
so it leaves by the route above like any other message; if a chat ever goes quiet
on a job, the specialist's own conversation in the app is where its finding is.

Nothing reaches for that skill by default on its own; one line in the paired
agent's memory (Memory tab → `persona.md`) is what makes it routine, and a
deploy cannot write it for you:

> You are the front door for this Telegram chat. When a request is not yours,
> load the `delegating-to-other-agents` skill, hand the job to the agent that
> owns it, and post its answer here with `MessageChannel` when it comes back.

What applies when: pairing approvals and route removals are re-read by the
gateway per inbound message, so they take effect immediately; account changes
(token, enable) apply when the wrapper restarts it — about the poll interval,
not the next message.

The gateway container carries two settings of its own, both fixed in
`docker/compose.yml`: `LETTA_DISABLE_CRON_SCHEDULER=1`, because the app-server
owns scheduling and a second scheduler would fight it for the lease, and
`LETTA_CHANNEL_CREDENTIALS_STORE=file`, because a container has no OS keyring and
the Settings screen writes and merges that account file directly.

The `letta channels` CLI inside the gateway remains the fallback for anything
the screen does not model (more than one bot, the other channels):

```bash
C="docker compose -f docker/compose.yml exec channel-gateway"
$C letta channels status
$C letta channels pair --channel telegram --code <code-from-bot> \
  --agent <agent-id> --conversation <conversation-id>
```

Two honest edges. The bot token lives on the state root, so agents on this
server can read it — the same documented reach as the `gh` login. And the
screen cannot see the gateway container itself (nothing in that namespace
listens for it), so it reports the state, not a health light.

## Slack

Needs the `slack` profile — the same `channel-gateway` container Telegram uses,
so if you run both, adding either token brings it up and removing both (plus
`docker compose -f docker/compose.yml --profile slack rm -sf channel-gateway`,
and the same with `--profile telegram`) is what stops it. Slack is then
configured in **Settings → Slack**.

Slack talks to us from *its* side: the app opens an outbound Socket Mode
connection, so this needs no port, no tunnel and no public URL, and nothing in
the container accepts an incoming connection from Slack.

To create the app in Slack (one app per workspace; the screen models exactly
one):

1. api.slack.com → *Create New App* → **From a blank app**.
2. **Socket Mode** on; when asked, create an app-level token with the
   `connections:write` scope. That is the **app token** (`xapp-…`).
3. **OAuth & Permissions** → add the bot token scopes you want
   (`chat:write`, `im:history`, `channels:history` and `groups:history` for the
   chats the bot should hear, `files:read` / `files:write` if it should see and
   send files). Install to the workspace: that gives the **bot token**
   (`xoxb-…`).
4. Paste both tokens into Settings → Slack, choose which agent the app
   speaks for, choose who may use it, and save. The gateway reloads within
   seconds.

Then message the app in Slack. The first direct message opens its own
conversation with that agent and the chat appears under **Chats**; a channel
needs an `@mention` unless the app is installed to hear it without one.

**There are no pairing codes.** Telegram mints a code for a stranger and waits
for you to approve it; Slack does not — an unknown member is simply refused. So
the setting that matters is **Who may use it**:

- *Everyone in the workspace* — anyone who can find the bot in a workspace of
  any size can talk to that agent, read what it says back, and use whatever
  tools it has. Fine for a workspace that is only you and a machine.
- *Only the member IDs I list* — the member id is Slack → your profile → ⋯ →
  *Copy member id* (`U…`). Anyone not on the list gets a refusal, not the
  agent, which is also what a wrong or missing id looks like.

The agent choice is per app, not per chat: every chat that finds this app gets
its own conversation with that agent. Changing it leaves the chats already
connected where they are — new ones get the new agent.

Nothing installs by hand: Slack's runtime (`@slack/bolt` and
`@slack/web-api`) is fetched the first time the gateway starts with an enabled
Slack app — about ten seconds once, and the app answers after that. Both tokens
are write-only, like a provider key: the screen shows each token's last four
characters and never the value, and a save that names no token keeps the pair on
file.

## WhatsApp

Needs the `whatsapp` profile — the same `channel-gateway` container Telegram and
Slack use, so any one of the three tokens brings it up, and stopping it takes the
`docker compose -f docker/compose.yml --profile whatsapp rm -sf channel-gateway`
form. WhatsApp is then configured in **Settings → WhatsApp**.

One thing is different here: there is no bot and no token. This server links to
*your own* WhatsApp account as a second device, and it answers as that identity.
The client (`Baileys`) is reverse-engineered, not an official API, so WhatsApp
can rate-limit or block a linked device. Two things follow from that. Self-chat is
the default, because it is the mode nobody else can see. And the client's version
is upstream's choice, not ours: the pinned line moves when
`LETTA_CODE_VERSION` moves, so a newer fixed release of the library arrives with
an upstream sync rather than on its own. Nothing installs by hand: WhatsApp's
runtime is fetched the first time the gateway starts with an enabled account —
about eight seconds and 60 MB once.

**How it sends** names what the assistant's answer looks like:

- *Only my Message Yourself chat* (the default) — every reply lands in your own
  thread. Nothing leaves as you, and nobody else sees it.
- *As my own number, in any chat* — a routed answer leaves as a message **you**
  sent, in front of whoever you write to. Saving that mode needs the pane's
  confirm row pressed in the same save; a request that names the mode without the
  consent is refused. With **Who may talk to it** set to *Anyone*, every person
  who can message that number can start a turn that answers as you.

**Who may talk to it** is Telegram's three policies, and pairing applies to your
own number too: in self-chat the first message you send answers with a code, and
that chat routes only after you approve it under **Pending pairings**.

### Linking the device

The QR code lives only in the gateway's own log, and a fresh one prints about every
20 seconds while no device is linked. Watch it from a terminal on the machine this
stack runs on:

```bash
docker compose -f docker/compose.yml logs -f channel-gateway
```

Then in WhatsApp: **Settings → Linked devices → Link a device**, and scan the QR
in the terminal. Reload the pane and it names the number it linked. Nothing in the
app shows the QR: the BFF never reads it, only whether the record exists, which
keeps a scannable, rotating credential out of every file and log the app touches.

The link is a file, not a socket. **Linked on this machine** says the credential
record is there; it does not say the gateway holds a live connection. A phone that
unlinks this device leaves the record behind until the next connect attempt, so
the pane is honest about the machine and can be wrong about the socket.

That record is the operator's identity on a messenger, so it lives out of the
agents' reach:

```
$LETTA_STATE_DIR/whatsapp-auth/<accountId>/creds.json
```

The gateway mounts it read-write, the BFF mounts it read-only and reads `me.id`
from it and nothing else, and the app-server never mounts it — an agent's shell
cannot copy a live session to another machine. The same reason leaves no unlink
button: the BFF can read that directory but cannot write it. Unlinking is a host
command:

```bash
rm -rf "$LETTA_STATE_DIR/whatsapp-auth"
```

That is isolation from the agents, and not from anyone else on the host: the record
is written with the gateway's own umask, so what keeps a second user out is the
permissions on `$LETTA_STATE_DIR` itself.

Two costs, both accepted. Saving the account restarts the gateway (the supervise
wrapper polls `accounts.json`), and a restart drops a WhatsApp-fired turn in
flight — the Telegram trade-off, paid more often during setup. And linking needs a
shell on the host: a first run is harder than pasting a bot token.

Groups stop at the pane's three choices (*Off*, *Only when mentioned*, *Any group
it is in*). Which groups, and what counts as a mention, are `letta channels`
settings for now.

## GitHub (WatchPR)

Agents' `WatchPR` tool watches a pull request through the GitHub CLI, which
the app-server image carries (pinned by `GH_VERSION`). Sign it in once; the
login is stored in `GH_CONFIG_DIR=/root/.letta/gh` on the state root, so it
survives recreates. Until it is signed in no GitHub watch can run, and
Settings → About marks the GitHub CLI row *not signed in*. Use a
fine-grained token with read access to the repos you want watched (pull
requests, checks, commit statuses):

```bash
docker compose -f docker/compose.yml exec -T app-server \
  gh auth login --with-token < token.txt
docker compose -f docker/compose.yml exec app-server gh auth status
```

Every agent shell can read that token — the same reach as any other file
under `/root/.letta`.

## Where state lives

Everything durable is under `LETTA_STATE_DIR`, and copying that one directory
backs up the whole install.

```
$LETTA_STATE_DIR/
  letta-home/     settings, global skills, CLI logins
  letta-data/     conversations and agent memory
  workspaces/     the directories agents work in
  whatsapp-auth/  the linked WhatsApp device's session record (Settings → WhatsApp);
                  the gateway writes it, the BFF reads it read-only, agents cannot
  purge-queue/    one empty marker per conversation you deleted, waiting for the app-server
                  to start and remove it (see below); empty is the normal state
  task-logs/      the container's `TMPDIR`: one directory per process, each holding its
                  task logs and event logs (`TASK_LOG_RETENTION_DAYS` ages them)
  tools/          the tools agents install
```

The default is `../..` relative to `docker/compose.yml`, which is a trap:
run compose from a git worktree and the stack comes up healthy against a
*different*, usually empty, state directory. Always set it absolutely.

**Deleting a conversation is a two-step thing, and `purge-queue/` is the step in
between.** The app-server protocol has no delete verb (upstream refused one), and
its store lists conversations from a scan it takes once at start-up, so removing
a transcript while it runs would leave the conversation listed anyway. Instead the
BFF records the deletion and leaves one empty marker in `purge-queue/`, and the
app-server container removes the transcript at its **next start**, before the
store reads the tree. An empty queue is normal — it drains on every start — and
`docker logs` of the BFF names the queue and how many deletions wait. So:
restoring an old state tree can revive a marker whose directory is long gone; that
marker simply drains (the start-up step logs it and moves on), and it can never
remove anything the queue does not name — the BFF writes only validated marker
names there, and the step refuses a target that is not a real directory directly
under `letta-data/local-backend/conversations`.

The only named volume left is `bff-data` (web-push device endpoints, pinned
and archived agent lists, the deleted-conversation record under
`deleted-conversations.json`, per-agent tool access, the avatar choices, the faces
under `avatars/` uploaded or drawn, and the update check's switch). Losing it
means re-subscribing devices, re-pinning agents, asking anyone who chose a face to
choose it again, and re-turning the update check if it was off; nothing else is
lost.

Migrating an install still on the old named volumes:

```bash
docker compose -f docker/compose.yml down
bun run migrate-state          # copies, verifies, deletes nothing
docker compose -f docker/compose.yml up -d
```

## Deployment walkthroughs

### Local, this machine only

```bash
scripts/setup.sh
# answer "this machine only", and "build from this checkout" if this is a dev box
# (the wizard then leaves LETTA_IMAGE_NS out and Compose builds everything here)
docker compose -f docker/compose.yml up -d --build
```

Open it and it asks you to choose a password — the default method — and signs
you in from that same page. The port is loopback by default, so nothing outside
this machine can reach it, and `SIGNIN=none` remains an option for someone who
wants no credential at all on a machine only they use.

Then point it at a model once:

```bash
docker compose -f docker/compose.yml exec app-server letta connect
# choose "llama.cpp (local)", base URL http://host.docker.internal:8080/v1
```

### LAN (phones and other devices)

Same as above, plus a method to sign in with — a wide bind with nothing to
authenticate is refused at boot:

```bash
SIGNIN=password      # or `google`, with the OAuth client set
BFF_BIND=0.0.0.0
PUBLIC_ORIGIN=http://<lan-ip>:8090
```

Open the app once from the laptop to choose the password (first run), then from
the phone. Anyone who can reach that port and guess that password controls the
agent — use it only on a network you trust, and change the password from
Settings → Sign-in if you ever open the port further.

### Cloudflare Tunnel (recommended for remote)

```
COMPOSE_PROFILES=cloudflared
LETTA_STATE_DIR=/srv/letta
PUBLIC_ORIGIN=https://<your-hostname>
SESSION_SECRET=<openssl rand -hex 32>
SIGNIN=cf-access
ALLOWED_USERS=you@example.com
CF_ACCESS_TEAM_DOMAIN=acme
CF_ACCESS_AUD=<Access application Audience tag>
CLOUDFLARE_TUNNEL_TOKEN=<tunnel token>
BFF_BIND=127.0.0.1
```

Create the tunnel, the public hostname pointing at `app-server:8080` (not
`bff` — the BFF shares the app-server's network namespace), the Google login
method and the Access application in the Zero Trust dashboard, then mirror
that application's policy in `ALLOWED_USERS` by hand. The two lists are not
kept in sync automatically.

`CLOUDFLARE_TUNNEL_TOKEN` reaches the container as `TUNNEL_TOKEN`, and Compose
keeps it soft-optional on purpose: an unset token fails `cloudflared` alone, at
its own startup, rather than breaking `up` and `build` for every other mode.

Two details that bite:

- The Access application's Google login needs its **own** Google OAuth
  client, and the redirect URI Cloudflare shows during setup is the one to
  register there.
- If the PWA will not install, add a second self-hosted Access application
  for the same hostname scoped to the PWA static files (`manifest.webmanifest`
  and its icons) with one **Bypass** / **Everyone** policy — a path-scoped
  app is matched before the catch-all one. A browser that fetches the
  manifest without a session gets the login redirect and gives up silently.

### Production (any compose deploy manager)

The host needs `git` + `docker` and a clone of this repo only — no Bun, no
letta-code checkout, no build toolchain. It pulls the images CI publishes; it
builds nothing unless a publish failed (every service keeps its `build:` section
as that fallback).

| Variable | Value |
|---|---|
| `COMPOSE_PROFILES` | `cloudflared,google,search,codex,claude,images` (drop what you don't want) |
| `LETTA_IMAGE_NS` | `ghcr.io/dmarchevsky/` — set once; the packages are public, so no login |
| `LETTA_STATE_DIR` | `/srv/letta` |
| `PUBLIC_ORIGIN` | `https://<your-hostname>` |
| `SESSION_SECRET` | `openssl rand -hex 32` |
| `SIGNIN` | `cf-access` (or `google`, with the OAuth client) |
| `ALLOWED_USERS` | `you@example.com` |
| `CF_ACCESS_TEAM_DOMAIN` | `acme` |
| `CF_ACCESS_AUD` | Access application Audience tag |
| `CLOUDFLARE_TUNNEL_TOKEN` | tunnel token |
| `LETTA_CODE_VERSION` | do not set — `docker/compose.yml` carries the pin, and a value here silently outranks it through every later sync |
| `BFF_BIND` | `127.0.0.1` |

Optional: the three `PUSH_VAPID_*` values, `BFF_PORT`,
`SESSION_TTL_SECONDS`, `FRAME_BUFFER_SIZE`, `CF_ACCESS_ISSUER`.

**Which release runs is decided by the checkout, not by this file.** Every image
is published under the release tag (`.github/workflows/publish.yml`, from the tag
push) and `docker/compose.yml`'s `LETTA_IMAGE_TAG` default names that tag, so a
host deployed at `v0.13.3-letta_0.34.9` pulls `v0.13.3-letta_0.34.9`. Do not put
`LETTA_IMAGE_TAG` in this file — a stale value there outranks the tree the same
way a stale `LETTA_CODE_VERSION` does. `latest` is published too, from every
merge to `main`, and passing `LETTA_IMAGE_TAG=latest` in the command is how you
run main's tip without cutting a release.

**`scripts/update.sh` is the whole upgrade, for a host that runs Compose by
hand.** Run it in the host's clone: it fetches tags, shows the newest release and
the merges since the running one, asks, checks the tag out, pulls (putting the old
checkout back if a publish is missing), refuses a bff image whose recorded commit
is not the tag's — a registry tag can be overwritten, a git tag check cannot see
that — runs an unscoped `up -d --wait` (printing the way back if it fails), and then
removes old tags of the stack's images — keeping what runs now and what ran
before, so a rollback (`scripts/update.sh <older-tag>`) needs no download.
It refuses a dirty checkout, a tag not on `origin/main`, and a `docker/.env` that
sets `LETTA_IMAGE_TAG` or `LETTA_CODE_VERSION`. `-y` skips the question.
`--dry-run` does the read-only half — fetch, tag choice, what changed — and stops
before anything is checked out, pulled or restarted. A deploy
manager that clones the stack itself does the same steps on its own.

**A build made by the deploy manager cannot name its commit, and says so.**
Pulling the published `bff` image names a real commit, because CI had one to
stamp. When a host falls back to building — a publish run failed, or the namespace
was left unset — Compose builds from the deploy manager's own copy of the tree,
and that copy has no `.git`, so Settings → About and `/versionz` report the
release tag with `+unknown` (e.g. `v0.6.1-letta_0.34.1+unknown`). Which commit was
deployed is then in the deploy manager's record for the stack, not in the image
(`docs/upstream-notes.md#prod-builds-without-git`). Set `GIT_SHA` as a stack
variable only if you mean it: a value nobody updates claims the wrong commit,
which is worse than claiming none. From a machine with a real checkout, `bun run
build:bff` passes the host's commit and stamps the image properly.

### Without Docker (development)

Requires [Bun](https://bun.sh).

```bash
# Terminal 1 — app-server on the host
LETTA_LOCAL_BACKEND_EXPERIMENTAL=true letta server --listen ws://127.0.0.1:4500

# Terminal 2 — BFF
cd bff && \
  LETTA_APP_SERVER_URL=ws://127.0.0.1:4500 \
  PUBLIC_ORIGIN=http://localhost:8080 \
  SESSION_SECRET=$(openssl rand -hex 32) \
  bun --watch src/index.ts

# Terminal 3 — Vite
cd web && bun run dev
```

`SIGNIN` defaults to `none` here, and with no `LETTA_HOST_BIND` declared the BFF
binds itself to loopback — outside Docker that bind *is* the boundary, so there is
nothing else to set. Pass `SIGNIN=password` to try the password flow, or
`LETTA_HOST_BIND=0.0.0.0` to reach it from another device (which then demands a
method).

#### Remote app-server

The BFF can drive an app-server on **another machine**. A listener that is not
loopback cannot come up without auth — upstream refuses it outright — so such an
app-server runs with `--ws-auth capability-token` and a token file, and the BFF
must be handed the same token (its file's trimmed contents; the app-server only
sha256-compares the bearer) or every WebSocket upgrade is refused and the UI
stays on "App-server offline":

```bash
# On the app-server host — a non-loopback listener must carry auth
LETTA_LOCAL_BACKEND_EXPERIMENTAL=true \
  letta server --listen ws://0.0.0.0:4500 \
    --ws-auth capability-token --ws-token-file /etc/letta/ws.token

# On the BFF host
MY_TOKEN=$(cat /etc/letta/ws.token)   # same file content, delivered out of band
cd bff && \
  LETTA_APP_SERVER_URL=ws://app-host:4500 \
  LETTA_APP_SERVER_TOKEN="$MY_TOKEN" \
  PUBLIC_ORIGIN=http://localhost:8080 \
  SESSION_SECRET=$(openssl rand -hex 32) \
  bun --watch src/index.ts
```

`LETTA_APP_SERVER_TOKEN` is trimmed, and **unset or blank means no token** — an
empty string is refused outright by the client rather than treated as unset.
Whenever the URL names a non-loopback host the BFF logs a line at boot: a warning
when no token is set (the socket will be refused), a note when one is — because
the reduced shape below is true either way and a healthy connection says nothing
about it on its own.

**What it does not get.** The token authenticates exactly one socket — BFF to
app-server. Everything else in this product assumes the app-server is a container
in this stack, and a remote one simply lacks it:

| Absent | Why |
|---|---|
| Web search, page reading, the Google tools, the MCP bridge, the Codex/Claude worker policy | They are letta-code **mods** that call back into the BFF at `http://127.0.0.1:<bff-port>/internal/tools/…`, and those routes answer loopback clients only — loopback is how the BFF knows it is the app-server calling. On another host that loopback is a different machine. |
| The SearXNG / ddg-mcp / google-mcp sidecars | Addressed by service name on Compose's network (`http://google-mcp:8000/mcp`); a remote app-server resolves neither. |
| Agent workspaces | `/work` is a bind mount of the **BFF host's** `LETTA_STATE_DIR/workspaces`. Another host has other files, or none. |
| The Codex and Claude Code CLIs | They are installed into *our* app-server image (`docker/codex/Dockerfile`); a stock `letta server` elsewhere does not carry them, and it has no image marker at all, so `coding_installed` says nothing about what is really there. |
| Telegram's `channel-gateway` and the BFF-owned reconnect guarantees | They exist in the same shared network namespace, next to that app-server. |

So this is a **development shape** — reading code on a laptop while an app-server
runs on a beefier box — not a supported topology, and nothing here enforces that.

**A token is not encryption.** Plain `ws://` across a network carries the bearer
token and every message in the clear; the client only supports the header on a
Node-style WebSocket. Put the link through a tunnel (`ssh -L 4500:localhost:4500
app-host`, then point the BFF at `ws://127.0.0.1:4500`, which also silences the
boot warning — keep the token, since the app-server still demands it). The
app-server itself listens `ws://` only, so "TLS" means a proxy in front of it
speaking `wss://` to the BFF. Do not expose an app-server on a public interface
with a token as the only thing on the port: there is no per-agent isolation
inside it, and the agent in that process can run shells.

#### Faking what an endpoint serves (development)

`scripts/fake-model-endpoint.ts` is an OpenAI-compatible `/v1/models` with no model
behind it: it answers from a text file, one id per line, read again on every
request — so rewriting the file is how you make an endpoint **gain** or **lose** a
model, which is the thing "Refresh models" and the default-model fallback react to.
Add a provider in Settings pointing at it, then:

```bash
printf 'alpha\nbeta\n' > models.txt
bun scripts/fake-model-endpoint.ts --port 8099 --models-file models.txt
# add a provider at http://host.docker.internal:8099/v1 with model `alpha`,
# press Refresh models → it publishes `beta`;
# delete the `beta` line and press it again → it retires `beta`.
```

It serves `/v1/models` and nothing else, needs no key, and is dev-only: no service
runs it, and no image ships it.

## Security model

- **Cloudflare Access is the gate** with `SIGNIN=cf-access`. The app only
  verifies the JWT Access injects after a human signs in; `ALLOWED_USERS` is
  what still stands if that policy is ever misconfigured.
- **`SIGNIN=none` has no gate at all**, which is why it is only allowed while the
  published port is loopback — boot refuses it otherwise, rather than trusting a
  comment. The identity it mints (`owner`) is a formality, and the app says so in
  the top bar on every screen.
- **`ACCESS` and `SIGNIN` are checked together.** A tunnel that is not the access,
  a port wide open with nothing to authenticate, and `cf-access` with no tunnel
  each refuse to boot, because the dangerous configurations are exactly the ones
  where the two halves disagree.
- **The session secret is the whole trust anchor.** There is no server-side
  session store, so a leaked secret forges sessions until it is rotated.
  Hence the boot-time strength check. A leaked *cookie* is cheaper to answer:
  sign out, and the session epoch retires every cookie minted before it.
- **State-changing requests must come from the app's own origin.** `SameSite=Lax`
  stops another site; the `Origin` / `Sec-Fetch-Site` check stops a page on a
  sibling port of the same host, which is where agent apps live. A client that
  sends neither header (curl, the smoke suite) is not a browser and passes.
- **HSTS is sent only on an `https` `PUBLIC_ORIGIN`.** Pinning a host whose
  TLS may not work yet would lock the operator out for a year.
- **Agent tokens are not equally protected.** The GitHub token under
  `/root/.letta` is readable by every agent shell; the Google token and its
  permission levels live on volumes only the BFF and the sidecar mount. The
  [ChatGPT plan](#chatgpt-plan) is split: agents can read its access token, valid up
  to 10 days, but not the login that renews it.
- **The BFF can remove files from `workspaces/`.** The app-server protocol has no
  delete verb at all, so the Files tab's trash is our own route over the BFF's bind
  of that tree. That bind is read-write — like the app-server's own — and what is
  narrow is the use: the BFF writes there through this one route and nowhere else.
  A signed-in browser could already overwrite every byte through `write_file`, so
  this adds removal, not a new tree; the route refuses anything outside the
  workspace, any symlink in the path, the workspace root and each agent's own
  directory.
- **A deleted conversation's bytes are removed by the app-server, not by the BFF.**
  The BFF's only write into the state tree is one empty marker per requested
  deletion under `purge-queue/` (names it validates before writing), and the
  app-server container's own start-up step is what deletes a transcript — refusing
  a name it cannot parse, a symlink, or anything that is not a real directory
  directly under `local-backend/conversations`. It never deletes memory, never
  touches another conversation, and runs before the store's first scan, which is
  why deleting from outside the running process is not enough.
- **Agent-served web apps are unauthenticated** and do not survive an
  app-server restart.

## Troubleshooting boot failures

| Message | Fix |
|---|---|
| `Missing required environment variable SESSION_SECRET` | Set it: `openssl rand -hex 32`. |
| `SESSION_SECRET is too short (N characters, minimum 32)` | Same — a longer, random value. |
| `SESSION_SECRET is one character repeated` / `N-character pattern repeated` | Same — don't pad a short secret. |
| `SIGNIN=none authenticates nobody, but BFF_BIND is …` | Set `BFF_BIND=127.0.0.1`, or pick a method: `SIGNIN=password`. |
| `ACCESS=cloudflared but BFF_BIND is …` | The tunnel is the way in; close the published port (`BFF_BIND=127.0.0.1`, the default). |
| `ACCESS says cloudflared but the cloudflared profile token is not set` (or the other direction) | The two disagree. Set `ACCESS` to match `COMPOSE_PROFILES`, or unset `ACCESS` and let it derive. |
| `DEV_BYPASS_EMAIL is gone` | It was replaced by `SIGNIN=none` (nothing) or `SIGNIN=password` (one password). Delete the variable. |
| `SIGNIN=google needs GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET` | Put the OAuth client in `docker/.env` — Settings is unreachable before sign-in, so it cannot live there. |
| `Missing required environment variable CF_ACCESS_AUD` (or `CF_ACCESS_TEAM_DOMAIN`) | `SIGNIN=cf-access` without Access credentials. |
| `PORT` / `SESSION_TTL_SECONDS` / `FRAME_BUFFER_SIZE` "must be a positive number" | The value isn't a positive number; empty means "use the default". |
| Boots fine, every request resets | The BFF cannot be reached through the published port — check `BFF_BIND` and that the method in `SIGNIN` is one you can actually satisfy. |
| Healthy stack, empty state | `LETTA_STATE_DIR` is relative and you ran compose from a worktree. Set it absolutely. |
