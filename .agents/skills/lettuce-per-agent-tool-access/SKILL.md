---
name: lettuce-per-agent-tool-access
description: 'lettuce per-agent tool access: agent-tool-access.json on bff-data and the three letta-code hooks that carry it — mod `isEnabled(ctx)` hides a tool, `letta.permissions.register` denies a `Handoff` with `harness` codex/claude-code (or legacy `subagent_type`) and SendAgentMessage follow-ups, and the x-letta-agent-id header on every mod call — plus the `parent:` tag chain that reaches subagents, and Remote Pi''s separate per-agent record. Read before touching bff/src/agents/tool-access.ts, the policy mod, the MCP bridge''s per-agent filtering, or the Agent tab''s Tools section. Availability, not isolation.'
---

# Per-agent tool access (the Agent tab's Tools section)

Settings → Codex workers, Claude Code workers, Google and Remote Pi decide what exists; each agent can be cut
down from there (Google full / read-only / off; Codex, Claude Code, Remote Pi allowed / blocked), through the
mods, with no upstream change. Each family is gated by its compose token and its stored switch (`pi` is a
BFF-side virtual token: off, `bff/src/pi/routes.ts` answers 404 and `web/` hides the section). The record is
`agent-tool-access.json` on `bff-data` (`bff/src/agents/tool-access.ts`, non-default entries only); a save
re-renders the mods and sends one `reload`. Three upstream hooks (0.33.3) carry it:

- **Hiding a tool**: `letta.tools.register({ isEnabled(ctx) })` runs per turn with `ctx.agent.id`
  (`filterAvailableModToolsRegistry`); `renderToolsMod`'s `hidden` map bakes agent → tool names in, and a
  hidden tool is left out of that turn's schemas.
- **Denying a call**: `letta.permissions.register({ check(event) })` sees `event.agentId` and `event.args`;
  its `deny` replaces the built-in decision in `checkPermissionWithHooks` in **every** mode, Unrestricted
  included. A worker is not a tool of its own — it is a `Handoff` naming `harness: "codex"` /
  `"claude-code"` (before 0.34.90 `subagent_type` on Task/Agent, still matched), plus `SendAgentMessage` to
  `codex_<uuid>` / `claude_<uuid>` — so `lettuce-agent-policy.mjs` (`bff/src/codex/policy-mod.ts`) matches on
  arguments, not tool names.
- **Reaching a subagent**: a subagent is a real agent tagged `parent:<parent id>`, absent from the baked
  lists, and since 0.34.4 it can nest and start workers. For an unseen id the policy mod asks
  `GET /internal/agent-access/<agentId>` (loopback-only, `internal-tools/http.ts`); the BFF walks `parent:` tags
  over the upstream connection (`bff/src/agents/ancestry.ts`, cached like agent names) and applies
  `inheritAccess`: a family is on only if every ancestor has it on; Google takes the narrowest level. No BFF
  answer denies nothing — the baked lists still cover agents that existed at render time.
- **Knowing the caller**: every mod call sends `x-letta-agent-id` (`internal-tools/mod.ts`), surfaced as
  `ToolCallContext`. The MCP bridge filters its catalog per agent (`toolsForAgent`: off drops the Google
  server, read-only drops its writes); curated Google handlers re-check in case a mod is stale. No header = the
  default.

**Availability, not isolation**: shells are unconfined, so a blocked agent can still reach `google-mcp:8000`,
the global `mcp-servers` wrapper (not narrowable per agent), or `codex` / `claude` on PATH. Entries of
deleted agents are not pruned (harmless).

**Enable/disable has one home: `agent-tool-access.json`**, written only by the section's chip box, so a pane
and a box never disagree. Other per-agent records must not grow an `enabled` field. Remote Pi's is
`$PI_DIR/agents.json` (`bff/src/pi/agent-settings.ts`): `{ agentId: { mode, host, port, user, pathPrepend,
command, workdir, model } }`, non-default only, merged over the global pi record at call time by
`PiService.settingsFor(agentId)` from the same header. A `pi_run` needs the global switch on and its agent not
blocked, then runs in *its* folder on *its* host with the global deploy key (never per-agent); `pi_send`
resolves the host from the run that made the session (`DirPiRunStore.findBySession`, `PiRunMeta.agentId`) —
a pi session id is a file on one machine.
