# agent-management

## Purpose

The agents are the cast of the whole app: the operator creates one from a preset, gives it a name, a
persona and a model, decides which of the shared tool families it may touch, and then talks to it from
the conversation list. This capability is what an operator can see and do with agents from the UI and
the BFF's own routes — and, just as importantly, what is *not* promised: there is one app-server
process for everyone, so agents are not separated from each other's operator's reach, and one agent is
not walled off from another beyond upstream's in-process guard over the file tools. Per-agent tool
access is therefore availability, not isolation, and where a setting belongs is decided by the key
behind it.

## Where it lives

- `web/src/state/use-agents.ts` — `agent_list` (`{query:{limit:100}}`), `agent_retrieve`, `agent_update`,
  `create_agent` (preset plus optional model handle), `applyAgentModel`, and `AGENT_PRESETS`, which is
  upstream's own `DEFAULT_CREATE_AGENT_PERSONALITIES`.
- `web/src/components/AgentEditor.tsx` — the New agent dialog: preset picker, name, first message.
- `web/src/tabs/AgentTab.tsx` — the per-agent sections: General, Tools, Secrets, Reflection, Skills,
  Memory. Secrets is hidden when the app-server does not advertise `agent_management`.
- `web/src/components/AgentGeneralSection.tsx` — name, model, base system prompt, avatar, compaction,
  **Model call limit**, and delete.
- `bff/src/agents/tool-access.ts` + `GET|PUT /api/agents/tool-access/:agentId` — the per-agent family
  switches in `/app/data/agent-tool-access.json` (on the `bff-data` volume, out of agent shells'
  reach), only non-default entries.
- `bff/src/agents/step-limit.ts` + `GET|PUT /api/agents/step-limit/:agentId` — `/app/data/agent-step-limits.json`.
- `bff/src/agents/ancestry.ts` — the `parent:` tag chain a subagent is resolved through, and
  `/internal/agent-access/<agentId>` (loopback only) which the policy mod asks when it sees an unknown id.
- `bff/src/pi/agent-settings.ts` — the separate per-agent Remote Pi record (`{agentId: {mode, host,
  port, user, pathPrepend, command, workdir, model}}`), which deliberately carries no `enabled` field.
- `bff/src/index.ts` — the agent list flags: `GET /api/agents/flags` (pins, archive, avatars),
  `PUT /api/agents/pins/:agentId`, `PUT /api/agents/archived/:agentId` (archiving also unpins), the
  `/api/avatars` routes.
- `bff/src/session/protocol.ts` — `ALLOWED_SESSION_COMMANDS`, which is what a browser session may send
  upstream at all (`agent_create`, `create_agent`, `agent_update`, `agent_delete` are in; the
  process-level surface is not).
- `docker/compose.yml` — `LETTA_FS_SANDBOX: "0"` for `app-server`, and the `COMPOSE_PROFILES` tokens that
  decide which tool families exist.
- `.agents/skills/lettuce-per-agent-tool-access` — the three letta-code hooks that carry per-agent access.

## Upstream boundary

- Agents, their memory and their conversations are upstream's: `agent_list`, `agent_retrieve`,
  `agent_update`, `agent_delete`, `create_agent` and the preset personalities come from letta-code, and
  the web reads the preset list from the same browser-safe entry the backend seeds from, so the dialog
  cannot drift from what the server accepts. There is no `default` preset.
- Cross-agent protection over the file tools is upstream's in-process guard
  (`permissions/cross-agent-guard.ts`). It covers the file tools only; shells in the app-server container
  are unconfined, and real isolation would mean one app-server container per agent. Upstream's bubblewrap
  sandbox is deliberately off (`LETTA_FS_SANDBOX=0`) because, measured in this container, it weakened the
  container-to-host boundary in exchange for a cross-agent boundary that did not hold.
- How a blocked family is refused is upstream's mechanism, not ours: a tool's `isEnabled(ctx)` leaves it
  out of that turn's schemas, and a mod permission `deny` — which wins in every permission mode,
  Unrestricted included — refuses a `Handoff` naming a blocked worker and its follow-ups. The BFF only
  renders those mods and answers the lookups.

## Requirements

### Requirement: An agent is created from one of five upstream presets

The New agent dialog SHALL offer exactly the personalities the pinned letta-code accepts — `memo`,
`tutorial`, `blank`, `linus`, `kawaii` — and no invented `default`, so the dialog can never promise a
preset the backend would not seed.

#### Scenario: Create an agent

- **WHEN** the operator opens the New agent dialog, picks a preset, and supplies a name
- **THEN** `create_agent` is sent with that personality (and the chosen model handle if one was
  picked), and the agent appears in the list once the app-server returns its id
- **AND** the operator's own name and first message are applied after the preset seeds it, since the
  preset is what names and shapes the new agent

#### Scenario: A preset this letta-code does not know

