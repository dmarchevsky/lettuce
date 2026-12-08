# lettuce — dev-flow playbook

<!-- Operator-owned and tracked: a change rides a flow and a PR like any other file. `flow init --write`
     writes the live copy on the operator's word; `flow init` alone runs the doctor.
     Committing it is the one `-f` add that is right (`.dev-flow/` is ignored, this file is tracked):
     `git add -f .dev-flow/project.md` on its own line — a plain `git add` exits 1 and silently drops
     the `&& git commit` chained after it.
     Cite AGENTS.md by section name, never by rule number. -->

## global

```flow
defaultBranch = main
branchPattern = feat/{slug}
worktreeDir = .dev-flow/{slug}/worktree
```

```flow-guard
confirm \bdocker\s+(?:container\s+)?(?:restart|stop|kill|rm)\b[^\n]*(?:lettuce|app-server|channel-gateway) :: a bare docker command on a compose container tears the namespace holding bff and channel-gateway
deny    \bdocker\b[^\n]*\bcompose\b[^\n]*\bup\b(?!.*--no-deps)                                    :: an unscoped `up` can recreate app-server and kill every turn in flight — redeploy bff with `docker compose -f docker/compose.yml up -d --no-deps bff`, or route it through `flow verify`; a full `up` is the operator's to run by hand
confirm \bdocker\b[^\n]*\bcompose\b(?:(?!\bexec\b)[^\n])*?\b(?:rm|down|stop|kill)\b        :: stops running containers — a command `exec`ed INSIDE the owning container is exempt (removing root-owned residue there is the sanctioned cleanup shape), so keep the word `exec` out of the rest of the command
confirm \bdocker\b[^\n]*\bcompose\b[^\n]*\brestart\b                                              :: drops the permanent upstream connection and any turn in flight
confirm \bdocker\b[^\n]*\bcompose\b[^\n]*\bup\b[^\n]*(?:^|\s)app-server(?=\s|$)                    :: recreating app-server drops the network namespace bff and channel-gateway live in and kills every turn in flight
protect docker/.env*                                                                               :: gitignored live secrets and their backups — never echo the values
forbid  docker/secrets                                                                             :: gitignored secret storage
```

Feature work lives in the worktree dev-flow creates at `.dev-flow/<slug>/worktree`; the main checkout
stays on `main` with a clean tree and only takes merged PRs. Area mechanics live in `.agents/skills/lettuce-*/SKILL.md` —
read the one AGENTS.md's table names before planning. Upstream `letta-code/` is read-only and is never
patched. A plan document rides its own feature's branch and PR, never a PR of its own.

**A pushed PR whose flow is gone still needs a real worktree.** There is no flow shape for follow-up work on a
branch that is already pushed with no live flow — `flow approve` only cuts a *new* branch from `origin/main`,
it cannot adopt an existing one. The shape is a worktree where a flow would have made one
(`.dev-flow/<slug>/worktree`, checked out on the PR's own branch); commit and push there, and **the operator
types the merge** — no flow means no gate to carry a merge, and AGENTS.md's *Hard rules* ("never push
`main` or a tag without asking") cover merges as much as tags.
Never author commits in a `/tmp` scratch worktree: `flow status` and `check-worktree` cannot see it, tmp
cleanup reaps it with the commits still unmerged, and `gh pr merge` by hand while another flow sits at
pre-release is how the second commit landed without either guard noticing.

**Production deploy is the operator's alone:** the agent publishes — branch, PR, merge on the operator's
word for that PR, annotated tag, all through `flow release` (outside a flow, the paragraph above applies:
the operator merges) — and stops there. It never deploys prod and never asks whether a deploy
happened.

A `flow-guard` rule matches shell text, not intent: a `gh pr create --body "…docker compose down…"` trips
the confirm rule, so a body that quotes a command goes in a file and comes in with `--body-file`.

**A new `deny` is not landed until the docs stop typing the shape.** `git grep` the forbidden form across
`AGENTS.md`, the skills and this playbook — env-prefixed and reordered variants included, since a deny is a
regex over shell text and `COMPOSE_PROFILES=<…> docker compose … up -d bff` trips it exactly like the bare
form — and give each hit the sanctioned shape or route it to `flow verify` / the operator. A session's own
`flow guard` probe prints the doc's line as BLOCK and the docs commit still skips it, because it lives in
prose and nothing greps for it. `--no-deps` is not always the fix: a profile test needs the sidecar to
start, and `up -d --no-deps bff` starts neither.

The lifecycle confirms are not only about `compose`. A bare `docker restart lettuce-app-server-1` tears down
the same namespace that holds `bff` and `channel-gateway`, so `bff` loses its upstream route and every turn in
flight with no drain, and an unscoped `up -d` from a worktree silently recreates `app-server` on the shared
stack. The bare restart asks the operator; the unscoped `up` is denied outright, because a safe form always
exists and asking only taught the agent nothing — an approved ask returns no reason, so one session repeated
`up -d bff` twelve times, a popup each, and none of them would have touched `app-server`. Both are a seatbelt,
not a seal (a variable or a script that stops things for you walks past them), so the rule that actually governs
is the implement one: *never unscoped by hand*. This paragraph is the one statement of the `--no-deps` rule;
the others point here. Scope to `--no-deps bff`, or route it through `flow verify`,
which owns the question of who is being displaced. **`--no-deps` is mandatory on every hand `up`, including
after a bump:** once the release-prep commit moves the compose image-tag default with `VERSION`, even
`up -d bff` *without* `--no-deps` recreates `app-server`, because its image reference moved — the belief
"`up -d bff` only touches bff" holds right up until the bump commit, then it kills every turn in flight with
nothing in the output saying so.

A force push needs no rule of its own: dev-flow asks the operator before any `git push --force` /
`--force-with-lease`, and their word is the `DEV_FLOW_ALLOW_REWRITE=1` prefix. A pushed branch is still
updated by merging `main` into it — that includes a contributor's fork-PR branch, pushed to under
maintainerCanModify with a PR comment saying so — never by rebasing it.

**What a `yolo` word does here.** dev-flow pre-answers every later checkpoint after a yolo. This playbook
withholds two of them from a standing yolo, and both are still asked in chat:
- **Verified?** — prose only, no knob: a plan- or implement-stage yolo is **never** replayed onto `flow verify`
  as `--yolo --confirmed` or `--confirmed`. "The container is up and the agent looked" is not the word, and a
  gate that records `verified (yolo: pre-confirmed)` has recorded nothing a human saw (AGENTS.md's
  *Definition of done* is a human word).
- **Release?** — `yolo = until-release` in `## release` says how far a yolo reaches and what still overrides it.

Only a Release? answer, or a yolo given **at** the Release? checkpoint, is the ask AGENTS.md's *Hard rules*
require for *that flow's* merge and tag. No yolo buys anything outside its own flow (another flow's tag, a
prod deploy). A word given **does** cover a number a parallel release moved after it: the release call is a
bump class, never a number, and when another flow tags first the gate re-cuts the prep itself (`release prep
re-cut: <old> → <new>`) — say the new tag in your report; do not ask it again.

A `flow-guard` rule also matches a pipe: `docker compose logs bff | grep up` (or `… | grep stop`) trips the
`up` deny or the lifecycle confirm. Save compose output to a file, then grep the file.

`protect` and `forbid` name a path and its subtree; a glob works in the **last segment only**, as a
sibling set: `protect docker/.env*` covers `.env` and every `docker/.env.bak-20261021` a variable flip
leaves beside it. Flip a variable **in place** anyway instead of copying `.env` aside, and never `-f` add
an ignored dotfile — `git add -f docker/.env.bak` is a public secret, not a shortcut.

