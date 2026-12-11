# memory-and-persona

## Purpose

An agent's own mind is a directory of markdown the operator can read and edit, and the single most common
confusion in this app is that two different things are called "the system prompt". One is a letta-code
**managed preset** — Agent → General shows it, an agent tool cannot write it, and editing it opts the agent
out of every future refresh. The other is what an agent actually rewrites about itself: its **persona** file
inside its memfs memory, which is what the Memory tab shows and what "it updated its system prompt but the UI
still shows the old one" is about. Behind both sits the durable fact: conversations and agent memory are
memfs git repositories under `$LETTA_STATE_DIR/letta-data`, and their commit history is the only record of
what an agent has learned — which is why a backup is a `tar` and why the migration script copies and
verifies and never deletes.

## Where it lives

- `web/src/tabs/MemoryTab.tsx` — the Memory section of the Agent tab: one `list_memory`
  (`{agent_id, include_references: true}`) listing, the tree view and the graph view, the file sheet with
  its editor and per-file History, the `MemFS off` tag and the `In context` tag on `is_system` entries.
- `web/src/lib/memory-tree.ts` (`buildMemoryTree`, `filterMemoryPaths`, counts — the tree is derived from
  upstream's flat path list) and `web/src/lib/memory-graph.ts` (the link graph: nodes, edges, the seeded
  one-run-per-change layout).
- `web/src/components/MemoryGraph.tsx` — the graph surface; the view choice is stored per browser under
  `lettuce:memory-view`.
- `bff/src/session/protocol.ts` — the browser command allowlist entries the pane uses: `list_memory`,
  `read_memory_file`, `write_memory_file`, `delete_memory_file`, `memory_history`, `memory_file_at_ref`,
  `memory_commit_diff`. Memory is reached as protocol commands over the session, not as a BFF route.
- `web/src/components/AgentGeneralSection.tsx` — the managed base system prompt field (`agent_update`
  `{body:{name, system}}`), the note that editing marks the agent `custom`, and the pointer at the persona
  file in the Memory tab.
- `docker/compose.yml` — `${LETTA_STATE_DIR:-../..}/letta-data:/data`, i.e. the memfs repos at
  `$LETTA_STATE_DIR/letta-data/local-backend/memfs/<agent-id>/memory` on the host.
