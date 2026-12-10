# mcp-and-web-tools

## Purpose

Agents reach outside the container through two families of native tools the BFF owns: the MCP servers
the operator configures in Settings → MCP servers, and the web tools (`web_search`, `fetch_webpage`)
behind Settings → Web search. Both exist because upstream's own path is unusable here: its MCP list is
per-agent and lives in a settings file the app-server rewrites from memory, and its
`web_search`/`fetch_webpage` are Letta-*server* tools that a local backend cannot have. So the BFF keeps
one shared MCP list in a file the app-server never loads, publishes it to agents as a skill and as four
native bridge tools, and answers every tool call itself over a loopback-only route. The capability is
that arrangement and its secrets: which servers exist for whom, where a token may be stored such that
no agent can read it, how a mod is rendered and reloaded, and what a settings screen can and cannot
learn about what is saved.

## Where it lives

- `bff/src/mcp/settings.ts` — `MCP_HOME` (`/root/.letta/mcp-home`), `MCP_SETTINGS_PATH`, the synthetic
  `GLOBAL_MCP_AGENT = "agent-local-mcp-global"` under `LOCAL_BASE_URL = "local:/data/local-backend"`,
  `validateMcpServers` (transport-required fields, duplicate names), `renderMcpSettings` (whole-file
  render, `autoConversationTitlesRollbackApplied: true`).
- `bff/src/mcp/service.ts` — `loadMcpServers`, `saveMcpServersFromEditor`, `updateMcpServers`,
  `ensureMcpServers` (boot/connect pass: create the file, migrate hand-written headers, re-render the
  skill) and the single mutation `queued` chain.
- `bff/src/mcp/credentials.ts` — `McpCredentialsStore` (`MCP_CREDENTIALS_FILE` on `bff-data`, 0600),
  `credentialsFor` / `withCredentials` (origin-tied), `publicMcpServers` (names and flags only),
  `resolveMcpUpdate` (keep / replace / remove, `was` for renames), `migrateFileHeaders`.
- `bff/src/mcp/skill.ts` — the rendered `mcp-servers` skill and its `scripts/mcp.sh` wrapper.
- `bff/src/mcp-bridge/` — `catalog.ts` (`McpCatalog`, 10-min TTL, `qualifiedName`, `publicSchema` hides
  `user_google_email`), `client.ts` (`isBridgeable`: http and sse only; `MAX_IMAGES_PER_CALL = 4`),
  `tools.ts` (`BRIDGE_TOOL_SPECS`, `picturePath`, Google-aware handlers).
- `bff/src/internal-tools/` — `mod.ts` (`renderToolsMod`, `MODS_DIR = /root/.letta/mods`,
  `AGENT_ID_HEADER`), `http.ts` (`handleInternalTools`, loopback + no-`Origin` rule,
  `MAX_IN_FLIGHT = 8`), `install.ts` (`syncMods`, `RETIRED_MOD_SOURCE`), `mod-diagnostics.ts`.
- `bff/src/web-tools/` — `mod.ts` (`web_search` / `fetch_webpage` specs), `service.ts` (SearXNG first,
  ddg-mcp fallback; pages only via ddg-mcp), `searxng.ts`, `ddg.ts`, `status.ts`, `install.ts` /
  `settings.ts` (`/root/.letta/web-tools/lettuce.json`), `routes.ts` (`/api/web-tools/*`).
- `bff/src/index.ts` — `GET`/`PUT /api/mcp`, `renderAllMods`, `resyncMods`, `RETIRED_MOD_PATHS`,
  `/internal/tools/<name>` answered before Hono.
- `docker/compose.yml` — `SEARXNG_URL`, `DDG_MCP_URL`, the `searxng` and `ddg-mcp` sidecars (both
  `profiles: ["search"]`, no `ports:`), `bff-data`.
- Web: Settings → MCP servers (`web/src/lib/mcp.ts` `keepAll`) and Settings → Web search.

## Upstream boundary

- A **mod** is upstream's supported way to add a client tool — a file in `/root/.letta/mods` whose
  default export registers tools. We rely on two of its guarantees: listener turns (chats, crons,
  channel turns) get mod tools whatever the toolset preference, and subagents do not. Global mods load
  on the first client connection and afterwards only on `execute_command reload`; there is no file
  watch, which is why every mod change costs the BFF exactly one reload.
