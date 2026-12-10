---
name: lettuce-mcp-and-mods
description: 'lettuce MCP and mod mechanics: the one shared MCP list under /root/.letta/mcp-home (why per-agent entries do not stick), http/sse tokens on bff-data and the write-only /api/mcp contract, the mcp-servers skill wrapper, the mcp_search/mcp_describe/mcp_call/mcp_call_write bridge and its readOnlyHint rule, rendering and reloading letta-code mods (resyncMods), the native web_search/fetch_webpage tools, the searxng/ddg-mcp sidecars, and the loopback-only /internal/tools route. Read before touching bff/src/mcp/, bff/src/mcp-bridge/, bff/src/internal-tools/, Settings → MCP servers or Web search, or the search sidecars.'
---

# Shared MCP list, the MCP bridge, and mods

## One shared MCP list, outside upstream's settings

Upstream MCP is per-agent (`settings.json` → `agents[].mcpServers`) and in app-server mode not native tools:
agents run `letta mcp search|tools|schema|call` through Bash, a fresh process per call. A per-agent entry
**does not stick** — the app-server rewrites the whole `agents` array from memory on any agent-setting change
(`upsertAgentSettings` → `markDirty("agents")` → `persistSettings`), and `reload` never re-reads the file
(docs/upstream-notes.md#mcp-shared-list-story).
- `bff/src/mcp/` keeps the list in `/root/.letta/mcp-home/.letta/settings.json` (never loaded by the
  app-server) under the synthetic agent `agent-local-mcp-global`. The `mcp-servers` skill's wrapper runs
  `HOME=/root/.letta/mcp-home letta mcp "$@" --agent agent-local-mcp-global`. The file sets
  `autoConversationTitlesRollbackApplied: true` — load-bearing, else `settingsManager.initialize()` persists on
  every CLI call and races our writes. That flag, not any read-only mode, is what keeps a wrapper call
  non-writing under 0.34.98's `settings-manager.ts`: upstream's new `LETTA_SANDBOX_READONLY_CONFIG` switch
  does silence every settings write, but only a sandboxed child gets it, so nothing here depends on it.
- The skill (servers named in its description, plus the wrapper) is rendered into `mcp-home/skill/` and
  `skill_enable`d (empty list → `skill_disable`) on every save and connect; no reload needed. The description names both traps (the "MCP servers
  with available tools: None" reminder; plain `letta mcp list` returning `[]`). A fresh list is empty;
  nothing is seeded (a one-time migration, `retireSeededDdgMcp` / `mcpDdgRetired`, removed the old
  duckduckgo seed, so a user re-adding it keeps it). Codex's `mcp: {inherit: true}` would forward that empty
  list, so `delegating-to-codex` tells agents to hand workers the wrapper.
- `/api/mcp` is the only browser access (an entry is a command line agent shells exec); `settings.json` is not
  readable from a browser.

## The MCP bridge (most turns use this)

`bff/src/mcp-bridge/`, the `lettuce-mcp-bridge.mjs` mod: four static-schema tools — `mcp_search`
(keyword-ranked, marks hits read-only or write), `mcp_describe`, `mcp_call` (auto; **refuses** any tool not
marked `readOnlyHint` — unmarked counts as a write) and `mcp_call_write` (`approval: "ask"`). Search-then-call
keeps prefill constant.
- The BFF is the MCP client (SDK, one session per call) for **http and sse only**; stdio servers (commands
  written for the app-server container) and subagents (no mod tools) stay on the wrapper.
- `McpCatalog` caches `tools/list` per server (refreshed on connect, MCP save, Google change, 10-min TTL);
  names are `mcp__<server>__<tool>`.
- **Images**: `textOfResult` carries a server's `image` blocks (png/jpeg/webp/gif, ≤4 per call, ≤5 MB each,
  only for a caller passing `images: true`) into `ToolAnswer.images`; the mod writes them under `mcp/` in the
  agent's workspace and returns them as image content. Dropped ones read `[image content omitted …]`; curated
  Google tools ask for none.
- **Test fixture** `scripts/mcp-image-server.ts --port <free>` (log to a file, background) serves a chart;
  wait until a GET answers 405 `POST only`, not a fixed `sleep`. `Unable to connect` / `socket connection was
  closed unexpectedly` = the fixture is down or threw: read its log before blaming the wire.

**Secrets are not in the shared list.** An http/sse server's bearer and custom headers live on `bff-data`
(`bff/src/mcp/credentials.ts`, `MCP_CREDENTIALS_FILE`, 0600) — agent shells mount letta-home rw as uid 0.
- They meet a server in one place: `McpCatalog`'s `servers` port in `index.ts` runs `withCredentials`, and
  every bridge and Google call takes its server from the catalog. Each entry is tied to the **origin** it was
  entered for; a URL now pointing elsewhere gets no headers until re-entered.
- Cost: `letta mcp` reads only the shared file, so subagents get 401 from such servers; the skill lists them
  as `<name> (mcp_* tools only)`. A stdio server's `env` stays in the shared file (the process runs in the
  app-server), write-only in the API.
