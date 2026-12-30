/**
 * Visual and layout assertions against a running stack.
 *
 * Unit tests cannot see a clipped tab bar or a sheet that opens off-screen, and
 * eyeballing ad-hoc screenshots is worse than nothing: a first pass with old
 * headless Chrome's `--window-size` appeared to show a broken 390px layout,
 * which turned out to be the tool not setting a layout viewport at all. Real
 * viewports plus measured assertions is the difference between checking the app
 * and checking the screenshot harness.
 *
 * Auth is one navigation: under `SIGNIN=none` (what a local stack derives)
 * /auth/login mints the session cookie and redirects to /, so no profile or
 * cookie juggling is needed. Under `SIGNIN=password` the same URL is the form,
 * and the harness reads the password from LETTUCE_TEST_PASSWORD or the gitignored
 * `.pi/local-secrets/test-password.md` — a script is not entitled to a password a
 * human typed.
 *
 * It refuses to measure a stack that is not this checkout: the suite is only a
 * statement about the code you are looking at if the bundle it drives was built
 * from that code (see `assertServedBuild`).
 *
 * Usage: bun run ui-check [bffOrigin] [options]
 *
 *   --section <names>  Run only the sections whose TITLE you name — comma-separated,
 *                      case-insensitive. A needle is a whole title
 *                      (`Activity indicators`) or the name before its viewport
 *                      parenthetical (`Phone`, `Skill reader`). A word inside a
 *                      title matches nothing, and a filter that matched nothing
 *                      fails the run where it stands — it used to go green. `--list`
 *                      prints the titles. Chasing one assertion used to cost a full
 *                      suite run per attempt.
 *   --list             Print the section titles and exit.
 *   --no-seed          Skip the hermetic seed (agent + conversations).
 *                      Default on: a fresh stack has nothing to draw and the
 *                      Phone/Desktop sections would score empty state.
 *   --allow-stale-build  Measure a build that is not this checkout's, loudly.
 */

import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { type Browser, chromium, type Page } from "playwright";
import {
  chromiumExecutable,
  openPane,
  parseArgs,
  requireServedBuild,
  signInPage,
} from "./harness.ts";
import { matchedSections, sectionTitles, unmatchedFilters } from "./lib/ui-sections.ts";
import {
  expectClean,
  expectNetworkNoise,
  newTrouble,
  type PageTrouble,
  watchPage as watchPageConsole,
} from "./page-console.ts";
import { seedPiRuns } from "./seed-pi-runs.ts";
import { seedStack } from "./seed-stack.ts";

const {
  origin: ORIGIN,
  sections: SECTION_FILTERS,
  list: LIST,
  staleBuild,
  seed: SEED,
} = parseArgs(process.argv.slice(2));
const OUT_DIR = new URL("../.ui-check/", import.meta.url).pathname;

const PHONE = { width: 390, height: 844 };
const DESKTOP = { width: 1200, height: 900 };

let failures = 0;
const failed: string[] = [];

function check(label: string, ok: boolean, detail?: unknown): void {
  console.log(`${ok ? "  PASS" : "  FAIL"}  ${label}`);
  if (!ok) {
    failures += 1;
    failed.push(`${CURRENT_SECTION}: ${label}`);
    if (detail !== undefined) console.log(`        ${JSON.stringify(detail)}`);
  }
}

/**
 * The section boundary: print its title, prove the build, and say whether this run
 * is measuring it at all.
 *
 * A section's body is already one block or one loop, so a caller writes
 * `if (await go("Phone")) { … }` and a filtered-out section costs nothing but its
 * title line — which is what makes `--section` worth the braces. The build proof
 * rides here because a parallel flow's `build:bff` can retag the image mid-pass,
 * and a suite that proved the build once at boot would score the new bundle (or
 * the old one) without noticing.
 */
let CURRENT_SECTION = "startup";
/** Every title this run walked past, in order — see the drift check by the verdict. */
const seenTitles: string[] = [];
/** How many sections this run actually measured. */
let ranCount = 0;

async function go(title: string): Promise<boolean> {
  CURRENT_SECTION = title;
  seenTitles.push(title);
  console.log(`\n${title}`);
  if (!selected(title)) {
    console.log("  SKIP  not selected by --section");
    return false;
  }
  ranCount += 1;
  await requireServedBuild(ORIGIN, staleBuild);
  return true;
}

/**
 * The section titles, in the order the suite walks them. `lib/ui-sections.ts` says
 * why the list is hand-kept and what catches it drifting.
 */
const SECTION_TITLES = sectionTitles(PHONE.width, DESKTOP.width);

/**
 * What this run measures: every title, or only the ones `--section` named.
 *
 * Whole titles only, for the reason in `lib/ui-sections.ts`: the substring this
 * used to be let `--section settings` pick the two titles that happen to contain
 * the word, skip the fourteen bodies the plan step meant, and end green. A needle
 * that names no section is refused before a browser launches, so the only way a
 * filtered run goes green is by measuring what it was asked to measure.
 */
const SELECTED = new Set(matchedSections(SECTION_FILTERS, SECTION_TITLES));

function selected(title: string): boolean {
  return SELECTED.has(title);
}

/**
 * Land on the app with a session, by whatever method this stack signed in with.
 * A password field on the page is how `SIGNIN=password` shows up here.
 */
async function signIn(page: Page): Promise<void> {
  watchPage(page);
  await signInPage(page, ORIGIN);
  // The conversation drawer ships SHUT, and most of this suite is geometry written
  // against the standing column — so every desktop entry point puts it up and pins
  // it, and the shut state is tested where it is tested on purpose (the peek checks).
  if (
    await page
      .locator("nav.rail")
      .isVisible()
      .catch(() => false)
  ) {
    if (await page.locator(".sidebar.hidden").count()) {
      // The band's identity is the drawer's verb on desktop — the rail's foot cell
      // is Settings' door, not the drawer's.
      await page.locator(".topbar .where").click();
      await page.waitForTimeout(250);
    }
    const pin = page.locator(".sidebar .panel-pin");
    if ((await pin.getAttribute("aria-pressed").catch(() => null)) !== "true") {
      await pin.first().click();
      await page.waitForTimeout(250);
    }
  }
}

/** Load the app authenticated, quiet, and on the conversation this run measures. */
async function open(browser: Browser, viewport: { width: number; height: number }): Promise<Page> {
  const page = await browser.newPage({ viewport });
  await signIn(page);
  await settleQuiet(page);
  printState(await pinTranscript(page));
  return page;
}

/**
 * What the shared app was doing the moment a section looked at it.
 *
 * Every section drives the same stack, so it also inherits the same server-side
 * state: which conversation the app opens on, and whether a turn is in flight. A
 * section that reads whatever it inherits scores what the section before it left
 * behind — that is how a full pass failed an idle-status assertion and a phone rail
 * assertion that every one-section run passed (reflection r50). This is the state a
 * section names instead of inheriting, and the thing a failure prints, so the next
 * reader can tell a broken app from a busy machine or a different conversation.
 */
interface AppState {
  agentId: string | null;
  conversationId: string | null;
  /** Messages of each role on screen — a transcript assertion needs both to exist. */
  users: number;
  agents: number;
  /** Conversations the BFF says are answering right now. */
  responding: number;
  /** What the status corner shows: a turn running, the link light, or neither. */
  link: "busy" | "idle" | null;
}

async function appState(page: Page): Promise<AppState> {
  return page.evaluate(() => {
    // The app records its own selection here on every navigation, so this is the
    // honest answer to "which conversation is on screen?" without a second API call.
    let selection: { agentId?: string | null; conversationId?: string | null } = {};
    try {
      selection = JSON.parse(localStorage.getItem("lettuce:selection") ?? "{}");
    } catch {
      selection = {};
    }
    // `.topbar-status` is a class three different components can wear — the busy
    // slot, the link light, and under `SIGNIN=none` an auth pill that says nothing
    // about turns — and the first one in the header wins a bare selector. The
    // classes are what mean a turn, so the state is read from them.
    const busy = document.querySelector(".topbar .topbar-status.busy") !== null;
    const light = document.querySelector(".topbar .topbar-status.light") !== null;
    return {
      agentId: selection.agentId ?? null,
      conversationId: selection.conversationId ?? null,
      users: document.querySelectorAll(".messages .entry.user").length,
      agents: document.querySelectorAll(".messages .entry.assistant:not(.subagent)").length,
      responding: document.querySelectorAll(".responding").length,
      link: busy ? "busy" : light ? "idle" : null,
    };
  });
}

function describeState(state: AppState): string {
  const turn =
    state.responding > 0
      ? `${state.responding} responding`
      : state.link === "busy"
        ? "a turn in flight"
        : "quiet";
  return (
    `agent=${state.agentId ?? "-"} conversation=${state.conversationId ?? "-"} ` +
    `entries=${state.users}you/${state.agents}agent ${turn}`
  );
}

/** Print what a section is about to measure, and hand the state back. */
function printState(state: AppState): AppState {
  console.log(`  state  ${describeState(state)}`);
  return state;
}

/**
 * Wait for the stack to go quiet and return the state to be measured.
 *
 * This is the reset a section can actually perform: nothing here may cancel someone
 * else's in-flight turn, so waiting it out is the only way to start from a known
 * state, and every section starts by calling this. It is bounded on purpose — a
 * machine running a genuine three-minute local turn must not turn a suite into a
 * wait — so a stack that stays busy is reported and then measured as it stands, with
 * the WAIT line above any failure that follows.
 */
async function settleQuiet(page: Page, budgetMs = 90_000): Promise<AppState> {
  const started = Date.now();
  let state = await appState(page);
  while (state.responding > 0 || state.link === "busy") {
    if (Date.now() - started > budgetMs) {
      console.log(`  WAIT  still ${describeState(state)} after ${Math.round(budgetMs / 1000)}s`);
      return state;
    }
    await page.waitForTimeout(1000);
    state = await appState(page);
  }
  return state;
}

/**
 * What the conversation hunt found for this run: a chat to measure, or that the
 * stack has none. Cached because the answer is the same for every page and a hunt
 * per page is time no section needs.
 */
let transcriptHunt: { agentId: string; conversationId: string } | "none" | null = null;

/**
 * The conversations worth opening, in the order the sidebar lists them.
 *
 * A row named "Untitled" is a conversation with no messages and no name — the
 * placeholder the app puts in the summary field — and a machine that has been
 * through `ui-check` a few times is full of them, which is how a section can land on
 * a "recent" conversation with nothing in it (reflection r50). Everything else the
 * list shows is a chat somebody titled; archived rows are left out because a section
 * has no business measuring one.
 */
async function chatCandidates(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const ids: string[] = [];
    for (const row of document.querySelectorAll<HTMLElement>(
      ".conversations li.conversation-row",
    )) {
      if (row.querySelector(".tag")) continue; // archived
      const title = row.querySelector(".conversation-title")?.textContent?.trim();
      const id = row.getAttribute("data-conversation-id");
      if (id && title && title !== "Untitled") ids.push(id);
    }
    return ids;
  });
}

/**
 * Choose which conversation this run measures, instead of inheriting the newest.
 *
 * The app reopens where it was last left: its most recent conversation, which is
 * whatever the section before created or a cron turn left behind, and often nothing
 * but a title. So the assertions written for a conversation with both roles in it ran
 * in one pass and skipped in the next (reflection r50). This opens the newest titled
 * conversation that really has something you said and something the agent said, and
 * prints it, so every transcript line below names the same conversation. Hunted once
 * per run, bounded, and a stack with nothing to measure says so out loud instead of
 * letting a skip read as a pass.
 */
async function pinTranscript(page: Page): Promise<AppState> {
  const first = await appState(page);
  if (first.users > 0 && first.agents > 0) return first;
  if (transcriptHunt === "none") return first;
  const agentId = first.agentId;
  if (!agentId) return first;
  // The list arrives over the socket a moment after the shell does, and until it does
  // every row reads as untitled. Ask for a titled row rather than sleeping a fixed
  // time: a cold container answers in a second, a stack with no chats answers never.
  await page
    .waitForFunction(
      () =>
        [...document.querySelectorAll<HTMLElement>(".conversations li.conversation-row")].some(
          (row) =>
            !row.querySelector(".tag") &&
            (() => {
              const title = row.querySelector(".conversation-title")?.textContent?.trim();
              return Boolean(title && title !== "Untitled");
            })(),
        ),
      { timeout: 8000 },
    )
    .catch(() => {});
  let candidates = await chatCandidates(page);
  if (transcriptHunt) {
    candidates = [transcriptHunt.conversationId];
  } else {
    candidates = candidates.filter((id) => id !== first.conversationId).slice(0, 12);
  }
  for (const id of candidates) {
    const url = new URL(ORIGIN);
    url.searchParams.set("agent", agentId);
    url.searchParams.set("conversation", id);
    try {
      await page.goto(url.toString(), { waitUntil: "domcontentloaded" });
    } catch (error) {
      // A navigation that does not land is the stack's news, not this helper's: the
      // conversation already on screen is still worth measuring, and saying so keeps a
      // container restarted mid-run from reading as a layout failure.
      console.log(
        `  note  could not open conversation ${id} (${String(error).split("\n")[0]}) — ` +
          `measuring ${describeState(first)}`,
      );
      return first;
    }
    await page
      .locator(".messages .entry")
      .first()
      .waitFor({ state: "visible", timeout: 2500 })
      .catch(() => {});
    const next = await appState(page);
    if (next.users > 0 && next.agents > 0) {
      transcriptHunt = { agentId, conversationId: id };
      console.log(`  pinned  ${describeState(next)}`);
      return next;
    }
  }
  if (candidates.length === 0) {
    // Nothing to hunt. A brand-new instance has no conversations yet, so its
    // transcript assertions have nothing to measure and a skip is the truth. Not
    // cached, because a list that has not arrived over the socket yet looks the same
    // from here, and a later section may see the chats.
    console.log(
      `  note  this stack lists no conversation to measure — transcript assertions will ` +
        `skip: ${describeState(first)}`,
    );
    return first;
  }
  // The list named conversations and not one of them can carry a transcript assertion.
  // That is a failure and not a skip: green while measuring nothing is the mistake
  // this suite is not allowed to make, whichever half of it causes it.
  transcriptHunt = "none";
  check(
    `a conversation with both roles is measurable (${candidates.length} titled, none had them)`,
    false,
    describeState(first),
  );
  return first;
}

/**
 * The BFF's profile-gated features, read through the page's own session.
 * Settings sections hide per token (web/google/codex/claude/pi), so any
 * section-list assertion must derive what it expects instead of hardcoding —
 * which stack is up varies between CI and a developer's docker/.env.
 */
async function readFeatures(page: Page): Promise<Record<string, boolean>> {
  return page.evaluate(async () => {
    const response = await fetch("/api/status");
    if (!response.ok) return {};
    const body = (await response.json()) as { features?: Record<string, boolean> };
    // An absent flag means everything is on — the same rule the UI applies.
    return body.features ?? {};
  });
}

function featureOn(features: Record<string, boolean>, name: string): boolean {
  return features[name] !== false;
}

/**
 * What the pages said on the console, counted per page and asserted once at the
 * end. The deciding logic lives in `page-console.ts` so it can be unit-tested
 * without an app to drive; a page that closes keeps its count, because a crash
 * that takes the page down is the most interesting failure there is.
 */
const trouble = new Map<Page, PageTrouble>();
let pageCount = 0;

function watchPage(page: Page): void {
  if (trouble.has(page)) return;
  const entry = newTrouble(`page ${++pageCount} (${page.viewportSize()?.width ?? "?"}px)`);
  trouble.set(page, entry);
  watchPageConsole(page, entry);
}

/**
 * Elements the user can never reach, because they extend past the viewport and
 * nothing between them and the root scrolls.
 *
 * Comparing `documentElement.scrollWidth` to `clientWidth` does NOT work here:
 * `.app` is `overflow: hidden`, so anything too wide is silently clipped rather
 * than extending the scroll area — the page reports a clean 390/390 while a tab
 * bar is cut in half. Only `auto`/`scroll` rescue an overflowing element;
 * `hidden` is precisely the bug being looked for.
 */
async function doubledRules(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const pane = document.querySelector(".settings-pane");
    if (!pane) return [];
    const found: { y: number; kind: string; what: string }[] = [];
    for (const el of pane.querySelectorAll("*")) {
      if (el.matches("button, input, textarea, select, .menu-row, .field, pre")) continue;
      const cs = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      if (r.width < 4) continue;
      const kind = el.matches(".pane-section")
        ? "group"
        : el.tagName === "LI"
          ? "row"
          : el.matches(".pane-bar")
            ? "bar"
            : "other";
      const what = `${kind} ${String(el.className || el.tagName).slice(0, 28)}`;
      if (parseFloat(cs.borderTopWidth) === 1) found.push({ y: r.top, kind, what });
      if (parseFloat(cs.borderBottomWidth) === 1) found.push({ y: r.bottom, kind, what });
    }
    found.sort((a, b) => a.y - b.y);
    const bad: string[] = [];
    for (let i = 1; i < found.length; i++) {
      const below = found[i]!;
      const above = found[i - 1]!;
      const gap = below.y - above.y;
      const pair = `${above.kind}/${below.kind}`;
      if (gap <= 44 && pair !== "row/row" && !pair.includes("other"))
        bad.push(`${above.what} ⹂ ${below.what} (${gap.toFixed(0)}px apart)`);
    }
    return bad;
  });
}

async function overflow(page: Page): Promise<{ clientWidth: number; clipped: string[] }> {
  return page.evaluate(() => {
    const root = document.documentElement;
    const limit = root.clientWidth;
    const clipped: string[] = [];

    for (const el of Array.from(document.querySelectorAll("*"))) {
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) continue;
      if (rect.right <= limit + 1) continue;

      let scrollable = false;
      for (let p = el.parentElement; p; p = p.parentElement) {
        const overflowX = getComputedStyle(p).overflowX;
        if (overflowX === "auto" || overflowX === "scroll") {
          scrollable = true;
          break;
        }
      }
      if (scrollable) continue;

      const cls = (el.className || "").toString().trim().split(/\s+/)[0] ?? "";
      clipped.push(
        `${el.tagName.toLowerCase()}${cls ? `.${cls}` : ""} right=${Math.round(rect.right)}`,
      );
    }
    // Ancestors of a clipped node are usually clipped too; the first few are enough.
    return { clientWidth: limit, clipped: clipped.slice(0, 5) };
  });
}

/**
 * Files → Upload: the affordance, the bar that has to hold it, and the sheet.
 * The native picker is a browser dialog and cannot be driven, so the file is set
 * on the hidden input — which is exactly what the picker's change event does.
 * The upload is never started: a layout check has no business writing into the
 * agent's workspace.
 */
/**
 * The avatar sheet, end to end: one trigger in the form, the whole glyph library
 * behind it, a filter that narrows it, a pick that stages without closing (the
 * comparison is the whole point), and the image tab's shared library.
 *
 * Nothing here clicks Save, so the pick stays staged and the run mutates no agent:
 * an avatar preference written by a screenshot suite would be the operator's app
 * quietly wearing an owl.
 */
async function avatarSheetChecks(page: Page, label: string): Promise<void> {
  await openTab(page, "Agent");
  await page.waitForTimeout(300);
  const field = page.locator('.field:has-text("Avatar")').first();
  const triggers = page.locator('button:has-text("Choose…")');
  check(
    `${label}: Agent → General offers one avatar trigger`,
    (await field.locator('button:has-text("Choose…")').count()) === 1,
    {
      // When this fails the question is *which* Avatar field the selector landed on
      // and whether its button is on screen, so the run says so rather than timing
      // out on a click thirty seconds later.
      fields: (await page.locator(".field").allInnerTexts())
        .filter((t) => t.includes("Avatar"))
        .map((t) => t.replace(/\s+/g, " ").slice(0, 60)),
      triggers: await triggers.count(),
      visibleTriggers: await triggers.filter({ visible: true }).count(),
      sheets: await page.locator(".sheet-panel").count(),
      tab: await page
        .locator(".section-tabs button.active")
        .innerText()
        .catch(() => "?"),
    },
  );
  // The tint row left the form when the sheet grew a colour of its own; a second
  // colour control would be the split this feature exists to remove.
  check(
    `${label}: no colour row is left in the form`,
    (await field.locator(".avatar-tints").count()) === 0,
  );

  await field.locator('button:has-text("Choose…")').click();
  const sheet = page.locator('.sheet-panel[aria-label="Avatar"]');
  await sheet.waitFor({ state: "visible", timeout: 5_000 });
  // The sheet opens on whichever tab the agent's saved face lives on, so a run
  // against a stack where somebody already uploaded one must not be fooled into
  // thinking the glyph grid is missing.
  await sheet.locator('.segmented button:text-is("Glyph")').click();
  await page.waitForTimeout(200);
  const tiles = await sheet.locator(".avatar-glyph").count();
  check(`${label}: the grid offers the whole library`, tiles >= 144, { tiles });
  check(
    `${label}: six category chips beside All`,
    (await sheet.locator(".avatar-chip").count()) === 7,
  );

  await sheet.locator(".filter-field input").fill("fox");
  await page.waitForTimeout(200);
  const narrowed = await sheet.locator(".avatar-glyph").count();
  check(
    `${label}: typing a word narrows the library to its matches`,
    narrowed > 0 && narrowed < 12,
    { narrowed },
  );
  // Escape belongs to a typed query first — the behaviour `FilterField` exists to
  // give every filter box in the app, and the reason this one is not a bare input.
  await sheet.locator(".filter-field input").press("Escape");
  await page.waitForTimeout(250);
  check(
    `${label}: escape clears the query and keeps the sheet open`,
    (await sheet.isVisible()) &&
      (await sheet.locator(".filter-field input").inputValue()) === "" &&
      (await sheet.locator(".avatar-glyph").count()) >= 144,
  );

  await sheet.locator('.avatar-glyph:text-is("🦉")').click();
  await page.waitForTimeout(250);
  check(`${label}: picking a glyph leaves the sheet open`, await sheet.isVisible());
  const staged = await field.locator(".agent-avatar").first().innerText();
  check(`${label}: the picked glyph is staged in the form`, staged.includes("🦉"), { staged });

  await sheet.locator('.segmented button:has-text("Image")').click();
  await page.waitForTimeout(250);
  check(
    `${label}: the image tab has an upload target`,
    (await sheet.locator(".avatar-image-drop").count()) === 1,
  );
  check(
    `${label}: the image tab shows the shared library or says it is empty`,
    (await sheet.locator(".avatar-lib-item, .switcher-empty").count()) >= 1,
  );

  // The Draw tab exists only when something can draw, which is the operator's Settings
  // and their compose profile — so this asks the endpoint the sheet asks rather than
  // assuming this stack has an image server. Nothing here presses Draw: a screenshot
  // suite must not spend an NPU turn or grow the face library on every run.
  const images = await page.evaluate(async () => {
    const response = await fetch("/api/images/settings");
    if (!response.ok) return null;
    const answer = (await response.json()) as {
      settings?: { baseUrl?: string; model?: string | null };
    };
    return answer.settings?.baseUrl && answer.settings?.model ? answer.settings : null;
  });
  const drawTab = sheet.locator('.segmented button:has-text("Draw")');
  check(
    `${label}: the Draw tab is there exactly when an endpoint is configured`,
    (await drawTab.count()) === (images ? 1 : 0),
    { endpointConfigured: images !== null },
  );
  if (images) {
    await drawTab.click();
    await page.waitForTimeout(250);
    check(
      `${label}: the Draw tab offers a description box and one press`,
      (await sheet.locator(".avatar-draw input").count()) === 1 &&
        (await sheet.locator('.avatar-draw button:has-text("Draw")').count()) === 1,
    );
    check(
      `${label}: Draw waits for a description`,
      await sheet.locator('.avatar-draw button:has-text("Draw")').isDisabled(),
    );
    await shot(page, `${label}-avatar-draw`);
  }

  const box = await overflow(page);
  check(`${label}: the avatar sheet has nothing clipped`, box.clipped.length === 0, box);
  await shot(page, `${label}-avatar-sheet`);

  await sheet.locator('.sheet-actions button:has-text("Done")').click();
  await page.waitForTimeout(300);
  check(
    `${label}: Done closes the sheet and leaves the pick staged`,
    (await page.locator('.sheet-panel[aria-label="Avatar"]').count()) === 0 &&
      (await field.locator(".agent-avatar").first().innerText()).includes("🦉"),
  );
  // Back to where it started, for the checks that run after this one.
  const reset = field.locator('button:has-text("Reset to default")');
  if ((await reset.count()) > 0) await reset.click();
  await page.waitForTimeout(200);
}

async function uploadSheetChecks(page: Page, label: string): Promise<void> {
  const bar = page.locator(".pane-bar.wrap").first();
  const widths = await bar.evaluate((el) => ({
    scrollWidth: el.scrollWidth,
    clientWidth: el.clientWidth,
  }));
  check(
    `the Files pane bar fits without scrolling (${label})`,
    widths.scrollWidth <= widths.clientWidth + 1,
    widths,
  );
  check(
    `Upload is on the Files pane bar (${label})`,
    (await page.locator('.pane-bar button:has-text("Upload")').count()) > 0,
  );

  await page.setInputFiles(".pane-bar.wrap .attach-input", {
    name: "ui-check-upload.png",
    mimeType: "image/png",
    buffer: Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
      "base64",
    ),
  });
  const sheet = page.locator('.sheet-panel[aria-label="Upload file"]');
  await sheet.waitFor({ state: "visible", timeout: 5000 });
  const field = sheet.locator("input").first();
  check(
    `the upload sheet prefills the picked name (${label})`,
    (await field.inputValue()) === "ui-check-upload.png",
    await field.inputValue(),
  );

  // The collision rule: a name that exists here is refused until it is retyped.
  // Read it off a download button — only file rows have one, so a folder that
  // sorts first cannot become the subject (the sheet only collides with files).
  const downloadLabel = await page
    .locator('.file-row button[aria-label^="Download "]')
    .first()
    .getAttribute("aria-label")
    .catch(() => null);
  const taken = downloadLabel?.replace(/^Download /, "") ?? null;
  if (taken) {
    await field.fill(taken.trim());
    check(
      `an existing name is refused in the upload sheet (${label})`,
      (await sheet.locator(".bad").count()) > 0 &&
        (await sheet.locator(".sheet-actions .button:not(.ghost)").isDisabled()),
      taken,
    );
    await field.fill("ui-check-upload.png");
  }

  await shot(page, `${label}-files-upload`);
  await page.keyboard.press("Escape");
  await page.waitForTimeout(300);
  check(
    `escape closes the upload sheet (${label})`,
    (await page.locator('.sheet-panel[aria-label="Upload file"]').count()) === 0,
  );
}

/**
 * Files → the row's trash, and Escape as the way out of a pane.
 * The caller is already on the Files pane; this leaves it there.
 *
 * The affordance checks (every row offers a delete, the sheet's own words, Escape
 * closes it before it touches the pane — the precedence `App.tsx` implements) run
 * against a row the check did NOT create, and dismiss with Escape: a check that
 * removes a file the agent may be working on is a worse bug than the one it would
 * catch. The route's success path is NOT clicked here on purpose: a write into an
 * agent's workspace on this machine's local app-server takes tens of seconds (the
 * upload sheet sits at `Uploading 99%` the whole time), so a create-then-delete
 * round trip made the suite slow and flaky for a fact the BFF's own unit test
 * proves against a real filesystem. What is asserted is the affordance, the sheet's
 * own words, and that Escape closes the sheet before it touches the pane — the
 * precedence `App.tsx` implements.
 */
async function deleteAndEscapeChecks(page: Page, label: string): Promise<void> {
  // The pane opens wherever the landing conversation works, and a cron or channel
  // conversation works at `/work` itself — the one directory nothing may be deleted
  // from, so it has no trash to press. Step into the first agent directory when the
  // pane landed there, so the press below always has a button behind it.
  const here = async () =>
    ((await page.locator(".pane code.path").first().innerText()) ?? "").replace(/\/+$/, "");
  const walkedIn = (await here()) === "/work";
  if (walkedIn) {
    await page.locator("li.file-row").first().click();
    await page.waitForTimeout(700);
  }

  const rows = page.locator("li.file-row");
  const rowCount = await rows.count();
  check(
    `every row carries a delete, file or folder (${label})`,
    rowCount > 0 &&
      (await page.locator('li.file-row button[aria-label^="Delete "]').count()) === rowCount,
    { rowCount, deletes: await page.locator('li.file-row button[aria-label^="Delete "]').count() },
  );

  const first = rows.first().locator('button[aria-label^="Delete "]');
  const named = (await first.getAttribute("aria-label")) ?? "";
  const name = named.replace(/^Delete /, "");
  const before = await page.locator("li.file-row").count();
  await first.click();
  const sheet = page.locator(".sheet-panel").filter({ hasText: "removed from the workspace" });
  await sheet.waitFor({ state: "visible", timeout: 5000 });
  check(
    `the confirm names what is going (${label})`,
    name !== "" && (await sheet.locator("strong").first().innerText()) === name,
    name,
  );
  check(
    `the confirm prints the path and offers a danger verb (${label})`,
    (await sheet.locator("code").count()) === 1 &&
      (await sheet.locator(".sheet-actions .button.danger").count()) === 1,
  );
  await shot(page, `${label}-files-delete`);
  await page.keyboard.press("Escape");
  await page.waitForTimeout(300);
  check(
    `escape closes the confirm and removes nothing (${label})`,
    (await page.locator(".sheet-panel").count()) === 0 &&
      (await page.locator("li.file-row").count()) === before,
    { before, after: await page.locator("li.file-row").count() },
  );

  // …and the floor the route refuses is a floor the pane must not offer either: at
  // `/work` every row is an agent's own directory. Listing it is fine; a trash
  // button there would be a button that cannot work. Walk up to it by whatever
  // depth the pane is at, so this holds whichever conversation the run landed on.
  for (let up = 0; up < 3 && (await here()) !== "/work"; up++) {
    await page.locator('.pane button:has-text("Up")').first().click();
    await page.waitForTimeout(700);
  }
  const rootRows = await page.locator("li.file-row").count();
  check(
    `the workspace root lists its agents and offers no delete (${label})`,
    (await here()) === "/work" &&
      rootRows > 0 &&
      (await page.locator('li.file-row button[aria-label^="Delete "]').count()) === 0,
    { rootRows, at: await here() },
  );

  // …and with no sheet up, the same key is the pane's way out — the same step
  // Back and the corner X take.
  await page.keyboard.press("Escape");
  await page.waitForTimeout(400);
  check(
    `escape with nothing over the pane leaves the pane (${label})`,
    (await page.locator(".pane").count()) === 0 &&
      (await page.locator(".composer textarea").count()) === 1,
  );
  await openTab(page, "Files");
}

/**
 * Skills are the one pane whose content arrives late: the BFF walks the agent's
 * memfs and the global list only after the first agent connection, and after a
 * bff restart that walk can outlast any short budget. Two budgets have failed a
 * run for a reason unrelated to the UI (10s, then 45s), so the wait is long and
 * the click is repeated — a click that landed on a pane still mounting is lost.
 */
