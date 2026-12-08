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

Feature work lives in the worktree dev-flow creates at `.dev-flow/<slug>/worktree`; the main checkout stays
on `main`, clean, taking only merged PRs. Read the area skill AGENTS.md's table names before planning.
`letta-code/` is read-only. A plan rides its own feature's branch and PR.

**Who publishes.** The agent publishes — branch, PR, merge, annotated tag — only through `flow release` on
the operator's word for *that* flow, and never deploys prod or asks whether a deploy happened. Follow-up on
an already-pushed branch with no live flow (`flow approve` cannot adopt a branch) happens in a worktree at
`.dev-flow/<slug>/worktree` on the PR's branch: commit and push there, and **the operator types the merge**.
Never author commits in a `/tmp` worktree — `flow status` and `check-worktree` cannot see it and tmp cleanup
reaps it unmerged.

**`--no-deps` on every hand `up` — the one statement of this rule; others point here.** An unscoped
`compose up` (env-prefixed or reordered variants included) is denied: it can recreate `app-server`, whose
network namespace holds `bff` and `channel-gateway`, killing every in-flight turn with no drain (the BFF
drain covers `bff` only). After a release-prep commit moves the compose image-tag default, even
`up -d bff` *without* `--no-deps` recreates `app-server`. A bare `docker restart lettuce-app-server-1`
asks the operator for the same reason. The guards are a seatbelt (a variable or script walks past them);
the governing rule is *never unscoped by hand*. Review deploys go through `flow verify`; a full `up` is the
operator's. `--no-deps` is no fix for a profile test, which must start a sidecar — that is
`profiles = …` in the plan's `flow-verify` block. Name the recreation in any handoff where the operator's
own `up` will cause one.

**Guard mechanics.**
- A rule matches shell text, not intent: a `gh pr create --body "…docker compose down…"` or
  `docker compose logs bff | grep up` trips it. Put bodies in a file (`--body-file`); save compose output to
  a file, then grep the file.
- A refusal kills the whole command line: one guarded command per call, never in a `&&` chain.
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

**What a `yolo` buys.** It is the operator's word for every later checkpoint of **its own flow** —
Verified?, Release?, Finish? — so the gates run back to back. It does not buy:
- **Looks.** The gate records the plan's `look` steps as **owed** at Release?, in the PR's
  `## Verification` and on Jira. Do the looks you can (screenshots, `ui-check`) before `flow verify` and say
  which remain. A `look` guarding something risky should be a `run` step.
- **Gate stops.** A failing check, a guard, commits after Verified?, a re-verify, a stale build come back as
  a refusal or `NEEDS-OPERATOR`; ask that in chat.
- **Anything outside its flow** — another flow's tag, a prod deploy, the next feature. It does cover a tag
  number a parallel release moved (the call is a bump class; the gate re-cuts `release prep re-cut: <old> →
  <new>`); report the new tag, do not re-ask.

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
  - `test R1: <file> › <test name>` — a test `bun run verify` runs.
  - `look R2: <what the operator sees>` — only what needs a person, in the words on screen.
  - `defer R3 (<why>): <what>` — what no review instance can check (the operator's endpoint or key, a real
    worker turn, Google OAuth, the tunnel, the bot, prod data); carried as owed to Release?, PR and Jira.
- `deploy = none | app | full`. `full` = anything the app-server image builds (an upstream or CLI pin,
  `docker/codex/`, compose); dev-flow raises to `full` itself on `fullDeployPaths`. `none` = a host script,
  a pin proved read-only (`docker run --rm <image> --version`), or docs.
