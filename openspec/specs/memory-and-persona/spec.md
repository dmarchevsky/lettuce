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
  its editor and per-file History, the `MemFS off` tag and the `In context` tag on `is_system` entries, the
  `Run dream` and `Auto dream` actions in its pane bar and the `.pane-status` line reporting the dream run.
- `web/src/lib/memory-tree.ts` (`buildMemoryTree`, `filterMemoryPaths`, counts — the tree is derived from
  upstream's flat path list) and `web/src/lib/memory-graph.ts` (the link graph: nodes, edges, the seeded
  one-run-per-change layout).
- `web/src/components/MemoryGraph.tsx` — the graph surface; the view choice is stored per browser under
  `lettuce:memory-view`.
- `bff/src/session/protocol.ts` — the browser command allowlist entries the pane uses: `list_memory`,
  `read_memory_file`, `write_memory_file`, `delete_memory_file`, `memory_history`, `memory_file_at_ref`,
  `memory_commit_diff`. Memory contents are reached as protocol commands over the session; a dream run is
  BFF-routed because it needs the shared task-logs filesystem, not the socket.
- `bff/src/dream/` — the dream run: prompt and run-script composition (one fixed script per agent, per-run
  directories, a per-agent lock), the corpus rule, the schedule module (the per-agent dream cron task), the
  status read (task-log listing plus each run's `result.json`), and the guards. Routes:
  `POST /api/agents/:id/dream/run`, `POST /api/agents/:id/dream/schedule`, `GET /api/agents/:id/dream`.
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

### Requirement: The Memory tab can start a dream run

The Memory tab's pane bar SHALL offer `Run dream` for an agent whose memory filesystem is enabled, and
pressing it SHALL prepare one dream run through `POST /api/agents/:id/dream/run` and launch it as a
`launch_subagent` run. With memory off, or with no agent selected, the action SHALL not be offered.

#### Scenario: Pressed on an idle agent

- **WHEN** the operator presses `Run dream` and the run starts
- **THEN** the pane's status line says the dream is running, and the action is not offered again while the
  run is active

#### Scenario: Memory off

- **WHEN** the agent's memory filesystem is disabled
- **THEN** the pane bar shows no `Run dream` and the existing `MemFS off` tag stands as the reason

### Requirement: A dream run reads only its agent's own conversations

A dream run SHALL build its corpus from the agent's own exported transcripts only: the run script exports
`--source letta-code` and keeps only manifest sessions whose recorded id belongs to that agent, newest
first, up to a fixed cap. Files of any other agent MUST not enter the corpus.

#### Scenario: Two agents both have transcripts

- **WHEN** a dream run for agent A exports and filters the transcripts
- **THEN** every corpus file comes from a manifest session recorded under A's transcript directory

### Requirement: The dream agent stays hidden

The dream run SHALL create its scratch agent with `--tags role:subagent`, so upstream's own hidden rule
keeps it out of the agent list; the app SHALL not create, show or edit it.

#### Scenario: After a run finishes

- **WHEN** the operator opens the agent list after a dream run
- **THEN** no scratch agent appears in it

### Requirement: A dream run republishes the agent's memory files

A dream run SHALL write consolidated memory files into the agent's own memfs repository and commit them
with a `dream:` message, so per-file History shows and can undo the change. The run MUST not touch the
agent's persona file, and MUST not write outside the agent's memory repository and its own run directory.

#### Scenario: A completed run

- **WHEN** a dream run finishes and the operator refreshes the Memory tab
- **THEN** the rewritten files are listed, and the file's History shows the run's single `dream:` commit

#### Scenario: The persona file

- **WHEN** the published commit lands
- **THEN** `persona.md` is byte-identical to what it was before the run

### Requirement: One dream run at a time per agent

The dream run script SHALL hold a per-agent lock for its whole run, so a second run on either carrier
(manual or scheduled) exits as busy without writing memory. While a run is active,
`POST /api/agents/:id/dream/run` SHALL refuse a second run and the Memory tab's status line SHALL say a
run is already active.

#### Scenario: A second press while running

- **WHEN** a run is active and a launch is attempted again
- **THEN** the BFF refuses it and no second script starts

#### Scenario: A scheduled firing meets a manual run

- **WHEN** the scheduled task fires while a manual dream run holds the agent's lock
- **THEN** the scheduled script exits busy, writes no memory, and the agent's memory keeps the manual
  run's result only

### Requirement: Dreams can run on a schedule

The Memory tab SHALL offer `Auto dream` with the choices Off, Weekly (Monday 04:00) and Daily (04:00,
server time), for an agent whose memory filesystem is enabled. Choosing a non-Off mode SHALL keep a
recurring cron task named `Lettuce dream — <agent>` that runs the agent's dream script, in the Tasks tab
like any other task; choosing Off SHALL delete that task. A scheduled run obeys every other dream rule.

#### Scenario: Weekly chosen

- **WHEN** the operator picks Weekly in the Auto dream sheet
- **THEN** the Tasks tab lists `Lettuce dream — <agent>` with its weekly schedule, and the Memory tab's
  status area shows the schedule is on

#### Scenario: Switched back off

- **WHEN** the operator picks Off
- **THEN** the dream cron task is deleted and nothing fires on a schedule anymore

### Requirement: A dream run answers from the task-log record

`GET /api/agents/:id/dream` SHALL report the latest dream run — manual or scheduled — from the task-log
record, the per-agent lock, and the run's `result.json`. A manual run's log is the subagent transcript the
Runs pane already lists. The status line SHALL say what a completed run did and where its log opens — Runs
for a manual run, the dream task's runs for a scheduled one — and for a failed or stopped run, the reason.

#### Scenario: A finished run reports its outcome

- **WHEN** a dream run completes and the Memory tab refreshes its status
- **THEN** the line says how many conversations were read and how many memory files were committed, and
  names where the log opens

#### Scenario: A failed run

- **WHEN** the run script exits with a failure
- **THEN** the status line says the run failed and where its log is, and starting a new run is offered again

#### Scenario: A scheduled run finished overnight

- **WHEN** the operator opens the Memory tab after a scheduled dream completed
- **THEN** the status line carries its outcome and says the log is in the dream task's runs

### Requirement: Persona text reaches the compiled system prompt intact

Persona text SHALL reach the compiled system prompt verbatim. Since 0.34.104 upstream substitutes `CORE_MEMORY_VARIABLE` with a function replacer, so a `$&`-style sequence written in persona.md no longer corrupts the prompt. The app-server build the flow ships SHALL carry that substitution shape, and a persona containing `$&` SHALL compile unchanged.

#### Scenario: The shipped build substitutes through a function replacer

- **WHEN** the flow's review-instance app-server container is up
- **THEN** its installed `@letta-ai/letta-code` bundle contains the `CORE_MEMORY_VARIABLE` function-replacer substitution

#### Scenario: A persona with a literal dollar sequence compiles

- **WHEN** an agent's persona.md contains `$&` and a conversation compiles its system prompt
- **THEN** the compiled prompt shows the literal `$&` instead of substituted text

### Requirement: Memory reads arrive stamped with the date their text was edited

Since upstream 0.34.111, the Memory tool SHALL stamp what a read returns: each changed line block is
prefixed `[YYYY-MM-DD, Nd ago]`, each directory entry and the `memory_content` open tag carries a
`last_edited` attribute, and the reminder after `</memory_content>` is upstream's broadened
verification guidance. The transcript SHALL render the result as the app-server returned it; no
local code SHALL parse the stamps.

#### Scenario: A live read shows the stamps

- **WHEN** an agent reads a memory file on a turn
- **THEN** the tool result shows `[2026-12-20, 2d ago]`-style markers above changed line blocks
- **AND** directory entries and the file's `memory_content` tag carry `last_edited="…"`

#### Scenario: The reminder still follows the content

- **WHEN** a Memory file read finishes
- **THEN** the result still ends with a system reminder after `</memory_content>`
- **AND** the browser folds it into the reminder block it already folds, stamps and all