- `scripts/migrate-volumes-to-host.sh` (`bun run migrate-state`) — counts files in a container and runs
  `git rev-parse` / `git log` on every `memfs/*/memory` repo to prove the copy is still valid git; prints
  the removal command and deletes nothing (the promises are `state-and-deployment`'s).

## Upstream boundary

- `agent.system` is a letta-code-managed preset tracked as `systemPromptPreset` / `systemPromptHash` /
  `systemPromptVersion`; on a version bump upstream overwrites it while the stored hash still matches, and
  an edit flips the agent to `custom` and ends those refreshes. No agent tool writes the field, so nothing
  in this app does either beyond the General form's ordinary `agent_update`.
- What an agent changes about itself is its persona file inside its memfs —
  `system/persona.md` in the memory tree, or `persona.md` at the memory root for agents created on
  letta-code 0.33.3 or later (the flat layout is detected by its root `MEMORY.md` index) — composed into
  context every turn when the agent's memory is memfs. The Memory tab surfaces that; Agent → General does
  not.
- The `[[wiki link]]` grammar is upstream's, resolved server-side with the `references[]` of
  `list_memory` when the request asks for them: aliases and `.md` inference are applied, a link whose
  target does not exist is **dropped**, and references are extracted after frontmatter is stripped. The SPA
  deliberately keeps no second parser, so this app can never show a broken link and never disagrees about
  which links exist.
- No toolset can write memory: upstream's `memory` / `memory_apply_patch` tools are in no toolset, and what
  exists is the read-only `Memory` discovery tool for memfs-v2 agents. Agents write memory with ordinary
  file tools on their own memory directory (which passes the cross-agent guard for their own memory), and
  the `letta memory` CLI has status/diff/backup/export/pull but **no write verb** — so the browser's
  `write_memory_file` and the agent's own file tools are the only two write paths an operator will find.
- The memfs layout, its git hooks and its history are upstream's format. This repo only decides where the
  directory is mounted and what is allowed to read or write it.

## Requirements

### Requirement: There are two system prompts, and only one of them is an agent's own

Agent → General SHALL edit the managed base system prompt with `agent_update {body:{name, system}}` and say
in the same field that editing marks the agent `custom` and stops upstream's refreshes, and SHALL point at
the Memory tab as where the agent's own instructions live.

#### Scenario: Asked to change its system prompt

- **WHEN** the operator asks the agent to update its own system prompt and then opens Agent → General
- **THEN** that field is unchanged and the agent's memory holds the edit — both statements are about
  different fields, and the form says so beside the textarea

#### Scenario: Editing the managed preset by hand

- **WHEN** the operator edits the base system prompt textarea and saves
- **THEN** the write goes as an ordinary `agent_update`, and the field's own note is that the agent is now
  `custom` and will not receive the managed refresh on the next upgrade

#### Scenario: Nothing in the UI offers to write the managed preset for an agent

- **WHEN** an agent tries to change that field from inside a turn
- **THEN** no tool it can call writes it — the only write path is the General form's Save

### Requirement: The Memory pane is a section of the Agent tab, and one listing feeds both its views

The Memory section SHALL render the selected agent's memory from one `list_memory` request with
`include_references: true`, SHALL offer a folder tree and a link graph from that same answer, SHALL remember
which view a browser opened last, and SHALL reload when a `memory_updated` frame arrives.

#### Scenario: The tree is derived, not asked for

- **WHEN** the listing returns a flat list of relative paths
- **THEN** folders are built client-side, folders-first and alphabetical with the top level collapsed, and
  the operator's open folders survive a reload triggered by the agent writing a file

#### Scenario: Memory changes while the pane is open

- **WHEN** the agent writes a memory file and the app-server pushes `memory_updated`
- **THEN** the pane re-requests and shows the new content without a manual refresh

#### Scenario: An agent whose memory backend is off

- **WHEN** `list_memory` answers `memfs_enabled: false`
- **THEN** the pane tags `MemFS off` rather than showing an empty tree that reads as an agent with no
  memory

#### Scenario: No agent selected

- **WHEN** the section is reached with no agent
- **THEN** it names that no agent is selected instead of listing another agent's memory

### Requirement: A memory file is edited in the browser with the native verbs, and its git history is readable

The pane SHALL save an edited file with `write_memory_file {agent_id, path, content}`, SHALL refuse to
report a silent failure as a save, SHALL warn on an entry the listing marks `is_system`, and SHALL offer the
file's commit history from `memory_history`.

#### Scenario: Saving an edit

- **WHEN** the operator edits a file in the sheet and presses Save
- **THEN** the write is sent for that agent and path, and a `success: false` answer is a toast naming the
  file rather than the sheet closing quietly

#### Scenario: A file upstream marks in-context

- **WHEN** an entry arrives with `is_system`
- **THEN** its row carries the `In context` tag and its editor opens with `System file — edit with care.`,
  because that is the block composed into every turn

#### Scenario: Reading who changed what

- **WHEN** the operator presses History in the file sheet
- **THEN** the last commits for that file are listed with date, short sha and message from the memfs git
  repository, and a failed read is an error with Try again inside the sheet, not a transient toast

### Requirement: The graph shows upstream's resolved links and nothing else

The graph SHALL be a re-shape of the `references[]` the listing already returned — no second link parser in
the SPA — SHALL omit files with no links by default while counting them, and SHALL lay the picture out once
from a seeded start so the same memory draws the same graph on every open.

#### Scenario: A link to a file that does not exist

- **WHEN** a memory body contains a `[[wiki link]]` whose target is gone
- **THEN** no edge appears — upstream drops the unresolved target — and the pane says so where the missing
  edge would have been, rather than inventing a dangling node

#### Scenario: Files nobody links to

- **WHEN** the graph is opened and some files have no links in either direction
- **THEN** they are off the picture, the bar counts them, and a switch puts them on

#### Scenario: The same memory, opened twice

- **WHEN** nothing about the file set changed between two opens
- **THEN** the layout is identical, and a change to the file set is what triggers a new layout run

### Requirement: Memory is a git repository under the state root, and that history is the only provenance

Each agent's memory SHALL live at
`$LETTA_STATE_DIR/letta-data/local-backend/memfs/<agent-id>/memory` as a git repository, mounted into the
app-server at `/data`, so the commit history is the record of what the agent learned and one `tar` of the
state root is the backup.

#### Scenario: Proving a copy kept the history

- **WHEN** `bun run migrate-state` finishes copying an older install's memory into the state tree
- **THEN** it has counted files in a container and run `git rev-parse` / `git log` on every
  `memfs/*/memory` repository — an initialised repo with no commits is reported as empty, not broken — and
  it has deleted nothing

#### Scenario: Memory survives a recreate

- **WHEN** `app-server` is recreated or the whole stack is brought up again
- **THEN** every agent's memory tree and its git history are exactly where they were, because they are a
  bind mount under `LETTA_STATE_DIR` and not container-layer storage

#### Scenario: An agent's own history is the audit trail

- **WHEN** the operator wants to know when an agent decided something
- **THEN** the file's History in the Memory pane and `git log` in that directory on the host both read the
  same repository, and no other store holds a copy

### Requirement: The agent writes its own memory with file tools, not a memory tool

An agent SHALL change its memory by editing files in its own memory directory, and this app SHALL offer no
narrower write: the browser reaches memory only through the allowlisted memory commands
(`list_memory`, `read_memory_file`, `write_memory_file`, `delete_memory_file`, and the three history
commands), and an agent that looks for a dedicated memory-write tool or a `letta memory` write verb will
find neither.

#### Scenario: An agent goes looking for a memory API

- **WHEN** an agent runs `letta memory` inside its container expecting to write
- **THEN** it finds status/diff/backup/export/pull and no write verb, and the working path is the ordinary
  file tools on its memory directory

#### Scenario: A memory write from the browser names its agent

- **WHEN** the SPA writes or reads memory
- **THEN** the command carries `agent_id` and a path inside that agent's memory tree, and a command the
  BFF's browser allowlist does not admit is refused before it reaches the app-server

### Requirement: A memory row's size always reads as a size

The Memory listing SHALL render a size only when the listing carried a usable one: a row whose entry
has no `size` shows no size at all rather than `NaNk chars`. Upstream always sends `size` today, so
this is a guard on a frame the client reads untyped, not a fix for a reachable bug.

#### Scenario: A size is missing

- **WHEN** a listed memory entry carries no usable `size`
- **THEN** its row renders the name and description with no size text

#### Scenario: A size is present

- **WHEN** an entry reports a text length or an image's bytes
- **THEN** the row reads `343 chars`, `1.2k chars` or the byte form, as it does today
