# Changelog

All notable user-facing changes to lettuce, newest first. Version tags and
`VERSION` are defined in `AGENTS.md` and the `lettuce-releasing` skill.

## [Unreleased]

## [v0.70.0-letta_0.34.127] - 2026-12-30

### Added
- **Run any agent on your ChatGPT plan.** Settings → Providers & models → Add provider → ChatGPT plan: sign in once with a one-time code, pick its models, and see the 5-hour and 7-day limits on its row. Codex workers on the subscription use the same sign-in. Agents can read the access token it runs on, which works for up to 10 days even after a sign-out; the login that renews it stays on the server.

## [v0.69.1-letta_0.34.127] - 2026-12-29

### Fixed
- **Deleting a conversation can no longer erase a newer one that later wore its id.** Deleting the newest conversation and restarting twice used to remove the wrong conversation from disk for good; the start-up purge now leaves a receipt of each finished removal, so a done deletion is never queued again and a recycled id keeps its live conversation — including ones scheduled tasks create into a freed id. The receipt is written by the app-server image's start-up step, so the deploy that carries this recreates `app-server` (and the channel gateway with it) and drops any turn in flight.

## [v0.69.0-letta_0.34.127] - 2026-12-29

### Added
- **Run Codex workers on your ChatGPT subscription.** Settings → Codex workers can now sign in to ChatGPT with a one-time code instead of needing an endpoint. The login stays on the server, where agents cannot read it; existing endpoint setups are unchanged.

## [v0.68.3-letta_0.34.127] - 2026-12-29

### Fixed
- **letta-code 0.34.121 → 0.34.127: hand-offs to coding workers read shorter, and background work reports while it runs.** A `Handoff` now carries a short `missing_context` note beside its title instead of a restated task, the shipped delegation skills teach the new keys, and the Codex worker spawn moved to the new `app-server` argv so the shim keeps declaring the container as the sandbox. A running background task reports after 90 s, reconnects no longer replay unchanged reminders, and a channel message keeps its UTF-8 text and image pastes. Built into the app-server image, so the deploy that carries this recreates `app-server` (and the channel gateway with it) and drops any turn in flight.

## [v0.68.2-letta_0.34.121] - 2026-12-25

### Fixed
- **letta-code 0.34.121: local turns compact before the answer gets cut off.** A long local (llama.cpp) conversation now compacts ahead of context pressure instead of ending in a truncated answer, an `every Nd` schedule with whole days finally schedules, and a channel message arriving mid-delivery waits its turn instead of jumping the queue. Built into the app-server image, so the deploy that carries this recreates `app-server` (and the channel gateway with it) and drops any turn in flight.

## [v0.68.1-letta_0.34.120] - 2026-12-24

### Fixed
- **Codex 0.179.0 → 0.180.0** — one upstream release for the coding worker an agent delegates a task to. Built into the app-server image, so the deploy recreates `app-server` and drops any turn in flight; a worker run is the thing to re-check after the deploy.
- **Claude Code 2.1.352 → 2.1.358** — six upstream patch releases for the coding worker an agent delegates a task to. The sign-in preflight was measured on both versions and answers identically; the streaming interface it runs over is proved by a real worker run, which is the thing to re-check after the deploy. Built into the app-server image, so the deploy recreates `app-server` and drops any turn in flight.
- **ddg-mcp 0.7.0 → 0.8.0** — one release up for the page reader behind `fetch_webpage` and the search fallback behind `web_search`. The sidecar container only.
- **SearXNG 2026.12.6 → 2026.12.23** — the search sidecar behind `web_search` moves to the newest dated build; a live search answered from the new build during this release's review. The sidecar container only.

## [v0.68.0-letta_0.34.120] - 2026-12-24

### Changed
- **letta-code 0.34.120: patch approvals read the files they touch, and Slack says what it is asking.** An `apply_patch` request is now judged by the file paths its hunks touch against the same allow and deny rules as any other tool. The Slack approval prompt lists the tool's input and flags a truncated one (approving still runs the full call), and channel replies keep their Markdown and Unicode instead of escaping them. A task's result reminder now arrives only when the task really completed, and a zero-length cron delay is rejected instead of firing at once. A skill file opening with an empty `---` block now reads in Settings → Global skills the way the agent's own reader reads it. Built into the app-server image, so the deploy that carries this recreates `app-server` (and the channel gateway with it) and drops any turn in flight.

## [v0.67.1-letta_0.34.117] - 2026-12-24

### Added
- **Local models now show the window the server actually gives.** A llama.cpp model's row in Settings → Providers & models reads `served 16k · train 128k` when the served runtime window and the training window differ.

## [v0.67.0-letta_0.34.117] - 2026-12-24

### Added
- **A workspace-trust ask reads as one.** When the agent asks to enable a workspace's project hooks and permissions (`TrustWorkspace`), the transcript step reads "Trust this workspace" and the approval card lists what would be enabled as plain lines instead of a JSON blob.

### Changed
- **Only steps fold in a transcript now.** Text the agent wrote between tool calls — "All set — verifying it now, one event found" — used to hide inside the closed fold as its heading, and read as your message or the answer being collapsed. Every message you send and every line the agent writes now shows as its own bubble wherever it falls, and each block of consecutive steps folds to its own `N steps` line. The Filter sheet's Display row says `Collapsed steps`, matching what it actually folds.
- **letta-code 0.34.117: memory notes carry their date, and one oversized stream update no longer kills your turn.** A `Memory` read now shows when its lines were last edited — `[2026-12-22, today]`-style markers and `last_edited` stamps — with broader guidance to verify a note before repeating it. And a stream update too big for the wire now arrives trimmed with a warning instead of cancelling the running turn. Upstream also ships two organization guards — a file policy beside the command policy, both inert until a policy file appears — and a llama.cpp model now budgets usage and compaction by the context window its server actually serves. Built into the app-server image, so the deploy that carries this recreates `app-server` (and the Telegram gateway with it) and drops any turn in flight.

## [v0.66.0-letta_0.34.110] - 2026-12-21

### Added
- **One agent can tidy up its own old conversations.** Agent → General's Auto-archive archives conversations older than a set age, or past a keep-open count when too many are open, or both — the newest work stays open and a conversation with a turn running is never archived. The check runs hourly.

### Changed
- **The docs gate no longer fails on prose that quotes markdown.** A changelog line writing `` `![dog](generated/x.png)` `` to describe a bug failed `check-docs` as a broken link; quoted syntax inside code spans and fenced blocks is no longer read as a claim. And the `AGENTS.md` budget stopped starting a byte hunt: a small overage stays a warning, and every overage names the fix — move a paragraph into a skill.
- **`bun run ui-check` says what it measured.** `--section` names a whole title now — a word inside one matches nothing, and a filter that matches nothing fails where it stands instead of printing green over two unrelated sections. And a section no longer inherits the state the one before left: it waits the stack back to quiet, opens a conversation that really holds your message and the agent's answer, and prints the agent, conversation and message counts it is measuring, so a failure says whether the app broke or the machine was busy.
- **A flow's review instance can now be trusted with the look.** `scripts/review-instance.sh down` stops in seconds instead of never (it had inherited the prod 10-minute drain and passed no `-t`) and also removes containers a profile had started; an instance deploy that would publish host ports someone already listens on — its bff port or its derived agent-app block — refuses before building, and a failed deploy tears down its own half-started containers. A `telegram` profile runs while the instance has configured no channel account, which is what a channels flow reviews; the refusal is kept for the case that would steal a live bot. Seeding is no longer password-only: it registers a `review` provider when a local model endpoint answers, sets a default model, and creates one `Review` agent, so the agent-backed `ui-check` sections pass on the flow's own instance. And a per-flow run must name its instance: with no origin `ui-check` and `smoke` refuse instead of silently measuring the machine's stack, and the pi-run seed targets the flow's own bff instead of the operator's.
- **`bun run verify` catches what a reviewer had to catch by reading.** Three new stages: `test-assertions` fails a matcher-less `expect(x)`, a `querySelectorAll(...).forEach` that can pass over zero matches, and tests that stack two short sleep barriers where a poll with one loose ceiling belongs — and the six timing tests that kept losing under full-suite load now poll that way, in `bff` and in the sign-in client alike. `secrets` runs gitleaks locally when the binary exists and otherwise entropy-scans test fixtures, so a fake credential that reads real fails on the machine, not at PR open where it once held a release. `deps` notices a vanished platform dependency (`sharp` disappearing from `node_modules`, `bun install` answering "no changes") and heals it with one `bun install --force` before typecheck can blame files the flow never touched.

## [v0.65.4-letta_0.34.110] - 2026-12-20

### Changed
- **A Google fixture bump is one command now.** `bun scripts/record-google-fixtures.ts` builds the pinned sidecar, records both `tools/list` levels and rewrites the JSONs — the hand-assembled recipe is gone. And host Python diagnostics no longer report the sidecar's image-only imports as blockers.
- **A GitHub watch now says when it cannot run.** Settings → About marks the GitHub CLI row `… · not signed in` on a machine whose app-server container nobody signed `gh` into, and the README and configuration docs name the one-time sign-in as the fix. Beside it: the flow guards' compose exemptions are keyed on the exec'd command itself now (a comment or path can no longer talk a lifecycle stop past its confirm), and a malformed reply in the persistence smoke suite fails its own check instead of stopping the run.
- **The dev-flow playbook folded in 19 repeated lessons.** flow-verify step names and coverage, worker-brief timeouts, scratch-probe and revert safety, the release tail for non-`bff` image moves, and a guard on printing the review password are stated rules now.
- **The release gates stopped biting their own flows.** A design catalog that still prints an old version now fails the checks naming the command that regenerates it; a dated Docker pin is judged by when it was published, not by its build suffix; and an unversioned change can file its changelog line under `bump:none` without a warning.
- **The release-tail gates no longer die at sign-in, and CI runs `ui-check` at last.** `bun run deploy-check` now proves the harness password signs into its target and names the fix (re-sync the gitignored local-secrets password file, or reset in Settings → Sign-in) instead of letting `smoke`/`ui-check` die at an opaque 401. And `ui-check` self-seeds one agent and two conversations through the app's own verbs before its first section, so the advisory live tier runs the whole layout suite on a fresh CI stack instead of skipping it.

### Fixed
- **letta-code 0.34.110: Stop now parks a waiting queue.** A stop with work queued pauses it (subagent task notifications included) instead of letting it run; a new message drains it.
- **`bun run sync-upstream` finds the one letta-code checkout from anywhere.** Run from a flow worktree it no longer clones a second multi-hundred-MB copy of upstream under `.dev-flow/`; the default sibling follows the repo, and a path under `.dev-flow/` is refused outright. `scripts/sync-upstream.sh --report v<x.y.z>` is a new read-only mode: the moved watched files and the two version lines, with nothing fetched or applied — the plan-stage count no longer needs hand-parsed watch lists.

## [v0.65.3-letta_0.34.108] - 2026-12-19

### Added
- **A live turn folds into one working line.** Under your message the line reads the action — `Run npm test`, `Writing`, `Thinking` — with tokens/sec and elapsed time; tap it to open and close the steps. It names a running tool at last: tool calls no longer read "Thinking".

### Changed
- **Nothing sits above the composer during a turn.** The red Stop stays in the box; the working status lives in the transcript now.
- **A long model wait reads as waiting, not trouble.** Silence says "Waiting for model" from its first second; the line only turns amber if five minutes pass with nothing moving.
- **The turn timer survives a page reload.** Refresh mid-turn and the line keeps counting from where it was.
- **Compact steps is now a switch.** Filter → Display holds it, on by default; off puts every live step back one per row.
- **A brief disconnect leaves no stale banner.** "Not connected" clears itself once the link is back.

### Fixed
- **The composer now offers `/recompile`.** Typing `/rec` lists it; running it recompiles the conversation and a toast reports the result.

## [v0.65.2-letta_0.34.108] - 2026-12-19

### Fixed
- **The composer now offers `/recompile`.** Typing `/rec` lists it; running it recompiles the conversation and a toast reports the result.

## [v0.65.1-letta_0.34.108] - 2026-12-19

### Fixed
- **Codex 0.174.0 → 0.179.0** — five upstream releases for the coding worker an agent delegates a task to. The protocol field our shim rewrites was measured unchanged on both versions, so a worker run is the thing to re-check after the deploy. Built into the app-server image, so the deploy recreates `app-server` and drops any turn in flight.
- **Claude Code 2.1.337 → 2.1.352** — fifteen releases for the coding worker an agent delegates a task to. The two things our worker depends on were checked on both versions rather than assumed: the sign-in preflight answers identically, and the streaming interface it runs over is unchanged, including the line that acknowledges a task was taken. Built into the app-server image, so the deploy recreates `app-server` and drops any turn in flight.
- **GitHub CLI 2.106.1 → 2.108.0** — the CLI a `WatchPR` watch shells out to for every `gh api` call. The download is checked against the release's own checksums list at build time, and the rebuilt image reports 2.108.0. Built into the app-server image, so the deploy recreates `app-server` and drops any turn in flight.
- cloudflared 2026.12.0 → 2026.12.2 — two releases for the tunnel container. The tunnel container only. Recreating it drops the tunnel for a few seconds, so the app is briefly unreachable while everything else keeps running.

## [v0.65.0-letta_0.34.108] - 2026-12-19

### Changed
- **letta-code 0.34.105 → 0.34.108.** Denying a shell command is harder to slip past: the agent's deny rules now also match commands wrapped in `eval`, `nice` or `timeout`, and typing into a running terminal asks instead of running silently while any shell rule denies commands. A turn whose model endpoint keeps timing out fails with the ordinary timeout card after one retry instead of sitting through the full retry budget. Built into the app-server image, so the deploy recreates `app-server` (and the Telegram gateway with it) and drops any turn in flight.
- **letta-code 0.34.103 → 0.34.105.** Persona text may now contain `$&`-style sequences: a memory note or persona that held one used to corrupt the system prompt compiled from it. A memory note now arrives with a standing reminder to verify its claims before acting on them. And a shell command that puts a write flag on an otherwise read-only command (`sed -i`, `sort -o`, `tree -o`, `xxd -r`, `yq -i`) asks for approval instead of running silently. Built into the app-server image, so the deploy recreates `app-server` (and the Telegram gateway with it) and drops any turn in flight.

## [v0.64.1-letta_0.34.103] - 2026-12-17

### Added
- **Dream the agent's memory from the Memory tab**: `Run dream` consolidates memory from the agent's own past conversations now, or `Auto dream` fires it weekly or daily as a task under Tasks; each run reports its counts, and a file's History undoes it.

## [v0.64.0-letta_0.34.103] - 2026-12-17

### Changed
- **letta-code 0.34.101 → 0.34.103.** A background worker now says so while it works: a long Codex, Claude or subagent run posts a mid-run progress note into the conversation instead of staying silent until its final notification, and every delegation carries a short job title the chat's work line and the tool row show. A coding-worker command can also be denied by an organization command policy — this install sets none, so nothing changes there. Built into the app-server image, so the deploy recreates `app-server` (and the Telegram gateway with it) and drops any turn in flight.
- **A turn-capped subagent reads Partial, not Completed.** A worker that stopped at its max-turn limit closed its log like a success, so the run history called it finished and its half report read as the whole answer. The Runs list now marks such a run with an amber **Partial** chip, and its transcript sheet says it stopped at its turn limit — the report may be incomplete.

## [v0.63.0-letta_0.34.101] - 2026-12-15

### Changed
- **letta-code 0.34.98 → 0.34.101.** A shell command that would wipe a critical place — `/`, a home directory, a mounted volume root — is now denied even with permissions wide open; this guard ships on, and its only opt-out is an operator compose edit. A subagent that reaches its turn cap now reports its partial results instead of failing silently; the Tasks pane still lists the run, and it still reads Completed. Built into the app-server image, so the deploy recreates `app-server` (and the Telegram gateway with it) and drops any turn in flight.

## [v0.62.3-letta_0.34.98] - 2026-12-14

### Fixed
- **A finished turn reaches an open tab without a manual reload**: a phone that slept or lagged through a long turn catches up on its own — the BFF notices a frame it could not deliver and tells that tab to refetch, and returning to the app while a turn still claims to run re-reads the conversation.

## [v0.62.2-letta_0.34.98] - 2026-12-14

### Fixed
- **`rg` works inside the app-server container**: an agent shell, a cron job or a coding worker finds the ripgrep letta-code already ships, and the container log stops filling with `spawn-diag … ENOENT file=rg`.

## [v0.62.1-letta_0.34.98] - 2026-12-14

### Fixed
- **A message that never arrived says so**: it stays on screen with its text and a safe **Send again**, even after a page refresh.
- **A half-open connection no longer pretends to be live**: the status pill leaves Live within about a minute and reconnects on its own.

## [v0.62.0-letta_0.34.98] - 2026-12-13

### Added
- **Your own WhatsApp drives the agent**: link the server as a second device, and each chat you allow opens a conversation of its own.
- **A `whatsapp` compose token turns WhatsApp on**: it joins the one gateway container and adds no port, tunnel or sign-in route.

### Changed
- **WhatsApp pairing stays on the machine**: the QR prints in the gateway's log, and Settings names the number once a device is linked.

## [v0.61.0-letta_0.34.98] - 2026-12-13

### Added
- **Slack chats drive the agent**: connect a Slack app, say which agent it speaks for, and a DM or a channel @mention opens a conversation of its own — each thread its own.
- **A `slack` compose token turns Slack on**: either channel token starts the one gateway container, and Slack adds no port, tunnel or sign-in route.

### Changed
- **Telegram and Slack each get their own Settings screen**, filed under a CHANNELS header in the rail and gated on their own token.

### Fixed
- **A switched-off Telegram bot says so**: its Settings screen reports a saved bot instead of claiming it is running.

## [v0.60.2-letta_0.34.98] - 2026-12-13

