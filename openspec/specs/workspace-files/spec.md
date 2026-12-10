# workspace-files

## Purpose

Files is the one place the browser touches an agent's working directory directly, and the app-server
protocol it rides on is not built for a file manager. Its listing returns paths relative to the root it
was asked about while every other command wants absolute paths; it reports neither modification time nor
size; its search is ripgrep with ripgrep's silences; and it has no delete, no rename and no move at all.
So the BFF carries the parts upstream cannot: it joins paths the same way the client does, stats the
mount it already has, and performs the one removal the pane offers against its own read-write bind of the
same host directory — behind a guard chain whose *order* is the security property. This capability also
covers the rest of what an agent builds in that tree: a web app on the only ports reachable from the
network, and the tools it installed.

## Where it lives

- `bff/src/session/protocol.ts` — `WORKSPACE_ROOT = "/work"`, `FILE_PATH_FIELDS` (which field carries the
  path per command — `path`, `cwd` or `skill_path`), `normalizePosixPath` and `workspaceViolation`, the
  clamp applied to every forwarded command and to the HTTP file routes.
- `bff/src/session/file-stat.ts` — mtimes and sizes merged into a `get_tree_response` from the BFF's own
  mount, and `resolveEntryPath`, the mirror of the client's join.
- `bff/src/session/registry.ts` — remembering the requested `path` for a `get_tree` request so the
  response can be augmented, and refusing a violating command before it reaches the app-server.
- `bff/src/files/delete.ts` + `bff/src/files/routes.ts` — `POST /api/files/delete?path=` and its guard
  chain: session, lexical clamp, the floor under it, the symlink walk, the `realpath` re-check, then a
  re-check immediately before the recursive `rm`.
- `bff/src/files/download.ts` and `bff/src/files/upload.ts` — the two HTTP verbs that bypass the socket:
  `GET /api/files/download` streams off the mount (and falls back to a base64 `read_file` only outside
  the container), `POST /api/files/upload` posts raw bytes and writes them with one base64 `write_file`;
  25 MB and two in flight on each side.
- `web/src/tabs/FilesTab.tsx` — `resolve()` (the client half of the relative/absolute join),
  `parentDirectory` (clamped at the workspace root), `newFilePath` / `isPlainFileName`, the upload
  collision refusal, and the search call that sends `query`.
- `docker/compose.yml` — `${LETTA_STATE_DIR}/workspaces:/work` mounted read-write by both `app-server`
  and `bff` at the same absolute path (the mount is rw because a delete cannot be done read-only),
  `AGENT_APPS_BIND` / `AGENT_APPS_HOST_PORTS` publishing `3000-3099`, and `AGENT_APP_PORTS`.
- `docker/agent-skills/serving-web-apps` and `docker/agent-skills/installing-tools` — what teaches agents
  the port range and where installs go; `docker/codex/Dockerfile` — the image ENV that puts
  `/opt/agent-tools` on `PATH`.
- `.agents/skills/lettuce-runtime-and-ops` — the agent-app ports, the never-bind-mount-repo-files rule and
  the agent-tools ENV.

## Upstream boundary

- The file surface itself is upstream's: `get_tree`, `list_in_directory`, `search_files`,
  `grep_in_files`, `read_file`, `write_file`, `edit_file`, `watch_file`, `unwatch_file`, plus
  `search_branches` / `checkout_branch` for git. Upstream is not ours to patch, so a missing verb stays
  missing — which is why delete, rename and move are absent, and why `get_tree` carries no mtime or size
  field for the BFF to fill in from the protocol alone.
- `write_file`'s `move_to` renames only the file that same command just wrote; it cannot move an existing
  path out of the way, let alone remove a directory. Upload avoids `move_to` and `append` for that reason
  and because the app-server applies no workspace clamp to either.
- Whether a path may be touched at all is the BFF's decision, not upstream's: the app-server resolves a
  path anywhere it is given, so the clamp, the symlink walk and the floor live here.

## Requirements

### Requirement: Every browser file command is clamped to the workspace root

The BFF SHALL refuse a path-bearing session command whose path field is not an absolute path under
`/work`, and SHALL leave an absent field to the app-server — with the path-carrying field looked up per
command, because the field name is not uniform.

#### Scenario: A browser reaches outside the workspace

- **WHEN** a session sends `read_file` (or `write_file`, `get_tree`, `grep_in_files`, `skill_enable`,
  `search_branches`) with a path of `/root/.letta/settings.json` or `/etc/passwd`