- **WHEN** the pinned letta-code has no description for a preset the UI lists
- **THEN** the dialog shows no description rather than inventing one

### Requirement: Agents are shared, not per-user

Every session the BFF accepts SHALL see the same agents and conversations, because the deployment runs
one app-server process for everyone and the BFF does not authorize a session against an agent id.

#### Scenario: Two browsers, one install

- **WHEN** two browsers sign in with two allowlisted addresses and both list agents
- **THEN** they see the same agents, and a turn started in one reaches the other's open conversation
  view — frames are fanned out to every session subscribed to that scope, with no per-user filter
- **AND** an agent created or deleted in one disappears or appears in the other after the next list

#### Scenario: Nothing gates which agent a session names

- **WHEN** a browser sends a scoped command for any agent id
- **THEN** the command is forwarded on the strength of the session being signed in at all, not on any
  per-agent permission — the multi-user case is out of scope by decision, which is why agent-id
  filtering stays in the BFF's frame router

### Requirement: There is no isolation between agents beyond the file-tool guard

The system SHALL make no claim that one agent is separated from another: the in-process cross-agent
guard covers the file tools, shells in the app-server container are unconfined, and the operator is
told that real isolation needs one app-server per agent.

#### Scenario: Two agents share one container

- **WHEN** one agent runs a shell command that reaches another agent's workspace path
- **THEN** nothing in this deployment stops it — the filesystem sandbox is off on purpose
  (`LETTA_FS_SANDBOX=0`) and the guard applies to the file tools, not to processes

#### Scenario: The file tools respect the boundary

- **WHEN** an agent's file tool tries to read another agent's memory through the app-server's file
  protocol
- **THEN** upstream's cross-agent guard refuses it, without depending on any flag of ours

### Requirement: Agent → Tools narrows the shared tool families per agent

The Agent tab's Tools section SHALL narrow Codex workers, Claude Code workers, Google and Remote Pi
for one agent, and SHALL refuse a blocked family for that agent even in the most permissive permission
mode.

#### Scenario: Block a coding worker for one agent

- **WHEN** the operator blocks the Codex worker for one agent (`PUT /api/agents/tool-access/:agentId`)
- **THEN** a `Handoff` naming that harness, and its follow-up messages to the worker's agent id, are
  refused for that agent in every permission mode
- **AND** another agent's turn can still run the same worker

#### Scenario: Google set to read-only

- **WHEN** an agent's Google access is `read`
- **THEN** its turns are offered the read tools only — the write operations are left out of the MCP
  bridge's per-agent catalog and re-checked by the handlers themselves

#### Scenario: A blocked agent's subagent

- **WHEN** a blocked agent spawns a subagent, which has an agent id of its own and is tagged with its
  parent
- **THEN** the block still applies: the policy mod asks the BFF about the unknown id, the BFF walks the
  `parent:` chain, and a family is on only when every agent up the chain has it on, with Google keeping
  the narrowest level

### Requirement: A tool family has to exist before it can be narrowed

A family SHALL be offered in the Tools section only when its compose token and its global Settings
switch are both on, and the per-agent record SHALL be the one and only place enable-or-disable for that
agent lives.

#### Scenario: The family is not installed

- **WHEN** a family's `COMPOSE_PROFILES` token or its global Settings switch is off
- **THEN** the Tools section does not offer it at all, and the corresponding Settings and worker routes
  answer 404, rather than showing a switch that could be flipped to no effect

#### Scenario: Only non-default entries are stored

- **WHEN** the operator leaves an agent with the default access (`codex` and `claude` on, Google `full`,
  Remote Pi on)
- **THEN** nothing is stored for that agent, and a save answers with the resulting access plus whether
  the mods reloaded (`reloaded`, `unchanged`, or `failed`)
- **AND** the per-agent Remote Pi record, a different file with different keys, never grows its own
  `enabled` field — the chip box is the only writer of the access record

### Requirement: A setting lives with the key that stores it

A setting SHALL appear in the Agent tab when it is keyed by `agent_id` and in the global Settings
screen when every agent shares it, and that placement is the app's only statement of the difference.

#### Scenario: A per-agent change touches one agent

- **WHEN** the operator changes an agent's name, model, base system prompt, avatar, compaction, model
  call limit, tool access or secrets in the Agent tab
- **THEN** only that agent behaves differently afterwards, and the app-server's answer says whether the
  change is live (a mod reload pending, failed or applied)

#### Scenario: A shared change touches every agent

- **WHEN** the operator changes providers, web search, MCP servers, Google Workspace, the coding
  workers, or global skills behind the rail's Settings cell
- **THEN** every agent's behaviour changes, and no per-agent screen shows those controls again

#### Scenario: A section the app-server cannot serve

- **WHEN** the app-server does not advertise the `agent_management` capability
- **THEN** the Secrets section is not offered, instead of a form that could only fail

### Requirement: The agent list's ordering, visibility and faces are the BFF's own