### Fixed
- **Tapping an agent's ⋯ in the phone switcher opens its menu again** instead of blanking
  the whole app — broken since v0.59.0; the desktop rail's ⋯ was hardened the same way.

## [v0.60.1-letta_0.34.98] - 2026-12-13

### Fixed
- **Desktop density is now one named step**: fields, selects and buttons stand 26px with tightened side
  padding and a tighter gap between fields, menu rows 28px; the phone keeps its fingertip 40/44 sizes.
- **A disabled primary keeps its fill** (Create, Save, Confirm) — dimmed, not the gray plate that made it
  look like the unselected Cancel; a disabled destructive keeps its own red.
- **Every refresh says the same verb**: `Refresh …` everywhere (never “Reload”), and a refresh that
  stands alone spells itself out — `Refresh servers`, `Refresh skills` — like `Refresh models`.
- **The Tasks count left the toolbar**: the scheduled count rides its group title like every list count,
  and the pane bar holds only verbs.
- **The default-model row no longer reads as one glued word** (`ModelNone`): the value sits at the row's
  right end beside `Set`.
- **The notifications chip says “Notifications”, not “Push”** — a phone chip is the section's own word.

## [v0.60.0-letta_0.34.98] - 2026-12-12

### Changed
- **All fourteen Settings screens are built from one grammar**: every group has a name, its prose is one size,
  its count sits on its own heading, and what a section reports is a single line of one kind.
- **A hairline means a boundary**: a section draws one line between groups and one between a list's rows, and
  a status line is a bar like the bars beside it, so no screen crosses itself with doubled rules.
- **A row's shape says its job**: read-only facts, objects with verbs, switches and picks each look the same
  everywhere, so a bound chat and a provider row are read the same way.

### Fixed
- **Google's live service levels and Telegram's bound chats render as divided rows** like every other list,
  instead of a plain bullet list and framed plates among divided rows.


## [v0.59.0-letta_0.34.98] - 2026-12-12

### Added
- **The design catalog now shows every window type**, one specimen each with the rule it follows, so a new
  screen has something to match instead of a neighbour to copy.

### Changed
- **Every confirmation is a sheet, not the browser's dialog**: deletes, discards and stops all read the same
  way — a title, what is at stake, and Cancel beside the danger verb.
- **Every `...` menu behaves like one menu**: Escape, a click outside or the Back button closes it, arrow keys
  drive it without the mouse, and focus goes back where it came from.
- **One switch control for the two-view panes**: Memory's Tree/Graph, the file editor's Preview/Edit, an
  avatar's Glyph/Image and the Agent and Settings chip rows are now the same control at one size.
- **A Settings section saves when you change it**: the ones that apply at once say so in a line, and the ones
  that do not show their Save only while something is still unsaved.
- **A window takes the width its content wants**: pickers, forms and editors are the wide panel; a yes/no
  notice stays the narrow one.
- **A sheet footer has one shape**: a spare verb at the far left, Cancel as the ghost, the one filled action
  on the right; a live subagent's transcript puts its Stop where the spare verb goes.
- **Panes got the chrome Settings has**: Files, Tasks and Runs name themselves on a wide screen, Files can be
  re-read without leaving the pane, and an empty or failing pane says it the same way everywhere.
- **The playbook learned 31 lessons its own flows kept re-paying.** Most were reflections a flow hit again after
  being told once — some a dozen times; the rest had been filed and never acted on. They cover the release tail
  that could not be closed on a docs-only or down-stack flow (so flows died mid-finish), claims a review fix
  rewrote without a source, a review worker probing the operator's live containers, and the rest of the queue at
  `.dev-flow/reflections.md` — each now has a line where the next flow will read it.
- **Fail a flow that puts a raw colour, font size or spacing value back on a migrated surface.** All six
  surfaces of the stylesheet reached zero in v0.58.7, so `flow-check tokens` now runs the scanner strict
  across every one of them; what stays raw on purpose is still listed with its reason by
  `bun run design-audit`.

## [v0.58.7-letta_0.34.98] - 2026-12-11

### Fixed
- **A name inside a tag keeps its own spelling**: in Files → History a branch reads `main` and a ref
  `trip/itinerary`, where every tag used to shout them in caps.
- **The delete-mark over a saved avatar is a filled red disc** like every other destructive control, and
  the armed tile reads "Sure?" — it used to be a bare ring nobody read as a delete.
- **Two UI sizes that had drifted off the type scale are back on it**: the desktop rail's group words
  (9.5px → 10px) and the avatar grid's glyph (21px → 22px). Nothing else on screen moved by a pixel.
- **Raw design values had crept back into the stylesheet, and the report-only gate let them through.**
  Every colour, font and spacing value now reads from a named token in `web/src/tokens.css`, and
  `bun run check-tokens` fails on a new raw value instead of listing it; a second script expands every
  token and compares the painted rules against the pre-migration stylesheet, so a token swap that
  quietly changed a colour or a size is caught before it ships.
- **The design catalog could show controls the app no longer has, because it was hand-copied.** It is
  generated now: `bun scripts/design-catalog.ts` drives the app's own fixture and writes the token table
  and the captured specimens — the remote-Pi run card, the lightbox, the context gauge, the Memory tree,
  the skill groups, the Settings panes and the phone half — into `web/design-system/catalog.html`.

## [v0.58.6-letta_0.34.98] - 2026-12-10

### Added
- **Settings → Providers & models has a "Refresh models" button.** Every provider's endpoint is asked what it
  serves now and the published lists follow it, one line per provider saying what was published, what stopped
  being served, that nothing was new, or that an endpoint did not answer.
- **A default model for the whole deployment.** An agent that loses its model — the endpoint dropped the id, the
  provider went away — is moved onto it instead of left pointing at nothing, and the move is counted in the
  refresh report. Its sheet lists only what your providers offer and an endpoint answers now.
- **"Fetch models" in the provider edit window** asks that one endpoint what it serves now; an id it stopped
  serving waits under "No longer served" saying that saving stops offering it.
- **A model sheet says when the model in force is no longer served** and puts the default one tap away, instead
  of letting your next turn fail.

### Changed
- **Unticking a model no longer deletes it.** The row stays in the form, exactly where it was, so changing your
  mind is a click and not another fetch; the provider keeps the id without offering it, a refresh will not
  publish it again, and it is not offered as the default model either.
- **Providers & models reads as one list now**: titled groups, the count where the title is, and a refresh
  report that sits in one strip instead of scattering lines.

### Fixed
- **A provider's model list in the pane counts only what the endpoint offers**, and a model you left out no
  longer turns up under "Other models" waiting to be edited back in.
- `Refresh models` sits on the right edge of the bar on a phone, and the default model prints `provider/model`
  as the one name it is.


## [v0.58.5-letta_0.34.98] - 2026-12-10

### Fixed
- **An agent can bring up its own test instance when it needs one, not only at verify.** In any stage it starts a
  throwaway stack on 8090, 8091 or 8092 (8090 only while yours is down) with the compose profiles it needs, through
  `scripts/review-instance.sh`, and takes it down after. Your own stack and its data stay out of reach: the script
  refuses any state folder outside `.dev-flow/`, and the release check now says when 8090 is a test instance, not yours.

## [v0.58.4-letta_0.34.98] - 2026-12-10

### Fixed
- **Google's sidecar runs newer.** workspace-mcp 2.9.0 → 2.10.0. An existing Google connection survives it
  untouched — the level → scope table, the denied-action list and the credential file are unchanged across this
  release, so nothing is revoked and nobody is asked to reconnect — and its tool list was re-recorded, which is
  what Settings → Google Workspace and the Gmail, Calendar, Tasks and Contacts tools are checked against.
  Through the general Google tools an agent can now list its drafts, revise one in place, delete one for good,
  and send a draft that already exists; what it may *send* is unchanged, and while an allowed-recipients list is
  set sending a stored draft stays refused, because a draft that mails someone is still a send the guard has to
  read. The curated draft tool keeps making plain new drafts and behaves exactly as before.

### Added
- **A design system for the Settings pane and the conversation window, on phone and desktop.** Nothing on
  screen changes: the built CSS has the same rules in the same order. `web/src/tokens.css` now holds every
  design value. That is the existing colour, radius and density tokens, moved there with their touch values
  beside them, plus new type, spacing and elevation scales taken from what the stylesheet already uses.
  `web/design-system/catalog.html` renders every token and the controls of every pane (Settings, the
  conversation, Files, Tasks, Runs, the Agent pane, the sheets and menus) from the app's own markup.
  `bun run check-tokens` counts the raw values still outside the tokens, per surface, `bun run design-audit`
  lists them, and `design-audit --coverage` lists the styled classes the catalog does not show yet.
  `scripts/mockup.ts --touch` renders a phone with a coarse pointer, so a 390px mock shows the touch density
  a phone really gets, and `page.html#section` renders one section of a long page. The playbook points dev-flow at all of it
  (`designSystem`, `designCatalog`, `mockupWidths`), so a `--ui` plan's mockups are held to the system.
  `web/design-system/README.md` lists the migration, surface by surface.

## [v0.58.3-letta_0.34.98] - 2026-12-10

### Fixed
- **A screenshot or a CSV can go to a worker.** The paperclip takes any file now, not just pictures: the bytes
  land in that agent's own workspace and the message names the paths, so a Codex or Claude Code worker is
  launched with real files instead of a path retyped from the Files tab. An image keeps riding inline too, so
  the agent still sees it without opening anything.

## [v0.58.2-letta_0.34.98] - 2026-12-10

### Fixed
- **A model switch moves where a conversation compacts.** Switching a conversation to a bigger model left it
  compacting at the old model's point — a conversation sized for 128k on a 262k model still stopped at
  91 904 — and the Context sheet had no verb for that direction, so the number looked immovable. It now
  follows the model, and where the BFF cannot tell whose window it is, the sheet says so plainly and offers
  **Fix the window**.
- **The Context sheet saves where the number you see lives.** A conversation carrying its own window ignores
  the agent's size entirely, so the default save went where nothing noticed it — the other half of why the
  compaction point seemed immovable.

## [v0.58.1-letta_0.34.98] - 2026-12-10

### Fixed
- **A conversation with drawn pictures opens again.** `generate_image` put every full-resolution PNG straight
  into the conversation, so an afternoon of drawing became a 55 MB transcript: opening it meant tens of
  megabytes arriving in one message, which a phone on a tunnel waits for and then gives up on — with nothing
  in any log to explain the wait. A picture now goes into the conversation as a preview (512 px, ~48 KB) while
  the file on disk stays the full-resolution original, and tapping the preview opens that file rather than the
  small one. Conversations that were already drawn the old way are previewed on the way to your browser instead
  of being rewritten — your record of a conversation is not the app's to edit — and history pages are half the
  size they were, with a longer wait allowed for the slowest one.
- **A CodeMode script says what it is doing.** Its transcript row and the composer's working line show the
  script's purpose comment or first line instead of its raw source, and `CodeModeWait` names the task it is
  collecting.
- **An approval card says when a CodeMode script asked for it**, and how many more are waiting behind the one
  on screen — a script's write has no step of its own in the transcript, so the card is the only place that
  context can live.

## [v0.58.0-letta_0.34.98] - 2026-12-09

### Changed
- **letta-code 0.34.93 → 0.34.98.** A CodeMode script that reaches a tool needing approval no longer just refuses:
  the conversation gets the usual approval card and the script waits on the answer — Allow runs the tool and the
  script continues, Deny hands the script the reason instead of a dead end. Workflow and Monitor scripts still
  refuse quietly; only CodeMode can ask.
- A turn handed to Codex or Claude Code keeps reporting while its worker waits on background work instead of going
  silent until it comes back, and a background task that exits or crashes now says why.
- Stopping a subagent no longer leaves a step in the transcript that reads like a failed tool call.

## [v0.57.4-letta_0.34.93] - 2026-12-09

### Added
- **A skill's own file, in the app.** Settings → Global skills and Agent → Skills showed a name and a one-line
  description and nothing else — the body of a `SKILL.md`, which is the instruction an agent actually loads,
  never reached the browser. Tapping a row now opens that file: its front matter as metadata, its body rendered
  as markdown, and the scope and directory pinned above it — for every scope a list can show, bundled skills
  included, since a global-only reader would have made an agent's own skill look unreadable. A body past 64 KB
  is shown up to that and says how much was cut; a skill whose file has gone (an enabled directory someone
  deleted) says that too and names the path it tried. The browser names a skill by its id and scope and never a
  path, and the BFF reads only what its own discovery listed, only inside the skill roots.

## [v0.57.3-letta_0.34.93] - 2026-12-09

### Added
- **Conversations can be deleted.** ⋯ on a conversation — in the desktop drawer or the phone list — now offers
  **Delete…**: it names the conversation, says its transcript and every tool run in it go and that the agent's
  memory and its other conversations stay, and it takes a deliberate press rather than a swipe. The
  app-server has no delete verb and upstream refused one, so the deletion is recorded and the transcript
  leaves the disk when the app-server next starts; from the press on the conversation is out of every
  device's lists and nothing can be sent to it. A conversation being answered right now is left alone.

## [v0.57.2-letta_0.34.93] - 2026-12-08

### Fixed
- **Nothing is published for agent web apps until you ask.** An install bound host ports 3000-3099 on every
  interface, and nothing stood in front of them, so any device on the LAN could reach whatever an agent served
  there — whether or not anyone was serving anything. The block now appears only with `AGENT_APPS_PUBLISHED=on`,
  and one variable, `AGENT_APP_PORTS`, decides the range published, the range agents are told, and the ports the
  app treats as agent apps. It used to change nothing: both the mapping and the app-server's own copy hardcoded
  3000-3099, so a `docker/.env` that already set it now really moves the ports. Keep the range clear of
  `BFF_PORT` — an overlapping range collides with the app's own published port.

## [v0.57.1-letta_0.34.93] - 2026-12-08

### Fixed
- **Settings → Telegram opens again instead of a 502.** Since the app-server began allowing only two
  simultaneous file reads, the pane's three reads made the third fail — and any file read the app is busy
  with could quietly read as missing.

## [v0.57.0-letta_0.34.93] - 2026-12-08

### Added
- **The agent your Telegram chat talks to can hand work to another agent.** A chat is routed to one
  agent-conversation and only that agent can post to it, so everything asked in Telegram used to be answered by one
  persona with one set of tools. Now it can say "on it", give the job to the agent that owns it, and post that
  agent's answer as a second message — and any other agent that needs to reach you sends its message through that
  front door rather than scripting the Bot API. Ships as a global skill (`delegating-to-other-agents`); one line in
  the paired agent's memory makes it routine — see [docs → Telegram](docs/CONFIGURATION.md#telegram).

## [v0.56.0-letta_0.34.93] - 2026-12-08

### Added
- **A conversation can pick how hard its model thinks.** The model sheet lists the thinking levels a
  model offers, says which one it is running at, and keeps the level across a model switch that
  offers it.

### Changed
- Halve the agent harness docs (AGENTS.md, the dev-flow playbook, the skills) and fix where they contradicted the per-flow review instances.

## [v0.55.1-letta_0.34.93] - 2026-12-08

