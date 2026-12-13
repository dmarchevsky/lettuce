---
name: lettuce-channels
description: 'lettuce channel-gateway mechanics for both channels: why app-server, bff and the gateway share one network namespace (--ws-auth vs the gateway''s missing bearer), why channel_* commands are off the BFF allowlist, the opt-in `telegram`/`slack` profiles that between them create the one gateway and how to stop a running one, what Settings → Telegram and Settings → Slack write (bff/src/channels/, the files under /root/.letta/channels/<channel>/), what applies live vs via the supervise-wrapper restart, and the `letta channels` CLI fallback. Read before touching channel-gateway in docker/compose.yml, bff/src/channels/, the BFF''s profile code, Telegram pairing, or the Slack app''s agent binding.'
---

# Channels in lettuce

Two messaging channels, **one gateway container**: `channel-gateway` is created when `COMPOSE_PROFILES`
carries either `telegram` or `slack`, and it serves both. A second container would be a second writer to the
same `accounts.json`, so there is exactly one and each token decides which channel the app offers.

## Why the topology looks like this

1. The app-server **refuses a non-loopback listener without `--ws-auth`** (`app-server.ts` →
   `isUnauthenticatedNonLoopbackListener`).
2. `letta channel-gateway` **sends no bearer token** (`gateway-local.ts` calls `createAppServerClient` with no
   `authToken`).

So channels work only with the app-server on loopback, auth off: app-server, BFF and gateway share one network
namespace (`network_mode: "service:app-server"`) over `127.0.0.1:4500`. Nothing outside it can reach the
app-server — stronger than a shared token on a bridge, and no capability token at all. Hence AGENTS.md *Hard
rules* never recreate `app-server` alone: `docker compose up -d app-server` alone leaves `bff` and `channel-gateway` `Exited (1)` (UI down,
`docker ps` without `-a` shows nothing wrong).

**`channel_*` protocol commands stay unreachable.** The app-server dispatches them only when
`runtime.serviceCommandHandler` is set (`message-router.ts`), installed by `startChannelGatewaySupervisor`,
which has no production caller and talks to its child over **stdio**. Over the socket they are silently
dropped, so they are off the BFF's browser allowlist (a hang is worse than a refusal). Settings → Telegram
and Settings → Slack (`bff/src/channels/`) read and write the gateway's own **state files** over
`read_file`/`write_file`
instead — never parallel state, so the CLI and the screen see one truth.

**The gateway is opt-in: `profiles: ["telegram", "slack"]`** (off by default; it idles at ~170 MiB).
`config.features.telegram` / `.slack` gate `/api/channels/<channel>/*` (404 off, per channel) and which of the
two Settings sections is offered — a channel with no token has no section, not an empty one, and the rail's
`CHANNELS` header is dropped when neither channel is offered;
effective-enabled is token AND a configured account. Dropping a profile does
**not** stop a running gateway — stop it with `--profile telegram rm -sf channel-gateway` (likewise
`--profile slack`, on prod a step in the operator's deploy tooling). No gateway = no `MessageChannel` tool.

## The state files, and what applies when

One directory per channel under `/root/.letta/channels/<channel>/`, all JSON (`pairing.yaml` too), shapes
pinned by tests against upstream's writers (`bff/src/channels/state.ts`, and `slack.test.ts` for the Slack
entry — pinned to a file probed out of a real `letta channels configure slack` run):

| File | Holds | Read by the gateway |
|---|---|---|
| `accounts.json` | one entry per channel: `channel`, `accountId`, `enabled`, mixed camel/**snake** keys. Telegram's `token`; Slack's `botToken` + `appToken` + `agentId` (inline — compose pins `LETTA_CHANNEL_CREDENTIALS_STORE=file`) | **once, at startup** (`--restore-enabled-channels`) |
| `routing.json` | chat → agent/conversation rows, per channel dir | per inbound message (`routing.ts`) |
| `pairing.yaml` | pending codes + approved users — **Telegram only** | at the access-control check |

- Approvals, ignores and route removals are **live**. Account changes (tokens, `enabled`, the Slack app's
  agent) are applied by `docker/channel-gateway-supervise.sh` (compose's command for the container): it polls
  the checksum of every `*/accounts.json` (~5 s), TERM-restarts the gateway on change, forwards TERM/INT,
  backs off on instant child death, and adds `--install-channel-runtimes` (no manual
  `letta channels install`). It restarts for **nothing else** — a restart drops any channel-fired turn in
  flight (browser turns never; the BFF owns that connection).
- An approve also **tells the chat** (best effort; upstream never does): `notifyPairingApproved` sends one
  `sendMessage` to `api.telegram.org` with the stored token; a failure only flips `notified: false` in the
  response. Slack has nothing to notify — see below.
- Rewrite rules the tests hold: lenient parse (missing/corrupt = empty, like upstream), clone-and-patch
  (unknown fields and other channels' entries survive), exactly upstream's write shape, and no token ever
  leaves the BFF (each API shows only a token's last four). They do sit on the state root, readable by agent
  shells — the same documented reach as the `gh` login, not the google-creds treatment.
- **Upstream's CLI is the fallback** for anything the screen does not model — more than one bot, or the other
  channels (`discord`, `whatsapp`, `signal`, `custom`): `letta channels status|pair|route` inside the gateway
  edits the same files. The BFF refuses an unknown channel id outright rather than guessing at a shape it has
  never read.

## What makes Slack not Telegram

Both are the same five routes with a channel id in the path; these two facts are upstream's and are the only
reason the two panes read differently:

- **Slack has no pairing.** `channels/access-control.ts` answers `allow` for Slack under a pairing policy
  rather than minting a code, and `registry-inbound.ts` dispatches Slack before the pairing branch — so there
  is nothing pending, nothing to approve, and the BFF's pairings routes answer 404 for it. The gate that does
  exist is `dmPolicy: open | allowlist` with `allowedUsers` (plain Slack member ids, `*` as the wildcard), and
  the account must say which agent it speaks for: `registry-routes.ts` `ensureSlackRoute` refuses every chat
  until `account.agentId` is set, so a save without an agent is a 400 and an app saved without one is silent
  by design.
- **Slack's runtime is not in the image.** `--install-channel-runtimes` puts `@slack/bolt` +
  `@slack/web-api` (~123 packages, ~11 s) under `channels/slack/runtime/` the first time the gateway starts
  with an enabled Slack account. Nothing to pre-install, but that first start after enabling is slower — the
  Slack section says so.
- Slack chats appear in `routing.json` keyed by the Slack conversation id (`D…` direct, `C…` channel), one
  conversation per chat with the app's agent.

Setup: enable the profile, put the @BotFather token into Settings → Telegram —
[`docs/CONFIGURATION.md` → Telegram](../../../docs/CONFIGURATION.md#telegram) — or both Slack tokens plus an
agent ([→ Slack](../../../docs/CONFIGURATION.md#slack)), message the bot, and for Telegram approve the
pairing.
