# remote-pi

## Purpose

Remote Pi drives a `pi` session on a machine the operator reaches over SSH, and the whole integration
lives on the BFF side of the system: its settings, its deploy key and its captured run streams sit on the
`bff-data` volume, and the BFF itself is the SSH client. Nothing is installed in the app-server container
and nothing crosses the upstream WebSocket to reach the remote host — the app-server is touched only to
render the mod that offers the pi tools and to deliver a finished run's verdict back into the conversation
that dispatched it. This capability is that surface: Settings → Remote Pi, the per-agent target an agent
may override, the run card and the Runs list, and the host pinning that decides which machine a run may
touch at all.

## Where it lives

- `bff/src/pi/settings.ts` — the settings record (`host`, `port`, `user`, `pathPrepend`, `command`,
  `workdir`, `model`, `maxEvents`, `maxRuntimeMinutes`), `toPublicPiSettings` (`hasKey` + the public half,
  never the PEM), `parsePiCommand` and its reserved flags, `normalizePathPrepend`, `isValidPiHost` /
  `isValidPiUser`, `piConfigured`.
- `bff/src/pi/agent-settings.ts` — the per-agent override (`mode: "global" | "own"`),
  `effectivePiSettings`, `assertEffectiveUsable`.
- `bff/src/pi/service.ts` — `PiService`: `load` / `save`, `settingsFor`, `generateKeyPair`, `checkHost`,
  `pinHost`, `startRun` (behind `pi_run` / `pi_send`), `stopRun`, `settleReport`, `reconcile`,
  `retentionSweep`, `PI_TOOL_SPECS` / `PI_TOOL_NAMES`, `disabledReason`, and the path helpers
  (`piSettingsFile`, `piKeyFile`, `piKnownHostsFile`, `piAgentSettingsFile`, `piRunsDir`).
- `bff/src/pi/runner.ts` — `buildSshArgs` (`StrictHostKeyChecking=yes`, its own `known_hosts`, `--`
  before the destination), the prompt written to the child's stdin, `DirPiRunStore` (`<run>.json` meta +
  `<run>.jsonl` capture + pulled files), the remote pid and remote exit code, `PiRunState`,
  `PI_SESSION_RUN_CAP`.
- `bff/src/pi/check.ts` — the check states (`ready`, `unpinned`, `no_key`, `auth_failed`, `no_pi`,
  `no_workdir`, `unreachable`), `knownHostsPattern`, and the checks file keyed by `user@host:port`.
- `bff/src/pi/transcript.ts` — `parsePiRun`, `summarizePiRun`: what the run card and the lists read.
- `bff/src/pi/routes.ts` — `GET|PUT /api/pi/settings`, `GET|PUT|DELETE /api/pi/agent/:agentId`,
  `POST /api/pi/check`, `POST /api/pi/pin-host`, `POST /api/pi/generate-key`, `GET /api/pi/runs`,
  `GET /api/pi/session/:session/runs`, `GET /api/pi/runs/:runId`, `…/status`, `…/files`,
  `…/files/:name`, `POST /api/pi/runs/:runId/stop`.
- `bff/src/index.ts` — the `PiService` block (`config.piDir`, `featureEnabled`, `onProgress` →
  `__bff_pi_progress` on the browser socket, `onSettle` → the web push and `reportToConversation`), the
  boot `reconcile`, the 6-hourly `retentionSweep`, `piService.handlers()` in `toolHandlers`, and the
  `lettuce-pi-tools.mjs` render in `renderAllMods` with its per-agent hidden map.
- `bff/src/config.ts` — `piDir` from `PI_DIR` (default `/app/data/pi`, on the `bff-data` volume) and
  `features.pi`.
- Web: `web/src/lib/pi.ts`; `web/src/components/PiSection.tsx` and `PiStatus.tsx` (Settings),
  `PiRunCard.tsx`, `PiRunsList.tsx`, `PiRunsChip.tsx`, `PiRunSteps.tsx`, `PiSessionPanel.tsx`;
  `web/src/tabs/RunsTab.tsx`; the per-agent pane inside `web/src/components/AgentToolsSection.tsx`.
- `docker/agent-skills/delegating-to-remote-pi/` — the shipped skill that tells an agent how to use the
  worker (see `skill-scopes`).

## Upstream boundary

- The app-server has no notion that a remote pi exists. The pi tools are ours, registered by a mod the BFF
  renders, so a `pi_run` reaches the BFF as an ordinary tool call over the one upstream connection (see
  `bff-session-multiplexing`) and every setting, key and capture stays on the BFF's own volume.
- The two places this capability does touch upstream are deliberate: the settle report is injected into the
  dispatching conversation as an internal user message in the same `<task-notification>` envelope
  AskUserQuestion answers ride (rendered by `conversation-transcript`), and progress facts are pushed to
  browsers as a BFF frame, never as an upstream one.
