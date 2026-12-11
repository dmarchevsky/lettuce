---
name: lettuce-ui-conventions
description: 'lettuce UI conventions that are ours: BFF-kept pin/archive lists and the one AgentMenu; agent faces (AvatarSheet, AgentAvatar, --agent); the desktop rail (agent rows, folding pin, panes, Settings door), the conversation drawer (pinned column or peek, hover borrow, its Rename/Archive/Delete… menu and DeleteConversationSheet), the phone bottom bar and header face; secondary panes, .pane-close and Back; viewers that borrow a pane; the Settings pane vs the Agent tab; the band status light; chip boxes instead of native checkboxes. Read before touching NavRail, Sidebar, Switcher, ConversationMenu, AvatarSheet, AgentAvatar, AgentToolsSection, settings-sections.ts or tabs.ts.'
---

# Agent list, navigation and settings UI conventions

## Pin, archive and the agent menu

- **Pinning and archiving are ours** — the app-server sets pins only at creation (`create_agent.pin_global`)
  and its `hidden` flag marks subagents (hidden agents leave `agent_list`), so never borrow it. The BFF keeps
  two id lists (`bff/src/agents/id-list.ts`: `pinned-agents.json`, `archived-agents.json` on `bff-data`;
  `GET /api/agents/flags`, `PUT /api/agents/{pins,archived}/:id`; archiving unpins). Archive only hides:
  crons, memory and conversations carry on. Entries of deleted agents are not pruned.
- `use-agents` returns agents pinned-first; rail, bar and drawer hide archived ones, and only the phone
  switcher brings them back ("archived agents (N)") — desktop has no way back yet.
- **One `AgentMenu`** (Edit, Pin, Archive, Delete) for the phone switcher, rail avatars (right-click) and
  switcher rows; viewport-fixed (agent surfaces scroll in clipping boxes); closes on Back, Escape, outside
  press. `.switcher-menu` uses rail row scale (30px, 12.5px) at the mouse and fingertip scale under
  `(max-width: 899px), (pointer: coarse)`.

## Faces

- **One sheet, one component.** The choice — tint, glyph, or a picture (uploaded or drawn), never two (the
  BFF refuses a pref carrying both) — lives on `bff-data`, so every device agrees. **Every** surface renders
  it through `AgentAvatar`, the only caller of `tintFor`/`initialOf`: picture → glyph → letter of the name,
  with the letter kept behind a picture for when it cannot load (an empty disc reads as broken).
- One `--avatar-face` (28px) sizes the face on the rail (both widths), the switcher, the band and the phone
  header, so folding never resizes an agent; only the picker's 40px preview is its own size (its small twin
  follows the token).
- `AvatarSheet` **stages** its pick into the caller's draft (Agent → General, the New agent form) and writes
  nothing itself. Glyphs: `web/src/lib/avatar-glyphs.ts` (144, ≤ Emoji 13 for older iPhones). Pictures:
  `bff/src/agents/avatar-library.ts`, content-addressed; the **browser** resizes to 128px webp (no BFF
  rasteriser; webp keeps transparency).
- **`--agent`** is declared at `:root` and set per agent wherever its work renders: on each rail row, and on
  `.messages` from `resolveAvatar` (`App.tsx` → `MessageList`), so the answer rail, name and narration rule
  match the face. `ui-check` asserts the rail colour equals the header face.

## Desktop rail (`NavRail`)

`web/src/lib/tabs.ts` is the pane list both nav surfaces share; both stay mounted and CSS picks one, so
`ui-check` reads state at either width.
- `--rail-w` (184px). Top: the `AGENTS` head row (group word, **collapse pin** in its right corner), one
  face+name row per agent, `＋ New agent`. The agent block fills the room above the panes and scrolls on its
  own. Then the panes (Chat, Files, Tasks, Runs, Agent) above the foot. No More.
- **Every slot is one `--rail-row` (30px, glyph then word, left-aligned)**; the agent row is the one exception
  at 32px (a 28px face with corner marks needs air).
- Each agent row is a `.rail-agent-row` wrapping the row button and a `.rail-agent-more` (a button cannot hold
  a button) — quiet until hover/focus, opening the same `AgentMenu` as right-click; hidden in the folded strip.
  ui-check reads the open agent from `.rail-agent.active[data-agent-id]`.
- **Foot cell**: **⚙ Settings** (`.rail-door` / `.rail-settings-cell`) — a worded door, gone while Settings is
  open. Then the rail lists Back, the sections under group words, and **☰ Conversations** (`.rail-all`).