- **THEN** the command is refused with a human-readable reason and never reaches the app-server
- **AND** a relative path is refused outright rather than resolved, because the app-server would
  interpret it against its own cwd

#### Scenario: A symlink under the workspace pointing out of it

- **WHEN** a download or delete is asked for a path with a symlinked component
- **THEN** the component-wise symlink walk refuses it before anything is followed, and the resolved
  `realpath` is re-clamped inside the workspace before the filesystem is touched

### Requirement: A tree listing is joined to its root the same way by client and BFF

`get_tree` SHALL be treated as returning paths relative to the root it was given while every other file
command is given an absolute path, and the join SHALL behave identically in the web client and in the
BFF's mtime augmentation.

#### Scenario: Navigate into a folder

- **WHEN** Files asks for `get_tree` with `path: "/work/agent-x"` and gets entries like
  `notes/todo.md`
- **THEN** the client shows them under `/work/agent-x/notes/todo.md`, and a later `read_file` of that
  joined path succeeds
- **AND** a root of `/` still joins correctly — stripping its trailing slash must not produce
  root-relative paths that the workspace clamp then refuses

#### Scenario: The listing asks for one level

- **WHEN** the pane loads a directory with `get_tree {depth: 1}`
- **THEN** only that directory's immediate entries are listed, and the pane's Up control is clamped so it
  cannot walk above `/work` and leave a listing on screen with no way back down

### Requirement: Modification times and sizes come from the BFF's own mount

Because `get_tree` carries neither mtime nor size, the BFF SHALL augment a tree response with real
`stat()` results read from its own read-write bind of the same host directory, at the same absolute path
the app-server reported.

#### Scenario: Sort by modified

- **WHEN** the operator sorts a folder by modified time or size
- **THEN** the values are the real ones from the filesystem, not placeholders, and a path the stat fails
  on keeps the entry as upstream returned it rather than dropping the row
- **AND** the mount is read for `stat()` and for nothing else in the Files pane — it lists no directory
  itself, so it cannot show an entry `get_tree` would not have

### Requirement: Workspace search is ripgrep-shaped, and the parameter is `query`

The Files search SHALL call `grep_in_files` with `query` (not `pattern`), scoped to the current folder,
and SHALL report the results it gets — knowing that the wrong key produces no response at all rather than
an error.

#### Scenario: Search a folder

- **WHEN** the operator types a pattern and searches
- **THEN** `grep_in_files {query, cwd: <folder>, max_results: 200}` is sent and the returned matches are
  listed with their file and line
- **AND** a request sent with the key `pattern` would hang rather than fail, which is why the field name is
  asserted rather than guessed

#### Scenario: The file search cannot see

- **WHEN** the term occurs only in a hidden or git-ignored file
- **THEN** it is not found: the command follows ripgrep's defaults, which skip hidden and ignored files —
  a limitation of the surface, not a broken search

### Requirement: Removal is the BFF's own verb, guarded in a fixed order

Because the protocol has no delete, rename or move, Files' trash SHALL remove a path through the BFF's own
read-write bind of the workspace, and the guard SHALL run in the order that makes it safe: session,
lexical clamp, the floor, the symlink walk, the `realpath` re-check, then the removal.

#### Scenario: Delete a file or a folder

- **WHEN** a signed-in user confirms the delete of `/work/agent-x/scratch/old-run`
- **THEN** it is removed recursively — a folder takes its contents — and nothing is sent upstream
- **AND** the response names the resolved path and whether it was a file or a directory

#### Scenario: The floor under the delete

