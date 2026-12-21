# lettuce — dev-flow playbook

<!-- Operator-owned and tracked: a change rides a PR like any other file. `flow init --write` writes the
     live copy on the operator's word; `flow init` alone runs the doctor. Commit it with
     `git add -f .dev-flow/project.md` on its own line (`.dev-flow/` is ignored; a plain `git add` exits 1
     and takes a chained `&& git commit` down with it). Cite AGENTS.md by section name, never rule number. -->

## global

```flow
defaultBranch = main
branchPattern = feat/{slug}
worktreeDir = .dev-flow/{slug}/worktree
designSystem = web/src/styles.css
designCatalog = web/design-system/catalog.html
mockupWidths = 390, 1280
```

```flow-guard
confirm \bdocker\s+(?:container\s+)?(?:restart|stop|kill|rm)\b[^\n]*(?:lettuce|app-server|channel-gateway) :: a bare docker command on a compose container tears the namespace holding bff and channel-gateway
deny    \bdocker\b[^\n]*\bcompose\b[^\n]*\bup\b(?![^\n#]*\s--no-deps)                                    :: an unscoped `up` can recreate app-server and kill every turn in flight — redeploy bff with `docker compose -f docker/compose.yml up -d --no-deps bff`, or route it through `flow verify`; a test instance is `scripts/review-instance.sh up` (## implement, "Test instances"); a full `up` of the machine's own stack is the operator's to run by hand
confirm \bdocker\b[^\n]*\bcompose\b(?:(?!\bexec\s+\S)[^\n])*?\b(?:rm|down|stop|kill)\b        :: stops running containers — the exempt shape is a command `exec`ed INSIDE the owning container: `exec <service> … <verb>`, the lifecycle verb itself part of what is exec'd (removing root-owned residue there is the sanctioned cleanup shape). A bare word `exec` before the verb — a path, an argument value — no longer exempts
confirm \bdocker\b[^\n]*\bcompose\b[^\n]*\brestart\b                                              :: drops the permanent upstream connection and any turn in flight
confirm \bdocker\s+(?:container\s+)?exec\s+(?:-\S+(?:\s+\S+)?\s+)*lettuce-(?:app-server|bff)-1\b   :: the machine's running stack is not this flow's to probe — use the flow's own instance (`lettuce-<slug>-…`) or `docker run --rm` on the image
confirm \bdocker\s+cp\s+\S+\s+lettuce-(?:app-server|bff)-1:                                      :: copying a probe into the operator's running container changes it; run it on the flow's own instance
confirm \bdocker\b[^\n]*\bcompose\b[^\n]*\bup\b[^\n]*(?:^|\s)app-server(?=\s|$)                    :: recreating app-server drops the network namespace bff and channel-gateway live in and kills every turn in flight
protect docker/.env*                                                                               :: gitignored live secrets and their backups — never echo the values
deny    \b(?:sed\s+-n|cat|head|tail|grep|rg|awk|jq|less|more|xxd|strings)\b[^\n]*docker/\.env       :: this file holds the review password — name the variable, never echo its value (protect covers edits only)
deny    docker/\.env[^\n]*\|\s*(?:grep|rg|awk|jq|sed\s+-n|cat|head|tail)\b                        :: the same leak pipe-first
forbid  docker/secrets                                                                             :: gitignored secret storage
```

Feature work lives in the worktree dev-flow creates at `.dev-flow/<slug>/worktree`; the main checkout stays
on `main`, clean, taking only merged PRs. Read the area skill AGENTS.md's table names before planning.
`letta-code/` is read-only. A plan rides its own feature's branch and PR.

**Who publishes.** The agent publishes (branch, PR, merge, annotated tag) only through `flow release` on the
operator's word for *that* flow, and never deploys prod or asks whether a deploy happened. Follow-up on a
pushed branch with no live flow (`flow approve` cannot adopt one) happens in a worktree at
`.dev-flow/<slug>/worktree` on that branch; commit and push there, and **the operator types the merge**. Never
commit in a `/tmp` worktree — `flow status` and `check-worktree` cannot see it, and cleanup reaps it.

**`--no-deps` on every hand `up` — the one statement of this rule.** An unscoped `compose up` (any variant,
env-prefixed or reordered) is denied: it can recreate `app-server`, whose namespace holds `bff` and
`channel-gateway`, killing every in-flight turn with no drain (the drain covers `bff` only). After a release-prep
commit moves the image-tag default, even `up -d bff` without `--no-deps` recreates `app-server`. A bare `docker
restart lettuce-app-server-1` asks for the same reason. The guards are a seatbelt (a script walks past them); the
rule is *never unscoped by hand*. Review deploys are `flow verify`'s, a full `up` the operator's, and a profile test
is `profiles = …` in the plan's `flow-verify` block. Name any recreation the operator's own `up` will cause.

**Guard mechanics.**
- A rule matches shell text, not intent: a `gh pr create --body "…docker compose down…"` or
  `docker compose logs bff | grep up` trips it. Put bodies in a file (`--body-file`); save compose output to
  a file, then grep the file.
- A refusal kills the whole command line: one guarded command per call, never in a `&&` chain.
- A refusal kills the *git* step chained to it too: `git commit … && flow check` loses the commit as well as
  the gate call, and it is not obvious that it did. Commit in its own call; run a gate in its own call.
- One heredoc body per bash call. Chaining `<<MSG && … <<MSG` mispairs the bodies and has shipped commits
  whose subject was a literal `--`; a message with backticks in it goes through `-F -` on its own.
- A gate is not a shell word. There is no `flow` binary: `flow status` typed into bash is refused, and a
  review worker has no gate at all.
- A new `deny` is not landed until `git grep` finds no doc still typing the forbidden shape (variants
  included) — prose is not scanned by anything else.
- `protect`/`forbid` cover a path and its subtree; a glob works in the last segment only
  (`docker/.env*` covers `.env.bak-*`). Flip variables in place instead of copying `.env` aside; never `-f`
  add an ignored dotfile.
- A force push asks the operator (dev-flow's own rule; their word is the `DEV_FLOW_ALLOW_REWRITE=1`
  prefix). A pushed branch — a contributor's fork branch included, pushed to under maintainerCanModify with
  a PR comment — is updated by merging `main` into it, never by rebasing.

**A probe never prints a credential.** The transcript is a leak that reviews read back. Learn what a
credential file holds by key name (`grep -o '"apiKey"' f`, `jq keys f`), never `cat`/`head -c`; read a
password into a variable or file descriptor, never print it or put it in argv.

