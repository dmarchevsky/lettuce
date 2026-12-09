# Lettuce vs. alternatives

Lettuce is built for one person who wants their own assistant on their own
hardware. It keeps memory you can browse and diff, it keeps working when your
phone closes the tab, and its agents are kept away from your secrets. This
page sets it beside the projects you are most likely weighing it against,
including where they do more. Each project fits a different job, and the
page does not pick a winner.

**Checked on 2026-12-09** against each project's own docs, README, releases
and changelog. Blog posts and reviews were not used as sources. Versions
checked: OpenClaw v2026.12.6, Hermes Agent v1.0.0, Open WebUI v0.14.0,
LibreChat v0.8.9, AnythingLLM v1.20.0, letta-code 0.34.93 (the version
Lettuce pins). These projects ship weekly, so a cell may be out of date by the
time you read it. A correction PR with a link is welcome.

## What Lettuce is, precisely

Lettuce is a web app and backend for [Letta Code](https://github.com/letta-ai/letta-code)'s
app-server, running on your own host. The agent runtime is Letta's: the
git-backed memory, crons, skills, subagents and the Telegram channel gateway
all come from upstream, unmodified. Lettuce adds:

- **A backend that keeps turns alive.** It owns the one connection to the
  app-server, so a phone that closes its tab doesn't cancel the turn.
- **A mobile-first PWA.** It has web push and approval cards.
- **Integrations.** Self-hosted web search, Google Workspace, a shared MCP list
  and coding workers.
- **Packaging.** One Compose stack with its state in one directory.

If you are happy in a terminal, Letta Code's own CLI gives you the same agents
without Lettuce.

## Criteria

1. **Local only**: runs on your hardware with a local model and no vendor account.
2. **Memory you can inspect**: you can read what the agent remembers and see how it changed.
3. **Schedules**: the agent runs work on a timer without you starting it.
4. **Turns outlive the client**: closing the app or tab does not cancel the work in flight.
5. **Real execution**: shell and files in a persistent workspace, and what that shell can reach by default.
6. **Approvals**: a risky action waits for your yes, wherever you are.
7. **Phone**: how you use it away from the desk.
8. **Messaging channels**: chat apps the agent can live in.
9. **MCP**: connect any MCP server as tools.
10. **Multi-user**: separate accounts with roles.
11. **Document RAG**: built-in chat over an indexed document library.

## The matrix

✅ documented · ◐ partly, or with a caveat · ✗ not offered · ? not found in the project's docs

| | Lettuce | [OpenClaw][oc] | [Hermes Agent][he] | [Open WebUI][ow] | [LibreChat][lc] | [AnythingLLM][al] | [Letta's own clients][le] |
|---|---|---|---|---|---|---|---|
| **Local only** | ✅ any OpenAI-compatible endpoint, llama.cpp, Ollama | ✅ Ollama, llama.cpp, LM Studio, vLLM providers [¹][oc-prov] | ✅ "no account, no API key"; can manage llama.cpp itself [²][he-local] | ✅ Ollama, OpenAI-compatible | ✅ Ollama, custom OpenAI-compatible endpoints | ✅ built-in LLM (desktop; Docker opt-in), Ollama, LM Studio | ◐ CLI and App Server yes; the desktop app and chat.letta.com need a Letta Cloud account [³][le-desk] |
| **Inspectable memory** | ✅ git-backed memory per agent: folder tree, `[[link]]` graph, history | ◐ `MEMORY.md` in the agent workspace, user-editable; no documented history [⁴][oc-agent] | ◐ `MEMORY.md` + `USER.md` (capped at ~2.2k / 1.4k chars), optional write approval; no documented history [⁵][he-mem] | ◐ entries in Settings; written by the model or you; no history, clear has no undo [⁶][ow-mem] | ◐ key/value entries in Settings; off until an admin enables it [⁷][lc-mem] | ◐ memory bank you can view and edit (v1.13+) [⁸][al-mem] | ✅ the same git-tracked memory (memfs) |
| **Schedules** | ✅ cron into a conversation | ✅ cron, heartbeats, hooks, webhooks | ✅ cron, delivered to any connected platform [⁹][he-cron] | ✅ Automations: schedules, webhooks [¹⁰][ow-auto] | ◐ Scheduled Chats: beta, off by default (v0.8.8+) [¹¹][lc-sched] | ◐ Scheduled Jobs: single-user mode only [¹²][al-sched] | ✅ crons and heartbeats |
| **Turns outlive the client** | ✅ the backend owns the connection; the transcript replays on return | ✅ the gateway is the long-running process; clients are channels | ✅ same, via its messaging gateway | ◐ automations and background commands do; normal chats: ? | ✅ resumable streams [¹³][lc-resume] | ? | ◐ the app-server cancels a turn when its last client disconnects; channel turns are unaffected |
| **Real execution** | ✅ in a container that mounts only the state directory: no Docker socket, not privileged; agents share it | ✅ on the host by default; Docker/Podman/SSH sandbox opt-in [¹⁴][oc-sandbox] | ✅ local, Docker, SSH, Modal, Daytona and other backends | ◐ Open Terminal / per-user sandboxed computers | ◐ self-hosted code-interpreter sandbox; persistent sessions experimental [¹⁵][lc-code] | ◐ file access to folders you grant; shell: ? [¹⁶][al-fs] | ✅ |
| **Approvals** | ✅ cards on any device, push when nobody is watching | ✅ exec approvals | ✅ dangerous-command approval | ? | ✅ per-agent "always ask" / "ask once" | ◐ email sends, scheduled-job tools | ✅ in the CLI |
| **Phone** | ✅ installable PWA, web push for done / failed / needs approval | ✅ native iOS and Android apps, plus chat apps | ◐ chat apps; mobile connector; dashboard and webapp bind to localhost | ? web UI; desktop app | ? web UI | ✅ Android app (on-device, or paired with your server); iOS: ? [¹⁷][al-mobile] | ◐ chat.letta.com (Cloud only); self-hosted: chat apps |
| **Messaging channels** | ◐ Telegram only | ✅ WhatsApp, Telegram, Signal, iMessage, Slack, Discord, Teams, Matrix, … | ✅ Telegram, Discord, Slack, WhatsApp, Signal, Matrix, email, SMS, … | ? | ? | ◐ Telegram (single-user) | ✅ Telegram, Slack, Discord, WhatsApp, Signal |
| **MCP** | ✅ one shared list, tokens kept server-side | ◐ referenced in tool policy and nodes; no client setup page found | ✅ | ✅ Streamable HTTP, admin-managed | ✅ | ✅ stdio, SSE, streamable | ✅ |
| **Multi-user** | ✗ one owner per install | ✗ "one trust boundary per gateway" [¹⁸][oc-sec] | ◐ one owner; allowed chat users | ✅ groups, permissions, SSO/LDAP | ✅ OAuth2, LDAP, email | ✅ roles (Docker edition) | ✗ |
| **Document RAG** | ✗ agents search their workspace files, no vector index | ? a "Knowledge" memory plugin | ✗ session search only | ✅ knowledge bases | ✅ RAG API (pgvector) | ✅ the core feature | ✗ |
| **License** | Apache-2.0 | MIT | MIT | Open WebUI License (BSD-3 + branding clause) [¹⁹][ow-lic] | MIT | MIT | Apache-2.0 |
| **Scale (GitHub ★)** | small; one maintainer | ~396k | ~270k | ~161k | ~48k | ~69k | — |

## Choose something else if…

- **You want the assistant in WhatsApp, iMessage, Slack or Discord.** Pick
  **OpenClaw** or **Hermes Agent**. Both treat chat apps as the main interface
  and support far more of them. Lettuce offers Telegram only.
- **Several people will share it.** Pick **Open WebUI** or **LibreChat**. Both
  have accounts, roles and SSO. Lettuce has one owner and no isolation between
  agents.
- **You mostly want to chat with a library of documents.** Pick
  **AnythingLLM**, or the knowledge bases in Open WebUI or LibreChat. Lettuce
  has no vector index.
- **You want a native phone app.** OpenClaw has iOS and Android apps, and
  AnythingLLM has an Android app. Lettuce is a PWA.
- **A Letta Cloud account is fine.** **chat.letta.com** runs the same kind of
  agent with nothing to host.
- **You want a large community and many plugins.** The difference in scale in
  the last row is real.

## Choose Lettuce if…

- **You want to watch the agent's memory change.** Lettuce shows it as a
  browsable folder and graph with git history.
- **You want a phone-first web UI where closing the tab costs nothing.** Turns
  keep running, push arrives for done, failed or needs-approval, and you
  answer approval cards from any device.
- **You want agents to have a real shell without exposing your host or your
  secrets.** See [Security](#security-for-every-row).
- **You want to delegate big jobs.** Agents can hand coding work to Codex,
  Claude Code or `pi` on another host, and each run is listed with its
  transcript.
- **You want everything local, in one Compose stack, with all state in one
  directory to back up.** That includes search (SearXNG, no API key), Gmail
  and Calendar on your own OAuth grant, and MCP.

## Security, for every row

Every agent in this table that can run a shell can do whatever that shell can.
How far you expose it matters more than which project you pick. OpenClaw runs
tools on the host unless you configure a sandbox; Hermes lets you choose local,
Docker, SSH or a remote backend. Both publish advisories on GitHub
([OpenClaw][oc-adv], [Hermes][he-adv]); read them before you expose either to
the internet.

What Lettuce does by default:

- **Agent shells run in the `app-server` container.** It mounts only the state
  directory, gets no Docker socket and is not privileged, so an agent can't
  reach the rest of the host's filesystem.
- **Secrets stay outside that container.** Google OAuth credentials, MCP tokens
  and the sign-in password hash live on volumes the agent container never
  mounts.
- **Mail has an extra guard.** Google Workspace access is set per service, and
  outgoing mail can be held to a recipient allowlist.
- **An open install has to stay local.** With `SIGNIN=none`, the app refuses to
  boot unless it is bound to loopback.

Lettuce has limits of its own:

- **Agents are not isolated from each other.** They share one container, and
  the guard on cross-agent access covers file tools, not shells.
- **The state directory is writable.** That includes everything an agent
  could rewrite there.

See [Access and sign-in](../README.md#access-and-sign-in) and the security
model in [`CONFIGURATION.md`](CONFIGURATION.md).

[oc]: https://github.com/openclaw/openclaw
[oc-prov]: https://docs.openclaw.ai/providers
[oc-agent]: https://docs.openclaw.ai/concepts/agent
[oc-sandbox]: https://docs.openclaw.ai/gateway/sandboxing
[oc-sec]: https://docs.openclaw.ai/gateway/security
[oc-adv]: https://github.com/openclaw/openclaw/security/advisories
[he]: https://github.com/NousResearch/hermes-agent
[he-local]: https://hermesagent.com/docs/user-guide/local-models
[he-mem]: https://hermesagent.com/docs/user-guide/features/memory
[he-cron]: https://hermesagent.com/docs/user-guide/features/cron
[he-adv]: https://github.com/NousResearch/hermes-agent/security/advisories
[ow]: https://github.com/open-webui/open-webui
[ow-mem]: https://docs.openwebui.com/features/chat-conversations/memory
[ow-auto]: https://docs.openwebui.com/features/chat-conversations/chat-features/automations
[ow-lic]: https://docs.openwebui.com/license
[lc]: https://github.com/LibreChat-AI/LibreChat
[lc-mem]: https://www.librechat.ai/docs/features/memory
[lc-sched]: https://www.librechat.ai/docs/features/scheduled_chats
[lc-resume]: https://www.librechat.ai/docs/features/resumable_streams
[lc-code]: https://www.librechat.ai/docs/features/code_interpreter
[al]: https://github.com/Mintplex-Labs/anything-llm
[al-mem]: https://docs.anythingllm.com/features/memories
[al-sched]: https://docs.anythingllm.com/scheduled-jobs/overview
[al-fs]: https://docs.anythingllm.com/agent/usage/file-system-agent
[al-mobile]: https://anythingllm.com/mobile
[le]: https://docs.letta.com/self-hosting
[le-desk]: https://docs.letta.com/letta-code/desktop-app