- **The pin folds the main rail** to `--rail-w-collapsed` (56px): words hide, glyphs grow to 28px on 36px rows,
  agent rows too (faces already 28px), `title` carries the word; persisted per device
  (`lettuce:rail-pin-expanded`, default expanded). The Settings rail never folds (a list of words needs the
  column), so folding re-applies only when a non-Settings pane is up.
- **`.rail` is two components:** `nav.rail` (navigation) and the transcript's tool-rail (`MessageList`,
  `PiRunSteps`). Scope rules as `.entry .rail` and `nav.rail`; an unscoped `.rail` leaks both ways
  (`styles.css` comments both).

## Conversation drawer (`Sidebar`)

- Chat's drawer holds conversations only (the rail is the agent list). Its head (`.panel-owner`) names the
  agent and `N conversations` (count omitted while unknown); the pin sits in that row's right corner on the
  rail pin's metrics (shared `.col-pin`).
- **Pinned** = a grid column (`--rail-w`); **unpinned** (default, localStorage) = a **peek** over the
  transcript with a shadow (`--drawer-w`), put away by an outside press or by choosing something in it.
- **The band's agent name (`.where`) is the drawer's toggle**: it opens, hides, and unpins in one click
  (`aria-pressed` = visibility). A secondary pane puts the drawer away. It stays **mounted** when hidden — its
  polling fills `activeScopes`, which lights a responding agent's avatar.
- **Hover borrow**: resting on an avatar (120ms, mouse only) shows that agent's list in the same drawer
  (`previewId` + `onPreviewAgent`, lists from `use-agent-conversations.ts`), read-only (no archive, no rename),
  with the New button reading `New conversation with X`. Only while the drawer is **unpinned** and Chat is the
  pane; a pane change or pin click clears it; the drawer holds it while the pointer is inside (`onHold`), and a
  press or pointer-out restores. Avatar to avatar is one gesture: the pending close never runs and the next
  list replaces at once (the 120ms prices an opening only). The **open** agent's own avatar is never borrowed:
  resting on it means "my own list back" (`onOwnAvatar`: peek open, full verbs, New button).
- Conversation verbs: a hover-revealed `.conversation-archive` glyph beside the ⋯ on desktop, the ⋯ alone on
  a phone; archived conversations return via the centred `.sidebar-archived` link. Counts for other agents
  come from `useAgentStats`, fetched when the switcher opens.
- The ⋯ menu is Rename, Archive, Delete… — one `ConversationMenu` for the rail drawer and the phone
  switcher, so the two cannot drift, and the ⋯ stays the **only** route to the verb: nothing about deleting
  a conversation is a swipe or a long-press. `Delete…` deletes nothing itself; it closes the menu and the
  caller opens `DeleteConversationSheet`, which echoes the title (never typed — a title is long and
  duplicated often), says memory and the other conversations survive, and says the transcript leaves the
  disk on the next restart. A responding conversation keeps its row enabled and gets the reason with
  Delete disabled (`…is still answering here, and deleting cannot stop it`), because the refusal is the BFF's, not the
  list's. Deleting what is open lands on another conversation of that agent's, as deleting an agent does.

## Phone (below 900px)

- Rail and drawer are `display: none`; the **bottom bar** (`BottomBar`) is navigation: equal slots — Chat,
  Files, Tasks, Runs (only where a coding worker is deployed; it carries the running count), the agent's own
  pane, **Settings last** — five slots without a worker, never padded. No More, no avatar.
- **Chat also opens the conversation list**: pressed while reading the chat it toggles the switcher.
  `.switcher` stops `calc(var(--bar-h) + safe-area)` above the foot so the bar stays pressable; sheets from
  inside the list cover it.
- The header's left corner shows the agent's face (`.where-avatar`, hidden from 900px, plus the responding
  dot), opening the same switcher as the name. Identity lives in the header; the bar is panes only.

## Panes, Back and viewers

- **Picking an agent keeps the pane** (Files stays Files) — an avatar answers *who*, not *where*. On Chat it
  opens the drawer; the open agent's own avatar jumps back to Chat.
- A kept pane **follows the agent**: `App` anchors to that agent's most recent conversation when a secondary
  pane is open with none selected; Files resets its root to the **agent's workspace, not null** (a child's
  effects run before its parent's, so null let the old `cwd` be recaptured); `use-conversation` clears `cwd`
  with no scope.