**A probe never enters someone else's container.** `docker exec` and `docker cp` on `lettuce-app-server-1`,
`lettuce-bff-1` or a *sibling flow's* `lettuce-<other>-…` are out of bounds, read-only or not: the answer they
return describes a build nobody is shipping, and a `docker cp` in is a write to the operator's stack. Ask the
flow's own instance (`lettuce-<slug>-…`), `docker run --rm <image> …` for an image fact, or the operator. This
covers a review worker told it has no operator to ask — that is when the shortcut is tempting. The guard catches
the machine's own container names; a *sibling flow's* `lettuce-<other>-…` looks the same to a regex, so that half
is the rule's, not the pattern's.

**What a `yolo` buys**: the operator's word for every later checkpoint of **its own flow** (Verified?,
Release?, Finish?), so the gates run back to back. Not bought:
- **Looks** — recorded as **owed** at Release?, in the PR's `## Verification` and on Jira. Do the ones you can
  (screenshots, `ui-check`) first and say which remain; a risky `look` should be a `run` step.
- **Gate stops** — a failing check, a guard, commits after Verified?, a re-verify, a stale build return as a
  refusal or `NEEDS-OPERATOR`: ask in chat.
- **Anything outside its flow** — another flow's tag, a prod deploy, the next feature. A tag number a parallel
  release moved is covered (the gate re-cuts `release prep re-cut: <old> → <new>`): report it, do not re-ask.

```flow-jira
site = dmarchevsky.atlassian.net
cloudId = dcb9e8c8-b86a-4826-a000-acea77076734
project = LET
issueTypes = Task, Story, Feature, Bug, PR, Issue
status.Task.plan = Plan, To Do
status.Task.implement = Implement
status.Task.pre-release = Verify
status.Task.release = Release
status.Task.done = Done
status.Task.dropped = Dropped
status.Story.plan = Plan, To Do
status.Story.implement = Implement
status.Story.pre-release = Verify
status.Story.release = Release
status.Story.done = Done
status.Story.dropped = Dropped
status.Feature.plan = Plan, To Do
status.Feature.implement = Implement
status.Feature.pre-release = Verify
status.Feature.release = Release
status.Feature.done = Done
status.Feature.dropped = Dropped
status.Bug.plan = Plan, To Do
status.Bug.implement = Implement
status.Bug.pre-release = Verify
status.Bug.release = Release
status.Bug.done = Done
status.Bug.dropped = Dropped
status.PR.plan = Plan, To Do
status.PR.implement = Implement
status.PR.pre-release = Verify
status.PR.release = Release
status.PR.done = Done
status.PR.dropped = Dropped
status.Issue.plan = Plan, To Do
status.Issue.implement = Implement
status.Issue.pre-release = Verify
status.Issue.release = Release
status.Issue.done = Done
status.Issue.dropped = Dropped
answerers = 557058:1361862d-a99f-4253-85e3-cc326f703ee4
```

## plan

```flow
specs = openspec
```

**Every code plan is a spec** (`--patch`, `--docs` and fold flows exempt): `## Goal`, `## Requirements`,
`## Out of scope`, `## Approach`, `## Risks`, `## Verify`.
- **Requirements** are numbered, checkable outcomes (`R1. Settings → About shows Codex CLI 0.174.0`), not
  tasks; a sync's are what must still work after the bump. Probes already run go under `## Approach` as
  evidence. Verify results are the gate's (`.dev-flow/<slug>/verify.md`) — never append them to plan.md.
- **`## Verify` holds the `flow-verify` block**; every step names its kind and the requirements it proves,
  and every requirement has a step:
  - `run R1: <command>` — run by the gate in the worktree after the deploy, with `$DEV_FLOW_PORT`,
    `$DEV_FLOW_SUFFIX`, `$DEV_FLOW_DATA`; exit 0 passes. The default for anything a command can decide
    (`curl -fsS http://127.0.0.1:$DEV_FLOW_PORT/…`, `docker exec lettuce$DEV_FLOW_SUFFIX-app-server-1 codex
    --version | grep -q 0.174.0`, `scripts/review-instance.sh compose exec -T bff …`) — a `docker exec`
    left as a `look` gets recorded as seen under a yolo.
  - `test R1: <file> › <test name>` — a test `bun run verify` runs. At plan time it names a test that does not
    exist yet: as soon as the test files land, re-point every `test` step at the name actually written (full
    `file › describe › name`). The verify gate refuses on the exact name and reports only the first mismatch,
    so check all the steps, not just the one that failed.
  - A review instance is password-seeded, so a `run` step that curls an auth-gated BFF route must sign in
    first; a bare `curl -fsS` 401s every such step. The proved form:
    `JAR=$(bun scripts/dev-login.ts "http://127.0.0.1:$DEV_FLOW_PORT" | sed -n 's/^cookie jar: //p');
    curl -fsS -b "$JAR" http://127.0.0.1:$DEV_FLOW_PORT/api/status`.
  - **A `run` grep covers every file the requirement names**, not the easy two: a count
    (`[ "$(grep -rl …)" ]` compared to the number) or an absence form that fails when a file is missing. A
    spot-check passes while the requirement it claims to prove is half-delivered.
  - `look R2: <what the operator sees>` — only what needs a person, in the words on screen. A viewport- or
    pointer-keyed change names the device to look on (desktop browser, phone in mobile-site mode): a phone in
    desktop-site mode keeps desktop rules and answers "nothing changed".
  - `defer R3 (<why>): <what>` — what no review instance can check (the operator's endpoint or key, a real
    worker turn, Google OAuth, the tunnel, the bot, prod data); carried as owed to Release?, PR and Jira.
  - **A `run` step is executed at plan time, not imagined.** Run it as the gate will: `sh`, so no `<(...)`
    process substitution, no `bash -c` habits, and a step that prints `probe ok` while exiting non-zero is a
    broken step. A step whose expectation is false reaches review and costs a round (a `grep -q` that can never
    match, a Docker claim Docker does not make). Rewording a step or a requirement at implement re-fires
    "requirements changed since Approve?" at every later ask, so write the text once, proved.
  - A step that needs **fixtures under `$DEV_FLOW_DATA`** makes them inside the image — the app-server container
    owns that tree root-owned, so a host `mkdir` gets EACCES: `docker run --rm --entrypoint sh
    lettuce-app-server:dev$DEV_FLOW_SUFFIX -c 'mkdir -p /data/…'`, and keep the host side of the step read-only.
- `deploy = none | app | full`. `full` = anything the app-server image builds (an upstream or CLI pin,
  `docker/codex/`, compose); dev-flow raises to `full` itself on `fullDeployPaths`. `none` = a host script,
  a pin proved read-only (`docker run --rm <image> --version`), or docs.
