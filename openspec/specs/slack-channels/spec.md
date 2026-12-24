# slack-channels Specification

## Purpose

Slack is the second place the app answers from: a Slack app in Socket Mode runs in the same
`channel-gateway` container as the Telegram bot, reaches the app-server over the same loopback socket, and
adds no port, tunnel or sign-in route because its connection is outbound. Three things upstream does
differently decide this capability: a Slack app represents **one agent** chosen on the account, chats are
**provisioned by the gateway** the first time someone reaches it, and it has **no pairing** at all — who may
use it is either the whole workspace or a list of Slack member ids. As with Telegram, the BFF configures it by
writing the files the gateway reads, leniently, in upstream's own shape.

## Where it lives

- `docker/compose.yml` — `channel-gateway` with `profiles: ["telegram", "slack", "whatsapp"]`: any one token
  brings up the one gateway, `--restore-enabled-channels` starts whichever channels hold an enabled account.
- `bff/src/channels/state.ts` — the per-channel directory (`channelPaths(id)` →
  `/root/.letta/channels/<id>/`) plus the Slack account's view, create and patch: `botToken`, `appToken`,
  `agentId`, `dmPolicy`, `allowedUsers`, `defaultPermissionMode` in camelCase and `transcribe_voice` /
  `mention_only_channels` in snake, which is what upstream's writer emits.
- `bff/src/channels/service.ts` — `loadChannelStatus(io, channel)`, `saveSlackAccount`, `dropRoutes`, and the
  corrupt-file refusal shared with the other channels.
- `bff/src/channels/routes.ts` — `/api/channels/:channel`, `/api/channels/:channel/account`,
  `/api/channels/:channel/routes`, each checking **that channel's** token; the pairing verbs belong to the
  channels that mint codes, which Slack is not.
- `bff/src/config.ts` — `features.slack`, and `bff/src/index.ts` passing it to the route registration and the
  `features` payload.
- Web: Settings → Slack (`web/src/components/SlackSection.tsx`), a section of its own under the rail's
  **Channels** group beside Telegram's and WhatsApp's, gated through `web/src/lib/settings-sections.ts`, plus
  the Slack half of `web/src/lib/channels.ts`.