Pinning, archiving and avatars SHALL be stored by the BFF on the `bff-data` volume, served in one call
so a list renders once, and SHALL survive a BFF restart.

#### Scenario: Archive an agent

- **WHEN** the operator archives an agent (`PUT /api/agents/archived/:agentId`)
- **THEN** it leaves the agent list, and archiving also unpins it, because a hidden agent has no
  business leading the list

#### Scenario: Boot with remembered faces

- **WHEN** the UI boots
- **THEN** `GET /api/agents/flags` returns the pinned list, the archived list and every agent's avatar
  choice together, so no agent renders with a default face and then swaps

#### Scenario: An agent is deleted

- **WHEN** an agent is deleted
- **THEN** its stored access, step-limit and list entries are left in place — harmless residue, like the
  pin list — rather than needing a cascade

### Requirement: A browser reaches agent management only through the command allowlist

A browser session SHALL be able to manage agents only with the command types the BFF allows, so the
agent and conversation surface is reachable from the UI while the app-server's process-level surface is
not handed out wholesale.

#### Scenario: A management command goes through

- **WHEN** the UI sends `agent_list`, `agent_retrieve`, `agent_update`, `agent_delete`, `create_agent` or
  `conversation_create`
- **THEN** the command is forwarded upstream under a BFF-allocated request id, and a refused command
  reaches the browser with its own request id so the screen can say what failed

#### Scenario: A command outside the allowlist

- **WHEN** a browser session sends a command type that is not on `ALLOWED_SESSION_COMMANDS`
- **THEN** the BFF answers `Command "<type>" is not permitted from a browser session` and nothing
  reaches the app-server

### Requirement: Auto-archive is a per-agent setting

The Agent tab's General section SHALL offer an Auto-archive group for this agent: a toggle, an
optional age in whole days (1–365) and an optional keep-open count (1–999). A number applies only
while it is filled in; both numbers empty with the toggle on SHALL block Save. The fields SHALL
stage and commit with the section's existing Save, like the Model call limit does, and an invalid
number SHALL block Save. Each agent's choice SHALL survive a BFF restart.

#### Scenario: On with both numbers, remembered

- **WHEN** the operator turns Auto-archive on, sets 10 and 20, saves, and reloads the page
- **THEN** the General section shows Auto-archive on with 10 and 20

#### Scenario: One rule alone

- **WHEN** the operator fills only "Older than (days)" and leaves "Keep open (at most)" empty
- **THEN** Save succeeds and the saved rule is the age rule alone

#### Scenario: A bad number cannot be saved

- **WHEN** the operator types 0 or a word into a filled field while the toggle is on
- **THEN** Save is blocked and the field says what a valid value looks like

#### Scenario: An empty rule set cannot be saved

- **WHEN** the toggle is on and both numbers are empty
- **THEN** Save is blocked and the form asks for one number or the toggle off

### Requirement: Old conversations are archived automatically

For each agent with Auto-archive on, the BFF SHALL sweep once after it connects and hourly after
that. The archive candidates are the agent's open conversations; when an age rule is set, only
ones whose last message is older than its days. With a keep-open rule, the sweep SHALL archive
candidates oldest-first until at most its count remain; without one, it SHALL archive every
candidate. A conversation with a response in progress SHALL never be archived.

#### Scenario: Both rules trim the excess

- **WHEN** an agent with 10 days and keep-open 5 holds 8 open conversations and 6 of them last
  heard from more than 10 days ago
- **THEN** the sweep archives the three oldest of those six and leaves five open

#### Scenario: Recent work is never touched under a combined rule

- **WHEN** an agent with both rules is over its keep-open count but the excess conversations all
  have a message from this week
- **THEN** the sweep archives nothing

#### Scenario: Count alone trims any excess

- **WHEN** an agent with keep-open 5 and no age rule holds 7 open conversations
- **THEN** the sweep archives the two oldest of them

#### Scenario: Age alone archives everything past it

- **WHEN** an agent with a 10-day rule and no keep-open rule holds three conversations that last
  heard from a month ago
- **THEN** the sweep archives those three and leaves recent ones open

#### Scenario: A responding conversation is skipped

- **WHEN** an eligible conversation has a turn in progress when the sweep runs
- **THEN** the sweep leaves it open

#### Scenario: A sweep can be run now

- **WHEN** a process on the BFF's own loopback posts to its sweep route
- **THEN** a sweep runs at once and the reply counts the agents swept and the conversations archived

### Requirement: Open lists notice an automatic archive

When the sweep archives conversations, the BFF SHALL tell the connected browser sessions, and a
list showing one of those conversations SHALL drop it without a reload. The archived conversation
itself SHALL stay readable through the existing archived view.

#### Scenario: A tab updates itself

- **WHEN** the sweep archives a conversation of the agent whose list the operator has open
- **THEN** that conversation leaves the open list without a reload
