---
name: lettuce-skill-discovery
description: 'lettuce skill-scope mechanics: the four discovery scopes (bundled, global, agent memfs, project /work/<agent-id>/.agents/skills) and their priority, why skill_enable always means global and skill_disable refuses a real directory, the bundled skills hidden from local agents, why the BFF re-implements discovery instead of reading protocol state, its read-only mounts, and what confines the reader that shows one skill's own SKILL.md (`GET /api/skills/content`: resolve through discovery, then a post-realpath root check). Read before touching bff/src/skills/, docker/agent-skills/, Settings → Global skills, the Agent → Skills tab, or anything that writes /root/.letta/skills.'
---

# How skills are discovered, listed and enabled

- **Four scopes, none per-conversation.** Discovery (`src/agent/skills.ts`, `src/agent/client-skills.ts`),
  lowest priority first: bundled (in the package: `skills/shared` + `skills/letta`), global
  `/root/.letta/skills/`, agent `~/.letta/agents/<id>/memory/skills/`, project `<cwd>/.agents/skills/` (legacy
  `<cwd>/.skills/`). Our cwd is `/work/<agent-id>`, so project scope is effectively per-agent. Symlinks are
  followed (`findSkillFiles`, realpath loop guard), so a skill linked from a git checkout stays current.
- **`skill_enable` always means global**: it validates `<skill_path>/SKILL.md` and symlinks the directory into
  `/root/.letta/skills` (`listener/commands/skills-agents.ts`). `skill_disable` only unlinks there — "Skill not
  found" for project/agent skills, and it **refuses a real directory**. So Settings → Global skills offers
  Disable only on a linked global skill (`link` in `/api/skills`) not reinstalled by the BFF (`managedBy`: the
  shipped skills and `mcp-servers`).
- **Agents can install into any scope** — shells are unconfined, so they can write `/root/.letta/skills` and
  their memory dir, and run `skill_enable`.
- **The BFF discovers skills itself**: `device_status.current_available_skills` is set only during a turn
  (`turn-setup.ts`, on a conversation runtime evicted when idle; `buildDeviceStatus` then sends `[]`) and no
  command lists skills. `bff/src/skills/` re-implements discovery (roots, override order, the frontmatter
  parser, `disable-model-invocation`, memfs `skills/` as `agent`) and serves `GET /api/skills?agent_id=&cwd=`.
  Hidden bundled set `LOCAL_AGENT_EXCLUDED_BUNDLED_SKILLS` (`image-generation`, `managing-shared-memory`,
  `working-across-computers`, `curating-memory-palace`), applied like upstream's `isSkillAvailableForAgent` at
  the end of `discoverSkills`: only a `bundled` skill with a hidden id, only for local agents, so the agent's
  own copy in a higher scope survives. Bundled skills are read over the upstream connection (cached per
  connect); every other root via the BFF's **read-only mounts** of `letta-home` and
  `letta-data/local-backend/memfs` at the app-server's paths (`list_in_directory`/`get_tree` skip symlinks,
  and every enabled skill is one). `sync-upstream.sh` watches the mirrored files. Agent → Skills and Settings →
  Global skills re-read on every `skills_updated` frame.
- **`GET /api/skills/content` reads one skill's own `SKILL.md`** (`bff/src/skills/content.ts`, for
  `web/src/components/SkillReader.tsx`). It takes `id` + `source` plus the list's `agent_id`/`cwd` and **no
  path**: the file is whatever a fresh `SkillCatalog.list` returned for that pair, then re-checked after
  `realpath` against the roots (global, `agents/`, memfs, `/work`, bundled) and for still being a `SKILL.md`. The rule is "the resolved file
  stays inside a root", never "no symlinks" — `skill_enable` links directories in by design, so a link into
  `/work` is every enabled skill and only a link out of all the roots is refused, unread. Capped at 64 KiB
  with the cut announced in the sheet's status line, and the reader covers all four scopes because both skills
  panes share `SkillRow`.
- **`skillsDirectory` is unreachable** (on `runtime-context.ts`, but no `runtime_start` field or settings
  key): a repo's own `.letta/skills` or `.claude/skills` must be symlinked into a scanned path.
- **Upstream quirk**: `permissions/analyzer.ts` `projectRegex` matches only `<cwd>/.skills/<name>/scripts/`, so
  scoped skill-script permission rules apply at the legacy path only.
- `runtime_start` with neither `skill_sources` nor `preserve_skill_sources` clears
  `scopedRuntime.skillSources`; `getSkillSources()` then falls back to `ALL_SKILL_SOURCES`. Do not "fix" it into
  an empty list.
