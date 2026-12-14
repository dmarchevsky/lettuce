# whatsapp-channels Specification

## Purpose

WhatsApp is a third place the app answers from, and the only one that connects as a *person*: a linked device
of an ordinary WhatsApp account, driven by upstream's multi-device client inside the same `channel-gateway`
container the other channels share. It adds no bot token, no cloud API and no inbound port, and it needs no
tunnel change. Two things upstream does differently decide this capability. **Pairing is a rotating QR that
only the gateway process holds**, so linking is an act at the terminal, while the fact of whether a device is
linked *is* on disk and can be shown. And **the credential is the operator's own identity**, not a bot token,
so the session record is kept off the tree agent shells can read. As with the other channels, the BFF
configures it by writing the files the gateway reads, leniently, in upstream's own shape.

## Where it lives

- `docker/compose.yml` — `channel-gateway` with `profiles: ["telegram", "slack", "whatsapp"]` (any one brings
  up the one gateway), and the session record's bind:
  `${LETTA_STATE_DIR}/whatsapp-auth` mounted read-write at the auth path in `channel-gateway` and read-only in
  `bff`, and mounted nowhere the app-server can see.
- `bff/src/channels/state.ts` — the WhatsApp account record beside Slack's: `agentId`, `selfChatMode` in
  camelCase, `group_mode`, `allowed_groups`, `mention_patterns`, `transcribe_voice`, `download_media` and the
  `attachment_*` lists in snake, which is what upstream's writer emits; plus `whatsappAuthDir` and the link
  read of `creds.json`'s `me`.
- `bff/src/channels/service.ts` — `saveWhatsAppAccount` and the link state beside `loadChannelStatus`; the
  shared pairing approve/ignore, whose chat notice stays Telegram-only.
- `bff/src/channels/routes.ts` — the same `/api/channels/:channel` family answering `whatsapp`, including its
  pairing verbs, each route checking the token of the channel named.
- `bff/src/config.ts` — `features.whatsapp`, and `bff/src/index.ts` passing it to the registration and the
  `features` payload.
- Web: Settings → WhatsApp (`web/src/components/WhatsAppSection.tsx`), a section of its own under the rail's
  **Channels** group beside Telegram's and Slack's, gated through `web/src/lib/settings-sections.ts`, plus the
  WhatsApp half of `web/src/lib/channels.ts`; its specimen lives in the generated half of
  `web/design-system/catalog.html`, and `scripts/ui-check.ts` asserts its row, its pane and its copy.
- Upstream, read and cited only: `channels/whatsapp/session.ts` (the QR, its terminal rendering, the session
  lock, the auth dir), `channels/whatsapp/state.ts` (the in-process connection map), `channels/whatsapp/adapter.ts`
  (self-chat filtering, the connection line it prints), `channels/whatsapp/setup.ts` (the record the wizard
  writes, the "I understand" guard), `channels/registry-inbound.ts` and `registry-routes.ts` (where WhatsApp
  pairs and where it needs an agent), `channels/whatsapp/jid.ts` (allowlist matching).

## Requirements

### Requirement: WhatsApp links a device on the gateway the channels already share

WhatsApp SHALL run in the one `channel-gateway` container the other channels use, declared as a Compose
profile on that service, and SHALL require no inbound port, no tunnel change and no bot token: an outbound
multi-device connection is all it makes.

#### Scenario: Any channel token brings up the one gateway

- **WHEN** the profile list contains `whatsapp` and neither `telegram` nor `slack`
- **THEN** Compose creates the same `channel-gateway` service, it starts WhatsApp because its account is
  enabled, and no port is published for it

#### Scenario: Two gateways must not share one session

- **WHEN** a second process tries to start the same WhatsApp account while another holds it
- **THEN** upstream refuses it — the session lock lives inside the account's own auth directory — which is
  why one gateway is the only supported shape

### Requirement: Pairing is a terminal act and the screen reports the link state

Linking a device SHALL happen at the host terminal, where upstream prints the pairing QR and a fresh one
about every 20 seconds while unlinked, and the app SHALL report the outcome from the session record instead
of showing a QR: an unlinked account says so and names the command, and a linked one names the identity it
is linked as.

#### Scenario: An account with no device linked

- **WHEN** a WhatsApp account is saved and enabled and no session record exists on this machine
- **THEN** the section says it is not linked, and shows the command that shows the QR in the gateway's log
  rather than a QR of its own

#### Scenario: The operator scans the QR

- **WHEN** the session record appears in the auth directory after a scan
- **THEN** the section reads it and says the account is linked as that identity, and a gateway restart does not
  ask for a scan again

#### Scenario: The screen never claims a live connection

- **WHEN** the section shows a linked identity
- **THEN** it says this is a device linked on this machine and not a liveness probe, because nothing the BFF
  can read says whether the socket is up right now

### Requirement: The device-link record is out of reach of agent shells

The WhatsApp session record SHALL live in a directory of the state root that the app-server does not mount,
so that agent shells cannot read a linked account's keys, and the BFF SHALL hold it read-only and expose only
the linked identity.

#### Scenario: The discriminating read

- **WHEN** a file is placed in the session-record directory of the state root
- **THEN** the BFF container sees it and the app-server container does not see it at the channel's auth path

#### Scenario: What the API returns

