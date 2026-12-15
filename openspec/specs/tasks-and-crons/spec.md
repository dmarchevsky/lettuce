# tasks-and-crons

## Purpose

Scheduled and background work is the part of this app that runs when nobody is looking, so most of its
promises are about keeping that work alive and legible. Nothing is scheduled by the BFF: the app-server's
cron scheduler and Telegram adapters are its own process services and they boot only when a client has
attached to it, which is what the BFF's one permanent connection does at its own boot — without that, a
"brief me at 7" would simply never fire. On top of that, the Tasks tab is the operator's surface for
scheduled work (protocol cron tasks aimed at a conversation, plus the read-only Unix cron jobs an agent
installs for itself), the Runs tab is the surface for worker runs, and the durable record of a background
run is a file on the host rather than process memory — so history is still readable after the process that
wrote it is gone.

## Where it lives

- `bff/src/index.ts` — the upstream connection opened at boot before any browser exists (the attach that
  starts the app-server's process services), and `GET /api/system-cron` (every agent's Unix jobs plus the
  container's `TZ`), which answers only while the app-server is connected.
- `bff/src/system-cron.ts` — `SYSTEM_CRON_DIR` (`/root/.letta/system-cron`, the saved file is the job),
  `LIVE_CRON_DIR` (`/etc/cron.d`, whose copy only says whether cron runs that version now),
  `parseCronFile` (`# agent:` / `# description:` headers, five-field or `@daily` schedules),
  `listSystemCron`, and `withTopLevelOwners` (a subagent's job is attributed to the top of its `parent:`
  chain).
- `bff/src/runs/task-logs.ts` — the Runs pane's file-backed list: `TASK_LOG_ROOT_DEFAULT`
  (`/var/lettuce/task-logs`), the `letta-background-XXXXXX` run-directory grammar, `DEFAULT_RETENTION_DAYS`
  14, bounded head/tail reads (a run's event log may reach 256 MiB) and the retention prune.
- `bff/src/runs/task-routes.ts` — `GET /api/task-runs` and `GET /api/task-runs/:taskId/events`, with no
  readiness gate on purpose: these files outlive the app-server process.
- `bff/src/push/turn-watcher.ts` — `TurnOutcomeWatcher`, the settle behind a background turn's push. The
  obligation is `conversation-transcript`'s; only who drives it is this capability's.
- `bff/src/runs/attribution.ts` — `agentIdFromCwd` (a run's owner is the workspace it ran in),
  `splitRunsByAgent` and the `other` count behind "N other runs".
- `bff/src/push/turn-watcher.ts` — `TurnOutcomeWatcher`: `SETTLE_MS` 5 s, `MAX_HOLD_MS` 30 min, the
  watched-scope suppression, and the failure body's 120-character excerpt.
- `docker/compose.yml` — `app-server` `working_dir: /work` and `TMPDIR: /var/lettuce/task-logs`;
  `channel-gateway` `working_dir: /work`; `TZ: ${TZ:-America/Los_Angeles}` on every service; the BFF's
  `TASK_LOG_DIR` and `TASK_LOG_RETENTION_DAYS`, and the same `task-logs` host directory mounted into both
  containers at one absolute path.
- Web: `web/src/tabs/TasksTab.tsx` (scheduled tasks, the live "Running now" list, the subagent launcher),
  `web/src/lib/system-cron.ts` (`fetchSystemCron`, `jobsForAgent`, `askToChangeText`),
  `web/src/lib/tasks.ts` (the `new` conversation sentinel and its labels),
  `web/src/tabs/RunsTab.tsx`, `web/src/components/TaskRunsList.tsx`.

## Upstream boundary

- The app-server starts its process services (the cron scheduler and the Telegram adapters) on first
  client attach and not before; AGENTS.md and the boot comment in `bff/src/index.ts` are the record. The
  BFF's permanent connection is what performs that attach, so this app's boot order is the scheduler's
  boot order — and a cron turn on a conversation nobody has opened needs the BFF's owner sync to resume an
  interrupted turn (see `bff-session-multiplexing`).
- Cron tasks, their schedules, fires, runs and pause/resume are upstream's (`cron_list`, `cron_add`,
  `cron_update`, `cron_trigger`, `cron_pause`, `cron_resume`, `cron_delete`, `cron_runs`); this app only
  edits and displays them, and only names the conversation each fires into.
- A task's transcript is upstream's file format — `<task_id>.jsonl` beside `<task_id>.log`, inside one
  `letta-background-XXXXXX` directory per process, and a task id is unique only inside that directory.
  `TMPDIR` is what keeps upstream's own per-process uniqueness, which is why it is not pointed at a shared
  scratchpad.
- A Unix cron job needs no agent and no protocol: the agent writes a file the image's entrypoint copies
  into `/etc/cron.d` at the next container start, so this app lists those files and cannot install one.

## Requirements

### Requirement: Scheduled work exists only because the BFF attached first

The app-server's cron scheduler SHALL start when the BFF's permanent upstream connection attaches at its
own boot, so a schedule fires on time with no browser open — and SHALL not fire at all if that connection
never exists.

#### Scenario: A cron turn with no browser attached

- **WHEN** a schedule comes due while no tab is open
- **THEN** the turn runs, writes into its conversation, and the web-push notification for it arrives like
  any other, because the BFF's socket has been the app-server's client since boot

#### Scenario: A stack whose BFF never connected

- **WHEN** `bff` is down or its socket is still retrying during an app-server restart
- **THEN** no cron fires, and the missed fires are visible as the task's next run rather than as a
  scheduler error anywhere in the UI

#### Scenario: Where a fired worker starts

- **WHEN** a cron- or channel-gateway-fired worker runs
- **THEN** its working directory is the workspace root `/work` (`working_dir` in `docker/compose.yml`),
  not an agent's own directory — which is why such a run has no agent owner in Runs

### Requirement: A cron task is edited with the protocol and always names the conversation it fires into

The Tasks tab SHALL list one agent's cron tasks from `cron_list` and SHALL create, edit, trigger, pause,
resume and delete them with the matching protocol commands, and each task SHALL carry a
`conversation_id` — `new` meaning a fresh conversation per fire — because upstream always returns one.

#### Scenario: Editing a task's target

- **WHEN** the operator changes a task's conversation in the editor and Save succeeds
- **THEN** `cron_update` honours the field, the row shows the new target by title (`Default conversation`,
  or a truncated id for a conversation the client cannot see), and a schedule warning from the server is
  toasted rather than swallowed

#### Scenario: Triggering and pausing

- **WHEN** the operator presses Run, Pause or Resume on a task row
- **THEN** the tab sends `cron_trigger` / `cron_pause` / `cron_resume` for that task id and reloads the
  list from the answer, reporting a failed write as a toast with a Try again on the list

#### Scenario: No agent selected

- **WHEN** the Tasks pane is open with no agent
- **THEN** it asks to select an agent rather than listing another agent's tasks

### Requirement: Unix cron jobs are listed read-only, and a saved file is the job

`GET /api/system-cron` SHALL report every job file under `/root/.letta/system-cron` with its schedule
lines, its `# agent:` owner resolved to the top of its parent chain, and whether `/etc/cron.d` currently
holds the identical file; the Tasks tab SHALL offer no edit, only the text that asks the agent to change it.

#### Scenario: A job saved but not yet live

- **WHEN** the saved file has no identical copy in `/etc/cron.d`
- **THEN** the row is tagged `waiting for restart`, because the image's entrypoint installs it at the next
  container start

#### Scenario: A job whose agent is gone

- **WHEN** a job's `# agent:` names an agent that no longer exists, or carries no owner at all
- **THEN** it is shown in the Tasks tab of every agent that would otherwise show nothing about it, instead
  of continuing to run invisibly

#### Scenario: Changing one

- **WHEN** the operator presses `Ask agent to change`
- **THEN** the phrase lands in the Chat composer addressed to the agent, worded so the agent loads the
  skill that explains cron files — the browser has no way to write one

### Requirement: Run history is read from files and answers when the app-server does not

`GET /api/task-runs` and `GET /api/task-runs/:taskId/events` SHALL list and page the durable
`<task_id>.jsonl` transcripts under `/var/lettuce/task-logs`, with no readiness gate, no profile token and
no bounded read larger than a page.

#### Scenario: The app-server is down

- **WHEN** the Runs pane lists subagent runs while `app-server` is unreachable
- **THEN** the list and any run's transcript still come back — the files are local to this container and
  outlive the process that wrote them — and `GET /api/system-cron` is the one that answers 503

#### Scenario: A directory that is not a run

- **WHEN** the listing finds a file whose `[Task started: …]` block does not parse (nine call sites write
  into that directory)
- **THEN** it is skipped silently rather than failing the whole list, and only names matching the
  `task_<id>` / `letta-background-XXXXXX` grammar are ever read

#### Scenario: Retention is the only delete

- **WHEN** a listing runs and a finished run directory is older than `TASK_LOG_RETENTION_DAYS` (default
  14, `0` keeps everything)
- **THEN** the prune — which runs inside the listing, so the pane limits itself without a scheduler —
  removes that whole `letta-background-XXXXXX` directory and nothing else: never the newest directory,
  never a path outside the root, and only after the lexical clamp, the symlink walk and the realpath
  re-check

### Requirement: A worker run's owner is the workspace it ran in, and Runs is scoped to the open agent

Each run list SHALL derive its owner from the run's working directory (`/work/<agent-id>`), SHALL show the
open agent's runs by default, and its one control SHALL be `show all`, which reads `<agent> only` while
everything is shown and resets when the agent changes.

#### Scenario: The pane belongs to the agent you are reading

- **WHEN** Runs is open with an agent selected
- **THEN** the Codex, Claude, remote-pi and subagent lists are filtered to runs whose cwd names that
  agent's workspace, and switching agents re-scopes even back to the agent you came from

#### Scenario: A run with no owner

- **WHEN** a run has no workspace owner — a cron- or gateway-fired worker, or a run from outside `/work`
- **THEN** it appears only under `show all`, reading `no agent`, rather than being guessed onto an agent

#### Scenario: An empty-looking pane that is not empty

- **WHEN** the filter dropped runs during the scan
- **THEN** the pane says how many (`N other runs` beside the link), counting what was scanned and dropped,
  and the scope is never stored as a preference

### Requirement: The run lists come and go with the deployment's features

The Runs pane SHALL exist only where a coding worker exists (`codex`, `claude` or `pi` in `/api/status`),
each worker's list SHALL be hidden by its own flag, the remote-pi list SHALL need only `pi`, and the
plain-subagent list SHALL always be present.

#### Scenario: Codex off, subagents on

- **WHEN** `/api/status` reports `codex` off and `claude` on
- **THEN** the Codex list is absent, the Claude list renders, and the subagent list renders regardless,
  because its files are written by the app-server and gated by nothing

#### Scenario: A phone with no worker at all

- **WHEN** no worker feature is reported
- **THEN** Runs is not a pane, not a rail cell and not a bottom-bar slot

#### Scenario: A list whose worker just came back

- **WHEN** the feature flags arrive late or change after a reconnect
- **THEN** the pane follows the flags on the next render, with absent flags read as everything on

### Requirement: Tasks shows what is running now, not only what is scheduled

The Tasks tab SHALL list the conversation's live background processes — shell, subagent, monitor, workflow —
with the line each kind can honestly say, SHALL offer the stop verb only for what the protocol can stop, and
SHALL offer launching a subagent as a suggestion-list field, not a fixed enum.

#### Scenario: A running subagent's row

- **WHEN** a subagent is in flight in the open conversation
- **THEN** its row carries the live tool call, token count and elapsed time from the BFF's snapshot, and
  opening it shows the transcript sheet for as long as the snapshot exists

#### Scenario: A monitor that already decided

- **WHEN** a finished monitor is no longer in the running snapshot
- **THEN** the tab does not invent its verdict; a running watch says how long it has been watching and,
  for a GitHub watch, where its notices arrive

#### Scenario: Launching a subagent

- **WHEN** the operator opens the Subagent launcher with a conversation open
- **THEN** the type field is free text with suggestions (an unknown type comes back as a server error
  naming the valid ones), and the launch needs a description and a prompt

### Requirement: A background turn is notified by the transcript's settle, not by a second one

The web-push settle for a finished background turn — its hold, its cap, its suppression while a session
watches, and what its body says — SHALL be the one requirement in `conversation-transcript`, so a
background run and a browser turn cannot drift into two different definitions of "done".

#### Scenario: A background run finishes with nobody watching

- **WHEN** a subagent or cron turn ends while no browser session holds that scope
- **THEN** exactly one push arrives, settled and worded as `conversation-transcript` specifies, and the
  BFF's log shows the watcher rather than a second notifier sending it

### Requirement: Background-process capacity is counted per conversation

The limit on how many background processes one turn may have running at once SHALL be judged for the
conversation that asked, so one conversation filling its own allowance SHALL NOT stop a different
conversation — or a scheduled or channel turn — from starting background work of its own. A refusal for
capacity SHALL be reported to the conversation that hit it, naming what is running.

#### Scenario: One conversation cannot starve another

- **WHEN** one conversation has its background allowance full and a second conversation starts a background
  command
- **THEN** the second command starts, and the first conversation's limit is what refuses any further
  background work of its own

#### Scenario: A scheduled turn gets its own allowance

- **WHEN** a cron turn starts background work while a browser conversation is busy with its own
- **THEN** the cron turn's background command starts normally

### Requirement: A capped subagent run reads as Partial

A subagent that reaches its turn cap ends with partial results: upstream records
`success: true, partial: true`, writes `subagent_status=partial` into the result header, and
still closes the readable log with `[Task completed]`. The BFF's file-proved status SHALL report
`partial` from a bounded tail read of that header, and only when the log closes
`[Task completed]`. Such a run SHALL read as Partial in the Runs list and its transcript sheet.

#### Scenario: A capped run reads as Partial

- **WHEN** a subagent's run ends at its turn cap with partial results
- **THEN** its row in the Runs list carries the Partial chip, its sheet's fact line names the
  state and says the run stopped at its turn limit, and the transcript opens like any other

#### Scenario: A quoted header is not a capped run

- **WHEN** a run prints a `subagent_status=partial` header line inside its own output and its
  log carries no closing line
- **THEN** the listing still reads it running or stopped — the header counts only beside
  upstream's closing line, never on its own

#### Scenario: The header can fall outside the read

- **WHEN** a capped run's final report is longer than the bounded tail read, so the header line
  is off it
- **THEN** the run reads Completed — what the tail cannot reach, this reader does not claim
