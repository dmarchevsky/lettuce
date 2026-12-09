<p align="center">
  <img src="lettuce.png" width="160" alt="Lettuce, a pixel-art lettuce in a red cape">
</p>

<h1 align="center">Lettuce</h1>
<h3 align="center">A self-hosted personal AI assistant you can actually live in.</h3>
<p align="center">Real memory, scheduled tasks, real tools, from your phone. Your model, your machine, your data.</p>

<p align="center">
  <a href="#features">Features</a> ·
  <a href="#quickstart"><b>Quickstart</b></a> ·
  <a href="#access-and-sign-in">Access</a> ·
  <a href="#where-your-data-lives">Data</a> ·
  <a href="#documentation">Docs</a> ·
  <a href="#screenshots">Screenshots</a> ·
  <a href="#development">Development</a>
</p>

<p align="center">
  <a href="https://github.com/dmarchevsky/lettuce/releases/latest"><img src="https://img.shields.io/github/v/release/dmarchevsky/lettuce?label=release&color=4c9a2a" alt="Latest release"></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/dmarchevsky/lettuce" alt="License: Apache-2.0"></a>
  <img src="https://img.shields.io/badge/self--hosted-docker%20compose-2496ED?logo=docker&logoColor=white" alt="Self-hosted with Docker Compose">
  <a href="https://buymeacoffee.com/dmarchevsky"><img src="https://img.shields.io/badge/Buy_me_a_coffee-FFDD00?logo=buymeacoffee&logoColor=black" alt="Buy me a coffee"></a>
</p>

<p align="center">
  <img src="docs/images/desktop-chat.png" width="900" alt="A conversation on desktop">
</p>

<table>
  <tr>
    <td width="33%"><b>🧠 Real memory</b><br>A versioned store per agent that you can read, browse and diff.</td>
    <td width="33%"><b>⏰ Works while you're away</b><br>Cron tasks fire on schedule; turns outlive a closed tab.</td>
    <td width="33%"><b>🛠️ Real tools</b><br>Shell, files, web search, Gmail and Calendar, any MCP server.</td>
  </tr>
  <tr>
    <td><b>📱 Phone-first</b><br>An installable PWA with push for done, failed and needs-approval.</td>
    <td><b>🖥️ Your model</b><br>llama.cpp, Ollama or any OpenAI-compatible endpoint, on your machine.</td>
    <td><b>💾 One directory</b><br>Everything durable lives in one folder: copy it and you've backed up.</td>
  </tr>
</table>

## What this is

Agents keep real memory, run scheduled tasks, use your tools, and work from
your phone — with your model running on your own machine and your data never
leaving it.