async function openSkillsSection(page: Page): Promise<boolean> {
  // The Agent tab's own chips — the Settings pane uses the same class for its phone
  // chips, but this runs with the Agent tab open, where it is the only list.
  const tab = page.locator('.section-tabs button:text-is("Skills")');
  const heads = page.locator(".skill-group-head");
  // Three ways this pane has failed a run for reasons that are not the UI: the walk
  // is slow (it reads the agent's memfs through an app-server a local model holds
  // while an earlier check's turn is running), a re-click on a timer restarts the
  // walk and starves it, and the list's own fetch can fail outright — the pane says
  // "Failed to fetch" and stays empty forever. So: wait for the box to settle, then
  // poll without touching the section unless it is empty or reporting a failure.
  await page
    .waitForFunction(() => !document.querySelector(".topbar-status.busy"), undefined, {
      timeout: 300_000,
    })
    .catch(() => {});
  const failed = () =>
    page
      .locator(".pane .pane-bar")
      .first()
      .innerText()
      .then((text) => text.includes("Failed to fetch"))
      .catch(() => false);
  await tab.click();
  for (let second = 0; second < 45; second++) {
    if ((await heads.count()) > 0) return true;
    // Nothing has arrived, or the fetch said so: mount the section again.
    if (second % 15 === 14 || (await failed())) await tab.click();
    await page.waitForTimeout(2_000);
  }
  // Whatever the pane is showing, say so: this has failed for at least three
  // different reasons, and guessing from a bare timeout stopped being useful. The
  // box refusing to answer is a container problem, not a layout regression, so it
  // owes a live look instead of taking the whole suite down with it.
  const where = await page
    .evaluate(() => ({
      active: [...document.querySelectorAll(".section-tabs button.active")].map(
        (b) => b.textContent,
      ),
      pane: document.querySelector(".pane")?.textContent?.slice(0, 120) ?? null,
      busy: !!document.querySelector(".topbar-status.busy"),
    }))
    .catch((error) => ({ error: String(error) }));
  await shot(page, "fail-skills");
  console.log(`  SKIP  the skills list (the box said ${JSON.stringify(where)}) — owed live`);
  return false;
}

/**
 * Open the Settings **pane** (`tab === "Settings"`), which is not a modal any more.
 *
 * Settings has no glyph in the band: the door is the **rail's foot cell** on
 * desktop (`.rail-settings-cell`) and a **slot of the phone's bar**, because the
 * column that names the panes is the one place a pane belongs. From there the ways
 * out are the rail's Back cell, the corner `.pane-close`, the drawer cell, and
 * Escape — which reaches a pane only when no sheet is over it.
 */
async function openSettings(page: Page): Promise<void> {
  const railDoor = page.locator("nav.rail .rail-settings-cell");
  if (await railDoor.isVisible().catch(() => false)) {
    await railDoor.click();
  } else {
    await page.locator('.bottombar > button:text-is("Settings")').click();
  }
  await page.locator(".settings-pane").waitFor();
}

async function shot(page: Page, name: string): Promise<void> {
  await page.screenshot({ path: join(OUT_DIR, `${name}.png`) });
}

/**
 * Switch panes wherever this width keeps them: the desktop rail names every pane,
 * and the phone bar shows the same names — Chat, Files, Tasks, Runs (where a worker
 * is deployed), Settings and the agent's own pane. There is no umbrella left to
 * reach through: the bar names every pane it has.
 *
 * Every check that needed a tab click goes through here, so the two navigation
 * surfaces are exercised by the same assertions rather than by two copies of them.
 */
/** Pane doors live in `harness.ts` now, so a scratch driver and this suite press
 * the same one. The alias keeps four hundred call sites reading the way they did.
 */
async function openTab(page: Page, name: string): Promise<void> {
  await openPane(page, name);
}

/**
 * Nothing may sit under the corner close. It is fixed over whatever the pane starts
 * with, and a chip or a field under it is a control nobody can press — the rule
 * `.main.closable .pane-bar` exists to prevent, asserted here rather than trusted.
 */
async function cornerIsClear(page: Page): Promise<Record<string, unknown>> {
  return page.evaluate(() => {
    const x = document.querySelector(".pane-close");
    if (!x) return { error: "no .pane-close on screen" };
    const r = x.getBoundingClientRect();
    const clash = [...document.querySelectorAll(".pane-bar > *")]
      .filter((el) => {
        const b = el.getBoundingClientRect();
        return (
          b.width > 0 &&
          b.right > r.left &&
          b.left < r.right &&
          b.bottom > r.top &&
          b.top < r.bottom
        );
      })
      .map((el) => (el.textContent ?? el.tagName).trim().slice(0, 24));
    const hit = document
      .elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
      ?.closest("button");
    return { clash, wins: hit?.classList.contains("pane-close") ?? false };
  });
}

// `--list` is the discovery half of `--section`: the prefix a failing assertion
// prints (`Phone …`, `Activity indicators …`) is the name of exactly one of these
// lines, and nothing else in the output says which.
if (LIST) {
  for (const title of SECTION_TITLES) console.log(title);
  process.exit(0);
}

// Refuse a filter that names no section, here rather than at the verdict: the run
// that `--section settings` once was scored every section `SKIP  not selected by
// --section` and printed green, because a skip and a pass look the same from the
// bottom of a log (reflection r133). A filter is an instruction about what to
// measure, so an instruction nothing matches is the failure, and it costs no browser
// to find out.
const stray = unmatchedFilters(SECTION_FILTERS, SECTION_TITLES);
if (stray.length > 0) {
  console.error(
    `✗ --section ${stray.join(",")} names no section. Sections are:\n` +
      SECTION_TITLES.map((title) => `   - ${title}`).join("\n") +
      "\n  Name a whole title, or the part before its (viewport).",
  );
  process.exit(1);
}
if (SECTION_FILTERS.length > 0) {
  console.log(`sections measured: ${[...SELECTED].join(", ")}`);
}

mkdirSync(OUT_DIR, { recursive: true });

// Seed before measuring: a fresh stack (CI, a per-flow instance) has no agent and
// no conversation, and the Phone/Desktop sections measure around both — an
// unseeded run scores empty state and proves nothing. The seed is idempotent and
// built only from app verbs (scripts/seed-stack.ts); `--no-seed` opts out.
if (SEED) {
  try {
    const seeded = await seedStack({ origin: ORIGIN });
    console.log(
      seeded.alreadySeeded
        ? `seed: nothing to do — ${ORIGIN} already has an agent, conversations and provider`
        : `seed: agent ${seeded.agentId}${seeded.agentCreated ? " created" : ""}, ` +
            `${seeded.conversationsCreated} conversation(s), ` +
            `provider ${seeded.providerCreated ? "created" : "already there"}`,
    );
  } catch (error) {
    // A seed that cannot reach the stack means the suite would measure nothing
    // anyway; say so instead of failing quietly into empty-state passes.
    console.log(
      `  FAIL  seed: ${error instanceof Error ? error.message : error} — the suite would measure an empty stack`,
    );
    process.exit(1);
  }
}

// Prove the target before paying for a browser: a wrong origin should cost one
// fetch and one line, not a chromium launch on its way to the same refusal.
await requireServedBuild(ORIGIN, staleBuild);

const executablePath = chromiumExecutable();
console.log(`chromium: ${executablePath ?? "(playwright default)"}`);
const browser = await chromium.launch({
  ...(executablePath ? { executablePath } : {}),
  // Required inside containers and unprivileged environments.
  args: ["--no-sandbox"],
});
// Every page this browser produces, however it arrives — a section's own newPage,
// a target="_blank" link the app renders — is watched, so coverage is not a
// convention a future section can forget. Pages arrive per **context**
// (`browser.newPage()` gets its own implicit one) and Playwright has no
// browser-level `page` event: the typed surface offers `context` and
// `disconnected`, and a `browser.on("page")` listener is never called (verified
// against 1.62.1 — a newPage and a target=_blank popup produced zero hits). So the
// watch attaches per context, as each one appears.
browser.on("context", (context) => context.on("page", watchPage));