- `profiles = google` adds a compose profile to the flow's own instance. `cloudflared` and `telegram` never
  run on one (they would take the machine's tunnel or bot): `defer` them.

- [ ] (ui) mockups of every changed surface, rendered at 390 and 1280 by `bun scripts/mockup.ts` and embedded in plan.md

Mockups: render with `scripts/mockup.ts`, never a hand-typed chromium call; at plan, link the **main
checkout's** stylesheet, after approve re-link to **this worktree's** — recipe and traps in
`lettuce-ui-verification`. A `--ui` plan asks open direction questions in chat **before** painting (six
renders were redone after one "make it universal").

**Write the plan to `plan/` as the discussion goes**, and land each gate's output on disk before moving on —
pi has auto-compacted mid-flow, and the gates read files, not the transcript.

**Claims need artifacts, not care.**
- A change standing in for upstream behaviour names the upstream path it short-circuits (`file:line`) in the
  plan (in a `--patch` flow, the plan line) before Approve?. Any claim about an upstream change names the
  local file, route or tool it reaches, or is marked **unadjudicated**.
- An **ordering or ownership** claim (who else can write the same name; which of two shapes the code reads)
  needs a **discriminating probe** — the shortest run whose candidate answers differ — run before the
  deploy ask and quoted in plan.md. A source read makes it confident; the probe makes it true.
- **The feature's runtime precondition** (a login in the container, a profile up, an OAuth scope, a file
  under `$LETTA_STATE_DIR`, a model to answer turns) is proven in the running stack with one read-only probe
  quoted in plan.md; a brief's assertion is not evidence. A bullet needing a compose token quotes
  `/api/status`'s `features` or is written **waived at plan time**.
- **A trigger this one-stack machine cannot force** (e.g. an app-server reconnect — restarting it takes the
  namespace and in-process state) gets its container pass defined in words at plan time: unit proof plus a
  probe, with the live trigger named unreachable.
- **A promised red-before-green run** is scheduled before the commit that turns it green; if that order
  cannot hold, drop the promise at Approve?.

**Close what you name.** A measurement or step the plan names as a gate is a `flow-verify` `run`/`defer`
step, or listed as done or waived in the Verified? message — nothing else tracks it. A `--patch`/`--docs`
plan line's promised items are listed landed or dropped at pre-release (PR prose is not a checkpoint). A
precondition the operator waives verbally is written into plan.md (or the plan line) and the PR body: what
was measured, or what would change if the number comes back bad.

**A plan states the bump *class*** (MINOR/PATCH), never a tag — parallel flows move the number.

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
`lettuce` on 8090 with `$LETTA_STATE_DIR` is the operator's app and data. `flow verify` reserves a free
instance from 8091 (`maxInstances`; this 8G machine fits two) and runs `scripts/review-instance.sh`: compose
project `lettuce-<slug>`, its own bff port, agent-app ports `3000+N·100…`, throwaway state in
`.dev-flow/<slug>/dev-data`, its own `dev-<slug>` image tags. When both are taken it waits (`devLockWait`)
and never displaces another flow — say who holds them (`flow status`) if it gives up. A pin under
`fullDeployPaths` makes verify run `devFull` (every image rebuilt under the instance tag); it kills nobody's
turn.

**`flow verify` is the only deploy for review — never a hand `build:bff`, `up`, `restart` or
`scripts/review-instance.sh`.** A mid-flow recheck, a stale-build refusal from `smoke`/`ui-check`, an
`app-server` restart, "deploy this branch": all are `flow verify` again. Recreating the machine's own
`app-server` is the operator's, at release.

**Verify is two steps.** `flow verify` (no `--confirmed`) rebases an unpushed branch onto `origin/main` when
behind, runs `dev` (`build:bff`, `up -d`) on this flow's instance, proves `health` (one `/readyz`, retried
within `healthWait`) and `servedBuild`, and prints `deployed for review on port <n>` — that `dev ran (…)` line
is the deploy record. Then the operator clicks it; ask Verified? and record it with `flow verify
--confirmed`, which does not redeploy an unchanged tree, records the word and **brings the instance down**.
It refuses if `origin/main` moved — run `flow verify` again. A no is `flow verify --failed="R<n>: …"`.
- When a parallel flow released meanwhile, `git merge origin/main` in the worktree **before** asking
  Verified? (the `CHANGELOG.md` collision defeats the auto-rebase). A rebase stopped on conflicts is aborted
  and handed back.
