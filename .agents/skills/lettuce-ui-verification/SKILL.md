---
name: lettuce-ui-verification
description: 'lettuce UI-change gates: approved target-state mockups at 390 and 1280 before implementing (captureSurface shell, static mock linking web/src/styles.css, rendered by scripts/mockup.ts, embedded in plan.md), and a holistic visual pass after (ui-check screenshots, live page; no pixel diffs). Also: screenshots that are themselves deliverables, driving the live app from a script, and render claims as *.dom.test.tsx tests via web/src/test/harness.tsx. Read before any web/ UI change, the container handoff, or regenerating a README screenshot.'
---

# UI change gates: mockups before, visual pass after

Both gates are eyes-on (no pixel diffs, no CI job; `ui-check` owns measurable assertions): a transcript
review cannot see a wrapping row or a control that reads wrong at 390px.

## Gate 1 — target state approved before implementing

In the **plan** stage, for anything beyond a trivial fix (`flow start <slug> --ui`; dev-flow refuses a plan
with no rendered mockups, `mockupGlobs` default `*.png`; the playbook's `designSystem`, `designCatalog` and
`mockupWidths` hold every mock to the design system in `web/design-system/README.md`):

1. **Capture the live surface; never invent shell markup.** Prove the stack (`/readyz`,
   `assertServedBuild()`), `signInPage(page, origin)` (not `devSignIn`, whose cookie string is a raw header
   for `openDevSocket` and fails as storage state), `openPane` **on the phone shot only** (at desktop the pane
   is already up), then `captureSurface(page, "div.main", { outPath: "plan/proof/shell.html" })` at the
   render viewport. It throws on a selector matching nothing; inspect the page rather than guess one. The
   capture lives in **`plan/proof/`**, never `plan/mockups/` — dev-flow refuses any `mockups/*.html` without
   an embedded PNG of the same name, blocking `flow approve`.