**A probe never prints a credential file.** `protect` and `forbid` keep secrets out of git; the session
transcript is the other leak, and reviews and reflections read it back. To learn what a credential-bearing
file holds, grep for key names (`grep -o '"apiKey"' file`, `jq keys file`), never `cat` it; a per-machine
password is read into a variable or a file descriptor, never printed — `head -c` on the file is a leak
too. A plan-stage environment survey that `cat`-ed a live models.json dumped a provider apiKey into the
transcript this way.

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

**Every code plan is a spec** (dev-flow's Approve? gate enforces the shape; `--patch`, `--docs` and fold flows
are exempt): `## Goal`, `## Requirements`, `## Out of scope`, `## Approach`, `## Risks`, `## Verify`.
- **Requirements** are numbered outcomes someone can check (`R1. Settings → About shows Codex CLI 0.174.0`), not
  tasks. A sync's requirements are what must still work after the bump, not "bump X". The measurements and probes
  the plan already ran go under `## Approach` as evidence. What verify finds is the gate's, in
  `.dev-flow/<slug>/verify.md`, so never append a "Verification record" to plan.md.
- **`## Verify` holds the `flow-verify` block, and every step names its kind and the requirements it proves.**
  Every requirement needs at least one step:
  - `run R1: <command>` — the gate runs it in the worktree after the deploy, with `$DEV_FLOW_PORT`,
    `$DEV_FLOW_SUFFIX` and `$DEV_FLOW_DATA` set, and exit 0 passes. This is the default for anything a command can decide
    against the flow's own instance: `curl -fsS http://127.0.0.1:$DEV_FLOW_PORT/…`, `docker exec
    lettuce$DEV_FLOW_SUFFIX-app-server-1 codex --version | grep -q 0.174.0`, `scripts/review-instance.sh compose
    exec -T bff …`. LET-9 left two such `docker exec` checks to the operator as looks, and a yolo then recorded
    them as seen.
  - `test R1: <file> › <test name>` — a test `bun run verify` runs (`bff/src/x.test.ts › rejects a stale token`).
  - `look R2: <what the operator sees>` — only what needs a person: a screen, a flow through the UI, in the words
    on the screen.
  - `defer R3 (<why>): <what>` — what no review instance can check: the operator's own endpoint or key (a real
    Codex or Claude worker turn, Google OAuth), the tunnel, the bot, prod data. It is carried as owed to
    Release?, the PR and Jira, so name it here instead of in prose.
- `deploy = none | app | full`. `full` is any change to what the app-server image builds (an upstream or CLI
  pin, `docker/codex/`, compose itself). dev-flow raises it to `full` on its own when the diff reaches
  `fullDeployPaths`, so name it to say what is checked inside the rebuilt image. `none` is a host script, a
  pin proved read-only (a `run` step: `docker run --rm <image> --version`), or docs.
- `profiles = google` adds a compose profile to the flow's own instance. `cloudflared` and `telegram` never
  run on one, because they would take the machine's tunnel or bot; their checks are `defer` steps.

- [ ] (ui) mockups of every changed surface, rendered at 390 and 1280 by `bun scripts/mockup.ts` and embedded in plan.md

A mockup rendered **at plan** has no worktree to link — `flow approve` is what creates it — so link the
**main checkout's** `web/src/styles.css` (`../../../../web/src/styles.css` from `plan/mockups/`), and
never another feature's worktree, which drifts and is removed at its finish. **After** approve, re-link
and re-render every mockup you keep using at **this feature's** worktree stylesheet
(`../../worktree/web/src/styles.css`) — the main checkout lacks every class the branch adds until it
merges, so a re-render against it silently loses the new styling. Check the link resolved before
trusting a shot.

**Render with `scripts/mockup.ts`, never a hand-typed chromium call**: `bun scripts/mockup.ts
<screen>.html --width 1280 --height 900 --out <screen>-desktop.png`. It passes the
`--blink-settings=primaryPointerType=…` flags `chrome-headless-shell` needs to report
`(pointer: fine)` / `(hover: hover)` — a plausible `--primaryPointerType=4` is accepted and ignored — and it
fails the render when the stylesheet `<link>` does not resolve. Two flows since that script landed have
typed the incantation by hand, dropped those flags, and approved 1280px shots of a page that was never
styled as the desktop it claimed to be. `lettuce-ui-verification` holds the recipe.

Write the plan to `plan/` **as the discussion goes**, not when it ends: pi has auto-compacted at the
`release` stage twice now, and a plan that lived only in the transcript was gone with it — the gates read
the file, so the file is the work's memory. Pace the gates the same way: land each one's output on disk
before moving on.

**A change that stands in for upstream letta-code behaviour names the upstream path it short-circuits**
(`file:line`) in the plan — in a `--patch` flow, in the plan line, before Approve? — so the ordering
assumption is on disk and checkable before code is written. (A cache once keyed its fill on
`runtime_start_response`, but upstream replays state *before* that response
(`src/websocket/listener/commands/runtime-start.ts`); the design could never fill and was rewritten after a
second review round.) The same applies to **any claim about an upstream change**: name the local file,
route or tool the claim reaches, or mark it **unadjudicated** — a quoted local anchor is the artifact, not
prose asking for care. (A plan asserted an upstream guard was local-relevant; ~25 implement calls later the
guard turned out to wrap only the cloud client's stream path.)

**A source citation is not proof of an ordering or an ownership claim.** Two shapes of plan claim survive a
read of the source and die on the machine: *who else can mint the same name in a shared directory*, and
*which of two competing shapes the code actually reads*. One plan reasoned "one process, one scratchpad"
while `getNextTaskId()` is per-process and `createBackgroundOutputFile` truncates — both in files the plan
stage had already read — and nested subagents overwrote each other's transcripts; another cited an upstream
read path for the wrong precedence (top-level outranks nested, not the reverse) and implement paid a wrong
**Critical** adjudication plus a rebuild. A claim of either shape buys a cheap **discriminating probe** —
the shortest run whose two candidate answers differ — executed *before* the deploy/verify ask and quoted in
plan.md (in a `--patch`/`--docs` flow, in the plan line). What makes such a claim confident is that the
source was read; what makes it true is the probe.

**A plan states the bump *class*, never a literal version tag** — MINOR or PATCH, nothing more. The tag is
cut at pre-release and a parallel flow can release while this one is open: a plan that guessed the next tag
was stale on arrival (the real tag landed one minute before the plan was written) and the correction had to
be paid at pre-release. And **a step or measurement the plan names as a gate must be closed explicitly, not
outlived**: a step plan.md names ("capture a real `tool_return_message` with an image part before trusting the
shape") survives approve, both implement workers and the first Verified? unless it is a `flow-verify` step: a
`run` step the gate executes, or a `defer` step it carries as owed. A gate the block cannot hold is listed as
done or waived in the Verified? message, because the tier-2 counter carries playbook items only and nothing
else notices.
The duty reads the same for a plan line's *work* items (one beat later than the steps above, at pre-release):
a `--patch`/`--docs` flow whose approved line
promises a slice ("last one: the render-test env") lists every named item as landed or dropped at
pre-release — PR-body prose is not a checkpoint, and one promised slice once rode into a merged PR as a
Notes disclosure nobody was asked about.
When the operator waives a named precondition verbally, write the waiver into plan.md (in a
`--patch`/`--docs` flow, which has no plan file, into the plan line) and the PR body — what was measured, or
that the work proceeded unmeasured and what would change if the number comes back low — so a precondition
cannot die silently behind a proceed-anyway.

**A promised ordering proof must be schedulable**: a run that has to go red *before* something is green is
placed before the commit that would make it green. If that order cannot be kept, drop the promise at
Approve?, where it is a decision, not in implement, where it silently becomes unperformable (a plan carried
both orders, the pin landed first, and the red run never happened).

**A plan proves the feature's own runtime precondition, not just that a model exists.** "Prove there is a
model before driving a turn" is the special case of a wider duty: name what the feature needs to be
*testable* — a login in the container, a compose profile up, an OAuth scope granted, a file under
`$LETTA_STATE_DIR` — and prove it in the running stack with one read-only probe, quoting that probe's
output in plan.md. A roadmap brief's claim that "the image carries `gh` plus a persisted login" went into
an approved plan unproven and died at implement, where `gh auth status` in the container answered *not
logged into any GitHub hosts* and the feature could not be exercised at all. A brief's assertion is not
evidence. The same probe settles a bullet that needs a compose profile token: quote `/api/status`'s
`features` for the token, or write the bullet as **waived at plan time** — a bullet that needs `codex` or
`claude` (or `images`, or `telegram`) on a stack that does not carry it is discovered unwalkable at the
checkpoint, where the only close left is a verbal gap. **A trigger this one-stack machine cannot force defines
its own container pass at plan time**: a feature woken by an app-server reconnect cannot be driven here —
restarting `app-server` takes the network namespace holding `bff`, and the in-process state with it — so the plan
says in words what the container pass is (a unit-level proof plus a probe, with the live reconnect named as
unreachable here) instead of assuming it can be staged and leaving the feature to ship on unit tests alone.

**An asked-for *skill* settles its harness before the flow starts.** `.agents/skills/` is this repo's dev
harness — pi reads it in the checkout, nothing mounts it into a container, so it reaches no agent.
`docker/agent-skills/` is what ships: the bff image carries it and `bff/src/agent-skills.ts` installs it into
`/root/.letta/skills` on every connect, global to every agent (Settings → Global skills). Ask which one is
meant when it is ambiguous — guessing wrong once cost a whole extra flow for a skill that could never reach
the app.

**An Approve? answer carries more than a yes.** When it names a class — "Approve patch" — on a flow that was
started without `--patch`, it names the **bump class**, not the mode: a mode is proposed at `flow start` and
cannot be bolted onto a started feature (the refusal only hints at `--ui`). Record it with
`flow approve --confirmed --version=<class>`; the bump-class rules are in `## pre-release`. Turning `--ui` on
for a plan-stage flow is `flow start <slug> --ui` **in place**, never abort-and-restart, which throws away the
flow identity for nothing.