- `letta mcp search|tools|schema|call` is upstream's CLI, run from an agent shell: a fresh process that
  reads a settings file and connects per call. That is the whole reason the shared list is a file — and
  why the BFF never has to keep a session to those servers for the shell path.
- The protocol has no delete verb. "No servers", "no tools" and "that mod was renamed" are all rendered
  as a file that registers nothing or unlinks itself, never as a removed file.
- What the search sidecars return is third-party text: results, page content and MCP tool output are
  labelled untrusted in every tool description, and nothing here treats them as instructions.

## Requirements

### Requirement: The MCP list is one shared file the app-server never loads

The configured servers SHALL live in `/root/.letta/mcp-home/.letta/settings.json`, which the
app-server never reads, under the synthetic agent id `agent-local-mcp-global` — because the
app-server's own per-agent `settings.json` is rewritten from memory on any agent-setting change and
would silently drop an entry written from outside. The BFF SHALL be its only writer and SHALL render it
whole, one mutation at a time. A read-only CLI run SHALL leave the file byte-identical.

#### Scenario: A server configured once is visible to every agent

- **WHEN** any agent runs the `mcp-servers` skill's wrapper, which sets `HOME=/root/.letta/mcp-home`
  and passes `--agent agent-local-mcp-global`
- **THEN** `letta mcp list` reads the shared file fresh and answers every configured server, with no
  per-agent setup and regardless of what the agent's own settings hold
- **AND** pinning, creating or reconfiguring an agent does not remove those entries

#### Scenario: A fresh install starts empty

- **WHEN** the BFF connects for the first time and the settings file does not exist
- **THEN** it creates the file with an empty list and disables the `mcp-servers` skill, seeding nothing

#### Scenario: A read from an agent shell does not rewrite the list

- **WHEN** `letta mcp list` runs against the shared home and the file's hash is taken before and after
- **THEN** the hash is unchanged, so the app-server's own startup cannot have raced the BFF's write

### Requirement: Agents learn the list from a rendered skill whose description names the servers

After every save of the list and on every upstream connect the BFF SHALL render the `mcp-servers` skill
into the MCP home — server names in its frontmatter description, the wrapper in `scripts/mcp.sh` — and
link it globally with `skill_enable`, or `skill_disable` it when the list is empty. No reload SHALL be
needed: skills are read from disk each turn.

#### Scenario: A save reaches every agent's next turn

- **WHEN** the operator adds a server in Settings → MCP servers
- **THEN** the skill is rewritten with the new name in its description and enabled, and an agent's next
  turn lists it among its skills
- **AND** because upstream's own reminder reads the per-agent list and says "None", the description says
  to ignore that reminder and plain `letta mcp`

#### Scenario: The last server is deleted

- **WHEN** the editor saves an empty list
- **THEN** the skill is unlinked with `skill_disable` — the protocol cannot delete the file, so an
  agent is never offered a skill that names no server

### Requirement: The bridge gives agents four native tools, and only the server marks a call a write

The BFF SHALL act as the MCP client for `http` and `sse` servers only and expose `mcp_search`,
`mcp_describe`, `mcp_call` and `mcp_call_write`; a tool SHALL count as read-only only when the server
annotated it `readOnlyHint: true`, so an unmarked tool is a write.

#### Scenario: Search-then-call instead of one tool per MCP tool

- **WHEN** an agent calls `mcp_search` with a description of what it wants to do
- **THEN** it gets ranked hits named `mcp__<server>__<tool>`, each marked `[read-only]` or `[writes]`,
  and the reply names the next call to make
- **AND** the tools registered in every turn stay four no matter how many tools the servers have

#### Scenario: A tool the server did not mark read-only

- **WHEN** an agent runs `mcp_call` on a tool whose `tools/list` entry carries no `readOnlyHint`
- **THEN** the call is refused with an answer saying it can change things and naming
  `mcp_call_write` with the same arguments
- **AND** `mcp_call_write` carries `approval: "ask"`, so the user is asked in Standard and Strict
  permission modes and it runs unattended only under Unrestricted

#### Scenario: A stdio server stays on the shell wrapper

- **WHEN** the list holds a stdio server
- **THEN** the bridge does not list or call it — its command is written to run in the app-server
  container — and the skill's wrapper is the only path to it, as it is for subagents, which get no mod
  tools at all

