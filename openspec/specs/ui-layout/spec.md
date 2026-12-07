# ui-layout

## Purpose

There are exactly two places a control can live, and the app says why in its layout rather than in a
help text: the **Agent** tab holds what belongs to the selected agent, and **Settings** — the pane behind
the rail's foot cell, reached on a phone from the bottom bar's last slot — holds what every agent shares,
plus this device's notifications and an About pane. Everything else is navigation: one rail on desktop
whose agent rows sit above the pane list and whose foot is Settings' door, one conversation drawer that
belongs to Chat and nothing else, and one phone bottom bar of equal slots under a header that carries the
agent's face. This capability is that geography — which surface shows what, and the protocol facts behind
the lists that live in it (archiving and renaming a conversation, pinning and archiving an agent).

## Where it lives

- `web/src/lib/tabs.ts` — the shared pane list (`Chat, Files, Tasks, Runs, Agent, Settings`),
  `runsEnabled(features)` (Runs is a pane only where a coding worker exists), and the two per-device
  layout choices `lettuce:panel-pinned` (drawer, shut by default) and `lettuce:rail-pin-expanded`
  (main rail, expanded by default).
- `web/src/lib/settings-sections.ts` — the one registry of Settings sections (`label` for the pane title,
  `short` for the phone chip and the rail row, the icon) and `visibleGroups`, so rail cell, chip and title
  cannot drift or show a section the deployment cannot configure.
- `web/src/App.tsx` — the band (agent identity `.where`, face `.where-avatar`, the clickable status light
  and the busy slot), the pane-close corner, the switcher, the borrowed-list preview, and Back handling
  (`use-back-to-close.ts`) for a secondary pane, sheet or menu.
- `web/src/components/NavRail.tsx` — the desktop column: `.rail-agent-row` per agent with its
  `.rail-agent-more` button, the pane cells above the foot, `.rail-door`/`.rail-settings-cell` as
  Settings' door, and the Settings column's own rows with `☰ Conversations` (`.rail-all`) at its foot.
- `web/src/components/Sidebar.tsx` — the conversation drawer (owner line, New, search, archive glyphs,
  the centred `.sidebar-archived` link) and `web/src/components/Switcher.tsx`, the phone's list.
- `web/src/components/BottomBar.tsx` — the phone slots and the running-count badge on Runs.
- `web/src/components/AgentMenu.tsx` (agent verbs), `web/src/components/ConversationMenu.tsx`,
  `web/src/components/AgentAvatar.tsx` + `AvatarSheet.tsx` (one face, one picker).