- **WHEN** the status of a linked account is read
- **THEN** the response carries the linked id and nothing else from the record — no key material, no file
  listing

### Requirement: Self-chat is the default and speaking as the operator's number is an explicit act

A new WhatsApp account SHALL default to self-chat, in which only the operator's own Message Yourself chat
routes, and switching it to send as the operator's number SHALL require an explicit confirmation in the same
save.

#### Scenario: Create with no mode chosen

- **WHEN** an account is created without naming a mode
- **THEN** it is stored self-chat, and the section says plainly what the other mode means

#### Scenario: Turn self-chat off

- **WHEN** a save asks to send as the operator's number without the confirmation
- **THEN** the save is refused, and with it the section states that replies leave as the operator's own messages

### Requirement: The three DM policies gate WhatsApp, the operator's own number included

WhatsApp SHALL offer upstream's `pairing`, `allowlist` and `open` direct-chat policies, and its pending
pairings SHALL be approved and ignored from the app the way Telegram's are, without the Telegram-only notice
that approving a Telegram pairing posts.

#### Scenario: Your own number is still a stranger at first

- **WHEN** the policy is `pairing` and the operator messages the linked number — including messaging
  themselves in self-chat mode
- **THEN** upstream mints a pairing code into that chat, nothing routes until it is approved, and approving it
  writes the route and no API notice

#### Scenario: An allowlist of numbers

- **WHEN** the policy is `allowlist` with a list of phone numbers or JIDs
- **THEN** they are stored on the account as upstream reads them, and matching is upstream's

#### Scenario: An open account that is not self-chat

- **WHEN** the policy is `open` and self-chat is off
- **THEN** the section says anyone who can message that number can start a turn that answers as the operator

### Requirement: A WhatsApp account names the agent it speaks for before anything routes

Saving a WhatsApp account SHALL require an agent, because upstream answers nothing until the account has one,
and the id SHALL be validated as a shape only so a stale binding stays visible instead of silently cleared.

#### Scenario: A save with no agent

- **WHEN** a create arrives without an agent
- **THEN** the route answers 400 and nothing is written

#### Scenario: The bound agent is gone

- **WHEN** the stored agent id is no longer an agent on this server
- **THEN** the section shows the id as stale rather than resetting it, and the account keeps answering upstream's
  "not connected to an agent" refusal until one is chosen

### Requirement: Settings → WhatsApp is a section of its own, under the Channels rail group

WhatsApp SHALL be a Settings section with its own compose token, filed under the rail's **Channels** group
beside Telegram and Slack, and its pane SHALL be titled **WhatsApp** — the same shape the other two channels
already have, so a fourth channel is another row rather than a new pane shape.

#### Scenario: The rail shows the channels it runs

- **WHEN** the profile list carries `whatsapp` and no other channel token
- **THEN** the rail and the phone's chips show one **WhatsApp** row under the **Channels** heading, and neither
  Telegram nor Slack appears anywhere

#### Scenario: The pane names its own channel

- **WHEN** the section is opened
- **THEN** the pane title is **WhatsApp**, its first line says what the account is running with, and no group
  inside it repeats the channel's name

### Requirement: The whatsapp token decides whether the channel exists at all

The `whatsapp` Compose token SHALL decide whether the WhatsApp routes answer and the section is offered, and a
deployment without it SHALL 404 every WhatsApp route while leaving the other channels' routes alone.

#### Scenario: Token on, no account yet

- **WHEN** the token is on and no WhatsApp account exists
- **THEN** the status answers with no account and the section offers to connect one

#### Scenario: Token off

- **WHEN** the token is absent and a browser asks for the WhatsApp status
- **THEN** it answers 404 `… is off: COMPOSE_PROFILES` and the WhatsApp row is absent from the rail, the
  section list and the phone's chips

### Requirement: The WhatsApp account record is upstream's write shape

The WhatsApp account SHALL be written the way upstream's own wizard writes it — the camelCase fields and the
snake_case channel-config fields in exactly their spellings — read as leniently as the other channels, and
rewritten without losing unknown fields or foreign entries.

#### Scenario: A created account

- **WHEN** an account is created through the app
- **THEN** its record carries `channel`, `accountId`, `enabled`, `dmPolicy`, `allowedUsers`, `agentId`,
  `selfChatMode`, `createdAt`, `updatedAt` and `group_mode`, `allowed_groups`, `mention_patterns`,
  `transcribe_voice`, `download_media` and the `attachment_*` lists in snake_case, and no config-surface
  snake twin of a camelCase field

#### Scenario: A record upstream wrote

- **WHEN** the file holds an entry with fields this app never writes, or a non-WhatsApp entry
- **THEN** both survive a save untouched and only the WhatsApp entry is read as ours

### Requirement: WhatsApp support installs itself on the gateway's own start

The multi-device runtime SHALL be installed by the gateway's own start for an enabled account, as for the
other channels, with no image change from this flow and no cost on a boot that has no WhatsApp account.

#### Scenario: The first start with an enabled account

- **WHEN** the gateway starts with a WhatsApp account enabled and no runtime installed
- **THEN** the runtime appears under the channel's own runtime directory and the QR follows in the same log

#### Scenario: The install cannot reach the network

- **WHEN** the install fails
- **THEN** upstream reports the missing support and the rest of the gateway keeps running, so a failed
  WhatsApp install is a quiet WhatsApp and not a dead Telegram
