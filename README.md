<p align="center">
  <img src="lettuce.png" width="160" alt="Lettuce, a pixel-art lettuce in a red cape">
</p>

<h1 align="center">Lettuce</h1>
<h3 align="center">A self-hosted personal AI assistant you can actually live in.</h3>
<p align="center">Real memory, scheduled tasks, real tools, from your phone. Your model, your machine, your data.</p>

<p align="center">
  <a href="#features">Features</a> ·
  <a href="#lettuce-vs-alternatives">vs. alternatives</a> ·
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
  <img src="docs/images/demo.gif" width="900" alt="A short tour: a message is sent, the agent searches the web and schedules a reminder while its answer streams in, then the agent's memory, the Tasks list with the new reminder, and Settings">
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
- **Versioned memory** per agent: browse it as a folder tree or a graph of `[[links]]`, with full history.
- **Dream consolidation**: run it from the Memory tab to rewrite an agent's memory from its own past conversations, on demand or on a weekly/daily schedule.
- **Automatic reflection** folds what matters from recent chats into memory (by step count, on compaction, or off).
- **Many agents**, each with its own persona, model, tools, secrets, workspace and avatar.
- **Per-agent guardrails**: cap model calls per turn, and choose how a full context is compacted.
- **Per conversation**: pick the thinking level; rename, archive or delete.

### Working from your phone
- **Installable PWA** with push for done, failed and needs-approval.
- **Turns outlive the tab.** The backend owns the agent connection. Come back and the transcript replays, however long it is.
- **Honest delivery**: an unconfirmed message says so and offers a safe **Send again**.
- **Images in** from the camera roll, paste or drag; vision models see them.
- **Any file in** through the same paperclip: it lands in that agent's workspace, and the agent is told the path,
  so it can open it itself or hand it to a worker (up to 25 MB, four per message).
- **Transcript filters** and a **context gauge** that counts the prompt cache.

### Tools
- **Web search and page reading** through self-hosted SearXNG with a DuckDuckGo fallback; no API key.
- **Image generation** on any OpenAI-compatible or stable-diffusion.cpp endpoint; it draws agent avatars too.
- **Google Workspace** (Gmail, Calendar, Tasks, Contacts) on your own OAuth grant, with per-service levels and a recipient allowlist.
- **Any MCP server**, shared by every agent; its tokens stay on the server.
- **Approvals and questions** appear as cards on any device, with a push if nobody is watching.

### Files and workspaces
- **A real directory per agent**: browse with previews, upload from your phone (up to 25 MB), trash what you don't need.
- **Git built in**: branch switcher and commit history with per-file stats.
- **Agent web apps** served on your network, opt-in with `AGENT_APPS_PUBLISHED=on` ([details](docs/CONFIGURATION.md)).

