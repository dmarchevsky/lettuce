# state-and-deployment

## Purpose

Two questions this capability answers: where the app's memory lives, and how a change actually reaches
the container. Everything durable is anchored under one host root, `LETTA_STATE_DIR`, so a backup is a
`tar` and a recreate loses nothing — except the few things deliberately kept on named volumes because
an agent must not be able to reach them. On the shipping side, the trap is symmetrical: the SPA is
baked into the BFF image, so a running container never sees a local build, and a prod host pulls
published images by release tag rather than building anything. This spec is the set of promises about
what survives, where it sits, and how to prove the code you merged is the code being served.

## Where it lives

- `docker/compose.yml` — every bind mount written as `${LETTA_STATE_DIR:-../..}/<dir>`:
  `letta-home → /root/.letta`, `letta-data → /data`, `workspaces → /work`,
  `task-logs → /var/lettuce/task-logs`, `tools → /opt/agent-tools`; the named volumes `bff-data`,
  `bff-auth`, `google-policy`, `google-creds`; `LETTA_IMAGE_TAG` / `LETTA_IMAGE_NS` (and
  `BFF_IMAGE_TAG` / `STACK_IMAGE_TAG`) on each image line; `TASK_LOG_RETENTION_DAYS`.
- `docker/bff.Dockerfile` — the `web-build` stage and `COPY --from=web-build /app/web/dist ./web/dist`
  plus `ENV WEB_DIST=web/dist`; it also copies `docker/agent-skills` into the BFF image.
- `bff/src/index.ts` — `GET /readyz` (`ok`, or `app-server <state>` with a 503) and
  `GET /versionz` (the stamped build).
- `scripts/deploy-check.ts` — release preconditions (clean tree, on `main`, `VERSION` well-formed and
  matching the tag on HEAD, changelog newest section equals `VERSION`, `LETTA_STATE_DIR` absolute),
  the served-bundle comparison against `web/dist`, the `/versionz` identity check, and `/readyz`.
- `scripts/migrate-volumes-to-host.sh` (`bun run migrate-state`) — copies the old named volumes into
  the state tree, verifies by file count and memfs git history, prints the removal command, deletes
  nothing.
- `.agents/skills/lettuce-releasing` — the release literal that `check-release-hygiene` asserts;
  `.agents/skills/lettuce-runtime-and-ops` — the agent-tools ENV that decides what `tools/` holds.

## Upstream boundary

- The app-server image is upstream's published `letta/letta:<version>` plus the coding CLIs, the ripgrep
  symlink, and our shims; nothing of upstream is patched, and the conversation and memory format is
  entirely upstream's — this repo only decides where that directory is mounted, which binaries the shell
  in the container can name, and how it is backed up.
- Publishing is CI's job (`.github/workflows/publish.yml`): every image this repo builds is pushed to
  GHCR at the release tag and as `latest` from `main`, and the packages are public, so a deploy host
  needs `git` and `docker` and no registry credentials. Prod builds nothing.

## Requirements

### Requirement: Every durable path is anchored under LETTA_STATE_DIR

Each host directory the app-server and BFF mount SHALL be written as a path under `LETTA_STATE_DIR`, so
one directory holds everything the deployment cannot lose and one command backs it up.

#### Scenario: A recreate keeps the agent's memory

- **WHEN** any service is recreated or the whole stack is brought up again
- **THEN** conversations and agent memory in `letta-data`, settings and the shared MCP list in
  `letta-home`, agent working directories in `workspaces`, task logs in `task-logs` and everything
  agents installed in `tools` are exactly as they were
- **AND** a backup is a `tar` of that directory plus the named volumes, and a restore is the same tar
  put back

#### Scenario: A relative default from a worktree

- **WHEN** `LETTA_STATE_DIR` is unset and Compose falls back to its `../..` default, resolved against
  the compose file's directory
- **THEN** in a worktree that resolves beside the worktree rather than to the real state, and the stack
  comes up healthy against the wrong (or empty) memory and settings
- **AND** production sets an absolute path in `docker/.env`, which `bun run deploy-check` asserts

### Requirement: The four named volumes are named volumes precisely because the state tree is agent-reachable

`bff-data`, `bff-auth`, `google-policy` and `google-creds` SHALL stay off `LETTA_STATE_DIR`: the
app-server mounts that tree read-write as uid 0 and agent shells run in it, so anything an agent must
not read or edit cannot live there.

#### Scenario: Losing each volume costs a known, recoverable thing