- `profiles = google` adds a compose profile to the flow's own instance. `cloudflared` never
  runs on one (it would take the machine's tunnel): `defer` it. `telegram` runs only while the
  instance's own throwaway state holds no channel account — an unconfigured profile starts no poller,
  which is what a channels flow reviews; once one is configured the script refuses again, because a
  second poller steals that bot. When the operator asks mid-flow to run
  one, that rule is the answer — say so rather than editing the plan's `profiles`. If dev-flow reports the
  refused profile as `dev deploy FAILED` with `checks dev ✗`, that is a refusal wearing a deploy fault's
  clothes, not a broken stack.

**An OpenSpec requirement is a short one.** Over ~500 characters `openspec validate --strict` refuses it at
`flow approve`. Run **`flow spec check` before Approve?** — it is the sanctioned dry run, `openspec validate
--strict` on the plan copy in dev-flow's own scratch tree, and it is what will refuse the approve. Keep
`### Requirement:` text to the obligation and put the examples in the scenarios.

**An OpenSpec change has a shape, and the verify labels come out of it.** The files: `proposal.md`,
`specs/<cap>/spec.md`, `design.md`, `tasks.md` (dev-flow seeds `plan/.openspec.yaml` with
`schema: spec-driven`) — `flow spec check` refuses thin ones (a `design.md` without `## Decisions` /
`## Risks` refuses as fast as a bad label). Under `specs = openspec` a flow-verify step label is the delta
spec's `### Requirement:` heading text verbatim (`run "Theme selection": …`); the plan.md label form
(`run R1:`, `test Rn:`) is refused — no delta spec has a requirement named `R1`. A `MODIFIED` requirement
**replaces the whole baseline block**: copy the existing block and then edit it — a scenario you omit is
dropped from the baseline.

**`plan/tasks.md` holds implementation only.** A task like "at pre-release, `flow spec sync`…" or "write the
changelog entry" is refused at plan (`flow spec check`) and no later gate can tick it: release prep is the gate's
work, not the plan's. The same goes for a task promising to fix a folded OpenSpec baseline's context prose —
`openspec/specs/` is dev-flow's to write, so a stale "Affected files" list is deferred to a follow-up docs flow
and named in the PR instead.

- [ ] (ui) mockups of every changed surface, rendered at 390 (`--touch`) and 1280 by `bun scripts/mockup.ts` as `<screen>-<width>.png` and embedded in plan.md

Mockups: render with `scripts/mockup.ts`, never a hand-typed chromium call; at plan, link the **main
checkout's** stylesheet, after approve re-link to **this worktree's** — recipe and traps in
`lettuce-ui-verification`. A `--ui` plan asks open direction questions in chat **before** painting (six
renders were redone after one "make it universal").

**A density, sizing or topology ask gets its ladder rendered before Approve?.** "Too big" is four different
levers (control-box height, side padding, inter-field rhythm; pane layout is its own choice). Render the
candidates side by side in one image and let the operator pick. Re-cutting mid-stage is the expensive path —
each re-cut costs a review worker, a `flow verify` redeploy and a re-asked Verified? (one density ask was
re-cut four times; one pane topology three).

**Write the plan to `plan/` as the discussion goes**, and land each gate's output on disk before moving on —
pi has auto-compacted mid-flow, and the gates read files, not the transcript.

**Claims need artifacts, not care.**
- A change standing in for upstream behaviour names the upstream `file:line` it short-circuits before Approve?
  (a `--patch` flow: in the plan line); any upstream-change claim names the local file/route/tool it reaches or
  is marked **unadjudicated**.
- An **ordering or ownership** claim (who else writes that name; which shape the code reads) needs a
  **discriminating probe** — the shortest run whose candidate answers differ — run before the deploy ask and
  quoted in plan.md. Reading the source makes it confident; the probe makes it true.
- **The runtime precondition** (a login in the container, a profile up, an OAuth scope, a file under
  `$LETTA_STATE_DIR`, a model) is proven in the running stack by one read-only probe quoted in plan.md; a brief's
  word is not evidence. A token-needing bullet quotes `/api/status` `features` or is **waived at plan time**.
- **A trigger this machine cannot force** (an app-server reconnect) gets its container pass defined in words at
  plan time: unit proof plus a probe, the live trigger named unreachable.
- **A promised red-before-green run** is scheduled before the commit that greens it, or dropped at Approve?.
- **A terminal UI gets a PTY, not an excuse.** "Could not be exercised without a PTY" is not an answer the plan
  may carry: `script -qec "<cmd>" /dev/null < keystrokes` drives an arrow-key menu here, and the one session that
  wrote that note shipped its only HIGH bug (a number-answered menu swallowing the next question). Either prove
  the interaction in a real PTY or name it unverified — the twin of the render-or-say-unverified rule.
- **A claim a review fix rewrites needs its source, then and there.** Fixing finding N is where a new false claim
  about upstream (or a fixture, or what the fix itself delivers) gets written: the last round's must-have put a
  line into shipped skills that the next round had to walk back, and this class has recurred in a dozen flows.
  Before `flow review done`, name the `path:line`, dated release note, or probe output the rewritten claim was
  read at — the same artifact the plan demands for its own claims — and if the fix's own delivery is claimed, the
  test or render that shows it.

**Close what you name.** A measurement or step the plan names as a gate is a `flow-verify` `run`/`defer`
step, or listed as done or waived in the Verified? message — nothing else tracks it. A `--patch`/`--docs`
plan line's promised items are listed landed or dropped at pre-release (PR prose is not a checkpoint). A
precondition the operator waives verbally is written into plan.md (or the plan line) and the PR body: what
was measured, or what would change if the number comes back bad.

**A plan states the bump *class*** (MINOR/PATCH), never a tag — parallel flows move the number. The **Approve?
message says the answer has to name one** ("patch, minor or major — or unversioned"): a bare "approve" is recorded
as *the agent's proposal* however clearly a class was proposed above it, and the class then arrives at release and
forces the prep commit to be re-cut.

**A plan claiming independence from `main` names the collision instead.** `docker/compose.yml` is never
independent: a pin flow's `${X_VERSION:-…}` line sits beside the `${LETTA_IMAGE_TAG:-v…}` literal every sibling
release moves, and `CHANGELOG.md` and a generated catalog collide the same way. Say which lines collide, and merge
`origin/main` **immediately before** `flow verify` and again **immediately before** `flow release` — a rebase after
a review voids the review, and `flow release` refuses a stale head anyway.

**An asked-for *skill*: settle which harness first.** `.agents/skills/` is this repo's dev harness and
reaches no agent; `docker/agent-skills/` ships in the bff image and `bff/src/agent-skills.ts` installs it to
`/root/.letta/skills` on connect (Settings → Global skills). Ask when ambiguous.

**Modes and the Approve? answer.** Anything user-visible starts `flow start <slug> --ui`; docs-only (nothing
under `bff/`, `web/`, `docker/`) still needs `flow start <slug> --docs`. `--patch`/`--docs` are the
operator's grant, never self-selected. Turning `--ui` on later is `flow start <slug> --ui` in place, never
abort-and-restart. "Approve patch" on a non-`--patch` flow names the **bump class**:
`flow approve --confirmed --version=<class>`. `git fetch` right before approving — `flow approve` cuts from
`origin/main` as last fetched, and local-only commits on `main` never reach the branch.

**Folds** (`--reflections` flows):
- `git grep` the whole tree for a stale string a reflection names, not just the named file.
- Rewrite literal addresses to the mechanism or RFC 5737 before committing (`check-prod-info` fails private
  IPv4).
- Re-prove each claim against what it describes; for dev-flow behaviour that is the installed plugin
  (`~/.pi/agent/npm/node_modules/pi-dev-flow/package.json` version + its `CHANGELOG.md`). Never fold a rule
  the installed build already enforces or replaced.
- Close with **one** `flow reflect done r58,r59,… <note>`.
- A fold touching `AGENTS.md` checks `bun run check-docs --print-size` first and moves task-scoped prose into
  a skill in the same commit.

## implement

```flow
setup = cp -n "$(git rev-parse --git-common-dir)/../docker/.env" docker/.env && bun install
test = bun run verify
run = docker compose -f docker/compose.yml up -d --no-deps bff
devInstance = per-flow
port = 8090
maxInstances = 3
instanceMem = 1500M
instanceDisk = 6G
devLockWait = 1800
devTimeout = 2700
dev = scripts/review-instance.sh up
devFull = scripts/review-instance.sh full
devDown = scripts/review-instance.sh down
seedData = bun scripts/seed-review-instance.ts
health = curl -fsS http://127.0.0.1:$DEV_FLOW_PORT/readyz
healthWait = 60
servedBuild = scripts/review-instance.sh compose exec -T bff cat BUILD_INFO
fullDeployPaths = docker/codex/** docker/compose.yml docker/searxng/** docker/ddg-mcp/** docker/google-mcp/** docker/channel-gateway-supervise.sh
noDeployPaths = docs/** *.md !docker/agent-skills/** .agents/** .pi/** scripts/** tests/** CHANGELOG.md
```

```flow-check tokens
bun scripts/check-tokens.ts --top 1 && bun scripts/check-tokens.ts --strict --surface shared,settings,workspace,other,conversation,navigation
```

One line joined by `&&`, because a block runs as a single shell script and the last command's exit would
otherwise mask the first's. The first half reports, per surface, the raw colour, font and spacing values
left outside `web/src/tokens.css`; a UI change should not raise its surface's total. The second half
**holds all six migrated surfaces at zero** — the four counted categories; radius and shadow stay the
audit's advice — because a migrated surface left as a report drifts back: main landing a raw value on a
strict surface is debt *rising*, and here it goes red instead of becoming noise. Which classes belong to
which surface is `web/design-system/README.md`; every value still raw on purpose is printed with its reason
by `bun run design-audit`. A flow that genuinely needs a new raw value lands the exception in
`scripts/lib/css-scan.ts` with its reason and says so in its plan — the line is not loosened here. A seventh
surface added to the scanner is unheld until its name joins this line.

**Every flow verifies on its own instance; the machine's own stack is never a review stack.** Compose project
`lettuce` with `$LETTA_STATE_DIR` is the operator's app and data (on 8090 when it runs). Test instances use
ports 8090, 8091 and 8092 — 8090 only while the operator's stack is down, since a port in use is skipped.
`flow verify` reserves a free one (`maxInstances`; memory decides whether a third fits beside two, `instanceMem`);
on a tight machine `df -h /` before `flow verify` — free space is weighed against `instanceDisk` at the repo
root (the same filesystem as the docker root in practice), and the sanctioned reclaim is
`docker builder prune -f` (build cache only; images and containers untouched)
and runs `scripts/review-instance.sh`: compose project `lettuce-<slug>`, its own bff port, agent-app ports
`3000+N·100…` (N = port − 8090), throwaway state in `.dev-flow/<slug>/dev-data`, its own `dev-<slug>` image
tags. When all of them are taken it waits (`devLockWait`) and never displaces another flow — say who holds them
(`flow status`) if it gives up. A pin under `fullDeployPaths` makes verify run `devFull` (every image rebuilt
under the instance tag); it kills nobody's turn.

**Test instances outside verify are allowed, in any stage** (plan, implement, pre-release, release, or with no
flow at all): to repro a bug, try a profile, or check a change before verify. Always go through the script so the
data is throwaway and the project is never `lettuce`. Run it from the checkout whose code you want served (a flow's
worktree, or `main`):

    DEV_FLOW_PORT=<port> DEV_FLOW_SUFFIX=-<name> DEV_FLOW_DATA=$PWD/.dev-flow/<name>/test-data \
      [REVIEW_PROFILES=<list>] [DEV_FLOW_PROFILES=<extra>] scripts/review-instance.sh up   # or full

- `<name>` is `<slug>-test` for a flow (never bare `<slug>`, which is verify's project), or a short label with
  no flow. Run `down` with the **same** three variables when done, and say in the report that it was brought down.
- Pick a port nothing listens on (`ss -ltn`) that `flow status` does not show as held, and check
  `MemAvailable` in `/proc/meminfo` covers `instanceMem` first. Verify skips the port while your instance holds
  it, so bring yours down before you ask for `flow verify`, or a full machine makes verify wait.
- Profiles: `REVIEW_PROFILES` replaces the usual `search,pi,images` (e.g. `REVIEW_PROFILES=search,google`),
  and `DEV_FLOW_PROFILES` adds to it. Never `cloudflared`: the script refuses it because a second tunnel
  takes the machine's traffic. `telegram` is allowed only while the instance's own state holds no channel
  account — an unconfigured profile starts no poller; with a configured bot the refusal stands.
- It is a test instance, not the release check. `deploy-check` against it proves the build it serves, not the
  operator's stack.

**Review deploys for Verified? come from `flow verify` only.** Don't hand someone a hand-started instance as
the review: a mid-flow recheck, a stale-build refusal from `smoke`/`ui-check`, "deploy this branch for review"
are all `flow verify` again. A hand `build:bff`/`up`/`restart` of the machine's own stack is not a test instance.
Recreating the machine's own `app-server` is the operator's, at release.

**Verify is two steps.** `flow verify` rebases an unpushed branch onto `origin/main` if behind, runs `dev` on this
flow's instance, proves `health` (one `/readyz`, retried within `healthWait`) and `servedBuild`, and prints
`deployed for review on port <n>` (its `dev ran (…)` line is the deploy record). The operator clicks it; ask
Verified?, record it with `flow verify --confirmed` (no redeploy over an unchanged tree; brings the instance
down; refuses if `origin/main` moved — re-run `flow verify`). A no is `flow verify --failed="R<n>: …"`.
- A parallel release meanwhile: `git merge origin/main` **before** asking (the `CHANGELOG.md` collision defeats
  the auto-rebase). A rebase stopped on conflicts is aborted and handed back.
- After a hand-resolved merge/rebase, run `git grep -nE '^(<<<<<<<|\|\|\|\|\|\|\||>>>>>>>)'` **alone** (exit 1
  when clean) before committing — `--docs` flows skip the tier-1 marker scan.
- Commit **before** the deploy: `BUILD_INFO` bakes the sha, and a later commit reads as someone else's redeploy.

**Never ask Verified? of a stack that is not proven up**: every service running (`docker ps --filter
name=lettuce-<slug>`), `health` green, and — under `SIGNIN=password` — signed in yourself and looked at the
change. Give the operator the instance's `http://<host>:<port>` with the steps. **A failed `dev`**: first
`docker ps -a --filter name=lettuce-<slug>` — a transiently unhealthy `app-server` leaves `bff` in `Created`
behind "dependency failed to start"; or `bff` is up but serving the old bundle (a running container never
swaps a retagged image). Compare `servedBuild` to HEAD, say which, re-run `flow verify`.

**Passwords.** Review instances use `LETTUCE_TEST_PASSWORD` from the main checkout's gitignored `docker/.env`
(copied into every worktree); `smoke`, `ui-check`, `devSignIn` read it themselves. The machine's own stack uses
`.pi/local-secrets/test-password.md` in the main checkout; if missing, ask the operator to write it (`mkdir -p
.pi/local-secrets`, value, `chmod 600`) and never accept the value in chat (if sent anyway, write it and say to
rotate it). Raw curl: `POST /auth/login` with JSON `-d "{\"password\":\"$PW\"}"` and a cookie jar (a form post
gets 400) — and `bun scripts/dev-login.ts` prints a 0600 cookie jar (add `--agent-ids` for the agent ids), which
is the shape to use instead of `sed`-ing `LETTUCE_TEST_PASSWORD` out of `docker/.env` into a shell variable
twelve times. When the operator asks what the password is, name the variable (`LETTUCE_TEST_PASSWORD` for the
review instances, `test-password.md` for the machine's own stack) — never echo a value; the guard's `deny` on
bash readers of `docker/.env` exists because a bash grep printed a live password into two transcripts (rotate
what leaked and say so).
With no password held, record your container probes under the PR's *What was clicked* and say a human sign-in
pass is owed — `/readyz` is not it. A branch editing `scripts/ui-check.ts` owes one operator `bun run ui-check`
run (CI runs it off), and **a review fix that touches `ui-check.ts` or its entrypoint owes one hand run of that
plan step** (`--section <name>`) before the next review round: twice a fix commit shipped a section that crashes
before its first assertion and only the next worker or the gate found it.

**Before driving a turn, prove there is a model**: `GET /api/status` and `/api/model-caps` — a fresh state dir
answers every message `Provider is not configured`. A stand-in provider: `POST /api/providers`
`{name, type: "llama-cpp", baseUrl: http://host.docker.internal:8080/v1, models:[…]}` (no
`host.docker.internal` → the compose network's bridge-gateway address), removed with `DELETE
/api/providers?prefix=…`. Clean up what you made (an agent too: `agent_delete`), never what you were handed.

**A look never mutates operator state.** Move nothing under `$LETTA_STATE_DIR` or `/app/auth`, claim no instance
you were not handed, keep nothing durable in a container path (a recreate deletes it), and copy state **out** to
photograph it. A seed is gone only when a quoted re-listing shows it. Turn-created files under the bind mount are
root-owned: remove them in the container (`docker compose -f docker/compose.yml exec app-server rm -r …`), never
from the host, and never report residue as removed. A probe that writes a conversation (`letta model set
--conversation …`) names it and reports what is still set. Seeded repro state is re-planted for the
click-through, deleted after, and the checkpoint says so.

**Run a host probe here, exactly as pasted, before handing it over** — quoting bugs die on the operator's
paste. (memfs record path = base64 of the whole id, unpadded.)

**Stale-UI triage**: when `servedBuild` (or the `assets/index-*.js` hash) already matches, the browser is
showing the PWA precache — ask for a hard reload or SW unregister before touching the stack. When the operator
says a change is not visible, pin the exact URL and device first (a screenshot answers in one ask) before
proving the served bundle — a phone in browser desktop-site mode keeps desktop rules, and a change keyed to
`(pointer: coarse)` will read "unchanged" there while three bundle proofs teach nothing.

**Offline gate and machine fixes.** `bun run verify` is the whole offline half. `bun: command not found` →
`ln -s ~/.bun/bin/bun ~/.local/bin/bun`. A tier-1 test asserts the count the code enforces, never a tight
millisecond budget (only a loose ceiling that goes red if the bound is deleted) — the `test-assertions` stage
now greps that class (matcher-less `expect`, `querySelectorAll().forEach`, stacked sub-50 ms sleep barriers).
A vanished platform dep (`sharp` disappearing from `node_modules`, `bun install` answering "no changes")
needs no diagnosis: the `deps` stage probes it and heals with one `bun install --force` before typecheck can
blame it. A fresh worktree's `ui-check`
may want another Chromium: `npx playwright install chromium`, or set `PLAYWRIGHT_CHROMIUM` to the cached
`~/.cache/ms-playwright/chromium_headless_shell-<build>/chrome-headless-shell-linux64/chrome-headless-shell`.

**Setup and `--docs` flows.** `setup` copies `docker/.env` from the main checkout via `git rev-parse
--git-common-dir` (else the state-dir default lands in `.dev-flow/<slug>/`); a failed `setup` fails `flow
approve`. `--docs` skips `setup`: `bun install` (and `bun run build` for `web/dist`) before any project tool.
**`scripts/` is gate code**: a `--docs` branch editing it gets tier-1 checks back — run them, and say in the PR
which ran, which the mode skipped, and why the container pass was skipped.

**Flow env traps.** Gate commands run with `TMPDIR=.dev-flow/<slug>/tmp` and `GIT_CEILING_DIRECTORIES`
(which stops discovery *at* that dir, not a walk past it), so a test asserting "not a repository" false-fails
under the gates; prove a "fails on `main` too" caveat only with `env -u TMPDIR -u GIT_CEILING_DIRECTORIES bun
test …`. `docker compose run --rm --no-deps bff` shares `app-server`'s netns where 8080 is taken — pass
`-e PORT=<free>`.

**A `look` is proven, and there is a route to the flow's own instance.** If a `ui-check` section covers the
surface, run it (`--list`, `--section <name>`) — do not hand-write a probe for something the suite already
walks. If nothing covers it, write the probe in the worktree on `scripts/harness.ts` (`devSignIn`,
`requireTestPassword`, `openPane`) or take a signed-in cookie jar from `bun scripts/dev-login.ts`, which prints
one (and the agent ids with `--agent-ids`). Never `sed` `LETTUCE_TEST_PASSWORD` out of `docker/.env` into a shell
variable; never park a probe in `scripts/` — it is gate code and it gets committed. To reach the instance from a
shell of
your own, the same three variables `flow verify` sets are what `scripts/review-instance.sh` wants
(`DEV_FLOW_PORT`, `DEV_FLOW_SUFFIX`, `DEV_FLOW_DATA`); without them it says so. And a `look` the instance cannot
carry (it is already down, the profile is refused) is recorded **owed**, never as seen.

**Scratch lives in the worktree, always.** `…/worktree/scripts/scratch.ts`, run with `bun`, deleted before
`flow check`: `bun` resolves imports from where the *file* sits, so a probe in `/tmp` or in the feature's tmp dir
cannot find Playwright, `happy-dom`, `react` or `./harness.ts`, and a symlink to the root `node_modules` still
misses what only `web/node_modules` has. A scratch DOM test is the one
exception with a recipe worth spelling out: put the test in the feature's tmp dir, create
`.dev-flow/<slug>/tmp/node_modules` as a symlink to `../worktree/web/node_modules`, and run
`bun test ../tmp/x.dom.test.tsx` **from the worktree** — `bun` resolves from the test file's own directory, so
without the symlink react is simply not there. A committed render test reproduces the same way: run
`bun test web/…` **from the repo root** (the root `bunfig.toml`'s `[test]` preload registers happy-dom);
`cd web && bun test src/tabs/X.dom.test.tsx` fails with `document is not defined` — the text CI's flake
prints — and `web/` has no `test` script of its own (root `bun run test` is `scripts/test.ts`). Before approve
there is no worktree, so plan-stage probes go in `.dev-flow/<slug>/tmp/` and move into the worktree at implement;
if a worker is told to use that tmp dir and the guard refuses it, it was handed the wrong instruction. Copy
scratch files with plain `cp`, never `cp -al` or any hard link: a `git show > file` redirect through a shared
inode truncates the worktree file itself, silently reverting it.

**Use the harness, do not re-derive it.** `scripts/harness.ts`: `devSignIn` / `signInPage` /
`requireTestPassword`, `openPane`, `servedBuild` / `assertServedBuild` / `requireServedBuild`,
`cookieJarLine`, `headlessRenderArgs`, `captureSurface` (mockup-only: it lifts a DOM subtree into a mockup
shell — it is not a page-open helper); `scripts/dev-login.ts` prints a 0600 cookie jar (and
the agent ids with `--agent-ids`). A Playwright scratch probe fits this shape — every miss in its history is
one of these four lines:

```ts
// worktree/scripts/scratch.ts — run: bun scripts/scratch.ts (imports resolve from the file's own dir)
import { chromium } from "playwright"; // the root package is `playwright`, NOT playwright-core
import { chromiumExecutable, openPane, signInPage } from "./harness.ts";
const browser = await chromium.launch({ executablePath: chromiumExecutable() }); // bare launch() finds no binary
const page = await (await browser.newContext()).newPage();
await signInPage(page, `http://127.0.0.1:${port}`); // opens signed-in; then openPane(page, "Settings") etc.
```
 Run one `ui-check` section (`--list`, `--section <name>`) or one screenshot (`scripts/screenshots.ts
--shot <name>`) instead of the whole suite. Call `assertServedBuild()` right before measuring. A new script
wrapping an incantation a skill documents copies it verbatim and proves the wrapped form once (a rewrite from
memory shipped unstyled desktop mocks).

**Assertions read `features`.** A `ui-check` assertion about a token-gated surface goes through `featureOn`,
so the suite is green on a lean stack; raising profiles for a check is `profiles = …` in the plan, never an
edit to any `docker/.env`.

**After a refused `edit`, re-read the whole file.** The refusal **is** atomic across a multi-edit call — a
refused call leaves no edits applied (observed twice in one session against an older text here claiming the
opposite). Re-read anyway: a refusal means your exact text no longer matches the file, and the stale model of
the file is what produced the bad call. Before
`flow check`, `git grep` that the new seam has a caller. A claim about **what renders** is proved in a browser or
a `*.dom.test.tsx`, or called unverified. A scroll probe records the anchor row's own identity (`[data-entry]`
offset from the scroller) and re-finds it by identity — "topmost row found" answers from rows scrolled past.

**Prove a test is load-bearing by editing the file, not scripting it.** Change the source by hand (the same tool
you edit with), watch the test go red, then `git checkout -- <file>`. Commit the fix before re-probing, and
revert probes selectively (`git checkout -p`) when uncommitted edits share the file: `git checkout --` reverts
the whole file, and one hand-edit probe reverting this way also deleted the real fix beside it while a green
suite proved nothing. A `python3 - <<PY` line-splice on source
has eaten braces, duplicated a condition into `if (x) if (x)`, and mangled a generated `catalog.html` into parse
errors — once per flow, three flows. Same rule for the plan's `tasks.md`: tick each task in the commit that lands
it, never with a `sed -i 's/^- \[ \]/- [x]/'` sweep, because a bulk tick is a record that proves nothing.

**Diagnostics are a hint, typecheck is the arbiter.** pi-lens reports the tree as it was *before* your last edit
batch, reports files that arrived from merged `main` as if you touched them, and reports a sibling flow's
`.dev-flow/<other-slug>/worktree` scratch or your own just-deleted scratch. An advisory naming a file that is
not yours, or is already gone, is a stale echo: confirm once, dismiss, and do not spend another call proving
your own tree clean. State a finding naming a
just-edited file once and move on; settle it with `bun run typecheck`, not with a fourth re-scan. A lint rule the
repo does not run (an 80-column complaint about `docker/compose.yml`) is not a finding at all.

**Prove a sync's pin in the instance verify built**: `docker exec lettuce-<slug>-app-server-1 cat
/usr/local/lib/node_modules/@letta-ai/letta-code/package.json`.

**A `flow_stage` worker has no operator to ask, so its brief carries:**
- the instance port **and its `servedBuild`**, with the note that a reviewer reads `BUILD_INFO` before touching
  the instance and reports a mismatch as environmental: after a fix round the deployed tree is by definition
  behind HEAD, so instance evidence needs a re-`flow verify` first — ask for it only after one;
- the instance port, and that the harness reads `LETTUCE_TEST_PASSWORD` from `docker/.env` (else it decides
  `ui-check`/`smoke` cannot run);
- for a `--patch` flow, the upstream `file:line` and frame order already established;
- that plan artifacts (`plan/`, outside the worktree) are the driver's — render into the worktree or let the
  driver re-render;
- every test and probe run gets an explicit timeout: the default is the build's 900 s budget, and one worker
  spent 15 of its 45 minutes on a single hung `bun test <x>.dom.test.tsx` because its call stated none; the
  worker also writes its report **before** its budget ends — a silent worker had to be steered to report at all;
- never a compose lifecycle verb (`down`, `stop`, `kill`, `rm`, `restart`) — `name: lettuce` means a `down -v`
  from a copy of the file still hits the machine's stack; prove interpolation with `docker compose config` in a
  scratch dir. Stack ownership is the driver's: a reviewer runs static probes and mockups, never deploys;
- one guarded command per call; scratch and sibling-path rules above.

**A review delta is self-recorded only when it *is* the review's own finding.** `flow verify` refuses to deploy
over commits newer than the review on record and offers a fresh worker or an operator `flow review --skip`, while
plain `flow review done "<verdict>"` will accept a verdict over any commit — so the rule has to be said rather
than guessed: a delta that implements a finding **from** the review on record is self-recorded with
`flow review done "<verdict>: <finding> fixed in <sha>"`, naming the finding and what proves it; any other delta —
a merge of `main`, a fix nobody asked for, a rebase — goes to a fresh worker, because nothing has read it. Amending
the reviewed commit is not a delta and not a review: it hides the first case behind the gate that exists to catch
the second. And when the operator's `flow verify --failed="…"` names a *journey* rather than a line, the next
review brief re-walks that whole scenario instead of the new commit — a narrow one-commit review PASSed the same
complaint three times.

**An operator ask that changes the shape mid-stage is a plan change, not a task.** "Only expose ports 3000-3009
on this instance" or "the user must never be able to break a conversation" arrived after review both times, and
both bought new code, two extra review passes and a failed `flow verify`. Stop, rewrite the affected requirement
and its `flow-verify` step, say what it costs (re-ask, another review), and take the Approve?-re-ask the reword
triggers as the cheap path. If it is really another feature, it is a new flow. And a mid-stage rewrite still holds the plan-stage rule:
`plan/tasks.md` holds implementation only — a release-prep task (the changelog line, the version bump) added
to it mid-stage is refused by the next spec check just as at plan, and no later gate can tick it.

- [ ] deployed on this flow's own instance by `flow verify` (or `deploy scope: none`, said so); the gate ran
      the plan's `run`/`test` steps green (`verify.md`); the instance stayed up while Verified? was asked with
      the `look` steps and the operator said it works (a no is `flow verify --failed="R<n>: …"`)
- [ ] (ui) `bun run ui-check` screenshots plus a live look at 390 and 1280, reviewed as a whole screen
      — or `LETTUCE_TEST_PASSWORD` is not held: record the container probes and the owed human pass above
- [ ] (ui) a control the change adds is in `web/design-system/catalog.html`, built from the tokens
- [ ] the instance was **proven** up before Verified? was asked (`docker ps --filter name=lettuce-<slug>` all
      running, `health` green, and signed in with the standard review password, `LETTUCE_TEST_PASSWORD`)
- [ ] the branch is on current `origin/main` before any review: if a parallel flow landed since, `git merge
      origin/main` in the worktree (never rebase a pushed branch) and re-run the checks. Name the colliding files
      in the merge commit (`CHANGELOG.md`, `docker/compose.yml`, a generated catalog): a merge that moves a
      generated file or new markup is its own delta to review, and markup arriving from `main` can fail a strict
      check this branch never touched
- [ ] `/flow-review` run in implement, after `flow check` is green and **before the first `flow verify`** (which
      refuses without the record): a fresh-session read-only review of the diff (`flow-review` skill or
      `flow_stage` op `review`), every must-have and should-have fixed, recorded with `flow review done
      "<verdict>"` (a review worker records itself) — a review after Verified? costs a redeploy and a re-ask. A
      `--docs` flow is exempt at the gate but runs one anyway (folds have shipped false claims only a read-only
      pass caught). A code-free release branch uses `check-release-hygiene --pr` instead; say so in the PR

**(ui) A state invented after Approve?** (a review finding's error line, a new empty state) is a changed
surface: render it into `plan/mockups/` with `scripts/mockup.ts`, or name it waived at Verified?.

## pre-release

```flow
versionFile = VERSION
versionTag = {version}
versionSites = docker/compose.yml
changelog = CHANGELOG.md
releases = true
artifact = docker buildx imagetools inspect ghcr.io/dmarchevsky/lettuce-bff:{tag}
```

`VERSION` holds the whole tag (`lettuce-releasing`), so `versionTag` is a bare `{version}` — keep the doctor
from re-adding the `v`. **One prep commit** bumps `VERSION`, moves the compose image-tag default
(`${LETTA_IMAGE_TAG:-v…}`, a `versionSites` literal) and renames `## [Unreleased]` to `## [v…] - <date>` under a
fresh empty one; `check-release-hygiene` fails a mismatch. When another flow tagged first, `flow release`
merges `main` and re-cuts all three past the newest tag (folding `main`'s Unreleased in); merge by hand only on
a conflict beyond the release literal.

**The bump class — the one statement of this rule.** It is the operator's call, made at Approve? and recorded
there (`flow approve --confirmed --version=<class>`).
- A fold flow (`--reflections`) is never asked: it merges unreleased, one `## [Unreleased]` entry, no tag.
- No later gate asks again; a bare Verified?, a class stated in the plan, or a sync's precedent is not the call.
- With **no class on record** at pre-release, ask "which bump, or unversioned?" **before** the prep commit (in
  the same message as the next Verified?/Release?) and record it with `flow bump <class> --confirmed` (or
  `--version=<class>` / `--no-version`). Never run the gate to discover it.
- A class learned after the prep commit means re-cutting the commit and the heading.

**The changelog heading must agree with the class** (CI derives the bump from it); reconcile before the prep
commit:

| Flow | Entry goes under | Why |
|---|---|---|
| MINOR | `### Added` / `### Changed` | those headings are what prove a MINOR |
| PATCH | `### Fixed` / `### Removed` | an `Added`/`Changed` block derives `unknown` against `bump:patch` |
| unversioned (harness: playbook, skills, CI) | `### Changed` | the label is `bump:none`, so no derivation reads it |
| versioned release folding a sibling's unversioned `### Changed` line | the heading this release's class needs | the version being cut decides; say so in the prep commit message |

A PATCH held against an `### Added` entry is a deliberate override: say so in the PR body and prep commit.

**Every flow owes one `## [Unreleased]` line** — an unversioned one (`flow release --no-version`, on the
operator's word) included, even for internal-only work: it is the only record of what shipped without a tag.
`check-release-hygiene --pr` passes a `bump:none` branch with no entry, so green is not proof.

**A behaviour change after Verified? is not covered by it** (a review fix or a mid-checkpoint "fold it in"):
it goes back through `flow verify`, which redeploys and re-asks. So fix review findings before Verified?. Never
answer a gate refusal with `--confirmed` in the same turn — the word was spent on the question just re-asked.

**A code-free release flow** (only commit = the bump) cuts the prep commit at implement (`flow verify` refuses
an empty branch); pre-release validates and tags; the PR says Verified? covered the base. The new image tag
makes verify rebuild all five images — `docker tag` unchanged ones first, or warn of the full build.

- [ ] the `## [Unreleased]` changelog entry every flow owes — an unversioned flow included — with the
      `bump:minor` / `bump:patch` / `bump:none` label agreeing with it
- [ ] (versioned) one release-prep commit holding the VERSION bump, the compose image-tag default moved
      with it, and any README / docs/CONFIGURATION.md sync
- [ ] **after any merge of `origin/main`, the changelog is proven before the gate pushes**: a three-way merge
      can attach your lines to the renamed, already-tagged block — diff `CHANGELOG.md` against `origin/main` and
      confirm your lines are under `## [Unreleased]`
- [ ] (versioned) the operator was told the commit range and whether `app-server` gets recreated (kills every
      in-flight turn; the drain covers only bff) — with Verified? or Release?. A tag number a parallel release
      moved is the gate's, not a new question

## release

```flow
merge = merge
```

**Run `flow release` bare** and let the gate decide (`release.ask = on-change` answers Release? itself when
everything since Verified? is release prep, docs or tests; a standing yolo answers it otherwise). Never pass
`--yolo`. On `NEEDS-OPERATOR Release?`, ask in chat and pass **`--confirmed` alone**. Fold and unversioned
flows merge unreleased in one run. **When the Release? word arrives after any gap, `git fetch` and re-derive the
tag immediately before the call**: the word is spent by the approval even when publishing stops, and a sibling
that tagged in the meantime means re-cutting the prep commit after the fact.

**The gate publishes**: push, PR, CI wait, merge, annotated tag on the merge commit, then records the release
(tag, `release.artifact`, GitHub Release from the changelog) and reads it back. Run no `git`/`gh` step and no
`flow release-done` (finish's catch-up recorder). You author only **`.dev-flow/<slug>/pr-body.md`** from
`.github/pull_request_template.md` (every section, the changelog entry, the commit Verified? covered); the gate
will not synthesize one. `publish waiting` (CI outlived 30 min): re-run `flow release` in the same turn.
`publish stopped` names the fault. Hand-poll traps and PR-body edits: `lettuce-pr-and-ci`.

**`release.artifact` proves the release shipped**: the tag triggers `publish.yml` (five images to GHCR, then
`latest`), and the gate refuses to record while the registry lacks the tag — a green pipeline once pushed
nothing. An unversioned flow tags nothing, so both stand down.

**The tail runs from `main` before `flow finish`**: `flow release` → the `- [ ]` lines below → `flow finish`
(which runs `release-from-main`, and would otherwise record the release and drop the worktree with
`deploy-check` never run). A line is closed by doing it: the first `flow finish` lists open ones, the next
closes out.

```flow-check release-from-main
bun run build
bun run check-release-hygiene
```

- [ ] after the merge, from `main`: `bun run build` **first** (`deploy-check` compares the served bundle with
      this host's `web/dist`, stale after a worktree release; the `release-from-main` block rebuilds too late),
      then `bun run deploy-check` green, plus `bun run ui-check` and `bun run smoke` where they apply. These
      stay lines because each may rebuild or redeploy the machine's own stack — a judgment about whose turns
      are in flight. **A line is closed by what it showed, written in `flow finish --note="…"`** — a red tail is
      a result to record, not a wall to die at, and a flow left at `stage: release` with a worktree behind it is
      the worst outcome available. The four cases and their honest close:
      - *the merge moved something an image carries* — the order matters: `bun run build`, then
        `bun run build:bff` and `docker compose -f docker/compose.yml up -d --no-deps bff` (`## global`),
        **then** `deploy-check`; running `deploy-check` first FAILs on build identity by construction. When
        another flow's review or someone's turn would be hit instead, record what `deploy-check` says and hand
        off. Never offer a shared-stack redeploy inside the Finish? question.
      - *the merge moved nothing an image carries* (docs, specs, scripts, CI): there is **nothing to rebuild**,
        and `deploy-check` still FAILs on Build identity because `BUILD_INFO` carries a newer sha over an
        unchanged bundle — that FAIL is this close, and `web/dist` matching is the proof. Record both.
      - *the machine's own stack is down* — `deploy-check` answers `Unable to connect`, which is an outage of
        the check, not a fault in the release. Record it with the quoted `docker ps --filter
        publish=8090` line and hand off. Before reading `deploy-check`, check what holds 8090 anyway (`docker
        ps --filter publish=8090 --format '{{.Label "com.docker.compose.project"}}'`): anything but `lettuce`
        is a test instance, not the operator's stack. If the operator's stack is down, the operator can ask for
        a test instance from `main` instead; report it as that, not as the machine check.
      - *the merge moved a non-`bff` image* (an upstream sync or pin bump: `app-server`, `channel-gateway`, a
        sidecar): a lone `build:bff` + `up -d --no-deps bff` pairs the new `bff` with an old `app-server` — a
        mixed stack nobody ships, and `deploy-check` goes green over it. Name the components whose images lag,
        record what `deploy-check` says, and hand the image move to the operator's own `up` in the finish note.
      When the operator tells you to bring the machine's own stack up, the unscoped `up` is refused for a reason
      and recreating `app-server` remains theirs: `docker compose -f docker/compose.yml create app-server` →
      `docker start lettuce-app-server-1` → `up -d --no-deps bff searxng ddg-mcp`. Say what you did.
- [ ] (versioned) a release's image tag lags the checkout on a build-locally host (the compose default moved with
      `VERSION`, so build identity fails): from `main`, clean, `bun run build:bff` then `docker compose -f
      docker/compose.yml up -d --no-deps bff` (`## global`), and `deploy-check` goes green. The GHCR images are
      the shipped artifact either way. A pulling host sets `LETTA_IMAGE_NS` / `LETTA_IMAGE_TAG` in its own
      `docker/.env` — the operator's choice, never an agent's edit. **An unversioned flow tags nothing, so this
      line is not yours**: say so in the finish note and it closes.

Against the machine's own stack at release, a stale build is answered with `bun run smoke
--allow-stale-build`, naming the build it covered. `smoke`/`ui-check` there read
`.pi/local-secrets/test-password.md` (export `LETTUCE_TEST_PASSWORD`).
