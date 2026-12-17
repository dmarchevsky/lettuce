---
name: lettuce-memory-and-system-prompt
description: 'lettuce memory mechanics: `agent.system` is a letta-code-managed preset (editing it opts out of refreshes; no agent tool writes it) while what an agent rewrites is persona.md in its memfs repo (Memory tab, not Agent → General); the memfs location, why no toolset can write memory (only the read-only `Memory` tool), `letta memory` having no write verb, the background memory worker, the Memory pane''s tree and graph views built from upstream''s `references[]`, and the dream run (bff/src/dream/): its fixed per-agent script, the two publish shapes on the local backend, and the persona guarantees. Read before answering "it updated its system prompt but the UI shows the old one", touching memory rendering or `web/src/lib/memory-graph.ts`, memory/persona/frontmatter validation work, or Run dream / Auto dream.'
---

# Agent memory and the two system prompts

- **Two things are called "the system prompt"; an agent can change only one.**
  - `agent.system` (Agent → General) is a letta-code-**managed** preset tracked in `settings.json`
    (`systemPromptPreset` + `systemPromptHash` + `systemPromptVersion`); `scheduleManagedSystemPromptUpdate`
    (`agent/system-prompt-versioning.ts`) overwrites it on a version bump while the hash still matches. Editing
    it sets `systemPromptPreset: "custom"` and opts out of every refresh. No agent tool writes it.
  - What an agent rewrites is `memory/system/persona.md` in its memfs (0.33.3+ "root MemFS" layout: `persona.md`
    at the repo root plus a `MEMORY.md` index, detected by that index). It is composed into context each turn
    when `memfs: true`, and shown in the **Memory** tab. "I asked it to update its system prompt and the UI
    shows the old one" — both are true, about different fields.
- **Memory lives outside every workspace and is written with ordinary file tools.** The repo is
  `/data/local-backend/memfs/<agent-id>/memory` (`$MEMORY_DIR`), never under `/work/<agent-id>`; `git log` there
  is the provenance. Since 0.33 the `memory` / `memory_apply_patch` tools are in **no toolset**
  (`tools/toolset-catalog.ts`). 0.34.7's `Memory` tool is read-only discovery of deferred memfs-v2 memory
  (`path` → that dir's `MEMORY.md` and children), present only for memfs-v2 with a root `MEMORY.md`. Agents
  write with `Edit`/`Write`/`Bash` on `$MEMORY_DIR` (the file tools pass the cross-agent guard for their own
  memory); the repo's `pre-commit`/`post-commit` hooks validate frontmatter. A background memory worker (a
  registered subagent) does upkeep and post-turn git conflict repair
  (docs/upstream-notes.md#memory-worker-internals). `letta memory` has status/diff/backup/export/pull but **no
  write verb** (its help says "use git commands").
- **The Memory pane is two views of one `list_memory` listing.** Tree (folders first, alphabetical, top level
  collapsed) or graph (`web/src/lib/memory-graph.ts`, derived in the SPA — no upstream graph command). The graph
  passes `include_references: true` and draws what comes back: letta-code
  (`websocket/listener/commands/memory.ts`) owns the `[[wiki link]]` grammar, aliases and `.md` inference, and
  **drops targets that do not exist** — a dangling link is invisible, and the SPA deliberately has no second
  parser. References come from the body **after frontmatter is stripped**. Unlinked files are hidden by default
  (the bar counts them); the force layout is ours — seeded, one run per change of file set, with
  `layoutIterations` shrinking as memory grows.
- **Dream consolidation is ours on top of upstream's `letta dream`.** `Run dream` (or an `Auto dream` cron task,
  `bff/src/dream/schedule.ts`) runs one fixed per-agent script, `$TASK_LOG_ROOT/dream/<agent-id>/run.sh`, composed
  by `bff/src/dream/run-script.ts` and rewritten on every prepare. Two carriers, one script, one `flock` on the
  agent lock: the browser's `launch_subagent` for manual runs, an app-server cron task the Tasks tab can see for
  scheduled ones. The corpus is `letta trajectories export` filtered to the agent's own sessions, newest first,
  capped at `DREAM_MAX_SESSIONS` (default 50). The publish step handles **two shapes**: the scratch agent's own
  memfs when it materializes one (copied in, `persona.md` excluded), or the local backend having handed the scratch
  the agent's own repo — then the run's own commits are the work and the `PRE_REV..HEAD` range is counted; a scratch
  that rewrote `persona.md` anyway fails the run. Each run writes `result.json`; the pane's status line reads it via
  `GET /api/agents/:id/dream`, and the launch transcript shows under Runs (`letta-background-<pid>-<rand6>` —
  `bff/src/runs/task-logs.ts` mirrors upstream's `process_manager.ts` naming exactly).