- **`/api/mcp` is write-only for secrets**: GET returns `bearer` / `headerNames` / `envNames`
  (`publicMcpServers`), never values; PUT per secret: blank = keep, value = replace, omitted = remove, `was`
  carries a rename (`resolveMcpUpdate`, inside `service.ts`'s `queued` chain). The editor sends untouched
  servers back as keep-everything (`web/src/lib/mcp.ts` `keepAll`) — an omitted server loses its secrets.
  Headers hand-written into the shared file move to `bff-data` on connect (`migrateFileHeaders`, logged by name
  only), except `${VAR}` placeholders, which `letta mcp` expands from the app-server env.

## Mods

A **mod** is upstream's way to add a client tool: a file in `/root/.letta/mods/` whose default export calls
`letta.tools.register(...)` (`src/mods/mod-sources.ts`, `mod-engine.ts`). Listener turns get mod tools
whatever the toolset (`tools/manager.ts` `capturePreparedToolExecutionContext`) — chats, crons, channels;
**subagents and Codex workers do not**.
- **Mods are thin; the BFF does the work** (`bff/src/internal-tools/`). `renderToolsMod` emits plain ESM (no
  npm imports) whose tools POST args to `http://127.0.0.1:8080/internal/tools/<name>`, handled in `Bun.serve`
  before Hono and answering **loopback clients only** (`internal-tools/http.ts`) — the app-server namespace,
  which reaches every sidecar anyway; a browser gets 404. `/internal/web-tools/{search,fetch}` remain aliases.
- Each tool is `approval: "auto"` (never prompts) or `"ask"` (`requiresApproval` + `approvalPolicy: "ask"`:
  Standard/Strict prompt, Unrestricted runs — `permissions/checker.ts`). An `ask` tool in an unattended cron
  turn under Standard waits for an approval. Since 0.34.98 a **CodeMode** script can reach an `ask` tool too:
  `code-mode.ts` hands the script scope the approval callback the listener turn put in its runtime context
  (`websocket/listener/turn-approval.ts`), so the ordinary approval frame goes out and the call runs only on
  an allow — `mcp_call_write` and the Gmail writes are reachable from a script but still gated. Workflow and
  `Monitor` scripts do **not** get that callback (`workflow.ts`, `monitor-script.ts` call the script scope
  without one), so for them an `ask` tool is still a hard refusal, as before. And an unattended turn whose
  CodeMode script asks now blocks on an unanswered card instead of failing fast — the same trap a direct `ask`
  call in a cron turn already was. A mod an agent is disabled from stays unreachable from a script whatever
  the mode (`mods/tool-registry.ts`).
- Three mods: `lettuce-web-tools.mjs`, `lettuce-google-tools.mjs`, `lettuce-mcp-bridge.mjs`.
- **A renamed mod is stubbed, not deleted**: `syncMods` overwrites paths in `RETIRED_MOD_PATHS`
  (`bff/src/index.ts`, the old `letta-ui-*.mjs`) with `RETIRED_MOD_SOURCE` (registers nothing). Remove both once
  every install has synced.
- **Loading has no file watch**: global mods load on the first client connection (the BFF's, `app-server.ts`
  `getStartupReady`) and on `execute_command reload`, which needs an agent runtime. `resyncMods` (`index.ts`)
  renders all three, writes only changed files (`internal-tools/install.ts` `syncMods`) and sends **one**
  `reload` in the first agent's `default` conversation (retried every 30 s while no agent exists) — on connect,
  on a Web search or MCP save, and 4/12/30 s after a Google change. An app-server restart needs no reload.

## Web search and page reading

Upstream's `web_search` / `fetch_webpage` are Letta-*server* tools, impossible on our local backend
(`serverSideToolManagement: false`), so ours are a mod of the same names.
- **Search**: the `searxng` sidecar (`docker/searxng`, pinned `SEARXNG_VERSION`). Its settings are baked
  **outside** `/etc/searxng` (a declared VOLUME; compose carries the anonymous volume across recreates, so
  edits there never land). General engines kept: bing, duckduckgo, yahoo (`keep_only` also holds wikipedia and
  the it/science verticals). Dropped: brave (cloaking redirects → hostless URLs, searxng/searxng#6971), qwant
  (CAPTCHA), mojeek (inactive), google (needs JS). duckduckgo is unverified from a residential IP — a silent
  engine costs nothing. wikipedia needs `general.contact_url` and answers in `infoboxes`, which the BFF
  ignores. SearXNG down or every engine failed → ddg-mcp's `search`.
- **Pages**: ddg-mcp's `fetch_content` in markdown mode (`web-tools/ddg.ts`, one session per call); the sidecar
  keeps the rate limiter (30 searches / 20 fetches per minute) and page cache and fetches from its own
  container. `DDG_REF_URL_THRESHOLD: "0"` (real URLs, not `ref://`); the Host header must stay `ddg-mcp:8000`
  (its `--allowed-hosts` guard).
- **Settings → Web search** (`/api/web-tools/*`, `/root/.letta/web-tools/lettuce.json`): a switch (off renders
  a mod that registers nothing), backend status, a test search, and mod load errors from
  `/root/.letta/mods/diagnostics/latest.json` (errors only). The `search` token gates it like every feature.