**A `--ui` plan answers direction before it paints.** Open direction questions go in a chat beat *before*
`plan.md` and the mockups: an Approve? that arrives with questions *and* finished renders means every render
may have to be redone — six mockups were rendered, the operator then said "make configuration universal",
and all six were redone.

Anything user-visible starts with `flow start <slug> --ui`. A docs-only change (nothing under `bff/`,
`web/` or `docker/`) still needs a flow: `flow start <slug> --docs` — and `--patch` / `--docs` are the
operator's grant in chat, never self-selected. `flow approve` cuts the branch from
`origin/main` as this clone last fetched it, so `git fetch` right before approving — an unfetched
`origin/main` puts the whole feature, its diff and every `flow check`, on a stale base that pre-release
pays for with a merge and a full CI re-run. Local-only commits on `main`
(`git log origin/main..main --oneline`) never reach the branch at all.

**A fold is not done until a repo-wide grep says so.** When a reflection names one stale string or verb,
`git grep` the whole tree, not the file the note names: a rename that left `ponytail-review` printing in
`scripts/verify.ts`'s epilogue cost an extra commit, and the note itself pointed nowhere near it.

A fold **rewrites addresses before committing**: a reflection records what it really saw — one carried a docker
bridge-gateway address verbatim — and `check-prod-info` fails any tracked file holding a private IPv4, so a fold
that copies a literal LAN or bridge address out of a reflection is doomed to fail its own gate. Reword it to the
mechanism ("the bridge-gateway address of the compose network"), or to RFC 5737's documentation range where a
literal example is the point.

A fold **re-proves each reflection's claim against the thing it describes** before committing, not just greps for
stale strings: in one fold three of nine folded claims were false as written, and a wrong rule in a rule doc is
worse than the missing rule it replaced. **When the claim is about dev-flow behaviour, the thing it describes is
the installed plugin** — read the version out of `~/.pi/agent/npm/node_modules/pi-dev-flow/package.json`, find
which of its releases touched the symptom in that build's `CHANGELOG.md`, and read that release's own text before
the row enters the playbook. Do not guess the version or how far back the fix landed, and do not fold a rule the
installed build already enforces or already replaced: two folds shipped exactly that, in one case charging the
newest releases with fixes that had landed releases earlier, and each false row was caught only by a fresh read of
`node_modules` — after Verified?, so it cost a refused Release? and a correction commit.

Closing a fold takes **one** `flow reflect done` call with every id listed (`done r58,r59,… <note>`): since the
ids became stable the gate validates the whole list up front and checks off nothing on a bad one, so a row-per-call
loop is ceremony.

And a fold touching `AGENTS.md` **buys room first** — `bun run check-docs --print-size` shows the bytes left, and
the file ships within a hair of its budget, so a two-line addition costs several byte-shaving runs; move
task-scoped prose into a skill in the same commit.

## implement