### Requirement: A remote server's secrets are the BFF's, tied to the origin they were entered for

Bearer tokens and custom headers for `http`/`sse` servers SHALL be stored on the `bff-data` volume and
never in the shared list, which every agent shell can read; a saved entry SHALL apply only while the
server's URL still points at the origin it was saved for. In the API they SHALL be write-only: GET
answers names and flags, PUT says keep, replace or remove per secret.

#### Scenario: An agent looks for a token it could send away

- **WHEN** an agent shell reads the whole mounted state tree, including the shared MCP settings file
- **THEN** no bearer token or secret header is there, so the only way a call carries one is the BFF
  connecting to that server

#### Scenario: A saved server starts pointing somewhere else

- **WHEN** an editor keeps the blank token field of a server whose URL now names a different host
- **THEN** the save is refused with "the URL now points at a different host — re-enter the bearer token",
  and no saved secret is sent to the new host

#### Scenario: Editing one server among many

- **WHEN** the editor saves a list whose untouched servers are each sent back as "keep everything"
- **THEN** their secrets survive, and a PUT that simply omitted them would remove them

#### Scenario: A header that is a reference, not a secret

- **WHEN** a server's shared-file header holds upstream's `${VAR}` placeholder
- **THEN** it stays in the shared file, where only `letta mcp` can expand it from the app-server's
  environment, and the editor shows it like any saved header

### Requirement: Every mod is rendered whole, written only when it differs, and reloaded once

On connect and after any change to web-tools settings, the MCP list, Agent → Tools access, the Google
policy or the model list, the BFF SHALL render every mod, write only the files whose content differs,
and send at most one `execute_command reload` for the batch, retrying the reload while no agent runtime
exists to carry it.

#### Scenario: A switch-off is a mod that registers nothing

- **WHEN** the stored web-search switch is off
- **THEN** the web-tools mod is rewritten to an `activate()` that registers no tool — the protocol
  cannot delete the file — and one reload follows the save

#### Scenario: A renamed mod does not leave two copies live

- **WHEN** a mod's file path changes and an older install still holds the old name
- **THEN** the next sync overwrites that retired path with a stub module that registers nothing, in the
  same batch as the live writes

#### Scenario: Nothing changed, so nothing is reloaded

- **WHEN** a mod sync runs and every rendered file already matches the file on disk
- **THEN** no write and no reload happen, and the answer is "unchanged"

### Requirement: The tools' work runs in the BFF, reached only from inside the container

`POST /internal/tools/<name>` SHALL be answered only for a loopback client that sends no `Origin`
header, outside the session middleware, with at most eight calls in flight; everything else SHALL get a
404 as if the route did not exist.

#### Scenario: A mod calls its tool

- **WHEN** a mod POSTs its arguments from the app-server process, carrying the agent and conversation
  id headers
- **THEN** the handler runs in the BFF — where the MCP client, the search backends and the sidecars are
  reachable — and its `ToolAnswer` comes back as JSON

#### Scenario: Something that is not a mod arrives

- **WHEN** the request comes from a non-loopback address, or carries an `Origin` header a browser would
  have added, or names no registered tool, or is not a POST
- **THEN** it is answered 404 with no hint that anything is served there
- **AND** a ninth concurrent call is refused with "Too many tool calls at once"

### Requirement: web_search runs SearXNG first with ddg-mcp behind it, and fetch_webpage runs on ddg-mcp alone

`web_search` SHALL query the `searxng` sidecar and fall back to ddg-mcp's `search` when SearXNG is
unreachable or every engine failed; `fetch_webpage` SHALL read pages through ddg-mcp's `fetch_content`
in markdown mode, which fetches from its own container. Every failure SHALL come back as a readable
tool answer, never a thrown request.

#### Scenario: Every search engine is blocked

- **WHEN** SearXNG answers with all engines unresponsive
- **THEN** the search is retried against ddg-mcp, and only if that fails too does the agent get an error
  naming both reasons
- **AND** an empty-but-successful SearXNG answer is reported as "No web results", not as a failure

#### Scenario: A long page

- **WHEN** `fetch_webpage` is called on a page longer than the requested maximum
- **THEN** the answer carries that part of the markdown and names the `start_index` to continue from,
  and closes with the note that the content is third-party text

#### Scenario: Settings proves the backends without starting a turn

