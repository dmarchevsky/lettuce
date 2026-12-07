# OpenSpec in Lettuce

This directory is an [OpenSpec](https://openspec.dev) root: `specs/` describes what Lettuce
**does today**, `changes/` holds proposals that are in flight, and `config.yaml` carries the schema,
the project context handed to every artifact, and the per-artifact rules.

The CLI is a dev tool, not a dependency: `@fission-ai/openspec` (2.3.0 as of writing) installed on the
machine, not in `package.json`. Its workflow skills are installed machine-wide with
`openspec init --tools pi --scope global`, so they land in `~/.agents/skills/` and pi lists them.
They are deliberately **not** vendored into this repo's `.agents/skills/`: `bun run check-docs` demands
every skill there be named in `AGENTS.md`, and that file ships within bytes of its budget.

## The baseline

`specs/` was written from the shipped code, the project skills and `docs/` — as-built, not aspirational.
Eighteen capabilities, 141 requirements, each requirement carrying at least one scenario, so every
scenario is a candidate test that nobody has run yet.

| Capability | What it owns |
| --- | --- |
| `bff-session-multiplexing` | the one upstream WebSocket and what it buys the user |
| `access-and-signin` | the route axis and the method axis, the boot refusals, and HTTP rate limits |
| `feature-profiles` | `COMPOSE_PROFILES` as the one feature list, real and virtual tokens |
| `state-and-deployment` | `LETTA_STATE_DIR`, the named volumes, and how an image gets shipped |
| `providers-and-models` | endpoints, model lists, the step limit, the context watchdog, the prefill timeout |
| `conversation-transcript` | what a conversation shows, the live-only data, and how a turn settles into a push |
| `agent-management` | agents and presets, per-agent tool access, what is *not* isolated |
| `workspace-files` | the file protocol's quirks, the trash, agent apps, installed tools |
| `memory-and-persona` | the Memory tab, `persona.md`, and memfs git as the record |
| `tasks-and-crons` | crons, their boot precondition, run lists, task logs, background turns |
| `skill-scopes` | the four discovery scopes and what each scope's toggles mean |
| `mcp-and-web-tools` | the shared MCP list, the call bridge, the search sidecars |
| `google-workspace` | the OAuth consent invariants, the creds volumes, the curated tools |
| `coding-workers` | codex and Claude handoffs, their shims, config and runs |
| `remote-pi` | driving `pi` on a host over ssh, entirely BFF-local |
| `image-generation` | the image endpoint and key, the agent's draw tool, where the pictures land |
| `telegram-channels` | the channel-gateway, its namespace, and what Settings writes |
| `ui-layout` | the Agent-tab-versus-Settings split, the rail, the phone bar, pin and archive |

Deliberately **not** here: the repo's own working process — the worktree rule, dev-flow's gates, the
tag and changelog rules, "never push `main` without asking". Those are how a change is made, not what the
product does, and `AGENTS.md` is their record.

`AGENTS.md` stays the authority. Where this directory and `AGENTS.md` disagree, `AGENTS.md` is right and
this is a bug to fix here.

## How it fits the flow

dev-flow still owns every stage and every gate — plan, implement, pre-release, release, and the operator's
Approve? / Verified? / Release? / Finish? words. OpenSpec is the drafting and record layer *inside* a flow,
never a substitute for a gate:

1. `openspec new change <name>` (or the `openspec-propose` skill) drafts `changes/<name>/` — the proposal,
   the spec deltas, the tasks — in the flow's own worktree, on the feature branch.
2. Implement works `tasks.md`; the branch carries the artifacts and the code together, in one PR
   (`AGENTS.md`'s "never split a plan from the code it plans" applies to a change folder exactly as it does
   to a plan file).
3. Archive after the merge, so `specs/` absorbs what shipped: `openspec archive <name>`, then
   `openspec validate --specs --strict`.

Useful commands, run from the repo root:

```
openspec list --specs                     # the index above, live
openspec show <capability> --type spec    # one spec, or --json to read it structurally
openspec validate --specs --strict        # the shape gate for this directory
openspec view                             # one-screen dashboard of specs and changes
```

## Keeping it honest

Nothing in CI compares these files against the code: the validator checks shape, not truth. So —

- **Change behavior, update the spec in the same PR.** The same duty `AGENTS.md` already applies to docs,
  extended to behavior. A spec delta in the change folder is how that happens naturally.
- **Trust a requirement only as far as its citation.** Each spec names the files, routes and env vars that
  enforce it; when a rename moves one, fix the spec in the same commit.
- **Numbers drift first.** Limits, timeouts, retention windows and pixel sizes quoted in a scenario are the
  first things a change makes false. Prefer pointing at the constant to repeating its value.
- **A `TODO`, `TBD` or placeholder Purpose is a validation failure**, which is the only honesty check here
  that actually runs.
