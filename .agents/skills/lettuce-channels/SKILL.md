---
name: lettuce-channels
description: 'lettuce channel-gateway mechanics for all three channels: why app-server, bff and the gateway share one network namespace (--ws-auth vs the gateway''s missing bearer), why channel_* commands are off the BFF allowlist, the opt-in `telegram`/`slack`/`whatsapp` profiles that between them create the one gateway and how to stop a running one, what Settings → Telegram, Settings → Slack and Settings → WhatsApp write (bff/src/channels/, the files under /root/.letta/channels/<channel>/), the WhatsApp device-link read (bff/src/channels/link.ts: creds.json → me.id, unpaired vs no-mount) and why its keys are a sibling of letta-home, what applies live vs via the supervise-wrapper restart, and the `letta channels` CLI fallback. Read before touching channel-gateway in docker/compose.yml, bff/src/channels/, the BFF''s profile code, Telegram or WhatsApp pairing, or the Slack app''s agent binding.'
---

# Channels in lettuce

Three messaging channels, **one gateway container**: `channel-gateway` is created when `COMPOSE_PROFILES`
carries any of `telegram`, `slack` or `whatsapp`, and it serves all of them. A second container would be a
second writer to the same `accounts.json` — and, for WhatsApp, a second holder of one session lock — so there
is exactly one and each token decides which channel the app offers.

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
dropped, so they are off the BFF's browser allowlist (a hang is worse than a refusal). Settings → Telegram,
Settings → Slack and Settings → WhatsApp (`bff/src/channels/`) read and write the gateway's own **state files**
over `read_file`/`write_file`
instead — never parallel state, so the CLI and the screen see one truth.

**The gateway is opt-in: `profiles: ["telegram", "slack", "whatsapp"]`** (off by default; it idles at ~170 MiB).
`config.features.telegram` / `.slack` / `.whatsapp` gate `/api/channels/<channel>/*` (404 off, per channel) and which
of the three Settings sections is offered — a channel with no token has no section, not an empty one, and the rail's
`CHANNELS` header is dropped when no channel is offered;
effective-enabled is token AND a configured account. Dropping a profile does
**not** stop a running gateway — stop it with `--profile telegram rm -sf channel-gateway` (likewise
`--profile slack` or `--profile whatsapp`, on prod a step in the operator's deploy tooling). No gateway = no
`MessageChannel` tool.

## The state files, and what applies when

One directory per channel under `/root/.letta/channels/<channel>/`, all JSON (`pairing.yaml` too), shapes
pinned by tests against upstream's writers (`bff/src/channels/state.ts`, and `slack.test.ts` for the Slack
entry — pinned to a file probed out of a real `letta channels configure slack` run):