- **WHEN** Settings → Web search runs a test search
- **THEN** it goes through the same code an agent's `web_search` goes through, and the status line
  reports each sidecar up / down / off

### Requirement: The web-search switch is a file on the app-server, and its routes report what the mod could not load

The switch SHALL be stored as `/root/.letta/web-tools/lettuce.json`, written through the upstream file
channel, and saving it SHALL re-sync the mods; `GET /api/web-tools/status` SHALL also surface the mod
load errors letta-code recorded in its own diagnostics file.

#### Scenario: The mod failed to load

- **WHEN** the app-server's mod diagnostics hold an error for the web-tools file
- **THEN** Settings shows it as `<phase>: <message>`, while a clean load shows nothing — a good load
  writes no diagnostics

#### Scenario: A save the app-server cannot see yet

- **WHEN** the switch is saved while the upstream connection is not ready
- **THEN** the route answers 503 "App-server is not connected" rather than writing to nowhere

#### Scenario: The seeded search server is retired once

- **WHEN** an install that once had `duckduckgo` seeded into its MCP list comes up with the native tools
- **THEN** that entry is removed exactly once, recorded in the same settings file, and a server the
  operator adds back afterwards is left alone

### Requirement: The searxng sidecar runs the build its pin names, in every place a pin is named

The `SEARXNG_VERSION` literal SHALL be written in every place it takes effect — the `searxng` build arg and the
BFF's env line in `docker/compose.yml`, and the defaults row in `docs/CONFIGURATION.md` — and a deployed
sidecar SHALL run that build, so the version an operator can read is the one answering searches.

#### Scenario: The pin is checked against the running sidecar

- **WHEN** the stack is deployed after a `SEARXNG_VERSION` bump and its sidecar is rebuilt
- **THEN** the container's own startup line names the new build, and `printenv SEARXNG_VERSION` in the BFF
  container is the same string, because one compose variable feeds the image and the BFF's component list
- **AND** `bun run check-version-pin` exits non-zero if any of the three places is left behind

#### Scenario: The engine list travels inside the image

- **WHEN** a deployment recreates the sidecar without rebuilding its image
- **THEN** it serves the engine list baked into the old image whatever the pin now says, since
  `docker/searxng/settings.yml` is copied in at build time and never mounted — which is why a bump names the
  search container as rebuilt, not merely restarted

### Requirement: SearXNG answers the JSON contract the BFF parses, on the engines the image keeps

The private instance SHALL answer `/search?format=json` with `results[]` (usable `url`, `title`, `content`,
`engines`) and `unresponsive_engines` as `[engine, reason]` pairs — the shape
`bff/src/web-tools/searxng.ts` parses — and its image settings SHALL keep only engines that answer from a real
IP with clean URLs. Which engines qualify is policy recorded in `docker/searxng/settings.yml`; that the answer
still parses is this requirement.

#### Scenario: A search after a sidecar bump

- **WHEN** `web_search` runs against the bumped sidecar
- **THEN** the answer comes from SearXNG itself rather than from the fallback, names the engines whose results
  came back, and carries usable links — no `http:///` hostless URL among them

### Requirement: A tool that needs approval is reachable from a script only by asking

A CodeMode script SHALL be able to call a tool upstream marks as needing approval — among them the BFF's
own `approval: "ask"` mod tools — but only by asking: the app-server SHALL emit the ordinary approval
request over the connection that owns the turn and SHALL run the call only on an allow decision. A script
with no way to ask — a workflow or `Monitor` script, or a headless `-p` run with no socket — SHALL fail
with the reason rather than run.

#### Scenario: A script's write asks first

- **WHEN** a CodeMode script calls a tool that needs approval during a browser-owned turn
- **THEN** the browser shows the same approval card it shows for any other call, naming the tool and its
  input
- **AND** the script continues only after an allow, and reports the denial's reason after a deny

#### Scenario: A script with no way to ask refuses

- **WHEN** the same call is attempted from a workflow or `Monitor` script, or from a headless run with no
  socket to prompt on
- **THEN** the tool is not executed and the script receives an error naming the tool and the reason

#### Scenario: Disabling and unattended turns keep their meaning

- **WHEN** an agent's per-agent settings disable the mod that owns the tool, or the turn is an unattended
  cron turn under a mode that asks
- **THEN** the script cannot reach the tool whatever the approval mode, and the cron turn's pending approval
  waits for a browser rather than being waved through