- `web/src/tabs/AgentTab.tsx` (the per-agent chips: General, Tools, Secrets, Reflection, Skills, Memory),
  `web/src/tabs/SettingsTab.tsx` (the shared pane), `web/src/lib/conversation-groups.ts`
  (`visibleConversations`, the client-side archived filter shared by both lists),
  `web/src/lib/title.ts` (`conversationTitle`, the client's one titling rule) and
  `web/src/state/use-agents.ts` (`renameConversation`, `autoTitleConversation`, `setArchived`).
- `bff/src/agents/id-list.ts` — the pin/archive id lists behind `GET /api/agents/flags` and
  `PUT /api/agents/{pins,archived}/:id`; `web/src/lib/agent-flags.ts` is its client.

## Upstream boundary

- A conversation's `archived` field is upstream's and native: it is written with
  `conversation_update {body:{archived}}` and read back on the conversation list. AGENTS.md records that
  the same update also carries `archived_at`; nothing in `web/` reads that timestamp.
- `conversation_list` ignores an `archived` query filter, so the list is filtered in the client; only the
  write side is native.
- The app-server never titles a conversation — there is no protocol command for it — so rename is
  `conversation_update {body:{summary}}` and the placeholder a fresh conversation shows (`summary: null`
  rendered as `Untitled`, with `titled` marking which name is real) is entirely ours.
- Pinning and archiving an **agent** are not in the protocol at all (upstream's `hidden` flag marks
  subagents and its pin list belongs to the CLI picker), which is why the BFF keeps those two lists — see
  the `agent-management` capability for what the lists promise.

## Requirements

### Requirement: The Agent tab shows what belongs to the selected agent, and nothing else

`web/src/tabs/AgentTab.tsx` SHALL offer exactly the per-agent sections — General, Tools, Secrets,
Reflection, Skills, Memory — and SHALL not offer a section whose backend capability is absent, while every
shared setting lives behind the rail's Settings cell.

#### Scenario: A per-agent form on the agent's own pane

- **WHEN** the operator opens Agent with an agent selected
- **THEN** name, model, model call limit, avatar, base system prompt, compaction, tool-access chips,
  secrets, reflection, the skills it sees and its memory are all reachable from that chip bar
- **AND** no shared setting (providers, web search, MCP, Google, workers, global skills) appears there

#### Scenario: An app-server without agent management

- **WHEN** the app-server does not advertise the `agent_management` capability
- **THEN** the Secrets chip is not rendered, rather than a form that could only fail

#### Scenario: No agent selected

- **WHEN** the Agent pane is opened with no agent
- **THEN** it says to pick one from the agent list instead of rendering empty forms

### Requirement: A setting lives with the key that stores it, and the layout states that

A control SHALL be placed by its backend key and not by taste: keyed by `agent_id` → the Agent tab; a BFF
file or an app-server-wide command → Settings; `runtime` scope → next to the conversation in the composer.

#### Scenario: A per-agent record

- **WHEN** a new setting is stored per agent (the tool-access record, the step limit, the avatar pref)
- **THEN** its control appears in the Agent tab, and Tools is a chip there rather than a pane for exactly
  this reason

#### Scenario: A whole-deployment setting

- **WHEN** a new setting is a file the BFF writes or a command the app-server answers globally
- **THEN** it appears as a section of the Settings pane, and the Agent tab carries at most a link naming
  that section

#### Scenario: Nothing in the app duplicates a section across the split

- **WHEN** the same fact could be edited from either surface
- **THEN** only one of them offers the control, since the split is the app's only statement of scope

### Requirement: The desktop rail is one column that also holds Settings' door

The rail SHALL list one face-and-name row per agent under `AGENTS` (with the collapse pin in that row's
corner), then the pane cells, then a single foot cell that is Settings' door, and the folded 56px strip
exempts the Settings column, which is a list of words.

#### Scenario: Opening Settings from the rail

- **WHEN** the operator presses the foot cell
- **THEN** Settings becomes the open pane, the foot cell is gone (it is a door, not a toggle), and the
  rail's rows are the Settings sections with Back at the head and `☰ Conversations` at the foot

#### Scenario: An agent's verbs from the rail

- **WHEN** a rail row is hovered or focused
- **THEN** its `.rail-agent-more` button appears and opens the same menu a right-click does, and the
  folded strip hides the button while right-click still works

#### Scenario: Folding the main rail

- **WHEN** the AGENTS-row pin folds the column
- **THEN** words hide, glyphs and agent faces grow to 28px on 36px rows, `title` carries each word, and
  the choice survives a reload per device

### Requirement: Settings is a pane with one navigation column, and hidden sections are hidden from every surface

Settings SHALL render as a pane (`tab === "Settings"`) rather than a modal over the pane being read, its
sections SHALL come from the one registry that feeds the rail rows and the phone chips, and a section the
deployment cannot configure SHALL be absent from both.

#### Scenario: Reaching a section on a phone

- **WHEN** the operator opens Settings from the bottom bar's last slot
- **THEN** the sections are wrapping chips with the registry's short names above the section body, and
  the open section is remembered per device

#### Scenario: A section whose token is off

- **WHEN** `/api/status` reports a feature flag off for web search, Google or a coding worker
- **THEN** that section is missing from the Settings rail and from the phone chips alike (what the flag
  means is the `feature-profiles` capability's claim, not this one)

#### Scenario: Leaving the pane

- **WHEN** the operator presses Back, Escape, or the corner close
- **THEN** they land on Chat and the rail returns to the pane list, with the conversation drawer brought
  along if it was up

### Requirement: The phone bar is panes and nothing else, with Settings last

Below 900px both desktop nav surfaces are hidden and `BottomBar` SHALL show equal slots — Chat, Files,
Tasks, Runs only where a coding worker exists, then the agent's pane, with Settings last because the rail
ends the same way — and the agent's face SHALL live in the header, not the bar.

#### Scenario: A deployment with no coding worker

- **WHEN** `/api/status` reports no `codex`, `claude` or `pi` feature
- **THEN** the bar has five slots rather than six padded with a filler verb, and the Runs pane is not
  reachable

#### Scenario: A worker running

- **WHEN** remote-pi runs are in flight
- **THEN** the Runs slot carries the running count as a badge and names it to a screen reader
  (`Runs, 2 running`)

#### Scenario: Getting the conversation list on a phone

- **WHEN** Chat is the pane being read and the operator presses Chat again
- **THEN** the switcher opens — it is the phone's conversation list — and the next press puts it away,
  with the bar left pressable under the sheet

### Requirement: One conversation drawer serves Chat, and it can borrow another agent's list

The desktop drawer SHALL hold conversations only (named by its owner row), SHALL start unpinned as a peek
that puts itself away on an outside press or a pick, and SHALL stay mounted while hidden because its
polling is what lights a responding avatar.

#### Scenario: Pinning the column

- **WHEN** the operator presses the pin in the owner row's corner
- **THEN** the drawer becomes a grid column instead of a floating peek, the choice persists per device,
  and pressing the band's agent name both hides it and gives up the pin

#### Scenario: Hovering another agent's face

- **WHEN** the pointer rests on a rail avatar while the drawer is unpinned and Chat is open
- **THEN** the same drawer shows that agent's list read-only — no archive, no rename, and a New button
  that says which agent it would create — and resting on the open agent's own avatar asks for its own list
  back with full verbs

#### Scenario: A secondary pane is open

- **WHEN** Files, Tasks, Runs or Agent is the open pane
- **THEN** the drawer is put away, and Back steps the pane back to Chat instead of leaving the app

### Requirement: A conversation's archive is native and its list is filtered client-side

Archive and unarchive SHALL be written with `conversation_update {body:{archived}}`, and because
`conversation_list` ignores an archived filter the visible list SHALL be filtered in the client, with one
exception: a conversation that is answering stays visible so the busy indicator is never hidden.

#### Scenario: Archiving a conversation

- **WHEN** the operator archives a conversation from the drawer's glyph
- **THEN** it leaves the list, says `Archived — turn on Show archived to undo.`, and the centred
  `Show archived (N)` link brings it back

#### Scenario: The archived conversation is mid-turn

- **WHEN** an archived conversation still has a turn in flight
- **THEN** `visibleConversations` keeps it in the list until the turn ends

#### Scenario: A fresh conversation has no name

- **WHEN** the server returns `summary: null` for a new conversation
- **THEN** the UI renders its own `Untitled` placeholder, marks it untitled so auto-titling can still
  claim it, and a name the operator chose is never overwritten

### Requirement: The client titles a fresh conversation once, from the first message

Because the app-server has no titling command, the client SHALL title a conversation the first time a
message is sent in one that is still untitled, SHALL not await the write, and SHALL never re-title a
conversation that already has a name.

#### Scenario: The first message names the conversation

- **WHEN** a message is sent in a conversation whose `summary` was null
- **THEN** a `conversation_update {body:{summary}}` with the derived title is fired and not awaited, so a
  failed rename cannot hold up the message

#### Scenario: A conversation the operator already named

- **WHEN** a message is sent in a conversation whose title is real (`titled`)
- **THEN** no rename is attempted, and the operator's name survives every later message

### Requirement: An agent's verbs are one menu, and the lists they write are the BFF's

One `AgentMenu` — Edit, Pin/Unpin, Archive/Unarchive, Delete — SHALL serve the rail rows, the phone
switcher and the sidebar alike; it SHALL be fixed to the viewport because those lists scroll in boxes that
clip an absolute menu, and SHALL close on Back, Escape and a press elsewhere.

#### Scenario: Archiving an agent

- **WHEN** the operator archives an agent (`PUT /api/agents/archived/:id`)
- **THEN** it disappears from the rail, the bar and the panel, while the phone switcher offers it again
  behind its archived entry — and its crons, memory and conversations carry on untouched

#### Scenario: A pinned agent leads every list

- **WHEN** `GET /api/agents/flags` returns the pin list at boot
- **THEN** `agents` is already pinned-first in every surface, so no list reorders after it renders

#### Scenario: The menu over a scrolling list

- **WHEN** the list under an open menu scrolls
- **THEN** the caller closes the menu rather than leaving a fixed panel floating away from its row