| File | Holds | Read by the gateway |
|---|---|---|
| `accounts.json` | one entry per channel: `channel`, `accountId`, `enabled`, mixed camel/**snake** keys. Telegram's `token`; Slack's `botToken` + `appToken` + `agentId` (inline — compose pins `LETTA_CHANNEL_CREDENTIALS_STORE=file`) | **once, at startup** (`--restore-enabled-channels`) |
| `routing.json` | chat → agent/conversation rows, per channel dir | per inbound message (`routing.ts`) |
| `pairing.yaml` | pending codes + approved users — **Telegram and WhatsApp** | at the access-control check |

- Approvals, ignores and route removals are **live**. Account changes (tokens, `enabled`, the Slack app's
  agent) are applied by `docker/channel-gateway-supervise.sh` (compose's command for the container): it polls
  the checksum of every `*/accounts.json` (~5 s), TERM-restarts the gateway on change, forwards TERM/INT,
  backs off on instant child death, and adds `--install-channel-runtimes` (no manual
  `letta channels install`). It restarts for **nothing else** — a restart drops any channel-fired turn in
  flight (browser turns never; the BFF owns that connection).
- An approve also **tells the chat** (best effort; upstream never does): `notifyPairingApproved` sends one
  `sendMessage` to `api.telegram.org` with the stored token; a failure only flips `notified: false` in the
  response. That call is Telegram's own, so a **WhatsApp** approval skips it — there is no bot API to thank
  anyone with, and the pane never claims the chat was told. Slack has nothing to notify — see below.
- Rewrite rules the tests hold: lenient parse (missing/corrupt = empty, like upstream), clone-and-patch
  (unknown fields and other channels' entries survive), exactly upstream's write shape, and no token ever
  leaves the BFF (each API shows only a token's last four). They do sit on the state root, readable by agent
  shells — the same documented reach as the `gh` login, not the google-creds treatment.
- **Upstream's CLI is the fallback** for anything the screen does not model — more than one bot, or the other
  channels (`discord`, `signal`, `custom`): `letta channels status|pair|route` inside the gateway
  edits the same files. The BFF refuses an unknown channel id outright rather than guessing at a shape it has
  never read.

## What makes WhatsApp not a token channel

WhatsApp has no token. Its credential is **a linked second device of the operator's own WhatsApp account**,
written to disk by the client library (`Baileys`, installed by `--install-channel-runtimes`, ~92 packages and
~60 MB once). Three things follow, and each one is a decision rather than plumbing:

- **The QR is the gateway's, never the BFF's.** While an account is unlinked, upstream's session prints a fresh
  pairing QR to the gateway's stdout about every 20 s (`channels/whatsapp/session.ts`). The BFF does not scrape
  it, copy it to a file or poll for it: a scannable rotating credential in a file would need a mount, a TTL and
  a poller to buy back an act that happens once per install. So Settings → WhatsApp names the command instead
  (`docker compose -f docker/compose.yml logs -f channel-gateway`) and reports the **result** of the scan.
- **The link is a file read.** `bff/src/channels/link.ts` reads `<auth-dir>/<accountId>/creds.json` and returns
  `{ linked, meId }` — `me.id` and nothing else, never listed, never logged (the file *is* a person's identity).
  The discriminator is honest because `me.id` is what baileys itself branches on (`if (!creds.me)` → register).
  Its limit is stated in the UI wording: a file says *linked on this machine*, never *connected*; a phone that
  unlinks the device leaves the record behind until the next connect attempt.
- **`unpaired` and `no-mount` are different answers.** `linked: false` alone would send the operator to scan a QR
  that nothing can see. The read asks `mounted()` first: no mount (compose did not carry the `whatsapp-auth`
  volume) is `linkReason: "no-mount"` and says so plainly, while `"unpaired"` is the invitation to scan. A pane
  whose only job is to report a state never turns a missing mount into a 500.
- **The auth directory is a sibling of `letta-home`, not inside it.** Baileys' default path
  (`channels/whatsapp/auth/`) sits on the `letta-home` bind, which `app-server` mounts rw as uid 0 — so agent
  shells would copy a live session. Instead `${LETTA_STATE_DIR}/whatsapp-auth` is rw in `channel-gateway`, `:ro`
  in `bff` at `/var/lettuce/channel-state/whatsapp-auth`, and mounted nowhere the app-server reaches. Costs:
  **no unlink verb** (the BFF cannot delete what it can only read; the docs' answer is `rm -rf` of that one
  directory), and `letta-home/channels/whatsapp/auth/` appears as an empty root-owned directory — Docker
  creates the mount point inside the parent bind (probed: a nested `-v B:/root/.letta/channels/whatsapp/auth`
  over `-v A:/root/.letta` leaves `A/channels/whatsapp/auth`), and nothing ever writes keys there.
- **Pairing is a *set* of channels, not "Telegram only".** `bff/src/channels/routes.ts` used to answer every
  non-Telegram channel with one sentence; it now asks which channels **mint codes** (`telegram`, `whatsapp`) and
  keeps Slack's own refusal wording. Approving a WhatsApp pairing writes the route the way `completePairing`
  does and skips the Telegram notice above.
- **Pairing applies to your own number.** `registry-inbound.ts` routes a WhatsApp message straight through only
  for a channel chat or a non-pairing `dmPolicy`; everything else falls to the pairing branch, and nothing
  exempts a self-chat message. The self-chat filter is one layer earlier in the adapter (`fromMe &&
  !(selfChatMode && selfChat)` → drop), so in self-chat the only inbound that ever reaches pairing **is your
  own**. Allowlist matching is `whatsappAllowedUsersIncludes` — numbers or full JIDs, `*` as the wildcard.
- **Its write shape is mixed like Slack's, with one trap:** camel for `dmPolicy`/`allowedUsers`/`agentId`/
  `selfChatMode`, snake for `group_mode`, `allowed_groups`, `mention_patterns`, `transcribe_voice`,
  `download_media` and the three `attachment_*` lists — and `selfChatMode` is **always** written, because
  upstream's own guard is `"selfChatMode" in account`. `bff/src/channels/state.test.ts` pins the key set against
  a real `letta channels configure whatsapp` record.

Saving a WhatsApp account restarts the gateway like any account save (the wrapper fingerprints every
`*/accounts.json`), so a WhatsApp-fired turn in flight is dropped — the accepted Telegram trade-off, paid more
often during setup. The library's pinned line is upstream's plugin metadata (a newer fixed line is a
`LETTA_CODE_VERSION` bump, not a change here), which is why self-chat is the default and the pane says the API
is unofficial.

**A fourth channel is a list, not a file**: `CHANNEL_IDS` and the account guards (`bff/src/channels/state.ts`),
the pairing set in `routes.ts`, `features` (`bff/src/config.ts` → `bff/src/index.ts`), `web/src/lib/features.ts`
and `settings-sections.ts`, the compose `profiles` line, then the two checks that show a section at all —
`scripts/design-catalog.ts` (scene + fixture) and `scripts/ui-check.ts` (rail row, phone chip, pane copy, deep
link). A channel missing from those last two is a section nobody draws and nothing opens.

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
pairing. WhatsApp is the odd one: save the account first, then scan the QR the gateway log prints
([→ WhatsApp](../../../docs/CONFIGURATION.md#whatsapp)).
