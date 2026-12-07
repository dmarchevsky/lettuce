# skill-scopes

## Purpose

A skill is a directory with a `SKILL.md`, and the same agent can pick one up from four different places —
inside the app-server image, in the global directory every agent shares, in an agent's own memory, or in
the conversation's working directory. Nothing in the protocol lists them: upstream publishes its skill
list only on a live conversation runtime, which is evicted between turns, so the BFF re-implements
discovery over its own read-only mounts and answers `GET /api/skills` for any agent at any moment. This
capability is that scope model and the two screens that present it: the Agent tab's Skills list, and
Settings → Global skills, where enabling means one thing — a symlink into the global directory, for every
agent — and disabling refuses anything that is not such a link.

## Where it lives

- `bff/src/skills/discovery.ts` — `GLOBAL_SKILLS_DIR` (`/root/.letta/skills`), the bundled root
  (`LETTA_BUNDLED_SKILLS_DIR`, `skills/shared` + `skills/letta`), the agent root
  `/root/.letta/agents/<id>/memory/skills`, the project roots `<cwd>/.skills` then `<cwd>/.agents/skills`,
  the memfs `skills/` root reported as `agent`, `discoverDir` (symlink-following with a realpath loop
  guard), `LOCAL_AGENT_EXCLUDED_BUNDLED`, `link` and `overrides` on a result.
- `bff/src/skills/frontmatter.ts` — the line-based parser, `disable-model-invocation`.
- `bff/src/skills/service.ts` — `SkillCatalog.list(agentId, cwd)`, the bundled cache reset on reconnect,
  `managedBy` tagging, and the `/work` clamp on `cwd`.