- Upstream, read and cited only: `channels/access-control.ts` (Slack never pairs),
  `channels/registry-routes.ts` (`ensureSlackRoute`: the app's agent binding, route creation per chat),
  `channels/slack/setup.ts` (token shapes), `channels/runtime-deps.ts` (where the runtime lands).

## Upstream boundary

- Upstream owns Socket Mode, the Slack API calls, media, mentions and thread behaviour; this app only writes the
  account and reads the routes. `MessageChannel` is upstream's shared tool: `channel="slack"` + `chat_id`
  answers the routed chat on both channels, and Slack additionally accepts a proactive `target`
  (`"#general"`, `channel:…`, `user:…`).
- Upstream hard-codes that Slack does not pair (`access-control.ts`: under a pairing policy Slack is allowed,
  not paired), so no pairing UI is offered for it and nothing here can approve a Slack chat.
- The runtime packages (`@slack/bolt`, `@slack/web-api`) are not in the published image: they are
  npm-installed into the state root by `--install-channel-runtimes`, the flag the supervise wrapper already
  passes, and only for channels with an enabled account.
- A Slack turn is delivered with the account's `default_permission_mode`, which this app writes as upstream's
  own default (`unrestricted`) and does not offer in the screen.

## Requirements

### Requirement: Settings → Slack is a section of its own, under a Channels rail group

Settings SHALL offer a **Slack** section gated on the `slack` token alone, holding that channel's agent
choice, its member policy and its Chats list, and SHALL NOT repeat the channel's name in a group title: the
pane title is the channel, so the group listing its bound chats is **Chats**. `?settings=slack` SHALL open it.

#### Scenario: Both channel tokens are on

- **WHEN** the operator opens Settings on a deployment running both
- **THEN** the rail shows `CHANNELS` over **Telegram** and **Slack** as two rows, and opening one shows that
  channel's switch, settings and Chats list alone

#### Scenario: The Slack token is off

- **WHEN** `slack` is not in the deployment's profile list
- **THEN** the section appears nowhere — not in the rail, not in the chips, not as a deep link —
  `/api/channels/slack` answers 404, and a saved Slack account is left untouched on disk

#### Scenario: No Slack app is connected yet

- **WHEN** the token is on and the account file holds no Slack entry
- **THEN** the pane shows the connect form: the two token fields, the agent select, and copy naming what has
  to be enabled in the Slack app's own settings

#### Scenario: A chat is a row of its own

- **WHEN** the account has connected chats, one of them a thread
- **THEN** `Chats` lists one row per chat with the conversation it drives and a **Remove** that unbinds that
  row alone, and the thread row carries its `· thread <ts>` suffix

### Requirement: Slack rides the gateway either token creates

The `channel-gateway` service SHALL declare the `telegram`, `slack` and `whatsapp` profiles so any one token
starts the one gateway, and Slack SHALL add no listening port, no tunnel route and no second upstream
connection — Socket Mode connects outward from the container.

#### Scenario: A deployment runs Slack and no Telegram

- **WHEN** `COMPOSE_PROFILES` carries `slack` but neither `telegram` nor `whatsapp`
- **THEN** the stack comes up with one `channel-gateway` container, still joined to the app-server's network
  namespace over loopback, and nothing new is published on the host

#### Scenario: Neither token is set

- **WHEN** no channel token is in the profile list
- **THEN** Compose creates no gateway container at all, so no channel has a process to configure

### Requirement: The Slack account is written in upstream's shape and its tokens stay in the BFF

Saving a Slack app SHALL write one `channel: "slack"` entry into
`/root/.letta/channels/slack/accounts.json` in the exact key spellings upstream's own writer emits —
`botToken`, `appToken`, `agentId`, `dmPolicy`, `allowedUsers`, `defaultPermissionMode` camelCase,
`transcribe_voice` and `mention_only_channels` snake — and the API SHALL expose only the last four characters
of each token.

#### Scenario: An app is connected

- **WHEN** an app token and a bot token are saved together with an agent
- **THEN** the file holds `mode: "socket"`, the two tokens inline, the chosen `agentId`, upstream's default
  permission mode and an empty `allowedUsers`, and the response carries `••••`-tails and no token value

#### Scenario: One field is left out of an update

- **WHEN** a save names the agent and nothing else changed — the enabled switch alone, say
- **THEN** the stored tokens, the member list, every unknown field and any sibling entry survive untouched,
  because the write is a clone-and-patch of what was read (the agent is the one field a save must always
  name, since the gateway refuses every chat without it)

#### Scenario: A paste is not a Slack token

- **WHEN** a bot token does not begin `xoxb-` or an app token does not begin `xapp-`
- **THEN** the save is refused with 400 naming which one, and no file is written

#### Scenario: A state file is present but corrupt

- **WHEN** a save is attempted while `accounts.json` cannot be parsed
- **THEN** the write is refused outright, while reads still treat it as an empty store

### Requirement: A Slack app represents one agent and each chat gets its own conversation

The Slack block SHALL require the app to be told which agent it speaks for — every save names one — and a chat
that reaches an app with no agent chosen SHALL stay unprovisioned; once the gateway has an agent, the chats
upstream provisions SHALL be listed in the block with the agent and conversation they point at, and removable
from there.

#### Scenario: A save names no agent

- **WHEN** a save arrives with `agentId` absent or empty, creating or updating
- **THEN** it is refused with 400 naming the field, nothing is written, and the screen says plainly that no
  chat will be answered until an agent is chosen

#### Scenario: The first message arrives from an allowed chat

- **WHEN** someone the app allows opens a direct message or mentions it in a channel
- **THEN** upstream creates a conversation on the bound agent and a route for that chat, and the block's Chats
  list shows its id, whether it is a direct message or a channel mention, and the agent · conversation behind
  it

#### Scenario: A chat is unbound from the screen

- **WHEN** its row is removed
- **THEN** its route is gone from `routing.json` and the next message from that chat is no longer answered,
  with no gateway restart

### Requirement: Slack has no pairing gate and says who may use it instead

The Slack block SHALL offer the two policies upstream enforces — everyone in the workspace, or a listed set of
Slack member ids — and SHALL NOT offer pairing codes for Slack, because upstream lets an unlisted Slack sender
through a pairing policy instead of minting a code.

#### Scenario: Everyone in the workspace

- **WHEN** the policy is saved as open
- **THEN** `dm_policy` reads `open`, `allowedUsers` is empty, and the block states that any member of that
  workspace can start a conversation with the bound agent

#### Scenario: A member list

- **WHEN** member ids are saved with the policy set to a list
- **THEN** `dm_policy` reads `allowlist` and `allowedUsers` holds exactly those ids, and a member not on it
  gets upstream's refusal rather than the agent

#### Scenario: The pairing verbs are asked for on Slack

- **WHEN** a browser posts to the pairing routes naming `slack`
- **THEN** they answer 404 — pairing is a Telegram policy here, not a channel-wide one

### Requirement: The Slack runtime is installed by the gateway's own start

Slack support SHALL need no image change and no manual install step: the gateway's start already runs
`--install-channel-runtimes`, which npm-installs the Slack packages into
`/root/.letta/channels/slack/runtime/` on the state root when a Slack account is enabled, and the app's own
start is unchanged when no Slack account exists.

#### Scenario: An app is enabled for the first time

- **WHEN** the saved account makes `--restore-enabled-channels` start Slack for the first time
- **THEN** the packages are installed under the channel's `runtime/` directory on the state root before the
  channel starts, and a later start skips the install

#### Scenario: The install cannot reach the network

- **WHEN** the container has no outbound access at that moment
- **THEN** the gateway logs that Slack support is not installed and keeps running — the Telegram bot is
  unaffected — and the next start retries

### Requirement: A Slack approval prompt shows the tool's input

Slack's presentation SHALL show a person the input of the call they approve: an approval prompt SHALL list
the tool's input and flag how much of it is truncated (upstream #6458 — approving runs the full input), and
channel replies SHALL preserve the message's Markdown and Unicode (upstream #6460). This stack ships that
upstream rendering unchanged: the gateway formats, the BFF still only writes the account record.

#### Scenario: The prompt shows the input

- **WHEN** the operator triggers a tool approval against their Slack app
- **THEN** the prompt lists the tool's input and, when it is too long, states how many characters were
  omitted while approving runs the full input, and a reply carrying Markdown or Unicode arrives formatted
  rather than escaped
