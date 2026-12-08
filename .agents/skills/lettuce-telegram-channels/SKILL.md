---
name: lettuce-telegram-channels
description: 'lettuce Telegram/channel-gateway mechanics: why app-server, bff and the gateway share one network namespace (--ws-auth vs the gateway''s missing bearer), why channel_* commands are off the BFF allowlist, the opt-in `telegram` profile and how to stop a running gateway, what Settings → Telegram writes (bff/src/channels/, the three files under /root/.letta/channels/telegram/), what applies live vs via the supervise-wrapper restart, and the `letta channels` CLI fallback. Read before touching channel-gateway in docker/compose.yml, bff/src/channels/, the BFF''s profile code, or Telegram pairing.'
---

# Telegram channels in lettuce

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
(`bff/src/channels/`) reads and writes the gateway's own **state files** over `read_file`/`write_file`
instead — never parallel state, so the CLI and the screen see one truth.

**The gateway is opt-in: `profiles: ["telegram"]`** (off since 2026-09-28; it idles at ~170 MiB).
`config.features.telegram` gates `/api/channels/*` (404 off) and the Settings section; effective-enabled is
token AND a configured account. Dropping the profile does **not** stop a running gateway — stop it with
`--profile telegram rm -sf channel-gateway` (on prod, a step in the operator's deploy tooling). No gateway =
no `MessageChannel` tool.

## The three files, and what applies when

All under `/root/.letta/channels/telegram/`, all JSON (`pairing.yaml` too), shapes pinned by tests against
upstream's writers (`bff/src/channels/state.ts`):

| File | Holds | Read by the gateway |
|---|---|---|
| `accounts.json` | the bot: uuid, `token` (inline — compose pins `LETTA_CHANNEL_CREDENTIALS_STORE=file`), `enabled`, `dmPolicy`, mixed camel/**snake** keys (`group_mode`, `transcribe_voice`, …) | **once, at startup** (`--restore-enabled-channels`) |
| `routing.json` | chat → agent/conversation rows | per inbound message (`routing.ts`) |
| `pairing.yaml` | pending codes + approved users | at the access-control check |

- Approvals, ignores and route removals are **live**. Account changes (token, enable) are applied by
  `docker/channel-gateway-supervise.sh` (compose's command for the container): it polls the checksum of every
  `accounts.json` (~5 s), TERM-restarts the gateway on change, forwards TERM/INT, backs off on instant child
  death, and adds `--install-channel-runtimes` (no manual `letta channels install`). It restarts for
  **nothing else** — a restart drops any Telegram-fired turn in flight (browser turns never; the BFF owns
  that connection).
- An approve also **tells the chat** (best effort; upstream never does): `notifyPairingApproved` sends one
  `sendMessage` to `api.telegram.org` with the stored token; a failure only flips `notified: false` in the
  response.
- Rewrite rules the tests hold: lenient parse (missing/corrupt = empty, like upstream), clone-and-patch
  (unknown fields and other entries survive), exactly upstream's write shape, and the bot token never leaves
  the BFF (the API shows its last four). It does sit on the state root, readable by agent shells — the same
  documented reach as the `gh` login, not the google-creds treatment.
- **Upstream's CLI is the fallback**: `letta channels status|pair|route` inside the gateway edits the same
  files; the screen models one Telegram bot — slack/discord/whatsapp/signal/custom keep the CLI path.

Setup: enable the profile, put the @BotFather token into Settings → Telegram, message the bot, approve the
pairing — [`docs/CONFIGURATION.md` → Telegram](../../../docs/CONFIGURATION.md#telegram).