- **Runs is per-agent**: owner = the workspace a run ran in (`bff/src/runs/attribution.ts`; a coding worker
  inherits its launcher's cwd `/work/<agent-id>`). Its one control, top right, is `show all` / `<agent> only` —
  a look, never stored, reset on agent switch. Runs with no owner (cron/channel workers in `/work`) show only
  under `show all`, as `no agent`.
- A secondary pane has a fixed **corner close** (`.pane-close`, top-right under the band's hairline, the
  sheet's glyph) meaning back to Chat; the band names the pane; `.main.closable` pads `.pane-bar` clear of it
  (`ui-check` proves it). The pane owns the phone's **Back** at the
  BackStack floor (`useBackToClose` in `App`): Back returns to Chat; sheets and menus close first.
- **A full-screen viewer borrows the pane**: `PiSessionPanel` renders in the pane's place with a `.pane-bar`,
  keeps `.closable` and Back, and closing restores the pane it came from (the chat draft survives in
  localStorage; scroll does not). It is opened by callbacks (`onOpenRun`, `onOpenPiRun`), never an
  `<a href="/?tab=runs&run=…">` (that reloaded the page); `?run=` deep links resolve on boot. Its transcript is
  the conversation's vocabulary on a tinted surface (`.pi-session` around `.messages`); multi-capture threads
  mark segments with `.pi-run-boundary` (wrap-friendly) and an invisible `.pi-run-end`, so *go to run 2* lands
  on what run 2 last said.

## Band status

The band's right cluster is one clickable status light: `.topbar-status.light` (`deriveLinkStatus`) wears a dot at
every width, words where they fit, and the whole slot opens the `Responding now` sheet. While turns run,
`N responding` (`.topbar-status.busy`) **replaces** the light; the signed-out pill outranks both. No Settings
glyph in the band — the door is a rail row.

## Settings pane vs Agent tab

(The split rule itself is AGENTS.md *Facts*.)
- **Agent** tab (`web/src/tabs/AgentTab.tsx`) chips: exactly `General/Tools/Secrets/Reflection/Skills/Memory`.
  General = name, model, model call limit, avatar, base system prompt, compaction mode, delete. Tools is a chip
  (`web/src/components/AgentToolsSection.tsx`) because its record is keyed by `agent_id`; its family row
  carries a `For this agent` group word (two stacked chip bars read as one level).
- **Settings** (`web/src/tabs/SettingsTab.tsx`) is a **pane** (`tab === "Settings"`), never a modal. The rail is its section list; a phone gets wrapping chips with
  short names. `web/src/lib/settings-sections.ts` is the one registry — `label` (title and rail row), `short`
  (chip), icon, compose-token gate. Feature-gated sections render from `features` and hide from both rail and
  chips (`visibleGroups`). The open section is App's, per device; no default.

## Controls

- **Tools families are chips-with-a-box** (`.chip-pair`: Google, Codex, Claude, Remote Pi): the box allows or
  blocks immediately; the chip opens a pane, which has its own **Save** when it has several fields (Remote Pi's
  host/workdir).
- **No `<input type="checkbox">` anywhere** (`ui-check` asserts 0): state is ARIA + class — `aria-pressed` with
  `.menu-row-box.on` for menu rows, `role="checkbox"` + `aria-checked` with `.chip-check.on` for chip boxes.
- In a section body `.section-note` is a **heading** (12px bold) and explanatory prose is `.section-copy`; a
  `p.warning` carrying `.section-note` renders banner text at heading weight. A section is rows, one
  statement, one provenance line.
- A pane whose groups are **different shapes** (Settings → Providers & models: a row, a list of expandable
  rows, a status line) instead groups each in `.pane-section` — `.pane-section-title` (one size, uppercase,
  its count in a `.count` span), the rows, then `.section-copy` prose — with `.pane-status` for a line the
  pane *reports* (what a refresh found). `.section-note` stays the heading for a pane that is one list.

## Design system

- **Values live in `web/src/tokens.css`** (imported first by `web/src/styles.css`): colour, radius, density
  with its touch values, and the type (`--text-*`, `--glyph*`, `--font-mono`), spacing (`--space-*`) and
  elevation (`--shadow-*`, `--scrim*`, `--ring`) scales. New CSS uses them; a raw colour, font size or px
  spacing is a value the audit will flag (`bun run check-tokens`, `bun run design-audit`).
- **`web/design-system/catalog.html`** renders every token and the controls of every pane from the app's own
  markup; a new control is added there in the flow that adds it (`bun run design-audit --coverage` shows
  what it still lacks). The avatar palette (`web/src/lib/agent-tint.ts`) is data, not tokens.
  `web/design-system/README.md` has the audit, the one-offs and the migration order.