- What the remote `pi` program does with `--mode json`, its own session file and its own tools is that
  program's business; this spec stops at the argv we build and the stream we capture.

## Requirements

### Requirement: Settings, deploy key and run captures are BFF-local, and the app-server is not in the path

Everything Remote Pi stores SHALL live under `PI_DIR` (default `/app/data/pi`) on the `bff-data` volume —
settings, deploy key, known hosts, per-agent overrides and run captures — and no pi route or tool SHALL
use the upstream connection to reach the remote host.

#### Scenario: A shell inside the app-server cannot read the deploy key

- **WHEN** an agent runs a command in the app-server container and reads the whole state tree
- **THEN** the key is not there — it sits on a volume only the BFF mounts — and no route serves it, only
  `hasKey` and the public half

#### Scenario: The app-server is down

- **WHEN** the upstream connection is not established and someone opens the Runs tab
- **THEN** the run list, a run's captured transcript and its pulled files still render, because the BFF
  reads its own store; only dispatching a new run fails

### Requirement: Enabling the worker requires a complete target, and the private key is write-only

Settings → Remote Pi SHALL refuse to save `enabled: true` without a host, a login user, an absolute
`workdir` and a private key, SHALL keep the stored key when the form sends a blank one, and SHALL never
return private key material to a browser.

#### Scenario: Enabled too early

- **WHEN** the switch is turned on with no key stored, or with a relative workdir
- **THEN** the save is refused with the reason naming the missing field, and nothing is stored

#### Scenario: The form shows the key without holding it

- **WHEN** a save arrives with an empty `privateKey`
- **THEN** the stored key stays, and what the browser was ever given is `hasKey` plus the public
  `authorized_keys` line, which is also what `POST /api/pi/generate-key` returns after generating or
  rotating a pair

#### Scenario: A command that would fight the runner

- **WHEN** the `command` field uses `--mode`, `--session`, `--model`, `--approve` or a bare `--`, or the
  host or user is spelled so it would read as an ssh option
- **THEN** the save is refused with the reason, and a `POST /api/pi/check` that carries the form's
  unsaved host or command is answered about those draft values, a bad command being a 400 rather than a
  probe that never ran

### Requirement: One agent may point at its own folder or host, never at its own switch or key

An agent's override (`GET|PUT|DELETE /api/pi/agent/:agentId`) SHALL fill only the fields it sets over the
global record and SHALL be resolved at tool-call time from the calling agent, so the tool set every agent
is shown stays the same shape; whether an agent has pi tools at all SHALL stay per-agent tool access
(`agent-management`) and the deploy key is global by design.

#### Scenario: An agent that works somewhere of its own

- **WHEN** an agent's override sets only a workdir
- **THEN** its runs start in that folder on the inherited host, and Settings → Remote Pi says how many
  agents have their own settings rather than being surprised by them

#### Scenario: A follow-up goes where the session was made

- **WHEN** one agent sends to a session another agent created
- **THEN** the run uses the origin agent's host and the answer says so, and a session lettuce has never
  seen falls back to the asking agent's host and says that too

#### Scenario: Back to inheriting

- **WHEN** the override is deleted
- **THEN** the agent's effective settings are the global ones again, and the record keeps only
  differences

### Requirement: A run is one non-interactive ssh of the configured command, dispatched in the background

`pi_run` and `pi_send` SHALL start the remote command in the configured workdir, answer with a run id and
a pi session id immediately, and keep capturing after the agent's turn ends; a send SHALL resume the
session it names.

#### Scenario: Nothing waiting on the wire

- **WHEN** an agent calls `pi_run` (which asks a human first) with a prompt
- **THEN** the prompt travels to the remote on the process's stdin rather than in its argument list, the
  tool returns ids at once, and the agent is told to end its turn instead of polling

#### Scenario: A non-interactive PATH that does not have pi

- **WHEN** the remote's non-interactive shell cannot find the program without help
- **THEN** `pathPrepend` is put in front of PATH for every remote command, trailing slashes normalized,
  and an empty `command` means `pi`

#### Scenario: A run that runs away

- **WHEN** a run passes `maxEvents` or `maxRuntimeMinutes` (either off at 0)
- **THEN** the worker kills the pi process on the remote and records which bound ended it

### Requirement: Every terminal state reports back to the conversation that dispatched the run

When a run leaves the running state — completed, failed, cancelled or detached — the BFF SHALL post a
verdict into the conversation that started it, and SHALL send a web push for every state except
`detached`.

#### Scenario: A finished run wakes the agent that asked