- **WHEN** a named volume is deleted
- **THEN** losing `bff-auth` means the first visitor sets a new sign-in password; losing
  `google-policy` / `google-creds` means reconnecting Google from Settings; and losing `bff-data` means
  re-subscribing push, re-picking pins and archives, re-uploading avatar faces, re-entering the image
  generation key, the http/sse MCP tokens and the remote-Pi profiles and their captured run output —
  none of which rebuild themselves
- **AND** the two Google volumes are mounted by the BFF and the google-mcp sidecar only, never by
  `app-server` or `channel-gateway`

#### Scenario: An agent reaches for its own Google grant

- **WHEN** an agent shell reads anywhere under the mounted state tree looking for the OAuth token or the
  access policy
- **THEN** neither is there — they are on volumes that container does not mount, which is why an
  unintended bind through the state tree cannot reach them either

### Requirement: migrate-state copies and verifies, and never deletes

`bun run migrate-state` SHALL move an older install's `letta-home` and `letta-data` named volumes into
the state tree by copying, verify the result, and leave the volumes in place with the removal command
printed for the operator to run by hand.

#### Scenario: The memfs history is the only copy of what an agent learned

- **WHEN** the migration copies `letta-data`, which holds the memfs git repositories whose history is the
  provenance of the agent's memory
- **THEN** the script counts source and destination files inside a container (the tree is root-owned) and
  verifies the memfs git history, then prints what to remove
- **AND** no run of the script destroys anything, so a botched migration is a rerun rather than a loss

#### Scenario: A fresh host needs none of it

- **WHEN** a new production host starts from an empty state directory
- **THEN** Compose creates the missing bind sources on first boot and no migration is involved

### Requirement: The SPA is baked into the BFF image, so a container never sees a local build

`web/dist` SHALL be built inside `docker/bff.Dockerfile` and copied into the image, and it SHALL NOT be
mounted — which means an image rebuild is the only way a UI change reaches a running container.

#### Scenario: A UI change that was never shipped

- **WHEN** a web change is committed and the stack is brought up with `up -d` alone, or a local
  `bun run build` is run and the container is left alone
- **THEN** the container keeps serving the bundle baked into its own image — the old one — and the only
  way to see the change is to rebuild the BFF image (`bun run build:bff`) and redeploy it
- **AND** the same rule applies to `docker/agent-skills`, which is copied into that image too

#### Scenario: Proving what is served

- **WHEN** `bun run deploy-check` runs against the local stack
- **THEN** it compares the hashed entry bundle named by the served `index.html` with the one in
  `web/dist` and fails if they differ, saying either side can be the stale one
- **AND** it also requires a clean tree on `main`, a well-formed `VERSION` agreeing with the tag on HEAD
  and the newest changelog section, and `LETTA_STATE_DIR` set absolutely

### Requirement: Images are named by release tag, and a dev checkout builds from source

Each service's image reference SHALL default to `LETTA_IMAGE_TAG` — the release literal, moved together
with `VERSION` in the release-prep commit — under a namespace that is empty by default, so a checkout
that has not set `LETTA_IMAGE_NS` cannot pull and therefore builds.

#### Scenario: A deploy host pulls, and builds nothing

- **WHEN** a production host sets `LETTA_IMAGE_NS=ghcr.io/dmarchevsky/` and runs the stack at a release
  checkout
- **THEN** every service resolves to that release's published images with no tag bump and no registry
  credentials, and the host builds nothing
- **AND** `LETTA_IMAGE_TAG=latest` runs `main`'s tip without a release

#### Scenario: A development checkout

- **WHEN** the namespace is left empty
- **THEN** the un-namespaced image name cannot be pulled, so Compose falls back to the `build:` block on
  that service and builds from source — which is deliberate: defaulting the namespace would let a branch
  that bumped `LETTA_CODE_VERSION` run the previous release's app-server
- **AND** `BFF_IMAGE_TAG` / `STACK_IMAGE_TAG` exist for a flow's own review instance and are never set in
  `docker/.env`

### Requirement: Health means the upstream connection is live, and deploy-check reads it unauthenticated

`GET /readyz` SHALL answer `ok` only while the BFF's single upstream connection is established — that
state is `bff-session-multiplexing`'s claim — and `bun run deploy-check` SHALL treat anything else as a
failed deployment.

#### Scenario: The app-server is not there yet

- **WHEN** the BFF is up but its upstream socket is still connecting or disconnected
- **THEN** `/readyz` answers 503 rather than `ok`, and deploy-check reports the stack unhealthy rather
  than green-on-port
