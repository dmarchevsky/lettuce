# OpenSpec in Lettuce

This directory is an [OpenSpec](https://openspec.dev) root with one job: hold `specs/`, the committed
record of what Lettuce **does today**, plus `config.yaml` — the schema, the project context handed to
every artifact, and the per-artifact rules. `.dev-flow/project.md` declares `specs = openspec`, which
hands the whole format to dev-flow, and that changes one thing the upstream OpenSpec docs assume: **an
in-flight proposal never lives here.** It is the flow's plan, at `.dev-flow/<slug>/plan/`.

## The one write rule

`flow spec sync` is the only thing that writes `specs/`, and no one else writes the staging directory
either — dev-flow refuses an agent editing `openspec/specs/` or `openspec/changes/`, or running the
CLI's own write verbs (`archive`, `init`, `update`, `new`). What that means in practice:

- **Read freely.** `openspec list --specs`, `show <capability> --type spec`, `validate --specs --strict`
  and `view` all work from the repo root and are the way to check this directory by hand.
- **Never edit a spec to fix it.** A wrong or missing requirement is folded the same way as a new one:
  a flow whose change carries that delta. `flow spec [slug]` prints whether a flow's change is folded.
  The same rule holds for the specs' prose quoted in `config.yaml`: it is a tracked file, so its fix rides a
  docs flow's branch like any other documentation.
- **`changes/` is scratch, not a record.** The CLI only knows `openspec/changes/<id>/`, so dev-flow stages
  a copy there for the moment it needs one and removes it again; the directory is gitignored and normally
  empty. Anything sitting in it is residue, not a proposal waiting for review.

## The baseline

`specs/` was written from the shipped code, the project skills and `docs/` — as-built, not aspirational.
Eighteen capabilities, 142 requirements, each requirement carrying at least one scenario (359 of them),
so every scenario is a candidate test that nobody has run yet.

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
| `remote-pi` | driving `pi` on a host over ssh, entirely BFF-side |
| `image-generation` | the image endpoint and key, the agent's draw tool, where the pictures land |
| `telegram-channels` | the channel-gateway, its namespace, and what Settings writes |
| `ui-layout` | the Agent-tab-versus-Settings split, the rail, the phone bar, pin and archive |

Deliberately **not** here: the repo's own working process — the worktree rule, dev-flow's gates, the
tag and changelog rules, "never push `main` without asking". Those are how a change is made, not what the
product does, and `AGENTS.md` is their record.

`AGENTS.md` stays the authority. Where this directory and `AGENTS.md` disagree, `AGENTS.md` is right and
this is a bug to fix — through a flow, since the fix is a delta like any other.

A hole in the baseline gets filled by `flow start <slug> --baseline`: a flow that only **adds**
requirements describing what the code does today, each proved by a `run` or `test` step against the
existing code, and whose single commit on the branch is the fold itself. It never changes code.

## How a plan is the change

With `specs = openspec` there is no `plan/plan.md`: **a code flow's plan is an OpenSpec change**, written
by hand at plan stage into `.dev-flow/<slug>/plan/` and never committed — Jira carries a copy when the
flow is linked to an issue. (`--patch`, `--docs` and fold flows carry no change: their plan is one chat
line.) The files:

```
.openspec.yaml        schema: spec-driven   (skip_specs: true when no behavior changes)
proposal.md           # title, ## Why, ## What Changes, ## Out of scope
specs/<cap>/spec.md   ## ADDED | MODIFIED | REMOVED | RENAMED Requirements, each with ≥1 scenario
design.md             ## Context, ## Decisions, ## Risks
tasks.md              numbered tasks, then ## Verify with the ```flow-verify block
```

`specs/<cap>/` under `plan/` is the **delta**; `openspec/specs/<cap>/` is the baseline, and the exact
capability directory name is reused, never invented. Approve? runs `openspec validate --strict` over the
change against the baseline in a scratch tree — dev-flow's own `flow approve`, not a CLI call typed here.
Implement works `tasks.md`, and the change's artifacts land on the same branch as the code they plan.

At pre-release, `flow spec sync [slug]` folds it in: it restores `openspec/specs/` from the default
branch, applies the change's deltas, commits the result as `spec: fold <slug> into the OpenSpec
baseline`, and removes the staged and archived copies so nothing accumulates under `changes/`. It refuses
while a task in `tasks.md` is unticked, and release refuses a change that moved after the fold — so the
baseline in the PR is the one that ships with the feature. No second pass after the merge: `flow spec sync`
*is* the archive step.

## The CLI

`@fission-ai/openspec` ships **with dev-flow** (2.3.0 as of writing), which pins and runs it; there is a
machine-wide copy on PATH, and neither is in `package.json`. That is why no OpenSpec skills are vendored
into `.agents/skills/` and none are installed machine-wide: dev-flow's stage guide is the workflow, and the
CLI verbs that write are dev-flow's. `flow init` is what sets OpenSpec up on a fresh checkout (it runs the
CLI's `init` with `--tools none` and adds `openspec/changes/` to `.gitignore`); `flow doctor` flags a
missing `config.yaml` or an ignore file without that line.

## Keeping it honest

Nothing in CI compares these files against the code: the validator checks shape, not truth. So —

- **Change behavior, update the spec in the same PR.** The same duty `AGENTS.md` already applies to docs,
  extended to behavior. Under dev-flow this is not a discipline but a consequence: the spec delta *is* the
  plan, so a behavior change with no delta has no plan to approve — and `flow spec sync` folds that delta
  into this directory on the same branch.
- **Trust a requirement only as far as its citation.** Each spec names the files, routes and env vars that
  enforce it; when a rename moves one, the fix is a flow with that delta, in the same PR as the rename.
- **Numbers drift first.** Limits, timeouts, retention windows and pixel sizes quoted in a scenario are the
  first things a change makes false. Prefer pointing at the constant to repeating its value.
- **A `TODO`, `TBD` or placeholder Purpose fails the shape gate** — for `specs/`, under
  `openspec validate --specs --strict`, which is run by hand: Approve? validates the *change*, where a
  placeholder Purpose is only a warning, so the check that catches it is the one on this directory, before
  you read the fold as reviewed.