- After any hand-resolved merge or rebase, run `git grep -nE '^(<<<<<<<|\|\|\|\|\|\|\||>>>>>>>)'` **alone**
  (it exits 1 when clean) before the next commit — a `--docs` flow skips the tier-1 scan that would catch them.
- Commit **before** the deploy: `BUILD_INFO` bakes the sha, so a later commit makes the served-build gate
  refuse with what reads like someone else's redeploy.

**Never ask Verified? of a stack that is not proven up**: every service running (`docker ps --filter
name=lettuce-<slug>`), `health` green, and — under `SIGNIN=password` — signed in yourself and looked at the
change. Give the operator the instance's `http://<host>:<port>` with the steps. **A failed `dev`**: first
`docker ps -a --filter name=lettuce-<slug>` — a transiently unhealthy `app-server` leaves `bff` in `Created`
behind "dependency failed to start"; or `bff` is up but serving the old bundle (a running container never
swaps a retagged image). Compare `servedBuild` to HEAD, say which, re-run `flow verify`.

**Passwords.** Every review instance signs in with `LETTUCE_TEST_PASSWORD` from the main checkout's
gitignored `docker/.env` (every worktree copy carries it); `smoke`, `ui-check` and `devSignIn` read it
themselves. The machine's own stack's password is `.pi/local-secrets/test-password.md` in the main checkout
(gitignored, per-machine). Where it is missing, ask the operator to create it (`mkdir -p .pi/local-secrets`,
write the value, `chmod 600`) and never accept the value in chat — if sent anyway, write it and say it
should be rotated. Raw curl sign-in is JSON: `POST /auth/login` with `-d "{\"password\":\"$PW\"}"` and a
cookie jar, `PW=$(sed -n 's/^LETTUCE_TEST_PASSWORD=//p' docker/.env)` from the main checkout (a form post
gets 400). Where no password is held, record what you probed in the container under the PR's *What was
clicked* and say a human sign-in pass is owed; `flow verify`'s `/readyz` is not that pass. A branch that
edits `scripts/ui-check.ts` owes **one operator `bun run ui-check` run** (CI's `live.yml` runs it off).

**Before driving a turn, prove there is a model**: `GET /api/status` and `/api/model-caps` — a fresh state dir
answers every message `Provider is not configured`. A stand-in provider: `POST /api/providers`
`{name, type: "llama-cpp", baseUrl: http://host.docker.internal:8080/v1, models:[…]}` (no
`host.docker.internal` → the compose network's bridge-gateway address), removed with `DELETE
/api/providers?prefix=…`. Clean up what you made (an agent too: `agent_delete`), never what you were handed.

**A look never mutates operator state.** Move nothing under `$LETTA_STATE_DIR` or `/app/auth`, claim no
instance you were not handed, keep nothing durable in a container path (a session lost the operator's
password that way). Copy state **out** to photograph it. A seed is gone only when a re-listing shows it —
quote the listing. Turn-created files under the bind mount are root-owned: remove them in the owning
container (`docker compose -f docker/compose.yml exec app-server rm -r …`), never from the host; never
report residue as removed. A probe that writes a conversation (`letta model set --conversation …`) names it,
re-reads the touched fields after, and reports what is still set. A repro that needed seeded data is
re-planted for the click-through and deleted after, and the checkpoint says so.

**Run a host probe here, exactly as pasted, before handing it over** — quoting bugs die on the operator's
paste. (memfs record path = base64 of the whole id, unpadded.)

**Stale-UI triage**: when `servedBuild` (or the `assets/index-*.js` hash) already matches, the browser is
showing the PWA precache — ask for a hard reload or SW unregister before touching the stack.

**Offline gate and machine fixes.** `bun run verify` is the whole offline half. `bun: command not found` →
`ln -s ~/.bun/bin/bun ~/.local/bin/bun` (a machine fix). A tier-1 test asserts the count the code enforces,
never a tight millisecond budget; the only allowed elapsed-time form is a loose ceiling that goes red when
the bound is deleted. `ui-check` from a fresh worktree may want another Chromium build:
`npx playwright install chromium`, or `PLAYWRIGHT_CHROMIUM=~/.cache/ms-playwright/chromium_headless_shell-<build>/chrome-headless-shell-linux64/chrome-headless-shell`.

**Setup and `--docs` flows.** `setup` copies `docker/.env` from the main checkout via `git rev-parse
--git-common-dir` (else the state-dir default lands in `.dev-flow/<slug>/`); a failed `setup` fails `flow
approve`. A `--docs` flow skips `setup`, so nothing is installed: `bun install` (and `bun run build` for
`web/dist`) before running a project tool. **`scripts/` is gate code**: a `--docs` branch that edits it gets
tier-1 checks back at the gate — run them, and say in the PR body which ran, which the mode skipped, and why
the container pass was skipped.

**Flow env traps.** Gate commands run with `TMPDIR=.dev-flow/<slug>/tmp` and `GIT_CEILING_DIRECTORIES`
(which stops discovery *at* that dir, not a walk past it), so a test asserting "not a repository" false-fails
under the gates; prove a "fails on `main` too" caveat only with `env -u TMPDIR -u GIT_CEILING_DIRECTORIES bun
test …`. `docker compose run --rm --no-deps bff` shares `app-server`'s netns where 8080 is taken — pass
`-e PORT=<free>`.

**Scratch scripts live and run in the worktree** (`…/worktree/scripts/scratch.ts`, under `bun`, never
`/tmp` or `node`) — this beats dev-flow's generic `$TMPDIR` advice. Elsewhere `bun` resolves Playwright from
the main checkout or its global cache at another version, silently probing a browser the worktree does not
use, and `./harness.ts` fails to import. Delete before `flow check`; never commit. The upstream clone is
`../letta-code` **from the main checkout**, not from a worktree.

**Use the harness, do not re-derive it.** `scripts/harness.ts`: `devSignIn` / `signInPage` /
`requireTestPassword`, `openPane`, `servedBuild` / `assertServedBuild` / `requireServedBuild`,
`cookieJarLine`, `headlessRenderArgs`, `captureSurface`; `scripts/dev-login.ts` prints a 0600 cookie jar and
agent ids. Run one `ui-check` section (`--list`, `--section <name>`) or one screenshot (`scripts/screenshots.ts
--shot <name>`) instead of the whole suite. Call `assertServedBuild()` right before measuring. A new script
wrapping an incantation a skill documents copies it verbatim and proves the wrapped form once (a rewrite from
memory shipped unstyled desktop mocks).

**Assertions read `features`.** A `ui-check` assertion about a token-gated surface goes through `featureOn`,
so the suite is green on a lean stack; raising profiles for a check is `profiles = …` in the plan, never an
edit to any `docker/.env`.

**After a refused `edit`, re-read the file**: the tool changed nothing, and checks stay green (a headline hook
once shipped defined but never called). Before `flow check`, `git grep` that the new seam has a caller. A
claim about **what renders** is proved in a browser or a `*.dom.test.tsx`, or called unverified. A scroll
probe records the anchor row's own identity (`[data-entry]` offset from the scroller) and re-finds it by
identity — "topmost row found" answers from rows scrolled past.

**Prove a sync's pin in the instance verify built**: `docker exec lettuce-<slug>-app-server-1 cat
/usr/local/lib/node_modules/@letta-ai/letta-code/package.json`.

**A `flow_stage` worker has no operator to ask, so its brief carries:**
- the instance port, and that the harness reads `LETTUCE_TEST_PASSWORD` from `docker/.env` (else it decides
  `ui-check`/`smoke` cannot run);
- for a `--patch` flow, the upstream `file:line` and frame order already established;
- that plan artifacts (`plan/`, outside the worktree) are the driver's — render into the worktree or let the
  driver re-render;
- never a compose lifecycle verb (`down`, `stop`, `kill`, `rm`, `restart`) — `name: lettuce` means a `down -v`
  from a copy of the file still hits the machine's stack; prove interpolation with `docker compose config` in a
  scratch dir. Stack ownership is the driver's: a reviewer runs static probes and mockups, never deploys;
- one guarded command per call; scratch and sibling-path rules above.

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

`VERSION` holds the whole tag (format: `lettuce-releasing`), so `versionTag` is a bare `{version}` — do not
let the doctor re-add the `v`. The version is cut here, per feature, in **one commit**: bump `VERSION`, move
the compose image-tag default (`${LETTA_IMAGE_TAG:-v…}`, a `versionSites` literal `sync-upstream` leaves
alone), and rename `## [Unreleased]` to `## [v…] - <date>` under a fresh empty `## [Unreleased]`;
`check-release-hygiene` fails the branch when they disagree. When another flow tagged first, `flow release`
merges `main` and re-cuts all three one step past the newest tag, folding `main`'s `## [Unreleased]` into this
section; merge by hand only on a conflict beyond the release literal.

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

**A code-free release flow** (only commit = the bump): `flow verify` refuses an empty branch, so the prep
commit is cut at implement and pre-release only validates and tags; say in the PR that Verified? was spoken
over the base. The renamed image tag makes verify rebuild all five images — `docker tag` unchanged ones to the
new name first, or warn of the full build.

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
```

**Run `flow release` bare** and let the gate decide (`release.ask = on-change` answers Release? itself when
everything since Verified? is release prep, docs or tests; a standing yolo answers it otherwise). Never pass
`--yolo`. On `NEEDS-OPERATOR Release?`, ask in chat and pass **`--confirmed` alone**. Fold and unversioned
flows merge unreleased in one run.

**The gate publishes**: pushes the branch, opens the PR, waits for CI, merges, cuts and pushes the annotated
tag on the merge commit, records the release (tag, `release.artifact`, GitHub Release from the changelog
section) and reads it back. Run no `git`/`gh` step yourself and no `flow release-done` (the catch-up recorder
`flow finish` uses). The one thing you author is **`.dev-flow/<slug>/pr-body.md`** from
`.github/pull_request_template.md` — every section, the changelog entry, the commit Verified? was given over;
the gate refuses to synthesize one. `publish waiting` = CI outlived the 30-minute wait: re-run `flow release`
in the same turn (nothing wakes the session). `publish stopped` names the fault. Hand-poll traps and the PR-body
edit workaround: `lettuce-pr-and-ci`.

**`release.artifact` proves the release shipped**: the tag triggers `publish.yml` (five images to GHCR, then
`latest`), and the gate refuses to record while the registry lacks the tag — a green pipeline once pushed
nothing. An unversioned flow tags nothing, so both stand down.

**The tail runs from `main` before `flow finish`**: `flow release` → the `- [ ]` lines below, from `main`
with a clean tree → `flow finish` (which runs `release-from-main` and would otherwise record the release and
delete the worktree with `deploy-check` never run). The deterministic half is the block; the lines stay lines
because they may rebuild the machine's own stack, a judgment about whose turns are in flight. A `- [ ]` line is closed by doing it: the first `flow finish` stops listing them, the next closes out — there is no other marking mechanism.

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
      from coming along; see `## global`) — and then `deploy-check` is green because
      `VERSION` at `main` now equals the tag the image gets. The published GHCR images are the shipped
      artifact either way; this only proves the local stack matches the release. A host that pulls images
      instead of building them sets `LETTA_IMAGE_NS` (and `LETTA_IMAGE_TAG`) in its own gitignored
      `docker/.env`, and that is the operator's choice, never an agent's edit.

Against the machine's own stack at release, a stale build is answered with `bun run smoke
--allow-stale-build`, naming the build it covered. `smoke`/`ui-check` there read
`.pi/local-secrets/test-password.md` (export `LETTUCE_TEST_PASSWORD`).
