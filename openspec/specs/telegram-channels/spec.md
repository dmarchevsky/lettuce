# telegram-channels

## Purpose

The app talks to the world inbound through messaging channels: a chat message becomes a turn. Today that is
Telegram, Slack and WhatsApp, and all three run in the one `channel-gateway` container. Two facts inside
letta-code shape everything here — the app-server refuses a non-loopback listener without `--ws-auth`, and
`letta channel-gateway` sends no bearer token at all — so the app-server, the BFF and the gateway share one
network namespace and speak over loopback with no capability token, and nothing outside that namespace can
reach the app-server. Because the gateway's own `channel_*` protocol commands are unreachable over the
WebSocket, the screen configures each bot by reading and writing the gateway's state files directly, the same
files the upstream CLI edits, and a small supervisor wrapper restarts the gateway when the one file it reads
only at startup changes. This capability is that topology, those per-channel directories, and which changes
apply live; what Slack does differently is `slack-channels` and what WhatsApp does differently is
`whatsapp-channels`.

## Where it lives

- `docker/compose.yml` — `app-server` `command: letta server --listen ws://127.0.0.1:4500` (loopback, no
  `--ws-auth`), `bff` and `channel-gateway` both `network_mode: "service:app-server"`, the gateway's
  `profiles: ["telegram", "slack", "whatsapp"]`, `LETTA_CHANNEL_CREDENTIALS_STORE=file`, `working_dir: /work`,
  the WhatsApp session record mounted from a sibling of the state root that the app-server does not mount, and
  the documented stop command `--profile <token> rm -sf channel-gateway`.
- `docker/channel-gateway-supervise.sh` — the container's real command: runs
  `letta channel-gateway --app-server-url ws://127.0.0.1:4500 --restore-enabled-channels
  --allow-startup-errors --install-channel-runtimes`, polls the checksum of every
  `*/accounts.json` (~5 s), TERM-restarts on change, forwards TERM/INT, backs off after an instant death.
- `bff/src/channels/state.ts` — the channel-addressed directory (`channelPaths(id)` →
  `/root/.letta/channels/<id>/`) and the per-channel account shapes: `accounts.json` / `routing.json` /
  `pairing.yaml` (JSON despite the name), `DM_POLICIES`, lenient read + clone-and-patch write, snake/camel
  canonicalisation, `tokenTail`, plus the WhatsApp session read beside the account shapes.