- `bff/src/skills/fs.ts` — `hostSkillFs` (the BFF's read-only mounts, symlinks resolved to their
  target's kind) and `upstreamSkillFs` (bundled skills, read over the connection).
- `bff/src/index.ts` — `GET /api/skills?agent_id=&cwd=`, `installShippedSkills` on connect,
  `managedSkillNames`, the `skill_enable` / `skill_disable` wrappers in the MCP io, and the read-only
  `letta-home` and `letta-data/local-backend/memfs` mounts.
- `bff/src/agent-skills.ts` — `readSkillTree`, `GLOBAL_SKILLS_DIR`, `installAgentSkills` (write over the
  upstream connection, never a bind mount).
- `docker/agent-skills/` — the skills this app ships (`delegating-to-codex`, `delegating-to-claude-code`,
  `delegating-to-remote-pi`, `image-generation`, `installing-tools`, `serving-web-apps`), baked into the
  bff image and copied from `docker/agent-skills` into it by `docker/bff.Dockerfile`.
- `bff/src/session/protocol.ts` — `skill_enable` / `skill_disable` in the browser allowlist,
  `skill_enable` requiring `skill_path`.
- Web: `web/src/components/SkillsSections.tsx` (the Agent tab's list and Settings → Global skills),
  `web/src/lib/skills.ts`, and the `skills_updated` re-read in `web/src/state/use-conversation.ts`.

## Upstream boundary

- Discovery rules are upstream's and this file mirrors them: the four roots and their priority,
  `findSkillFiles` following symlinks, the frontmatter shape, `disable-model-invocation`, and
  `isSkillAvailableForAgent`'s end-of-discovery filter that hides a set of Cloud-only bundled skills
  from local agents while letting a local agent's own copy of the same id survive. `sync-upstream.sh`
  flags the mirrored files so a rule change is noticed.
- `skill_enable` validates `<path>/SKILL.md` and symlinks the directory into the global skills directory;
  `skill_disable` removes such a link and refuses a real directory. There is no narrower scope in the
  protocol, and no command that lists skills at all.
- Upstream's only skill listing, `device_status.current_available_skills`, is filled on the conversation
  runtime and reads `[]` once that runtime is evicted — which is precisely why the BFF discovers instead
  of asking.
- The protocol's directory listings skip symlinks, so the host skill roots are read from the BFF's own
  mounts; that adds no reach (the BFF could already read those files over the connection), only the
  ability to follow a link — and every `skill_enable`d skill is one.

## Requirements

### Requirement: Skills have four scopes, resolved by id with a fixed priority

For one agent and one working directory the BFF SHALL resolve skills by id across bundled → global →
agent → project, each scope overriding the last by id and reporting what it hid, with the agent's memfs
`skills/` counted as `agent` and never displacing a project or agent skill.

#### Scenario: A project skill shadows the shipped one

- **WHEN** the conversation's `/work/<agent-id>/.agents/skills` holds a skill whose id matches a global
  one
- **THEN** `GET /api/skills?agent_id=…` lists the project copy and names `global` among its `overrides`

#### Scenario: Project scope is effectively per-agent

- **WHEN** no `cwd` is given
- **THEN** the project root defaults to `/work/<agent-id>`, and a `cwd` outside `/work` is refused with
  400 rather than scanned

#### Scenario: A skill opts out of model invocation

- **WHEN** a `SKILL.md` sets `disable-model-invocation`
- **THEN** it is excluded from the list the same way upstream excludes it from a turn

### Requirement: skill_enable always means global, and only a linked global skill can be disabled

Settings → Global skills SHALL enable by calling `skill_enable` with a directory path — which symlinks it
into `/root/.letta/skills` and therefore affects every agent — and SHALL offer Disable only for a global
skill whose root entry is a symlink (`link`), never for a real directory and never for one the BFF
reinstalls itself.

#### Scenario: Enabling a shared skill

- **WHEN** the operator enables `/work/shared-skills/my-skill`
- **THEN** the files stay where they are, a link appears in the global directory, every agent's next turn
  can use the skill, and edits to the source take effect from the next turn

#### Scenario: A global skill that is a real directory

- **WHEN** the list shows a global skill with no `link`
- **THEN** no Disable is offered — `skill_disable` takes a link name and refuses a directory — and a
  skill marked `managed by this app` or `managed by Settings → MCP` shows who owns it instead

#### Scenario: A project or agent skill is not disableable from there

- **WHEN** a skill's source is `project` or `agent`
- **THEN** it is not listed among the global ones, since `skill_disable` would answer "Skill not found"

### Requirement: Cloud-only bundled skills are hidden from local agents, at the end of discovery

Every `agent-local-…` agent's list SHALL exclude the bundled skills upstream reserves for Cloud
(`image-generation`, `managing-agent-webhooks`, `managing-shared-memory`, `music-generation`,
`speech-generation`, `video-generation`, `working-across-computers`) — applied as a filter over the
merged result, so a local agent's own copy of one of those ids in another scope still appears.

#### Scenario: A bundled skill that cannot work here

- **WHEN** an agent whose id starts `agent-local-` lists its skills
- **THEN** none of the excluded ids is present from the bundled scope

#### Scenario: The same id installed locally

- **WHEN** that agent has its own copy of one of those ids under its project or agent scope
- **THEN** the copy is listed, because the exclusion covers the bundled source only

### Requirement: The BFF discovers skills itself, and the bundled scope is cached per connection

`GET /api/skills` SHALL be answerable whether or not a turn is running: the host roots SHALL be read from
the BFF's own read-only mounts at the app-server's absolute paths, the bundled root SHALL be read over
the upstream connection and cached until the connection is re-established, and every other root SHALL be
re-read per call.

#### Scenario: Skills are listed with no turn in flight

- **WHEN** a browser opens the Skills list shortly after a turn ended
- **THEN** every scope is reported, rather than the empty list upstream's device status degrades to once
  the conversation runtime is evicted

#### Scenario: A skill added by symlink

- **WHEN** a global skill is a symlink into a git checkout under `/work`
- **THEN** it is listed with the target's kind — a protocol directory listing would have skipped it — and
  a link that loops back on itself is visited once

#### Scenario: A bundled read fails

- **WHEN** reading the bundled root throws
- **THEN** the failure is not cached: the next call tries again, and an app-server version change clears
  the cache on reconnect

### Requirement: The skills this app ships are written into the global directory on every connect

On each upstream connect the BFF SHALL write every file of every skill under `docker/agent-skills/` into
`/root/.letta/skills` with the same file command the MCP settings use — not a bind mount — skipping a
file it has already written with identical content, and those skills SHALL be reported as managed.

#### Scenario: A deploy replaces an agent's edit

- **WHEN** an agent edited one of the shipped skills and the BFF later reconnects
- **THEN** the shipped version is written back over it, by design, and the boot log says how many files
  across how many skills were installed

#### Scenario: A reconnect with nothing changed

- **WHEN** the BFF reconnects to an app-server that never stopped
- **THEN** no skill file is written again, because each path and content hash was already recorded for
  this process

#### Scenario: A folder that is not a skill

- **WHEN** a directory under the shipped root has no `SKILL.md`
- **THEN** it is ignored entirely rather than half-installed

### Requirement: Both skill screens read the same answer and re-read on the protocol's own signal

The Agent tab's Skills list and Settings → Global skills SHALL both come from `GET /api/skills`, the
global section filtering that answer to `source === "global"` (so a global skill a project or agent skill
overrides is not shown), and both SHALL re-request when a `skills_updated` frame arrives.

#### Scenario: An enable moves a symlink

- **WHEN** `skill_enable` or `skill_disable` succeeds
- **THEN** the frames the app-server pushes bump the list's version and both screens show the new state
  without a manual reload

#### Scenario: Any agent answers for the global scope

- **WHEN** the global section is opened with the currently selected agent
- **THEN** it lists `global` from that agent's view — the scope is the same for every agent — and asks to
  create an agent before it will list anything

#### Scenario: A scope the screen cannot install

- **WHEN** someone wants a skill for this agent alone from the browser
- **THEN** the screen says the browser has no shell and tells them to ask the agent to clone it into
  `.agents/skills/` in its working directory, rather than offering a fake install