- **WHEN** the path is `/work` itself, or a direct child of it (an agent's own directory, which is a live
  runtime's cwd and the whole listing the pane is showing)
- **THEN** the request is refused with the reason, whatever spelling the path used — the floor is drawn by
  depth, checked once lexically and once against the resolved path

#### Scenario: The tree changes while the delete is prepared

- **WHEN** a path component becomes a symlink between the guard's checks and the removal
- **THEN** the final `realpath` comparison fails and the message says the path changed while it was being
  deleted and nothing was removed
- **AND** an unauthenticated caller gets 401 and a nonexistent path gets 404, before any removal is
  attempted

### Requirement: Files in and out are HTTP, not frames on the upstream socket

Large bytes SHALL cross through the BFF's own HTTP routes rather than through the single upstream
WebSocket: a download SHALL stream from the mount, and an upload SHALL turn raw bytes into one base64
`write_file`.

#### Scenario: Download a large file

- **WHEN** the operator downloads a workspace file from inside the container
- **THEN** it is streamed from the BFF's mount with a content-disposition naming the file, and the bytes
  never enter the BFF's heap or the shared socket
- **AND** `?inline=1` asks for a viewable response, which only PDFs and raster images actually get
- **AND** a file over the cap is refused with 413 saying the limit, before the whole file is read

#### Scenario: Upload a photo from a phone

- **WHEN** the operator picks a file in Files and confirms the name
- **THEN** the bytes are POSTed raw and written with a single base64 `write_file`, which creates the parent
  directory and answers with the bytes written
- **AND** the name must be a plain filename in the current folder — any separator, traversal component or
  absolute path is refused — and it must not collide with an existing entry, because there is no rename to
  fix up a silent auto-suffix
- **AND** each direction is capped at 25 MB with two in flight, because this process owns the only
  upstream connection and an OOM here cancels every turn running

#### Scenario: Create a new file

- **WHEN** a name typed into the New file sheet contains a `/`
- **THEN** it is refused rather than turned into directories, since `write_file` does `mkdir -p` on the
  parent; nested paths are made by navigating first

### Requirement: An agent's web app is reachable only on the published port range

A server an agent starts inside the app-server container SHALL be reachable from the network only on the
published agent-app port block, SHALL have no authentication in front of it, and SHALL never have repo
files bind-mounted into it. The block is published only when `AGENT_APPS_PUBLISHED=on`; its default is
`off`, and with it off no agent-app port is published and the `serving-web-apps` skill SHALL say the
feature is off rather than name a range.

#### Scenario: An agent previews what it built

- **WHEN** an agent starts a web server on a port in `AGENT_APP_PORTS`, having been told by the
  `serving-web-apps` skill which ports the network can reach
- **THEN** the user opens it on that port on the host address given by `AGENT_APP_HOST`, and a server on
  any other port is unreachable from outside the container
- **AND** anyone who can reach the bind address can open it, so the bind is the operator's door to narrow
- **AND** the process dies with the container — a durable app is not what this surface promises

#### Scenario: The block is off, which is the default

- **WHEN** the stack is configured with no `AGENT_APPS_PUBLISHED` and an agent starts a web server anyway
- **THEN** nothing outside the container can reach it, and the installed `serving-web-apps` skill says the
  feature is off and names the variable to set rather than naming ports an agent could not use
- **AND** the BFF says in its boot log that agent apps are not published, with the variable to set

#### Scenario: Nothing from the repo is mounted in

- **WHEN** the stack is deployed by a manager that runs Compose inside its own container
- **THEN** no repo file arrives through a relative bind mount — such a source names a path that does not
  exist on that host and mounts an empty directory silently — so anything from this repository travels in
  an image instead

### Requirement: What agents install lands in one durable directory that is appended to PATH

The app-server image SHALL point each package manager's install prefix at `/opt/agent-tools` — the `tools/`
directory under the state root — and append its bin directories to `PATH`, so installed tools survive a
recreate without displacing what the image ships.

#### Scenario: A recreate does not uninstall anything

- **WHEN** an agent installs a tool with npm, cargo, go or uv and the container is later recreated
- **THEN** the tool is still present and still on `PATH`, because it landed on the `tools/` bind mount and
  not on the container layer
- **AND** the bin dirs are appended, never prepended, so an agent's own global install cannot replace the
  pinned server or the coding shims that resolve through `PATH`

#### Scenario: A login shell resets PATH

- **WHEN** a command runs through `bash -lc`, which re-sources `/etc/profile` and its `PATH` reset
- **THEN** the agent-tools directories are appended again by the image's `profile.d` script, so the tools
  an agent installed are still found

### Requirement: The agent-app port block is one configuration that cannot drift

`AGENT_APPS_PUBLISHED` (`on`/`off`, default `off`) and `AGENT_APP_PORTS` (a port or an `N-M` range,
default `3000-3099`) SHALL be the only two decisions about the block, and what Compose publishes, what the
app-server environment hands agents as `$AGENT_APP_PORTS`, and what the BFF treats as an agent-app port
SHALL all come from them, so nothing in the app still assumes the literal 3000-3099.

#### Scenario: One range everywhere

- **WHEN** the operator sets `AGENT_APPS_PUBLISHED=on` with `AGENT_APP_PORTS=4100-4119`
- **THEN** Compose publishes exactly those host ports, the app-server's `$AGENT_APP_PORTS` names the same
  range, and the BFF's same-origin rule refuses a loopback Origin on one of those ports

#### Scenario: The host side moves alone

- **WHEN** a second stack on the same machine sets `AGENT_APPS_HOST_PORTS` to a range of the same length
  as `AGENT_APP_PORTS`
- **THEN** the container side and what agents are told stay where they are, and the BFF defends the host
  ports a browser actually reaches

#### Scenario: A range nobody can honor stops the stack

- **WHEN** `AGENT_APP_PORTS` is neither a port nor an ordered `N-M` pair, or names a port outside 1-65535
- **THEN** Compose refuses the mapping at parse time, before a container is created, and the BFF refuses
  to boot with a message naming the variable and the shape it wants rather than the bad value alone

#### Scenario: A block too wide to be a decision is refused by the app, not by Compose

- **WHEN** `AGENT_APP_PORTS` spans more than 1024 ports, or `AGENT_APPS_HOST_PORTS` is a different length
  than `AGENT_APP_PORTS`
- **THEN** the BFF refuses to boot and names the variable — and the residual is stated plainly: Compose
  would publish every one of those ports before any of our code runs, so a `1-65535` sits bound while the
  BFF refuses to serve, loudly and in the log, rather than quietly serving through 65 535 open ports

#### Scenario: The block opens no door around the route and sign-in checks

- **WHEN** `AGENT_APPS_PUBLISHED=on` publishes the block on a non-loopback `AGENT_APPS_BIND` while
  `SIGNIN=none`, or while `ACCESS=cloudflared` says the tunnel is the only way in
- **THEN** the BFF boots and says out loud that those ports carry no authentication of their own, and the
  block reaches none of the app's own session, origin or host-bind rules

#### Scenario: A BFF that was told nothing keeps the guard

- **WHEN** the BFF runs without the block's variables at all — a host `bun run dev` beside a running stack,
  where Compose never configured it — rather than with one explicitly set to `off`
- **THEN** the same-origin rule still refuses a loopback Origin on the default range, because silence is
  not evidence that nothing is published

### Requirement: A composer attachment becomes a file the agent can open

A file attached in the composer SHALL be written into the sending agent's own workspace under
`attachments/`, through the one upload route Files → Upload already uses, and the message that follows SHALL
name the resulting paths so the agent — or a worker it launches — can open them. No second upload channel
SHALL be introduced. An attached image SHALL get that copy too, beside riding inline as a picture, and the
tray SHALL show the one pick as one row.

#### Scenario: A file picked in the composer

- **WHEN** a conversation is open, the user attaches `q4-report.csv`, and sends
- **THEN** the bytes are on disk under the agent's workspace at
  `attachments/<stamp>-q4-report.csv`, at the same absolute path inside the app-server as inside the BFF, and
  the message carries a machine block naming that path

#### Scenario: No conversation is selected

- **WHEN** nothing is selected so there is no agent workspace to write into
- **THEN** the control offers no attachment and no path is invented

#### Scenario: The write is refused

- **WHEN** the upload route refuses a file — over its cap, a symlink, too many in flight, or a short write
- **THEN** that file's chip says why, no message is sent naming a path that does not exist, and the files that
  did land keep their chips

### Requirement: Attachment limits are stated once and refused before the bytes travel

The composer SHALL allow at most 4 images and at most 4 files per message, at most 25 MB per file and at most
25 MB of files per message, SHALL refuse an over-limit pick locally before uploading it with a line naming the
file and the rule, and its per-file figure SHALL be the number the upload route already enforces. An upload
still running SHALL count towards these figures — two picks in one breath must not overset them — and a
picture's copy SHALL count as its image, not as a file.

#### Scenario: A file past the per-file cap

- **WHEN** the user picks a 41 MB archive
- **THEN** one line reads that the file is 41 MB and the limit is 25 MB, and no bytes are uploaded for it

#### Scenario: A batch that does not all fit

- **WHEN** the pick would exceed the count or the total
- **THEN** the files that fit are kept and a second line names the rule the rest broke

#### Scenario: The figure cannot drift

- **WHEN** either the composer's per-file cap or the upload route's cap is changed alone
- **THEN** a check in `bun run verify` goes red