- `bff/src/channels/service.ts` — `loadChannelStatus`, `saveTelegramAccount`, `approvePairing`, `dropPending`,
  `dropRoutes`, `notifyPairingApproved` (Telegram's chat notice, which is the only one), and the corrupt-file
  refusal.
- `bff/src/channels/routes.ts` — `GET /api/channels/:channel`, `PUT /api/channels/:channel/account`,
  `POST /api/channels/:channel/pairings/approve`, `DELETE /api/channels/:channel/pairings`,
  `DELETE /api/channels/:channel/routes`, each gated by the token of the channel named, with pairing verbs
  offered by the channels that mint codes.
- `bff/src/session/protocol.ts` — the browser command allowlist, which deliberately omits `channel_*`.
- `bff/src/config.ts` — `features.telegram`, `features.slack` and `features.whatsapp`, the flags that decide
  whether a channel's routes and its section exist at all.
- Web: Settings → Telegram (`web/src/lib/settings-sections.ts`, `web/src/components/TelegramSection.tsx`):
  its own section under the rail's **Channels** group, gated on its own token, holding the bot account, DM
  policy, pending pairings and routes.

## Upstream boundary

- The gateway is upstream's published `letta/letta` image run as-is; our only change is the mounted
  wrapper that supervises it. Its state format is an internal, not a protocol: the BFF parses the three
  files leniently (missing or corrupt reads as an empty store), keeps unknown fields and foreign
  entries, and writes upstream's exact write shape so the CLI and the screen see one truth.
- The app-server dispatches `channel_*` commands only to a gateway that registered a
  `serviceCommandHandler` — which happens over the CLI's stdio pipe to a child gateway, never over the
  WebSocket. A `channel_*` command sent from a browser would hang rather than fail, which is why it is
  not in the allowlist.
- Upstream reads `routing.json` and `pairing.yaml` per inbound message and `accounts.json` once at
  startup; that split is the whole reason the wrapper exists, since the BFF cannot restart a container.
- Pairing itself is the operator's flow: create the bot with @BotFather, put its token in Settings,
  message the bot, then approve the pending pairing that appears there.

## Requirements

### Requirement: The app-server, the BFF and the gateway share one network namespace

The app-server SHALL listen on `ws://127.0.0.1:4500` with no `--ws-auth`, and both the BFF and the
channel gateway SHALL join its network namespace to reach it there — because the gateway sends no bearer
token and the app-server refuses an unauthenticated non-loopback listener — so no capability token
exists and nothing outside that namespace can reach the app-server.

#### Scenario: Something outside tries to reach the app-server

- **WHEN** a process that is not in the app-server's namespace attempts to connect to port 4500
- **THEN** it cannot: there is no published port and no bridge address for it, which is stronger
  isolation than a shared token would give

#### Scenario: A lifecycle command names app-server alone

- **WHEN** `app-server` is recreated on its own
- **THEN** `bff` and `channel-gateway` come up `Exited (1)` — they live in its namespace — and the whole
  UI is down while `docker ps` shows a healthy app-server, so the unscoped `up` is the operator's
  command and an agent redeploys only `--no-deps bff`

### Requirement: channel_* commands stay off the browser's allowlist

The BFF SHALL NOT admit `channel_*` commands to the app-server, and Settings → Telegram SHALL configure
the bot by editing the gateway's state files over the file commands instead.

#### Scenario: A browser asks for a channel command

- **WHEN** a browser session sends `channel_start` or `channel_stop`
- **THEN** the BFF refuses it at its allowlist rather than forwarding a command the app-server would
  parse and silently drop, leaving the request hanging

#### Scenario: Settings needs to know the bot's state

- **WHEN** the Telegram pane loads
- **THEN** it reads the three files over the same upstream file channel the Codex settings use, so there
  is no second source of truth and the `letta channels` CLI inside the gateway sees the same thing

### Requirement: Three state files, each with its own freshness

The gateway's state SHALL be exactly three JSON files under `/root/.letta/channels/telegram/` —
`accounts.json` (the bot, token inline, `enabled`, `dmPolicy`), `routing.json` (chat → agent/conversation)
and `pairing.yaml` (pending codes, approved users) — and what applies live SHALL follow how the gateway
reads each.

#### Scenario: An approval is live immediately

- **WHEN** the operator approves a pairing or removes a route in Settings
- **THEN** the next inbound message from that chat behaves differently, with no restart — those files are
  re-read per message

#### Scenario: An account change needs a restart

- **WHEN** the bot token or the account's `enabled` flag is saved
- **THEN** the change takes effect only when the supervise wrapper notices `accounts.json` changed and
  restarts the gateway, within a few seconds

#### Scenario: A state file is present but corrupt

- **WHEN** a write is attempted while one of the files cannot be parsed
- **THEN** the write is refused outright — rebuilding a torn file would destroy a stored account — while
  reads still treat it as an empty store

#### Scenario: Fields the screen does not model

- **WHEN** an account entry carries fields or sibling entries the BFF does not understand
- **THEN** they survive the rewrite untouched, and the four snake_case fields upstream writes
  (`group_mode`, `transcribe_voice`, …) are written back in upstream's shape so the two writers cannot
  disagree

### Requirement: The wrapper restarts the gateway for accounts and nothing else

The gateway container's command SHALL be a wrapper that watches the checksum of every `accounts.json`
and TERM-restarts the child only when it changes, SHALL forward TERM and INT, and SHALL pause briefly
after a child that died within ten seconds.

#### Scenario: Pairing churn does not disturb a turn

- **WHEN** pending pairings or routes change while a Telegram-fired turn is running
- **THEN** no restart happens, because the gateway already re-reads those files per message

#### Scenario: An account is edited

- **WHEN** `accounts.json` changes
- **THEN** the wrapper logs the change and restarts the gateway, accepting that any Telegram-fired turn
  in flight at that moment is dropped — the only trigger is an operator editing the bot

#### Scenario: A bot token is bad and the network is down

- **WHEN** the child exits within ten seconds of starting
- **THEN** the wrapper waits about five seconds before the next start instead of spinning, since every
  start runs an npm install check, and a stop signal during that pause ends it at once

### Requirement: The telegram token decides whether a channel exists at all

With no `telegram` token in `COMPOSE_PROFILES` the Telegram routes SHALL answer 404 and its block SHALL be
absent, and agents SHALL simply have no channel-message tool for it (the token rule itself belongs to
`feature-profiles`). The gateway container itself exists while **either** channel token is set, since one
process carries both — and with neither token there is no gateway at all.

#### Scenario: Dropping the token does not stop a running gateway

- **WHEN** the token is removed and the stack is brought up again
- **THEN** `up -d` merely stops managing the container, so it keeps running until stopped explicitly with
  `docker compose -f docker/compose.yml --profile telegram rm -sf channel-gateway`

#### Scenario: A route is asked for without the token

- **WHEN** any `/api/channels/telegram…` route is called while the token is absent
- **THEN** it answers 404 naming `COMPOSE_PROFILES`, and no state file is read or written

#### Scenario: The other channel's token is on

- **WHEN** `slack` is set and `telegram` is not
- **THEN** the gateway container still comes up, Slack's routes answer, and Telegram's still 404 — a token
  decides its own channel, not the process

### Requirement: The screen models one Telegram bot, and upstream's CLI is the fallback

Settings → Telegram SHALL manage a single Telegram bot account — its token, `enabled`, DM policy and
group/voice options — and any channel type with no section of its own SHALL keep the `letta channels` CLI path
inside the gateway container.

#### Scenario: An operator adds a second channel type

- **WHEN** someone wants Discord, Signal or a custom channel — a channel with no section of its own
- **THEN** the screen offers no form for it and the CLI inside the gateway remains the way to configure one —
  editing the same files, so nothing diverges

#### Scenario: The bot token is saved

- **WHEN** a token matching `<digits>:<secret>` is saved and later the status is read
- **THEN** the account is stored with the token inline on the state root (compose pins the credential
  store to `file`) and the API exposes only its last four characters, never the value

### Requirement: Approving a pairing tells the chat, and its failure does not undo the approval

Approving a pending pairing SHALL write the pairing first and then post a best-effort notice to that
chat naming what it connected to, and a failed notice SHALL only be reported as `notified: false`.

#### Scenario: A stranger messages the bot

- **WHEN** an unknown chat sends the bot a message under the `pairing` DM policy
- **THEN** a pending pairing appears in Settings, and nothing about that chat is routed until it is
  approved

#### Scenario: The approve succeeds but Telegram does not answer

- **WHEN** the notice POST to the Telegram API fails after the files are written
- **THEN** the pairing stays approved, the response says it was not notified, and the BFF logs the
  undelivered notice

#### Scenario: An expired or unknown code

- **WHEN** an approve or ignore arrives for a code that is not pending
- **THEN** the route answers 404 and the pending list — which never shows expired codes — is unchanged

### Requirement: The routed agent is a chat's only voice and may answer in two messages

The agent a chat is routed to SHALL answer Telegram for the whole install: acknowledge a request it has handed
off, then relay that agent's report into the same chat with `MessageChannel` using the `channel` and `chat_id`
from the inbound notification, and SHALL be able to do so after its first turn has ended.

#### Scenario: A request that belongs to a specialist

- **WHEN** the paired chat asks for something another agent does better
- **THEN** the routed agent replies once, briefly, that it is on it, dispatches the job, and sends the report as
  a **second** Telegram message when the notification arrives

#### Scenario: Nothing has come back yet

- **WHEN** the user asks again while the dispatched agent is still working
- **THEN** the routed agent says it is still running and does not invent an answer, and sends the real one when it
  lands

#### Scenario: A message the routed agent can answer itself

- **WHEN** the request needs only the routed agent's own memory and tools
- **THEN** it is answered exactly as before, in one message, with no dispatch and no change in behaviour

### Requirement: An agent that is not the routed one reaches Telegram through the routed agent

Output to Telegram SHALL stay with the routed agent: no tool that posts to Telegram from a different
agent-conversation is shipped, and the shipped instructions SHALL tell any other agent to hand its message and
its destination to the routed agent instead of calling the Bot API from a shell.

#### Scenario: A specialist has something to report

- **WHEN** an agent that is not routed to that chat needs the user to know something
- **THEN** it sends the text and where it should go to the routed agent with `SendAgentMessage`, and that agent
  posts it — no `curl` against `api.telegram.org`, no script of its own

#### Scenario: The routed agent is unknown

- **WHEN** an agent cannot tell which agent a chat is paired with
- **THEN** it asks the user rather than posting to the Bot API with a token it can read off the state root

### Requirement: The Telegram status read does not depend on upstream read capacity

Settings → Telegram answers by reading the gateway's three state files over the one upstream connection,
which the app-server will not let more than two reads occupy at once. The three reads SHALL not be
simultaneously in flight, so the pane answers from an empty store rather than failing when a read is
refused for capacity.

#### Scenario: The pane is opened while other reads are in flight

- **WHEN** the operator opens Settings → Telegram while other file reads hold the app-server's read slots
- **THEN** the pane renders its state (empty if nothing is configured) rather than an error page, because
  its three reads never need more than one slot at a time

#### Scenario: A state file is absent

- **WHEN** none of the three files exists yet, which is every install before a bot is paired
- **THEN** the pane still renders, and the write path still refuses to rebuild a file that is present but
  unparseable