### Fixed
- SearXNG 2026.12.4 → 2026.12.6 — the search sidecar behind `web_search`. A day of upstream data refreshes plus
  the one fix worth having: engine requests now carry a browser-shaped `Accept-Language` (upstream #7027, which
  closes two engine-failure reports and lets go of DuckDuckGo's hand-written one). Measured on the two newest
  2026.12.6 builds side by side: the JSON answer the BFF reads is unchanged, bing and yahoo answered the same on
  both, and DuckDuckGo began answering CAPTCHA from this host's IP identically on both — which is the network,
  not the build. The engine list lives inside the image, so a deploy has to **rebuild** the search container: an
  old search image is an old engine list whatever the pin says. Search container only; recreating it interrupts a
  search in flight, nothing else.

## [v0.55.0-letta_0.34.93] - 2026-12-08

### Added
- **An agent can answer a calendar invitation.** An RSVP (yes, no, tentative) tells nobody: the answer
  reaches Google without an email to the organizer, and an answer with a note that would reach an
  organizer off the allowed-recipients list is refused with the reason.
- **An agent can reply all, quote the original, and forward.** A reply-all reaches the other people on
  the thread, and whoever it adds is checked against the allowed-recipients list like any other
  recipient; a draft can be a forward of a message the agent read.
- **An agent can set an Out of Office window** on the calendar, with the Workspace away status: the
  days away, optionally what the calendar says. It never declines conflicting invitations on your
  behalf — that mails every organizer whose meeting now overlaps, which is exactly what the recipient
  policy exists to stop — and it is not a Gmail vacation auto-reply.
- **An agent can manage task lists**, not only the tasks in them: create and rename a list, and clear
  or delete one where the Tasks level is full.

### Changed
- **Deleting a meeting became a deliberate act.** A delete is refused when the event has guests, or is a
  whole recurring series, until the caller says it means that; an empty personal event still just goes.
- **An event can move between calendars.** v0.54.8 told you a move was refused while an
  allowed-recipients list is set; the sidecar guard models that endpoint now, so a move that tells
  nobody goes through, one that would notify is judged by the addresses it notifies, and one that would
  auto-decline whatever it now overlaps stays refused. A move from an agent mails nobody either way.
- **A long mail arrives in pages, with its links.** A read lists the links a plain-text body drops and
  hands back a body longer than about 6,000 characters in pages, so an agent reads the rest instead of
  acting on a truncated one.
- **Task lists arrive complete and filterable.** Upstream returned the first twenty tasks and said
  nothing useful about the rest; an agent now asks for up to a thousand and can filter by due date and
  by hidden tasks, so "my whole list" and "due before Friday" are one call.
- **The specs now say how the BFF notices a dead app-server.** That keepalive shipped before this repo kept
  specs, so the baseline said nothing about it: `bff-session-multiplexing` now records the protocol ping
  every 20 s and the 45 s of silence that ends a connection, that the watchdog runs none when there is no
  probe to make and ends the connection at once when a ping cannot be written, and that a shutdown drain is
  never cut short by an expiry. Nothing changed in how the app behaves — each requirement is proven by a
  test that shipped with the keepalive.
- **OpenSpec now runs through dev-flow.** The playbook declares `specs = openspec`, so a flow's plan *is*
  its OpenSpec change: proposal, spec deltas and tasks are written under `.dev-flow/<slug>/plan/` and never
  committed, and the only thing that writes `openspec/specs/` is `flow spec sync`, which folds a change's
  deltas into that baseline on the feature branch at pre-release — so the spec ships in the same PR as the
  code it describes. `openspec/changes/` is gitignored CLI staging rather than a to-do list, and nothing
  hand-runs the archive step any more. `openspec/README.md` and `config.yaml` now say the same thing.

## [v0.54.8-letta_0.34.93] - 2026-12-07

### Fixed
- **Google's sidecar runs newer.** workspace-mcp 2.5.0 → 2.9.0, four upstream releases. An existing
  Google connection survives it untouched — the token format and every tool the agents use are
  unchanged across that range, so nothing is revoked and nobody is asked to reconnect — and its tool
  list was re-recorded, which is what Settings → Google Workspace and the Gmail, Calendar, Tasks and
  Contacts tools are checked against. Through the general Google tools an agent can now set or clear a
  contact's photo, mark a message high or low priority as it sends, and move an event to another
  calendar; the last is refused while an allowed-recipients list is set, because moving an event mails
  its attendees and the recipient guard does not model that endpoint, so it fails closed. And Contacts
  read-only deliberately keeps asking for the scope Google widened upstream in 2.7.0: mirroring it
  would have left every existing Contacts grant short of what its own level asks for, hiding those
  tools until a reconnect bought a search no Google tool here makes.

## [v0.54.7-letta_0.34.93] - 2026-12-07

### Changed
- **Track Jira `PR` and `Issue` issues in a flow** — both types now move through the same Plan → Done statuses a Task does.

### Fixed
- **The BFF now notices a dead app-server on its own.** A TCP connection that says OPEN but answers nothing — a server that vanished without a close, a network that black-holes — used to leave the BFF believing the link healthy until the next turn stalled: no offline pill, no reconnect, nothing. The BFF now protocol-pings the app-server every 20 s and, after 45 s of silence, closes the dead socket and reconnects through its ordinary resubscribe path; the status pill reads "App-server offline" within a minute and recovers by itself. The pings and pongs are WebSocket control frames, invisible to the protocol and to every browser.

## [v0.54.6-letta_0.34.93] - 2026-12-07

### Fixed
- **Settings → About spent four rows on one fact.** The update check had a status line, an age line carrying its `Check now` button, a heading and a two-line description; now it is one row of the same list the versions live in — `Update · up to date · Check now · ☑` — and the two sentences moved into tooltips, the button's saying how long ago the answer is and the box's what the switch asks for. Switching it off leaves a bare box rather than the word "off". The check itself is untouched: one lookup of this repo's releases, at most one request every six hours, nothing downloaded.

## [v0.54.5-letta_0.34.93] - 2026-12-07

### Fixed
- **letta-code 0.34.90 → 0.34.93.** Coding workers give up honestly now: a Codex or Claude run whose worker transport drops, or whose backend reports the turn failed, ends with that error instead of sitting there forever, and a delegated worker's earliest progress lines stay in its transcript. Built into the app-server image, so the deploy recreates `app-server` (and the Telegram gateway with it) and drops any turn in flight.
- **Describe the app's current behavior as specs** — `openspec/` now holds 18 capabilities and 142 checkable requirements.

## [v0.54.4-letta_0.34.90] - 2026-12-06

### Fixed
- **GitHub CLI 2.102.0 → 2.106.1** — the CLI a `WatchPR` watch shells out to for every `gh api` call. The download is checked against the release's own checksums list at build time, and the rebuilt image reports 2.106.1 with `gh api` answering. Built into the app-server image, so the deploy recreates `app-server` and drops any turn in flight.

## [v0.54.3-letta_0.34.90] - 2026-12-05

### Fixed
- SearXNG 2026.10.23 → 2026.12.4 — the search sidecar behind `web_search`. Brave leaves the engine list: upstream disabled it at this release because its results now come back behind a cloaking redirect, so a link from it would lead an agent nowhere. DuckDuckGo takes its place (upstream repaired that engine in the same window), so a search still reaches three engines. The settings now also name a contact URL, which Wikipedia's engine requires to load at all. Search container only; recreating it interrupts a search in flight, nothing else.

## [v0.54.2-letta_0.34.90] - 2026-12-05

### Fixed
- **Claude Code 2.1.327 → 2.1.337** — ten releases for the coding worker an agent delegates a task to. The two things our worker depends on were checked on both versions rather than assumed: the sign-in preflight answers identically (endpoint token, subscription token, and the new `oat02-` prefix), and the streaming interface it runs over is unchanged, including the line that acknowledges a task was taken. Built into the app-server image, so the deploy recreates `app-server` and drops any turn in flight.

## [v0.54.1-letta_0.34.90] - 2026-12-05

### Fixed
- cloudflared 2026.10.4 → 2026.12.0 — seven releases for the tunnel container, including a Cloudflare Access bypass fix, a repaired HTTP/2 concurrency limit, and a tunnel that reconnects on its own when the account region changes. The tunnel container only. Recreating it drops the tunnel for a few seconds, so the app is briefly unreachable while everything else keeps running.

## [v0.54.0-letta_0.34.90] - 2026-12-05

### Changed
- **The agent runtime is Letta Code 0.34.90 (was 0.34.70)** — twenty upstream releases: subagent
  launches are journaled and steerable, and the packaged skills now ship in shared roots.
  - A coding handoff the agent delegates (Codex, Claude Code) still reads as its own card —
    `Codex: <the job>` with live nested output — and turning a worker off for an agent still refuses it
    with our own reason, not a raw launcher error.
  - Packaged skills are listed under their plain names again, and none of the cloud-only generation
    skills is offered to a local agent.
  - The OpenRouter picker offers about thirty more models (412 of its catalog, up from 403).

## [v0.53.1-letta_0.34.70] - 2026-12-05

### Fixed
- **The Codex worker CLI runs newer.** Codex 0.169.1 → 0.174.0, five upstream releases. The protocol
  field our shim rewrites is measured unchanged, so a worker run is the thing to re-check after the
  deploy; the app-server image is rebuilt, so the deploy recreates `app-server`.

## [v0.53.0-letta_0.34.70] - 2026-12-05

### Added
- **A stable-diffusion.cpp server can drive `generate_image` too.** Choose the server type in
  Settings → Image generation and the pane reads the machine: a Models card lists what the host
  hosts (tap one to make it the default), with its samplers, schedulers and own defaults.
- **Agents steer each sd.cpp draw — negative prompt, steps, guidance (CFG), sampler, scheduler,
  model** — blank means "whatever is configured", Settings holds the per-host defaults, a new
  `image_models` tool lets an agent ask the host itself, and a shipped `image-generation` skill
  carries the per-family recipes (Z-Image-Turbo, Qwen Image 2.1, Flux, SD-style).
- **Test draws render at a small preview size and name the parameters they used, and Request
  timeout is configurable** — a modest GPU that needs ten real minutes gives preview proof in a
  minute.

### Changed
- **The dev-flow playbook (`.dev-flow/project.md`) reads as one set of rules again.** Contradictions
  removed (the `run` key no longer names a denied command; `--no-deps` is mandatory everywhere; a standing
  yolo never answers Verified?), the bump-class rules live in one place with a changelog-heading table, and
  orphaned or duplicated paragraphs were moved or folded. Harness only; nothing ships in an image.

## [v0.52.0-letta_0.34.70] - 2026-12-03

### Added
- **`scripts/setup.sh` — first-time configuration is now a wizard.** It asks where you will
  open the app, where your data lives, who has to sign in, and what it should be able to do,
  then writes a correct, minimal `docker/.env`: secret generated, state directory absolute,
  file written 0600 behind a backup, and the combinations the server refuses at boot — no
  sign-in on a wide bind, Cloudflare Access without Access, the tunnel token without the
  tunnel — refused before the file exists. `--check` reviews an existing configuration any
  time; `--help` and the README quickstart show the rest.

### Changed
- **The host updater is now `scripts/update.sh`** (it used to carry a “prod” in its name, which
  it never lived up to — it updates any host), and it now shares the wizard's look, right down to
  the same prompts and section headers. New `--dry-run` does the whole read-only half (fetch, tag
  choice, what changed) and stops before anything is checked out, pulled or restarted.
- **The agent playbook and skills absorbed thirteen operator reflections.** The rules that decide
  what an agent may run and ask now name the sanctioned shape in every case that was previously only
  forbidden — an `app-server` restart is an ask, `--no-deps` is mandatory even for a scoped `up`
  after a release bump, and a standing *yolo* never answers the human checkpoint that a change was
  clicked through. Plus the recipes that were missing: how to prove a plan claim cheaply, what a
  container probe must report as residue, and how to drive the live UI from a script.

## [v0.51.4-letta_0.34.70] - 2026-11-28

### Added
- **Settings → About now says when a newer release is out** — one row, a link to that release's notes, and a switch to stop asking.

## [v0.51.3-letta_0.34.70] - 2026-11-28

### Fixed
- **The installed app picks up new builds on its own again.** An open Lettuce PWA kept showing the
  old UI after a release until you refreshed it by hand. The delivery was never the problem — the
  service worker updated itself and took over immediately — but an open tab keeps running the bundle
  it loaded, and a phone PWA parked in the back stack may not navigate again for days, so nothing
  ever asked the page to change. Now an open tab reloads itself the moment a new build takes it
  over, and bringing the app back from the background asks for an update right away instead of
  waiting for the browser's once-a-day check. The self-reload never lands on half-finished work:
  it waits while the composer holds images and lands the moment the tray empties — your typed text
  was already safe, and a running turn keeps running server-side through the reload.

## [v0.51.2-letta_0.34.70] - 2026-11-27

### Fixed
- **Your own message no longer turns up twice when the chat reloads.** Anything that rebuilt the
  transcript from the server — the link dropping and coming back, which is what a phone does when it
  sleeps, or tapping **Load older** — could show a message you had sent twice: once where you sent
  it, and once again below the agent's answer, same minute, same text, the second copy still offering
  the last-message actions. We draw your message ourselves the moment you send it and file it under
  the send's own id; the server stores the same message under a different id and carries yours only as
  its `otid`, so the merge that keeps live messages through a reload never recognised them as the same
  message and kept both. They are matched on `otid` now, so the stored copy retires ours — and with it a
  stale "not delivered / Send again" note, since a stored message is proof it arrived. A send the server
  never recorded keeps its bubble and its note exactly as before.

## [v0.51.1-letta_0.34.70] - 2026-11-26

### Fixed
- **A long prefill no longer looks broken.** A cold or large-context prompt can spend minutes evaluating
  before the first token, and every one of those silent minutes could light the working line amber
  ("No activity · last: the model") or drop a "Stream went silent" warning into a transcript whose turn
  then completed normally — the app-server knows the wait is a model call in flight, and the UI did not
  say so. While the app-server reports the model call running, the line now waits patiently with
  "Waiting for model" and a silence timer, and the amber warning is reserved for silence nothing
  explains. The upstream stream-recovery window that fired the false warnings, meanwhile, is raised from
  3 to 10 minutes: before the first token there is no run id to status-check, so that window is the
  longest prefill tolerated, and nothing server-side is recovered faster by a short one.

## [v0.51.0-letta_0.34.70] - 2026-11-26

### Fixed
- **A conversation that carried its own context size now summarizes instead of failing.** Any
  conversation sized on its own — typed in the **Context** sheet, or sized by an older version that
  stored the size where the window belongs — kept that number forever, because the sizing pass walked
  agents and never conversations. letta-code then armed its compaction trigger at
  `window − 16 384`, which sits *past* the last prompt that fits at all (`size − max output`), so the
  conversation ran into a refused request where it should have got a summary, and the top-bar gauge
  divided by the same inflated window and reported "not yet" the whole way down. One such conversation
  measured 234 979 tokens against a 262 144 window — 90 %, healthy — when the server had stopped
  fitting its requests at 229 376. Such conversations are now found on first sight and retuned, their
  size untouched.
- **The Context sheet can now say it is wrong.** It shows where the conversation actually runs out —
  where it compacts, or where the last prompt stops fitting when that comes first — and when the
  window in force is not the one its own numbers imply, it says so and offers **Fix the window**. The
  gauge gained a state for being past that point: before, a conversation over its capacity rendered
  exactly like one at it, a full amber bar either way.
- **A window set upstream's own way is no longer invisible.** `letta model set --conversation …
  --model-settings '{"context_window_limit": N}'` leaves the top-level field absent and sets only the
  nested one, which is the fallback the engine reads; a reader that stopped at the top level saw an
  unsized conversation and every number agreed with itself.

### Changed
- The context watchdog's near-full ratio is measured against that same honest point when the BFF knows
  one, so an oversized window can no longer hide a nearly-full conversation from it.

## [v0.50.3-letta_0.34.70] - 2026-11-26

### Fixed
- **A model that died mid-turn now says so in a sentence.** When the local model endpoint went away
  mid-turn — an instance draining behind the model swap — the turn's error card was a wall of raw
  JSON: the card splitter understood only a compact one-line error body, and upstream delivers
  a terminal local-backend error as a pretty-printed multi-line one, so the payload shredded into
  the headline and the plain sentence inside it ("this instance is draining; retry against the
  next instance") went missing. The card now reads as that sentence, with the raw payload still
  behind **Details** for the times the real cause is only in there.

## [v0.50.2-letta_0.34.70] - 2026-11-24

### Fixed
- **A finished subagent run's transcript is no longer lost with the process that wrote it.** Upstream
  kept a run's event log in memory, so opening it after an app-server restart — or after the run's own
  process exited — reported nothing. Runs → subagent runs now lists every background run whose files are
  on disk and opens the whole log: each tool call with its output, the run's narration, and how it ended,
  reading what upstream already writes beside the run's output file. A row says **Completed**, **Failed**,
  or **Stopped**, and it says **Stopped** when the log simply stopped writing rather than claiming a run
  finished that did not. Directories older than `TASK_LOG_RETENTION_DAYS` (default 14) are cleaned up on
  the next listing.
- **The web UI can now be tested as rendered.** A component or a state hook renders in a real DOM inside the
  ordinary test run (`bun run test`), so the claims that four flows could only prove by reading a component — an
  image row that drops its picture, an ack shown as the opposite of what happened, a settings form whose Save
  accepted junk and lost the edit on a failed save — are assertions now. Four test files ship with the
  harness, each assertion proven to fail against the defect it stands guard against before it was made green.

## [v0.50.1-letta_0.34.70] - 2026-11-24

### Fixed
- **A picture an MCP tool returns now reaches the agent.** A browser's screenshot or a chart used to
  arrive as `[image content omitted]`, so the agent described a page it had not seen or promised a
  picture nobody could open. Now it sees the picture, the conversation shows it, and the file lands in
  the agent's own workspace where it can point at it.
- The playbook fold's latest twelve. A fold now re-proves every reflection about dev-flow
  behaviour against the installed plugin before it becomes a rule, and drops what the harness
  already enforces — several folded rules described gate behaviour that has since been
  replaced. The review step moved before the container test, so a review finding no longer
  costs a redeploy and a re-asked sign-off; a compose-profile flip now touches only the main
  checkout's env and the flow's own copy, never another session's; the release path says once
  which bump question is asked where, and proves the changelog survived a merge; and plans must
  anchor an upstream claim to a local path, schedule a red run before the commit that would
  make it green, and define the container pass for a trigger this machine cannot force.

## [v0.50.0-letta_0.34.70] - 2026-11-24

### Added
- **Codex worker runs now wear their task's name.** Upstream 0.34.70 titles each worker
  session with the task it was launched for; the Runs pane leads with that title and falls
  back to the old prompt line for runs predating naming. Subagent conversations get named
  the same way and every list that shows a conversation title shows the task.
- **Sign in to an MCP server.** Settings → MCP servers takes a bearer token and custom headers for http and
  sse servers — a Home Assistant long-lived token, an `X-API-Key` — kept on the Lettuce server: no agent can
  read one, and a token is only ever sent to the host it was entered for.

### Changed
- **letta-code 0.34.68 → 0.34.70.** Workers are scoped to one task each — a fresh subagent
  takes its task description as its assignment and title — task tools answer with full
  snapshots now, and turn setup skips a slow lookup. Otherwise a hygiene range: upstream
  deleted every code comment and hundreds of stale tests, so nothing else moves.
- The playbook fold's tail: four more lessons from recent flows. The lifecycle guard now lets the cleanup
  it mandates pass (an `exec`ed `rm` inside the owning container); a dev-port replace-or-wait that a long
  unattended chain will hit is asked when the holder first shows; conflict markers get swept before the
  next commit after a hand-resolved rebase; and a promised work item in a patch plan line has to be
  closed — landed or dropped — before release.

### Fixed
- Fix Enter-to-send on Windows touch devices (a Surface); Ctrl/Cmd+Enter sends everywhere; a Safari IME's
  confirming Enter no longer sends.
- **Editing an MCP server no longer wipes its environment.** A stdio server's env variables are shown by
  name, write-only, and survive an edit.

## [v0.49.2-letta_0.34.68] - 2026-11-22

### Fixed
- **A message that never arrived no longer looks delivered.** When the connection to the app-server drops
  mid-send, the message now reads **Not sent** or **Delivery unconfirmed** under itself with a
  **Send again**, and requests that are safe to repeat are retried on their own the moment the link is
  back.

## [v0.49.1-letta_0.34.68] - 2026-11-22

### Fixed
- **letta-code 0.34.67 → 0.34.68.** An agent's long-running commands are now honest about time: a foreground command that can't continue in the background ends at the default 2-minute timeout instead of hanging forever (long commands that can move to the background still do and notify). The smoke suite gained a real end-to-end turn check that needs no model installed: a scripted provider answers one live turn and holds its response open, and the turn must still settle and store its answer.

## [v0.49.0-letta_0.34.67] - 2026-11-21

### Added
- **Draw an agent's face from one line.** Agent → Avatar → **Draw** draws a pixel-art face with the
  image endpoint you already set up, cuts its flat background away in the browser so the agent's
  colour shows through, and files it in the shared face library like an uploaded face. Servers
  disagree about image sizes, so it asks a small square first and falls back through smaller,
  larger, then no size at all — there is nothing to configure.

### Changed
- The playbook absorbed eighteen lessons from recent flows. A few now cost something to ignore: a bare
  `docker restart` on a container, or a hand-typed unscoped `up`, stops for confirmation the way a compose
  `down` always did; a docs flow that edits a project script has to say which checks it actually ran; a
  screen invented after the plan was approved has to be rendered or named unseen; and a seeded state the
  operator is meant to click has to be there when they click.

### Fixed
- **Which Codex is in this image, answered without a build.** The feature marker under
  `/opt/lettuce/features` now names the version of every coding CLI the image holds, and
  `codex --version` / `claude --version` answer even while that worker is switched off in Settings.
- The Remote-pi **Runs** list is demonstrable: `bun run ui-check --section pi` seeds its own fixture
  rows, so the pane can be shown and checked with no Pi worker running.
- The UI check's console watcher watches **pages** again — it was attached to browser contexts, so a
  page's console errors went unseen and no section could fail on them.
- `bun run typecheck` now covers `scripts/` and `tests/` (the pass is what found the dead console
  watcher above, and a screenshots fixture that had quietly stopped modelling two boot endpoints).

### Removed
- The `CODING_FEATURES` build arg: the app-server image always installs both coding CLIs, so a coding
  worker is turned on and off by nothing but its Settings switch. On an install built without them, the
  first rebuild after this pulls ~1 GB; every flip after that costs nothing.

## [v0.48.2-letta_0.34.67] - 2026-11-21

### Fixed
- **A finished drawing is the tool's card, not a message from you.** A draw that
  outlived its foreground window came back as a **You** bubble holding raw
  `<external-tool-result>` tags; it now renders as the tool's own card — the
  tool, whether it worked, how long it took, and the pictures with a full-size
  preview — and it answers to the Tasks switch. Old conversations read the same
  way, because the fix is in how the transcript is parsed. The tool's return also
  stops repeating instructions the model was already given.
- **A picture the agent points at from its own prose renders too.** A markdown
  image naming a file relative to the agent's own directory was a broken-image
  box — the app has no route into the workspace — and now resolves the way a
  relative file link already did, so the drawing shows where the model chose to
  show it.

## [v0.48.1-letta_0.34.67] - 2026-11-20

### Fixed
- Fix a long conversation opening with only its newest messages; the rest are now one tap away, and the transcript says what is loaded.
- Fix messages rendering out of order, or vanishing from the transcript, when two of them share an id.

## [v0.48.0-letta_0.34.67] - 2026-11-20

### Changed
- **letta-code 0.34.63 → 0.34.67** (four upstream releases). Coding workers got steadier: a slow Codex steer now reports **queued** instead of hanging, and a steer that collides with a just-finished turn starts a clean new turn instead of being lost. Skills behave: each conversation now keeps its skill list frozen until the next compaction, and a skill added or removed mid-conversation arrives as a small delta notice instead of rewriting the prompt under the agent. Task replies survive app-server reconnects, and a local install no longer sends the misleading "no MCP servers available" reminder to agents.

## [v0.47.0-letta_0.34.63] - 2026-11-20

### Added
- **Every agent can draw.** A new `generate_image` tool talks to any OpenAI-compatible image endpoint (`POST <url>/images/generations`) — a local server or a cloud API — pointed at from the new Settings → Image generation, which carries a test draw that runs exactly what an agent's call runs. Pictures appear as thumbnails in the chat (click for full size), the agent can look at its own drawing and iterate, and each one is saved under `generated/` in the workspace. Needs the `images` compose token.

### Changed
- The dev loop tells the truth about itself: a UI or smoke run refuses to score a container that is not the checkout it ran from, a red `lint`/`verify`/`check-docs` names the file that failed, `ui-check --section` and `screenshots --shot` re-run one part instead of the whole suite, and mockups, sign-in and the suite's scratch directories come from one shared harness.
- The playbook catches up with its own tools: mockups render through `scripts/mockup.ts`, the release stage is published by `flow release` with an authored PR body instead of a list of hand steps, a plan proves the feature is testable before approval, and the skills say how to prove a CLI bump in a throwaway image, format a re-recorded fixture, and recover a PR body GitHub refused to edit.

## [v0.46.2-letta_0.34.63] - 2026-11-19

### Fixed
- Fix an approval card that stayed on screen after its turn had ended, so nothing asks to approve a request that no longer exists.

## [v0.46.1-letta_0.34.63] - 2026-11-19

### Fixed
- A PR watch in Tasks reads as WatchPR with its number, a link to the PR or run, and how long it has been watching.

## [v0.46.0-letta_0.34.63] - 2026-11-18

### Added
- **Each agent can now choose what happens when it fills its context.** Agent → General gains a
  Compaction block: drop the oldest turns, or summarize them — in a separate summariser request,
  or inside the agent's own request, which needs no second summariser model and so closes a hole
  a llama.cpp install had. The sliding modes take a drop fraction (default 30% — at least that
  much of the window goes each compaction). The choice is read at every compaction, including
  the ones the context watchdog triggers.

## [v0.45.5-letta_0.34.63] - 2026-11-18

### Fixed
- **Google's sidecar runs newer.** workspace-mcp 2.1.0 → 2.5.0, four upstream releases. An existing
  Google connection survives it — the permission levels, the token file format and the sidecar's
  command line are unchanged across that range — and its tool list was re-recorded, which is what
  Settings → Google Workspace and the Gmail, Calendar, Tasks and Contacts tools are checked against.
  Through the general Google tools an agent can now relabel a whole Gmail thread at once, change one
  occurrence of a recurring event, page through a long message and sync contacts incrementally.
  Calendar sharing arrives upstream but is refused while an allowed-recipients list is set: the
  recipient guard does not model the sharing endpoint, so it fails closed rather than mailing someone
  off your list. The deploy rebuilds the Google sidecar image; `app-server` is untouched.

## [v0.45.4-letta_0.34.63] - 2026-11-17

### Changed
- **The playbook absorbed sixteen session reflections:** fold discipline, credential-safe probing,
  bump-word rules and render-size screenshot review are written rules now.

### Fixed
- **The coding CLIs run newer.** Codex 0.164.0 → 0.169.1 and Claude Code 2.1.310 → 2.1.327 — five
  and seventeen releases. letta-code drives each over its own protocol, so a worker run is the thing
  to re-check after the deploy. The app-server image is rebuilt, so the deploy recreates `app-server`.

## [v0.45.3-letta_0.34.63] - 2026-11-17

### Fixed
- **The agent runs a newer Letta Code.** 0.34.56 → 0.34.63, seven upstream releases, and three of
  them land on what a local model server was getting away with: a tool call the model writes badly is
  reported as an error instead of half-running; a model's sampling settings (temperature, maximum
  output) reach the server instead of being dropped on the way there; and a refused app-server
  connection no longer leaves a dead socket behind on every retry, which is what a cold boot with the
  model server still starting looks like. A long conversation can now be summarized by the model it is
  already talking to rather than dropping its oldest turns — that mode is there and stays off until
  someone asks for it.

## [v0.45.2-letta_0.34.56] - 2026-11-16

### Fixed
- **A looping agent no longer runs all night.** An agent that keeps calling tools had no ceiling, so a
  bad turn — especially one nobody is watching, like a cron at 3am — ran until the model stopped
  volunteering. An agent can now be given a **model call limit** in Agent → General: the turn stops
  after that many model calls, in chats, crons and Telegram alike, and ends with "Model call limit
  reached (n/N calls)". Empty means no limit, which is how every agent starts.

## [v0.45.1-letta_0.34.56] - 2026-11-16

### Added
- **The Memory pane can show memory as a link graph.** Memory files reference each other with
  `[[wiki links]]`, and nothing showed the shape of that: finding out whether the agent had
  anything about a person meant searching for their name. The Memory bar now toggles between the
  folder tree and a graph — one dot per linked file, a line for each link, a dot sized by how many
  links it carries and coloured by its folder with a legend to read it by. Tap a file to open it,
  drag to pan, pinch or scroll to zoom, and the bar says how much of memory is in the picture.
  Files with no links stay out of it until asked for, and then arrive as rings around the cluster,
  because a dot with nothing attached is noise; where there are no links yet the pane says so
  instead of drawing a blank box.

### Changed
- **The Memory tab opens as folders, not as one long list of paths.** An agent that has been working
  a while holds hundreds of memory files, listed flat with the whole path as the row, so finding one
  meant reading all of them. Memory now opens as the tree it is: folders you open, each showing how
  many files it holds, the files at the top still in view, and one box that filters names and folder
  paths at once and says how many matched. A file still opens the same editor with its history, and
  the bar counts `files · folders`, which is what they always were.

## [v0.45.0-letta_0.34.56] - 2026-11-13

### Changed
- **Signing out, or changing the password, now signs out every device — and upgrading signs you out
  once.** A session used to stay valid for its full thirty days whatever you did, so a cookie that had
  leaked could not be taken back. Open tabs on other devices disconnect straight away, and a tab left
  open no longer outlives its session.

### Fixed
- **A long answer no longer gets slower as it is written.** Every new word made the app re-read the
  whole message from the top, so a long reply stuttered more the longer it grew; now only the
  paragraph still being written is re-read. A finished message looks exactly as it did.
- **Long conversations scroll and stream more smoothly on desktop and Android.** Past about 150
  messages the browser stops drawing the ones that are off screen. Nothing is removed — search in page,
  selecting across messages and anything you expanded all still work — and iPhone, whose browser cannot
  do this without the text shifting as you scroll, keeps drawing everything as before.
- **The app no longer freezes for everyone while one slow thing happens.** Deleting a big folder,
  opening a large file tree, or checking a Remote Pi host that does not answer each stopped every
  open conversation's stream until it finished — up to fifteen seconds for the host check. They now
  run in the background.
- **Downloading a file is lighter and faster.** A download used to be read whole into memory twice and
  sent through the same connection every agent's replies travel on; it now streams straight from disk.
- **The app loads faster on a slow connection.** Scripts, styles and data are now sent compressed —
  the first open downloads roughly a third of what it did — and with several tabs open each streamed
  update is prepared once instead of once per tab.

### Security
- **Opening Files → History can no longer run a program an agent chose.** History reads a folder's git
  log inside the app's own container, and git obeyed that folder's settings — which an agent can write —
  so a prepared repository could start a script there, next to the sign-in secret and the Google
  connection. Git now ignores every such setting and runs without the privileges to read them, and a
  repository that points outside its own folder is shown as having no history.
- **A web app an agent serves can no longer act on Lettuce through your browser.** Agent apps live on
  other ports of the same address, which browsers treat as the same site, so a page there could send
  requests that carried your sign-in — change the password, add a tool server, open the live
  connection. Anything that changes something must now come from Lettuce's own page. The app also
  warns in its log when agent apps and Lettuce share a plain-http address, where the browser hands
  them your sign-in cookie outright; `docs/CONFIGURATION.md` says how to separate them.
- **Testing a provider no longer sends its saved key to a different address.** Leaving the key blank
  reuses the stored one only for the address it was saved with; change the address and you type the
  key again.
- **Guessing the password is slower and cannot lock you out of trying.** Only one guess is checked at
  a time, so a burst cannot get ahead of the pause, and sign-in has its own request allowance that
  other traffic cannot use up.
- **Smaller holes closed:** a Remote Pi host or user can no longer be read as a command-line option;
  with sign-in off, a shell inside the stack can no longer ask for the owner's session; a
  notification endpoint must be a public https address; a file from a Remote Pi run cannot inject
  response headers through its name; deleting a file re-checks its path at the last moment; and the
  app's own containers can no longer gain privileges after they start. Hono and the MCP SDK are
  updated past their published advisories.

## [v0.44.1-letta_0.34.56] - 2026-11-13

### Fixed
- **The Memory tab now lists every memory file, not just the first few.** An agent with a large memory
  showed a handful of blocks and the rest looked lost, though the files were always there.

## [v0.44.0-letta_0.34.56] - 2026-11-12

### Changed
- **Nine more open reflections folded into the dev playbook and the UI-verification skill**, the first of
  them a hole rather than a convenience: the playbook wants the release word given after the commits exist
  but only said so in prose, so it now sets the machine-readable knob that stops a plan-stage `yolo` from
  answering Release? — and the prose says what the knob does and does not cover, namely that a confirmed
  answer at the release checkpoint always stands. The rest: a CI watch that reports no checks has not
  watched anything, and a run stuck in its queue is re-triggered rather than polled; a stage worker's brief
  must state that compose lifecycle commands are never typed there, that the shared stack belongs to the
  driver, and that a guarded command stays out of a chain; a scratch browser script must live and run in
  the worktree, whichever import breaks first; and when the served build already matches the code but the
  browser shows the old one, the culprit is the browser's own cache, not the container.
- **The mock-render recipe now carries what it takes to render the truth**: the headless-shell flags that
  make fine-pointer and hover styling apply (without them a desktop shot silently loses those rules while
  looking plausible), a required check that the stylesheet link actually resolved, mock files kept in the
  plan folder where the relative depth is known, and which surfaces the app hides at which width — the
  agent rail on a phone, the header face on a desktop.
- **The README wears its logo and shows today's app.** The pixel lettuce sits above the title; the screenshots are regenerated — desktop chat, phone chat, Settings, two agents wearing glyphs instead of initials — and the stale tasks shot is gone; `docs/CONFIGURATION.md` now documents what `docker/compose.yml` actually sets on the app-server, from the model-server timeout (prefill headroom, not a generation limit) and the stream-stall timers to why the filesystem sandbox is off and which variables are Compose's own wiring. The three Remote Pi plan docs shipped with v0.7.0 and are deleted: by now they described behaviour that has since changed, and the six comments that cited them state the finding instead. The generator behind the images — `bun run screenshots` — works again: the header's Runs chip asks `/api/pi/runs` at boot, the mock answered `{}`, and that `{}` took the whole page down, so every shot came back as a timeout; the fixture answers it now, reads like a used install, prints what the page complained about when a capture fails, and takes its upstream version from `VERSION` so it cannot drift.
- **The agent runs a newer Letta Code.** 0.34.38 → 0.34.56, eighteen upstream releases. What shows: a long conversation whose summary cannot fit is now reported instead of looping, and nothing reaches for a cloud summariser model a local server cannot serve; stopping a coding worker waits for the real confirmation and stops the worker's own session; a subagent can now be launched naming its runner (a Letta agent, Codex or Claude) and by default inherits the conversation it was spawned from.
- **An agent can steer a coding worker it dispatched.** The follow-up call behind "give that Codex run another instruction" answered "requires a Cloud backend" and gave up; on this stack it now delivers, so a worker can be redirected mid-run and given a second task after finishing.

### Fixed
- **A file path is now permission-checked for the file it will actually open.** A tool call naming `~/…` or a relative path used to be judged on the literal string, so a prompt for a path that resolves outside the permitted place could go unasked.

## [v0.43.0-letta_0.34.38] - 2026-11-11

### Changed
- **The composer on desktop now reads like an input field.** The message box used to be a textarea with a toolbar bolted under it: a strip of buttons across the whole width, costing a line of height while most of that width sat empty. The box is now a single bordered line — your text, with the send/stop button (a rounded square with a soft drop shadow) riding at its inner right, staying at the bottom edge as the box grows — and the per-conversation switches (attach, transcript filters, permission mode, JSON output, model) dropped below it into a plain compact row: tools on the left, the model on the right. The phone keeps the box it has: the same controls stay inside it, sized for thumbs.

## [v0.42.5-letta_0.34.38] - 2026-11-11

### Fixed
- **Every agent now wears the same face at the same size, everywhere you look for it.** The rail that lists your agents drew each face smaller than every other place that shows the same agent — 22px against 28px folded up and 32px in the switcher — so a photo or an emoji face lost all its detail in exactly the column you scan to pick one, and a plain letter was a speck. One size now, 28px, across the rail in both states, the band above the conversation, the phone's header, the switcher and the avatar picker's preview of what a header will show; only the picker's big preview stays larger, since its job is judging a face rather than marking one. Agent rows grew 2px so the face has air, and the rail folds to its old roomy strip exactly as before.
- **A pinned agent says so with a pushpin you can read.** The gold mark on the corner of its face was a 10px outline sitting on a coloured disc, which read as a smudge; it is a filled 16px pushpin now. Wherever the pin is a button or a mark on the page's own background — the rail's fold control, the switcher's marker beside a pinned name, the pin verb in an agent's menu — it stays an outline like every other icon.

## [v0.42.4-letta_0.34.38] - 2026-11-11

### Changed
- **Nine open reflections folded into the dev playbook**, two of them into a single rule: a mid-flow recheck runs on the shared stack (a second stack cannot coexist — the published port range proves it) and by hand is always scoped, the only unscoped deploy being the one that asks before replacing; a failed deploy can leave the stack up but serving the old build, so the served build is proven before re-running; a `yolo` now expires at the release gate and the tag push always takes its own yes; the sign-in password is never printed or typed into argv, and an ad-hoc signed-in call has a written recipe; a patch plan that stands in for upstream behaviour must name the upstream path it short-circuits; a new *skill* settles dev-harness vs shipped before the flow starts; folds rewrite literal addresses before committing; and an unversioned flow still writes its changelog line, with no gate to catch a missing one.

### Fixed
- **The nightly live check no longer dies installing a browser it never uses.** A runner that lost
  DNS mid-install reddened the check before the stack was even started; the browser is now fetched
  only when the UI check is on, and a run that fails before the stack boots reports once, not three
  times.

## [v0.42.3-letta_0.34.38] - 2026-11-10

### Added
- **Your agent now knows how to hand work to the Remote Pi worker.** It ships as a global skill (Settings → Global skills), so every agent gets it: what kind of job belongs on that other machine, how to write an instruction for a worker that sees none of the conversation, that a dispatched job ends the agent's turn and reports back on its own instead of being polled, what each way a run can end actually means (a detached run may have edited files in the moment before it died; a failed one now carries a reason), and why "stop the run" and "stop watching the run" are different actions with different consequences. Before this, every session worked those rules out from scratch, and a few told the user a run was stopped when it was only unwatched.

## [v0.42.2-letta_0.34.38] - 2026-11-10

### Fixed
- **Stopping a Remote Pi run stops the run.** `pi_stop` closed only the BFF's view of it while saying the remote kept working — it did not: a detached pi dies at its next write to a stream nobody is reading, which is seconds into any real task, so the button offered a detach that never happened and left everyone guessing. Stop now ends the run on the worker. Watching without stopping is still there — `detach` in the tool, **Stop watching** on the card — and both now say plainly that the run ends shortly after anyway.
- **A crashed Remote Pi run reads as a crash.** A pi that died mid-task — out of memory, killed by the kernel, an unhandled error — came back as `detached` with no reason at all, so the agent reading it blamed the network and usually retried the whole job. The runner now carries the remote exit code (a run killed by a signal reports `pi exited 137` with the last words from its own stderr), the conversation that dispatched it is told, and only a connection that genuinely dropped is still called `detached` — and says that is what it is.
- **A quiet Remote Pi run is not called a hung one.** Its status used to assert "ssh still alive" without checking and read as a hint to stop watching. It now says whether this BFF still holds the stream, asks the worker what that process is doing when it can, and states that a silent stream while the model generates or one long tool runs is normal.
- **Remote Pi runs appear in the BFF log.** Every run now logs its dispatch (worker, working directory, prompt length, how it was started) and its outcome with the same reason the run reports, so "did it even start?" is answerable from the log.

## [v0.42.1-letta_0.34.38] - 2026-11-10

### Fixed
- **Reopening a conversation is instant again.** Once a conversation is running, the BFF answers the re-open itself from the live state it has been routing anyway — processing, the queue, running subagents — instead of asking the app-server to replay everything, which on a slow disk took seconds and stopped every other conversation while it ran. Anything the BFF cannot be sure of still goes to the app-server: a different working directory, an approval waiting to be clicked, a turn that has just ended, or a minute of silence on a turn that claimed to be running.

## [v0.42.0-letta_0.34.38] - 2026-11-10

### Added
- **The BFF can now drive an app-server on another machine.** Point `LETTA_APP_SERVER_URL` at it and set `LETTA_APP_SERVER_TOKEN` to the contents of the token file it was started with (`--ws-auth capability-token`); without the token the handshake is refused, and the BFF now says so at boot instead of leaving the app quietly stuck at "App-server offline". A remote app-server is a reduced one whatever the token says — the agent tools that call back into the BFF, the search and Google sidecars, the agent workspaces and the coding-worker CLIs all live in this stack — and `docs/CONFIGURATION.md` ("Remote app-server") lists what is missing and why.

### Fixed
- **A restart no longer freezes the app for minutes.** The BFF now catches up with conversations one at a time instead of eight at once, so opening a conversation or running a tool while it catches up stops waiting.
- **Opening a conversation shows its messages at once.** The transcript no longer waits for the runtime to answer first, which on a slow disk meant seconds of a blank conversation every time you opened one.

## [v0.41.1-letta_0.34.38] - 2026-11-10

### Changed
- **The Runs tab lists remote-pi sessions, not runs.** One row per session, led by its newest run with `session … · N runs` beside it; inside a session, the dropdown lands on the start of the run you pick.

### Fixed
- **The remote-pi session pane reads at conversation width again.** A width cap stacked on the conversation's own measure rule collapsed the text column to a few hundred pixels on a wide pane.

## [v0.41.0-letta_0.34.38] - 2026-11-09

### Added
- **Hover a rail agent and its ⋯ appears.** The same menu right-click gives you — Edit, Pin, Archive, Delete — at the row's right end; the folded strip keeps right-click alone.

### Changed
- **The phone bar is the whole navigation.** Chat · Files · Tasks · Runs · Agent · Settings sit side by side, and the agent's own pane is a slot among them with Settings last, where the rail ends too.
- **Chat answers twice.** While the chat is what you are reading, tapping Chat opens the conversation list and tapping it again puts it away; from any other pane it simply opens the chat.
- **Runs has a bar slot where a worker is deployed**, and it wears the running count that used to hide inside a sheet; the bar is five slots where no worker runs.
- **Tools is a section of the Agent tab now**, the sixth chip beside General, Secrets, Reflection, Skills and Memory — the same per-agent narrowing, one press closer to the agent it belongs to.
- **The Tools section repeats itself less.** One control per family instead of two for the same decision, one line saying what it narrows, and no reload verb.

### Removed
- **The phone's More sheet.** Every pane it opened has a slot of its own now.

## [v0.40.1-letta_0.34.38] - 2026-11-09

### Fixed
- **The visual suite now fails when the page says something is wrong.** A component that re-set its own state on every paint shipped with every check green: a clipped tab bar and an off-screen sheet are things the suite can see, a render loop is not, and the only thing that said so — a browser console error — landed where nobody was reading. Every page the suite opens is watched now, so an uncaught exception or an unexpected console error fails the run, counted per page and reported with where it came from; the forgiven lines are only the harness's own noise (an icon or manifest that cannot load, a service worker a local stack cannot register, a socket closing on teardown, a layout observer, an aborted request) and one request a section breaks on purpose by name. What it still cannot see is a loop that stays silent — that needs a render budget probe, not a listener. Two smaller things from the same sweep: the agent-avatar assertion now says which field it landed on instead of timing out thirty seconds later, and five folds landed in the dev-flow playbook (prove a model exists before driving a turn; the local test password is asked once and always exported from its gitignored file, including into a stage worker's brief; scratch browser scripts live in the worktree; the release tail runs from `main` before the closing gate; feature-gated assertions read the running stack's feature flags).
- **The visual suite runs to the end of itself on a small stack.** A stack with one model left the model sheet waiting for a second row that does not exist, and the open sheet swallowed every click that followed, so two assertions failed and the rest of the suite never ran; a section that asks for a request that must fail (testing an endpoint that is not there, and reading the toast back) was counted against the app by the new console gate. Both are handled now — the first says what it owes instead of blocking the run, the second forgives that one request — and a failed load names its URL, which is how the second was found.

## [v0.40.0-letta_0.34.38] - 2026-11-09

### Added
- **The transcript filters down to what you came to read.** The composer's funnel keeps its five groups and gains a collapsed **Details** section: **Thinking** hides reasoning wherever it sits, on its own or inside a run; **Tool runs** hides the steps folded inside a run and leaves the question you still owe an answer; **Channel messages** hides what the agent posted to Telegram, since that is content, not step noise. Untick a group and its switches dim and ride along — tick the group back and they are exactly as you left them. The whole filter is remembered on the device, so a reload keeps a transcript as plain as you left it, and the funnel's badge counts the switches that are off.

### Fixed
- **A turn with nothing left to fold no longer draws an empty fold.** Hiding every step of a turn used to leave a line headed "0 steps"; what remains of such a turn is the agent's own text, and it reads as messages now.

## [v0.39.0-letta_0.34.38] - 2026-11-09

### Added
- **One sheet gives an agent its face.** Agent → General → **Avatar** opens a single picker with the colour, the glyph and the upload in it, and the face previewed twice — at the picker's size and at the 22px it will actually be drawn in the conversation header. The New agent form offers the same sheet, so a new agent can wear its face from the first message.
- **144 searchable glyphs.** Typing `fox` surfaces 🦊 🐈 🐺, `mail` surfaces ✉️ 📬 📮; six category chips browse the whole library, a **Recent** row puts what you last picked first, and typing any emoji into the box works too. The colour, the search and the grid all stay open while you compare — a pick stages and shows itself in the preview, `Done` is what closes.
- **Upload a face.** A png, jpeg or webp is cropped to a square and shrunk in the browser, so a 4000px photo becomes a 128px face; a png or webp keeps its transparency and wears the chosen colour behind it instead of a white box. Faces are shared — upload once and every agent can wear it — and the picker shows who is wearing one before you delete it.

### Changed
- **The colour belongs to the face, not the form.** The tint row left Agent → General for the sheet, where it sits above both tabs and applies to whichever kind of face you picked; `Auto` gives the agent back the colour its id hashes to.
- **An agent whose face cannot be drawn wears its letter.** An empty circle used to be what a lost upload looked like; now the initial or glyph it would have worn is kept behind the picture and drawn when the picture cannot be fetched.

## [v0.38.0-letta_0.34.38] - 2026-11-09

### Changed
- **The folded rail is led by the faces.** Unpin the rail to its glyph strip and each agent's face grows to 28px while the pane icons drop to 24px — before, the Chat and Files marks wore bigger than the agents themselves.
- **A pinned agent wears a pushpin.** The rail now draws the same gold pushpin the switcher's rows use at the face's top-right corner, in place of the tiny gold dot, and keeps it crisp on every tint.

## [v0.37.1-letta_0.34.38] - 2026-11-08

### Fixed
- **Sending to an idle chat no longer flickers a queue.** The Steer pill and queue chip that flashed for a moment under a fresh message are gone: the strip now appears only when a queue really waits behind a running turn, and a message moving into it swaps places with its bubble in one paint.

## [v0.37.0-letta_0.34.38] - 2026-11-08

### Changed
- **A remote pi run opens as a session, not a popup.** Clicking a run — its card in a conversation, its row in the Runs list, or a completion push's link — opens the whole pi conversation in the pane: every run you asked of that session in one transcript, in the conversation's own rows on a tinted surface, with a dropdown that jumps between runs and lands on what each one last said. Closing it gives back the screen you opened it from — a conversation keeps its draft, the Runs list keeps its place.
- **A remote run reports itself, so nothing waits.** `pi_wait` is out of the tool menu: every terminal state — finished, failed, cancelled, or detached — now posts its own line into the conversation that dispatched it, including the two that used to be silent. A clean exit counts as finished even when pi never sent its idle signal, and a detached run says so plainly: capture stopped, the remote pi may still be working, `pi_send` resumes its session. That is what was putting sleep-and-poll loops in your chats.

## [v0.36.0-letta_0.34.38] - 2026-11-08

### Added
- **Remote Pi runs the program you name.** Settings → Remote Pi gained a **Command** — the remote program with its fixed arguments, `pi-bolt` or `/srv/pi/bin/pi --thinking high` — instead of the hard-coded `pi`, and **Tools → Remote Pi** carries the same field per agent, empty meaning "use the global one". Checking the host asks that command too, so a host that calls the program something else stops being reported as "`pi` is not on the PATH", and the answer now names the program you configured. The run adds its own flags (`--mode json --approve …`) after yours, so a typo in this field cannot turn a run into something Lettuce cannot read.

## [v0.35.0-letta_0.34.38] - 2026-11-06

### Added
- **Files can delete.** Every row carries a trash now, file or folder, and one confirm prints the full path and says plainly that there is no trash to restore from. An agent's own directory refuses — clear its contents instead.

### Changed
- **Escape closes the open pane**, the same step the corner ✕ and a phone's Back already took — with a keyboard on any width, not just the desktop one. The thing closest to you still answers first: a sheet, the agent switcher or a ⋯ menu takes the press and the pane stays.
- **Chat no longer lifts the conversation panel on its way past.** Arriving at Chat from Files or any other pane leaves a hidden panel hidden; the Chat button is the only thing that toggles it, and it still toggles when you press it while already in Chat.
- **The desktop band wears the agent's face**, inside the same click that shows or hides the conversation list, and **Settings no longer shows an agent name over it** — what every agent shares shouldn't be wearing one agent's name.
- **The composer types at 14px on desktop.** It was 16px everywhere so iOS would not zoom on focus, and that only matters under a finger.

## [v0.34.1-letta_0.34.38] - 2026-11-05

### Fixed
- CI and the shipped image can no longer disagree about which bun minor runs the tests, and a UI assertion
  whose CSS class was deleted now fails at the commit that deleted it instead of passing forever.

## [v0.34.0-letta_0.34.38] - 2026-11-05

### Changed
- **The main rail folds away.** AGENTS moved to the top of the rail and its row carries the pin in its right corner: unpinned, the rail folds to a 56px strip of 28px glyphs and the transcript takes the width; the choice is remembered per device, and the Settings rail never folds — a list of words needs a column that can hold one.
- **The conversation drawer's pin moved to its head row and sits on the rail pin's exact metrics** — same corner, same line, one control language for both columns.
- **⋯ and right-click menus speak the rail's compact scale at the mouse** (30px rows, 12.5px words); touch devices keep fingertip rows.
- **Settings is a slot of its own in the phone's bottom bar** — Chat · Files · Tasks · Tools · Settings · More — and More now holds only this agent's Agent and Runs rows.
- **The phone's Back closes the open pane.** With Files, Tasks, Settings or any secondary pane up, Back steps back to Chat instead of leaving the app; a sheet or menu opened over a pane still closes first.

## [v0.33.0-letta_0.34.38] - 2026-11-05

### Added
- **A message the agent sent you on Telegram now appears in the conversation, with its delivery.** A send was one line inside a collapsed run (`MessageChannel · Message sent to telegram (message_id: 13)`), so the digest a cron posted at 7am left no trace in the very transcript that holds it, and the agent's closing `Sent.` was a claim rather than a fact. A sent message gets a card of its own under the run now: destination, time, the text itself, a check when the channel took it and a warning when it refused — and nothing at all while the send is still out, because no answer is not a success. It is styled as the agent's own message instead of a tool panel (`✈ Telegram · 10:42 AM · ✓`), because that is what you read it as.

### Changed
- **The transcript takes the colour of the agent you are talking to.** The answer rail, the name in a turn header and the agent's narration rendered in one default tint whatever the agent's configured colour was, so five agents with five colours still produced one transcript — only the rail's face and the top bar knew who you were talking to. They follow the selected agent's colour now, and the channel-send card takes it too.
- The agent-facing playbook and skills now say the things that cost a session to learn: prove the stack is
  up before asking for a human check, report a failed dev deploy as the outage it is, treat mockup sizes as
  provisional, and re-ask for release authorization at the tag.

## [v0.32.1-letta_0.34.38] - 2026-11-05

### Fixed
- A reboot no longer leaves the app dead: the BFF quit when it started before the app-server was
  listening, and nothing brought it back.

## [v0.32.0-letta_0.34.38] - 2026-11-05

### Added
- **Settings → Telegram.** Connect a BotFather bot without any container steps: a switch to turn it off, a write-only token, who may DM, and a list of chats whose pairing codes you approve to a chosen agent and conversation.
- A paired Telegram chat is told its outcome: the bot messages that chat which agent and conversation it now drives.

### Changed
- The Telegram gateway watches its bot's settings and restarts itself when they change, and installs its own runtime — the `docker exec` pairing steps are gone.

## [v0.31.0-letta_0.34.38] - 2026-11-04

### Changed
- **The rail is the agent list, and the conversation list became a drawer that starts closed.** The rail was a 56-pixel strip of icon-only squares, and because a square cannot hold a word the agents' names lived in a second copy of the same list inside the conversation panel — the same agents twice, in two shapes, with a shared height, a shared scroll and a shared hover to pass for one control. It is a 184-pixel column of 30-pixel rows now: glyph then word for the panes, a face then the name under an `AGENTS` word for each agent, `＋ New agent` at the end of that list, and a foot cell of its own. What is left for the panel to carry is conversations, so it carries those: it says whose list it is at its head, it comes as a **peek** floating over the transcript when you ask for it, and it goes away when you choose a conversation or press anywhere else. **Pin** makes it a standing column again; it used to be pinned by default, and now the transcript gets the width unless you ask. Opening it and pressing the same thing again puts it away, and a pinned drawer gives up its pin in the same click.
- **Settings is a pane now, not a dialog over everything, and its door is a row of the rail.** Opening Settings replaces the rail's pane list with the sections and a `Back` cell at the head, so the app has one navigation column again; on a phone the sections stay the wrapping chips above the section, and Settings was and is the More sheet's row there. The desktop door is the rail's foot cell — **⚙ Settings** — because the column that names the panes should name this one too, and it is where you would look for it: the top bar keeps no Settings glyph at all, which is also what the connection light is for. A `?settings=google` link still lands on that section, and since it is a pane like the others, a phone's Back leaves it the way it leaves Files — Escape is no longer special. While Settings is the open pane, its own column's foot cell says **Conversations**, which is what it has always opened.
- **The connection light is back in the top bar, and clicking it shows what is answering.** A passive dot is a status you have to trust: it said "Live" in a colour nobody could name and answered no click. Now the dot is there at every width (with its words where there is room for them) and the whole thing opens the **Responding now** list: every conversation with a turn in progress, across agents, each row jumping straight to that conversation. While turns are running the `N responding` slot takes the light's place rather than sitting beside it, so one corner shows one status, the busier of the two.
- **Every pane but Chat carries a close ✕ in the window's top-right corner**, and the band names the pane you are looking at. Before, a secondary pane left the title reading "Lettuce" over a screen of MCP servers, and the only way out was finding the right word in the rail.
- **Toasts arrive at the top**, under the band's line. They used to land bottom-right, which on a phone is the composer's Send button — and they announce exactly the kind of thing (a reply came while you were away) that shows up while a message is being written.
- Sharpened the flow rules an agent follows: a green live-CI run no longer counts as a `ui-check`
  pass, redesign rounds re-prove layout and re-sweep stale claims about what they changed, and the
  pre-release review step names the verb that exists.

### Fixed
- **A slow load no longer looks like an empty one in Settings either.** The providers list kept the old habit the conversation list was fixed of: while the registry was still on its way the pane said "Loading providers…" and, in the same frame, **"No providers yet — an agent has no model to answer with until you add one"**, so a fetch that takes a second or two read as lost configuration. The empty state now waits for the load.

## [v0.30.0-letta_0.34.38] - 2026-11-03

### Changed
- **The status dot and favicon now watch the app-server.** It read "Live" with a green dot even while the app-server itself was down, because it only ever watched the browser's own connection. It now says **App-server offline**, then **Connecting to app-server…**, and finds its way back to Live by itself when the server returns — no reload, no stale green dot.
- **"App-server is offline — retrying automatically."** The row that sat there reading "App-server is not connected" after an outage, until a manual reload, now really does recover: the sidebar, the switcher's conversation list, and a conversation whose load failed all retry themselves when the app-server returns.
- **A slow load no longer looks like an empty one.** A conversation list still arriving said "No conversations" and a transcript being fetched said "No messages yet"; they now say **Loading conversations…** and **Loading conversation…** while they wait. A just-created conversation, which is empty by definition, still opens straight to "No messages yet".

## [v0.29.0-letta_0.34.38] - 2026-11-03

### Added
- **Open a running subagent's event log.** A Running now row in Tasks, and the **live transcript** link on a Task line in chat, open live: a plain subagent shows its task, its own tool calls and outputs, and its narration with clocks; a Codex or Claude worker opens its run page, which follows along while it runs. The link only appears when the worker's run is unambiguous — when several workers of a kind run at once the row shows no link rather than a guessed one, and the Runs tab lists them all.

### Fixed
- **Expanded tool output is full width again.** Since the navigation-rail restyle every expanded tool call in a transcript rendered as a 74-pixel column — one word per line.

## [v0.28.0-letta_0.34.38] - 2026-11-03

### Added
- **Runs per agent.** The Runs tab shows the open agent's Codex, Claude and remote-pi runs — a run belongs to whoever's workspace it ran in — and **show all** at its top right widens it to every agent on the machine, counting what it hides.

## [v0.27.1-letta_0.34.38] - 2026-11-02

### Fixed
- **The app-server is letta-code 0.34.38, from 0.34.21.** What that buys you: a resumed Codex or Claude run starts with the same environment it launched with instead of a different one, a Claude session stays killable while its background tasks are still running, and a subagent that stopped being steerable the moment its task row aged out can be steered again.
- **Local models now get the settings you set.** Temperature and verbosity were dropped on the way to an OpenAI-family endpoint, so a tuned model was not actually tuned; a request to compact history is also now labelled as one, which lets an endpoint treat it differently.
- **A folder whose name merely starts like your workspace is no longer inside it.** `…/project2` used to pass the allowed-directory check for a workspace at `…/project`; the comparison now walks whole path segments. Setting an environment variable in front of a command needs approval like the command does.

## [v0.27.0-letta_0.34.21] - 2026-11-02

### Changed
- **The desktop rail and the conversation panel are one grid now.** The rail is faces-only: the named panes and Settings up top, and below them a compact column of agent faces riding the foot, beside the conversation panel's new foot block of agent names — resting on or selecting an agent lights its face and its name as one row across the seam between the two columns. The panel grew that names-only agent list with a fixed **＋ New agent**, and the rail grew a fixed ☰ cell that opens the panel with the full agent list.
- **The header's agent name is the panel's show/hide verb.** The dropdown caret is gone — the name itself hides the conversation panel (giving up its pin in the same click if it was pinned) and shows it again.

## [v0.26.0-letta_0.34.21] - 2026-10-30

### Added
- **Filter the model list by name.** Once more than ten models are served (an OpenRouter connection lists hundreds), the **Model** sheet, in the chat and in an agent's settings, opens with a **Filter models by name…** box that stays in view as the list scrolls. Every word you type has to match, in any order, so `opus 4.5` finds *Anthropic: Claude Opus 4.5*.
- **See the cron jobs agents set up in Tasks.** Each shows its schedule and command, read-only; "Ask agent to change" starts the request in chat.
- **Allowed recipients for Gmail and Calendar.** Settings → Google Workspace takes a list of addresses and `@domain`s; when it is set, agents can send mail and calendar invitations only to those. The Google sidecar enforces it on the requests it sends to Google, so an agent cannot get around it by calling the sidecar directly, and reply-all, forwards, filters and attendee notifications are checked too. `calendar_event` gains `notify_attendees` for changing an event without emailing everyone on it.

## [v0.25.0-letta_0.34.21] - 2026-10-30

### Changed
- **OpenRouter, Together AI, Fireworks, Hugging Face, NVIDIA NIM, Vercel AI Gateway, Baseten and Groq serve their models.** They name models `vendor/model`, which a provider you name cannot carry, so an OpenRouter provider saved fine and then served nothing. **Add provider** now connects these hosts through the app-server as `openrouter/<vendor>/<model>`, one connection per host, with an optional base URL and a picker of which models to show, read as **Models (N of M)** on the row.

### Fixed
- **Editing a hosted provider no longer asks for the key again.** Leaving the API key blank on **Edit** failed with "needs an API key", although the field said a blank key keeps the stored one; it now does.
- **No more "an endpoint returned a different set of models" warning.** Settings → Providers & models compared each model list with the one before and blamed a load-balanced `/models` whenever they differed, so connecting, disconnecting or picking models raised it too, and it said nothing you could act on. The warning is gone.
- **A provider the app-server refuses says so.** A save that the app-server would not load used to close the sheet as if it had worked; the sheet now stays open on the reason, and the provider's row carries it too. One refused provider no longer takes every provider listed after it down with it, and Settings → Web search's error line, which read letta-code's report in the wrong shape and stayed empty, now shows the web tools' load errors.
- **Test no longer pre-ticks models that cannot be saved.** OpenRouter's `~…-latest` aliases, and any id with a `/`, are left out of the list with a count of what was skipped, instead of failing the save with "is not a model id".

## [v0.24.0-letta_0.34.21] - 2026-10-29

### Added
- **Give an agent a face.** Each agent can carry a glyph of its own — picked from a grid of common emoji or typed in, one character or two — and a colour of your choosing, both in **Agent → General**. It shows everywhere that agent appears: the rail, the switcher, the conversation panel's head and the header's corner. An agent you leave alone keeps the initial and hashed colour it always had, and the switcher draws that face round like every other surface now.

## [v0.23.1-letta_0.34.21] - 2026-10-29

### Fixed
- **Custom headers per provider.** An endpoint behind Cloudflare Access or a corporate proxy can be a provider now: declare each extra request header once in the provider form and it is sent with every call to that endpoint, model probe included.

## [v0.23.0-letta_0.34.21] - 2026-10-28

### Changed
- **Desktop navigation is a rail plus a conversation panel.** Agents and panes live in a narrow
  rail on the left; conversations sit beside it, pinned as a column or peeking on demand.
- **Rest on an agent's face to see its conversations** in that same panel, and pick one to
  switch — a hover no longer costs you the conversation you were reading.
- **Picking another agent keeps the tab you were on** — Files stays Files, with the new agent's
  files — and the agent names are spelled out under their faces.
- **A phone's bar is five slots, and the open agent's face moved to the header**, where it names
  the agent and opens the switcher.

### Removed
- **The top tab strip and the slide-out agent drawer.** The rail answers "which agent" and
  "which section" in one column; the phone bar does it at the bottom.

### Fixed
- **The remote-Pi status card stops going red on a loaded CI runner.** The card's test read the run record a fixed moment after the line that owed a flush, so on a busy runner it saw the previous flush and failed with `Expected: >= 3, Received: 1` — green on a re-run, red again later. It waits for the runner's own write confirmation now, and a deliberately slow test disk keeps a fixed-timer wait from creeping back. A change to tests or fixtures alone no longer owes a changelog entry of its own.

## [v0.22.0-letta_0.34.21] - 2026-10-26

### Added
- **Tools an agent installs survive updates and restarts.** `npm install -g`, `go install`, `uv tool install` and checked binary downloads land in a new `tools/` folder under the state directory, and plain cron jobs an agent sets up come back after a recreate too. Agents also pick the right scheduler for a job: an "every day at 7" schedule no longer shifts an hour with daylight saving time, and a cron script can wake the agent only when it finds something. Tools installed before this release need reinstalling once.

## [v0.21.2-letta_0.34.21] - 2026-10-26

### Fixed
- **The browser tab names the open agent.** With a chat open with Alfred the tab reads "Alfred | Lettuce", so a row of tabs — or a backgrounded one on a phone — says which agent it belongs to.

## [v0.21.1-letta_0.34.21] - 2026-10-26

### Fixed
- cloudflared 2026.10.1 → 2026.10.4 — Cloudflare asks every tunnel to run 2026.10.2 or later. The tunnel container only. Recreating it drops the tunnel for a few seconds, so the app is briefly unreachable while everything else keeps running.

## [v0.21.0-letta_0.34.21] - 2026-10-24

### Changed
- **The desktop app is denser, the phone is not.** Rows, tabs, menus and the composer take a compact desktop scale and message panels are rails instead of filled panels; a touch screen gets the 44px targets back and two lines of composer, while the desktop keeps one.
- **Archive a conversation from its row.** On desktop the row you point at grows a one-click Archive (the undo is one more click) and archived rows come back behind a centred "Show archived (n)" link instead of a checkbox; a phone keeps the ⋯ menu as the only route.
- **An agent's model is picked in the model sheet.** Agent → General opens the same provider-grouped sheet the conversation uses rather than a native dropdown, the pick is staged and saved with the agent instead of applied on tap, and the Model sheet's toolset list sits behind a header naming the toolset in force.

### Fixed
- **The release gates say what actually happens.** The release stage now states plainly that a versioned release's tag bump recreates `app-server` (so every in-flight turn dies, no drain) and to use `--no-deps` when a turn matters; it names the one command pair that makes `deploy-check` green on a build-locally machine after a release cut in a worktree; and when the stack signs in with a password, an agent that cannot run `smoke` or `ui-check` records what it probed in the container instead, and says out loud that a human pass is still owed.

### Fixed
- **A flow starts from a current `main`.** The playbook now checks both directions before `flow approve`: local commits ahead of `origin/main`, and — the one nothing caught — a local `main` *behind* it. The worktree's branch is cut from local `main`'s tip, so a stale one put a whole feature, its diff and every check it ran, on an old base, and the cost only showed up at pre-release as a merge plus a full CI re-run.

### Security
- **The secret scanner is a gate now.** CI's gitleaks job was advisory, so a commit carrying a live session secret could merge under a green `ci` — which is exactly what happened on this history. It is part of the required check now, and the one committed fake (the fixed string the config unit tests use to clear the minimum secret length) is allowlisted by value rather than by file, so a real secret pasted into that test tomorrow still stops the merge.

## [v0.20.2-letta_0.34.21] - 2026-10-24

### Fixed
- **Stopping a turn stops the work it started.** A `web_search`, a page fetch or a Google call that was still running when you hit Stop used to run to its end for a result nobody wanted — up to 15 seconds of search or a minute of page reading, with the sidecar still doing it. A cancelled turn now cancels the call underneath it and answers `cancelled` instead of blaming a service that is fine.
- **The agent runs a newer Letta Code.** 0.34.16 → 0.34.21, seven releases of upstream fixes, the one that shows being a tool that stops replying no longer holds the whole turn hostage. Also: the connection keepalive now tracks each socket on its own, a coding worker inherits a pointer to the agent that dispatched it, and Codex (0.164.0), Claude Code (2.1.310) and SearXNG moved with it.
- **A bundled skill that needs Letta Cloud stays hidden.** Music generation is now hidden from local agents like image and speech generation already were, and the memory-palace skill upstream deleted is no longer on our hidden list — an agent's own copy of it is listed again, as it should be.

- **`bun run check-pin-upstream` tells you how far behind you are** without anyone sweeping four registries by hand, and what a bump costs (Google's recorded tool list, a worker re-check). For Letta Code it reports the newest release with a Docker image, which is not the newest npm one — those two disagree most weeks.

## [v0.20.1-letta_0.34.16] - 2026-10-21

### Changed
- **The release checklist builds the bundle before it checks it.** After a release cut in a worktree, `deploy-check` compared the running container against this host's stale `web/dist` and only named `build:bff`, which fixes the image and never the host's copy — the checklist runs `bun run build` first now, and says what to record when a merge ships nothing an image carries.
- **A look at the running stack never touches your data.** The playbook now forbids a session from moving anything under the state directory or the sign-in store, from claiming an instance it was not handed, and from leaving anything durable in a container path — a recreate deletes it, and one session's screenshot routine cost an operator their password.
- **The playbook says what a guard rule cannot guard.** `protect` names a path and its subtree, never a glob, so a `docker/.env.bak-*` left beside the protected `.env` was never inside its reach — flip a variable in place and let `.gitignore`'s `.env.*` be what stops a secret backup from being committed.

### Fixed
- **A proxy on your own machine can no longer let a web page use the agent's tools.** The BFF trusted anything arriving from loopback on its internal tool endpoints, and a reverse proxy on the same host makes every browser request look like that — a forged cross-origin request could have run `pi_exec` on a remote worker or acted as you in Gmail without signing in. A call that names a browser origin is now refused as if the endpoint did not exist, and the agent's own tools answer exactly as before.
- **Coming back after an app-server restart stops being deaf.** The BFF re-subscribed to conversations one at a time, so a long-lived install spent minutes on it — and a cron or Telegram turn finishing in that window produced no notification at all, because nothing was listening for its conversation. It is eight at a time now.
- **Several large downloads at once stop risking the whole app.** Four concurrent 25 MB workspace downloads could hold about 240 MB in the one process whose death stops every running turn without warning; the cap is two now, the same ceiling uploads already used, and a third file simply waits.
- **A remote-pi follow-up stopped re-reading history.** Finding which worker made a session consulted an index instead of parsing every stored run record on every dispatch, and a run card's "bytes captured" now counts bytes rather than characters.
- **Opening a conversation no longer writes to the agent's folder.** The marker file that makes a workspace exist is created once per agent per page load, not on every conversation switch.
- **A route can no longer be added outside the sign-in gate.** The session check covers only routes registered after it, so an endpoint added above it would answer anonymous visitors; a build check now fails the branch when that happens, and reads its list of deliberately-public paths out of the same file.

## [v0.20.0-letta_0.34.16] - 2026-10-21

### Added
- **A password you choose in the browser.** A fresh instance asks you to pick one (ten characters or more) and signs you in from the same page — nothing is generated into a log and nothing goes in `.env`, and Settings → Sign-in changes it later, asking for the current one.
- **Sign in with Google.** `SIGNIN=google` puts a Google button on the sign-in screen and lets in only the addresses in `ALLOWED_USERS`, on the same OAuth client as Settings → Google Workspace.

### Changed
- **How you are reached and how you prove who you are are now two settings.** `ACCESS=lan|cloudflared` picks the route and `SIGNIN=none|password|cf-access|google` the method, they are independent of each other, and Settings reports both — including where the port is actually listening.
- **The UI port binds `127.0.0.1` by default.** An install that was reachable from the LAN through the old open port needs `BFF_BIND=0.0.0.0` to stay that way, and any install with a wide port now has to name a sign-in method.
- **Settings → Google is Settings → Google Workspace**, and Settings gained Access and Sign-in under a new Deployment group.

### Removed
- **`DEV_BYPASS_EMAIL` and `DEV_BYPASS_ALLOW_REMOTE` are gone** — having them in `docker/.env` now stops the BFF at boot and names the replacement: `SIGNIN=none` for an instance that only ever answers this machine, `SIGNIN=password` everywhere else.

## [v0.19.0-letta_0.34.16] - 2026-10-20

### Changed
- **Remote Pi progress arrives on its own.** The run card, the Runs list and the topbar `pi` chip now follow a run as it streams instead of re-reading the server every few seconds, so a tab left open asks nothing at all while nothing is running — and a finished run flips to its verdict without a reload.

## [v0.18.0-letta_0.34.16] - 2026-10-20

### Added
- **Upload puts a file where an agent can read it.** Files gained an Upload button: pick a photo or a PDF on your phone and it lands in the folder you are browsing (up to 25 MB), and a name that already exists there is refused until you type another.

## [v0.17.0-letta_0.34.16] - 2026-10-20

### Added
- **Running children show live progress.** Tasks → Running names what each subagent or coding worker is doing right now (its last tool call, tokens, elapsed), and a workflow row gained its agent counts and per-phase progress. While a turn waits on a delegated subagent, the working line carries the child's activity instead of just "Thinking".

## [v0.16.0-letta_0.34.16] - 2026-10-19

### Added
- **Tasks shows a Monitor's backup wake.** A running watch with an armed fallback now says when a silent one wakes the agent, so a quiet watch is visibly watched.

## [v0.15.2-letta_0.34.16] - 2026-10-19

### Fixed
- **A typed `/clear` starts a new conversation** instead of sending the word to the agent, which is what the CLI habit now hits since the app-server removed the command. Nothing is deleted: the old conversation stays in the list with its messages.

## [v0.15.1-letta_0.34.16] - 2026-10-19

### Fixed
- **A subagent that went the wrong way could not be interrupted.** Tasks → Running now offers **Stop** on a subagent row and the app-server aborts that worker; a shell job still has no stop — that one is an agent tool.

## [v0.15.0-letta_0.34.16] - 2026-10-18

### Changed
- Synced letta-code 0.34.9 → 0.34.16. A running Codex or Claude Code worker can now be steered, resumed or stopped by the agent that spawned it; a workflow worker gets the same mod tools the parent agent has, so a workflow step can read Gmail or search the web; a `Monitor` watch can arm a backup wake, so a watch that goes silent brings the agent back instead of leaving you waiting; and a long conversation's transcript is streamed rather than read whole, so an old conversation cannot outgrow the string limit on open. The app-server image is rebuilt, so the deploy recreates `app-server` and drops any turn in flight.
- **Two more bundled skills are hidden from local agents.** `managing-agent-webhooks` and `speech-generation` arrived upstream in 0.34.13 and are Letta Cloud features — inbound webhooks and cloud speech — so a local agent could only fail with them. Settings → Skills no longer lists them, matching what the app-server hides on its own.
- Codex CLI 0.162.0 → 0.163.0 and Claude Code CLI 2.1.295 → 2.1.302 — both are built into the app-server image, and letta-code drives each over its own protocol, so a worker run is the thing to re-check after the deploy.
- SearXNG 2026.10.9 → 2026.10.17 — the search sidecar the BFF asks for JSON results; newer engine definitions are what keep `web_search` returning things.
- cloudflared 2026.10.0 → 2026.10.1 — the tunnel container only. Recreating it drops the tunnel for a few seconds, so the app is briefly unreachable while everything else keeps running.

### Removed
- **`/clear` is gone, because the app-server took it away.** letta-code 0.34.15 removed the remote clear: it re-pointed a runtime at a new conversation while its own key still named the old one, which corrupted the durable record of what had been accepted. The slash palette no longer offers it (it lists what the app-server advertises, and that no longer includes it) and the BFF refuses the command id outright. Starting a fresh conversation is the **+** in the sidebar or the switcher, which is the path the app has always had.

## [v0.14.0-letta_0.34.9] - 2026-10-17

### Added
- **Production deploys pull our images instead of building them.** Each release publishes the five images we build to GHCR under its tag (and as `latest`), and one setting on the host points at them — no build on deploy, no registry login, and Settings → About names the commit CI built.

## [v0.13.3-letta_0.34.9] - 2026-10-15

### Removed
- **The batched release command, the guard extension, and the `/release`, `/finish` and `/verify` runbooks.** The harness is dev-flow now: every shipping feature's flow bumps `VERSION` and tags its own merge, and the safety rules the extension enforced are a `flow-guard` block in the tracked playbook.

## [v0.13.2-letta_0.34.9] - 2026-10-12

### Fixed
- **A failed save is a failure everywhere.** The same fact — "that did not save" — was grey text in Secrets, Tasks, Files, Memory, MCP and Providers, red text in Reflection, Codex, Claude and Remote Pi, and an amber box in Web search, the model picker and the agent lists. Nothing said it to a screen reader either: no save failure in the app had a live region, so the message that matters most was the one a keyboard user never heard. A result of something you pressed is now a **toast** (which announces itself), a state the screen is about stays a box on the page, and every banner that can be retried has a **Try again** on it.
- **The failure toast was not red.** It asked for a colour token that no rule defines, so an invalid property made its border and text fall back to whatever the page was already using — a failure looked exactly like a success.
- **Saved said one thing, not nine.** "Saved. Agents see the change on their next turn", "Saved. Applies from this agent's next turn", "Saved. It applies once an agent exists to carry the reload", "Saved, but the app-server could not be reloaded…" and five more are now four phrases, each meaning exactly one thing, in one file: what applies on the next turn, what applies on reconnect, what waits for an agent to exist, and what the next worker picks up. When the record saved but the reload did not, the message is amber, not the same grey as a clean save.
- **Rows stopped jumping when you pressed them.** "Saving…", "Creating…", "Deleting agent…" were paragraphs under the button, so saving changed the height of the page three times per press — progress, then "Saved.", then nothing. The button carries that now.
- **A result no longer waits for a click to disappear.** The Tools tab's "Saved." sat on the page until some unrelated action overwrote it, and the app's only session-wide error had a dismiss button nobody found because nothing else surfaced it, so it never went away. They dismiss themselves now.

### Changed
* **The Agent tab no longer implies its settings are shared.** A line above every
  agent section read *Settings for every agent* — a link to the global Settings,
  but standing alone above a per-agent section it read as a heading saying the
  section below was shared, which is the opposite of what it holds. It is gone;
  the gear in the top bar is the way there, and the Tools tab keeps its own line
  because that one says which agent the boxes belong to.

* **Remote Pi states a failure, not a pill.** The status line said one long thing
  — pi version, host, pinned fingerprint and age on a single unwrapping line — so
  on a phone it ran off the right edge and what got cut was the age that says
  whether the state is still true. It is now a row: a word of state first (*Ready*,
  *Not pinned*, *Sign-in refused*, *Pi not on PATH*, *Working folder missing*,
  *Unreachable*), the host and the age wrapped underneath, and the pinned
  fingerprint on its own line with a **Copy** that copies it whole. A failed check
  keeps ssh's own sentence in a banner next to the one thing that fixes it — copy
  the public key, focus the PATH prefix or the working folder, or try again — and a
  passed check says so as a toast, because pressing **Check host** and seeing
  nothing move is how people press it twice. The per-agent pane now says whose host
  it checked (`inherited from Settings`) and no longer lets a check made against a
  different target borrow a green dot.

- **Settings says less.** The line above every global section — "What one agent may use is under Tools; what it is named and told is under Agent." — is gone, along with the toggle descriptions that restated the toggle ("Allow Codex workers" / "Agents may hand coding work to a Codex subagent"), the hint under a field that repeated the value already typed in it, and "Settings for *Olla* only.", which named the tab you are in. The one cross-tab pointer that sentence was protecting for — that per-agent Remote Pi lives under Tools while its default lives here — is now said in Remote Pi settings, where it changes what you do.
- **Two empty states, one sentence.** The Tools tab and the Agent tab each had their own wording for "no agent selected".
- **Text that repeats is one constant.** "Leave blank to keep the stored value" was written three times, once as "stored key"; the JSON-output button's tooltip and its screen-reader name had drifted into "is required" and "required".

### Fixed
- **The Files tab stops breaking into three lines on a phone.** Its toolbar holds the folder, **Up** and **New file** on one row; a long conversation folder squeezed them until the buttons wrapped — "Up" over "Up", "New file" over three lines, the bar 70 px tall instead of 40. A text link is one line now, so the path is the only thing that gives up characters.
- **The Agent tab's five sections share one row at phone width.** *Memory* wrapped onto a row of its own and took 40 px off the tallest form in the app; the chips now squeeze the way the six tab names already do at 390 px.
- **An agent with no secrets is told once.** Agent → Secrets printed "0 secrets configured" and then "No secrets configured for this agent." The count line appears only when there is something to count.

### Changed
- **One blue.** The composer's round send and stop carried their own blue and red (`#2e7df6`, `#f0463c`) with white ink while every other filled control uses the accent with a dark ink; they take the accent now, and the ink that sits on a saturated fill is a token (`--on-accent`) instead of five different hexes.
- **Send is a target, not a dot.** Send and stop were 26 px — the smallest controls in the app, for its main verb — and keep the 40 px every other control keeps. Text links (Up, New file, Find, Reveal, Edit, Delete) are untouched under a mouse and get a fingertip's padding under a finger.
- **The top bar says what it means where there is room.** The amber triangle and the green dot stay the whole state on a phone; from 640 px they are joined by their words — **Dev bypass**, **Live**, **Reconnecting…**, **2 responding** — so a state is never colour alone.
- **Shapes and states are tokens.** `--radius` is used at its call sites at last, joined by `--radius-pill`, `--radius-round` and one `--disabled` for every control that cannot be used; the Remote Pi card — the app's only rounded card — is square like everything else; and the half-step sizes (11.5, 12.5, 14.5 px) folded into the sizes around them.

## [v0.13.1-letta_0.34.9] - 2026-10-11

### Fixed
- **A saved MCP server is no longer silently lost.** Saving Settings → MCP servers and turning Google on read the same shared list, changed their own copy of it and wrote it back, so whichever of the two finished last overwrote the other — the screen then showed a server that was never stored, until the next save. Saves now queue one behind the other, and a change that turns out to change nothing touches the file at all.
- **Cron turns are not invisible after a restart any more.** When the BFF reconnects to the app-server it re-watches every conversation it is responsible for, but it asked for one page of the hundred most recently active per agent and stopped there. A conversation outside that page — or beyond the first hundred — got no notification, no unread badge and no working indicator for up to half an hour, and nothing in the UI said why. The first sweep after a connect now walks the app-server's whole list and subscribes to all of it; the periodic sweep keeps its smaller, cheaper shape.
- **Memory no longer grows without bound on a long-running BFF.** Three caches remembered everything they had ever seen — per-conversation context limits, subagent ancestry, and in-flight request bookkeeping — and only dropped entries when something fresher replaced them. An abandoned conversation, a subagent that never came back, or one app-server command that never answers (a `grep_in_files` with the wrong key is known to do this) each kept their entries for the life of the process. Each now has a ceiling, and the oldest entry goes first.
- **The end of a turn stops echoing.** When a browser tab goes away mid-turn the BFF tells the app-server to run whatever the queue holds. It sent that nudge as if it were a browser, so the acknowledgement came back down the shared wire, was counted, buffered for replay and handed to every open tab, none of which wanted it. It goes out on the BFF's own channel now, where nothing echoes it back.
- **A file that is too large to download says so.** Chat links and the Files tab read a workspace file through the app-server, which holds the whole thing twice in the BFF's memory — the encoded text and the decoded bytes. One 25 MB file is about 60 MB of heap, and nothing bounded how many could be in flight at once; since the BFF is also the app-server's only subscriber, a BFF killed by memory cancels every turn that was running. A file over 25 MB now comes back as "too large" instead of being read at all, and no more than four downloads run at a time.
- **The Context sheet stops asking the app-server the same question twice.** Reading it fetched the agent and the conversation, then fetched both again to work out which model was in force, and listed every agent to size the one it was already holding. Opening a conversation now costs two requests instead of five; the agent is read a second time only in the one case that just wrote a new window, which is once in an agent's life.
- **A wrong API path is a 404, not the web app.** Every unmatched `GET` fell through to the single-page fallback, so `/api/typo` answered 200 with HTML: the app reported "Unexpected token '<'" instead of a missing endpoint, and a script checking for a 200 was told the path existed.

### Changed
- **The retry loops that wait for the app-server now give up.** Reloading the native tools after a settings save, and mirroring your providers to the file the coding workers read, retried every thirty seconds until one succeeded — which, if the thing that failed was the settings themselves rather than the moment, was never. After twenty attempts either loop stops and says so in the log; the next connection retries it anyway.
- **The app's own files are cached properly.** Vite names every build file with a hash of its contents, so `/assets/index-BKZK0mza.js` is the same bytes for as long as that release exists — and it was being served with no cache header at all, which means a phone refetched the whole bundle. Hashed files now say "immutable for a year", and the shell, the service worker and the manifest say "always revalidate", so an update still lands on the next open.
- **Every agent is looked up once, not twice.** The name in a push title and the parent tags behind per-agent tool access each asked the app-server about the same agent. They share one lookup now.
- **Reconnecting no longer rewrites the skills it just wrote.** The skills this app ships to every agent were written over the connection on every single connect, so an app-server that restarted five times in the night was given the same files five more times.

## [v0.13.0-letta_0.34.9] - 2026-10-11

### Added
- **You add providers now; nothing is pre-listed.** Settings → Providers & models used to show the whole catalog of provider types, one endpoint per type at most. It is your list now: **Add provider** takes a type (llama.cpp, Ollama, LM Studio, any OpenAI-compatible endpoint, Anthropic, OpenAI, Gemini, Mistral, OpenRouter, DeepSeek, Groq and a dozen more hosts — each prefills the API it speaks and its base URL), a name, a base URL, a key, and either the endpoint's own model list or ids you type. A **Test** button in the sheet's footer reaches the endpoint and reads its model list before you commit to a provider, so a wrong URL or key is caught there rather than in a conversation — and it answers in a **toast** over the sheet, in the endpoint's own words when the endpoint has words. The name becomes the model handle prefix — `llama 3b` serves `llama-3b/<model>` — so any number of providers may share a type and only their names have to differ: that is what makes several OpenAI-compatible endpoints, or two keys for the same host, usable at once. Each row expands to its models, and **Edit** on one of them declares what it can do — vision, reasoning, its real context window — because that is a fact about a model, not about the endpoint it came from. What the app-server already had stays listed, tagged `app-server`, keeping its own fields and Disconnect. Bedrock, Vertex, Azure OpenAI, GitHub Copilot and the ChatGPT / Claude subscription plans are not offered — they need vendor or OAuth sign-in, which is `letta connect` on the app-server host.

### Removed
- The **"Shared by every agent."** line in Settings. The half of it that said where the per-agent settings live (Tools, Agent) stays.

## [v0.12.0-letta_0.34.9] - 2026-10-10

### Added
- **The context gauge now measures how close the conversation is to compacting, and keeps that point ahead of the server.** **Context** gives one editable number — the **context size**, what the model server gives one request (llama.cpp's `n_ctx` per slot) — beside what the model in Settings → Providers & models declares, the output every request promises, and the point the conversation therefore compacts at. By default the size comes from the declaration and Lettuce applies it to every agent on that model, which is the failure that has been killing long conversations: a model declared at 262 144 tokens while the agent was limited to 128 000 meant the declaration did nothing, and a model whose declared output (32 768 is common) is bigger than letta-code's 16 384-token compaction reserve meant the server refused the request at `context − max output` before the summariser ever got a turn. What letta-code is given is now derived — the window whose own threshold lands exactly on that compact point — so upstream's compaction does the work, slightly earlier than it would have. Tap the size to set it per conversation or per agent, and **Use automatic** hands it back to the declaration.
- **The BFF compacts a conversation that filled its window.** After a turn ends, if the last step sat at 90 % or more of the window — or the turn died on what reads like a full context (`the request exceeds the available context size`, `n_ctx`, `prompt is too long`, …, worded as llama.cpp and Ollama write it, which is not how letta-code's own classifier is written) — the BFF compacts the conversation itself through the same verb `/compact` uses, once a minute at most per conversation. `CONTEXT_WATCHDOG_RATIO=0` switches it off; `docs/CONFIGURATION.md` has the details.

### Fixed
- **`/compact` now shows that it started.** Its first act is a start marker and its answer arrives a minute or more later, and the transcript threw the marker away — so a compaction looked like nothing had happened until the summary landed. A running compaction now draws a pulsing **Compacting** line in the composer's working line — the same place `Thinking` and `Writing` live, counting from the moment it began — and a "Compacting the conversation…" line in the transcript that its result replaces, so one compaction is one line.
- **The context gauge stops reporting a stale fullness after a compaction.** Compaction shortens the history but reports nothing the gauge can use — the before/after numbers upstream sends count the message history alone, with no system prompt or tool schemas — so the bar kept drawing the pre-compaction number, or the one from before a BFF restart. It now reads "— / compact point" until the next step reports real occupancy, which is the honest answer, and the last finished turn survives a BFF restart instead of being forgotten (`CONTEXT_USAGE_FILE`).

## [v0.11.0-letta_0.34.9] - 2026-10-10

### Added
- **Settings → About now lists what this deployment runs.** The Connection and Backend rows are gone (the connection state has its own indicator, and the backend has always been local), and in their place a **Components** list gives the version of each piece this install switched on: letta-code, the coding CLIs, the search and Google sidecars, the Cloudflare tunnel. Each number comes from wherever it can actually be read — the app-server answers for itself, the Codex/Claude/GitHub CLIs report theirs from inside the image at build time, and a sidecar's is the pin its image tag was built from — and a component this install does not have is simply absent.

### Changed
- **workspace-mcp 1.29.0 → 2.1.0** — the Google sidecar. Its level → scope table, credential file format and command-line flags are unchanged, so nothing to re-grant: an existing connection keeps working across this deploy. What moved is the tool schemas underneath — `draft_gmail_message` gained forwarding parameters and stopped requiring a subject and body up front — and the curated `gmail_*` / `calendar_*` / `tasks_*` / `contacts_*` tools the agents use were re-recorded against the new release.
- Synced letta-code 0.34.1 → 0.34.9: agents with the new memfs memory layout get a read-only **Memory** tool for browsing their own memory tree, workflow runs report per-phase progress and token counts, subagents can nest one layer and report back to the parent that spawned them, tool returns and user messages are scanned and redacted for anything matching a stored secret, a scheduled (cron) turn now runs even when no client is attached, and a queued message carrying a photo over 1 MiB is no longer silently dropped. The app-server image is rebuilt, so the deploy recreates `app-server` and drops any turn in flight.
- SearXNG 2026.9.23 → 2026.10.9 — the search sidecar the BFF asks for JSON results; newer engine definitions are what keep `web_search` returning things.
- cloudflared 2026.8.3 → 2026.10.0 — the tunnel container only. Recreating it drops the tunnel for a few seconds, so the app is briefly unreachable while everything else keeps running.
- GitHub CLI 2.101.0 → 2.102.0 — only the `WatchPR` tool's `gh api` calls touch it; built into the app-server image.
- Codex CLI 0.157.1 → 0.162.0 — five releases, and letta-code drives it over its app-server protocol, so a worker run is the thing to re-check after the deploy. The app-server image is rebuilt, so the deploy recreates `app-server`.
- Claude Code CLI 2.1.285 → 2.1.295. The app-server image is rebuilt, so the deploy recreates `app-server`.

### Fixed
- **A Codex or Claude Code block now reaches what an agent spawns.** To the app-server a subagent is
  an agent of its own, so the block the Tools tab set on a parent agent said nothing about it: an
  agent with workers switched off could ask a general-purpose subagent to start one for it, and
  since letta-code 0.34.4 a subagent can nest one layer further and start one itself. The block now
  follows the parent chain — the policy asks the BFF about any agent it has never seen, and the BFF
  answers for every ancestor it has.
- **The `Memory` tool finally has a name in the UI.** A memfs-v2 agent browsing its own memory
  showed as "Use Memory" with nothing beside it in the working line and the transcript.

## [v0.10.0-letta_0.34.1] - 2026-10-09

### Added
- **A finished remote pi run reports itself back.** The conversation that dispatched a `pi_run` (or `pi_send`) gets a task notification the moment it settles — state, exit, what pi last said — as a real message, so the agent no longer walks the turn through `pi_wait` and `pi_status` polling to find out. `pi_status` stays for progress when you ask, `pi_wait` for when a turn must hold; the run-start ack now says so.
- **Agents can wait on the remote pi instead of poking it.** `pi_wait {run}` blocks until a run settles (up to 2 minutes) and answers with the same report `pi_status` gives — the sleep-60-then-poll loops and self-scheduled wake-ups a dispatched task used to require are gone. And when a run settles, your browser gets a **push** ("Remote pi completed · <task>"), the same channel turn notifications use — you no longer need the agent to be mid-turn to find out.
- **A runaway remote pi can really be stopped.** `pi_stop {run, force: true}` kills the pi process on the remote host too and records the run as *cancelled*; the default stays detach-only, which only closes Lettuce's capture and leaves the remote working.
- **The remote pi now has a place on screen.** When an agent dispatches one, a **live run card** appears in the transcript where it was started: the step in flight, the last thing pi said, event and byte counters that tick as the stream flows, and **Stop** / **Force stop** beside them — no asking the agent to relay `pi_status`. The new **Runs** tab is where worker runs live — Codex threads, Claude Code sessions and remote-pi runs with their full live viewers (Tasks is honestly scheduled runs now); a **pi · N** chip in the top bar appears while runs stream and opens it, and the completion push lands on the run it is about.
- **Artifacts come back into the chat.** `pi_fetch` pulls a file a remote-pi run produced — screenshot, report, patch (up to 25 MB, confined to the configured workdir) — and `pi_ls` looks around first; fetched files appear on the run card as an **Artifacts** row with image thumbnails, so agents stop serving PNGs through an ad-hoc http server. A remote run's prompt also no longer appears in the worker's process list.
- Claude Code workers can run on your Claude subscription: Settings → Claude Code → Sign in with **Claude subscription**, then paste the token `claude setup-token` prints on any computer with a browser. Endpoint mode is unchanged and keeps its own settings.
- **The remote-pi toolset grew up around the worker.** `pi_result {run}` answers what a run actually said at the end — its final message, read from the whole captured stream instead of its last kilobytes — or the entire run with `transcript: true`; `pi_log {run}` tails the live stream so "working", "stuck" and "looping" are distinguishable from inside a turn; `pi_exec {command}` runs one raw command in the remote workdir **after the command is approved** — it is a worker shell, so it never runs unheard — for the ops a whole pi turn would waste (`git log -1`, `mv`, `cat`). Settle notifications now name the **files the run touched in the workdir**, and `pi_fetch`'s new `save` lands a fetched file straight into the agent's own workspace, ready to read and edit. Runs also cannot outrun their leash: every run carries an **event budget — 200,000 by default**, the net that would have caught the 8.2 M-event incident (0 switches it off), and an optional runtime cap; either cancels a runaway remotely and records the reason.

### Changed
- **Memory lives under the agent now.** The Memory tab is off the tab strip — persona.md and the rest are per-agent through and through, so they sit as the fifth section of the Agent pane (General · Secrets · Reflection · Skills · Memory), next to everything else that belongs to the selected agent.
- **A fresh remote-pi run no longer stops to ask whether it may trust the folder.** Runs are dispatched with pi's `--approve`: a session resumed onto a different project directory used to block on a yes/no nobody can answer in json mode.
- **Remote pi Runs at a glance, and the transcripts finally scroll.** The **Runs** tab carries a blue pulse while any remote-pi run is live (the `pi · N` chip keeps the count — blue pill and pulse now, grey made `Running` look disabled), list rows show one-line prompts with running ones carrying live `events · just now` counters and the run card in the conversation now ticks its **running time** (`running 12:04`), a run viewer now reads like the main conversation — Task and replies as the usual bubbles, Thinking and tool calls as the same collapsed disclosures with real In/Out rails — and everything wraps so no transcript scrolls sideways (the `tool-args` panes in chat got the same fix). Run viewers (remote pi, Codex, Claude) scroll inside their sheet again — they were clipped with no scroll region on long transcripts.
- **Remote pi progress is now the truth.** `pi_status` used to freeze at `events 0` for the whole run — prod watched a healthy 18 MB planning run "stall" for 26 minutes on that counter, and the agent (reasonably) killed it and paid for a duplicate. While a run is live, `pi_status` now keeps counting events and bytes within two seconds, names the tool in flight (`now: Bash: playwright screenshot …`) with the last thing pi said, and marks a silent-but-alive run `quiet 7m` from the stream itself. A follow-up sent onto a session that is still busy is announced as queueing behind the live run.
- Claude Code CLI 2.1.285 → 2.1.289. The app-server image is rebuilt, so the deploy recreates `app-server`.

### Fixed
- **Sending to a conversation that sat idle no longer flashes `No activity`.** The stall watch counted from the previous turn's last frame — so on a tab that had been quiet for over a minute, a fresh message lit `No activity 1:16` immediately, only for `Thinking` to replace it as soon as the model answered. Silence is now measured from the newer of the last event and the turn's start, so the amber line only lights when the live turn itself goes quiet.

## [v0.9.0-letta_0.34.1] - 2026-10-08

### Added
- **The composer's one button follows the box.** A blue circle with an up-arrow sends whenever the box holds something: with the agent idle it sends now, and mid-turn it queues what was typed — the message waits in the queue strip and says so. With the box empty while the agent works, the same circle is red and **stops** the turn; while a stop unwinds it pulses instead of offering a second abort. The split square send/stop is gone — one button, a size smaller than the squares it replaces, and what you typed is what decides which it is.
- **The queue strip runs on pills and one yellow Steer.** Queued messages are rounded pills that take only the width their text needs (capped, truncated, whole message on hover), each carrying **edit** — pull the text back into the input box to change and resend — and **delete**. Steering is one amber **Steer** pill at the strip's left edge: it stops the current turn and starts the queue from its head, the rest following in order. A waiting message lives *only* in its pill: no transcript bubble until it is actually routed into the conversation.
- **Drag the input box taller.** The composer box's top border is a resize grip: drag it up to pin the box to any height up to half the screen — remembered on the device — and double-click it to hand the box back to the auto-grow that follows the text.

### Fixed
- **No more phantom “No activity” after a clean finish.** Steering a queued message raced with a turn that ended on its own: the steer armed the seam that holds the working indicator open for the replacement turn even when there was nothing left to stop, so the indicator was left waiting for a turn end that had already passed — and a minute later the amber `No activity` line lit up beside an answer that had completed fine. The seam is now armed only when the stop actually interrupts a running turn. The stall line also dropped a duplicate warning triangle it drew on its left.
- **A phone that slept through a turn no longer stalls on its finished answer.** Coming back after the replay buffer had rolled over reloaded the transcript but kept the optimistic working state across the gap, so a completed answer stayed “working” and the amber warning lit minutes later. A resync reload now also has the app-server re-emit live state (a forced status sync, observer only), so the working line, queue and status say what actually happened while the device was away.

## [v0.8.0-letta_0.34.1] - 2026-10-07

### Added
- **The composer's working line says what the agent is doing.** In place of "Agent is working": the action in flight, in whole and without truncation — `Read docker/compose.yml`, `Run docker compose build`, `Codex worker: fix flaky test` — `Thinking` and `Writing` when no tool is running, and an elapsed since the turn started pinned to the right edge at every width so it never moves. The generation rate (`24 tok/s`) appears only while the model is generating and never while a tool runs, so a frozen counter cannot read as a hang; `step N`, `+Nk tok` and `queue +N` join on desktop. A full minute of silence with nothing running turns the line amber — `No activity 1:30 · last: web_search` — with **Stop** beside it, so "is it hung?" finally has a visible answer.

## [v0.7.0-letta_0.34.1] - 2026-10-07

### Added
- **Each agent can work in its own folder on the remote pi.** Tools → Remote Pi gives an agent **its own settings**, filled in field by field over the global ones: leave a field empty and it keeps the global value, so "this agent works in `/home/worker/research`" is one field, and a completely different host is a few. Follow-ups stay on the host that started the session however, and one lettuce deploy key still reaches every host — the key and the on/off switch are never per-agent. Settings → Remote Pi says how many agents point somewhere of their own.
- **Settings → Remote Pi checks the host.** Pressing **Check & pin host key** pins the host key and probes the machine in one action, **Save** re-checks on its way by, and a line under the buttons says what a run would find: `pi v0.9.1 · worker@host:22 · pinned SHA256:ab12… · checked 4 min ago` — or exactly what is broken: host not pinned, deploy key refused, `pi` not on the PATH a run gets, workdir missing. Checks are remembered per `user@host:port` on the server, so the phone shows what the laptop just checked; editing a field marks the answer stale instead of deleting it, and a *different* host key than the pinned one needs a second deliberate click naming both fingerprints.

### Changed
- **Tools is a tab of its own**, next to Agent, instead of a section inside it. Every shared tool family (Google, Codex, Claude, Remote Pi) is a chip carrying its own on/off box — tick it and the change is saved at once, no **Save** waiting for the rest of a form — and clicking the name opens that family's per-agent settings, which is where an agent's own Remote Pi folder lives.
- **Settings → Remote Pi** (was "Remote pi worker"): with the switch off every field is read-only instead of waiting to be filled in wrongly, the two ways of getting a deploy key are now one choice — a lettuce-generated pair *or* a private key you paste — instead of a paste box appearing under a key you already generated, the public key copies from a small button inside its own field, and **Save** waits until something actually changed.

### Fixed
- A Remote Pi **PATH prefix** that actually replaces a missing `pi`. A prefix typed with a trailing slash (`/home/worker/.pi/agent/bin/`) reached the remote as `bin//pi`, and pi's own launcher, which walks path elements off the name it was called by to find its install directory, then looked for `bin/install/current-version` and failed naming a file nobody asked for. Prefix entries are normalized on save and on dispatch.
- A Remote Pi **run or check that died with `env: 'sh': No such file or directory`**, whatever the remote had. The PATH prefix was passed as one quoted value, so the `$PATH` inside it was never expanded by the remote shell: the command ran with a PATH of one directory plus five literal characters, and the program could not be found. The inherited PATH is kept, and the probe names `/bin/sh` outright.
- A Remote Pi **check now says what is actually wrong** when `pi` is installed but refuses to start — the usual cause being a `node` on PATH too old for it. It used to report "pi not on PATH" or a bare first line of a module stack; now it reads `pi is installed but cannot run: SyntaxError: … enableCompileCache · node v20.19.2`, and a pi that answers with a plain `1.0.4` counts as ready (it always used to be reported as missing).
- The **Remote pi** row in Agent → Tools takes effect, and can be turned back on. Flipping it alone was discarded — so an agent that had once been blocked from pi kept not seeing the `pi_*` tools while the switch showed it allowed, and no amount of toggling from the UI fixed it.
- The BFF's startup line `Features:` can name `pi`. It listed from a hand-written set of feature names that never grew the newest one, so a `COMPOSE_PROFILES` that contained `pi` logged as if the token had not landed.
- Fix a deploy aborting before a single container was created: the image build demanded git metadata in its build context, and a deploy manager builds from its own copy of the tree, which has none. Such a build now succeeds and Settings → About says `+unknown` rather than a commit — which commit was deployed is in the deploy manager's record, and `bun run deploy-check <origin> --allow-unstamped` checks it.

### Added
- **Remote pi worker** (`pi` compose profile token): agents dispatch coding tasks to a [`pi`](https://github.com/earendil-works/pi) install on another host over SSH — `pi_run` starts a background run, `pi_send` iterates on the same pi session, `pi_status`/`pi_stop` follow it; Settings → Remote pi worker holds the host and the host-key pin and **generates its own deploy key** — Settings shows the public half to paste into the remote's `authorized_keys`, with one-click rotation (pasting an existing PEM also works); Tasks lists every run with its full captured transcript. Nothing is installed on the remote host beyond pi.
- Settings → About names the exact commit the running build came from (`v0.6.1-letta_0.34.1+9400080`), so a build between releases is no longer indistinguishable from the last release.

## [v0.6.1-letta_0.34.1] - 2026-10-04

### Fixed
- Fix image attachments failing at random with "the image processing worker is missing": letta-code can no longer update itself inside the app-server container, so it also stays on the pinned version.

## [v0.6.0-letta_0.34.1] - 2026-10-02

### Added
- Browse the git history of any workspace folder from the Files tab: the commit log scoped to the open folder, and per-commit details with changed files and +/− stats.

### Changed
- The stack's own images and containers are named `lettuce-*` now (`docker ps` shows `lettuce-bff-1`); no host folders, env vars or volumes move.

### Fixed
- Show Branch and History in the Files tab only for folders inside a git repository — a plain workspace no longer offers two buttons that can only say "isn't a git repository".
- Escape inside a Settings section's own sheet (e.g. a model's capability edit) closes just that sheet — it no longer takes the whole Settings screen with it.

## [v0.5.0-letta_0.34.1] - 2026-10-02

### Added
- Mark a served model **Vision** / **Thinking** from Settings → Providers & models (Edit on the model's row) so it receives images and its real context window instead of the 128k default — applies from the agents' next turn, no restart, no server config.
- `VISION_PROVIDERS` env still works, as a first-boot seed for those declarations; after that everything is edited in the UI.

### Fixed
- Tapping an image you sent shows it full-size in the app; it used to open a new tab the browser refuses to navigate to.
- A declared provider (e.g. one seeded from `VISION_PROVIDERS`) lists its models under "Models served" with their tags — they no longer hide under "Cloud models".

## [v0.4.0-letta_0.34.1] - 2026-10-02

### Added
- Attach images to a message from the camera roll, clipboard or drag-drop — the model sees them when the model supports vision.
- Ask the agent structured mid-conversation questions that don't block the reply: answers and skips come back as ordinary messages, from any device or Telegram, and the question card shows the outcome.

### Changed
- Synced letta-code to 0.34.1 (async AskUserQuestion, Cloud-only Memory Palace skills, reworked turn recovery).

## [v0.3.1-letta_0.33.7] - 2026-10-01

### Fixed
- The context gauge shows the real limit on first load (no more transient 128k default) and appears before the first turn as "— / 256k".

## [v0.3.0-letta_0.33.7] - 2026-10-01

### Added
- COMPOSE_PROFILES now gates features as well as containers: `codex` and `claude` install their CLI into the app-server image, and the `search`/`google`/`codex`/`claude` tokens decide which Settings sections, run lists and Agent → Tools rows exist. Changing a coding token requires an app-server rebuild.

### Changed
- Slash-command popup rows fit one line each: the description sits beside the command name and truncates instead of wrapping.

### Fixed
- The slash-command popup scrolls to keep the highlighted command visible when you arrow through it.

### Removed
- The composer's slash-command button and Commands sheet; type `/` in the input to run a command.

## [v0.2.0-letta_0.33.7] - 2026-10-01

### Added
- Claude Code coding workers: enable in Settings → Claude Code against any Anthropic-compatible endpoint; full run viewer under Tasks → Claude runs, per-agent allow/block in Agent → Tools.

## [v0.1.5-letta_0.33.7] - 2026-09-30

### Added
- Pulsing status dot lists responding conversations and jumps to any of them.

## [v0.1.4-letta_0.33.7] - 2026-09-30

### Added
- Queue-aware send button: while the agent works, press queues your message and the red corner of the split button stops it.
- Queued messages show as chips above the composer with remove and force-send; a green "Agent is working" line sits above the input.

### Fixed
- The working indicator stays lit across queued turns and the force-send seam.

## [v0.1.3-letta_0.33.7] - 2026-09-29

### Added
- Run every container in a configurable timezone.

## [v0.1.2-letta_0.33.7] - 2026-09-29

### Added
- Edit text and markdown files, and create new files, from the Files tab.

## [v0.1.1-letta_0.33.7] - 2026-09-29

### Changed
- The app is now Lettuce: rebranded UI, BFF strings and docs; About no longer shows a letta-code version row.

## [v0.1.0-letta_0.33.7] - 2026-09-29

### Added
- Mobile-first web UI for a self-hosted local Letta agent: chat with transcript grouping, tool approvals, message queue and task-notification cards.
- Manage agents from the UI: create, edit, pin, archive and delete, on phone and desktop.
- Files, Memory and Tasks tabs: browse the agent workspace, download files, preview markdown, read agent memory and background runs.
- Global Settings screen: providers, web search, MCP servers, Google, Codex workers, global skills, notifications and About.
- Sign in through Cloudflare Access, or a local dev bypass when running without it.
- Installable PWA with web push notifications when a finished turn is not being watched.
- Google integration (Gmail, Calendar, Tasks, Contacts) at access levels only the user can set, with reconnect links when access is lost.
- Native `web_search` and `fetch_webpage` tools for every agent, with a SearXNG sidecar and DuckDuckGo fallback.
- Per-agent tool access (Agent → Tools): cut Google down to read-only or off, and allow or block Codex workers per agent.
- One shared MCP list managed from Settings, reachable by agents through `mcp_search` / `mcp_call` native tools.
- Codex workers: delegate a task to a Codex CLI worker and watch its run from the Tasks tab.
- Telegram channel support, opt-in behind the `telegram` compose profile.
- Shared MCP list plus DuckDuckGo search as its first server.
- Give the local LLM up to 30 minutes to start responding, configurable per provider.
- Come back to the agent and conversation you left; conversations are auto-titled.

### Fixed
- Reconnecting Google no longer revokes the token it just obtained.
- A Google API switched off in its Cloud project is reported as such, not as a lost sign-in.
- Stop reports honestly, and each tool call shows one result row.
- The context gauge shows one usage per conversation, counting the prompt cache.