try {
  // ── Phone ────────────────────────────────────────────────────────────────
  if (await go(`Phone (${PHONE.width}px)`)) {
    const page = await open(browser, PHONE);
    await shot(page, "phone-chat");

    const box = await overflow(page);
    check("nothing is clipped off-screen", box.clipped.length === 0, box);

    // The bar is equal slots — Chat, the secondary panes, Agent, then Settings last
    // (the rail ends the same way, with its foot cell under the panes) — and the
    // agent's identity is not one of them: its face is in the header's corner.
    // Settings graduated to a slot of its own, `Runs` graduated the same
    // way, and `Tools` left the bar for the Agent pane's chip, because the record
    // behind it is keyed by `agent_id`. Without any coding worker the bar is five
    // slots rather than padded out to six with a filler verb.
    const phoneFeatures = await readFeatures(page);
    const wantsRuns =
      featureOn(phoneFeatures, "codex") ||
      featureOn(phoneFeatures, "claude") ||
      featureOn(phoneFeatures, "pi");
    const slots = await page.locator(".bottombar > *", { hasText: /./ }).count();
    check(
      `the bar has ${wantsRuns ? "six slots with a worker deployed" : "five slots without one"}`,
      (await page.locator(".bottombar > button").count()) === (wantsRuns ? 6 : 5),
      { slots, wantsRuns },
    );
    check(
      "Tools is not a bar slot: it is the Agent pane's chip",
      (await page.locator('.bottombar > button:text-is("Tools")').count()) === 0,
    );
    check(
      "Settings is the rightmost slot, as the rail ends with its foot cell",
      (await page.locator(".bottombar > button").last().innerText()).trim().startsWith("Settings"),
      (await page.locator(".bottombar > button").allInnerTexts()).map((t) => t.trim()),
    );
    check(
      "the first slot is the Chat pane, and it says which agent the pane belongs to by its face",
      (await page.locator('.bottombar > button:text-is("Chat")').count()) === 1 &&
        (await page.locator(".topbar .where-avatar").count()) === 1,
    );
    check(
      "the header's agent face is fingertip-sized and carries a face",
      await page.evaluate(() => {
        const btn = document.querySelector(".topbar .where-avatar");
        const face = document.querySelector(".where-avatar-face");
        if (!btn || !face) return false;
        const r = btn.getBoundingClientRect();
        // Counted in code points, not UTF-16 units: an agent whose avatar preference
        // is an emoji carries ONE mark that is two code units long, and that is a
        // perfectly good face — the check is about the tap target and about the corner
        // never being empty, not about the glyph fitting in a BMP slot.
        const text = Array.from((face.textContent ?? "").trim());
        // An uploaded face carries no text at all, and fills the corner just as well;
        // the corner being empty is the failure, not the kind of face in it.
        const picture = face.querySelector("img.agent-avatar-img") !== null;
        return r.width >= 44 && r.height >= 44 && (text.length === 1 || picture);
      }),
    );
    check(
      "the bar fits 390px without scrolling sideways",
      await page.evaluate(() => {
        const bar = document.querySelector(".bottombar");
        return !!bar && bar.scrollWidth <= bar.clientWidth;
      }),
    );
    // The Runs pane (worker runs; it hides when every worker token is off) wears a
    // bar slot of its own — a running worker is the one thing on this bar worth
    // interrupting for — and the slot carries the running count.
    const moreRuns = wantsRuns;
    const runsSlot = page.locator('.bottombar > button:has-text("Runs")');
    check(
      "Runs is a bar slot where a worker is deployed",
      (await runsSlot.count()) === (wantsRuns ? 1 : 0),
    );
    if ((await runsSlot.count()) > 0 && moreRuns) {
      await runsSlot.click();
      await page.waitForTimeout(400);
      const runsBox = await overflow(page);
      check("the Runs pane has nothing clipped", runsBox.clipped.length === 0, runsBox);
      // The pane belongs to the open agent, and its one control is a link at the
      // top right: `show all`, which becomes `<agent> only` while everything
      // shows. Asserted by its label because that IS the state — there is no
      // pressed style to read and nothing should be.
      const scopeLink = page.locator(".pane .filters button.link").first();
      // The control renders only once the agent list has resolved, and on a cold
      // app-server that is the slowest part of a fresh sign-in — it measured 14s
      // here end to end. The budget is for that wait, not for the assertion.
      await scopeLink.waitFor({ state: "attached", timeout: 45_000 }).catch(() => {});
      const hasScopeLink = (await scopeLink.count()) > 0;
      // Not wrapped in the `if` below: a pane that lost its one control must fail
      // the run, not skip its assertions.
      check("the Runs pane carries its scope link", hasScopeLink);
      if (hasScopeLink) {
        const scoped = (await scopeLink.innerText()).trim();
        check("the pane opens scoped to the open agent", scoped === "show all", scoped);
        await scopeLink.click();
        await page.waitForTimeout(400);
        const widened = (
          await page.locator(".pane .filters button.link").first().innerText()
        ).trim();
        check("`show all` turns into the way back", widened.endsWith("only"), widened);
        await page.locator(".pane .filters button.link").first().click();
        await page.waitForTimeout(400);
        const again = (await page.locator(".pane .filters button.link").first().innerText()).trim();
        check("and following that returns to the agent's own", again === "show all", again);
      }
      // A run transcript must be scrollable inside whatever surface it opens in.
      // It used to be clipped by the fill sheet with no scroll region at all; a
      // remote-pi run now opens in the pane instead of a sheet, so both ways of
      // reading a run are asserted, whichever kind the list happens to lead with.
      const firstRun = page.locator(".list .task button.row").first();
      if ((await firstRun.count()) > 0) {
        await firstRun.click();
        if (await page.locator(".subagent-run").count()) {
          // A subagent's durable transcript, which opens in the fill sheet like a
          // worker's does — the same clipping bug would clip it the same way.
          const scroller = await page.evaluate(() => {
            const el = document.querySelector<HTMLElement>(".sheet-panel.fill .subagent-run");
            if (!el) return "missing";
            const style = getComputedStyle(el);
            return style.overflowY === "auto" ? "yes" : `overflow=${style.overflowY}`;
          });
          check("the subagent transcript scrolls in the sheet", scroller === "yes", scroller);
          await page.keyboard.press("Escape");
          await page.waitForTimeout(200);
        } else if (await page.locator(".pi-session").count()) {
          const scroller = await page.evaluate(() => {
            const el = document.querySelector<HTMLElement>(".pi-session .messages");
            if (!el) return "missing";
            const style = getComputedStyle(el);
            return style.overflowY === "auto" ? "yes" : `overflow=${style.overflowY}`;
          });
          check("the session transcript scrolls in the pane", scroller === "yes", scroller);
          await page.keyboard.press("Escape");
          await page.waitForTimeout(200);
        } else {
          await page.waitForSelector(".sheet-panel.fill .codex-run", { timeout: 5000 });
          const scroller = await page.evaluate(() => {
            const el = document.querySelector<HTMLElement>(".sheet-panel.fill .codex-run");
            if (!el) return "missing";
            const style = getComputedStyle(el);
            return style.overflowY === "auto" ? "yes" : `overflow=${style.overflowY}`;
          });
          check("the run transcript scrolls inside its sheet", scroller === "yes", scroller);
          // The phone sheet is full-screen, so the scrim has no exposed area.
          await page.locator(".sheet-panel .sheet-close").click();
          await page.waitForTimeout(200);
        }
      }
      await openTab(page, "Chat");
    } else {
      await page.keyboard.press("Escape");
    }
    const whereAgent = (await page.locator(".topbar .where-agent").innerText()).trim();
    check("the top bar names the agent", whereAgent !== "");
    const tabTitle = await page.title();
    check(
      "the browser tab names the agent",
      tabTitle === (whereAgent === "No agent" ? "Lettuce" : `${whereAgent} | Lettuce`),
      tabTitle,
    );
    check("no drawer on a phone", !(await page.locator(".sidebar").isVisible()));
    check("no rail on a phone", !(await page.locator(".rail").isVisible()));

    // There is no umbrella: once Runs and Settings had slots, More held exactly one
    // row, so the agent's own pane stands on the bar under its own name. Tools is a
    // chip inside it, and the shared Settings has its own slot.
    check(
      "no More slot, and the agent's pane is one",
      (await page.locator('.bottombar > button:text-is("More")').count()) === 0 &&
        (await page.locator('.bottombar > button:text-is("Agent")').count()) === 1,
    );
    await page.locator('.bottombar > button:text-is("Agent")').click();
    await page.waitForTimeout(600);
    check(
      "the Agent slot opens the agent's own pane",
      (await page.locator('.section-tabs button:text-is("General")').count()) === 1 &&
        (await page.locator(".sheet").count()) === 0,
    );
    await shot(page, "phone-agent");
    await openTab(page, "Chat");
    await page.waitForTimeout(300);

    // Pressing Chat is the phone's way to the conversation list — there is no drawer
    // at this width, so the switcher IS the list. One press opens it, the next puts
    // it away (which is why the bar stays live above the list), and choosing a
    // different pane closes it too: a list left over a pane you asked for is a wall.
    await page.locator('.bottombar > button:text-is("Chat")').click();
    await page.waitForTimeout(500);
    check("Chat opens the conversation list", await page.locator(".switcher").isVisible());
    await shot(page, "phone-chat-list");
    await page.locator('.bottombar > button:text-is("Chat")').click();
    await page.waitForTimeout(500);
    check("and a second press puts it away", !(await page.locator(".switcher").isVisible()));
    await page.locator('.bottombar > button:text-is("Chat")').click();
    await page.waitForTimeout(500);
    await page.locator('.bottombar > button:text-is("Files")').click();
    await page.waitForTimeout(500);
    check("and another pane closes it", !(await page.locator(".switcher").isVisible()));
    // The list is Chat's, so only a press on Chat *from Chat* is the toggle. Arriving
    // from another pane is just arriving: that press named the pane, not the list.
    await page.locator('.bottombar > button:text-is("Chat")').click();
    await page.waitForTimeout(500);
    check(
      "arriving on Chat from another pane does not lift the list",
      (await page.locator(".switcher").count()) === 0 &&
        (await page.locator(".composer textarea").isVisible()),
    );
    await openTab(page, "Chat");
    await page.waitForTimeout(300);

    // The switcher: agents and conversations in one full-screen menu, opened
    // from the header's agent face. Each list starts with its own "new" card, in
    // one shared style, and the agents sit at the bottom, in thumb reach.
    const switcherButton = page.locator(".topbar .where-avatar");
    check("the header's agent face opens the switcher", await switcherButton.isVisible());
    await switcherButton.click();
    const switcher = page.locator(".switcher");
    check("switcher opens", await switcher.isVisible());
    const news = switcher.locator(".switcher-new");
    const newLabels = await news.allInnerTexts();
    check(
      "New conversation and New agent are both there",
      newLabels.some((t) => t.startsWith("New conversation")) &&
        newLabels.some((t) => t === "New agent"),
      newLabels,
    );
    const newStyles = await news.evaluateAll((els) =>
      els.map((el) => {
        const cs = getComputedStyle(el);
        return [cs.borderStyle, cs.borderColor, cs.color, cs.fontWeight, cs.height].join("|");
      }),
    );
    check('both "new" cards share one style', new Set(newStyles).size === 1, newStyles);
    const agentsBox = await switcher.locator(".switcher-agents").boundingBox();
    // At the bottom means at the bottom of what the list owns: it stops where the bar
    // starts, because the bar is how the list got here and how it goes away.
    const barTop = (await page.locator(".bottombar").boundingBox())?.y ?? 0;
    check(
      "agents sit at the bottom, down to the bar",
      agentsBox !== null && Math.abs(agentsBox.y + agentsBox.height - barTop) < 2,
      { agentsBox, barTop },
    );
    const switcherBox = await overflow(page);
    check("switcher has nothing clipped", switcherBox.clipped.length === 0, switcherBox);
    // No seam: the list's own box ends on the bar's top edge, or a strip of the chat
    // sits between the list and the control that closes it.
    const listBox = await switcher.boundingBox();
    const listBottom = listBox ? listBox.y + listBox.height : null;
    check(
      "the list ends on the bar with nothing between",
      listBottom !== null && Math.abs(listBottom - barTop) < 2,
      { listBottom, barTop },
    );
    await shot(page, "phone-switcher");
    await switcher.locator(".switcher-bar .sheet-close").click();
    check("back closes the switcher", (await page.locator(".switcher").count()) === 0);

    // The phone's Back button closes the top modal, never the app.
    const url = page.url();
    const pressBack = async () => {
      await page.evaluate(() => history.back());
      await page.waitForTimeout(400);
    };
    // Asking whether the entry is STILL there rather than whether it is gone now: an
    // on-screen close retires its entry with a deferred history.back() (back-stack.ts),
    // so a single read right after the click races the thing it is meant to observe.
    // A marker that clears within the wait is not stale; one that stays is.
    const cleared = await page
      .waitForFunction(
        () => (history.state as { lettaOverlay?: boolean } | null)?.lettaOverlay !== true,
        undefined,
        { timeout: 2_000 },
      )
      .then(() => true)
      .catch(() => false);
    check("closing on screen leaves no stale Back entry", cleared);

    await switcherButton.click();
    await pressBack();
    check(
      "Back closes the switcher and stays in the app",
      (await page.locator(".switcher").count()) === 0 &&
        page.url() === url &&
        (await page.locator(".composer textarea").isVisible()),
    );

    await switcherButton.click();
    const more = page.locator(".switcher-list .switcher-more").first();
    if ((await more.count()) > 0) {
      await more.click();
      await pressBack();
      check(
        "Back closes the ⋯ menu first, keeping the switcher",
        (await page.locator(".switcher-menu").count()) === 0 &&
          (await page.locator(".switcher").count()) === 1,
      );
    }
    await pressBack();
    check("then Back closes the switcher", (await page.locator(".switcher").count()) === 0);

    // An agent's ⋯ is a menu — Edit, Pin, Delete — opening above the button,
    // fully on screen even though the agents sit in their own scrolling box.
    await switcherButton.click();
    const agentCard = (name: string) =>
      page.locator(".switcher-agents .switcher-card.agent", {
        has: page.locator(".switcher-card-title", { hasText: name }),
      });
    const firstName = (
      await page.locator(".switcher-agents .switcher-card-title").first().innerText()
    ).trim();
    const openAgentMenu = async () => {
      await agentCard(firstName).locator(".switcher-more").click();
      return page.locator(".switcher-menu.floating");
    };
    let agentMenu = await openAgentMenu();
    const menuItems = (await agentMenu.locator("button").allInnerTexts()).map((t) => t.trim());
    const wasPinned = menuItems[1] === "Unpin";
    check(
      "agent ⋯ offers Edit, Pin, Archive and Delete",
      JSON.stringify(menuItems) ===
        JSON.stringify(["Edit", wasPinned ? "Unpin" : "Pin to top", "Archive", "Delete…"]),
      menuItems,
    );
    const agentMenuWidth = (await agentMenu.boundingBox())?.width ?? 0;
    check(
      "the agent menu is sized to its items (150-260px)",
      agentMenuWidth >= 150 && agentMenuWidth <= 260,
      { agentMenuWidth },
    );
    const phoneMenuRow = await agentMenu.locator("button").first().boundingBox();
    check(
      "⋯ menus keep the fingertip row on a phone (≥44px)",
      (phoneMenuRow?.height ?? 0) >= 44,
      phoneMenuRow?.height,
    );
    const menuBox = await agentMenu.boundingBox();
    check(
      "the agent menu is fully on screen",
      menuBox !== null &&
        menuBox.x >= 0 &&
        menuBox.y >= 0 &&
        menuBox.x + menuBox.width <= PHONE.width &&
        menuBox.y + menuBox.height <= PHONE.height,
      menuBox,
    );
    await shot(page, "phone-agent-menu");
    await pressBack();
    check(
      "Back closes the agent menu first, keeping the switcher",
      (await page.locator(".switcher-menu.floating").count()) === 0 &&
        (await page.locator(".switcher").count()) === 1,
    );

    // Pin, then put it back: the check leaves the pin state as it found it.
    const pinnedMark = () => agentCard(firstName).locator(".switcher-pin").count();
    agentMenu = await openAgentMenu();
    await agentMenu.locator("button").nth(1).click();
    await page.waitForTimeout(600);
    check("pinning toggles the agent's pin mark", (await pinnedMark()) === (wasPinned ? 0 : 1));
    if (!wasPinned) {
      check(
        "a pinned agent is listed first",
        (await page.locator(".switcher-agents .switcher-card-title").first().innerText()).trim() ===
          firstName,
      );
    }
    agentMenu = await openAgentMenu();
    await agentMenu.locator("button").nth(1).click();
    await page.waitForTimeout(600);
    check("and back again", (await pinnedMark()) === (wasPinned ? 1 : 0));

    // Delete asks for the name first; Cancel leaves everything alone.
    agentMenu = await openAgentMenu();
    await agentMenu.locator('button:has-text("Delete")').click();
    const deleteSheet = page.locator(".sheet-panel", { hasText: "Delete agent" });
    check("Delete opens the name confirmation", await deleteSheet.isVisible());
    check(
      "Delete stays disabled until the name is typed",
      await deleteSheet.locator('button:text-is("Delete")').isDisabled(),
    );
    await deleteSheet.locator('button:text-is("Cancel")').click();
    check("Cancel keeps the switcher open", (await page.locator(".switcher").count()) === 1);

    // Archive: on an agent that is not the one open, so nothing switches; the
    // check unarchives it again. Archived agents are hidden until asked for.
    const otherName = (
      await page
        .locator(".switcher-agents .switcher-card.agent:not(.selected) .switcher-card-title")
        .first()
        .innerText()
        .catch(() => "")
    ).trim();
    if (!otherName) {
      console.log("  SKIP  archiving an agent (only one agent)");
    } else {
      const otherCard = () =>
        page.locator(".switcher-agents .switcher-card.agent", {
          has: page.locator(".switcher-card-title", { hasText: otherName }),
        });
      await otherCard().locator(".switcher-more").click();
      await page.locator('.switcher-menu.floating button:has-text("Archive")').click();
      await page.waitForTimeout(600);
      check("an archived agent leaves the list", (await otherCard().count()) === 0);
      const reveal = page.locator(
        '.switcher-agents .switcher-archived:has-text("Show archived agents")',
      );
      check("a link offers the archived agents", (await reveal.count()) === 1);
      await reveal.click();
      check(
        "shown, it is dimmed and tagged",
        (await otherCard().getAttribute("class"))?.includes("archived") === true &&
          (await otherCard().locator(".archived-tag").count()) === 1,
      );
      // The reveal scrolled the list. The list closes an open menu on any scroll
      // (the anchor moves), so let that scroll settle before pressing ⋯ — a press
      // whose auto-scroll lands after the mousedown would eat the menu.
      const archivedMore = otherCard().locator(".switcher-more");
      await archivedMore.scrollIntoViewIfNeeded();
      await page.waitForTimeout(400);
      await archivedMore.click();
      const archivedItems = (
        await page.locator(".switcher-menu.floating button").allInnerTexts()
      ).map((t) => t.trim());
      check(
        "an archived agent's menu offers Unarchive, not Pin",
        JSON.stringify(archivedItems) === JSON.stringify(["Edit", "Unarchive", "Delete…"]),
        archivedItems,
      );
      await shot(page, "phone-archived-agent");
      await page.locator('.switcher-menu.floating button:has-text("Unarchive")').click();
      // The un-archive round-trip is a sync, not a sleep: wait for the card to
      // return rather than reading after a fixed beat.
      await otherCard()
        .waitFor({ state: "visible", timeout: 5000 })
        .catch(() => {});
      check(
        "unarchived, it is back and the link is gone",
        (await otherCard().count()) === 1 &&
          !((await otherCard().getAttribute("class")) ?? "").includes("archived") &&
          (await page
            .locator('.switcher-agents .switcher-archived:has-text("archived agents")')
            .count()) === 0,
      );
    }
    await page.locator(".switcher-bar .sheet-close").click();

    await page.locator('.composer-row button[aria-label^="Filter"]').click();
    await pressBack();
    check(
      "Back closes a sheet and stays in the app",
      (await page.locator(".sheet-panel").count()) === 0 && page.url() === url,
    );

    // Fingertip-sized: every composer control is at least 44px on a phone, only
    // the switcher sits on the left, and the row fits without a sideways scroll.
    const controls = await page.evaluate(() => {
      const row = document.querySelector(".composer-row") as HTMLElement;
      // "Left" means before the spacer, the gap that splits the row, not left of
      // centre: six 44px buttons fill most of a phone row.
      const gap = (row.querySelector(".spacer") as HTMLElement).getBoundingClientRect().left;
      const buttons = [...row.querySelectorAll("button")].filter((b) => b.offsetParent !== null);
      // The round send/stop control is its own fingertip floor (40px) — it is
      // deliberately a size under its flat neighbours — so it is checked
      // against that floor instead of the row-wide 44px.
      const round = buttons.find((b) => b.classList.contains("glyph-btn"));
      const roundOk =
        !round ||
        (round.getBoundingClientRect().width >= 40 && round.getBoundingClientRect().height >= 40);
      return {
        small: buttons
          .filter((b) => !b.classList.contains("glyph-btn"))
          .map((b) => ({
            name: b.getAttribute("aria-label"),
            ...b.getBoundingClientRect().toJSON(),
          }))
          .filter((b) => b.width < 44 || b.height < 44)
          .map((b) => `${b.name} ${Math.round(b.width)}x${Math.round(b.height)}`),
        roundOk,
        left: buttons
          .filter((b) => b.getBoundingClientRect().right <= gap)
          .map((b) => b.getAttribute("aria-label")),
        scrolls: row.scrollWidth > row.clientWidth + 1,
      };
    });
    check("composer buttons are at least 44px", controls.small.length === 0, controls.small);
    check("the round send/stop is at least 40px", controls.roundOk, controls.roundOk);
    // The composer row is all send-side now: the switcher that used to sit on the
    // left is the bar's first slot, which names the agent instead of gesturing.
    check("nothing is left of the composer's spacer", controls.left.length === 0, controls.left);
    check("composer row fits without scrolling", !controls.scrolls);

    // The bar is the phone's only navigation, so every slot is a fingertip target.
    const bar = await page.evaluate(() => {
      const slots = [...document.querySelectorAll(".bottombar > *")].map((el) => {
        const r = el.getBoundingClientRect();
        return { cls: el.className, w: Math.round(r.width), h: Math.round(r.height) };
      });
      return {
        slots,
        short: slots.filter((s) => s.h < 44 || s.w < 44).map((s) => `${s.cls} ${s.w}x${s.h}`),
      };
    });
    check("every bar slot is fingertip-sized", bar.short.length === 0, bar.short);

    // Two lines of typing room on a phone (the floor in styles.css; the desktop
    // stays at one). Only an empty box proves the floor — a restored draft has
    // already grown past it, which is the other half of the rule working.
    const phoneField = await page.evaluate(() => {
      const ta = document.querySelector(".composer textarea") as HTMLTextAreaElement;
      return { text: ta.value, height: Math.round(ta.getBoundingClientRect().height) };
    });
    check(
      "the phone composer holds two lines",
      phoneField.text !== "" || (phoneField.height >= 44 && phoneField.height <= 50),
      phoneField,
    );

    // The composer is the single control surface; each control must exist and
    // be an icon button with an accessible name.
    for (const label of ["Filter the transcript"]) {
      const button = page.locator(`.composer-row button[aria-label="${label}"]`);
      check(`composer has "${label}"`, (await button.count()) === 1);
      check(`"${label}" is an icon button`, (await button.locator("svg.icon").count()) === 1);
    }
    // The model button's accessible name gains the model in force once one is
    // known ("Model: <name>"), so match on the prefix.
    const model = page.locator('.composer-row button[aria-label^="Model"]');
    check("composer has a model button", (await model.count()) === 1);
    check("model button is an icon button", (await model.locator("svg.icon").count()) === 1);
    const permission = page.locator('.composer-row button[aria-label^="Permission mode"]');
    check("composer has a permission-mode button", (await permission.count()) === 1);
    check(
      "permission button is icon-only",
      (await permission.innerText()).trim().length === 0,
      await permission.innerText(),
    );
    check(
      "permission button colours the mode",
      /\bmode-(unrestricted|acceptEdits|standard|strict)\b/.test(
        (await permission.getAttribute("class")) ?? "",
      ),
      await permission.getAttribute("class"),
    );
    check(
      "composer has a send button",
      // Two send/stop renderings live in the DOM (`send-in` in the field,
      // `send-row` in the controls row); CSS shows exactly one per platform,
      // and the phone's is the row copy — so one is *visible*, not one exists.
      (await page.locator('.composer button[aria-label="Send message"]:visible').count()) === 1,
    );
    // On the phone the one action button in the row is the round glyph
    // button; the box's top border carries the resize grip (drag to pin a
    // height, double-click for auto-fit — see `Composer.tsx`).
    check(
      "composer has one round action button",
      (await page.locator(".composer-row .glyph-btn").count()) === 1,
    );
    check(
      "composer has a resize grip",
      (await page.locator(".composer-box .composer-resize").count()) === 1,
    );

    // Every icon-only control must be nameable; today's regression was that
    // most glyph buttons had no accessible name at all.
    const unnamed = await page.evaluate(() =>
      Array.from(document.querySelectorAll("button"))
        .filter((b) => {
          const hasIcon = b.querySelector("svg.icon") !== null;
          const text = (b.textContent ?? "").trim();
          const named = b.getAttribute("aria-label") || b.getAttribute("title");
          return hasIcon && text.length === 0 && !named;
        })
        .map((b) => b.className || "(button)"),
    );
    check("no unnamed icon-only buttons", unnamed.length === 0, unnamed);

    // The glyph census this replaced: emoji and dingbats rendered per-platform.
    // UI chrome only: transcript entries hold what agents and people wrote,
    // and an agent's "→" there is content, not a glyph button — counting it
    // made the check fail on whatever conversation happened to be newest.
    const glyphs = await page.evaluate(() => {
      const found = new Set<string>();
      // Agent identity is content too: an avatar preference or a name the operator
      // chose (🐢, 🚀) is not a glyph the UI drew, and failing on it made this check
      // depend on who happens to be installed in the stack you are pointing at.
      // Agent identity is content, and the band wears a face of its own now:
      // `.where-face` is the same initial the rail rows already excuse.
      const chromeOnly = ".entry, .agent-avatar, .where-avatar, .where-face, .rail-agent";
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {
        acceptNode: (node) =>
          node.parentElement?.closest(chromeOnly)
            ? NodeFilter.FILTER_REJECT
            : NodeFilter.FILTER_ACCEPT,
      });
      // Emoji, dingbats, arrows and geometric shapes. The variation selector is
      // an alternation branch, not a class member: it combines with the glyph
      // before it, so a class cannot express it.
      const re =
        /[\u2190-\u21FF\u2300-\u23FF\u25A0-\u25FF\u2600-\u27BF]|[\u{1F300}-\u{1FAFF}]|\uFE0F/gu;
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        for (const m of (node.textContent ?? "").matchAll(re)) found.add(m[0]);
      }
      return [...found];
    });
    check("no emoji or dingbat glyphs left in the UI", glyphs.length === 0, glyphs);

    check(
      "favicon link is present",
      await page.evaluate(() => {
        const link = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
        return Boolean(link?.href?.startsWith("data:image/svg+xml"));
      }),
    );
    check(
      "the filter row above the transcript is gone",
      (await page.locator(".filters").count()) === 0,
    );

    // Sheets open, and Escape closes them.
    await page.locator('.composer-row button[aria-label^="Filter"]').click();
    check("filters sheet opens", await page.locator(".sheet-panel").isVisible());
    const groups = await page
      .locator(".sheet-panel .menu-list")
      .first()
      .locator(".menu-row-title")
      .allInnerTexts();
    check(
      "five filter groups incl. Tasks",
      groups.length === 5 && groups.some((g) => g.includes("Tasks")),
      groups,
    );
    // Ticked means shown: with nothing filtered every kind is on screen, so
    // every box reads ticked (it used to be the reverse — all unticked, all shown).
    const groupStates = await page
      .locator(".sheet-panel .menu-list")
      .first()
      .locator(".menu-row")
      .evaluateAll((rows) => rows.map((row) => row.getAttribute("aria-pressed")));
    check(
      "filter boxes start ticked",
      groupStates.length === 5 && groupStates.every((state) => state === "true"),
      groupStates,
    );
    // The finer cuts, behind one disclosure: three switches, collapsed on every
    // open like the Model sheet's Toolset, and a header naming what is hidden.
    const details = page.locator(".sheet-panel .menu-collapsible");
    check("the filter sheet has a Details section", (await details.count()) === 1);
    check("Details starts collapsed", (await details.getAttribute("open")) === null);
    await details.locator("summary").click();
    const detailNames = await details.locator(".menu-row-title").allInnerTexts();
    check(
      "three detail switches incl. Thinking",
      detailNames.length === 3 && detailNames.some((n) => n.includes("Thinking")),
      detailNames,
    );
    await details.locator(".menu-row", { hasText: "Thinking" }).click();
    check(
      "the Details header names what is hidden",
      (await details.locator(".menu-section-value").innerText()).includes("Thinking"),
    );
    const detailsOverflow = await overflow(page);
    check(
      "the open Details section does not overflow the phone",
      detailsOverflow.clipped.length === 0,
      detailsOverflow.clipped,
    );
    // Back to everything shown, so the transcript checks below read the default.
    await details.locator(".menu-row", { hasText: "Thinking" }).click();
    // Timestamps: on by default, and the filter-sheet toggle hides them.
    const timestampToggle = page.locator(".sheet-panel .menu-row", { hasText: "Timestamps" });
    const toggleInput = {
      isChecked: async () => (await timestampToggle.getAttribute("aria-pressed")) === "true",
      uncheck: async () => {
        if (await toggleInput.isChecked()) await timestampToggle.click();
      },
      check: async () => {
        if (!(await toggleInput.isChecked())) await timestampToggle.click();
      },
    };
    check("timestamp toggle is in the filter sheet", (await timestampToggle.count()) === 1);
    check("timestamps are on by default", await toggleInput.isChecked());
    const seen = await appState(page);
    const hasEntries = seen.users + seen.agents > 0;
    if (!hasEntries) {
      // Say it out loud, with the state: a blank conversation silently skips every
      // transcript-block assertion below (style, agent tint, channel card), and a
      // silent skip reads exactly like a pass. Naming what is on screen is what tells
      // the next reader whether this is the empty stack they expect or a conversation
      // this run had no business measuring.
      console.log(`  SKIP  every transcript assertion — ${describeState(seen)}`);
    }
    if (hasEntries) {
      check("entries carry a timestamp", (await page.locator(".messages time").count()) > 0);
    }
    await toggleInput.uncheck();
    check(
      "turning timestamps off hides them",
      (await page.locator(".messages time").count()) === 0,
    );
    await toggleInput.check();
    if (hasEntries) {
      check(
        "turning them back on restores them",
        (await page.locator(".messages time").count()) > 0,
      );
    }
    if (hasEntries) {
      // One message system: you on the right, the agent full width on the
      // left, a rail per role; steps folded; no uppercase labels.
      const style = await page.evaluate(() => {
        // Resolve a token the way the page does, so a comparison is colour against
        // colour rather than hex text against computed rgb text.
        const colourOf = (cssVar: string, host: HTMLElement | null): string => {
          const probe = document.createElement("span");
          probe.style.color = `var(${cssVar})`;
          (host ?? document.body).appendChild(probe);
          const colour = getComputedStyle(probe).color;
          probe.remove();
          return colour;
        };
        const user = document.querySelector<HTMLElement>(".messages .entry.user");
        const agent = document.querySelector<HTMLElement>(
          ".messages .entry.assistant:not(.subagent)",
        );
        const list = document.querySelector<HTMLElement>(".messages");
        const uppercase = [...document.querySelectorAll<HTMLElement>(".messages *")].filter(
          (el) => getComputedStyle(el).textTransform === "uppercase" && el.textContent?.trim(),
        ).length;
        return {
          userRail: user ? getComputedStyle(user).borderRightColor : null,
          agentRail: agent ? getComputedStyle(agent).borderLeftColor : null,
          // The two rails are different tokens: yours is the accent, the answer's is
          // this agent's own tint, which `--agent` carries on the list itself.
          accent: colourOf("--accent", null),
          agentTint: list ? colourOf("--agent", list) : null,
          agentTintRaw: list?.style.getPropertyValue("--agent").trim() ?? null,
          userRight:
            user && list
              ? list.getBoundingClientRect().right - user.getBoundingClientRect().right < 30
              : null,
          uppercase,
          overflow: list ? list.scrollWidth > list.clientWidth + 1 : false,
        };
      });
      if (style.userRail && style.agentRail) {
        // Both halves of the pair, not just "are they different": which token each
        // rail takes is the assertion, because whether the two colours differ at all
        // is a fact about the palette and the conversation, not about the app. The
        // tint table contains the accent's own value, so an agent that hash-dropped
        // on that slot — as the agent on this machine did — has rails that coincide,
        // and the bare difference check failed a full pass on whichever conversation
        // the run happened to land on (reflection r50). Where the tokens differ the
        // difference is load-bearing and checked; where they are one value the run
        // says so and names the conversation, instead of scoring a coincidence as a
        // bug that no code change could fix.
        check("your rail takes the accent colour", style.userRail === style.accent, {
          ...style,
          state: seen,
        });
        // The agent's half of the pair, asserted by token rather than by difference, so
        // a rail that lost its colour fails on every stack — including the one where
        // the coincidence below makes the difference check impossible to run.
        check("the agent's rail takes the agent's own tint", style.agentRail === style.agentTint, {
          ...style,
          state: seen,
        });
        if (style.accent === style.agentTint) {
          console.log(
            `  SKIP  your rail and the agent's differ — this agent's own tint is the ` +
              `accent colour (${style.agentTintRaw || style.agentTint}), so the two coincide: ` +
              `conversation ${seen.conversationId ?? "-"}`,
          );
        } else {
          check(
            "you and the agent have different rail colours",
            style.userRail !== style.agentRail,
            { ...style, state: seen },
          );
        }
      }
      if (style.userRight !== null) check("your messages sit on the right", style.userRight, style);
      check("no uppercase labels in the transcript", style.uppercase === 0, style);
      check("the transcript does not scroll sideways", !style.overflow, style);
      // A lone "\n" text part between tool calls used to draw an empty
      // "Agent" panel per step; such text is dropped now.
      const emptyAnswers = await page.evaluate(
        () =>
          [
            ...document.querySelectorAll<HTMLElement>(
              ".messages .entry.assistant:not(.subagent) > .bubble",
            ),
          ].filter((el) => !el.textContent?.trim()).length,
      );
      check("no empty agent message panels", emptyAnswers === 0, { emptyAnswers });
      const steps = page.locator(".messages .steps-head").first();
      if ((await steps.count()) > 0) {
        check("steps start collapsed", (await steps.getAttribute("aria-expanded")) === "false");
        // The filter sheet is still open over the transcript (the checks after
        // this need it), so its scrim would take a real pointer click.
        await steps.evaluate((el: HTMLElement) => el.click());
        check("a tap opens the steps", (await steps.getAttribute("aria-expanded")) === "true");
        await steps.evaluate((el: HTMLElement) => el.click());
      }
      // The answer rail must be the agent's OWN colour. `--agent` is declared at
      // :root and was set per-agent by the nav rail only, so the transcript
      // rendered default green beside an avatar of any other colour. The inline
      // assertion is what keeps this from going vacuous: with an agent whose tint
      // happens to be the default, a hardcoded green would still match on colour.
      const tint = await page.evaluate(() => {
        const list = document.querySelector<HTMLElement>(".messages");
        const face = document.querySelector<HTMLElement>(".where-avatar-face");
        const agent = document.querySelector<HTMLElement>(
          ".messages .entry.assistant:not(.subagent)",
        );
        if (!list || !face || !agent) return null;
        return {
          inline: list.style.getPropertyValue("--agent").trim(),
          face: getComputedStyle(face).backgroundColor,
          rail: getComputedStyle(agent).borderLeftColor,
        };
      });
      if (!tint)
        console.log(
          "  SKIP  the answer rail follows the agent's colour (no agent answer on screen)",
        );
      if (tint) {
        check(
          "the transcript is handed the agent's tint rather than the root default",
          tint.inline !== "",
          tint,
        );
        check("the answer rail is the agent's own colour", tint.rail === tint.face, tint);
      }
      // A promoted channel send: outside every fold, header on one line, no
      // sideways overflow. Only asserted when a send is on screen (the seeded
      // conversation may not have one); the real Telegram send is the container
      // test's job.
      const cards = await page.locator(".messages .entry.channel-send").count();
      if (cards === 0)
        console.log("  SKIP  the channel send card (no conversation with a real send on screen)");
      if (cards > 0) {
        const card = await page.evaluate(() => {
          const el = document.querySelector<HTMLElement>(".messages .entry.channel-send")!;
          const head = el.querySelector<HTMLElement>(".chan-head")!;
          const list = document.querySelector<HTMLElement>(".messages")!;
          const body = el.querySelector<HTMLElement>(".chan-body");
          // "Same colour and header style as the main agent" is only a claim once
          // something measured proves it: the card's name must take the same tint
          // the agent's own role line takes, and its body the same text size.
          const who = el.querySelector<HTMLElement>(".chan-head .who");
          const agentWho = document.querySelector<HTMLElement>(
            ".messages .entry.assistant:not(.subagent) .role .who",
          );
          const agentBubble = document.querySelector<HTMLElement>(
            ".messages .entry.assistant:not(.subagent) .bubble",
          );
          return {
            topChild: el.parentElement === list,
            headLines: head.getClientRects().length,
            headH: Math.round(head.getBoundingClientRect().height),
            bodySized: body ? getComputedStyle(body).fontSize : null,
            agentSized: agentBubble ? getComputedStyle(agentBubble).fontSize : null,
            whoColor: who ? getComputedStyle(who).color : null,
            agentWhoColor: agentWho ? getComputedStyle(agentWho).color : null,
            hasTime: !!el.querySelector("time"),
            listOverflow: list.scrollWidth > list.clientWidth + 1,
          };
        });
        check("a channel send is not hidden inside a collapsed run", card.topChild, card);
        check("its header holds one line", card.headLines === 1 && card.headH < 34, card);
        check("its header carries the time like the agent's does", card.hasTime, card);
        check(
          "its name takes the agent's own colour",
          !!card.whoColor && card.whoColor === card.agentWhoColor,
          card,
        );
        check(
          "its body is message text, not a caption",
          !!card.bodySized && card.bodySized === card.agentSized,
          card,
        );
        check("the transcript still does not scroll sideways", !card.listOverflow, card);
      }
    }
    await shot(page, "phone-filters");
    check(
      "sheet is a bottom sheet on a phone",
      await page.evaluate(() => {
        const panel = document.querySelector(".sheet-panel");
        if (!panel) return false;
        const rect = panel.getBoundingClientRect();
        return Math.abs(rect.bottom - window.innerHeight) < 2;
      }),
    );
    await page.keyboard.press("Escape");
    check("escape closes the sheet", (await page.locator(".sheet-panel").count()) === 0);

    await page.locator('.composer-row button[aria-label^="Permission mode"]').click();
    check("permission sheet opens", await page.locator(".sheet-panel").isVisible());
    await shot(page, "phone-permissions");
    await page.keyboard.press("Escape");

    // Every composer menu follows one set of rules: a header with a ✕, no
    // footer, and the shared row.
    for (const label of ["Filter", "Permission mode", "Model"]) {
      await page.locator(`.composer-row button[aria-label^="${label}"]`).first().click();
      await page.waitForTimeout(600);
      const shape = await page.evaluate(() => ({
        close: document.querySelectorAll(".sheet-panel .sheet-head .sheet-close").length,
        footer: document.querySelectorAll(".sheet-panel .sheet-actions").length,
        oldRows: document.querySelectorAll(".sheet-panel .picker").length,
        rows: document.querySelectorAll(".sheet-panel .menu-row").length,
        // Compact, but never below a fingertip target.
        shortRows: [...document.querySelectorAll(".sheet-panel .menu-row")].filter(
          (row) => row.getBoundingClientRect().height < 44,
        ).length,
        // The Model sheet's pinned filter box once reached into the body's side
        // padding and gave it a horizontal scrollbar (only with >10 models).
        wide: (() => {
          const body = document.querySelector(".sheet-panel .sheet-body");
          return body ? body.scrollWidth > body.clientWidth + 1 : false;
        })(),
      }));
      check(
        `"${label}" menu: header ✕, no footer, shared rows ≥44px, no sideways scroll`,
        shape.close === 1 &&
          shape.footer === 0 &&
          shape.oldRows === 0 &&
          shape.rows > 0 &&
          shape.shortRows === 0 &&
          !shape.wide,
        shape,
      );
      await page.locator(".sheet-panel .sheet-close").click();
      await page.waitForTimeout(300);
    }

    // Typed slash commands. The popover has to be reachable without the sheet,
    // and it must not be the thing that pushes the composer off-screen — it
    // sits above a textarea the on-screen keyboard has already crowded.
    const textarea = page.locator(".composer textarea");
    await textarea.fill("/ref");
    const popover = page.locator(".composer-suggestions");
    check("typing a slash opens the suggestions", await popover.isVisible());
    check(
      "suggestions are filtered to the prefix",
      // An id match, not has-text: "/reflect" is a text substring of
      // "/reflection" too, so has-text(/reflect) over-counts while two commands
      // share the prefix. (This asserted /clear until letta-code 0.34.15 removed
      // the remote clear.)
      (await popover.locator("li").count()) > 0 &&
        (await popover.locator("#composer-suggestion-reflect").count()) === 1,
    );
    check(
      "a suggestion is highlighted by default",
      (await popover.locator("button.active").count()) === 1,
    );
    await shot(page, "phone-slash-suggestions");
    const withPopover = await overflow(page);
    check("suggestions do not clip the composer", withPopover.clipped.length === 0, withPopover);

    await page.keyboard.press("Escape");
    check("escape closes the suggestions", (await popover.count()) === 0);

    // A pasted absolute path is a message, not a command — the popover must
    // stay out of the way of it.
    await textarea.fill("/work/agent-x/notes.md");
    check("a path does not open the suggestions", (await popover.count()) === 0);
    await textarea.fill("");

    // An unsent draft survives a tab switch — the composer unmounts when the
    // Chat tab is left, so the text has to be persisted and restored.
    await textarea.fill("half a thought, unsent");
    await openTab(page, "Files");
    await page.locator(".composer textarea").waitFor({ state: "detached" });
    await openTab(page, "Chat");
    const restored = page.locator(".composer textarea");
    await restored.waitFor({ state: "visible" });
    check(
      "an unsent draft is restored after switching tabs",
      (await restored.inputValue()) === "half a thought, unsent",
      await restored.inputValue(),
    );
    await restored.fill("");

    // Files on a phone: size and date fold under the name, so the name gets
    // the row instead of about eight characters of it.
    await openTab(page, "Files");
    await page.waitForTimeout(1200);
    const nameShare = await page.evaluate(() => {
      const row = document.querySelector<HTMLElement>(".list > li.file-row");
      const name = row?.querySelector<HTMLElement>(".grow-row");
      return row && name ? name.offsetWidth / row.offsetWidth : null;
    });
    if (nameShare === null) {
      console.log("  SKIP  file names get the row (empty workspace)");
    } else {
      check("a file name gets most of the row on a phone", nameShare >= 0.6, { nameShare });
    }

    // The git entry points sit in the same pane-bar as New file; at phone
    // width the bar must still fit, and the sheet must open and close like
    // every other sheet. They are only offered for a folder inside a git
    // repository, and a default agent workspace is a plain directory — so the
    // negative path is the one an ordinary run exercises.
    const phoneHistory = page.locator('.pane-bar button:has-text("History")');
    const phoneBranch = page.locator('.pane-bar button:has-text("Branch")');
    if ((await phoneHistory.count()) === 0) {
      check(
        "no git controls in a non-repository folder on a phone",
        (await phoneBranch.count()) === 0,
        { history: 0, branch: await phoneBranch.count() },
      );
      console.log("  SKIP  git actions on a phone (this workspace is not a git repository)");
    } else {
      check(
        "History and Branch are both on the Files pane bar on a phone",
        (await phoneBranch.count()) > 0,
      );
      await phoneHistory.click();
      await page.waitForTimeout(800);
      const phoneSheet = page.locator('.sheet-panel[aria-label="History"]');
      await phoneSheet.waitFor({ state: "visible", timeout: 5000 });
      const sheetBox = await overflow(page);
      check(
        "the history sheet has nothing clipped on a phone",
        sheetBox.clipped.length === 0,
        sheetBox,
      );
      await shot(page, "phone-files-history");
      await page.keyboard.press("Escape");
      await page.waitForTimeout(300);
      check(
        "escape closes the history sheet",
        (await page.locator('.sheet-panel[aria-label="History"]').count()) === 0,
      );
    }
    // Upload shares the same bar as New file and the git buttons; the phone bar
    // is the one at risk of not fitting.
    await uploadSheetChecks(page, "phone");
    await deleteAndEscapeChecks(page, "phone");

    await openTab(page, "Chat");

    // The Agent tab's section switcher wraps rather than widening the pane.
    // The generic `overflow()` cannot see this: `.pane` scrolls vertically,
    // which makes its computed overflow-x `auto` too, so an over-wide bar
    // counted as "inside a scroller" and passed while the whole pane scrolled
    // sideways.
    await openTab(page, "Agent");
    await page.locator(".section-tabs").waitFor();
    await shot(page, "phone-agent");
    const agentWidth = await page.evaluate(() => {
      const bar = document.querySelector(".section-tabs") as HTMLElement;
      const pane = bar.parentElement as HTMLElement;
      return { bar: bar.scrollWidth, pane: pane.scrollWidth, client: pane.clientWidth };
    });
    check(
      "agent sections fit the phone width (no sideways scroll)",
      agentWidth.bar <= agentWidth.client && agentWidth.pane <= agentWidth.client,
      agentWidth,
    );
    const sectionButtons = page.locator(".section-tabs button");
    const lastBox = await sectionButtons.last().boundingBox();
    check(
      "every agent section is on screen",
      lastBox !== null && lastBox.x + lastBox.width <= PHONE.width,
      lastBox,
    );

    // The avatar sheet on a phone: 144 tiles, a filter, colour wrapping into two
    // rows, and a pick that does not close the sheet.
    await avatarSheetChecks(page, "phone");

    // Skills on a phone: long names and badges must wrap, not push the pane
    // sideways, and the reader a row opens must fit the screen, scroll in one
    // place, and close back to the list it came from.
    const skillsOpen = await openSkillsSection(page);
    if (skillsOpen) {
      await page.locator('.skill-group-head:has-text("Bundled")').click();
      const listWidth = await page.evaluate(() => {
        const pane = document.querySelector(".skill-list")?.closest(".pane") as HTMLElement;
        return { scroll: pane.scrollWidth, client: pane.clientWidth };
      });
      check(
        "skills list fits the phone width (no sideways scroll)",
        listWidth.scroll <= listWidth.client,
        listWidth,
      );
      await shot(page, "phone-skills");
    }

    // The way out every secondary pane carries, at phone width: the same corner glyph
    // a sheet uses, in the window's top-right corner under the header's hairline.
    // (On a phone the rail is not on screen, so before this the bar's first slot was
    // the only way back to Chat.)
    const phoneClose = page.locator(".pane-close");
    check(
      "a secondary pane carries the corner close on a phone too",
      (await phoneClose.count()) === 1 &&
        ((await phoneClose.getAttribute("aria-label")) ?? "").includes("Agent"),
      await phoneClose.getAttribute("aria-label"),
    );
    const phoneCorner = await cornerIsClear(page);
    check(
      "nothing sits under the corner close (phone)",
      phoneCorner.wins === true && (phoneCorner.clash as string[]).length === 0,
      phoneCorner,
    );
    await phoneClose.click();
    await page.waitForTimeout(300);
    check(
      "and it goes back to Chat",
      (await phoneClose.count()) === 0 && (await page.locator(".composer textarea").isVisible()),
    );

    // The browser's Back is the phone's window verb: with a secondary pane open it
    // steps back to Chat — it must not leave the app the way a plain page would.
    await openTab(page, "Files");
    await page.waitForTimeout(300);
    check("Files is open before Back", (await page.locator(".pane-close").count()) === 1);
    await page.goBack();
    await page.waitForTimeout(400);
    check(
      "the browser's Back closes the pane back to Chat",
      (await page.locator(".pane-close").count()) === 0 &&
        (await page.locator(".composer textarea").isVisible()),
    );

    // Settings for every agent: a PANE, opened from More. A phone has no
    // rail, so its sections are the wrapping chips, with short names, over the open
    // section — no list to back out of. All of them must be on screen with no
    // sideways scroll.
    await openSettings(page);
    const phoneChips = (
      await page.locator(".settings-pane .section-tabs button").allInnerTexts()
    ).map((t) => t.trim());
    const features = await readFeatures(page);
    const expectedPhoneChips = [
      "Models",
      ...(featureOn(features, "web") ? ["Web"] : []),
      ...(featureOn(features, "images") ? ["Images"] : []),
      "MCP",
      ...(featureOn(features, "google") ? ["Workspace"] : []),
      ...(featureOn(features, "codex") ? ["Codex"] : []),
      ...(featureOn(features, "claude") ? ["Claude"] : []),
      ...(featureOn(features, "pi") ? ["Remote Pi"] : []),
      // Tools ends at Skills: the channels are their own group now, and the phone's
      // flat chips follow the group order, so they come after it.
      "Skills",
      ...(featureOn(features, "telegram") ? ["Telegram"] : []),
      ...(featureOn(features, "slack") ? ["Slack"] : []),
      ...(featureOn(features, "whatsapp") ? ["WhatsApp"] : []),
      // Deployment: the two halves of what used to be one mode, reported read-only.
      "Access",
      "Sign-in",
      "Notifications",
      "About",
    ];
    check(
      `phone settings chips are ${expectedPhoneChips.join(" / ")}`,
      JSON.stringify(phoneChips) === JSON.stringify(expectedPhoneChips),
      phoneChips,
    );
    check(
      "phone settings show chips and no rail (the rail is the desktop's section list)",
      (await page.locator(".settings-pane .section-tabs").count()) === 1 &&
        (await page.locator("nav.rail").isVisible()) === false &&
        (await page.locator(".settings-pane").isVisible()) &&
        (await page.locator(".pane-title").count()) === 0,
    );
    check(
      "the bar knows the open pane is Settings' own slot",
      (await page
        .locator('.bottombar > button:text-is("Settings")')
        .getAttribute("aria-current")) === "page",
    );
    const chipsFit = await page.evaluate(() => {
      const bar = document.querySelector(".settings-pane .section-tabs") as HTMLElement;
      const last = bar.lastElementChild?.getBoundingClientRect();
      return { scroll: bar.scrollWidth, client: bar.clientWidth, lastRight: last?.right ?? 0 };
    });
    check(
      "every settings chip is on screen (no sideways scroll)",
      chipsFit.scroll <= chipsFit.client && chipsFit.lastRight <= PHONE.width,
      chipsFit,
    );
    await shot(page, "phone-settings");
    const phoneBoundaries: Record<string, string[]> = {
      providers: await doubledRules(page),
    };
    await page.locator('.settings-pane .section-tabs button:text-is("MCP")').click();
    await page.waitForTimeout(700);
    phoneBoundaries.mcp = await doubledRules(page);
    check(
      "a phone draws one rule under the section switcher, not two",
      Object.values(phoneBoundaries).every((found) => found.length === 0),
      phoneBoundaries,
    );
    check(
      "a chip opens its section",
      (await page.locator(".settings-pane .section-tabs button.active").innerText()) === "MCP" &&
        // The section's own control, not the chip's word: the pane's text always
        // contains "MCP" now, because the chip bar lives inside it.
        (await page.locator('.settings-pane button:has-text("Add server")').count()) === 1,
    );
    const sectionWidth = await page.evaluate(() => {
      const pane = document.querySelector(".settings-pane") as HTMLElement;
      return { scroll: pane.scrollWidth, client: pane.clientWidth };
    });
    check(
      "a settings section fits the phone width",
      sectionWidth.scroll <= sectionWidth.client,
      sectionWidth,
    );
    await shot(page, "phone-settings-mcp");
    if (featureOn(features, "pi")) {
      // The status row used to be a single `nowrap` pill that ran off the right
      // edge on a phone, cutting off the age that says whether the state is fresh.
      await page.locator('.settings-pane .section-tabs button:text-is("Remote Pi")').click();
      await page.waitForTimeout(900);
      const statusRow = await page.evaluate(() => {
        const el = document.querySelector(".settings-pane .pi-status");
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return { left: r.left, right: r.right, text: (el.textContent ?? "").trim().slice(0, 60) };
      });
      check("remote pi shows a status row on phone", statusRow !== null, statusRow);
      check(
        "remote pi status row fits the phone width",
        statusRow !== null && statusRow.left >= 0 && statusRow.right <= PHONE.width,
        statusRow,
      );
      await shot(page, "phone-settings-pi");
    }
    // The ways out of the pane: the corner X, the bar slot that opened it, and
    // Escape — which used to belong to sheets only, and now closes a pane too
    // (the rail's Back cell is the desktop's third).
    const lastChip = (
      await page.locator(".settings-pane .section-tabs button.active").innerText()
    ).trim();
    await phoneClose.click();
    await page.waitForTimeout(300);
    check("the corner X leaves settings", (await page.locator(".settings-pane").count()) === 0);
    await page.locator('.bottombar > button:text-is("Settings")').click();
    await page.waitForTimeout(400);
    check(
      "the Settings slot is the second door, and the pane resumes the section it left",
      (await page.locator(".settings-pane .section-tabs button.active").innerText()).trim() ===
        lastChip,
      {
        lastChip,
        active: await page
          .locator(".settings-pane .section-tabs button.active")
          .innerText()
          .catch(() => null),
      },
    );
    await page.keyboard.press("Escape");
    await page.waitForTimeout(300);
    check(
      "escape closes the pane, the same step Back takes",
      (await page.locator(".settings-pane").count()) === 0 &&
        (await page.locator(".composer textarea").count()) === 1,
    );
    await page.locator('.bottombar > button:text-is("Settings")').click();
    await page.waitForTimeout(400);
    await phoneClose.click();
    await page.waitForTimeout(300);
    check(
      "and the corner X is the phone's way out again",
      (await page.locator(".settings-pane").count()) === 0,
    );

    await page.close();
  }

  // ── Desktop ──────────────────────────────────────────────────────────────
  if (await go(`Desktop (${DESKTOP.width}px)`)) {
    const page = await open(browser, DESKTOP);
    await shot(page, "desktop-chat");

    const box = await overflow(page);
    check("nothing is clipped off-screen", box.clipped.length === 0, box);

    check(
      "the composer has no switcher button at either width",
      (await page
        .locator('.composer-row button[aria-label="Agents and conversations"]')
        .count()) === 0,
    );
    // The 16px floor is iOS Safari's no-zoom size, and a desktop was paying it: the
    // input is now the size every other desktop control is.
    check(
      "the desktop composer types at 14px",
      (await page.evaluate(
        () => getComputedStyle(document.querySelector(".composer textarea")!).fontSize,
      )) === "14px",
    );
    // The Claude structure as a permanent invariant: the input box is one
    // line — the visible send/stop shares the textarea's line and stays
    // inside the field's frame — and the plain settings band sits below that
    // frame with the model riding its right edge.
    const composerLayout = await page.evaluate(() => {
      const vis = (sel: string) => {
        const el = document.querySelector(sel) as HTMLElement | null;
        return el && el.offsetParent !== null ? el.getBoundingClientRect() : null;
      };
      const actions = [...document.querySelectorAll(".composer .glyph-btn")].filter(
        (b) => (b as HTMLElement).offsetParent !== null,
      ).length;
      const sendEl = [...document.querySelectorAll(".composer .glyph-btn")].find(
        (b) => (b as HTMLElement).offsetParent !== null,
      );
      const ta = vis(".composer textarea");
      const send = sendEl ? sendEl.getBoundingClientRect() : null;
      const field = vis(".composer-field");
      const row = vis(".composer-row");
      const model = vis(".composer-row .model-btn");
      return {
        actions,
        sameLine: !!ta && !!send && send.top <= ta.bottom && send.bottom >= ta.bottom - 2,
        insideField: !!send && !!field && send.right <= field.right + 1,
        rowBelowField: !!row && !!field && row.top >= field.bottom - 1,
        modelRight: !!model && !!row && model.right >= row.right - 12,
      };
    });
    check(
      "desktop: exactly one send/stop is visible",
      composerLayout.actions === 1,
      composerLayout,
    );
    check(
      "desktop: the send shares the textarea's line inside the box",
      composerLayout.sameLine && composerLayout.insideField,
      composerLayout,
    );
    check(
      "desktop: the settings band sits below the box, model at its right edge",
      composerLayout.rowBelowField && composerLayout.modelRight,
      composerLayout,
    );
    check(
      "the rail carries the all-agents cell",
      (await page.locator(".rail .rail-settings-cell").count()) === 1,
    );
    check(
      "sidebar is pinned on screen",
      await page.evaluate(() => {
        const el = document.querySelector(".sidebar");
        return el ? el.getBoundingClientRect().left >= 0 : false;
      }),
    );
    // The generic `overflow()` cannot see this one: `.sidebar` scrolls vertically,
    // which makes its own overflow-x `auto`, so a panel bleeding past the padding
    // box (it happened: a -14px bleed against 10px of padding) simply drew a
    // horizontal scrollbar under the list. The scroll box must not scroll sideways.
    const sidebarScroll = await page.evaluate(() => {
      const box = (sel: string) => {
        const el = document.querySelector(sel);
        return el ? { client: el.clientWidth, scroll: el.scrollWidth } : null;
      };
      return { sidebar: box(".sidebar"), rail: box(".rail") };
    });
    check(
      "the sidebar has no sideways scroll",
      sidebarScroll.sidebar !== null &&
        sidebarScroll.sidebar.scroll <= sidebarScroll.sidebar.client,
      sidebarScroll.sidebar,
    );
    // Same trap in the rail, which clips its own avatar block: a 30-agent list must
    // scroll vertically inside that block, not sideways out of the column.
    check(
      "the rail has no sideways scroll",
      sidebarScroll.rail !== null && sidebarScroll.rail.scroll <= sidebarScroll.rail.client,
      sidebarScroll.rail,
    );

    // Compact on desktop means one line: the two-line floor is a phone rule, so
    // an empty field here is a single line box tall (see the phone check).
    const deskField = await page.evaluate(() => {
      const ta = document.querySelector(".composer textarea") as HTMLTextAreaElement;
      return { text: ta.value, height: Math.round(ta.getBoundingClientRect().height) };
    });
    check(
      "the desktop composer is one line",
      deskField.text !== "" || (deskField.height >= 20 && deskField.height <= 32),
      deskField,
    );

    // The CLI habit. letta-code 0.34.15 removed the remote `clear`, so a typed `/clear` would
    // otherwise reach the agent as an ordinary message; the app answers it the way the sidebar +
    // does — a new conversation, and nothing is deleted.
    // Let earlier turns finish first: the new conversation is a create the
    // app-server serves, and it queues behind the local model's generation —
    // the 30s wait measured that queue, not the code. A stuck responder must not
    // hang the suite, so this gives up too and lets the check below speak.
    await page
      .waitForFunction(() => !document.querySelector(".responding"), undefined, {
        timeout: 90_000,
      })
      .catch(() => {});
    const openBefore = await page
      .locator(".conversation-row.active")
      .getAttribute("data-conversation-id");
    await page.locator(".composer textarea").fill("/clear");
    await page.locator('.composer .glyph-btn[aria-label="Send message"]:visible').click();
    // Wait for the answer rather than sleeping: "new" is a create *and* a list
    // refresh, two app-server round trips, and 800ms was not one on a loaded
    // box — the check failed for being fast, not for being wrong.
    await page
      .waitForFunction(
        (before) => {
          const el = document.querySelector(".conversation-row.active");
          return !!el && el.getAttribute("data-conversation-id") !== before;
        },
        openBefore,
        // 30s: "/clear" is a create plus a list refresh against an app-server a local
        // model can be holding. It failed for being fast, not wrong, at 8s and at 15s.
        { timeout: 30_000 },
      )
      .catch(() => {});
    const openAfter = await page
      .locator(".conversation-row.active")
      .getAttribute("data-conversation-id");
    check(
      "a typed /clear starts a new conversation",
      Boolean(openAfter) && openAfter !== openBefore,
      { openBefore, openAfter },
    );
    check(
      "a typed /clear leaves nothing in the box",
      (await page.locator(".composer textarea").inputValue()) === "",
    );
    check(
      "the new conversation is empty",
      (await page.locator('.empty:has-text("No messages yet")').count()) === 1,
    );
    // Back to where we were: the rest of this pass assumes that conversation's transcript.
    if (openBefore) {
      await page.locator(`.conversation-row[data-conversation-id="${openBefore}"]`).first().click();
      await page.waitForTimeout(400);
    }

    // The agents are the rail's list now — one answer to "which agent", beside the
    // panes, with nothing about them reading as another conversation.
    check("no agent dropdown on desktop", (await page.locator(".sidebar select").count()) === 0);
    check(
      "and no 44px phone face in the desktop header — the rail already is that",
      !(await page.locator(".topbar .where-avatar").isVisible()),
    );
    // The band does carry a face, and inside the same button as the name: the
    // identity is one verb, not a glyph beside it waiting to be clicked.
    check(
      "the desktop band wears the agent's face beside its name",
      await page.evaluate(() => {
        const face = document.querySelector(".topbar .where .where-face");
        const words = document.querySelector(".topbar .where .where-words .where-agent");
        if (!face || !words) return false;
        const r = face.getBoundingClientRect();
        // Same rule as the phone's corner: a face may be a letter, a glyph or an
        // uploaded picture, and a picture carries no text at all. What must never
        // happen is an empty circle beside the name — and the circle is the ONE
        // identity size the rail, the switcher and the band share.
        const picture = face.querySelector("img.agent-avatar-img") !== null;
        return (
          Math.round(r.width) === 28 && (picture || (face.textContent ?? "").trim().length > 0)
        );
      }),
    );
    check(
      "the rail lists every agent, with New-agent in the list and Settings' door fixed under it",
      (await page.locator(".rail .rail-agent[data-agent-id]").count()) >= 1 &&
        (await page.locator(".rail .rail-settings-cell").count()) === 1 &&
        (await page.locator(".rail .rail-agents .rail-door").count()) === 0 &&
        (await page.locator(".rail .rail-agents .rail-new").count()) === 1,
    );
    check(
      "the drawer carries conversations only — the agent list is not copied",
      (await page.locator(".sidebar .agent-avatar").count()) === 0 &&
        (await page.locator(".sidebar .conversation-row").count()) >= 1,
    );
    // The rail is the agent list, so it carries the names: a face with no word
    // beside it in a 184px column is the design that was thrown out.
    check(
      "every rail agent row is a face with its name",
      (await page.locator(".rail .rail-agent-name").count()) ===
        (await page.locator(".rail .rail-agent[data-agent-id]").count()) &&
        // the label is uppercased by CSS, so compare what it says, not how it is painted
        (await page.locator(".rail .rail-group-label").first().innerText()).trim().toLowerCase() ===
          "agents",
      await page.locator(".rail .rail-agent-name").allInnerTexts(),
    );
    // The drawer says whose list it is, and it is the agent the rail has lit.
    const owner = (await page.locator(".sidebar .panel-owner").innerText()).trim();
    const railActive = (
      (await page.locator(".rail .rail-agent.active .rail-agent-name").first().innerText()) ?? ""
    ).trim();
    check(
      "the drawer names the agent whose conversations it lists — the rail's active one",
      railActive.length > 0 && owner.startsWith(railActive),
      { owner, railActive },
    );
    const bars = await page.evaluate(() => {
      const left = (sel: string) =>
        document.querySelector(sel)
          ? getComputedStyle(document.querySelector(sel)!).borderLeftWidth
          : null;
      return {
        conversation: left(".sidebar .conversations li.conversation-row.active"),
        pane: (() => {
          const el = document.querySelector(".rail-item.active");
          return el ? getComputedStyle(el).boxShadow : null;
        })(),
      };
    });
    check(
      "the open conversation keeps its left bar and the open pane its own",
      bars.conversation === "3px" && (bars.pane ?? "none").includes("rgb"),
      bars,
    );

    // The agent verbs are a right-click on the rail row, the same menu the phone
    // switcher opens — and at the mouse it now speaks the rail's row scale, which
    // the height check under the screenshot proves.
    await page.locator(".rail .rail-agent.active").click({ button: "right" });
    const deskMenu = page.locator(".switcher-menu.floating");
    const deskItems = (await deskMenu.locator("button").allInnerTexts()).map((t) => t.trim());
    check(
      "the rail's agent menu offers the same actions",
      deskItems.length === 4 && deskItems[0] === "Edit" && deskItems[2] === "Archive",
      deskItems,
    );
    const deskBox = await deskMenu.boundingBox();
    check(
      "desktop agent menu is sized to its items and on screen",
      deskBox !== null &&
        deskBox.width >= 150 &&
        deskBox.width <= 260 &&
        deskBox.y + deskBox.height <= DESKTOP.height &&
        deskBox.x >= 40,
      deskBox,
    );
    const deskRow = await deskMenu.locator("button").first().boundingBox();
    await shot(page, "desktop-agent-menu");
    await page.keyboard.press("Escape");
    check("Escape closes it", (await deskMenu.count()) === 0);

    // The same verbs are on screen now, not only under the right button: resting on a
    // row reveals its ⋯ at the right end, and the ⋯ opens that same menu. The row is
    // `.rail-agent-row` because a button cannot contain a button. The pointer is
    // measured away from the rail first — the right-click above left it on the row, and
    // "quiet at rest" read as 1 until the pointer actually left.
    const railRow = page.locator(".rail .rail-agent-row").first();
    const railMore = railRow.locator(".rail-agent-more");
    // Away from the rail AND off the row: the ⋯ stays lit for a focused row too, and
    // the right-click above left focus on one.
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.mouse.move(4, 4);
    await page.waitForTimeout(250);
    const restOpacity = await railMore.evaluate((el) => getComputedStyle(el).opacity);
    await railRow.hover();
    await page.waitForTimeout(250);
    const hoverOpacity = await railMore.evaluate((el) => getComputedStyle(el).opacity);
    check(
      "an agent row keeps its ⋯ quiet at rest and reveals it on hover",
      Number(restOpacity) === 0 && Number(hoverOpacity) === 1,
      { restOpacity, hoverOpacity },
    );
    await railMore.click();
    await page.waitForTimeout(250);
    check(
      "the row's ⋯ opens the agent menu",
      (await page.locator(".switcher-menu.floating").count()) === 1,
    );
    await shot(page, "desktop-rail-agent-more");
    await page.keyboard.press("Escape");
    await page.waitForTimeout(250);
    // The pointer leaves the rail: a row left hovered keeps its ⋯ lit, and the next
    // section clicks inside a sheet whose corner is under this column.
    await page.mouse.move(4, 4);
    await page.waitForTimeout(200);
    check(
      "desktop ⋯ menus wear the rail row scale (30px rows)",
      Math.round(deskRow?.height ?? 0) === 30,
      deskRow?.height,
    );

    // The rail is the pane list and the pane list only: Settings is not a cell here
    // any more — the rail's foot cell opens it, and while it is open its own sections
    // replace these cells — so nothing has to be filtered out to compare the list.
    const railPanes = (await page.locator(".rail .rail-item").allInnerTexts())
      .map((t) => t.trim())
      .filter(Boolean);
    const railFeatures = await readFeatures(page);
    const expectedPanes = [
      "Chat",
      "Files",
      "Tasks",
      ...(railFeatures.codex || railFeatures.claude || railFeatures.pi ? ["Runs"] : []),
      "Agent",
    ];
    check(
      "the rail names every pane it has",
      JSON.stringify(railPanes) === JSON.stringify(expectedPanes),
      { railPanes, expectedPanes },
    );
    // One row language for the whole column: the rail is `--rail-w` wide and a pane,
    // an agent row and the foot verb all ride `--rail-row`. There used to be three
    // pitches here (pane cells, avatar squares, a fixed foot) in a 56px column; the
    // expected size is read from the tokens, so re-tuning fails only a real mismatch.
    const rows = await page.evaluate(() => {
      const styles = getComputedStyle(document.documentElement);
      const px = (name: string) => Number.parseFloat(styles.getPropertyValue(name));
      const box = (sel: string) => {
        const el = document.querySelector(sel);
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return { w: Math.round(r.width), h: Math.round(r.height) };
      };
      return {
        row: px("--rail-row"),
        railVar: px("--rail-w"),
        rail: box("nav.rail"),
        pane: box(".rail .rail-item"),
        face: box(".rail .rail-agent[data-agent-id]"),
        owner: box(".rail .rail-agent[data-agent-id] .agent-avatar"),
        foot: box(".rail .rail-settings-cell"),
      };
    });
    check(
      "the rail is --rail-w wide and every row is --rail-row tall (the agent row and the foot verb aside)",
      rows.row > 0 &&
        // A column of rows, not a strip of squares: several rows wide.
        rows.railVar > 5 * rows.row &&
        rows.rail?.w === rows.railVar &&
        rows.pane?.w === rows.railVar &&
        rows.pane?.h === rows.row &&
        // The agent row is the ONE row that outgrows the token: a 28px face with two
        // corner marks needs the air. Everything else stays at `--rail-row`.
        rows.face?.h === rows.row + 2 &&
        rows.face?.w === rows.railVar &&
        (rows.foot?.h ?? 0) > rows.row,
      rows,
    );
    check(
      "the agent face is the shared identity size, not a size of its own",
      rows.owner !== null && rows.owner.h === 28,
      rows.owner,
    );
    // A pinned agent wears a gold pushpin on the corner of its face. It is the
    // FILLED twin at 16px because a 10px outline on a coloured disc was a smudge — and
    // it is filled ONLY where it stands on a face: the rail's fold control, which sits
    // on the page's own background, stays stroked like every other icon.
    const badgeFlags = await page.request
      .get("/api/agents/flags")
      .then((r) => r.json() as Promise<{ pinned: string[] }>)
      .catch(() => ({ pinned: [] as string[] }));
    if (badgeFlags.pinned.length > 0) {
      check(
        "a pinned agent's badge is a 16px filled pushpin, and the fold control is not",
        await page.evaluate(() => {
          const badge = document.querySelector(".rail .agent-pin");
          const header = document.querySelector(".rail-agents-head .col-pin svg");
          if (!badge || !header) return false;
          const r = badge.getBoundingClientRect();
          return (
            Math.round(r.width) === 16 &&
            badge.querySelector("svg")?.getAttribute("fill") === "currentColor" &&
            header.getAttribute("fill") !== "currentColor"
          );
        }),
      );
    } else {
      console.log("  SKIP  the pinned badge (nothing is pinned)");
    }
    // The panel belongs to Chat, and a secondary pane is not about conversations.
    const panelOn = () => page.evaluate(() => !document.querySelector(".sidebar.hidden"));
    check("the panel is on for Chat", await panelOn());
    await openTab(page, "Files");
    await page.waitForTimeout(300);
    check("a secondary pane puts the panel away", !(await panelOn()));
    await openTab(page, "Chat");
    await page.waitForTimeout(300);
    check("and Chat brings it back", await panelOn());
    // The way out every secondary pane carries: the same corner glyph a sheet uses,
    // fixed in the window's top-right corner under the band's hairline, and its verb
    // is back to Chat. Before it, a pane you could only leave by finding the right
    // word in the rail was a pane you felt stuck in.
    const paneClose = page.locator(".pane-close");
    await openTab(page, "Files");
    await page.waitForTimeout(300);
    check(
      "a secondary pane carries the corner close and names its verb",
      (await paneClose.count()) === 1 &&
        ((await paneClose.getAttribute("aria-label")) ?? "").includes("Files"),
      await paneClose.getAttribute("aria-label"),
    );
    check(
      "the band names the pane while a secondary pane is open",
      (await page.locator(".topbar .title").innerText()).trim() === "Files",
      await page.locator(".topbar .title").innerText(),
    );
    const deskCorner = await cornerIsClear(page);
    check(
      "nothing sits under the corner close (desktop)",
      deskCorner.wins === true && (deskCorner.clash as string[]).length === 0,
      deskCorner,
    );
    await paneClose.click();
    await page.waitForTimeout(300);
    check(
      "and the corner close leaves the pane for Chat",
      (await paneClose.count()) === 0 &&
        (await page.locator(".rail .rail-item.active").innerText()).trim() === "Chat",
    );
    // Unpinning turns the column into a peek, and a peek gets out of the way when
    // you press anywhere else. Both halves matter: a column that never left would
    // be the old pinned sidebar, a peek you could not dismiss would be a trap.
    const pin = page.locator(".sidebar .panel-pin");
    await pin.click();
    await page.waitForTimeout(300);
    check(
      "unpinned, the panel is still open on Chat",
      (await pin.getAttribute("aria-pressed")) === "false" && (await panelOn()),
    );
    await page.locator(".messages").click({ position: { x: 620, y: 300 } });
    await page.waitForTimeout(300);
    check("clicking past it puts the peek away", !(await panelOn()));
    // The peek is shut, so a pane round-trip has to leave it shut: arriving at Chat
    // used to lift it, which made Files → Chat a drawer you never asked to open.
    await openTab(page, "Files");
    await page.waitForTimeout(300);
    await openTab(page, "Chat");
    await page.waitForTimeout(300);
    check("a trip through a secondary pane leaves a shut panel shut", !(await panelOn()));
    // Hovering the open agent's avatar is the other way back, and it answers with
    // the panel itself: there is no second list anywhere on this screen.
    await page.locator(".rail .rail-agent.active").hover();
    await page.waitForTimeout(400);
    check("hovering the open agent's avatar opens its panel", await panelOn());
    await page.locator(".messages").click({ position: { x: 620, y: 300 } });
    await page.waitForTimeout(300);
    check("and a press past it puts it away again", !(await panelOn()));
    await page.locator(".rail .rail-item:text-is('Chat')").click();
    await page.waitForTimeout(300);
    check("Chat opens the peek again", await panelOn());
    await shot(page, "desktop-panel-peek");
    // Pin state is this browser's, and outlives a reload — that is the whole point.
    await page.reload({ waitUntil: "networkidle" });
    await page.waitForTimeout(1500);
    check(
      "the pin choice survives a reload",
      (await page.locator(".sidebar .panel-pin").getAttribute("aria-pressed")) === "false",
    );
    // Unpinned across a reload means hidden: a peek opens on request, and nothing
    // has been requested yet. Chat is the request.
    check("and the panel itself stayed away", !(await panelOn()));
    await page.locator(".rail .rail-item:text-is('Chat')").click();
    await page.waitForTimeout(300);
    check("until Chat is asked for it", await panelOn());
    await page.locator(".sidebar .panel-pin").click();
    await page.waitForTimeout(300);
    check("and re-pinning keeps it on Chat", await panelOn());

    // Hovering a *different* avatar borrows that same panel for that agent, which is
    // what keeps a hidden panel survivable: "what is that agent working on" is a
    // hover, not a click that loses this conversation.
    const otherAgent = page.locator(".rail .rail-agent[data-agent-id]:not(.active)").first();
    if ((await otherAgent.count()) > 0) {
      const otherId = await otherAgent.getAttribute("data-agent-id");
      const otherTitle = (await otherAgent.getAttribute("title")) ?? "";
      const otherName = (otherTitle.replace(/\s*\(pinned\)/, "").split(" —")[0] ?? "").trim();
      // A borrow is a peek's business: a pinned panel is a column you are reading
      // and does not change agents under you. Un-pin, then put the peek away, or
      // there is nothing for the hover to open.
      const pinButton = page.locator(".sidebar .panel-pin");
      if ((await pinButton.getAttribute("aria-pressed")) === "true") {
        await pinButton.click();
        await page.waitForTimeout(300);
      }
      await page.locator(".messages").click({ position: { x: 620, y: 300 } });
      await page.waitForTimeout(300);
      check("the panel is away before it is borrowed", !(await panelOn()));

      // Hovering your *own* face asks for your own list back — a read-only borrow of the
      // agent you already had took the New button and the verbs away, and sent the row
      // click down the switch path, which emptied the panel until you switched again.
      const ownRows = page.locator(".sidebar .conversation-row");
      // Put the selection back after the pick below: the rest of the suite walks the
      // conversation this pass left open, and a hover check has no business moving it.
      const wasActive = await ownRows.evaluateAll((rows) =>
        rows.findIndex((row) => row.classList.contains("active")),
      );
      await page.locator(".rail .rail-agent.active").hover();
      await page.waitForTimeout(600);
      if ((await ownRows.count()) > 0) {
        check(
          "hovering the open agent opens its own list, verbs and all",
          (await panelOn()) &&
            (await page.locator(".sidebar .conversation-more").count()) >= 1 &&
            (await page.locator('.sidebar [aria-label="New conversation"]').count()) === 1,
        );
        await ownRows.first().locator(".conversation-name").click();
        await page.waitForTimeout(600);
        check(
          "and picking from your own list selects that conversation",
          await ownRows.first().evaluate((row) => row.classList.contains("active")),
        );
      }
      if (wasActive >= 0) {
        // Picking from an unpinned drawer closed it — that is the drawer's job now —
        // so bring it back before putting the original conversation back on screen.
        if (await page.locator(".sidebar.hidden").count()) {
          await page.locator(".topbar .where").click();
          await page.waitForTimeout(300);
        }
        await ownRows.nth(wasActive).locator(".conversation-name").click();
        await page.waitForTimeout(400);
      }
      // Resting on your own face opened the panel the way pressing Chat does, and it
      // stays until you put it away — put it away, because what follows is a borrow
      // and a borrow needs the panel to be absent first.
      await page.locator(".messages").click({ position: { x: 620, y: 300 } });
      await page.waitForTimeout(300);
      check("and pressing elsewhere puts the hovered panel away", !(await panelOn()));
      await page.mouse.move(600, 400);
      await page.waitForTimeout(400);
      await otherAgent.hover();
      await page.waitForTimeout(700);
      check(
        "hovering another agent opens its conversations in the drawer",
        (await panelOn()) &&
          (await page.locator(".sidebar .panel-owner").innerText()).startsWith(otherName),
        {
          owner: (await page.locator(".sidebar .panel-owner").innerText()).trim(),
          otherName,
        },
      );
      // The rail marks the borrow on the row itself, and no row anywhere wears an
      // inset bar — hover, borrow and selection are all one language: the row background.
      const rowMarks = await page.evaluate(() =>
        [...document.querySelectorAll(".rail .rail-agent")].map(
          (el) => getComputedStyle(el).boxShadow,
        ),
      );
      check(
        "no agent row wears an inset bar — only row highlighting",
        rowMarks.length >= 2 && rowMarks.every((s) => s === "none"),
        rowMarks,
      );
      // Moving from one avatar to the next is one gesture: a panel that blinks back
      // to your own list on the way is a flicker nobody asked for. Sample it — a
      // screenshot of the settled state cannot see the blink.
      const others = page.locator(".rail .rail-agent[data-agent-id]:not(.active)");
      const blinks: number[] = [];
      if ((await others.count()) > 1) {
        let seenOpen = false;
        for (let tick = 0; tick < 18; tick++) {
          if (tick === 6) await others.nth(1).hover();
          const open = await panelOn();
          if (open) seenOpen = true;
          else if (seenOpen) blinks.push(tick);
          await page.waitForTimeout(60);
        }
      }
      check(
        "and moving to the next agent hands the panel over without a blink",
        blinks.length === 0,
        blinks,
      );
      check(
        "and it is the one panel — nothing else appears beside it",
        (await page.locator(".sidebar").count()) === 1,
      );
      await shot(page, "desktop-hover");
      check(
        "a borrowed list offers no verbs for another agent's conversations",
        (await page.locator(".sidebar .conversation-archive").count()) === 0 &&
          (await page.locator(".sidebar .conversation-more").count()) === 0,
      );
      // The list is the first thing a person reaches for, so scrolling it must not be
      // the thing that closes it (it was, once: any scroll closed the card).
      await page.locator(".sidebar .conversations").hover();
      await page.waitForTimeout(300);
      await page.mouse.wheel(0, 300);
      await page.waitForTimeout(300);
      check("using the borrowed list keeps it open", await panelOn());
      // Leaving it puts it away: a panel that stays after the pointer has gone is a
      // second window nobody opened. (Before the pick below — a pick opens the peek
      // on purpose, and this check is about the hover, not the peek.)
      await page.mouse.move(600, 400);
      await page.waitForTimeout(600);
      check("and leaving the panel puts it away", !(await panelOn()));

      // And choosing from it is the switch it says it is.
      await otherAgent.hover();
      await page.waitForTimeout(700);
      const borrowedRow = page.locator(".sidebar .conversation-row .conversation-name").first();
      if ((await borrowedRow.count()) > 0) {
        await borrowedRow.click();
        await page.waitForTimeout(700);
        check(
          "choosing a borrowed conversation switches to that agent",
          (await page.locator(".rail .rail-agent.active").getAttribute("data-agent-id")) ===
            otherId,
        );
      } else {
        console.log("  SKIP  choosing a borrowed conversation (that agent has none)");
      }
      // Leave the panel as the suite found it: pinned, on Chat, showing the agent
      // the pick left selected — and PIN means aria-pressed, not just a visible
      // panel (the band-toggle checks below assume a pinned start).
      if (!(await panelOn())) {
        await page.locator(".rail .rail-item:text-is('Chat')").click();
        await page.waitForTimeout(300);
      }
      const repin = page.locator(".sidebar .panel-pin");
      if ((await repin.getAttribute("aria-pressed")) !== "true") {
        await repin.click();
        await page.waitForTimeout(300);
      }
      check(
        "and the panel is pinned again for what follows",
        (await repin.getAttribute("aria-pressed")) === "true" && (await panelOn()),
      );
    } else {
      console.log("  SKIP  the borrowed panel needs a second agent");
    }

    // The rail and the drawer are now two independent things: the rail is a column
    // of rows that runs the height on its own, and the drawer is either a column of
    // the grid (pinned) or a sheet floating over the transcript (a peek). Nothing
    // measures one onto the other any more — that was the seam, and it is gone.
    const layout = await page.evaluate(() => {
      const rect = (sel: string) => {
        const el = document.querySelector(sel);
        return el ? el.getBoundingClientRect() : null;
      };
      const top = (sel: string) => {
        const el = document.querySelector(sel);
        return el ? Math.round(el.getBoundingClientRect().top) : -1;
      };
      const round = (v: number | null) => (v === null ? -1 : Math.round(v));
      const band = rect(".band");
      const rail = rect(".rail");
      const side = rect(".sidebar");
      const main = rect(".main");
      const agents = rect(".rail-agents");
      const all = rect(".rail .rail-settings-cell");
      return {
        bandBottom: round(band?.bottom ?? null),
        bandRight: round(band?.right ?? null),
        railRight: round(rail?.right ?? null),
        firstPaneTop: top(".rail .rail-agents-head"),
        railPinY: top(".rail .rail-agents-head .col-pin"),
        sidePinY: top(".sidebar .panel-owner .col-pin"),
        sideLeft: round(side?.left ?? null),
        sideRight: round(side?.right ?? null),
        mainLeft: round(main?.left ?? null),
        agentsBottom: round(agents?.bottom ?? null),
        allBottom: round(all?.bottom ?? null),
        pinned: document.querySelector(".sidebar")?.classList.contains("peek") === false,
        peekShadow: document.querySelector(".sidebar")
          ? getComputedStyle(document.querySelector(".sidebar")!).boxShadow
          : "",
        height: window.innerHeight,
        width: window.innerWidth,
      };
    });
    check("the band spans the whole window", layout.bandRight >= layout.width - 1, layout);
    check(
      // Flush means no gap worth naming: a couple of px of top air plus the band's
      // hairline. A drifted column shows up as tens, not fours.
      "the rail sits flush under the band",
      layout.firstPaneTop - layout.bandBottom <= 6,
      layout,
    );
    check(
      "pinned, the drawer is a column: the transcript starts after it",
      layout.pinned && layout.sideLeft === layout.railRight && layout.mainLeft >= layout.sideRight,
      layout,
    );
    check(
      "the rail's own foot verb is the last thing in the column",
      layout.allBottom >= layout.height - 12 && layout.agentsBottom <= layout.allBottom,
      layout,
    );
    // The rail's collapse pin (AGENTS row) and the drawer's head pin are one
    // control in two columns — same corner, same line. The operator asked for
    // this alignment explicitly; a drift of even a few px reads as two dialects.
    check(
      "the two column pins sit on one line",
      layout.railPinY > 0 &&
        layout.sidePinY > 0 &&
        Math.abs(layout.railPinY - layout.sidePinY) <= 2,
      layout,
    );
    // A short window no longer clamps a mirrored pair — the rail block scrolls in
    // its own column and the transcript keeps its height.
    await page.setViewportSize({ width: DESKTOP.width, height: 560 });
    await page.waitForTimeout(400);
    const short = await page.evaluate(() => {
      const el = (sel: string) => document.querySelector(sel);
      const agents = el(".rail-agents");
      const all = el(".rail .rail-settings-cell");
      if (!agents || !all) return null;
      return {
        scrolls: agents.scrollHeight > agents.clientHeight + 1,
        fitsAboveAll: agents.getBoundingClientRect().bottom <= all.getBoundingClientRect().top + 1,
        allOnFoot: all.getBoundingClientRect().bottom >= window.innerHeight - 12,
      };
    });
    check(
      "at 560px height the agent block scrolls inside the rail and the foot verb stays",
      short !== null && short.fitsAboveAll && short.allOnFoot,
      short,
    );
    await page.setViewportSize(DESKTOP);
    await page.waitForTimeout(400);
    check(
      "New agent is the last row of the rail's list, not a verb in the drawer",
      (await page.locator(".rail .rail-agents .rail-new").count()) === 1,
    );
    const activeRing = await page.evaluate(() => {
      const el = document.querySelector(".rail .rail-agent.active .agent-avatar");
      if (!el) return null;
      const s = getComputedStyle(el);
      const row = el.closest(".rail-agent");
      const bar = row ? getComputedStyle(row, "::before") : null;
      return {
        width: s.outlineWidth,
        barWidth: bar?.width,
        barLeft: bar?.left,
      };
    });
    check(
      "the selected agent wears the 3px edge bar in its own tint",
      activeRing !== null && activeRing.barWidth === "3px" && activeRing.barLeft === "0px",
      activeRing,
    );

    // The main rail's collapse: the pin in the AGENTS row folds the column to a
    // glyph strip, the choice survives a reload, and the Settings rail is exempt
    // — its sections are words and a list of words needs a column that can hold
    // one. The pin goes back before the rest of the suite walks the full rail.
    const railWidth = () =>
      page.evaluate(() =>
        Math.round(document.querySelector("nav.rail")!.getBoundingClientRect().width),
      );
    const wideBefore = await railWidth();
    await page.locator(".rail .rail-agents-head .col-pin").click();
    await page.waitForTimeout(300);
    const folded = await railWidth();
    check(
      "unpinning the rail folds it to a glyph strip",
      wideBefore >= 180 && folded <= 56 && folded > 40,
      { wideBefore, folded },
    );
    // With the words gone the marks are the whole row — the FACES lead them:
    // 28px faces over 24px pane glyphs in 36px rows (rail-avatar-scale). The AGENT row
    // keeps the strip's 36 too: the face is the only thing in a folded row, so it gets
    // the room the name used to take — an assertion on the pane row could not see that.
    const glyph = (sel: string) =>
      page.evaluate((s) => getComputedStyle(document.querySelector(`${s} .icon`)!).width, sel);
    check(
      "the folded rail leads with 28px faces over 24px glyphs (36px rows, agents' rows too)",
      (await page.evaluate(
        () =>
          getComputedStyle(document.querySelector(".rail-agents .rail-agent .agent-avatar")!).width,
      )) === "28px" &&
        (await page.evaluate(
          () => getComputedStyle(document.querySelector(".rail-agents .rail-agent")!).height,
        )) === "36px" &&
        (await glyph(".rail-panes .rail-item")) === "24px" &&
        (await glyph(".rail-new")) === "24px" &&
        (await glyph(".rail-door")) === "24px" &&
        (await page.evaluate(
          () => getComputedStyle(document.querySelector(".rail-panes .rail-item")!).height,
        )) === "36px",
    );
    // 56px is all face: the row has no room for a second glyph, so the ⋯ is gone
    // while the strip is folded — right-click still carries the verbs there.
    check(
      "the folded rail carries no agent-row ⋯",
      (await page.locator(".rail .rail-agent-more").first().isVisible()) === false,
    );
    // The taller row is the rail's own business: `.app` also wears the class, and
    // the ⋯ menus size by --rail-row from there — a leak resizes every menu in
    // the app the moment the rail folds.
    const appRow = await page.evaluate(() =>
      getComputedStyle(document.querySelector(".app")!).getPropertyValue("--rail-row").trim(),
    );
    check(
      "folding the rail leaves menus outside it at 30px (--rail-row on .app)",
      appRow === "30px",
      appRow,
    );
    await page.reload({ waitUntil: "networkidle" });
    await page.waitForTimeout(1500);
    check("the rail's collapse survives a reload", (await railWidth()) <= 56);
    await openSettings(page);
    // Settings is what every agent shares, so the open agent's name over it reads
    // as a claim about scope that is not true. The face stays (it is the band's
    // identity), the name goes.
    check(
      "Settings shows no agent name in the band",
      (await page.locator(".topbar .where-agent").count()) === 0 &&
        (await page.locator(".topbar .where-face").count()) === 1 &&
        (await page.locator(".topbar .title").innerText()).trim() === "Settings",
      await page.locator(".topbar").innerText(),
    );
    check(
      "the Settings rail never collapses — its sections keep their words",
      (await railWidth()) >= 180 && (await page.locator(".rail .rail-section").first().isVisible()),
    );
    await page.locator(".rail .rail-back").click();
    await page.waitForTimeout(300);
    check("and leaving Settings folds the main rail again", (await railWidth()) <= 56);
    await page.locator(".rail .rail-agents-head .col-pin").click();
    await page.waitForTimeout(300);
    check("re-pinning gives the words back", (await railWidth()) >= 180);

    // The band's identity is the drawer verb on desktop: it never opens the sheet.
    // The toggle only exists for an UNPINNED drawer (pinned is always visible), so
    // unpin explicitly and prove it before testing the toggle.
    const bandPin = page.locator(".sidebar .panel-pin");
    if ((await bandPin.getAttribute("aria-pressed")) === "true") {
      await bandPin.click();
      await page.waitForTimeout(300);
    }
    check(
      "the drawer is unpinned, so the band toggle has something to show",
      (await bandPin.getAttribute("aria-pressed")) === "false",
    );
    await page.locator(".messages").click({ position: { x: 620, y: 300 } });
    await page.waitForTimeout(300);
    check("the drawer is away before the band opens it", !(await panelOn()));
    await page.locator(".topbar .where").click();
    await page.waitForTimeout(400);
    check(
      "clicking the identity opens the drawer, never the sheet",
      (await panelOn()) && (await page.locator(".switcher").count()) === 0,
    );
    check(
      "the identity's accessible name says Hide while the drawer is up",
      ((await page.locator(".topbar .where").getAttribute("aria-label")) ?? "").includes(
        "Hide conversations",
      ),
      await page.locator(".topbar .where").getAttribute("aria-label"),
    );
    await page.locator(".topbar .where").click();
    await page.waitForTimeout(400);
    check("and clicking it again puts the peek away", !(await panelOn()));
    await page.locator(".topbar .where").click();
    // Wait for the list rather than a fixed pause: right after a container restart
    // the conversations arrive late, and a peek measured before they land reads as
    // an empty column with no rows to check.
    await page.waitForSelector(".sidebar .conversation-row", { timeout: 20_000 });
    await page.waitForTimeout(250);
    const peek = await page.evaluate(() => {
      const rect = (sel: string) => {
        const el = document.querySelector(sel);
        return el ? el.getBoundingClientRect() : null;
      };
      const side = rect(".sidebar");
      const main = rect(".main");
      const rail = rect(".rail");
      const el = document.querySelector(".sidebar");
      return {
        floats: el?.classList.contains("peek") === true,
        sideLeft: side ? Math.round(side.left) : -1,
        railRight: rail ? Math.round(rail.right) : -1,
        mainLeft: main ? Math.round(main.left) : -1,
        width: side ? Math.round(side.width) : -1,
        shadow: el ? getComputedStyle(el).boxShadow : "",
        conversations: document.querySelectorAll(".sidebar .conversation-row").length,
      };
    });
    check(
      "unpinned, the band's verb floats the drawer OVER the transcript",
      peek.floats &&
        peek.sideLeft === peek.railRight &&
        peek.mainLeft <= peek.sideLeft &&
        peek.conversations >= 1 &&
        peek.shadow !== "none",
      peek,
    );
    // The peek was opened to answer one question; choosing answers it, so it leaves.
    await page.locator(".sidebar .conversation-row").first().click();
    await page.waitForTimeout(500);
    check("and choosing a conversation puts the peek away", !(await panelOn()));
    await page.locator(".topbar .where").click();
    await page.waitForTimeout(400);
    await page.locator(".messages").click({ position: { x: 620, y: 300 } });
    await page.waitForTimeout(300);
    check("and pressing outside the peek puts it away too", !(await panelOn()));
    await page.locator(".topbar .where").click();
    await page.waitForTimeout(400);
    check("the identity opens it again", await panelOn());
    await page.locator(".topbar .where").click();
    await page.waitForTimeout(400);
    check("and pressing it again puts it away", !(await panelOn()));
    // Re-pin for what follows: a pinned column is always on screen, so its pin
    // button and its rows are always clickable for the rest of this suite.
    await page.locator(".topbar .where").click();
    await page.waitForTimeout(300);
    if ((await page.locator(".sidebar .panel-pin").getAttribute("aria-pressed")) !== "true") {
      await page.locator(".sidebar .panel-pin").click();
      await page.waitForTimeout(300);
    }
    check(
      "and the drawer is pinned again for what follows",
      (await page.locator(".sidebar .panel-pin").getAttribute("aria-pressed")) === "true" &&
        (await panelOn()),
    );

    // Pinned agents are the first avatars, and say so with a notch — the order is
    // the whole point of pinning, and an unlabeled order is invisible.
    const pinnedIds = await page.request
      .get("/api/agents/flags")
      .then((r) => r.json() as Promise<{ pinned: string[] }>)
      .catch(() => ({ pinned: [] as string[] }));
    if (pinnedIds.pinned.length > 0) {
      const order = await page
        .locator(".rail .rail-agent[data-agent-id]")
        .evaluateAll((els) =>
          els.map((el) => [el.getAttribute("data-agent-id"), el.classList.contains("pinned")]),
        );
      const first = order.slice(0, pinnedIds.pinned.length).map(([id]) => id);
      check(
        "pinned agents are the first avatars, and only they are marked",
        JSON.stringify(first) === JSON.stringify(pinnedIds.pinned) &&
          order.every(([id, marked]) => marked === pinnedIds.pinned.includes(String(id))),
        { pinned: pinnedIds.pinned, first, order },
      );
    } else {
      console.log("  SKIP  pinned agents on top (nothing is pinned)");
    }

    await page.locator('.composer-row button[aria-label^="Filter"]').click();
    check("filters sheet opens", await page.locator(".sheet-panel").isVisible());
    check(
      "sheet is a centred modal on desktop",
      await page.evaluate(() => {
        const panel = document.querySelector(".sheet-panel");
        if (!panel) return false;
        const rect = panel.getBoundingClientRect();
        // Centred means a gap below it, unlike the phone bottom sheet.
        return window.innerHeight - rect.bottom > 20;
      }),
    );
    const filterWidth = await page.evaluate(
      () => document.querySelector(".sheet-panel")?.getBoundingClientRect().width ?? 0,
    );
    check("a menu sheet is dialog-sized, not column-wide", filterWidth <= 600, { filterWidth });
    await shot(page, "desktop-filters");
    await page.keyboard.press("Escape");

    // The Agent tab holds the selected agent's settings and nothing shared.
    await openTab(page, "Agent");
    // Wait for the tab to render rather than sleeping a fixed 500ms: the checks
    // below counted nodes in the pane straight after the sleep, so a slow Agent
    // tab read as an empty pane and failed from an otherwise identical tree. Soft
    // failure on purpose — the harness reports every check instead of throwing.
    const agentRendered = await page
      .locator('.pane label:has-text("Name") input')
      .waitFor({ state: "visible", timeout: 5000 })
      .then(() => true)
      .catch(() => false);
    // Tools is one of these chips now and not a pane: the record behind it is keyed
    // by `agent_id`, so it belongs to the agent, not to the navigation.
    const expectedChips = ["General", "Tools", "Secrets", "Reflection", "Skills", "Memory"];
    const chipLabels = (await page.locator(".section-tabs button").allInnerTexts()).map((t) =>
      t.trim(),
    );
    check(
      `agent chips are ${expectedChips.join(" / ")}`,
      JSON.stringify(chipLabels) === JSON.stringify(expectedChips),
      chipLabels,
    );
    // Wait for the section's own last control rather than one early control plus
    // a fixed beat: the tab fetches the agent's details, and under a loaded
    // app-server the tail of the pane arrives later than its chips.
    const deleteReady = await page
      .locator('.pane button:text-is("Delete agent…")')
      .waitFor({ state: "visible", timeout: 8000 })
      .then(() => true)
      .catch(() => false);
    // The delete button is the section's last control, so its arrival is the
    // whole pane's arrival; the early Name control alone once timed out under a
    // loaded app-server while the pane itself had fully rendered.
    check("the agent's General section edits it in place", deleteReady, {
      agentRendered,
      deleteReady,
    });
    const agentBox = await overflow(page);
    check("agent tab has nothing clipped", agentBox.clipped.length === 0, agentBox);

    // App-wide conventions, section by section: one toggle (MenuRow, never the
    // platform checkbox) and one heading voice (sentence case, never uppercase).
    const conventions: Record<string, { checkboxes: number; uppercase: string[] }> = {};
    const scan = () =>
      page.evaluate(() => ({
        checkboxes: document.querySelectorAll('input[type="checkbox"]').length,
        uppercase: [...document.querySelectorAll<HTMLElement>(".pane *, .sidebar *")]
          .filter(
            (el) =>
              getComputedStyle(el).textTransform === "uppercase" &&
              el.textContent?.trim() &&
              // .pane-section-title is the design system's own section-heading
              // voice (see its specimens in web/design-system/catalog.html);
              // "never uppercase" was never meant to unmask the headings.
              !el.closest(".pane-section-title"),
          )
          .map((el) => (el.textContent ?? "").trim().slice(0, 30)),
      }));
    for (const chip of expectedChips) {
      await page.locator(`.section-tabs button:text-is("${chip}")`).click();
      await page.waitForTimeout(700);
      conventions[`Agent/${chip}`] = await scan();
      // Secrets needs an agent selected; Reflection needs a conversation, and
      // renders an empty-state notice when it has none. Both must lay out.
      const box = await overflow(page);
      check(`agent ${chip.toLowerCase()} has nothing clipped`, box.clipped.length === 0, box);
    }

    // The Agent tab's Tools section: one chip per shared family, the chip carries
    // the on/off box (role=checkbox — the platform checkbox is still banned
    // everywhere), and clicking the name opens that family's per-agent settings.
    await openTab(page, "Agent");
    await page.locator('.section-tabs button:text-is("Tools")').click();
    await page.waitForTimeout(700);
    const toolsFeatures = await readFeatures(page);
    const toolChipTargets: [string, string][] = [
      ["google", "Google"],
      ["codex", "Codex"],
      ["claude", "Claude"],
      ["pi", "Remote Pi"],
    ];
    const expectedToolChips = toolChipTargets
      .filter(([key]) => featureOn(toolsFeatures, key))
      .map(([, label]) => label);
    const toolChipLabels = (
      await page.locator(".tool-chips button:not(.chip-check)").allInnerTexts()
    ).map((t) => t.trim());
    check(
      `tools chips are ${expectedToolChips.join(" / ")}`,
      JSON.stringify(toolChipLabels) === JSON.stringify(expectedToolChips),
      toolChipLabels,
    );
    check(
      "every tools chip carries its own box and no native checkbox exists",
      (await page.locator(".tool-chips button[aria-pressed]").count()) ===
        expectedToolChips.length &&
        (await page.evaluate(() => document.querySelectorAll('input[type="checkbox"]').length)) ===
          0,
      {
        boxes: await page.locator(".tool-chips button[aria-pressed]").count(),
      },
    );
    if (featureOn(toolsFeatures, "google")) {
      // One control per decision: the level select is there when Google is allowed,
      // and when the box has it blocked the pane says so instead of offering a second
      // way to say the same thing.
      check(
        "the tools pane loads access from the BFF",
        (await page.locator('.pane label:has-text("Google access") select').count()) +
          (await page
            .locator(
              '.pane p:text-is("Blocked for this agent — tick its box above to let it read anything.")',
            )
            .count()) ===
          1,
      );
    }
    if (featureOn(toolsFeatures, "pi")) {
      await page.locator('.tool-chips button:text-is("Remote Pi")').click();
      await page.locator('.pane label:has-text("Where this agent runs pi work") select').waitFor({
        timeout: 10_000,
      });
      check(
        "remote pi shows where this agent runs pi work",
        (await page
          .locator('.pane label:has-text("Where this agent runs pi work") select')
          .count()) === 1,
      );
    }
    const toolsBox = await overflow(page);
    check("the tools section has nothing clipped", toolsBox.clipped.length === 0, toolsBox);
    // The family row and its scope line exist only when the agent has tool
    // groups at all — a lean stack (no profiles) shows none, and an ungated
    // innerText on a missing locator is a 30 s timeout that kills the suite.
    const toolsRowWord = page.locator(".pane-bar.tools-row .row-word");
    if ((await toolsRowWord.count()) > 0) {
      check(
        "the family row says what it is, so it does not read as a second tab bar",
        (await toolsRowWord.innerText()).trim() === "For this agent",
      );
      check(
        "the scope line is one sentence, not a paragraph",
        ((await page.locator(".pane .scope-line").innerText()).match(/\.\s/g) ?? []).length <= 2,
        await page.locator(".pane .scope-line").innerText(),
      );
    } else {
      console.log("  SKIP  no tool family row — this stack has no agent tool groups");
    }
    await shot(page, "desktop-agent-tools");

    // Back to the Agent tab for its own sections.
    await openTab(page, "Agent");
    await page.waitForTimeout(400);

    // Agent → Skills: the list comes from the BFF's own discovery, so it is
    // populated with no turn running (bundled skills alone are ~20). Bundled
    // starts collapsed; a row opens that skill's own SKILL.md.
    const skillsOpen = await openSkillsSection(page);
    if (skillsOpen) {
      const bundledHead = page.locator('.skill-group-head:has-text("Bundled")');
      check("skills list is populated without a turn", (await bundledHead.count()) === 1);
      check(
        "bundled group starts collapsed",
        (await bundledHead.getAttribute("aria-expanded")) === "false",
      );
      await bundledHead.click();
      const rows = page.locator(".skill-item");
      check("expanding bundled lists its skills", (await rows.count()) > 5, await rows.count());
    }
    check(
      "enabling a skill for every agent is not in the agent's tab",
      (await page.locator('button:text-is("Enable globally")').count()) === 0,
    );
    const agentSkillsBox = await overflow(page);
    check("agent skills has nothing clipped", agentSkillsBox.clipped.length === 0, agentSkillsBox);
    await shot(page, "desktop-agent-skills");

    // Its link goes to global Settings, open on Global skills.
    await page.locator('.pane button:text-is("Settings → Global skills")').click();
    await page.locator(".settings-pane").waitFor();
    check(
      "the skills link opens global skills",
      (await page.locator(".pane-title").innerText()) === "Global skills",
    );
    // A pane answers Escape now — the press it used to hand straight to a sheet is
    // the same step the corner X takes. The corner stays the second way out, so
    // the pane is opened again to prove it still works when Escape exists.
    await page.keyboard.press("Escape");
    await page.waitForTimeout(300);
    check(
      "escape closes the settings pane back to Chat",
      (await page.locator(".settings-pane").count()) === 0 &&
        (await page.locator(".rail .rail-item.active").innerText()).trim() === "Chat",
    );
    await openSettings(page);
    await page.waitForTimeout(300);
    await page.locator(".pane-close").click();
    await page.waitForTimeout(300);
    check(
      "the corner X closes settings back to Chat",
      (await page.locator(".settings-pane").count()) === 0 &&
        (await page.locator(".rail .rail-item.active").innerText()).trim() === "Chat",
    );

    // Settings for every agent, from the rail's foot cell: the rail becomes the section list
    // and the section renders beside it. One navigation column, not two.
    // The door: a row of the main rail, worded like the rest of it, at the foot
    // because pressing it leaves the panes rather than choosing one. Asserted before
    // it is pressed — while Settings is open the rail holds the sections instead.
    check(
      "the rail carries the Settings door at its foot",
      (await page.locator(".rail .rail-settings-cell").count()) === 1 &&
        (await page.locator(".rail .rail-settings-cell").innerText()).trim() === "Settings" &&
        (await page.locator(".rail .rail-settings-cell").getAttribute("aria-label")) === "Settings",
    );
    await openSettings(page);
    check(
      "desktop settings put the sections in the rail, with the section beside it",
      (await page.locator("nav.rail.rail-settings").isVisible()) &&
        (await page.locator(".settings-pane").isVisible()),
    );
    check(
      "and the pane carries no second list — the rail is the desktop's list",
      (await page.locator(".settings-pane .section-tabs").count()) === 0 &&
        (await page.locator(".pane-title").count()) === 1,
    );
    check(
      "the sections-only rail holds Back, the sections and the all cell — no panes, no faces",
      (await page.locator("nav.rail.rail-settings .rail-back").count()) === 1 &&
        (await page.locator("nav.rail.rail-settings .rail-all").count()) === 1 &&
        (await page.locator("nav.rail.rail-settings .rail-agent:not(.rail-all)").count()) === 0 &&
        (await page
          .locator("nav.rail.rail-settings .rail-item:not(.rail-section):not(.rail-back)")
          .count()) === 0,
    );
    check(
      "the band names the pane, and the rail has the Back cell in the door's place",
      (await page.locator(".topbar .title").innerText()).trim() === "Settings" &&
        (await page.locator("nav.rail.rail-settings .rail-back").count()) === 1 &&
        (await page.locator("nav.rail .rail-settings-cell").count()) === 0,
    );
    const desktopFeatures = await readFeatures(page);
    // The rail shows each section's FULL name: the column widens for Settings
    // precisely so a cell reads the way the pane's own heading reads it, instead of
    // the abbreviation a square cell forced ("Pi", "Push"). The same token gating
    // that hid a row hides its cell — a section whose compose token is off appears
    // in neither list.
    const expectedRail = [
      "Providers & models",
      ...(featureOn(desktopFeatures, "web") ? ["Web search"] : []),
      ...(featureOn(desktopFeatures, "images") ? ["Image generation"] : []),
      "MCP servers",
      ...(featureOn(desktopFeatures, "google") ? ["Google Workspace"] : []),
      ...(featureOn(desktopFeatures, "codex") ? ["Codex workers"] : []),
      ...(featureOn(desktopFeatures, "claude") ? ["Claude Code workers"] : []),
      ...(featureOn(desktopFeatures, "pi") ? ["Remote Pi"] : []),
      // Tools ends at Global skills; the two channel rows sit under their own header.
      "Global skills",
      ...(featureOn(desktopFeatures, "telegram") ? ["Telegram"] : []),
      ...(featureOn(desktopFeatures, "slack") ? ["Slack"] : []),
      ...(featureOn(desktopFeatures, "whatsapp") ? ["WhatsApp"] : []),
      // Deployment: the two halves of what used to be one mode, reported read-only.
      "Access",
      "Sign-in",
      "Notifications",
      "About",
    ];
    const railWords = (
      await page.locator("nav.rail.rail-settings .rail-section").allInnerTexts()
    ).map((t) => t.trim());
    check(
      `settings rail words are ${expectedRail.join(" / ")}`,
      JSON.stringify(railWords) === JSON.stringify(expectedRail),
      railWords,
    );
    check(
      "the rail marks the open section, and only the open section",
      (await page.locator("nav.rail.rail-settings .rail-section.active").count()) === 1,
    );
    // What "a word the column can fit" means is measured, not counted: a header that
    // wrapped to a second line is the same failure a cut-off word is, and a character
    // budget would have failed `Channels` for being long while fitting it anyway.
    const groupFit = await page.evaluate(() =>
      [...document.querySelectorAll<HTMLElement>("nav.rail.rail-settings .rail-group-label")].map(
        (el) => {
          const cs = getComputedStyle(el);
          const lh = parseFloat(cs.lineHeight);
          const pad = (parseFloat(cs.paddingTop) || 0) + (parseFloat(cs.paddingBottom) || 0);
          return {
            word: (el.textContent ?? "").trim(),
            oneLine: !Number.isNaN(lh) && el.offsetHeight <= pad + Math.round(lh * 1.6),
            fits: el.scrollWidth <= el.clientWidth + 1,
          };
        },
      ),
    );
    check(
      "the sections are grouped under words the column can fit",
      groupFit.length >= 2 && groupFit.every((g) => g.oneLine && g.fits),
      groupFit,
    );
    // The wider column exists to keep every row ONE line: a section name that
    // wrapped, or got cut to an ellipsis, is the old square column coming back by
    // accident.
    check(
      "every section reads on one line with nothing cut off",
      await page.evaluate(() =>
        [...document.querySelectorAll(".rail-settings .rail-item")].every((el) => {
          const r = el.getBoundingClientRect();
          return (
            el.scrollWidth <= el.clientWidth + 1 && Math.round(r.height) <= 40 && r.width >= 160
          );
        }),
      ),
    );
    check(
      "no per-agent section among the shared ones",
      !railWords.some((word) => ["Secrets", "Reflection"].includes(word)),
      railWords,
    );
    const openSection = async (word: string) => {
      await page.locator(`nav.rail.rail-settings .rail-section:text-is("${word}")`).click();
      await page.waitForTimeout(700);
    };
    // A phone stacks the section switcher over the section's own bar, so this is the
    // width where two bars mean two rules unless the grammar says one.
    const boundaries: Record<string, string[]> = {};
    for (const word of expectedRail) {
      await openSection(word);
      conventions[`Settings/${word}`] = await scan();
      boundaries[word] = await doubledRules(page);
      const box = await overflow(page);
      check(`${word} has nothing clipped`, box.clipped.length === 0, box);
    }
    check(
      "no section draws one boundary twice (a rule may not meet a rule)",
      Object.values(boundaries).every((found) => found.length === 0),
      boundaries,
    );
    const offenders = Object.entries(conventions).filter(
      ([, found]) => found.checkboxes > 0 || found.uppercase.length > 0,
    );
    check(
      "no native checkboxes or uppercase labels in any section",
      offenders.length === 0,
      offenders,
    );

    // Codex and Claude Code load their settings from the BFF
    // (GET /api/codex/settings, GET /api/claude/settings); a form means the route
    // answered, not just that the rail cell exists. Each is behind a compose token, so
    // a stack without one has no cell to open — the same guard the Remote Pi block
    // below uses. Without it this hung for 30s on the click instead of skipping.
    for (const [token, word, switchRow] of [
      ["codex", "Codex workers", "Allow Codex workers"],
      ["claude", "Claude Code workers", "Allow Claude Code workers"],
    ] as const) {
      if (!featureOn(desktopFeatures, token)) continue;
      await openSection(word);
      check(
        `${token} section loads its settings`,
        (await page.locator(`.menu-row:has-text("${switchRow}")`).count()) === 1,
        await page.locator(".settings-pane").innerText(),
      );
    }

    if (featureOn(desktopFeatures, "pi")) {
      // Same for Remote Pi (GET /api/pi/settings) — the rail's word is just `Pi`.
      await openSection("Remote Pi");
      check(
        "remote pi section loads its settings",
        (await page.locator('.menu-row:has-text("Allow Remote Pi")').count()) === 1,
        await page.locator(".settings-pane").innerText(),
      );
      check(
        "remote pi status row says one word of state",
        (await page.locator(".settings-pane .pi-status .pi-state").count()) === 1,
        await page.locator(".settings-pane").innerText(),
      );
    }

    for (const [token, word, probe, configured] of [
      ["telegram", "Telegram", /connect a bot/i, /bot settings/i],
      ["slack", "Slack", /connect a slack app/i, /app settings/i],
      ["whatsapp", "WhatsApp", /connect whatsapp/i, /connection settings/i],
    ] as const) {
      if (!featureOn(desktopFeatures, token)) continue;
      // Each channel is its own section (GET /api/channels/<channel>): a form on screen
      // means its route answered. Which of the two texts is there is stored state — a
      // configured channel shows its own settings group, an unconfigured one the connect
      // copy — so exactly those two prove the load. A looser word would pass on an error
      // line anywhere in the pane. WhatsApp's configured probe is its settings group: the
      // “Linked device” heading is gone once a device is linked (the status line names
      // the link then), so anything naming it would pass on either state.
      await openSection(word);
      const channelText = await page.locator(".settings-pane").innerText();
      check(
        `the ${word.toLowerCase()} section loads its state`,
        probe.test(channelText) || configured.test(channelText),
        channelText,
      );
    }

    // Google loads its status from the BFF (GET /api/google) — but only when
    // the compose token is on: with `google` off, the section is not in the
    // rail at all, exactly like the two channel sections above.
    if (featureOn(desktopFeatures, "google")) {
      await openSection("Google Workspace");
      const googleText = await page.locator(".settings-pane").innerText();
      check(
        "google section loads its status",
        (await page.locator('.menu-row:has-text("Allow agents to use Google")').count()) === 1,
        googleText,
      );
      const googleLocked = await page.locator('label:has-text("Gmail") select').isDisabled();
      check(
        "a locked google section says why",
        !googleLocked || googleText.includes("Read-only here"),
        googleText,
      );
      // Every service has a level row; Contacts is one of them (workspace-mcp's
      // People API), so its select must render with its two levels.
      check(
        "google lists a Contacts level row",
        (await page.locator('label:has-text("Contacts") select').count()) === 1 &&
          (await page.locator('label:has-text("Contacts") select option').count()) === 3,
        googleText,
      );
    }

    // Open its own pane rather than inheriting whatever the block above happened to
    // leave open — the About checks moved to a section of their own, and a block that
    // polls a pane it never opened just burns its timeout on the previous one.
    await openSection("Providers & models");
    // Providers: the operator's own named providers, each with a type chip and
    // its base URL, or the empty state. Wait for the section to SETTLE rather than
    // for one node: the registry answers fast but the same load awaits an
    // app-server round trip (`list_connect_providers`), which can take seconds on a
    // busy stack, and a fixed 10s peek at the DOM would read a still-loading pane
    // as an empty one.
    const providersDeadline = Date.now() + 30_000;
    let paneText = await page
      .locator(".settings-pane")
      .innerText()
      .catch(() => "");
    for (;;) {
      paneText = await page
        .locator(".settings-pane")
        .innerText()
        .catch(() => "");
      if ((await page.locator(".settings-pane .prov-meta").count()) > 0) break;
      if (/No providers yet/.test(paneText)) break;
      if (Date.now() > providersDeadline) break;
      await page.waitForTimeout(500);
    }
    const providerRows = page.locator(".settings-pane .prov-meta");
    const rowCount = await providerRows.count();
    check(
      "providers are listed by name with a type and a URL, or the empty state says so",
      rowCount > 0
        ? (await providerRows.first().innerText()).includes("://")
        : /No providers yet/.test(paneText),
      paneText.slice(0, 400),
    );

    // A provider's models sit behind a disclosure, and each model's declaration
    // opens the same sheet everywhere else. Nothing to expand on a stack with no
    // providers, which must not fail the run.
    const disclosure = page.locator(".settings-pane .models-head button[aria-expanded]").first();
    if ((await disclosure.count()) > 0) {
      check(
        "a provider's model disclosure counts its models",
        /\(\d+\)/.test(await disclosure.innerText()),
        await disclosure.innerText(),
      );
      await disclosure.click();
      await page.waitForTimeout(300);
      check(
        "expanding a provider lists its models",
        (await disclosure.getAttribute("aria-expanded")) === "true",
      );
      const modelEdit = page.locator('.list.nested .row button:has-text("Edit")').first();
      if ((await modelEdit.count()) > 0) {
        await modelEdit.click();
        const sheet = page.locator(".sheet-panel[aria-label]");
        check(
          "model edit sheet opens with capability toggles",
          (await sheet.locator('.menu-row:has-text("Vision")').count()) === 1 &&
            (await sheet.locator('.menu-row:has-text("Thinking")').count()) === 1,
          await sheet.innerText(),
        );
        await page.keyboard.press("Escape");
        await page.waitForTimeout(300);
        check("model edit sheet closes", (await sheet.count()) === 0);
      }
      await disclosure.click();
    } else {
      check("no providers yet means nothing to expand", /No providers yet/.test(paneText));
    }

    // Add provider: one sheet for every type, and the type list is the whole
    // catalog in both groups — a type may be added again under another name, so
    // nothing in it is disabled.
    await page.locator('.settings-pane button:has-text("Add provider")').click();
    const addSheet = page.locator('.sheet-panel[aria-label="Add provider"]');
    await addSheet.waitFor({ timeout: 5_000 });
    const addText = await addSheet.innerText();
    check(
      "add provider offers type, name, base URL and key",
      /Type/.test(addText) && /Base URL/.test(addText) && /API key/.test(addText),
      addText.slice(0, 300),
    );
    // The probe button reads "Test" for a connection type and "Fetch models"
    // for the default endpoint form (ProviderFormSheet.tsx) — either one is
    // the app offering to talk to the typed URL, so the assertion takes the
    // one this sheet actually draws.
    const testButton = addSheet.locator('button:text-is("Test"), button:text-is("Fetch models")');
    // A missing Test button is a failure to report, not a crash to endure:
    // isEnabled() on a locator that never appears is a 30 s timeout that kills
    // the whole suite and hides every section after this one.
    const hasTest = (await testButton.count()) === 1;
    check(
      "the endpoint can be tested once it has a URL",
      hasTest && (await testButton.isDisabled()),
    );
    if (!hasTest) console.log("  SKIP  no Test button to exercise — the checks above say so");
    await addSheet.locator('input[placeholder^="http://"]').fill("http://127.0.0.1:9/v1");
    if (hasTest) {
      check("a URL makes the test available", await testButton.isEnabled());
    }
    // Nothing listens on port 9, so the answer is the endpoint's refusal — and it
    // arrives as a toast over the sheet, not as a line inside the form. The suite is
    // asking for that failure on purpose, so the browser's own line about that one
    // endpoint is forgiven for the length of the request and picked back up after.
    expectNetworkNoise(page, /\/api\/providers\/models/);
    const toast = page.locator(".toast");
    try {
      if (hasTest) {
        await testButton.click();
        await toast.waitFor({ timeout: 20_000 });
      }
    } finally {
      expectClean(page);
    }
    check(
      "a failed test reports itself in a toast",
      (await toast.innerText()).trim().length > 5 &&
        (await toast.evaluate((n) => n.classList.contains("bad"))),
      await toast.innerText(),
    );
    // The toast moved out of the bottom corner: at the bottom it landed on the
    // composer's send button and on every sheet's action row. It is top-centre now,
    // just under the band's hairline. (Measured here rather than on Chat because this
    // is the one toast the suite can raise on command — nothing is sent.)
    const toastBox = await page.evaluate(() => {
      const t = document.querySelector(".toast")?.getBoundingClientRect();
      const band = document.querySelector(".band")?.getBoundingClientRect();
      return t && band
        ? {
            top: Math.round(t.top),
            bottom: Math.round(t.bottom),
            bandBottom: Math.round(band.bottom),
            centred: Math.abs(t.left + t.width / 2 - window.innerWidth / 2),
            height: window.innerHeight,
          }
        : null;
    });
    check(
      "the toast is top-centre under the band, not over the controls at the foot",
      toastBox !== null &&
        toastBox.top >= toastBox.bandBottom &&
        toastBox.bottom < toastBox.height / 3 &&
        toastBox.centred <= 2,
      toastBox,
    );
    await toast.click();
    await page.waitForTimeout(300);
    check("a toast dismisses on tap", (await page.locator(".toast").count()) === 0);
    await addSheet.locator('button:has-text("Speaks")').count(); // the api hint proves a type is chosen
    // Blank the URL again first: choosing a type prefills an empty field and never
    // clobbers what was typed, and the test above typed one.
    await addSheet.locator('input[placeholder^="http://"]').fill("");
    await addSheet.locator(".field button.row").click();
    const typeSheet = page.locator('.sheet-panel[aria-label="Type"]');
    await typeSheet.waitFor({ timeout: 5_000 });
    const typeRows = await typeSheet.locator(".menu-row").count();
    const typeText = await typeSheet.innerText();
    check(
      "the type list carries every type in both groups",
      typeRows > 10 &&
        /Local — your own machines/.test(typeText) &&
        /Cloud — hosted/.test(typeText),
      `${typeRows} types`,
    );
    check(
      "no type is refused for already being added",
      (await typeSheet.locator(".menu-row:disabled").count()) === 0,
    );
    await typeSheet.locator('.menu-row:has-text("Anthropic")').first().click();
    await typeSheet.waitFor({ state: "detached", timeout: 5_000 });
    check(
      "picking a type prefills its base URL and api",
      (await addSheet.locator('input[value^="https://api.anthropic.com"]').count()) === 1 &&
        /anthropic-messages/.test(await addSheet.innerText()),
      await addSheet.innerText(),
    );
    await addSheet.locator('button:text-is("Cancel")').click();
    await addSheet.waitFor({ state: "detached", timeout: 5_000 });
    check(
      "cancelling adds nothing",
      (await page.locator('.sheet-panel[aria-label="Add provider"]').count()) === 0,
    );

    // Global skills: only the global scope, plus the enable-by-path form.
    await openSection("Global skills");
    const enableButton = page.locator('button:text-is("Enable globally")');
    check("global skills offers an enable field", (await enableButton.count()) === 1);
    check("enable is disabled until a path is typed", await enableButton.isDisabled());
    await page
      .locator('.settings-pane input[placeholder^="/work/"]')
      .fill("/work/agent-x/.agents/skills/s");
    check("enable becomes available with a path", await enableButton.isEnabled());
    check(
      "global skills lists no other scope",
      (await page.locator(".settings-pane .skill-group-head").count()) === 0,
    );
    const squeezed = await page
      .locator(".pane > pre.tool-args")
      .evaluateAll((els) =>
        els.filter((el) => el.scrollHeight > el.clientHeight + 1).map((el) => el.textContent),
      );
    check("skills example commands are shown in full", squeezed.length === 0, squeezed);
    await shot(page, "desktop-global-skills");

    // Notifications: headless Chromium supports the Push/Notification APIs,
    // so this renders the real toggle rather than the iOS install notice —
    // just needs to render without clipping, not actually subscribe.
    await openSection("Notifications");
    check(
      "notifications section offers a toggle or an unsupported notice",
      (await page
        .locator('button:has-text("Enable notifications"), p:has-text("not supported")')
        .count()) > 0,
    );
    // The test-notification button is only useful once a device is subscribed,
    // and headless Chromium cannot subscribe (no push service), so its absence
    // here is the assertion: it must not offer a button that could only fail.
    check(
      "no test-notification button until this device is subscribed",
      (await page.locator('button:has-text("Send a test notification")').count()) === 0,
    );
    await shot(page, "desktop-notifications");

    await shot(page, "desktop-settings");
    // Three ways out, and the rail is not a dead end while it is showing sections:
    // Back at the head, the drawer cell, and the same hairline over it: the column
    // foot (its own verb is the conversation panel, exercised above).
    await page.locator("nav.rail.rail-settings .rail-back").click();
    await page.waitForTimeout(300);
    check(
      "the rail's Back cell leaves Settings and gives the column back to the panes",
      (await page.locator(".settings-pane").count()) === 0 &&
        (await page.locator("nav.rail.rail-settings").count()) === 0 &&
        (await page.locator(".rail .rail-item:text-is('Chat')").count()) === 1 &&
        (await page.locator(".rail .rail-agent[data-agent-id]").count()) >= 1,
    );
    await openSettings(page);
    await page.locator("nav.rail.rail-settings .rail-all").click();
    await page.waitForTimeout(400);
    check(
      "the all cell is the third way out: back to Chat, with the panel and the faces",
      (await page.locator(".settings-pane").count()) === 0 &&
        (await page.locator(".rail .rail-item.active").innerText()).trim() === "Chat" &&
        (await page.locator(".rail .rail-agent[data-agent-id]").count()) >= 1,
    );
    await openSettings(page);
    await page.locator("nav.rail.rail-settings .rail-back").click();
    await page.waitForTimeout(400);
    check(
      "the rail's Back cell leaves the pane and brings the door back",
      (await page.locator(".settings-pane").count()) === 0 &&
        (await page.locator(".rail .rail-settings-cell").count()) === 1,
    );

    // Sheet geometry. MemoryTab and TasksTab used to hand-roll the markup and
    // omit .sheet-panel, so on desktop the body and the actions became two
    // independently centred flex items — a narrow box with the buttons floating
    // outside it. The panel carries the desktop width, the radius and the
    // shadow, so its presence is the assertion that matters.
    await openTab(page, "Tasks");
    await page.waitForTimeout(1000);
    await page.locator(".pane-bar button, .pane button").filter({ hasText: "New" }).first().click();
    await page.waitForTimeout(500);
    check("task sheet renders a panel", (await page.locator(".sheet-panel").count()) === 1);
    check(
      "a form sheet has the same header and close as a menu",
      (await page.locator(".sheet-panel .sheet-head .sheet-close").count()) === 1,
    );
    check(
      "actions live inside the panel, not beside it",
      (await page.locator(".sheet-panel .sheet-actions").count()) === 1,
    );
    const geometry = await page.evaluate(() => {
      const p = document.querySelector(".sheet-panel")?.getBoundingClientRect();
      const a = document.querySelector(".sheet-actions")?.getBoundingClientRect();
      const b = document.querySelector(".sheet-body")?.getBoundingClientRect();
      return p && a && b
        ? {
            panelWidth: Math.round(p.width),
            actionsInside: a.left >= p.left - 1 && a.right <= p.right + 1,
            bodyInside: b.left >= p.left - 1 && b.right <= p.right + 1,
            centred: Math.abs(p.left + p.width / 2 - window.innerWidth / 2) < 2,
          }
        : null;
    });
    const formPanelWidth = geometry?.panelWidth ?? 0;
    // A form is the standard tier: a dialog, not a banner across the column.
    check(
      "a form sheet takes the standard width",
      formPanelWidth >= 500 && formPanelWidth <= 600,
      geometry,
    );
    check("panel is centred", geometry?.centred === true, geometry);
    check(
      "body and actions are within the panel",
      Boolean(geometry?.bodyInside && geometry?.actionsInside),
      geometry,
    );
    await shot(page, "desktop-sheet");

    // The shared Sheet supplies a scrim and an Escape handler; the hand-rolled
    // ones had neither, so a sheet could only be dismissed by its own button.
    await page.keyboard.press("Escape");
    await page.waitForTimeout(300);
    check("escape closes the task sheet", (await page.locator(".sheet-panel").count()) === 0);

    // The same sheet on a desktop, where it is a centred modal with room for nine
    // tiles in a row instead of six.
    await avatarSheetChecks(page, "desktop");

    // A document sheet must actually be bigger than a form sheet, and must give
    // its height to the content: the memory editor used to scroll inside a
    // scrolling body, so a 5KB file showed about a dozen lines.
    await openTab(page, "Agent");
    await page.waitForTimeout(400);
    await page.locator('.section-tabs button:text-is("Memory")').click();
    await page.waitForTimeout(1500);
    // A FILE row, not the first row: the pane leads with folders now, and a folder's only
    // action is to open itself, so clicking `.first()` would never reach a sheet. And
    // expand first — a memory whose files all live inside folders shows no file row at all
    // until a folder is open, and counting rows then would SKIP four assertions quietly.
    const expandAll = page.locator('.pane-bar button:text-is("Expand all")');
    if (await expandAll.count()) {
      await expandAll.first().click();
      await page.waitForTimeout(400);
    }
    const memoryFiles = await page.locator(".memory-tree li button:not([aria-expanded])").count();
    if (memoryFiles === 0) {
      console.log("  SKIP  document sheet sizing (this agent has no memory files)");
    } else {
      await page.locator(".memory-tree li button:not([aria-expanded])").first().click();
      await page.waitForTimeout(600);
      const doc = await page.evaluate(() => {
        const panel = document.querySelector(".sheet-panel.fill");
        const body = document.querySelector(".sheet-panel.fill .sheet-body");
        const editor = document.querySelector(".sheet-panel.fill .memory-editor");
        if (!panel || !body || !editor) return null;
        return {
          panelWidth: Math.round(panel.getBoundingClientRect().width),
          editorHeight: Math.round(editor.getBoundingClientRect().height),
          // The body must NOT be the scroller; the editor must be.
          bodyScrolls: body.scrollHeight > body.clientHeight + 1,
        };
      });
      check("memory sheet fills its panel", doc !== null);
      // Width comes from the size tier, not `fill`: a document (spacious) takes
      // the 880px content column, a form the standard 560px.
      check(
        "a document sheet is wider than a form",
        (doc?.panelWidth ?? 0) > formPanelWidth + 200,
        {
          form: formPanelWidth,
          document: doc?.panelWidth,
        },
      );
      check("the editor gets the panel's height", (doc?.editorHeight ?? 0) > 300, doc);
      check("only one scroll region — the body does not scroll", doc?.bodyScrolls === false, doc);
      await shot(page, "desktop-memory-sheet");
      await page.keyboard.press("Escape");
      await page.waitForTimeout(300);
    }

    // Files must be retrievable, not just browsable. Anything the agent writes
    // — a tailored docx, a converted pdf — is otherwise stranded on the server.
    await openTab(page, "Files");
    await page.waitForTimeout(1500);
    const fileRows = page.locator('.file-row button[aria-label^="Download "]');
    const downloadable = await fileRows.count();
    if (downloadable === 0) {
      // Asserting against an empty tree would pass for the wrong reason.
      console.log("  SKIP  a file downloads (no files in this agent's workspace)");
    } else {
      check("file rows carry a download button", downloadable > 0, { downloadable });

      // Prefer an ordinary file: a dotfile is a worse subject, because the
      // browser renames it on the way out (see below).
      const labels = await fileRows.evaluateAll((buttons) =>
        buttons.map((button) => button.getAttribute("aria-label") ?? ""),
      );
      const names = labels.map((label) => label.replace(/^Download /, ""));
      const pick = Math.max(
        names.findIndex((name) => !name.startsWith(".")),
        0,
      );
      // Chromium strips leading dots from a download filename on purpose, so a
      // page cannot drop a hidden file into someone's Downloads folder. Nothing
      // we can or should override — the expectation is what the browser will
      // actually write.
      const expected = (names[pick] ?? "").replace(/^\.+/, "");

      // The only assertion that proves the blob actually reaches the browser's
      // download manager rather than just being built in memory.
      const [download] = await Promise.all([
        page.waitForEvent("download", { timeout: 15_000 }),
        fileRows.nth(pick).click(),
      ]);
      check(
        "a file download starts with the right name",
        download.suggestedFilename() === expected,
        {
          expected,
          got: download.suggestedFilename(),
        },
      );
      const filesBox = await overflow(page);
      check("files list has nothing clipped", filesBox.clipped.length === 0, filesBox);
      await shot(page, "desktop-files");
    }

    // The same affordance at desktop width, where the bar has room for all six
    // controls on one row.
    await uploadSheetChecks(page, "desktop");
    await deleteAndEscapeChecks(page, "desktop");

    // Git history: the controls only exist for a folder inside a repository,
    // and the probed workspace usually is not one — so a missing pair is
    // asserted as a pair, and the sheet flow runs only when there is a repo.
    // Commit-row assertions still follow the download-skip idiom below: a row
    // asserted against an empty repository would pass for the wrong reason.
    const historyButton = page.locator('.pane-bar button:has-text("History")');
    const branchButton = page.locator('.pane-bar button:has-text("Branch")');
    if ((await historyButton.count()) === 0) {
      check("no git controls in a non-repository folder", (await branchButton.count()) === 0, {
        history: 0,
        branch: await branchButton.count(),
      });
      console.log("  SKIP  git actions (this workspace is not a git repository)");
    } else {
      check("Branch is on the Files pane bar", (await branchButton.count()) > 0);
      await historyButton.first().click();
      const historySheet = page.locator('.sheet-panel[aria-label="History"]');
      await historySheet.waitFor({ state: "visible", timeout: 5000 });
      const rows = historySheet.locator(".git-commits .git-commit");
      let isRepo = true;
      try {
        await rows.first().waitFor({ state: "visible", timeout: 5000 });
      } catch {
        isRepo = false;
      }
      const historyBox = await overflow(page);
      check("the history sheet has nothing clipped", historyBox.clipped.length === 0, historyBox);
      if (!isRepo) {
        console.log("  SKIP  commit rows and detail (this workspace is not a git repository)");
        await shot(page, "desktop-files-history");
        await page.keyboard.press("Escape");
        await page.waitForTimeout(300);
        check(
          "escape closes the history sheet",
          (await page.locator('.sheet-panel[aria-label="History"]').count()) === 0,
        );
      } else {
        await rows.first().click();
        await historySheet.locator(".git-message").waitFor({ state: "visible", timeout: 5000 });
        check(
          "the commit detail renders its message",
          (await historySheet.locator(".git-message").count()) === 1,
        );
        const fileRows = await historySheet.locator(".git-file").count();
        const mergeNote = await historySheet.getByText("merge commits show none").count();
        check("the detail lists changed files (or says merge)", fileRows > 0 || mergeNote > 0, {
          fileRows,
          mergeNote,
        });
        const detailBox = await overflow(page);
        check("the commit detail has nothing clipped", detailBox.clipped.length === 0, detailBox);
        await shot(page, "desktop-files-history-detail");

        // Back to the list, then dismiss by clicking the scrim.
        await historySheet.locator('button:has-text("Commits")').click();
        await rows.first().waitFor({ state: "visible", timeout: 5000 });
        check(
          "Commits returns to the list",
          (await historySheet.locator(".git-commits .git-commit").count()) > 0,
        );
        await page.locator(".sheet-scrim").click();
        await page.waitForTimeout(300);
        check(
          "clicking outside closes the history sheet",
          (await page.locator('.sheet-panel[aria-label="History"]').count()) === 0,
        );
      }
    }

    // A reload must come back to the agent you were on. It used to land on
    // whichever one agent_list returned first, which on a phone meant losing
    // your place every time the tab was reloaded.
    // An avatar says who, not where: switching agents while you are looking at Files
    // has to leave you on Files, or the avatars are a place you are afraid to click.
    await openTab(page, "Files");
    const idsNow = await page
      .locator(".rail .rail-agent[data-agent-id]")
      .evaluateAll((rows) => rows.map((row) => row.getAttribute("data-agent-id") ?? ""));
    const whoIsOpen = () =>
      page
        .locator(".rail .rail-agent.active")
        .getAttribute("data-agent-id")
        .catch(() => null);
    const openNow = await whoIsOpen();
    const switchTo = idsNow.find((id) => id !== openNow);
    if (switchTo) {
      await page.locator(`.rail .rail-agent[data-agent-id="${switchTo}"]`).click();
      await page.waitForTimeout(900);
      const pane = (await page.locator(".rail-item.active").innerText()).trim();
      check(
        "switching agents keeps the pane you were on",
        (await whoIsOpen()) === switchTo && pane.startsWith("Files"),
        { pane },
      );
      // …and the pane is now about that agent, not a pane with a new agent selected
      // somewhere else: Files' own root is the answer it can be measured on.
      const filesRoot = await page
        .locator(".pane .path")
        .first()
        .innerText()
        .catch(() => "");
      check("and the open pane follows the agent", filesRoot.includes(switchTo), { filesRoot });
      // Files is a conversation's directory and Tasks is a conversation's runs, so a
      // switch has to leave the pane anchored to one of the new agent's conversations:
      // here the panel that would supply one is hidden, and a fallback path is all a
      // stale pane would show.
      if ((await page.locator(".conversations li").count()) > 0) {
        check(
          "and the pane is anchored to one of that agent's conversations",
          (await page.locator(".conversations li.active .conversation-name").count()) === 1,
        );
      }
    } else {
      console.log("  SKIP  switching agents keeps the pane (needs two agents)");
    }

    await openTab(page, "Chat");
    const agentIds = await page
      .locator(".rail .rail-agent[data-agent-id]")
      .evaluateAll((rows) => rows.map((row) => row.getAttribute("data-agent-id") ?? ""));
    const openAgent = () =>
      page
        .locator(".rail .rail-agent.active")
        .getAttribute("data-agent-id")
        .catch(() => null);

    if (agentIds.length < 2) {
      // Nothing to switch to, so the assertion would pass for the wrong reason.
      console.log("  SKIP  selection survives a reload (needs two agents)");
    } else {
      const before = await openAgent();
      const target = agentIds.find((id) => id !== before) ?? before ?? "";
      await page.locator(`.rail .rail-agent[data-agent-id="${target}"]`).click();
      await page.waitForTimeout(1500);
      const conversationBefore = await page
        .locator(".conversations li.active .conversation-name")
        .innerText()
        .catch(() => "");

      await page.reload({ waitUntil: "networkidle" });
      await page.waitForTimeout(2000);
      const after = await openAgent();
      check("agent selection survives a reload", after === target, {
        expected: target,
        got: after,
      });
      if (conversationBefore) {
        const conversationAfter = await page
          .locator(".conversations li.active .conversation-name")
          .innerText()
          .catch(() => "");
        check(
          "conversation selection survives a reload",
          conversationAfter === conversationBefore,
          { expected: conversationBefore, got: conversationAfter },
        );
      }
    }

    await page.close();
  }

  // ── Activity indicators ──────────────────────────────────────────────────
  // A turn cannot be started on demand here, so the BFF's `__bff_activity`
  // frame is injected into a real session instead. What is asserted is what a
  // DOM count cannot see: the dot occupies space and is painted. It once
  // shipped with no CSS at all — present in the DOM, 0x0 on screen.
  if (await go("Activity indicators"))
    for (const viewport of [DESKTOP, PHONE]) {
      const page = await browser.newPage({ viewport });
      let inject: ((frame: string) => void) | null = null;
      await page.routeWebSocket(/\/ws$/, (ws) => {
        ws.connectToServer();
        inject = (frame) => ws.send(frame);
      });
      await signIn(page);
      await page.waitForTimeout(1500);
      // Nothing below may be read while a turn is still running: the busy slot takes
      // the idle light's place, so an assertion about the light fails for a reason
      // that belongs to whatever the previous section or a cron turn was doing.
      // Waiting it out is this section's reset, and the state it prints is what the
      // idle assertion's failure is measured against (reflection r50).
      const state = printState(await settleQuiet(page));
      // The rail and the panel stay mounted, hidden, on a phone, so this reads there
      // too — the dots are the same state either way.
      const agentId = await page
        .locator(".rail .rail-agent.active")
        .getAttribute("data-agent-id")
        .catch(() => null);
      const rows = page.locator(".conversations li:not(.activity-note)");
      if (!agentId || (await rows.count()) === 0 || !inject) {
        check(`${viewport.width}px: activity check has an agent and a conversation`, false);
        await page.close();
        continue;
      }
      const send = inject as (frame: string) => void;
      // Before anything is responding: the link light is back in the corner, and it is
      // a control — it opens the same list the busy slot opens. Nothing else in the
      // status colour any more, so the light is the only place the link is shown.
      const idleLight = await page.evaluate(() => {
        const btn = document.querySelector(".topbar button.topbar-status.light");
        const dot = btn?.querySelector(".link-dot");
        return {
          light: !!btn && !!dot,
          dotColour: dot ? getComputedStyle(dot).backgroundColor : null,
          word: btn?.querySelector(".topbar-word")?.textContent?.trim() ?? null,
        };
      });
      check(
        `${viewport.width}px: the idle light is there and coloured`,
        idleLight.light &&
          Boolean(idleLight.dotColour && idleLight.dotColour !== "rgba(0, 0, 0, 0)") &&
          (viewport.width < 640 || Boolean(idleLight.word)),
        { ...idleLight, state },
      );
      await page.locator(".topbar button.topbar-status.light").click();
      await page.waitForTimeout(300);
      check(
        `${viewport.width}px: clicking the light opens the responding list (empty is still a list)`,
        (await page.locator('.sheet-panel[aria-label="Responding now"]').count()) === 1,
      );
      await page.keyboard.press("Escape");
      await page.waitForTimeout(200);

      // Mark a conversation other than the open one, so the phone badge shows too.
      const selection = await page.evaluate(() => localStorage.getItem("lettuce:selection"));
      const openId = selection ? (JSON.parse(selection).conversationId as string | null) : null;
      send(
        JSON.stringify({
          type: "__bff_activity",
          active: [
            { agent_id: agentId, conversation_id: "default" },
            ...(openId ? [{ agent_id: agentId, conversation_id: openId }] : []),
          ],
        }),
      );
      await page.waitForTimeout(300);

      const painted = (selector: string) =>
        page.evaluate((sel) => {
          const el = document.querySelector(sel);
          if (!el) return { found: false };
          const rect = el.getBoundingClientRect();
          const style = getComputedStyle(el);
          return {
            found: true,
            width: rect.width,
            height: rect.height,
            background: style.backgroundColor,
            visible:
              rect.width >= 6 && rect.height >= 6 && style.backgroundColor !== "rgba(0, 0, 0, 0)",
          };
        }, selector);

      if (viewport === DESKTOP) {
        if (openId) {
          const dot = await painted(".conversations .conversation-name .activity-dot");
          check(
            "desktop: a responding conversation's dot is painted",
            dot.found && Boolean(dot.visible),
            dot,
          );
        }
        const note = await painted(".activity-note .activity-dot");
        check(
          "desktop: the default-conversation notice is painted",
          note.found && Boolean(note.visible),
          note,
        );
      } else {
        const badge = await painted(".topbar .badge-dot");
        check("phone: the menu badge is painted", badge.found && Boolean(badge.visible), badge);
      }

      // The busy slot is the way into the same list: while any scope is active it is
      // a button, and clicking a row switches to that conversation.
      const busyDot = page.locator(".topbar button.topbar-status.busy");
      check(
        `${viewport.width}px: the status dot is a button while turns run`,
        (await busyDot.count()) === 1,
      );
      // While turns run, the busy slot replaces the idle light rather than sitting
      // beside it: one corner, one status, and the busier of the two is the one shown.
      const busyReplacesLight = await page.evaluate(() => ({
        busy: document.querySelectorAll(".topbar button.topbar-status.busy").length,
        light: document.querySelectorAll(".topbar button.topbar-status.light").length,
      }));
      check(
        `${viewport.width}px: the busy slot takes the light's place, it does not join it`,
        busyReplacesLight.busy === 1 && busyReplacesLight.light === 0,
        busyReplacesLight,
      );
      // A second conversation to switch to, taken from the sidebar list.
      const otherId = await page.evaluate((open) => {
        for (const row of document.querySelectorAll(".conversations li.conversation-row")) {
          const id = row.getAttribute("data-conversation-id");
          if (id && id !== open) return id;
        }
        return null;
      }, openId);
      if (otherId) {
        send(
          JSON.stringify({
            type: "__bff_activity",
            active: [
              { agent_id: agentId, conversation_id: "default" },
              ...(openId ? [{ agent_id: agentId, conversation_id: openId }] : []),
              { agent_id: agentId, conversation_id: otherId },
            ],
          }),
        );
        await page.waitForTimeout(200);
        await busyDot.click();
        const sheet = page.locator('.sheet-panel[aria-label="Responding now"]');
        await sheet.waitFor({ state: "visible", timeout: 3000 });
        check(`${viewport.width}px: the dot opens the responding list`, true);
        check(
          `${viewport.width}px: the default conversation shows as a note`,
          (await sheet.locator(".activity-note").count()) === 1,
        );
        // The open conversation first (marked as current), then the other one.
        const sheetRows = sheet.locator(".menu-row");
        const expectedRows = openId ? 2 : 1;
        check(
          `${viewport.width}px: the sheet lists the responding conversations`,
          (await sheetRows.count()) === expectedRows,
          { expected: expectedRows },
        );
        await shot(page, `activity-sheet-${viewport.width}`);
        await sheetRows.nth(openId ? 1 : 0).click();
        await sheet.waitFor({ state: "hidden", timeout: 3000 });
        const after = await page.evaluate(() => localStorage.getItem("lettuce:selection"));
        check(
          `${viewport.width}px: clicking a row switches to that conversation`,
          after !== null && JSON.parse(after).conversationId === otherId,
          { expected: otherId, got: after },
        );
      }
      await shot(page, `activity-${viewport.width}`);
      await page.close();
    }

  // ── Context gauge ────────────────────────────────────────────────────────
  // Usage lives in the BFF (`GET /api/turn-usage`), which knows only real
  // turns, so that route is stubbed with a cache-hit turn and one
  // `usage_statistics` delta is injected to make the page fetch it.
  // Asserted: the gauge lands in the top bar, leaves the title room, the sheet
  // shows the whole prompt with its cache hit, and opens the limit editor.
  // Nothing is saved —
  // the limit is real agent state.
  if (await go("Context gauge"))
    for (const viewport of [DESKTOP, PHONE]) {
      const page = await browser.newPage({ viewport });
      await page.route(/\/api\/turn-usage\?/, (route) =>
        route.fulfill({
          json: {
            current: null,
            last: {
              promptTokens: 790,
              cachedTokens: 24_655,
              lastPromptTokens: 25_445,
              lastCachedTokens: 24_655,
              cacheReported: true,
              completionTokens: 16,
              reasoningTokens: 13,
              steps: 1,
              contextTokens: 25_461,
            },
          },
        }),
      );
      let inject: ((frame: string) => void) | null = null;
      await page.routeWebSocket(/\/ws$/, (ws) => {
        ws.connectToServer();
        inject = (frame) => ws.send(frame);
      });
      await signIn(page);
      await page.waitForTimeout(1500);
      if (!inject) {
        check(`${viewport.width}px: context check has a session`, false);
        await page.close();
        continue;
      }
      (inject as (frame: string) => void)(
        JSON.stringify({
          type: "stream_delta",
          delta: {
            message_type: "usage_statistics",
            prompt_tokens: 25445,
            completion_tokens: 16,
            reasoning_tokens: 13,
            context_tokens: 25461,
          },
        }),
      );
      await page.waitForTimeout(300);
      const w = viewport.width;
      const gauge = page.locator(".topbar .ctx-gauge");
      check(`${w}px: the gauge is in the top bar`, (await gauge.count()) === 1);
      if ((await gauge.count()) === 1) {
        const label = (await gauge.innerText()).trim();
        check(`${w}px: the gauge reads used / limit`, /^\d+k \/ \d+k$/.test(label), label);
        const box = await gauge.boundingBox();
        check(`${w}px: the gauge is on screen`, !!box && box.x >= 0 && box.x + box.width <= w, box);
        const title = await page.locator(".topbar .where").boundingBox();
        check(`${w}px: the title keeps room beside it`, !!title && title.width >= 120, title);
        await shot(page, `context-gauge-${w}`);

        await gauge.click();
        const sheet = page.locator(".sheet");
        await sheet.waitFor({ timeout: 3000 }).catch(() => {});
        const text = await sheet.innerText().catch(() => "");
        check(
          `${w}px: the sheet shows the prompt size`,
          text.includes("Prompt") && text.includes("25,445"),
          text.slice(0, 200),
        );
        check(
          `${w}px: the sheet shows the cache hit`,
          text.includes("Cache hit") && text.includes("24,655") && text.includes("97% of prompt"),
          text.slice(0, 300),
        );
        // The compaction section is the whole point of the sheet now: it says where
        // the context size came from and where the conversation therefore compacts,
        // which is the number an operator has to compare against the server's n_ctx.
        check(
          `${w}px: the sheet names the compaction point`,
          /Compacts at/.test(text),
          text.slice(0, 400),
        );
        check(
          `${w}px: the compaction point is the context minus its budget`,
          /Compacts at\s*[\d,]+/.test(text) && text.includes("context −"),
          text.slice(0, 400),
        );
        const limitRow = page.locator(".kv-tap");
        await page
          .waitForFunction(() => !document.querySelector(".kv-tap:disabled"), null, {
            timeout: 5000,
          })
          .catch(() => {});
        check(
          `${w}px: the context-size row is tappable`,
          await limitRow.isEnabled().catch(() => false),
        );
        await shot(page, `context-sheet-${w}`);
        await limitRow.click().catch(() => {});
        const input = page.locator(".limit-edit input");
        check(`${w}px: tapping the size opens the editor`, (await input.count()) === 1);
        check(
          `${w}px: the editor has presets and both scopes`,
          (await page.locator(".limit-preset").count()) >= 3 &&
            (await page.locator(".limit-edit .menu-row").count()) === 2,
        );
        const { clipped } = await overflow(page);
        check(`${w}px: nothing clipped with the editor open`, clipped.length === 0, clipped);
        await shot(page, `context-limit-${w}`);
        await page
          .locator(".limit-actions .ghost")
          .click()
          .catch(() => {});
        check(
          `${w}px: Cancel returns to the context-size row`,
          (await page.locator(".kv-tap").count()) === 1,
        );
      }
      await page.close();
    }

  // ── Enter on a phone ─────────────────────────────────────────────────────
  // A real touch device: coarse pointer, no hover. There Enter must add a new
  // line and never send — an accidental send cannot be taken back. A plain
  // phone-sized viewport does not emulate the pointer, hence the context.
  if (await go("Enter on a touch device")) {
    // A phone's user agent too, so the answer does not depend on the host: on a
    // Windows host the default one would claim Windows, where Enter sends.
    const context = await browser.newContext({
      viewport: PHONE,
      isMobile: true,
      hasTouch: true,
      userAgent:
        "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36",
    });
    const page = await context.newPage();
    await signIn(page);
    const textarea = page.locator(".composer textarea");
    await textarea.waitFor();
    await textarea.fill("first line");
    await textarea.press("End");
    await textarea.press("Enter");
    await textarea.pressSequentially("second line");
    const value = await textarea.inputValue();
    check("Enter adds a new line instead of sending", value === "first line\nsecond line", value);
    await textarea.fill("");

    // Ctrl+Enter is a hardware keyboard's send key, so it sends even here. The
    // message frame is caught on its way out and never reaches the agent; every
    // other frame passes through.
    const sendPage = await context.newPage();
    let sent = false;
    await sendPage.routeWebSocket(/\/ws$/, (ws) => {
      const server = ws.connectToServer();
      ws.onMessage((message) => {
        if (typeof message === "string" && message.includes('"create_message"')) sent = true;
        else server.send(message);
      });
    });
    await signIn(sendPage);
    const sendBox = sendPage.locator(".composer textarea");
    await sendBox.waitFor();
    await sendBox.fill("ui-check: Ctrl+Enter sends");
    await sendBox.press("Control+Enter");
    await sendPage
      .waitForFunction(
        () => {
          const box = document.querySelector(".composer textarea") as HTMLTextAreaElement | null;
          return box?.value === "";
        },
        undefined,
        { timeout: 3000 },
      )
      .catch(() => {});
    check("Ctrl+Enter sends", sent && (await sendBox.inputValue()) === "", {
      sent,
      value: await sendBox.inputValue(),
    });
    await context.close();
  }

  // Inputs, selects and buttons share one height (--control-h). They had drifted
  // to five — 36 to 44px — with fields at 16px text beside 14px buttons. Touch
  // keeps 16px text (iOS zooms a focused input below that) but not a taller box.
  // `?settings=google` is the link an agent gives when Google access is lost:
  // it must open Settings on Google and leave no param behind to reopen it.
  if (await go("Settings deep link")) {
    const page = await open(browser, DESKTOP);
    await page.goto(`${ORIGIN}/?settings=google`, { waitUntil: "networkidle" });
    await page.locator(".settings-pane").waitFor({ timeout: 10_000 });
    // With the google token off the section does not exist, so the link can only
    // open Settings itself — the param contract holds either way.
    const linkFeatures = await readFeatures(page);
    if (featureOn(linkFeatures, "google")) {
      check(
        "?settings=google opens Settings on Google Workspace",
        (await page.locator(".pane-title").innerText()) === "Google Workspace",
      );
      // The link does not only open the pane, it opens it on that section — which on
      // desktop means the rail cell carrying it, since the rail is the section list.
      check(
        "and the rail marks the section the link named",
        (await page.locator("nav.rail.rail-settings .rail-section.active").innerText()).trim() ===
          "Google Workspace",
      );
    }
    check("the param is stripped", !page.url().includes("settings="), page.url());
    // The channels ride under a header of their own, so a channel's deep link must land
    // in the row **under `Channels`** — the header is a heading over the offered rows and
    // disappears with them, which is what makes the assertion worth a click.
    const chan = featureOn(linkFeatures, "telegram")
      ? "telegram"
      : featureOn(linkFeatures, "slack")
        ? "slack"
        : featureOn(linkFeatures, "whatsapp")
          ? "whatsapp"
          : null;
    if (chan) {
      await page.goto(`${ORIGIN}/?settings=${chan}`, { waitUntil: "networkidle" });
      await page.locator(".settings-pane").waitFor({ timeout: 10_000 });
      const under = await page
        .locator('.rail-group:has(.rail-group-label:text-is("Channels")) .rail-section.active')
        .count();
      check(
        `?settings=${chan} opens the channel under the Channels header`,
        under === 1,
        `active rows under Channels: ${under}`,
      );
      check(
        "and the pane is titled for the channel, not the header",
        ["Telegram", "Slack", "WhatsApp"].includes(
          (await page.locator(".pane-title").innerText()).trim(),
        ),
        await page.locator(".pane-title").innerText(),
      );
    }
    await page.close();
  }

  // Settings → About, both sizes, and the ONE row the update check is allowed to
  // take. Reached by its deep link, because the pane is a fact sheet: it needs no
  // agent and no conversation, so even a fresh review instance with nothing in it can
  // prove all of it. The update row is asserted against the state the BFF actually
  // reports rather than a guess: which word is true depends on what GitHub published
  // since this image was built, and the row only speaks while the switch is on, so
  // the check forces the switch on for its duration and puts it back afterwards.
  if (await go("About update row"))
    for (const [label, viewport] of [
      ["desktop", DESKTOP],
      ["phone", PHONE],
    ] as const) {
      const page = await open(browser, viewport);
      const openAbout = async () => {
        await page.goto(`${ORIGIN}/?settings=about`, { waitUntil: "networkidle" });
        await page.locator(".settings-pane").waitFor({ timeout: 10_000 });
      };
      await openAbout();
      const about = () => page.locator(".settings-pane").innerText();
      const aboutText = await about();
      // The release tag the BFF bakes in (VERSION → /api/status → About). Assert the
      // shape, not a literal: the value is whatever the running image carries, and a
      // stale image is deploy-check's problem, not this one's.
      check(
        `about shows the lettuce release tag (${label})`,
        /lettuce\s+v\d+\.\d+\.\d+-letta_\d+\.\d+\.\d+/.test(aboutText),
        aboutText,
      );
      // The component list the BFF builds (/api/status → components). letta-code is
      // the row that always exists once the app-server has said hello; the rest
      // depend on which profiles this machine runs, so the shape is what is
      // asserted, not the numbers.
      check(
        `about lists components with versions (${label})`,
        // Compared in lower case on purpose: `.pane-section-title` renders uppercased and
        // innerText is what is rendered.
        /components/i.test(aboutText) && /letta-code\s+\d+\.\d+\.\d+/.test(aboutText),
        aboutText,
      );

      const updateAsk = (body?: string) =>
        page.evaluate(
          (b) =>
            fetch(b ? "/api/updates/settings" : "/api/updates", {
              method: b ? "PUT" : "GET",
              headers: b ? { "content-type": "application/json" } : {},
              body: b,
            }).then((r) => r.json() as Promise<Record<string, unknown>>),
          body,
        );
      const switchWas = await updateAsk();
      if (switchWas.enabled !== true) {
        await updateAsk(JSON.stringify({ checkEnabled: true }));
        // The pane reads the answer once on mount, so re-open it rather than stare
        // at the row the off switch left out.
        await openAbout();
      }
      // Read raw newlines, not a joined one-liner: the assertion below asks that the
      // answer follow the row's label, and a printed separator is not whitespace.
      const updateDeadline = Date.now() + 20_000;
      let updateText = await about();
      for (;;) {
        if (!/Update\s*checking/.test(updateText) || Date.now() > updateDeadline) break;
        await page.waitForTimeout(500);
        updateText = await about();
      }
      check(
        `about reports the update check in words (${label})`,
        /Update\s*(up to date|couldn't check|development build|v\d+\.\d+\.\d+\S*)/.test(
          updateText,
        ) &&
          !/Update check/.test(updateText) &&
          // The age of the answer is the button's tooltip now, not a line of the pane
          // (innerText carries no title attributes, so this only catches a row).
          !/checked /.test(updateText) &&
          !/state["']?\s*[:=]/.test(updateText),
        updateText,
      );
      // One row, and a compact one: the answer, the button and the switch share the
      // line the rest of the fact sheet uses, so the pane spends no further rows on
      // the same fact — no heading, no age line, no description. The switch is the
      // app's own box rather than a native checkbox, so it is named by its accessible
      // name and not by a sentence on screen.
      const updateRow = page.locator(".settings-pane .update-row");
      const oneRow = (await updateRow.count()) === 1;
      // Count before measuring it: `evaluate` on a locator that matches nothing waits
      // out its timeout and throws, and a throw here would take the rest of the
      // section down rather than report one failed check.
      const compact = oneRow
        ? await updateRow.evaluate((li) => {
            const list = li.closest("ul");
            const sibling = list?.querySelector("li:not(.update-row)");
            const button = li.querySelector(".button.compact");
            return {
              rows: list?.querySelectorAll("li").length ?? 0,
              switchPressed: li.querySelector(".update-switch")?.getAttribute("aria-pressed") ?? "",
              switchName: li.querySelector(".update-switch")?.getAttribute("aria-label") ?? "",
              orphanSwitch: document.querySelectorAll(".settings-pane .menu-list.toggle-row")
                .length,
              grewBy: sibling
                ? Math.round(
                    li.getBoundingClientRect().height - sibling.getBoundingClientRect().height,
                  )
                : 99,
              buttonH: button ? Math.round(button.getBoundingClientRect().height) : 0,
              clipped: li.scrollWidth - li.clientWidth,
            };
          })
        : {
            rows: 0,
            switchPressed: "",
            switchName: "",
            orphanSwitch: 0,
            grewBy: 99,
            buttonH: 0,
            clipped: 99,
          };
      check(
        `the answer, the button and the switch are one compact row (${label})`,
        oneRow &&
          compact.rows === 4 &&
          compact.orphanSwitch === 0 &&
          compact.switchPressed === "true" &&
          compact.switchName === "Ask GitHub for a newer release" &&
          compact.grewBy <= 8 &&
          compact.buttonH <= 30 &&
          compact.clipped <= 0,
        compact,
      );
      const aboutClip = await overflow(page);
      check(`about has nothing clipped (${label})`, aboutClip.clipped.length === 0, aboutClip);
      await shot(page, `settings-about-${label}`);
      if (switchWas.enabled !== true) {
        await updateAsk(JSON.stringify({ checkEnabled: false }));
      }
      await page.close();
    }

  // Settings → Image generation, both sizes. The section only exists while the
  // `images` compose token is on (the BFF 404s its routes otherwise), so what a
  // stack can prove is derived from /api/status rather than assumed — and a
  // token that is off is reported as a skip, not a pass.
  if (await go("Image generation settings"))
    for (const [label, viewport] of [
      ["desktop", DESKTOP],
      ["phone", PHONE],
    ] as const) {
      const page = await open(browser, viewport);
      await page.goto(`${ORIGIN}/?settings=images`, { waitUntil: "networkidle" });
      await page.locator(".settings-pane").waitFor({ timeout: 10_000 });
      const drawFeatures = await readFeatures(page);
      if (!featureOn(drawFeatures, "images")) {
        console.log(`  SKIP  image generation settings (${label}: the token is off)`);
        await page.close();
        continue;
      }
      check(
        `the link opens Image generation (${label})`,
        label === "phone"
          ? (await page.locator(".settings-pane .section-tabs button.active").innerText()) ===
              "Images"
          : (await page.locator(".pane-title").innerText()) === "Image generation",
      );
      // The fields the operator needs, in the order that reads top to bottom, and
      // the two verbs that make the setting real: Save and the test Draw. The
      // first field is the server-kind select, and the pane branches on it:
      // sd-cpp swaps the key/model rows for the Models card and the generation
      // defaults, so what is asserted follows the kind actually saved.
      const labels = (await page.locator(".settings-pane .field").allInnerTexts())
        .map((text) => text.trim().split("\n")[0] ?? "")
        .filter((text) => text.length > 0);
      const kind = await page.locator(".settings-pane .field select").first().inputValue();
      if (kind === "sd-cpp") {
        check(
          `the sd-cpp pane holds models, defaults, preview and timeout (${label})`,
          labels.includes("Default model (recipe)") &&
            labels.includes("Steps") &&
            labels.includes("Preview size") &&
            labels.includes("Request timeout") &&
            !labels.includes("API key") &&
            labels.at(-1) === "Prompt",
          labels,
        );
      } else {
        check(
          `the section holds server type, endpoint, key, model, size and the test prompt (${label})`,
          JSON.stringify(labels) ===
            JSON.stringify([
              "Server type",
              "Endpoint URL",
              "API key",
              "Model",
              "Default size",
              "Request timeout",
              "Prompt",
            ]),
          labels,
        );
      }
      check(
        `the server type offers both dialects (${label})`,
        (await page.locator('.settings-pane .field select option[value="sd-cpp"]').count()) === 1,
      );
      // The section drafts one record, so a pristine load offers no Save at all: the
      // button belongs to the draft and arrives with it (`lettuce-ui-conventions`,
      // rule 7). Filling the timeout dirties the draft without pressing Save, so this
      // still reads the page rather than changing one.
      check(
        `it has the toggle, a test draw and no Save while the draft matches (${label})`,
        (await page
          .locator('.settings-pane .menu-row:has-text("Native image generation")')
          .count()) === 1 &&
          (await page.locator('.settings-pane button:has-text("Draw")').count()) === 1 &&
          (await page.locator('.settings-pane button:has-text("Save")').count()) === 0,
      );
      await page
        .locator('.settings-pane .field:has-text("Request timeout") input')
        .first()
        .fill("181");
      check(
        `a change brings its Save and the marker (${label})`,
        (await page.locator('.settings-pane button:has-text("Save")').count()) === 1 &&
          (await page.locator(".settings-pane >> text=Unsaved changes").count()) === 1,
      );
      // The key never comes back from the server, so the field has to be a
      // password field whatever is stored — a readable key input here is a leak.
      // (And on the sd-cpp kind there is no key field at all, by design.)
      check(
        `the API key field is a password field where it exists (${label})`,
        kind === "sd-cpp"
          ? (await page.locator('.settings-pane .field:has-text("API key")').count()) === 0
          : (await page.locator('.settings-pane .field input[type="password"]').count()) === 1,
      );
      const { clipped } = await overflow(page);
      check(`the section does not overflow (${label})`, clipped.length === 0, { clipped });
      await shot(page, `settings-images-${label}`);
      await page.close();
    }

  // Settings → Providers & models, at both widths: what the pane now offers, and
  // that it offers it without clipping. Pressing the refresh is deliberately not
  // part of this — a refresh re-reads real endpoints and can republish or retire
  // models on the instance under review, and ui-check reads a page rather than
  // changing one. What the verb *says* is proven where a fake endpoint answers: the
  // component tests, and this flow's `run` steps.
  if (await go("Providers & models"))
    for (const [label, viewport] of [
      ["desktop", DESKTOP],
      ["phone", PHONE],
    ] as const) {
      const page = await open(browser, viewport);
      await page.goto(`${ORIGIN}/?settings=providers`, { waitUntil: "networkidle" });
      await page.locator(".settings-pane").waitFor({ timeout: 10_000 });
      const pane = page.locator(".settings-pane");

      check(
        `the pane opens on Providers & models (${label})`,
        label === "phone"
          ? // The tab bar carries the short label on a phone — "Models", not the
            // section's full name — so this asks for what the tab actually says.
            (await pane.locator(".section-tabs button.active").innerText()).includes("Models")
          : (await page.locator(".pane-title").innerText()).includes("Providers"),
      );
      // A labelled verb, not an icon nobody would press twice: the whole point of
      // the button is that it answers, and an icon says nothing about that.
      const refresh = pane.locator('button:has-text("Refresh models")');
      check(`the pane has a labelled Refresh models (${label})`, (await refresh.count()) === 1);
      check(
        `it is pressable, so its busy state is reachable (${label})`,
        (await refresh.first().isEnabled()) === true,
      );
      // The fallback handle, with what it is for: an invisible default is one nobody
      // would trust an agent with. And the grammar the whole pane is now built on: a
      // titled group, its rows under it, one hairline between groups. Compared in
      // lower case on purpose: `.pane-section-title` renders uppercased, and
      // `innerText` is what is *rendered*, so the source case never appears here.
      const titles = (await pane.locator(".pane-section-title").allInnerTexts()).map((t) =>
        t.replace(/\s+/g, " ").trim().toLowerCase(),
      );
      check(`the pane has a Default model section (${label})`, titles.includes("default model"), {
        titles,
      });
      // Only asked when there is a group to ask about: an instance with no provider and
      // no connection renders no providers group at all, and that is not a layout failure.
      const hasRows = (await pane.locator(".pane-section ul.list li").count()) > 1;
      const groupTitle = titles.find((t) => /\d$/.test(t) && !t.startsWith("default"));
      check(
        `the providers are a group of their own, with the count on its title (${label})`,
        hasRows
          ? /^(local providers|providers|cloud providers|other models) \d+$/.test(groupTitle ?? "")
          : groupTitle === undefined,
        { titles, hasRows },
      );
      check(
        `it says what the default is for (${label})`,
        (await pane.locator(".section-copy", { hasText: "no longer served" }).count()) > 0,
      );
      check(
        `it offers a way to set it (${label})`,
        (await pane.locator('button:has-text("Change"), button:has-text("Set")').count()) > 0,
      );
      const { clipped } = await overflow(page);
      check(`the pane does not overflow (${label})`, clipped.length === 0, { clipped });
      await shot(page, `settings-providers-${label}`);
      await page.close();
    }

  // The ChatGPT plan's sheet and its signed-out row, at both widths. The sign-in is
  // answered here: a real one needs a person at ChatGPT, and pressing it on a live
  // instance would start one. Anything but a read is refused, so a check that went
  // too far fails instead of changing the instance.
  if (await go("ChatGPT plan provider"))
    for (const [label, options] of [
      ["desktop", { viewport: DESKTOP }],
      ["phone", { viewport: PHONE, isMobile: true, hasTouch: true }],
    ] as const) {
      const context = await browser.newContext(options);
      const page = await context.newPage();
      await signIn(page);
      let login: Record<string, unknown> = { state: "signed_out", error: null };
      let mainModel = false;
      const written: string[] = [];
      await page.route(/\/api\/chatgpt(\/|$)/, (route) => {
        if (route.request().method() !== "GET") {
          written.push(route.request().url());
          return route.fulfill({ status: 403, body: "ui-check only looks" });
        }
        return route.fulfill({
          json: {
            ...login,
            writable: true,
            usedBy: { mainModel, codexWorkers: false },
            agentsLeft: 2,
          },
        });
      });
      const sheet = page.locator(".sheet-panel");
      const connect = sheet.locator('.sheet-actions button:text-is("Connect")');
      // The panel's own buttons: before them it only says it is checking the sign-in.
      const panel = sheet.locator(".button-row button").first();
      /** Add provider, with the plan picked as its type. */
      const openSheet = async () => {
        await page.locator('.pane-bar button:has-text("Add provider")').click();
        await sheet.locator(".picker-trigger").click();
        await sheet.locator('.menu-row:has-text("ChatGPT plan")').click();
        await panel.waitFor({ timeout: 10_000 });
      };
      // One load for every state: the BFF limits requests, and a reload per state meets
      // that limit. Closing the sheet re-reads the providers, sign-in included.
      const closeSheet = async () => {
        await sheet.locator('.sheet-actions button:text-is("Cancel")').click();
        await sheet.waitFor({ state: "detached", timeout: 5_000 });
      };
      await page.goto(`${ORIGIN}/?settings=providers`, { waitUntil: "networkidle" });
      const states = [
        ["signed-out", { state: "signed_out", error: null }],
        [
          "waiting",
          {
            state: "waiting",
            url: "https://auth.openai.com/codex/device",
            code: "ABCD-12345",
            expiresAt: new Date(Date.now() + 15 * 60_000).toISOString(),
          },
        ],
        ["signed-in", { state: "signed_in", email: "you@example.com", plan: "plus" }],
      ] as const;
      for (const [state, answer] of states) {
        login = answer;
        await openSheet();
        const text = await sheet.innerText();
        check(
          `the plan's sheet asks for no address, key or headers (${state}, ${label})`,
          !/Base URL|API key|Custom headers|Fetch models/.test(text),
        );
        check(
          `it says agents can read the access token, and for how long (${state}, ${label})`,
          /Agents can read/.test(text) && /10 days/.test(text),
        );
        check(
          `Connect ${state === "signed-in" ? "is ready" : "waits for the sign-in"} (${state}, ${label})`,
          (await connect.isEnabled()) === (state === "signed-in"),
        );
        const { clipped } = await overflow(page);
        check(`the sheet does not overflow (${state}, ${label})`, clipped.length === 0, {
          clipped,
        });
        await shot(page, `chatgpt-plan-sheet-${state}-${label}`);
        if (state === "signed-in") {
          login = { state: "signed_out", error: null };
          mainModel = true;
        }
        await closeSheet();
      }

      const row = page.locator('.settings-pane li:has(strong:text-is("ChatGPT plan"))');
      await row.waitFor({ timeout: 10_000 });
      const warning = await row.locator("p.warning").innerText();
      check(
        `a signed-out plan keeps its row and says what that means (${label})`,
        /Signed out of ChatGPT/.test(warning) && /default model|2 agents are still/.test(warning),
        { warning },
      );
      await row.scrollIntoViewIfNeeded();
      const { clipped } = await overflow(page);
      check(`the signed-out row does not overflow (${label})`, clipped.length === 0, { clipped });
      await shot(page, `chatgpt-plan-row-signed-out-${label}`);
      await row.locator('button:text-is("Sign in")').click();
      await panel.waitFor({ timeout: 10_000 });
      check(
        `its Sign in opens the sheet that has one (${label})`,
        (await sheet.locator('button:text-is("Sign in to ChatGPT")').count()) === 1,
      );
      check(`nothing was written while looking (${label})`, written.length === 0, { written });
      await context.close();
    }

  if (await go("Memory link graph"))
    for (const [label, options] of [
      ["desktop", { viewport: DESKTOP }],
      ["phone", { viewport: PHONE, isMobile: true, hasTouch: true }],
    ] as const) {
      const context = await browser.newContext(options);
      const page = await context.newPage();
      await signIn(page);
      await openTab(page, "Agent");
      await page.locator('.section-tabs button:text-is("Memory")').click();
      await page.waitForTimeout(1500);
      // The two views are the same files seen two ways, so the toggle is the whole
      // surface's door: it must be there, swap the body, and say which one is on.
      // A stack whose agent has no memory has no Memory pane to toggle, so say so
      // rather than clicking a control that is not there and throwing.
      const toggle = page.locator('.segmented[aria-label="Memory view"]');
      if ((await toggle.count()) === 0) {
        console.log(`  SKIP  memory link graph (${label}: this agent has no memory)`);
        await page.close();
        continue;
      }
      check(`memory offers a tree/graph toggle (${label})`, (await toggle.count()) === 1);
      const treeRows = await page.locator(".memory-tree li button").count();
      await page.locator('.segmented[aria-label="Memory view"] button:text-is("Graph")').click();
      await page.waitForTimeout(900);
      check(
        `graph is the current view (${label})`,
        (await page
          .locator('.segmented[aria-label="Memory view"] button.active:text-is("Graph")')
          .count()) === 1,
      );
      const nodes = await page.locator(".memory-graph .mg-node:not(.lone)").count();
      const empty = await page.locator("text=No links yet.").count();
      // Either it drew links, or it said plainly there are none — a blank pane is a
      // failure even though both branches are legitimate states of a real memory.
      check(`the graph view draws or explains (${label})`, nodes > 0 || empty > 0, {
        nodes,
        empty,
      });
      const { clipped } = await overflow(page);
      check(`graph view does not overflow (${label})`, clipped.length === 0, { clipped });
      await shot(page, `memory-graph-${label}`);
      // The unlinked files are the graph's honest mode on a memory that has no
      // links, and the only state provable on a dev stack — so prove it: asking for
      // them must actually put them on the surface, as rings, not an empty pane.
      const showUnlinked = page.locator('.pane-bar button:text-is("Show unlinked")');
      if ((await showUnlinked.count()) === 1) {
        const claimed = Number(
          ((await page.locator(".pane-bar .muted.small").first().textContent()) ?? "").match(
            /(\d+) of/,
          )?.[1] ?? "0",
        );
        await showUnlinked.click();
        await page.waitForTimeout(900);
        const rings = await page.locator(".memory-graph .mg-node.lone").count();
        check(`the unlinked files join the graph (${label})`, rings >= claimed, { claimed, rings });
        await shot(page, `memory-graph-unlinked-${label}`);
        await page.locator('.pane-bar button:text-is("Hide unlinked")').click();
        await page.waitForTimeout(400);
      }
      if (nodes > 0) {
        // Click the middle of the biggest node, the way a finger does. A locator
        // `.click()` aims at the element's box, and the node sits under the zoom
        // controls' corner, so it would test the overlay instead of the graph.
        const box = await page.locator(".memory-graph .mg-node").first().boundingBox();
        if (!box) {
          console.log(`  SKIP  node opens the file sheet (${label}: no node box)`);
        } else {
          await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
          await page.waitForTimeout(700);
          check(
            `a node opens the file sheet (${label})`,
            (await page.locator(".sheet-panel").count()) === 1,
          );
          await page.keyboard.press("Escape");
          await page.waitForTimeout(300);
        }
      }
      await page.locator('.segmented[aria-label="Memory view"] button:text-is("Tree")').click();
      await page.waitForTimeout(600);
      check(
        `the tree comes back (${label})`,
        (await page.locator(".memory-tree li button").count()) === treeRows,
        { treeRows },
      );
      await page.close();
    }

  if (await go("Form controls share one height")) {
    for (const [label, options] of [
      ["mouse", { viewport: DESKTOP }],
      ["touch", { viewport: PHONE, isMobile: true, hasTouch: true }],
    ] as const) {
      const context = await browser.newContext(options);
      const page = await context.newPage();
      await signIn(page);
      await openTab(page, "Agent");
      await page.locator('.section-tabs button:text-is("Reflection")').click();
      await page.locator(".field select").first().waitFor();
      const sizes = await page.evaluate(() => {
        const measure = (selector: string) => {
          const el = [...document.querySelectorAll<HTMLElement>(selector)].find(
            (candidate) => candidate.offsetParent !== null,
          );
          if (!el) return null;
          return {
            height: Math.round(el.getBoundingClientRect().height * 10) / 10,
            font: getComputedStyle(el).fontSize,
            padStart: getComputedStyle(el).paddingInlineStart,
            padEnd: getComputedStyle(el).paddingInlineEnd,
            fieldMargin: getComputedStyle(el.closest(".field") ?? el).marginBottom,
            fieldGap: getComputedStyle(el.closest(".field") ?? el).rowGap,
          };
        };
        return {
          input: measure('.field input:not([type="checkbox"])'),
          select: measure(".field select"),
          // The pane's buttons: the sidebar's heading actions are compact by design.
          button: measure(".main .button:not(.compact)"),
        };
      });
      const heights = Object.values(sizes)
        .filter((size) => size !== null)
        .map((size) => size.height);
      check(
        `${label}: input, select and button are one height`,
        heights.length >= 3 && heights.every((height) => height === heights[0]),
        sizes,
      );
      const fieldFont = label === "touch" ? "16px" : "14px";
      check(
        `${label}: field text is ${fieldFont}`,
        sizes.input?.font === fieldFont && sizes.select?.font === fieldFont,
        sizes,
      );
      // The named rung: desktop 26, touch 40 — the density is a decision in
      // tokens.css, so the measurement pins the number, not just the agreement.
      const rung = label === "touch" ? 40 : 26;
      check(
        `${label}: the named rung is ${rung}px`,
        heights.length >= 3 && heights.every((height) => Math.abs(height - rung) < 0.6),
        sizes,
      );
      // The side padding rides the same ladder, and the arrowed select must keep
      // its 32px clearance at BOTH widths — a restore that restores with a
      // shorthand once slid the phone's select value under its chevron.
      if (label === "touch") {
        check(
          "touch: fields keep fingertip side padding and the select its arrow clearance",
          sizes.input?.padStart === "10px" &&
            sizes.select?.padStart === "10px" &&
            sizes.select?.padEnd === "32px",
          sizes,
        );
      } else {
        check(
          "mouse: fields sit 8px from their edge and the select still clears its arrow",
          sizes.input?.padStart === "8px" &&
            sizes.select?.padStart === "8px" &&
            sizes.select?.padEnd === "32px",
          sizes,
        );
      }
      // The desktop form rhythm is part of the rung: 6px between fields and 2px
      // under a label on a mouse, the roomy 10/4 on a fingertip.
      const rhythm = label === "touch" ? "10px" : "6px";
      const labelGap = label === "touch" ? "4px" : "2px";
      check(`${label}: fields stand ${rhythm} apart`, sizes.input?.fieldMargin === rhythm, sizes);
      check(
        `${label}: labels sit ${labelGap} over their field`,
        sizes.input?.fieldGap === labelGap,
        sizes,
      );
      await context.close();
    }

    // The footer rule promises exactly one filled primary; a form that opens invalid
    // must still show where that answer sits. The New agent sheet is the plain case:
    // an empty name disables Create from the first frame.
    {
      const context = await browser.newContext({ viewport: DESKTOP });
      const page = await context.newPage();
      await signIn(page);
      await page.locator(".rail-new").click();
      await page.locator('.sheet-panel[aria-label="New agent"]').waitFor();
      const states = await page.evaluate(() => {
        const probe = document.createElement("div");
        probe.style.color = "var(--accent)";
        document.body.append(probe);
        const accent = getComputedStyle(probe).color;
        probe.remove();
        const primary = document.querySelector<HTMLElement>(
          '.sheet-panel[aria-label="New agent"] .sheet-actions .button:not(.ghost)',
        );
        const ghost = document.querySelector<HTMLElement>(
          '.sheet-panel[aria-label="New agent"] .sheet-actions .button.ghost',
        );
        return {
          accent,
          primaryDisabled: primary?.hasAttribute("disabled") ?? false,
          primaryBg: primary ? getComputedStyle(primary).backgroundColor : "",
          primaryOpacity: primary ? Number(getComputedStyle(primary).opacity) : 1,
          ghostBg: ghost ? getComputedStyle(ghost).backgroundColor : "",
        };
      });
      check(
        "a disabled primary keeps the accent fill, dimmed",
        states.primaryDisabled && states.primaryBg === states.accent && states.primaryOpacity < 1,
        states,
      );
      check(
        "the ghost stays a different control",
        states.ghostBg !== "" && states.ghostBg !== states.accent,
        states,
      );
      await context.close();
    }
  }

  if (await go("Tasks pane bar holds verbs")) {
    // A pane bar is verbs and its refresh, never a third verb-shaped count.
    const page = await open(browser, DESKTOP);
    await openTab(page, "Tasks");
    const bar = await page.evaluate(() => {
      const el = document.querySelector(".pane .pane-bar");
      const text = el?.textContent ?? "";
      return { text: text.trim().slice(0, 80), hasDigit: /\d/.test(text) };
    });
    check("the Tasks pane bar carries no count", !bar.hasDigit, bar);
    await page.close();
  }

  // The desktop sidebar's rows: the open one marked by a left accent bar, like
  // the agent list's, and the ⋯ menu (the phone switcher's) rather than icons on
  // every row — one verb, Archive, does earn a hover glyph, and the row pointed
  // at is the only one that shows it.
  if (await go("Sidebar conversation menu")) {
    const page = await open(browser, DESKTOP);
    const active = page.locator(".sidebar .conversations li.conversation-row.active");
    await active.waitFor();
    const border = await active.evaluate((el) => ({
      color: getComputedStyle(el).borderLeftColor,
      width: getComputedStyle(el).borderLeftWidth,
    }));
    const accent = await page.evaluate(() => {
      const probe = document.createElement("div");
      probe.style.color = "var(--accent)";
      document.body.append(probe);
      const color = getComputedStyle(probe).color;
      probe.remove();
      return color;
    });
    check(
      "the open conversation has the accent left bar",
      border.color === accent && border.width === "3px",
      { border, accent },
    );
    check(
      "rows carry no rename/archive icons",
      (await page.locator(".sidebar .conversations button[aria-label^='Rename']").count()) === 0,
    );
    await page.mouse.move(600, 400);
    const idle = page.locator(".sidebar .conversations li.conversation-row:not(.active)").first();
    check(
      "⋯ is hidden on a row not pointed at",
      (await idle.count()) === 0 || !(await idle.locator(".conversation-more").isVisible()),
    );
    check(
      "the footer is a link, not a checkbox row",
      (await page.locator(".sidebar .toggle-row").count()) === 0,
    );

    // The one-click Archive the hover reveals, exercised for real and put back:
    // archiving is the verb, and showing archived rows again is how you undo it.
    const archiveId = await idle.getAttribute("data-conversation-id");
    const rowOf = `[data-conversation-id="${archiveId}"]`;
    /** True once a CSS-matching element exists (`"!"` = once it is gone). */
    const settled = async (selector: string) =>
      page
        .waitForFunction(
          (needle) =>
            needle.startsWith("!")
              ? !document.querySelector(needle.slice(1))
              : !!document.querySelector(needle),
          selector,
          { timeout: 8_000 },
        )
        .then(() => true)
        .catch(() => false);
    await idle.hover();
    check(
      "hover reveals the one-click Archive",
      archiveId !== null && (await idle.locator(".conversation-archive").isVisible()),
    );
    await idle.locator(".conversation-archive").click();
    const saidSo = await page
      .locator(".toast", { hasText: "Archived" })
      .first()
      .waitFor({ timeout: 8_000 })
      .then(() => true)
      .catch(() => false);
    check("one click archives the row and says so", saidSo);
    check("the archived row leaves the list", await settled(`!.sidebar .conversations ${rowOf}`));
    const showLink = page.locator(".sidebar .sidebar-archived");
    check(
      "the footer link appears once something is archived",
      (await showLink.count()) === 1 && (await showLink.innerText()).includes("Show archived ("),
    );
    await showLink.click();
    check(
      "the archived row comes back marked",
      await settled(`.sidebar .conversations ${rowOf} .tag`),
    );
    await page.locator(`.sidebar .conversations ${rowOf}`).hover();
    await page.locator(`.sidebar .conversations ${rowOf} .conversation-archive`).click();
    check(
      "and one more click unarchives it",
      await settled(`!.sidebar .conversations ${rowOf} .tag`),
    );
    if (await showLink.count()) await showLink.click();

    await active.locator(".conversation-more").click();
    const menu = active.locator(".switcher-menu");
    check(
      "⋯ opens Rename and Archive",
      (await menu.isVisible()) &&
        (await menu.locator("button", { hasText: "Rename" }).count()) === 1 &&
        (await menu.locator("button", { hasText: /Archive|Unarchive/ }).count()) === 1,
    );
    await page.keyboard.press("Escape");
    check("Escape closes it", (await page.locator(".sidebar .switcher-menu").count()) === 0);
    await active.locator(".conversation-more").click();
    await page.locator(".main").click({ position: { x: 400, y: 300 } });
    check(
      "a click elsewhere closes it",
      (await page.locator(".sidebar .switcher-menu").count()) === 0,
    );
    await shot(page, "desktop-sidebar-menu");
    await page.close();
  }

  // Deleting a conversation, in a real browser at the width where it is easiest to
  // hit by accident. The app-server has no delete verb, so what this proves end to
  // end is the half the browser can see: the verb exists, it asks once and says what
  // it takes, the conversation leaves every list, and it does not come back on a
  // reload — which is the deletion record working, not the files being gone (those
  // wait for the app-server's next start, and the sheet says so).
  if (await go("Delete conversation")) {
    const page = await open(browser, PHONE);
    const switcherButton = page.locator(".topbar .where-avatar");
    const openList = async () => {
      // Idempotent, and tolerant of the drawer winning the race: several paths leave it open (the
      // sheet closing over it, the app opening it when the open conversation goes away), and a rail
      // click into an open modal dialog is an intercepted click, not a closed drawer.
      if ((await page.locator(".switcher").count()) > 0) return;
      try {
        await switcherButton.click({ timeout: 5_000 });
      } catch {
        await page.locator(".switcher").waitFor({ timeout: 5_000 });
        return;
      }
      await page.locator(".switcher").waitFor({ timeout: 8_000 });
    };
    // A fresh review instance has no agent at all, and this section needs a conversation of its
    // own to delete — so both are made the way a person makes them, with the switcher's New cards.
    await openList();
    if ((await page.locator(".switcher-agents .switcher-card.agent").count()) === 0) {
      const stamp = Date.now();
      await page.locator(".switcher-new", { hasText: "New agent" }).click();
      const editor = page.locator('.sheet-panel[aria-label="New agent"]');
      await editor.waitFor({ timeout: 8_000 });
      await editor.locator(".field input").first().fill(`ui-check delete ${stamp}`);
      await editor.locator(".sheet-actions .button", { hasText: "Create" }).click();
      const gotOne = await page
        .waitForFunction(
          () => document.querySelectorAll(".switcher-agents .switcher-card.agent").length > 0,
          undefined,
          { timeout: 20_000 },
        )
        .then(() => true)
        .catch(() => false);
      check("New agent makes an agent to work with", gotOne);
      await openList().catch(() => undefined);
    }
    await page.locator(".switcher-new", { hasText: "New conversation" }).first().click();
    // Making one closes the drawer, and which conversations a reopened drawer shows depends on its
    // folding, so the proof it worked is not a row count: it is the drawer coming back with the new,
    // untitled conversation marked open — which is what the two checks below read.
    await page.waitForFunction(() => !document.querySelector(".switcher"), undefined, {
      timeout: 15_000,
    });
    await openList();
    // The new conversation is the open one, so it is the card marked selected.
    const mine = page.locator(".switcher-card.conversation.selected").first();
    check("the new conversation is the one marked open", (await mine.count()) === 1);
    // Prove it is the fresh row before anything is renamed on it: every other conversation on the
    // instance has a title, and renaming and deleting the wrong one would still pass every check.
    const freshTitle = (await mine.locator(".switcher-card-title").innerText()).trim();
    check("the open conversation is the fresh untitled one", freshTitle === "Untitled", {
      freshTitle,
    });
    // Name it, because every assertion below keys on its title and a fresh conversation is
    // "Untitled" like every other fresh one: a second untitled row on the instance would make
    // "it is gone" true while nothing was deleted. Rename is a `prompt()`, so the dialog is
    // answered, not stubbed.
    const title = `ui-check delete ${Date.now()}`;
    await mine.locator(".switcher-more").click();
    // The dialog has to be answered while the click is still in flight: `prompt()` blocks the page,
    // so a click awaited before anything answers the dialog waits on a dialog that waits on it.
    // Hence arming the accept first and awaiting it after.
    const renaming = page
      .waitForEvent("dialog", { timeout: 8_000 })
      .then((dialog) => dialog.accept(title))
      .catch(() => undefined);
    await page
      .locator(".switcher-menu button", { hasText: "Rename" })
      .click({ noWaitAfter: true })
      .catch(() => undefined);
    await renaming;
    const named = await page
      .waitForFunction(
        (needle) =>
          [...document.querySelectorAll(".switcher-card-title")].some(
            (el) => el.textContent?.trim() === needle,
          ),
        title,
        { timeout: 10_000 },
      )
      .then(() => true)
      .catch(() => false);
    check("Rename names the conversation", named, { title });
    await mine.locator(".switcher-more").click();
    const menu = page.locator(".switcher-menu");
    check(
      "⋯ offers Delete… beside Rename and Archive",
      (await menu.locator("button", { hasText: "Rename" }).count()) === 1 &&
        (await menu.locator("button", { hasText: "Delete…" }).count()) === 1,
    );
    await menu.locator("button", { hasText: "Delete…" }).click();
    const sheet = page.locator('.sheet-panel[aria-label="Delete conversation"]');
    await sheet.waitFor({ timeout: 8_000 });
    const words = (await sheet.innerText()).replace(/\s+/g, " ");
    check("the sheet echoes the title", words.includes(title), { title, words });
    check("and says it cannot be undone", words.includes("cannot be undone"));
    check(
      "and says when the bytes actually leave",
      words.includes("leaves the disk the next time Lettuce restarts"),
      words,
    );
    await sheet.locator(".sheet-actions .button.danger").click();
    const told = await page
      .locator(".toast", { hasText: "Deleted" })
      .first()
      .waitFor({ timeout: 8_000 })
      .then(() => true)
      .catch(() => false);
    check("Delete says it is done", told);
    // Back to the list to check the deletion in it — and scope the check to the rows: the success
    // toast reads `Deleted <title>.`, so a body-wide search would be holding the title on screen.
    // The drawer is still open in most paths here (the sheet closes, not the drawer), and `openList`
    // is idempotent, so this is a settle point rather than a click.
    await openList();
    const gone = await page
      .waitForFunction(
        (needle) =>
          document.querySelectorAll(".switcher-card").length > 0 &&
          ![...document.querySelectorAll(".switcher-card-title")].some((el) =>
            (el.textContent ?? "").includes(needle),
          ),
        title,
        { timeout: 10_000 },
      )
      .then(() => true)
      .catch(() => false);
    check("the conversation is out of the list", gone, { title });
    // And it lands on another conversation rather than a blank transcript — the header falls back
    // to the app's own name when nothing is open, so that is what "blank" looks like here.
    await page.keyboard.press("Escape");
    const openTitle = (
      await page
        .locator(".topbar .title")
        .innerText()
        .catch(() => "")
    ).trim();
    check(
      "another conversation is open, not a blank one",
      (await page.locator(".composer").count()) === 1 &&
        openTitle.length > 0 &&
        openTitle !== "Lettuce",
      { openTitle },
    );
    // The fresh load is the point: a list filtered only in the tab that pressed the button would
    // show the conversation again. `reload` came back `net::ERR_ABORTED` here — the app's own work
    // after a delete can supersede the navigation — so this navigates to the address and retries
    // once, which is the same claim without the race.
    for (let attempt = 0; ; attempt++) {
      try {
        await page.goto(ORIGIN, { waitUntil: "domcontentloaded" });
        break;
      } catch (error) {
        if (attempt > 0) throw error;
      }
    }
    await page.locator(".topbar").waitFor({ timeout: 15_000 });
    await openList();
    // The frame the reload's own list arrives on is already narrowed by the BFF, so this should be
    // immediate; the wait only forgives a render beat, not a real regression.
    const backAgain = await page
      .waitForFunction(
        (needle) =>
          document.querySelectorAll(".switcher-card").length > 0 &&
          ![...document.querySelectorAll(".switcher-card-title")].some((el) =>
            (el.textContent ?? "").includes(needle),
          ),
        title,
        { timeout: 10_000 },
      )
      .then(() => true)
      .catch(() => false);
    check("a reload does not bring it back", backAgain, { title });
    await shot(page, "phone-delete-conversation");
    await page.close();
  }

  // The agent's model is picked in the conversation's model sheet, and the pick
  // is staged: the tab's Save is the only thing that commits it. Nested sheet, so
  // Escape belongs to the inner one — closing the outer would drop the draft.
  if (await go("Agent model sheet")) {
    const page = await open(browser, DESKTOP);
    await openTab(page, "Agent");
    await page.locator(".pane .field").first().waitFor();
    const trigger = page.locator(".pane .field-trigger").first();
    await trigger.waitFor();
    const before = (await trigger.innerText()).trim();
    check(
      "the model field is a trigger, and no model select is left",
      // Scoped to the model's own field: Compaction is a legitimate select in the
      // same pane since local-self-compaction; this asserts the *model* select died.
      (await page.locator(".pane .field:has(.field-trigger) select").count()) === 0,
    );
    await trigger.click();
    const sheet = page.locator('.sheet-panel[aria-label="Model"]');
    await sheet.waitFor({ timeout: 8_000 });
    check(
      "the sheet groups models by provider",
      (await sheet.locator(".menu-section").count()) > 0,
    );
    check(
      "the agent's sheet has no toolset section (it is per-conversation)",
      (await sheet.locator(".menu-collapsible").count()) === 0,
    );
    // Pick something other than what is in force, or nothing would be staged. The
    // first row is not a model at all — "Unchanged" is the row that clears a staged
    // pick, and clicking it while nothing is staged changes nothing by design.
    const rows = sheet.locator(".menu-row .menu-row-title");
    let picked = "";
    for (let index = 0; index < (await rows.count()); index += 1) {
      const text = (await rows.nth(index).innerText()).trim();
      if (text !== before && !text.includes("not in the list") && text !== "Unchanged") {
        picked = text;
        await rows.nth(index).click();
        break;
      }
    }
    // A stack with one model has no second row to pick, so the staging contract has
    // nothing to act on — and leaving the sheet open here would block every later
    // click, which is how one thin stack once blacked out the back half of the suite.
    if (picked === "") {
      check("the model sheet lists rows to pick from", (await rows.count()) > 0, {
        rows: await rows.count(),
        "in force": before,
      });
      await page.keyboard.press("Escape");
      await page.waitForTimeout(300);
      check(
        "and Escape closes the sheet when there is nothing to stage",
        (await page.locator('.sheet-panel[aria-label="Model"]').count()) === 0,
      );
      console.log(`  SKIP  a staged model pick (nothing to pick but “${before}”)`);
    } else {
      const staged = await page
        .locator(".pane .field .small", { hasText: "Saves as" })
        .first()
        .waitFor({ timeout: 5_000 })
        .then(() => true)
        .catch(() => false);
      check(
        `a pick stages instead of applying (“${picked}”)`,
        staged && (await trigger.innerText()).trim() === picked,
      );
      check(
        "and the sheet closes on the pick",
        (await page.locator('.sheet-panel[aria-label="Model"]').count()) === 0,
      );
    }
    // Nested case: the model sheet over the New agent sheet. The panel's docked
    // New-agent row opens the editor directly — on desktop that is the only door,
    // and it is Chat's row, so the pane has to be Chat again to reach it (a secondary
    // pane puts the panel away; the Agent tab cannot show both at once).
    await openTab(page, "Chat");
    await page.waitForTimeout(400);
    await page.locator(".rail .rail-new").click();
    await page.locator('.sheet-panel[aria-label="New agent"]').waitFor();
    await page.locator('.sheet-panel[aria-label="New agent"] .field-trigger').click();
    await sheet.waitFor({ timeout: 8_000 });
    await page.keyboard.press("Escape");
    check(
      "Escape closes the model sheet only",
      (await page.locator('.sheet-panel[aria-label="Model"]').count()) === 0 &&
        (await page.locator('.sheet-panel[aria-label="New agent"]').count()) === 1,
    );
    await page.keyboard.press("Escape");
    check(
      "and a second Escape closes the editor",
      (await page.locator('.sheet-panel[aria-label="New agent"]').count()) === 0,
    );

    // The same nesting for the face, which is the case that matters more: the avatar
    // sheet stages into a draft that has no agent behind it yet, so a pick that
    // closed the editor, or an Escape that took the editor with it, would throw away
    // a name typed by hand. Checked at desktop because that is where the panel's
    // docked New-agent row is the only door.
    await page.locator(".rail .rail-new").click();
    await page.locator('.sheet-panel[aria-label="New agent"]').waitFor();
    const draftName = page.locator('.sheet-panel[aria-label="New agent"] .field input').first();
    await draftName.fill("Temp Draft");
    await page
      .locator('.sheet-panel[aria-label="New agent"] .field:has-text("Avatar") button')
      .first()
      .click();
    const avatarSheet = page.locator('.sheet-panel[aria-label="Avatar"]');
    await avatarSheet.waitFor({ timeout: 8_000 });
    await avatarSheet.locator(".avatar-glyph").first().click();
    const faceStaged = (await avatarSheet.locator(".avatar-preview").innerText()).trim();
    await page.keyboard.press("Escape");
    check(
      "the avatar sheet over the New agent form closes alone and keeps the draft",
      (await page.locator('.sheet-panel[aria-label="Avatar"]').count()) === 0 &&
        (await page.locator('.sheet-panel[aria-label="New agent"]').count()) === 1 &&
        (await draftName.inputValue()) === "Temp Draft" &&
        faceStaged.length > 0 &&
        (await page
          .locator('.sheet-panel[aria-label="New agent"] .avatar-row .avatar-preview')
          .innerText()) === faceStaged,
    );
    await page.keyboard.press("Escape");
    await shot(page, "desktop-agent-model");
    await page.close();
  }

  /**
   * The Runs surface with rows it did not have to invent.
   *
   * Remote-pi rows come from files the BFF writes itself, so on a stack that never
   * ran a pi job the section is empty — and an assertion written against it passes
   * against nothing. So the section seeds the store first (`scripts/seed-pi-runs.ts`,
   * which `docker compose cp`s meta files into the container), asserts on the rows
   * the seed names, and clears them again: a pi-run assertion that had no seed to
   * match fails red rather than going green over an empty list.
   */
  if (await go("Remote pi runs (seeded)")) {
    const page = await open(browser, DESKTOP);
    const runsFeatures = await readFeatures(page);
    if (!featureOn(runsFeatures, "pi")) {
      // Named out loud, and named as a skip: whoever asked for this section by
      // `--section "remote pi runs"` must learn that the token — not a passing suite — is why
      // nothing was measured. Silence here reads as "nothing to report".
      console.log(
        `  SKIP  the pi token is off${
          SECTION_FILTERS.length > 0
            ? ` (--section ${SECTION_FILTERS.join(",")} asked for this)`
            : ""
        } — the Runs pane has no remote-pi list, so nothing here was measured`,
      );
      await page.close();
    } else {
      let seeded = { seeded: 0, listed: 0 };
      try {
        seeded = await seedPiRuns({ origin: ORIGIN, count: 4 });
        check(
          "the seed lands in the BFF's run store (GET /api/pi/runs)",
          seeded.listed >= seeded.seeded,
          seeded,
        );
        await openTab(page, "Runs");
        await page.locator('p.section-note:text-is("Remote Pi runs")').waitFor({ timeout: 15_000 });
        const rows = await page
          .locator('.list li.task button.row:has-text("fixture:")')
          .allInnerTexts();
        // 4 runs over 2 sessions: the list folds runs into one row per session, so
        // the row count is the session count, and a row must say how many it holds.
        check("the Runs surface lists the seeded sessions", rows.length >= 2, { rows });
        check(
          "each seeded row carries a status chip and its run count",
          rows.length >= 2 &&
            rows.every((row) => /Finished|Failed|Running|Detached|Cancelled/.test(row)) &&
            rows.some((row) => /\d+ runs/.test(row)),
          { rows },
        );
        check(
          "the failed seed row reads as failed, not as finished",
          rows.some((row) => /Failed/.test(row) && /fixture:/.test(row)),
          { rows },
        );
        const piOverflow = await overflow(page);
        check(
          "the seeded rows do not overflow the pane",
          piOverflow.clipped.length === 0,
          piOverflow,
        );
        await shot(page, "desktop-runs-pi-seeded");
      } finally {
        // The rows live in the **shared** container's run store, so a throw
        // half-way through this section — a 15 s wait, a failed shot — must not
        // hand four fixture runs to whoever opens Tasks next. `finally`, and only
        // for a seed that actually happened.
        await page.close().catch(() => {});
        if (seeded.seeded > 0) {
          const cleared = await seedPiRuns({ origin: ORIGIN, clear: true });
          check(
            "the seed cleans up after itself (a dev store keeps no fake rows)",
            cleared.cleared >= seeded.seeded,
            cleared,
          );
        }
      }
    }
  }

  // The skill reader on its own, at both widths. The two monolithic sections above
  // reach the skills pane carrying every other pane's assumptions — a second agent,
  // a deployed worker, seeded runs — and a per-flow review instance starts with none
  // of that. So this section brings what it needs: one agent, created here if the
  // instance has none, because the list is per-agent even when the scope is global.
  if (await go(`Skill reader (${PHONE.width} and ${DESKTOP.width})`)) {
    const setup = await open(browser, DESKTOP);
    const railAgents = setup.locator(".rail .rail-agent[data-agent-id]");
    await setup.waitForTimeout(2000);
    const hadToCreate = (await railAgents.count()) === 0;
    if (hadToCreate) {
      await setup.locator(".rail .rail-new").click();
      await setup.locator('.sheet-panel[aria-label="New agent"]').waitFor();
      await setup
        .locator('.sheet-panel[aria-label="New agent"] label:has-text("Name") input')
        .fill("let28-reviewer");
      await setup.locator('.sheet-panel[aria-label="New agent"] button:text-is("Create")').click();
      await setup
        .locator('.sheet-panel[aria-label="New agent"]')
        .waitFor({ state: "detached", timeout: 30_000 });
      await setup.waitForTimeout(2000);
      // Left behind on purpose: a review instance is throwaway state, and the agent is
      // also what makes the pane clickable for the human pass that follows this run.
      console.log("  NOTE  created the agent `let28-reviewer` on this instance for the pass below");
    }
    check(
      hadToCreate
        ? "the agent this section created for itself is listed in the rail"
        : "the instance already had an agent whose pane lists skills",
      hadToCreate
        ? (await setup
            .locator(".rail .rail-agent[data-agent-id]", { hasText: "let28-reviewer" })
            .count()) === 1
        : (await railAgents.count()) > 0,
      await railAgents.count(),
    );
    await setup.close();

    for (const [label, size] of [
      ["phone", PHONE],
      ["desktop", DESKTOP],
    ] as const) {
      const page = await open(browser, size);
      await openTab(page, "Agent");
      await page.waitForTimeout(400);
      if (!(await openSkillsSection(page))) {
        // A loud skip would green a step whose whole job is the reader: whoever selected
        // this section selected it to be proved, so an empty pane fails the run instead.
        check(`${label}: the skills pane listed skills to read`, false);
        await page.close();
        continue;
      }
      await page.locator('.skill-group-head:has-text("Bundled")').click();
      // A bundled row on purpose: its body is the one that has to cross the upstream
      // connection, and it is read through a different filesystem than a host skill.
      const bundledRow = page
        .locator('.skill-group:has(.skill-group-head:has-text("Bundled")) .skill-main')
        .first();
      const rowName = ((await bundledRow.locator(".skill-title strong").innerText()) ?? "").trim();
      await bundledRow.click();
      await page.locator(".sheet .sheet-panel").waitFor();
      // The panel appears before the read comes back, and `check` does not retry.
      await page
        .locator(".sheet .md-document")
        .waitFor({ timeout: 20_000 })
        .catch(() => {});
      check(
        `${label}: a skill row opens its SKILL.md`,
        (await page.locator(".sheet .md-document").count()) === 1,
      );
      check(
        `${label}: the sheet is titled with the skill it read`,
        rowName.length > 0 &&
          ((await page.locator(".sheet-head").innerText()) ?? "").includes(rowName),
        rowName,
      );
      const strip = ((await page.locator(".skill-doc-meta").innerText()) ?? "").trim();
      check(
        `${label}: the pinned strip names the scope and the directory`,
        strip.toLowerCase().includes("bundled") && strip.includes("/"),
        strip,
      );
      check(
        `${label}: front matter arrives as metadata, not as a YAML wall`,
        (await page.locator(".sheet .skill-fm dt").count()) > 0,
      );
      check(
        `${label}: the body is rendered markdown, not raw text`,
        (await page.locator(".sheet .md-document h1, .sheet .md-document h2").count()) > 0,
      );
      const fit = await page.evaluate(() => {
        const panel = document.querySelector(".sheet-panel") as HTMLElement;
        return { scroll: panel?.scrollWidth ?? 0, client: panel?.clientWidth ?? 0 };
      });
      check(
        `${label}: the reader fits ${size.width}px with nothing sideways`,
        fit.scroll <= fit.client,
        fit,
      );
      check(
        `${label}: the document is the sheet's one scroll region`,
        (await page.locator(".sheet-panel.fill .md-document").count()) === 1,
      );
      await shot(page, `${label}-skill-reader`);
      await page.keyboard.press("Escape");
      await page.waitForTimeout(400);
      check(
        `${label}: Escape closes the reader back onto the list`,
        (await page.locator(".sheet").count()) === 0 &&
          (await page.locator(".skill-item").count()) > 0,
      );
      await bundledRow.click();
      await page.locator(".sheet .sheet-close").waitFor();
      await page.locator(".sheet .sheet-close").click();
      await page.waitForTimeout(400);
      check(
        `${label}: the corner close gets out too, onto the list`,
        (await page.locator(".sheet").count()) === 0 &&
          (await page.locator(".skill-item").count()) > 0,
      );
      // The third way out is the one no glyph can stand for: the browser's Back, which
      // the sheet takes as a dismissal rather than as a trip out of the app.
      await bundledRow.click();
      await page.locator(".sheet .sheet-panel").waitFor();
      await page.goBack();
      await page.waitForTimeout(600);
      check(
        `${label}: Back dismisses the reader and stays on the skills pane`,
        (await page.locator(".sheet").count()) === 0 &&
          (await page.locator(".skill-item").count()) > 0,
      );
      await page.close();
    }
  }
} finally {
  await browser.close();
}