### Automation and delegation
- **Scheduled tasks**: cron-style jobs that fire into a conversation ("brief me every morning at 7").
- **Subagents** with a live transcript you can follow and stop; their runs survive restarts.
- **Monitors**, including **WatchPR** for GitHub pull requests and Actions runs — a GitHub
  watch needs a one-time `gh` sign-in inside the app-server container
  ([setup](docs/CONFIGURATION.md#github-watchpr)); until then Settings → About marks the
  GitHub CLI *not signed in*.
- **Coding workers**: Codex, Claude Code, or [`pi`](https://github.com/earendil-works/pi) on another host over SSH, each run listed in the Runs tab.
- **Skills** at global, agent and project scope; tap one to read the `SKILL.md` the agent loads.

### Channels and updates
- **Telegram**: pair a chat with an agent, which can hand jobs to other agents ([docs](docs/CONFIGURATION.md#telegram)).
- **Slack**: one Socket Mode app speaking for one agent, gated by member id ([docs](docs/CONFIGURATION.md#slack)).
- **WhatsApp**: link the server to your own account as a second device, so your own Message Yourself chat drives it ([docs](docs/CONFIGURATION.md#whatsapp)).
- **Update check** in Settings → About: one look at this repo's releases, at most every six hours; it can be switched off.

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

## Lettuce vs. alternatives

Lettuce is a self-hosted web app and backend for Letta Code's agent runtime.
The runtime supplies the memory, crons and skills. Lettuce adds a phone-first
UI where turns survive a closed tab. The full matrix covers OpenClaw, Hermes
Agent, Open WebUI, LibreChat, AnythingLLM and Letta's own clients, with
criteria, sources and the date each project was checked:
**[`docs/COMPARISON.md`](docs/COMPARISON.md)**.

| | Lettuce | OpenClaw | Hermes Agent | Open WebUI | LibreChat | AnythingLLM |
|---|---|---|---|---|---|---|
| Where agent shells run | container, state dir only | host (sandbox opt-in) | local, Docker, SSH, … | sandboxed terminal | code sandbox | granted folders |
| Memory with readable history | ✅ git | ◐ files | ◐ files | ◐ list | ◐ list | ◐ list |
| Scheduled tasks | ✅ | ✅ | ✅ | ✅ | ◐ beta | ◐ single-user |
| Phone | PWA + push | native apps | chat apps | web | web | Android app |
| Messaging channels | Telegram, Slack, WhatsApp | many | many | ? | ? | Telegram |
| Multi-user | ✗ | ✗ | ◐ | ✅ | ✅ | ✅ |
| Document RAG | ✗ | ? | ✗ | ✅ | ✅ | ✅ |

**Pick something else** if you want the assistant inside a channel we do not
carry yet, such as iMessage or Signal (OpenClaw, Hermes Agent), if several
people will share it (Open WebUI,
LibreChat), if you mainly want to chat with a document library (AnythingLLM),
or if a Letta Cloud account is fine (chat.letta.com). **Pick Lettuce** if you
want one owner's assistant on your own hardware: memory you can browse and
diff, turns and approvals that follow you to your phone, agents kept away from
your host and your secrets, and state in one directory.

## Requirements

A host with **`git`** and **`docker`**. That is the whole list — no Node, no
Bun, no pre-built images on the host, and no second checkout. The images this
stack runs are published, so a deploy pulls them; leave that off and Compose
builds them from the checkout instead.

A model server (llama.cpp or anything OpenAI-compatible) needs to be reachable
from the container. The app does not ship a model.

## Quickstart

```bash
git clone https://github.com/dmarchevsky/lettuce.git && cd lettuce
scripts/setup.sh                              # wizard: writes docker/.env
docker compose -f docker/compose.yml up -d    # start the stack
```

`scripts/setup.sh` asks where you will open the app, where your data lives, who
has to sign in, which features to turn on, your timezone, and a few optional
extras. It generates the session secret, refuses combinations the app would
refuse at boot, checks the result with `docker compose config`, and prints the
URL to open (`http://localhost:8090` by default).

- **Run it again** to change an answer; it edits your existing `docker/.env`.
- **`scripts/setup.sh --check`** reviews the file and changes nothing.
- **Unattended**: `--non-interactive` takes the defaults, and `SETUP_*` variables
  answer specific questions (see the script's `--help`).
- **By hand**: `cp docker/.env.example docker/.env`, then follow
  [`docs/CONFIGURATION.md`](docs/CONFIGURATION.md#required).

The wizard's default is **this machine only**, behind a password you choose on
your first visit. Read [Access and sign-in](#access-and-sign-in) before opening it
to a network.

Then connect a model in Settings → Providers & models → **Add provider**:

- **Pick a type** — llama.cpp, Ollama, LM Studio, any OpenAI-compatible endpoint,
  Anthropic, OpenAI, … — point it at the endpoint and **Test** before saving.
- **ChatGPT plan** has no endpoint or key: sign in once and agents run on your subscription.
  They can read its access token, so see
  [what that means](docs/CONFIGURATION.md#chatgpt-plan) first.
- **The name is the handle prefix** (`llama 3b` → `llama-3b/<model>`), so add as
  many endpoints of one type as you have.
- **Custom headers** carry what an endpoint needs beyond a key: a Cloudflare
  Access service token, a proxy header.
- **After changing an endpoint**, press **Refresh models**: it re-reads every provider, and
  **Default model** is where an agent lands when the model it was given stops being served.

Aggregators that name models `vendor/model` (OpenRouter, Together AI, Fireworks,
Hugging Face, NVIDIA NIM, Vercel AI Gateway, Baseten, Groq) are connected by the
app-server itself, once per host under the host's own prefix
(`openrouter/<vendor>/<model>`), and you pick which of their models to show.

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
- [`docs/COMPARISON.md`](docs/COMPARISON.md) — Lettuce next to OpenClaw, Hermes
  Agent, Open WebUI, LibreChat, AnythingLLM and Letta's own clients, with sources.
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
ride along in a published image. The animated tour at the top comes from the same
mock, with a scripted turn: `bun run screenshots --shot demo`.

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