2. **One static mock per screen/state** at `.dev-flow/<slug>/plan/mockups/<screen>.html`, reusing the app's
   classes and tokens (start from the controls in `web/design-system/catalog.html`; a control it lacks is a
   requirement of its own) and **linking the real stylesheet**: at plan, the main checkout's
   (`../../../../web/src/styles.css`, never another feature's worktree); **after approve, re-link and
   re-render** against this feature's (`../../worktree/web/src/styles.css`) — the main checkout lacks every
   class the branch adds. Keep mocks under `plan/mockups/` (never `.dev-flow/<slug>/tmp/`, whose extra level
   breaks the `../`).
3. **Render both widths with `scripts/mockup.ts`, never a hand-typed chromium call**, and embed every PNG in
   plan.md:

   ```bash
   bun scripts/mockup.ts <screen>.html --width 1280 --height 900 --out <screen>-1280.png
   bun scripts/mockup.ts <screen>.html --width 390 --height 844 --touch --out <screen>-390.png
   ```

   Name each shot `<screen>-<width>.png`: Approve? checks every screen has one per `mockupWidths` width.
   The touch flag makes the 390 shot a phone (coarse pointer, no hover), so the fingertip density applies; without
   it the phone layout renders at desktop density. A mock's own `<style>` lays things out and sets no colour
   or `font-family` (Approve? refuses one that does): use the tokens (`var(--…)`) and the app's classes.

   It passes `--blink-settings=primaryPointerType=…` so `chrome-headless-shell` reports `(pointer: fine)` /
   `(hover: hover)` — otherwise every fine/hover-gated rule (desktop composer font, hover row actions) and the
   `(pointer: coarse)` blocks silently misapply while the 900px layout still looks plausible.
   `--primaryPointerType=4` is accepted and ignored. It refuses a mock whose stylesheet link does not resolve
   and prints the resolved path — check it before trusting a shot.
4. **Surfaces hidden at a width render blank until un-hidden, per surface:** `.rail` / `nav.rail` is
   `display: none` below 900px (the 390 mock needs an override); `.where-avatar` (the 44px phone header face)
   is hidden from 900px (the 1280 mock needs it). Size tokens (`--rail-w`, `--rail-row`) come from the linked
   stylesheet's `:root`. Quiet blank renders: element ids that miss `getElementById` by a hyphen, and a
   top-level `const` in a classic script creates no element-id global.
5. Name a recommendation and **stop for Approve?** — the approved mock is the spec.

Skip mockups only where a screenshot of the fix explains better (a label, a colour token); say so in the PR.
A state invented after Approve? is still a changed surface (`.dev-flow/project.md`).

**A mockup approves STRUCTURE, never SCALE.** In a redesign mark size tokens provisional, ship geometry first
(no skin), decide scale on the real app, and re-render mocks from the live DOM after each scale change.

## Gate 2 — holistic visual pass after implementing

On the flow's review instance (and again on the merged artifact if the bundle changed), before the
operator's test:
1. Capture every changed surface at both widths: `bun run ui-check` (`.ui-check/`), or Playwright on the
   live stack when the state needs real data (drive a real turn; a ~250 ms DOM-text sampler catches
   transient states). One section: `bun scripts/ui-check.ts --list` / `--section <whole title>` (a word
   inside a title matches nothing, and a filter that matches nothing fails where it stands); one README image:
   `bun scripts/screenshots.ts --shot <name>` (the hero GIF is `--shot demo`; a UI change that shows in
   it gets it re-recorded).
2. Review holistically:
   - the task is doable from what is on screen, no hidden affordances;
   - it reads like its neighbours — type scale, spacing rhythm, icon language, `--control-h`, square theme;
   - nothing clipped, overlapping, or colliding with icons;
   - no horizontal overflow at 390px; long strings truncate mid-string where the tail matters;
   - no needless scrollbars (a one-line textarea with one is the classic);
   - loading/empty/error states exist both ways, and numbers do not jitter.
3. Placement within a few pixels of the mock is fine; a control that reads wrong or an untested state is not.
4. Record surfaces, widths and states in the PR's container-test section. Fix findings before the PR; one
   that changes scope goes back to gate 1.

**When a screenshot is the deliverable** (README image, mockup), also review each element at its rendered
size: a glyph inside a 28px disc is invisible in a 1280x800 full page. Crop from the generator itself (no
PIL/ImageMagick here) — an element capture or a clip at `deviceScaleFactor` 2–3 — and look at both.

## Driving the live app from a script

- **Kill a helper you started with a bracketed `pkill -f` pattern:** `pkill -f '[s]creenshots.ts --serve'`. The
  plain form matches the calling shell too — the bash call's own command line contains the pattern — and kills
  the whole call (exit 143, output lost; one flow lost a 600 s chained re-render this way).
- **Send = `await box.fill("…"); await box.press("Enter")`.** `fill()` alone sends nothing, and the send
  button is `type="submit"`, `disabled` until there is content (an `aria-label` locator times out). On an
  emulated touch viewport Enter is a newline and `Control+Enter` sends.
- **A headless tab cannot drive the BFF-restart resync** (after a scoped `bff` redeploy it never resumes,
  while real LAN tabs do). Prove the resync at unit level and name the operator click in the Verified?
  message.

## Every operator round re-proves and re-sweeps

- Keep the proof shim (layout replica, probes) under `plan/proof/`, never `/tmp`, and **re-run it every
  round** — geometry proven at round 7 is not proven at round 11.
- **Sweep claims, not phrases**, in everything describing the changed surface — code comments, skill
  `description:` frontmatter, `lettuce-ui-conventions`. Grep the geometry ("docked at the foot", "five equal
  slots"); a reworded cousin survives a phrase grep.

## A render claim is a test

`web/src/test/harness.tsx` renders a component or hook in happy-dom (registered by the root `bunfig.toml`,
run by `bun run test`, no stack) — reading a component is not proof of what it renders.
- Name it `*.dom.test.tsx` beside the code; import `{ mount, renderHook, settle, click, type, pick }`.
  `mount`'s handle has `find` / `all` / `byText` / `button` / `text` and fails the test on any React warning.
- Fire events inside `settle(() => …)`; set values with `type`/`pick` (the native value setter React sees).
- Belongs here: what a user sees after an interaction (Save disabled on bad input, a rejected save keeps the
  typed value, a mode switch hides a field) and anything about a *mount* (a hook re-setStating per event).
  Not here: wire shapes and pure logic (`*.test.ts`), pixel layout (`ui-check`).

Layout invariants worth asserting forever belong in `ui-check`.