- **AND** it is deliberately unauthenticated, unlike `/api/status`, which no longer reports upstream
  state to an anonymous caller

#### Scenario: Which commit is running

- **WHEN** deploy-check fetches `/versionz`
- **THEN** it must match this checkout's stamped version, and an unstamped `+unknown` is accepted only
  with `--allow-unstamped`, for an image whose builder had no git metadata — a deploy manager's copy of
  the tree carries no `.git`

#### Scenario: The tools an agent installed are part of the state

- **WHEN** an agent installs a tool and the container is later recreated
- **THEN** it is still there, because the image installs under `tools/` in the state root rather than in
  the container layer — see `workspace-files` for how that directory is on `PATH`

### Requirement: The letta-code release is one literal in every site that names it

The letta-code release SHALL be recorded as the same value in all six tracked sites — the app-server build
arg, the channel-gateway image, the `@letta-ai/letta-code` dependency of the three packages, and the
documented default — and `bun run check-version-pin` SHALL be the thing that says so. No site may name a
release another site does not, and `docker/.env` SHALL not hold the variable at all, because a value there
outranks the compose default and survives every later sync.

#### Scenario: The pins are checked as one fact

- **WHEN** `bun run check-version-pin` runs against the checkout
- **THEN** it exits 0 and reports every site agreeing on one release
- **AND** it prints a warning naming `docker/.env` or the shell environment if either would outrank the
  compose default

#### Scenario: The running container agrees with the pin

- **WHEN** the flow's review instance is deployed after an upstream sync
- **THEN** the app-server container's own
  `/usr/local/lib/node_modules/@letta-ai/letta-code/package.json` reports the pinned release

### Requirement: The container keeps upstream's filesystem sandbox confinement off

Agent shell commands SHALL stay confined by the container and nothing else: the app-server image SHALL carry
no bubblewrap — that absence, not a switch, is the boundary — and compose SHALL also set
`LETTA_FS_SANDBOX: "0"` explicitly, since upstream enables its subagent sandbox by default whenever a
backend exists. Confinement upstream adds behind those SHALL NOT engage here.

#### Scenario: The confinement cannot engage

- **WHEN** the built app-server container is inspected
- **THEN** `bwrap` is not on its PATH, `LETTA_FS_SANDBOX` is `0`, and `LETTA_SANDBOX_READONLY_CONFIG` is
  unset, so an upstream settings-persistence refusal is not in play either

#### Scenario: Headless turns still work after the confinement range

- **WHEN** the operator redeploys the machine's own stack after a range that moved upstream's sandbox code
- **THEN** a scheduled cron turn runs and records its outcome, and a Telegram message still gets an answer

### Requirement: The app-server image puts ripgrep on PATH

The app-server image SHALL resolve `rg` from `PATH` to a working ripgrep, so every shell in the container —
an agent's login shell, a cron job, a coding worker, `docker exec` — reaches the ripgrep letta-code ships,
and the probe letta-code runs before every ripgrep call succeeds. The build SHALL NOT download a second
ripgrep, and it SHALL refuse to build when it cannot resolve one.

#### Scenario: A shell asks for ripgrep

- **WHEN** `docker exec <app-server> rg --version` runs, or a login shell resolves the name with
  `bash -lc "command -v rg"`
- **THEN** it answers with a ripgrep version from `/usr/local/bin/rg`, and no child spawn fails with
  `ENOENT file=rg`

#### Scenario: The image records the version it carries

- **WHEN** someone reads `/opt/lettuce/features` in a built container
- **THEN** it holds a `ripgrep <version>` line beside the `codex`, `claude` and `gh` lines

#### Scenario: Upstream moves its ripgrep

- **WHEN** the build cannot resolve an executable ripgrep from the installed letta-code
- **THEN** the image build fails at that step, and no image ships without `rg` on `PATH`

### Requirement: The stack keeps the destructive-command guard on

The app-server SHALL run upstream's destructive-command Bash guard with no opt-out: neither compose nor
the app-server image SHALL set `LETTA_CODE_DISABLE_DESTRUCTIVE_COMMAND_GUARD`. A Bash call naming a
critical target — a disk wipe, or a deletion of `/`, a home directory, or a mounted volume root — is
then denied even in bypass permissions mode. Enabling the opt-out is the operator's own edit, never this
checkout's.

#### Scenario: The opt-out is absent from the running container

- **WHEN** a shell runs `printenv LETTA_CODE_DISABLE_DESTRUCTIVE_COMMAND_GUARD` in the flow instance's app-server container
- **THEN** the command exits non-zero — no opt-out is set anywhere below the container's environment