```flow
setup = cp -n "$(git rev-parse --git-common-dir)/../docker/.env" docker/.env && bun install
test = bun run verify
run = docker compose -f docker/compose.yml up -d --no-deps bff
devInstance = per-flow
port = 8091
maxInstances = 2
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

**Every flow verifies on its own instance; the machine's own stack is never a review stack.** Project
`lettuce` on 8090 with `$LETTA_STATE_DIR` is the operator's app and their data — no flow deploys there.
`flow verify` reserves a free instance from 8091 (`maxInstances` of them; this 8G machine fits two), runs
`scripts/review-instance.sh` against it — compose project `lettuce-<slug>`, its own bff port, agent-app ports
`3000+N·100…`, throwaway state in `.dev-flow/<slug>/dev-data`, its own `dev-<slug>` image tags so nothing
retags the operator's images — sets the one standard review password (`LETTUCE_TEST_PASSWORD`, saved
once in the main checkout's gitignored `docker/.env`; every worktree's copy carries it), proves `health` and `servedBuild`, and asks
Verified?. `flow verify --confirmed` records the answer and **brings the instance down** (containers,
volumes, data, its images). A re-verify at pre-release brings one back up and down again the same way. When
both are taken, verify waits for one to free (`devLockWait`, 30 min) and never replaces another flow's
review: say who holds them (`flow status`) if it gives up. A sync or pin bump is reviewed on the flow's own
instance too: the change reaches `fullDeployPaths`, so verify runs `devFull` (every image rebuilt under the
instance's tag) — it kills nobody's turn, so it is not an operator's command any more.

**`flow verify` is the only deploy for review — never a hand `build:bff`, `up` or `scripts/review-instance.sh`.**
A hand deploy skips the reservation and the served-build proof, and verify redoes it minutes later anyway
(LET-4 built twice per round). A mid-flow recheck is `flow verify` again: it redeploys this flow's own
instance and asks again. The guard's `--no-deps` deny stays on hand-typed `up` commands: there is no hand
deploy left that needs one.

`bun run verify` is the whole offline half (worktree, version pins, prod-info, release hygiene, docs,
lint, typecheck, tests, build), so no separate `build` key. The commands assume `bun` on PATH, which the
harness env does not guarantee: `bun: command not found` means pi was started without `~/.bun/bin`, and
the fix is a symlink into a directory already on PATH (`ln -s ~/.bun/bin/bun ~/.local/bin/bun`) — a
machine fix, not a playbook edit. A tier-1 test must not bound wall-clock time: `verify` runs the whole
suite, so a test that asserts milliseconds loses on a loaded machine and costs a full verify cycle — one
perf test failed inside `flow verify` and was rewritten to assert the deterministic work count with a
loose ceiling that only catches deleting the bound. Assert the count the code enforces, not a tight
millisecond budget under full-suite load — the one allowed elapsed-time form is exactly that loose ceiling,
whose only job is to go red when the bound gets deleted. `bun run ui-check` can fail the same way from a fresh worktree: its
`bun install` resolves a Playwright whose pinned Chromium build is not the one this machine caches, so
either `npx playwright install chromium` once, or set `PLAYWRIGHT_CHROMIUM` to the cached
`~/.cache/ms-playwright/chromium_headless_shell-<build>/chrome-headless-shell-linux64/chrome-headless-shell`.
A fresh worktree has no `docker/.env` (gitignored) — `setup` copies it in when `flow approve` creates
the worktree, or the state-dir default lands inside `.dev-flow/<slug>/`. It reads the file from the
**main** checkout through `git rev-parse --git-common-dir`, because a linked worktree has no
`docker/.env` of its own and a
relative `../../` breaks the moment `worktreeDir` changes depth. A failed `setup` fails `flow approve`
and runs again on the next one; a `--docs` flow skips it — **so nothing is installed there**: a docs flow
whose task runs a project tool (`bun run screenshots`, a Playwright render) must `bun install` in its own
worktree first, and `bun run build` when the tool needs `web/dist`, or the tool fails confusingly (`No
build at web/dist`, a Playwright that cannot resolve); when a screenshot is the artifact (the README
generator), the render-size rule in `lettuce-ui-verification` applies too. **A `--docs` flow stops being
docs-only the moment its branch touches anything that is not documentation** — and **`scripts/` is gate code,
not prose**: dev-flow decides the mode by path, so a `--docs` branch that edits `scripts/*.ts` gets the tier-1
checks back at the gate and `verify`/`release` require them green. Run `bun install` before the gate does
(PR #149 shipped `scripts/` edits through a docs flow that ran nothing over them), and say in the PR body
which checks ran, which the mode skipped, and that the container pass was skipped and why.

A scratch browser script is a worktree file too:
it lives **and runs** inside the worktree (`…/worktree/scripts/scratch.ts`), because that is what makes `bun`
resolve *this* worktree's Playwright *and* the sibling `./harness.ts` helpers. Anywhere else it cannot resolve
one of the two, and which import fails first decides the message — `ERR_MODULE_NOT_FOUND: playwright` from a
temp dir, `Cannot find module './harness.ts'` unless you import the worktree path by hand
(`../worktree/scripts/harness.ts`), or `Executable doesn't exist at
~/.cache/ms-playwright/chromium_headless_shell-<other>/…` from the flow dir or the main checkout, which reads
like a machine problem and is the same cwd problem. `PLAYWRIGHT_CHROMIUM` is the override for the last one only. **This rule beats dev-flow's generic one**
(its implement reference puts scratch in `$TMPDIR` / `mktemp`), and the failure it prevents is quiet, not
loud: run from the flow's tmp dir, `bun` resolves Playwright from the **main checkout's** `node_modules`;
from a true temp dir it resolves bun's global cache — at a *different version*. Either way the probe drives
a browser build the worktree does not use, and its result is about that. A relative `./harness.ts` import is
the only part that fails loudly, and a scratch stays invisible until it is *committed*, at which point
`bun run lint` and `bun run verify` go red over it. So: worktree, deleted before `flow check`, never
committed. Resolve sibling paths from the same place — the
upstream clone is `../letta-code` **from the main checkout** (AGENTS.md's `~/work/letta-code`), a path that
does not exist from inside a worktree, so a probe that assumes `$repo/letta-code` reads nothing and reports
upstream unchanged.

**A new script that wraps an incantation a repo skill already documents copies it verbatim and re-proves
it.** A flow rewrote the chromium flags from memory into `scripts/mockup.ts` as `--primaryPointerType=4`
— silently ignored by the headless shell — while `lettuce-ui-verification` already carried the working
`--blink-settings=…` form, so the tool rendered unstyled desktop mocks and looked healthy; the independent
review's only must-fix. The skill is the source of truth, and wrapping its recipe needs one empirical proof
that the wrapped form actually applies (there: a `matchMedia('(pointer: fine)')` probe printed from the
render).

**Use the harness instead of re-deriving it.** `scripts/harness.ts` exports `devSignIn` / `signInPage` /
`requireTestPassword` (sign-in), `openPane` (rail and phone bottom-bar navigation), `servedBuild` /
`assertServedBuild` / `requireServedBuild` (which bundle a stack actually serves), `cookieJarLine` and
`headlessRenderArgs`; `scripts/dev-login.ts` prints a cookie jar (0600) and the agent ids from a shell.
Four flows have hand-rolled a sign-in driver anyway. Four more re-ran the whole `ui-check` suite (~2 min
each) to land three assertions: `bun scripts/ui-check.ts --list` names the sections and `--section <name>`
runs one, and `scripts/screenshots.ts --shot <name>` renders one image. And a probe of a running stack
calls `assertServedBuild()` immediately before it measures — a parallel `build:bff` retags the image under
you mid-pass.

**A compose profile a check needs goes in the plan's `flow-verify` block** (`profiles = google`): verify
adds it to this flow's instance only. Never edit `COMPOSE_PROFILES` in any `docker/.env` for a review — the
main checkout's copy is the machine's own stack, and review instances ignore it.

**Commit, then build, then measure.** The bff image bakes the git sha into `BUILD_INFO`, so a commit made
after `build:bff` leaves the stack serving the previous sha and the served-build gate refuses with what reads
like someone else's redeploy ("serving …+58046b8d, this checkout is 01849ccb") — one flow paid two full image
builds and a full `ui-check` pass, and first concluded another session had redeployed over it, before finding
its own sha had moved after the build.

**A stale-build refusal on a review instance is answered with `flow verify`.** When `smoke` / `ui-check`
refuse because the served sha is not this checkout's, the instance is this flow's own: `flow verify`
redeploys it (a moved upstream pin makes it `devFull`). Only against the machine's own stack, at release,
is a stale build answered with a label: `bun run smoke --allow-stale-build`, naming which build it covered.

**Verify is two steps, and the first one is the deploy.** `flow verify` (no `--confirmed`) rebases the
branch onto `origin/main` when it is behind, then runs `dev` itself on this flow's own instance — `build:bff`, then `up -d` — proves
`health` and `servedBuild`, and returns `deployed for review on port <n>`. Its `dev ran (…)` line is the record of that
deploy; do not run the step by hand first, and do not write "no container was rebuilt" into a PR whose
verify printed it. **That deploy is the one the operator clicks**: sign in, look at the change, then ask
Verified? in chat and record it with `flow verify --confirmed`. That second run does not deploy again over an
unchanged tree, records the word and brings the instance down; it refuses if `origin/main`
moved since — run `flow verify` again rather than asking over a tree that is no longer what ships. When a
parallel flow released while this one was open, merge `origin/main` into the worktree **before** asking
Verified?: the collision is `CHANGELOG.md`, which verify's own auto-rebase cannot resolve, and a question
discarded by the moved gate has to be re-asked after a hand rebase plus a full verify re-run. A
rebase that stops on conflicts is aborted and handed back: resolve it in the worktree, then re-run — and
after any hand-resolved rebase or merge, sweep for conflict markers before the next commit:
`git grep -nE '^(<<<<<<<|\|\|\|\|\|\|\||>>>>>>>)'` — let it stand alone, since `git grep` exits 1 when the tree
is clean and would silently take your `&& git commit` down with it. The release gate refuses branch-added
markers, but it fires only at release and a `--docs` flow skips the tier-1 hygiene scan that would otherwise
catch them — the window is exactly the hand-resolved rebase, and one such marker rode several commits in a
tracked doc before the next worker's `verify` found it. When
the operator asks you to "deploy this branch", `flow verify` is that command. `health` is a single `/readyz` probe; dev-flow
retries it within `healthWait`.

**Prove there is a model before driving a turn.** A fresh state dir can hold no provider and no agent, so
every message answers `llm_error` — `Provider is not configured: openai` — and a conversation-driven check
fails for a reason that has nothing to do with the change. Read `GET /api/status` and `/api/model-caps`
first. A stand-in provider stands up in one request (`POST /api/providers` with `{name, type:
"llama-cpp", baseUrl: http://host.docker.internal:8080/v1, models:[…]}` against any OpenAI-compatible
endpoint — with no `host.docker.internal`, the bridge-gateway address of the compose network is the host) and
comes down with `DELETE /api/providers?prefix=…`, so leave the stack as you found it. The same symmetry
holds for an agent a check had to create: it *can* be deleted (`agent_delete`, behind Agent → General's
destructive row) and the rule above still applies — clean up what you made, never what you were handed.

A look at the running stack never mutates operator state on its own. Move nothing under
`$LETTA_STATE_DIR` or `/app/auth`, never claim an instance you were not handed, and keep nothing durable in
a container path — the next recreate deletes it. A session that moved the sign-in hash aside to photograph a
locked screen, keeping its only backup inside `bff`, cost the operator their password when the container was
rebuilt. Copy state **out** to the host to photograph it, or add data instead of moving it. And a seed on the
stack is not cleaned up until a re-listing shows it gone: after deleting seeded files, list the path
again (`ls`, `list_memory`, whatever fits) and quote the listing in the checkpoint. Whatever a **turn**
created under the bind mount is root-owned, so the host cannot delete any of it — not a leftover directory
(`rmdir` fails) and not a file an agent wrote (`rm` fails with EACCES). Remove it in the owning container
(`docker compose -f docker/compose.yml exec app-server rm -r …`), never from the host. Never report residue
as removed. **A probe that *writes* to a real conversation leaves residue too** — arming a mismatch with
`letta model set --conversation … --model-settings …` seeds the conversation record under
`$LETTA_STATE_DIR` and nothing creates or deletes a file to notice: name every conversation written, re-read
the touched fields after the probe and quote them, and report what is still set in the checkpoint. Two
conversations carried a nested `context_window_limit` a probe had set, and a later flow read them as data.

**Run a host probe here, exactly as pasted, before it goes to the operator.** A command handed over unread is
a command that has not been run: an attribution probe died twice on shell quoting (`=` padding swallowed by
the shell, a `$(…)` unquoted) while the data under it was fine, and the operator spent the paste attempts.
The memfs record path is base64 of the **whole id without padding** — quote what you paste, and paste the
command you actually ran, not a sketch of it.

**Never ask Verified? of a stack that is not up.** Prove it before the question: every service running
(`docker ps --filter name=lettuce-<slug>`), the `health` probe green, and where the stack
signs in with a password (`SIGNIN=password`) sign in to the UI yourself and look at the change — an operator
should click a working app, not discover a dead one. **Every review instance signs in with the same
standard password, `LETTUCE_TEST_PASSWORD` in `docker/.env`** — the harness (`smoke`, `ui-check`,
`devSignIn`) reads it from there by itself; never print it, never put it in argv. It is not the machine's
own stack's password: that one lives in
`.pi/local-secrets/test-password.md` in the main checkout (gitignored, per-machine, never committed and
never pasted into a tracked file). **Where the file is missing, ask the operator to create it
themselves** and say out loud that the agent must never receive the value as a message: `mkdir -p
.pi/local-secrets` in the main checkout, then write the value into `test-password.md` and `chmod 600` it,
and the agent reads it from there. The file is the point, not the value: an answer that stays in chat is in
the session transcript forever, and a value re-typed into the argv of every `ui-check` / `smoke` call is a
secret in the process list and in the shell history. So the rule is *ask them to write the file, always
export from the file*, never accept the value as a message — and if they insist on sending it anyway, write
it, then say plainly that it reached the transcript and should be rotated. When a look needs raw curl
instead of the harness, sign-in is a **JSON** endpoint: `POST /auth/login` with `{"password": …}` — a
`--data-urlencode` form post is refused with 400 — so load the value from the **main checkout**
(`PW=$(sed -n 's/^LETTUCE_TEST_PASSWORD=//p' docker/.env)` for a review instance; the
`test-password.md` file for the machine's own stack) and post it as
`-d "{\"password\":\"$PW\"}"` with a cookie jar; never `cat` / `head` / `od` the file in a command that
prints its value, and never paste the password into argv.
**A stage worker needs the same line in its brief**: hand a worker `bun run ui-check` or `smoke` without
the instance's port and the note that the harness finds `LETTUCE_TEST_PASSWORD` in `docker/.env` and it concludes the
check cannot be run, so the assertions rest on the plan's claim instead of on a run. Give the operator the instance's address (`http://<host>:<port>` from verify's output) with the steps.

**A failed `dev` run can leave the app down with no hint.** When `flow verify`'s deploy fails, the first
command is `docker ps -a --filter name=lettuce-<slug>`, before anything else: compose gates `bff` on
`depends_on: app-server: condition: service_healthy`, so a transient unhealthy `/healthz` (busy under load)
fails the dependency and leaves `bff` in `Created` — never started — while the gate prints only "dependency
failed to start". The instance is silently down. The miss is usually transient (app-server was healthy
seconds later): say so, then re-run `flow verify`.

The same deploy has a **second failure shape: up, but serving the old build.** Compose can half-recreate
`bff`, `/readyz` answers ok, and the container keeps running the previous flow's bundle under the same
`lettuce-bff:<VERSION>` tag — `build:bff` retags the image, a running container never swaps. So after any
failed dev, run `servedBuild` and compare it to the worktree HEAD before re-running; when the served sha is
the old bundle, re-run `flow verify` — a retag alone changes nothing, and the instance is yours to redeploy.

**Stale-UI triage has a client half, and it is the cheap one.** When the served build identity (the `servedBuild`
sha, or the `assets/index-*.js` hash) already matches the code the operator was told shipped, but their browser
still shows the old UI, the container is exonerated — what they are looking at is the PWA service worker's
precache. Ask for a hard reload, or an SW unregister from devtools (expect a second reload before the new
bundle shows), **before** touching the stack: one session burned three round trips and an unneeded
`--force-recreate bff` on exactly this. Prove server identity first, then blame the client.

`smoke` and `ui-check` both stop at `LETTUCE_TEST_PASSWORD` when the stack signs in with a password
(`scripts/harness.ts`), and an agent never stores that password: **it is not a repo file**, and exporting it
into a shell is the operator's per-machine choice. The exceptions are the operator's choices already made on
this machine: the standard review password in `docker/.env` (a review instance — the harness reads it
itself), and, for the machine's own stack at release, `.pi/local-secrets/test-password.md` — read it, export
`LETTUCE_TEST_PASSWORD`, and run `smoke` / `ui-check` yourself. Where it does not exist, an agent that cannot
run them records **what it probed in the container** instead — in the PR's *What was clicked* — and says
plainly that a human pass on the sign-in path is still owed. `flow verify` deploying and probing `/readyz`
is not that pass and never counts as one. When the branch edits `scripts/ui-check.ts` itself, the owed item
is narrower: **the operator runs `bun run ui-check` once** during the container test — a click-through does
not execute the suite and CI's `live.yml` runs with `UI_CHECK=off`, so a new assertion would otherwise ship
never-run.

**A `flow_stage` worker gets seven more lines in its brief, because it has no operator to ask.**
- **Plan artifacts belong to the driver.** `plan/plan.md` and `plan/mockups/` sit outside the worktree, so a
  worker asked to re-link or re-render a mockup is asked to write where its guard forbids writes — and it will
  spend calls patching `../../` paths through bash instead of saying so. Brief it to render into the worktree,
  or do the re-render in the driving session.
- **Never type a compose lifecycle command — `down`, `stop`, `kill`, `rm`, `restart`** on the stack — compose's
  own verbs; removing root-owned residue *exec'ed inside* the owning container is the exception the guard block
  names. The compose file pins
  `name: lettuce`, so a `down -v` typed in a copy of the file still tears down the machine's own stack
  and its named volumes. Prove compose interpolation with `docker compose config` in a scratch directory and
  nothing else. (A review worker told to "run any probe that proves a claim" reached for exactly this; the
  `confirm` guard was the only thing between it and an empty stack. The driver deploys; the worker does not —
  these rules bind workers, not the sanctioned `flow verify` path.)
- **Stack ownership belongs to the driver.** A read-only reviewer runs static probes and, for UI work,
  renders mockups — it does not deploy, rebuild or `up -d` while a deploy is under review. Say it in the
  brief: a worker that infers the rule mid-run is one bad guess away from competing for the environment.
- **Keep guarded commands out of chains.** A refusal takes the whole command down with it, so a blocked
  `docker …` also kills the read-only `grep` chained after it, and the worker reports a probe it never
  ran. One guarded command per call, or none.
- **A `--patch` flow has no plan file, so the brief must carry the facts, not just the branch.** Hand a
  review worker the upstream `file:line` and the frame order the change leans on — the ones the driver
  already established — or it spends half its budget re-deriving them from `letta-code/` and needs a
  steer to file a report at all.
- **Scratch lives and runs in the worktree, under `bun`** (`…/worktree/scripts/`, never `/tmp`, never
  `node`); delete it before `flow check`, never commit it. Why: the scratch-script paragraph above.
- **Sibling paths belong to the main checkout** (`../letta-code` from there, never `$repo/letta-code`) — a
  probe that resolves paths from its own cwd silently reads the wrong tree and reports absence as fact.

**A refused `edit` leaves the change unapplied and every check still green.** The tool answers with an error and
changes nothing, so a file can sit untouched while the session believes otherwise: five refusals in one session,
one of which left the feature's headline hook defined but never called — dead code three commits deep, green
`flow check` throughout, caught only by a review. Before `flow check`, re-read the target of any failed edit and
`git grep` that the new seam actually has a caller. Two flows also found that **a claim about a render path cannot
be proved by reading the component** — two headline review findings were exactly this (an ack that rendered as the
opposite of what happened; an image parked on a row whose renderer ignores it), with pure-helper tests green both
times. Either render it in a browser or say the claim is unverified.

**Prove a sync's pin in the instance verify built.** A pin under `docker/codex/` or compose reaches
`fullDeployPaths`, so verify ran `devFull`; check it read-only in this flow's own container —
`docker exec lettuce-<slug>-app-server-1 cat /usr/local/lib/node_modules/@letta-ai/letta-code/package.json`.

**An `app-server` restart is a redeploy of this flow's instance: `flow verify` again**, never `docker restart`
or `compose restart` — `bff` and `channel-gateway` join `app-server`'s network namespace
(`network_mode: "service:app-server"`), so a restart of one comes out of order with the others. Recreating
the machine's own `app-server` (8090) is still the operator's, at release (`## release`).

**Assertions read the stack's feature flags, and raising profiles is not free.** `ui-check` derives every
token-gated Settings row and Tools row from `/api/status`'s `features` instead of assuming every compose
profile is on, so it goes green on a lean stack (`COMPOSE_PROFILES=search,pi`) exactly as on the full prod
list — a new assertion about a gated surface must go through `featureOn`, or it fails on the machine that
reads it most. Raising the profiles to reach a section is `profiles = …` in the plan's `flow-verify` block — this flow's
instance only.

- [ ] deployed on this flow's own instance by `flow verify` (or `deploy scope: none`, said so). The gate ran the
      plan's `run`/`test` steps green (`.dev-flow/<slug>/verify.md`). The instance stayed up while Verified? was
      asked with the `look` steps, and the operator walked them and said it works. A no is recorded with
      `flow verify --failed="R<n>: …"`, never left in chat.
- [ ] (ui) `bun run ui-check` screenshots plus a live look at 390 and 1280, reviewed as a whole screen
      — or `LETTUCE_TEST_PASSWORD` is not held: record the container probes and the owed human pass above
- [ ] the instance was **proven** up before Verified? was asked (`docker ps --filter name=lettuce-<slug>` all
      running, `health` green, and signed in with the standard review password, `LETTUCE_TEST_PASSWORD`)
- [ ] the branch is on current `origin/main` before any review — `flow verify` rebases it for the deploy, but
      a `/flow-review` run earlier in implement judges the branch against the skills it branched from: if a
      parallel flow landed since, update first (`git merge origin/main` in the worktree; once the branch is
      pushed, merging is also the `## global` rule — never rebase a pushed branch) and re-run the checks
- [ ] `/flow-review` run **in implement, once `flow check` is green and before `flow verify` is run at all** —
      a fresh-session read-only review of the branch diff (the `flow-review` skill, or `flow_stage` op `review`),
      every must-have and should-have finding fixed, then recorded: `flow review done "<verdict>"` (a review worker
      records itself). dev-flow enforces the record — the first `flow verify` refuses without one — because a
      review after Verified? makes every fix cost a redeploy and a re-asked Verified? (`release.review` is unset,
      so the default review step stays on). A `--docs` flow is exempt at the gate — run one anyway, because two
      folds shipped false claims that only a read-only pass caught. On a code-free release branch,
      `check-release-hygiene --pr` over the branch stands in for the review; say so in the PR body

**(ui) A state invented after Approve? is still a changed surface.** The mockup gate stops at plan, so copy or
a view added during implement — a review finding's error line, a new empty state — can reach a release with no
render and, often, no reachable browser path to it (a copy that only appears when a backend call fails cannot be
clicked at all). Re-render anything new into `plan/mockups/` with `scripts/mockup.ts`, or name it explicitly
waived at Verified? — the same rule as a plan-named measurement, one beat later.

**A probe that measures the scroll must measure a keyed row.** When a check asserts the viewport held its place,
record the anchor row's own identity and offset at interaction time (`[data-entry]`'s
`getBoundingClientRect()` relative to the scroller) and look it up by that identity again. Never infer the
anchor from "the topmost row the query found": rows scrolled past are still in the DOM and will answer, and
their verdict reads exactly like broken code. One flow spent six build-deploy-probe cycles (~40 min) debugging a
hold that was already exact (the wall sat at 10px before and after each page landed, at both 1280 and 390),
because its probe compared against the new first row.

**A repro that needed seeded data must be clickable at Verified?.** If the plan told you to delete what you
planted (it did: planted state destabilises `ui-check`), the headline state is gone with it, and the operator's
Verified? would be spoken over an app that cannot show the feature. Re-plant before the deploy, hand the seed
back for the click-through, delete it after, and say in the checkpoint that the state needed the seed — measured
by the agent is not seen by the human.

## pre-release

```flow
versionFile = VERSION
versionTag = {version}
versionSites = docker/compose.yml
changelog = CHANGELOG.md
releases = true
artifact = docker buildx imagetools inspect ghcr.io/dmarchevsky/lettuce-bff:{tag}
```

VERSION holds the whole release tag (`v<MAJOR>.<MINOR>.<PATCH>-letta_<LETTA_CODE_VERSION>`), which is
why `versionTag` is a bare `{version}` — do not let the doctor re-add the `v`. MINOR for new or changed
user-facing functionality, PATCH for everything else that ships. The version is cut here, per feature:
**one commit** bumps VERSION and renames `## [Unreleased]` to `## [v…] - <date>`, leaving an empty
`## [Unreleased]` above it — `check-release-hygiene` fails the branch when the two disagree, so a rename
without a bump is red. Parallel branches collide on `VERSION`, `CHANGELOG.md` and the compose image-tag
literals (`versionSites`): when another flow tagged first, `flow release` merges `main` in and re-cuts all
three one step of the class past the newest tag, folding anything `main` holds under `## [Unreleased]` into
this release's section. Merge `main` by hand only when the gate stops on a conflict beyond the release literal.

**The bump class is the operator's release call, made at Approve? and recorded there**
(`flow approve --confirmed --version=<class>`). This paragraph is the one statement of the rule:
- A **fold flow** (started with `--reflections`) is never asked: it merges unreleased — one
  `## [Unreleased]` entry, no bump, no tag — and `--version` / `flow bump` will not name a class for it.
- No later gate asks the class again. A bare Verified?, a plan that stated a class, or a sync's own
  precedent is not the call.
- A flow that reaches pre-release with **no class on record** (approved by an older build, or before the class
  was settled — and always possible after a standing yolo skipped the Approve? conversation) asks
  "which bump, or unversioned?" **before** cutting the prep commit, in the same message as Verified? or
  Release? if that is the next ask, then records it with `flow bump <class> --confirmed` (or
  `--version=<class>` / `--no-version` on the confirmed call). Never run the gate to discover the class — that
  spends a refusal while a parallel flow takes the next tag.
- A class learned *after* the prep commit means re-cutting both the commit and the changelog heading (one prep
  commit cut on an assumed PATCH came off with a `reset --hard`).

**The changelog heading must agree with the class**, because CI derives the bump from it. Reconcile the
operator's word against the heading **before** cutting the prep commit:

| Flow | Entry goes under | Why |
|---|---|---|
| MINOR | `### Added` / `### Changed` | those headings are what prove a MINOR |
| PATCH | `### Fixed` / `### Removed` | an `Added`/`Changed` block derives `unknown` against `bump:patch` |
| unversioned (harness: playbook, skills, CI) | `### Changed` | the label is `bump:none`, so no derivation reads it |
| versioned release folding a sibling's unversioned `### Changed` line | the heading this release's class needs | the version being cut decides; say so in the prep commit message |

An operator who holds a PATCH anyway against an `### Added` entry has made a deliberate override, not an
oversight — say so in the PR body and the prep commit message.

**An unversioned flow still owes its line.** A flow that ships no version runs `flow release --no-version`
on the operator's word, and still files one `## [Unreleased]` entry, even when `lettuce-releasing` calls the
change internal-only: the next versioned release folds `Unreleased` under its heading and remembers what no
image carries. No gate enforces that on a `bump:none` branch — `check-release-hygiene --pr` passes a docs
branch with no entry — so a green hygiene run is not evidence the line was written.

**A behaviour change that lands after Verified? is not covered by it.** Whether it is a review fix or a
"fold it in" the operator asked for mid-checkpoint, a behaviour-changing commit after the word goes back
through `flow verify` before `flow release` — at pre-release that redeploys and re-asks Verified? over the
current tree, and the gate's own refusal says so. Which means review fixes belong *before* Verified? whenever
there is still an implement turn to take; once the word is given, one message asks Verified? again and
Release? only after. And a gate refusal is never answered with `--confirmed` in the same turn: the standing
word was already spent on the question the gate just re-asked, and re-running immediately is refused again.

**A code-free release flow** (its only commit is the bump) inverts the order above: `flow verify` refuses
a branch with nothing committed, so the release-prep commit is cut at implement, and pre-release only
validates and tags. The operator's Verified? was then spoken over the base, which covers this branch
only because the bump ships no runtime code — say so in the PR. The bump renames every image tag, so
verify's `dev` rebuilds all five images under the new name (app-server from scratch) and recreates every
container; `docker tag` the old name to the new one first for images whose content did not change, or
say plainly to expect the full build.

`VERSION` is not the only release literal: the compose image-tag default (`${LETTA_IMAGE_TAG:-v…}`) is a
release-literal site too and moves in the same commit — it is the tag a host without `LETTA_IMAGE_NS`
builds, and what CI compares against `VERSION` after the merge. `sync-upstream` leaves it alone on purpose.

- [ ] the `## [Unreleased]` changelog entry every flow owes — an unversioned flow included — with the
      `bump:minor` / `bump:patch` / `bump:none` label agreeing with it
- [ ] (versioned) one release-prep commit holding the VERSION bump, the compose image-tag default moved
      with it, and any README / docs/CONFIGURATION.md sync
- [ ] **after any merge of `origin/main`, the changelog is proven before the release gate pushes**: a
      three-way merge attaches your added lines to the renamed block, so an unversioned flow's entry can land
      under an already-tagged heading and nothing checks it — diff `CHANGELOG.md` against `origin/main` and
      confirm your own lines are still under `## [Unreleased]`
- [ ] (versioned) the operator was told the commit range and whether `app-server` gets recreated (an
      `app-server` recreate kills every in-flight turn; the BFF drain covers only bff) — in the Verified?
      message, or with Release? when the gate asks it. The tag itself is the gate's to count: a number a
      parallel release moved is no new question

## release

```flow
merge = merge
yolo = until-release
```

**`yolo = until-release` is the machine-readable half of the yolo rule in `## global`,** and it is weaker
than it sounds: it only stops a standing yolo from answering Release? for you — and only when that yolo also
answered Verified? (a Verified? the operator gave themselves lets the gate decide as on any flow; dev-flow ≥
0.107.0) — it never says whether the question is needed at all, because `release.ask` defaults to `on-change`: Release? answers itself when
everything since Verified? is release prep, docs or tests, and the gate says so in its output. So the agent-side
rule is: **never replay a plan- or verify-stage yolo onto `flow release` as a pre-answer — run the gate and let
it decide.** Prose alone did not hold here: the block used to carry only `merge = merge`, so a plan-stage yolo
merged a version-bump branch under `--yolo` fourteen minutes before the operator said the word. The shield has
no `verify.yolo` twin and needs none: the Verified? mirror is the prose in `## global`, and it is the same
rule — a standing yolo is never replayed onto `flow verify`. If the gate
comes back `NEEDS-OPERATOR Release?`, ask it in chat and pass **`--confirmed` alone** (never a second `--yolo`);
a yolo answered **at** the release checkpoint is that word and passes. A fold flow or any unversioned flow never
reaches the question — it merges unreleased — so the gate runs once with the call already on record.

Publish only — the preparation happened above, and **the gate does the publishing**: `flow release
--confirmed` pushes the branch, opens the PR, waits for its CI, merges in the playbook's style, cuts the
annotated tag on the merge commit and pushes it, then records the release — tag on `origin`,
`release.artifact`, and the GitHub Release built from the changelog section — and reads it back. You run no
`git` or `gh` step of your own, and no `flow release-done` in the happy path: that verb is the catch-up
recorder `flow finish` falls back on.

The one thing you author first is **the PR body**. With `.github/pull_request_template.md` in the tree the
gate refuses to open a PR whose body it would have to synthesize from the changelog, because that drops the
template's gate list — so write `.dev-flow/<slug>/pr-body.md` from the template before running the gate:
every section filled, the changelog entry, and the commit the operator's Verified? was given over. (An
unversioned flow has no changelog heading to synthesize from, so the body is the only place its case lives.)

Nothing here deploys prod, and nothing is pushed, merged or tagged without the operator's **Release?** for
that specific change — a standing yes from an earlier change is not one (see `yolo = until-release` above).
The gate **resumes**: `publish waiting` means CI outlived its 30-minute wait, so re-run `flow release` in
this same turn — nothing wakes the session later; `publish stopped` names what is wrong (a red check to fix
on the branch, runs stuck in `queued` to `gh run cancel` + `gh run rerun`, or a forge refusal to report back
and stop).

**Re-read a PR body you edited before reporting from it.** `gh pr edit --body-file` can fail — GitHub's
Projects (classic) deprecation surfaced as a GraphQL error that made `gh` exit 1 with the edit not
applied — so the checkbox flips it was meant to apply never land, and a `gh pr checks --watch` chained
after it dies with it; a chat summary written from intent then says the opposite of what GitHub holds. The PR body is the gate list the operator trusts: after any
body edit, `gh pr view <n> --json body` and quote what is actually there; never chain a watch or a report
behind an edit whose exit code you have not checked. **The proven escape, now used on four PRs**, is to skip
`gh pr edit` and patch the REST endpoint: `gh api -X PATCH repos/<owner>/<repo>/pulls/<n> -F body=@<file>`
(or `--input <json>`), then the same `gh pr view` re-read to confirm the length changed.

**A watch that reports no checks has not watched anything.** (These are the hand-poll traps; a gate-run
publish waits for CI itself and reports the same two shapes as `publish waiting` and a queued run.) `gh pr checks <n> --watch` run straight after
`gh pr create` can exit at once with "no checks reported on the branch" because the runs have not
registered yet — which reads exactly like nothing-to-wait-for and invites a merge on a false green. Poll
again (a short sleep, re-run) until checks actually appear, and only then treat a green watch as green. The
sibling failure is a run stuck in `queued`: `gh run watch` will spend your whole shell timeout on a run
that never starts, and a run still queued long after later runs finished is a stuck slot, not a backlog —
re-trigger by pushing a new head commit rather than keep polling. The third shape is a **stale check-run**: the
workflow run has completed and its job reports `success`, but the check-run itself is still `in_progress` and
never clears on its own — one release waited three 30-minute gate windows (~90 min) on an `actionlint` check
whose job had finished green minutes earlier. The gate takes that at its job's word now (dev-flow 0.95.2 probes
`gh api repos/<owner>/<repo>/actions/jobs/<job-id>` after five minutes pending and names the stale check); when
you are polling by hand, do the same, and on `conclusion=success` push the new head commit that was already due
and let the fresh run stamp the check.

The tag *is* the publish trigger — pushing it runs `.github/workflows/publish.yml`, which pushes all five
images to GHCR and retags `latest` — so **`release.artifact` is what proves a release shipped**: the gate
waits for that run and refuses to record the release while the registry does not hold the tag. It exists
because two publishes came back
green and pushed nothing — `lettuce-pr-and-ci` says why a green Compose build is not proof of a push. A
green pipeline is not the artifact; the registry is. (An unversioned flow tags nothing, so this gate and
the artifact check both stand down.)

**The tail runs from `main` before `flow finish`, not after it.** The order is `flow release` (which
merges, tags and records) → the hand-run `- [ ]` lines below, from `main` with a clean tree → `flow finish`,
which itself runs the `release-from-main` block. It is an order and not a preference because `flow finish` is the last gate and it *will* record a release it finds unrecorded
on its way to deleting the worktree. So a session that treats finish as the cleanup step can end with a
release recorded, a worktree gone and `deploy-check` never run.

**Provable tail work is a `flow-check` block, not a `- [ ]` line.** A checklist item under `## release` is
*work*, done by hand and closed by the doing: the first `flow finish` stops with `release-stage work —`,
lists them, and the next `flow finish` closes out. Nothing there reads a green run from elsewhere, so a
session that already ran `build`, `deploy-check`, `ui-check` and `smoke` from `main` still pays the stop and
then spends eight calls in dev-flow's `src/` hunting for a marking mechanism that does not exist. A
`flow-check` block is the marking: `flow finish` runs it from the main checkout itself, a red stops finish
with its output, a green closes. So the deterministic half of the tail lives below, and an item stays a line
only when a human has to weigh something — which `deploy-check` does, because passing it can mean rebuilding
the machine's own stack — the operator's app, with their turns in flight.

```flow-check release-from-main
bun run build
bun run check-release-hygiene
```

- [ ] after the merge and from `main`: `bun run build` **first** (the `release-from-main` block repeats it at
      finish, too late for this line) — `deploy-check` compares the served bundle
      against this host's `web/dist`, and after a release built in a worktree that copy is stale
      (`build:bff` refreshes the image, never the host's copy) — then `bun run deploy-check` green, plus
      `bun run ui-check` and `bun run smoke` where they apply. **These three stay lines, not blocks: each one
      needs a rebuild or a redeploy of the machine's own stack**, which is a judgment about whose turns are in flight, not
      a check. A merge that ships nothing an image carries
      (playbook, docs, CI) still leaves build identity naming an older sha: rebuild `bff`, or record that
      there was nothing to rebuild. On this one-stack machine the honest close is often the **record**: if
      another flow's deploy is under review, or a recreate would kill someone's turn, write down what
      `deploy-check` says and hand off instead of rebuilding. Do not offer a shared-stack redeploy inside the
      Finish? question — a bare "finish" cannot say which of the two it means.
- [ ] a versioned release's **image tag lags the checkout** on a build-locally host: the compose tag default
      moved with `VERSION`, so nothing built before the merge carries the new name and build identity fails
      with no flag to forgive it. Fix from `main` with a clean tree — `bun run build:bff` then
      `docker compose -f docker/compose.yml up -d --no-deps bff` (`--no-deps` is what keeps `app-server`
      from coming along; see the recreation warning below) — and then `deploy-check` is green because
      `VERSION` at `main` now equals the tag the image gets. The published GHCR images are the shipped
      artifact either way; this only proves the local stack matches the release. A host that pulls images
      instead of building them sets `LETTA_IMAGE_NS` (and `LETTA_IMAGE_TAG`) in its own gitignored
      `docker/.env`, and that is the operator's choice, never an agent's edit.

**A release-tag bump guarantees an `app-server` recreation** on any `up` without `--no-deps`, and an
`app-server` recreation kills every in-flight turn with no drain — the BFF's drain covers `bff` alone.
After a versioned release even `docker compose up -d bff` on a build-locally host recreates `app-server`,
because its image tag default moved with `VERSION`; the guard denies that form, so a hand `up` is always
`--no-deps` (`## global`). Name the recreation in the handoff whenever the operator's own `up` will cause it.