- **WHEN** a run settles
- **THEN** the dispatching conversation receives the state, exit code, the run's last message and the
  files it touched in the remote workdir, in the task-notification envelope, with the line telling the
  agent not to poll for it again
- **AND** the phone gets a push titled `Remote pi completed` or `Remote pi failed`

#### Scenario: A run that was lost track of

- **WHEN** the BFF restarted while a run was capturing, and boot reconcile files it `detached`
- **THEN** the conversation is told anyway — with the warning to check before repeating the work — and no
  push is sent, because "we stopped watching" is a transcript line, not a notification

#### Scenario: The verdict arrives while the connection is still booting

- **WHEN** the report cannot be sent because the upstream connection is not up yet
- **THEN** the send is retried for about two minutes rather than dropped, and giving up is a log line

### Requirement: The captured stream is the record, and it is bounded

Each run SHALL keep a meta file and a jsonl capture under `PI_DIR/runs`, and the browser's transcript,
status poll and pulled artifacts SHALL all be read from there; retention SHALL keep the newest 300 runs
and drop anything older than 14 days, swept at boot and every six hours.

#### Scenario: Old runs stop being kept

- **WHEN** the sweep runs after a week of dispatching
- **THEN** runs past the count or the age are gone from `runs/` and their ids answer "No such run", while
  an agent-scoped list says how many runs belong to other agents rather than showing a silently short page

#### Scenario: A file the run produced

- **WHEN** `pi_fetch` pulls a file out of the remote workdir
- **THEN** it lands in that run's own file set and is served back to the browser inline with hardened
  headers, an html or svg name coming back as plain text so nothing scripts on the app's own origin

#### Scenario: A long-running session

- **WHEN** one pi session has more runs than the listing window (60)
- **THEN** the session viewer gets the newest window plus `capped: true` and says it is a window

### Requirement: The `pi` token gates this worker exactly as codex and claude gate theirs

`feature-profiles` owns the virtual-token rule; what is specific to Remote Pi is that `pi` starts no
container, and while the token is absent the routes that configure the worker SHALL answer 404
`Remote pi worker is off: COMPOSE_PROFILES`, the `lettuce-pi-tools.mjs` mod SHALL register no tools, and a
tool called anyway SHALL explain the token rather than try to run.

#### Scenario: Token off, stored switch on

- **WHEN** `pi` is not in `COMPOSE_PROFILES` and the stored settings still say enabled
- **THEN** no agent is offered a pi tool, the Settings section and the Runs rows for it are not rendered,
  and the stored host, workdir and key are untouched — adding the token and reconnecting gives them back

#### Scenario: Token on, switch off

- **WHEN** the token is present and the stored switch is off
- **THEN** a direct call to a pi tool answers that the worker is disabled (Settings → Remote Pi), and the
  mod is rendered with an empty tool list rather than a tool that cannot act

#### Scenario: History outlives the token

- **WHEN** the token is dropped after runs were captured
- **THEN** the run readers keep answering from the BFF's own store (`GET /api/pi/runs`,
  `/api/pi/runs/:runId`, its `status` and its `files`) — what the 404 gate covers is the routes that
  configure and dispatch, so the operator keeps the record of what ran
- **AND** this is the house pattern, not a `pi` quirk: `codex`, `claude` and `google` keep their read
  routes answering while their token is off and 404 only what writes their settings — the rule is
  `feature-profiles`'s, and `bff/src/pi/routes.ts`'s `piEnabled` comment ("404 on everything here") is
  the thing that is out of date, not the behavior

### Requirement: A run only ever reaches a pinned host, and Settings says what is wrong before a run has to

Runs SHALL use `StrictHostKeyChecking=yes` against the worker's own `known_hosts`, so a host has to be
pinned before a run will touch it; `POST /api/pi/check` SHALL report `ready`, `unpinned`, `no_key`,
`auth_failed`, `no_pi`, `no_workdir` or `unreachable`, and `POST /api/pi/pin-host` SHALL write what
`ssh-keyscan` answers.

#### Scenario: A host seen for the first time

- **WHEN** the saved or drafted target has nothing pinned
- **THEN** the button reads Check & pin host key, the check says `unpinned` with the fix, and a different
  key already pinned for that host is refused with 409 carrying both fingerprints until the operator
  clicks to replace it

#### Scenario: An answer that survives the device

- **WHEN** the laptop checks a host and the phone opens the same Settings section
- **THEN** the last check is shown per `user@host:port` — the phone does not say "never checked" — and
  editing the form marks it stale, because a good check belongs to the values it ran with

#### Scenario: A run dies against the host

- **WHEN** an ssh fails during a run, for an unreachable host or a refused key
- **THEN** the run is filed `failed` with the ssh or remote wording as its error line, shown in the run
  card and in the failure report, and the settings page's own check names the same state