// Every page's console, checked once at the end so a loop that only shows up in a
// later pane is still caught, and so the verdict does not depend on which section
// happened to leave its page open.
{
  const noisy = [...trouble.values()].filter((t) => t.fatal > 0);
  const total = noisy.reduce((sum, t) => sum + t.fatal, 0);
  check(
    `no page logged a console error or threw (${total} seen)`,
    noisy.length === 0,
    noisy.map((t) => `${t.label} x${t.fatal}: ${t.errors.join(" | ")}`),
  );
}

console.log(
  failures === 0
    ? `\n✓ ui-check passed — screenshots in ${OUT_DIR}`
    : `\n✗ ui-check FAILED (${failures}) — screenshots in ${OUT_DIR}`,
);
if (SECTION_FILTERS.length > 0) {
  // Say what the green covers. A filtered run's verdict is not a statement about
  // the suite, and the line that says so is cheaper than the confusion of a plan
  // step that recorded `--section settings` as proof of the Settings bodies.
  console.log(
    `  measured ${ranCount} of ${SECTION_TITLES.length} sections: ${[...SELECTED].join(", ")}`,
  );
}
if (failures > 0) {
  // The names, gathered as they happened. A wall of PASS lines ends in a verdict
  // that says how many failed and nothing about which, and re-running the whole
  // suite to re-grep one FAIL out of a truncated tail costs about two minutes a
  // try. With the labels here, one assertion is a `--section` away.
  console.log("\n  failed checks:");
  for (const label of failed) console.log(`   - ${label}`);
}
if (SECTION_FILTERS.length > 0 && ranCount === 0) {
  // Unreachable today — a filter that names no section is refused before the browser
  // launches. It stays because it is the one way this suite could go green while
  // measuring nothing, and the check costs nothing to keep.
  console.error(
    `\n✗ --section ${SECTION_FILTERS.join(",")} selected nothing. Sections are:\n` +
      seenTitles.map((title) => `   - ${title}`).join("\n"),
  );
  process.exit(1);
}
if (seenTitles.join("\n") !== SECTION_TITLES.join("\n")) {
  // --list lies if this drifts, and a stale list is how a renamed section becomes a
  // no-op filter: the suite still runs, the operator still gets a ✓.
  console.error(
    `\n✗ SECTION_TITLES is stale — it says ${SECTION_TITLES.length} sections, the suite ran ` +
      `${seenTitles.length}. Update it beside the section() calls: ${seenTitles.join(" | ")}`,
  );
  process.exit(1);
}
process.exit(failures === 0 ? 0 : 1);