This repo is the web app: a mobile-first progressive web app plus the backend
that drives a [Letta](https://www.letta.com/) agent server. It is self-hosted
end to end — the agent runtime, the model, and every byte of state live on
your host. There is no Letta Cloud account and no requirement for a cloud LLM
provider.

It is not a chat wrapper around a completion endpoint. The agent behind it is
a long-lived process with a persistent memory store, real shell and file
access in a real directory, and a scheduler that keeps working when you are
not looking.

## Why it exists

Most assistant products are the same three things: a chat window, a stateless
API call, and your conversation history on someone else's server. The
consequences are familiar — the assistant forgets you between threads, its
"tools" are simulated, and anything useful you built lives behind an export
button you hope works.

Lettuce inverts all three:

- **Memory is a database, not a prompt.** Each agent has a versioned memory
  store. It remembers you across conversations, and you can read exactly what
  it decided to remember and when it changed it.
- **Tools are real.** An agent can run a shell command, edit files in a
  workspace you can open in your own file manager, search the web, and read
  your Gmail — through your own credentials, not a demo integration.
- **It keeps working without you.** Turns survive a closed tab, cron jobs fire
  on schedule, and a push notification tells you when something finished or
  needs a decision.
- **You own the whole stack.** One directory holds everything durable. Copy
  it, and you have backed up your assistant.

The trade-off is honest and stated up front: you run this infrastructure.
You pick the model, you keep it running, and you read the security section
before exposing anything.

## Features

### Memory and agents

Every agent keeps a versioned memory you can read, plus its own persona, model, tools and secrets.

<details><summary>Show all 8</summary>

- **Versioned memory store** per agent, browsable in the Memory tab as a folder
  tree with a filter over it, or as a graph of the `[[links]]` between those files,
  with the history of what changed.
- **Automatic reflection.** Periodically the agent reviews recent conversation
  and folds what matters into memory. Trigger it by step count or on context
  compaction, or turn it off; merging is automatic or instruction-driven.
- **Multiple agents**, each with its own persona, model, tools, secrets and
  workspace. Pin, archive, rename and delete from the agent's face — right-click on
  desktop, the switcher on a phone. Give one a face of its own too: any emoji (or a
  letter) on any of sixteen colours, in Agent → General.
- **Per-agent secrets** — key/value pairs the agent can use without them
  appearing in its instructions.
- **Per-agent model call limit.** Cap how many model calls one turn may make, in
  Agent → General, so a looping agent stops instead of running all night. It
  holds for chats, crons and Telegram alike.
- **Per-agent compaction.** Choose what happens when an agent fills its context — drop the
  oldest turns, or summarize them, in a separate request or inside the agent's own request
  (no extra summariser model needed) — in Agent → General.
- **Thinking level per conversation.** The model sheet lists the thinking levels a model offers,
  shows the one it runs at, and keeps it across a model switch that offers it.
- **Delete a conversation.** ⋯ on a conversation → **Delete…** removes its transcript and tool
  runs; the agent's memory and its other conversations stay. It leaves every device's lists at
  once, and its bytes leave the disk when the app-server next starts.

</details>

### Working from your phone

An installable app where turns outlive the tab, push tells you what happened, and nothing is lost silently.

<details><summary>Show all 9</summary>

- **Installable PWA.** Add it to the home screen; it looks and behaves like a
  native app.
- **Turns outlive the tab.** Closing the browser does not stop a running turn.
  The backend owns the agent connection, so switching apps never aborts work.
- **Push notifications** for three events — a turn completed, a turn failed, a
  tool needs approval — with per-device preferences and a test button.
- **Reconnects and replays.** Come back after an hour away and the transcript
  is intact, including failures that would otherwise have been lost.
- **A message that never arrived says so.** If the link dropped before the
  app-server confirmed it, the message reads **Not sent** or **Delivery
  unconfirmed** under itself, with **Send again** — a resend is safe because the
  app-server recognises the same message and ignores a repeat.
- **Long conversations load the whole way through.** Opening one reads back to
  its first message, and past a thousand it offers **Load older messages**
  where the rest would otherwise have been silently missing.
- **Filter what the transcript shows.** The composer's funnel hides a whole kind
  of message — you, the agent, tools, tasks, system — and behind **Details** the
  narrower cuts: thinking, the steps folded inside a run, and what the agent
  posted to a channel. The choice is remembered on the device.
- **Image attachments.** Attach from the camera roll, paste a screenshot or
  drag files onto the composer; a vision-capable model actually sees them.
- **Context gauge** showing how full the window is, including what the prompt
  cache absorbed.

</details>

### Tools

Web search, image generation, Google Workspace and any MCP server, with approvals and questions that reach any device.

<details><summary>Show all 7</summary>

- **Web search and page reading** as native tools, backed by a self-hosted
  SearXNG with a DuckDuckGo fallback. No API key, no per-search cost.
- **Image generation** as a native tool too: point Settings at an OpenAI-compatible
  image endpoint or a stable-diffusion.cpp server — the pane reads the host's
  models, samplers and defaults — and every agent can draw, look at its drawings,
  and keep them in its workspace. The same
  endpoint draws agent avatars from a description (Agent → Avatar → Draw).
- **Gmail, Calendar, Tasks and Contacts** through your own Google OAuth grant, with a
  permission level per service (e.g. mail read-only, calendar read-write). Agents can
  reply all and forward, answer invitations, set an Out of Office window and manage task lists.
  Turning a level down revokes the token, and an allowed-recipients list limits whom agents
  can email or invite.
- **GitHub pull-request watching** through the GitHub CLI.
- **Any MCP server** you add, in one list shared by every agent. A bearer token or API-key header
  (Home Assistant, for one) stays on the server and is never shown to an agent, and a picture a tool
  returns — a browser's screenshot, a chart — arrives as a picture, not as a sentence saying one was
  left out.
- **Tool approvals.** A tool call that needs permission surfaces as a sheet you
  can allow or deny, from any device — and sends a push if nobody is watching.
- **Structured questions.** An agent can ask a multiple-choice question that
  appears as a card you answer or skip; the agent keeps working meanwhile, and
  the answer can come from any device.

</details>

### Files and workspaces

Each agent works in a real directory you can browse, upload to and trash from, with git built in.

<details><summary>Show all 7</summary>

- Every agent works in a **real directory** on the host, visible in a file
  browser with inline previews for images, PDFs and text.
- **Upload puts a file in.** A photo or PDF from a phone lands in the folder
  you are looking at (up to 25 MB), so the agent can read what you just
  photographed. A name that exists there is refused until you type another.
- **Trash takes one out.** Every file and folder in the browser carries a
  delete and one confirm that prints the full path; it is a removal, not an
  archive, and an agent's own directory is never offered — delete its contents
  instead.
- **Git branch switcher** for the workspace, including checking out remote
  branches.
- **Git history** in the Files tab: the commit log of the open folder and a
  per-commit view of its changed files with +/− stats.
- Both controls appear only in a folder that is inside a git repository, so a
  plain workspace shows no dead buttons.
- Agents can **serve small web apps** and hand you a link — opt-in: set
  `AGENT_APPS_PUBLISHED=on` and pick the range with `AGENT_APP_PORTS`
  ([details](docs/CONFIGURATION.md)).

</details>

### Automation and delegation

Cron tasks, subagents, monitors and coding workers (Codex, Claude Code, remote pi) that keep going while you're away.

<details><summary>Show all 10</summary>

- **Scheduled tasks.** Cron-style jobs that fire into a conversation — "brief
  me every morning at 7" — whether or not anything is open.
- **Cron jobs, in view.** Plain commands an agent scheduled with cron show in Tasks
  under that agent, read-only; ask the agent in chat to change or remove one.
- **Subagents.** Fan work out to a parallel agent and open its live event log —
  from the Tasks row or the **live transcript** link on the Task line in chat —
  reading its tool calls as they happen, and stop one from there if it goes the
  wrong way.
- **Monitors.** A watch wakes the agent as events arrive; when it arms a backup wake,
  Tasks shows when a silent watch brings the agent back to check the real state.
  A GitHub pull-request or Actions-run watch names itself **WatchPR** in Tasks, shows what it
  watches and links out to it; its changes arrive in the conversation as notices.
  A GitHub watch needs a one-time GitHub login inside the container
  (`docker compose -f docker/compose.yml exec app-server gh auth login`); without it no
  WatchPR watch can arm, and the Tasks list simply never grows the row.
- **Codex workers.** Hand a coding job to a Codex CLI worker and follow its
  run from the transcript.
- **Claude Code workers.** The same for Claude Code, signed in with your Claude
  subscription or pointed at any Anthropic-compatible endpoint.
- **Remote Pi.** Dispatch a coding task to a [`pi`](https://github.com/earendil-works/pi)
  agent on another host over SSH — or to whatever that host calls the program, since the
  command is configurable (`pi-bolt`, an absolute path, plus fixed flags) — iterate on the same
  session, open any run and read the whole session right in the pane, and give each agent
  its own working folder, command or host for it under Tools. Every run answers for
  itself in the conversation that asked for it, so the agent never has to poll it.
- **Worker runs, per agent.** The Runs tab lists the Codex, Claude and remote-pi runs
  that ran in the open agent's workspace; **show all** widens it to every agent on the
  machine.
- **Subagent runs that outlive the run.** The same tab lists background subagents — what
  each one did, tool call by tool call, and whether it finished, failed, or stopped — from
  files on disk, so the transcript is still there after the app-server has restarted.
- **Skills.** Reusable instructions at global, agent and project scope, with
  the ones the stack needs shipped in the image. Tap one in Settings → Global
  skills or Agent → Skills to read the `SKILL.md` the agent actually loads.

</details>

### Channels

- **Telegram.** Connect a bot in Settings and talk to your agents from a
  chat app; pair a chat to a specific agent and conversation. The paired agent
  can hand a job to the agent that owns it and post its answer back
  ([docs → Telegram](docs/CONFIGURATION.md#telegram)).

### Staying current

- **Update check.** Settings → About says when a newer release exists — one
  look at this repo's releases, at most every six hours, and it can be switched off.

## How it fits together

```
browser ──WSS+cookie──> bff (Bun/Hono) ──one ws──> letta app-server
                              │                        ├── your model server (/v1)
                              │                        └── mods (native tools)
                              └── sidecars: searxng, ddg-mcp, google-mcp, channel-gateway, cloudflared
```

The BFF is a session multiplexer, not a proxy: exactly one upstream connection
to the app-server is owned by the backend, and browser sessions multiplex over
it. That is what lets a phone background its tab without killing the turn.
[`AGENTS.md`](AGENTS.md) is the internal engineering guide and explains this and
the other load-bearing invariants.

## Status and scope

- **Single-user by design (v1).** One owner per install; there is no per-user
  isolation, and agents are not walled off from each other.
- **Local first.** No Letta Cloud account, and no cloud LLM required — cloud
  providers are an option, not a dependency.
- **Moving fast.** Releases are frequent; one that recreates the app-server (and
  so drops a turn in flight) says so in [`CHANGELOG.md`](CHANGELOG.md).

## Requirements

A host with **`git`** and **`docker`**. That is the whole list — no Node, no
Bun, no pre-built images on the host, and no second checkout. The images this
stack runs are published, so a deploy pulls them; leave that off and Compose
builds them from the checkout instead.

A model server (llama.cpp or anything OpenAI-compatible) needs to be reachable
from the container. The app does not ship a model.

## Quickstart

```bash
git clone https://github.com/dmarchevsky/lettuce.git
cd lettuce

scripts/setup.sh
# A short wizard: where you will open the app, where your data lives, who has
# to sign in, what it should be able to do. It generates the session secret,
# writes docker/.env (gitignored, 0600) and validates it with compose.
# Prefer to edit by hand? `cp docker/.env.example docker/.env` and set at minimum:
#   SESSION_SECRET   -> openssl rand -hex 32
#   LETTA_STATE_DIR  -> an absolute path, e.g. /srv/letta
#   PUBLIC_ORIGIN    -> the URL you will actually open
#   LETTA_IMAGE_NS   -> ghcr.io/dmarchevsky/  (pull the published images; omit
#                        it to build from this checkout, and add --build below)

docker compose -f docker/compose.yml up -d
```

Open `http://localhost:8090`.

By default, the stack runs in **local mode**, which has no authentication — read the next section before putting it anywhere other than your own machine.

Then connect a model in Settings → Providers & models → **Add provider**:

- **Pick a type** — llama.cpp, Ollama, LM Studio, any OpenAI-compatible endpoint,
  Anthropic, OpenAI, … — point it at the endpoint and **Test** before saving.
- **The name is the handle prefix** (`llama 3b` → `llama-3b/<model>`), so add as
  many endpoints of one type as you have.
- **Custom headers** carry what an endpoint needs beyond a key: a Cloudflare
  Access service token, a proxy header.

Aggregators that name models `vendor/model` (OpenRouter, Together AI, Fireworks,
Hugging Face, NVIDIA NIM, Vercel AI Gateway, Baseten, Groq) are connected by the
app-server itself, once per host under the host's own prefix
(`openrouter/<vendor>/<model>`), and you pick which of their models to show.

For details on configuration, see [`docs/CONFIGURATION.md`](docs/CONFIGURATION.md).

### Upgrading

```bash
scripts/update.sh            # fetch tags, show what changed, ask, pull, restart
scripts/update.sh --dry-run  # just show the newest release and what it brings
scripts/update.sh <old-tag>  # roll back; the previous images are kept locally
```

It refuses a dirty checkout or a tag that is not on `origin/main`. A deploy
manager that clones the stack itself does the same steps on its own — see
[Production](docs/CONFIGURATION.md#production-any-compose-deploy-manager).

## Access and sign-in

Two settings, because "where can I reach it" and "who has to sign in" are
different questions: `ACCESS` (`lan` | `cloudflared`) and `SIGNIN`
(`none` | `password` | `cf-access` | `google`). Both derive from
`COMPOSE_PROFILES` when unset, and the dangerous combinations refuse to boot.

| | On this machine (default) | On your network | Behind a tunnel |
|---|---|---|---|
| `ACCESS` | `lan` | `lan` | `cloudflared` |
| `SIGNIN` | password, first run | `password` | `cf-access` or `google` |
| `BFF_BIND` | `127.0.0.1` | `0.0.0.0` | `127.0.0.1` |
| Cloudflare account | not needed | not needed | required |
| Good for | the machine you sit at | a network you trust | anything on the internet |

**`SIGNIN=none` authenticates nobody** — whoever reaches the port *is* the owner,
and that owner's agent has your shell, your files and your integrations. That is
why boot allows it only with a loopback `BFF_BIND`. To put the app on a network,
pick a method: one password you set in the browser on first run, Cloudflare
Access, or a Google account from an allowlist.

For real remote access, set `COMPOSE_PROFILES=cloudflared` with
`SIGNIN=cf-access` and put Cloudflare Access in front of it. The walkthrough is in
[`docs/CONFIGURATION.md`](docs/CONFIGURATION.md).

## Where your data lives

Everything durable is under one directory, `LETTA_STATE_DIR`, and you can back
the whole install up by copying it.

```
$LETTA_STATE_DIR/
  letta-home/     settings, global skills, CLI logins
  letta-data/     conversations and agent memory
  workspaces/     the directories agents work in
  task-logs/      background subagent transcripts (Runs tab)
  tools/          the tools agents install
```

Back that one directory up and you have everything.

## Documentation

- [`docs/CONFIGURATION.md`](docs/CONFIGURATION.md) — every environment
  variable, the Compose profiles, deployment walkthroughs (local, Cloudflare
  Tunnel, production), integrations, upgrades, and the security model.
- [`docs/upstream-notes.md`](docs/upstream-notes.md) — the incident stories
  behind the rules in the engineering guide.
- [`AGENTS.md`](AGENTS.md) — the internal engineering guide. `CLAUDE.md` is a
  symlink to it, and the task-scoped detail lives in
  [`.agents/skills/`](.agents/skills).
- [`CHANGELOG.md`](CHANGELOG.md) — what each release changed, in plain words.
- [`openspec/`](openspec) — the app's current behavior as checkable specs.
- [`.dev-flow/project.md`](.dev-flow/project.md) — the dev-flow playbook: stage
  gates and the safety rules every agent session runs under.

## Screenshots

| Chat on desktop | Chat on a phone |
|---|---|
| ![Desktop chat](docs/images/desktop-chat.png) | ![Mobile chat](docs/images/mobile-chat.png) |

| Settings |
|---|
| ![Settings](docs/images/desktop-settings.png) |

These are generated, not photographs: `bun run screenshots` drives the real UI
against a synthetic upstream, so no one's agents, conversations or address can
ride along in a published image.

## Development

Requires [Bun](https://bun.sh).

```bash
bun install
bun run dev          # Vite + BFF
bun run verify       # worktree, version-pin, docs, lint, typecheck, tests, build
bun run check-docs   # AGENTS.md and .agents/skills stay honest
```

Feature work runs through dev-flow (`flow start` → plan → implement → pre-release → release), in a
worktree on a feature branch, and nothing is "done" until it is running in the container and you have
tested it there. `.dev-flow/project.md` is the playbook and the safety-rule file: it asks you (or refuses
outright) before worktree/branch removal, `gh pr merge`, and `docker compose … rm|down|stop`.

## Support

Lettuce is built in spare time. If it earns a place on your machine, a star on
the repo, an issue with a rough edge you hit, or a coffee all help.

<a href="https://buymeacoffee.com/dmarchevsky"><img src="https://img.shields.io/badge/Buy_me_a_coffee-FFDD00?logo=buymeacoffee&logoColor=black" alt="Buy me a coffee"></a>

## License

lettuce is licensed under the [Apache License 2.0](LICENSE).

It bundles no upstream code: it runs [letta-code](https://github.com/letta-ai/letta-code)
(Apache-2.0, © Letta Inc.) unmodified, as its published npm package and Docker image, and
talks to it over the public app-server protocol. "Letta" is a trademark of Letta, Inc.;
Letta's brand assets (name, logo, wordmark) are not licensed here, and this project is not
affiliated with or endorsed by Letta.

Everything else is a separate sidecar container under its own license: SearXNG (AGPL-3.0),
google_workspace_mcp (MIT), duckduckgo-mcp-server (MIT), cloudflared (Apache-2.0), Codex CLI
(Apache-2.0), GitHub CLI (MIT). Claude Code is installed under Anthropic's commercial terms.
Those CLIs are installed into images from npm at build time — nothing is redistributed from
this repository.