#### Scenario: The guard ships in the image it runs

- **WHEN** `/usr/local/lib/node_modules/@letta-ai/letta-code/letta.js` in the app-server image is grepped for the opt-out name
- **THEN** the name is found — the guard code arrived with the pinned release

#### Scenario: A critical deletion is denied

- **WHEN** an agent shell asks Bash to delete a critical target, e.g. `rm -rf /`
- **THEN** the permission checker denies the call with matched rule `destructive-command`, whatever the permission mode (upstream `src/permissions/checker.ts` returns the deny before the mode check; `src/permissions/destructive-command.ts` names the hazards)

### Requirement: The organization command-policy deny path ships with no policy

Since 0.34.103 upstream denies a Bash call whose command matches an entry in
`command-policy.json` under the resolved config directory, before the permission-mode check. A malformed
file throws, and every Bash call then errors. This stack writes that file nowhere, so the policy SHALL stay
empty: no `command-policy.json` SHALL exist under the app-server's config directory, and the pass SHALL
deny nothing.

#### Scenario: The policy file is absent in the running image

- **WHEN** the flow's review instance is deployed after the sync
- **THEN** `/root/.letta/command-policy.json` does not exist inside the app-server container
- **AND** the deny pass sees an empty policy and Bash behaves as before

### Requirement: The review instance and the UI agree with the synced pin

After an upstream sync, the app-server container's own installed `@letta-ai/letta-code` package SHALL
report the synced release, and Settings → About on the review instance SHALL show it to the operator.
The release the container reports SHALL be the release every tracked version site names, and the sites
SHALL name the synced release itself, not merely agree with one another.

#### Scenario: The container reports the synced release

- **WHEN** the flow's review instance is deployed after the sync
- **THEN** `/usr/local/lib/node_modules/@letta-ai/letta-code/package.json` inside the app-server
  container names the synced release

#### Scenario: About shows it

- **WHEN** the operator opens Settings → About on the review instance
- **THEN** the letta-code component line reads the synced release

#### Scenario: The sites name the synced release

- **WHEN** the worktree's checks run after the sync
- **THEN** `bun run check-version-pin` exits 0, and the compose build arg and the root package dependency line read the synced release

### Requirement: The stack ships upstream's new guard and sandbox machinery unconfigured

Since 0.34.105 upstream carries new sandbox backends, a read-only shell command policy, a sandbox read-only-memory env gate (`LETTA_SANDBOX_READONLY_MEMORY`), and a write guard for org command-policy artifacts. This stack configures none of them: the app-server container SHALL set no variable named `LETTA_SANDBOX*`, no `command-policy.json` SHALL exist under its config directory, and Bash and the memory paths SHALL behave as on 0.34.103.

#### Scenario: The app-server container sees no sandbox environment

- **WHEN** the flow's review instance is deployed after the sync
- **THEN** no environment variable starting with `LETTA_SANDBOX` is set in the app-server container
- **AND** a Bash tool call runs through the ordinary unsandboxed path

#### Scenario: The command-policy path stays empty

- **WHEN** the flow's review instance is deployed after the sync
- **THEN** `/root/.letta/command-policy.json` does not exist inside the app-server container
- **AND** the pre-mode deny pass denies nothing

### Requirement: Shell deny rules gate shell wrappers and terminal input

Shell deny rules SHALL stop every command a shell call can run: compound lines are expanded and
matched, and since 0.34.106 so are `exec_command`'s shell argument and `write_stdin`'s typed input,
with deeper unwrapping of `eval`, `nice`, `timeout` or `env -S`. While any shell deny rule exists — per-agent tool access or Strict mode — interactive terminal input SHALL NOT run
silently. The guard's policy input is those deny rules only: this stack writes no
`command-policy.json`.

#### Scenario: The guard ships with the synced release

- **WHEN** the flow's review instance is deployed after the sync
- **THEN** the app-server container's `letta.js` contains the deny reason "Terminal input can run commands that shell rules block" and the shell-rule helper `extraShellRuleCommands`

#### Scenario: The guard's policy input stays deny rules only

- **WHEN** the flow's review instance is deployed after the sync
- **THEN** `/root/.letta/command-policy.json` still does not exist inside the app-server container, so the guard matches only deny rules and blocked commands

#### Scenario: A denied command cannot slip through typed input or a wrapper

- **WHEN** an agent whose tool access denies a shell command types it into a running terminal, or runs it inside a wrapper such as `eval`
- **THEN** the typed input is asked about instead of running silently, and the wrapped command is denied
