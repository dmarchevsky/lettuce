/**
 * Regenerate the **generated half** of the design-system catalog.
 *
 * The catalog (`web/design-system/catalog.html`) has two halves and they are honest in
 * different ways:
 *
 * - **Generated** (between `<!-- ds:generated:start -->` and `<!-- ds:generated:end -->`):
 *   the token table, read from `web/src/tokens.css`, and the specimens captured from the
 *   fixture app. This half cannot drift — a token added to the file shows up here whether
 *   anyone remembers the catalog or not, which is how `--danger` used to be able to sit in
 *   the catalog while nothing defined it.
 * - **Hand-written** (everything outside the markers): composed specimens no capture can
 *   produce — one row showing a button in five variants, a toggle off/on/disabled. Each
 *   still carries its `<!-- from … -->` comment, and `tests/design-catalog.test.ts` fails
 *   when that file stops existing.
 *
 * The fixture is the one `scripts/screenshots.ts` owns — started with its `--serve` mode so
 * there is exactly one answer set for the app, never a fork of it — and the states it could
 * not answer are supplied as `--fixture` overrides built here (the sanctioned extension
 * path: the built-in fixture stays what the README images are made of).
 *
 * Where a state cannot be driven to at all (`.streaming`, `.thinking`, `.undelivered`,
 * `.queued.paused`, the permission-mode colours), the markup is a **captured node with a
 * class added** — cloned in the browser off real markup, never hand-copied out of the
 * stylesheet — and the specimen's caption says so.
 *
 * Usage: bun scripts/design-catalog.ts [--dry]
 *
 * `--dry` captures and measures but writes nothing (it still prints every section's height).
 * Idempotent by contract: running it twice leaves the working tree clean, and that is the
 * acceptance test in `.dev-flow/project.md`, not a hope. The clock is frozen in every page
 * so a relative "2s ago" cannot make the second run differ from the first.
 *
 * The generator also refuses to write a section taller than 8192px at 390 — the render
 * ceiling every mockup tool in this repo shares — because "no section is cut off" was
 * folklore in the README before it was a measurement.
 */
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Browser, chromium, type Page } from "playwright";
import { chromiumExecutable, openPane } from "./harness.ts";
import { parseTokens, type Token } from "./lib/design-catalog.ts";

const ROOT = new URL("..", import.meta.url).pathname;
const CATALOG = join(ROOT, "web", "design-system", "catalog.html");
const TOKENS = join(ROOT, "web", "src", "tokens.css");
const STYLES = join(ROOT, "web", "src", "styles.css");
/** The scratch the generator needs at runtime, inside the build output it already depends on. */
const SCRATCH = join(ROOT, "web", "dist", ".design-catalog");
/** mockup.ts refuses a window taller than this, so a section taller than it cannot be rendered. */
const RENDER_CEILING = 8192;
const START = "<!-- ds:generated:start -->";
const END = "<!-- ds:generated:end -->";
const DESKTOP = { width: 1280, height: 900 };
const PHONE = { width: 390, height: 844 };
/** Frozen so a page that prints "now", "2s ago" or an elapsed clock cannot fail the second run. */
const NOW = new Date("2026-09-28T15:20:02Z");

/**
 * The one reading a captured card cannot freeze: a running run's elapsed clock ticks
 * with the page clock, and the capture advances that clock however long each wait takes.
 * The catalog is a rendering, not evidence, so the generated copy pins the tick — the
 * fixture's own timestamps still decide everything else the card shows.
 */
function pinElapsed(markup: string): string {
  return markup.replace(/running \d+:\d\d/, "running 21:52");
}

const argv = process.argv.slice(2);
const DRY = argv.includes("--dry");

// ── The tokens ─────────────────────────────────────────────────────────────────
//
// The groups are the ones the README names (colour / type / spacing / density / radius /
// elevation and scrims). A token that matches no rule is an error on purpose: adding a
// token means deciding which scale it belongs to, and the catalog is where that decision
// shows up.

const SAMPLE = "Lisbon trip planning — 3 conversations";

function esc(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function tokenRow(token: Token): string {
  const value = `<code class="ds-val">${esc(token.value)}</code>`;
  const touch = token.touch ? ` <span class="muted small">touch ${esc(token.touch)}</span>` : "";
  const note = token.note ? `<br><span class="muted small">${esc(token.note)}</span>` : "";
  if (token.group === "colour") {
    return `<div class="ds-swatch"><span class="ds-fill" style="background: var(--${token.name})"></span><span><code>--${token.name}</code> ${value}${note}</span></div>`;
  }
  if (token.group === "spacing") {
    return `<div class="ds-space"><code>--${token.name}</code> ${value}<span class="ds-bar" style="width: var(--${token.name})"></span></div>`;
  }
  if (token.group === "type" && /^--text-/.test(token.name)) {
    return `<div class="ds-type"><code>--${token.name}</code> ${value}<span style="font-size: var(--${token.name})">${SAMPLE}</span>${touch}</div>`;
  }
  if (token.group === "type" && /^--glyph/.test(token.name)) {
    return `<div class="ds-type"><code>--${token.name}</code> ${value}<span style="font-size: var(--${token.name})">🥬 ⌘</span></div>`;
  }
  return `<div class="ds-kv"><code>--${token.name}</code> ${value}${touch}${note}</div>`;
}

const GROUP_TITLE: Record<Token["group"], [string, string]> = {
  colour: ["Colour", "dark by default; `--accent` is you, `--agent` is the agent"],
  type: ["Type", "text runs 10–16px; glyphs are emoji and icons set as text, not reading text"],
  spacing: ["Spacing", "a 2px step; the optical nudges stay per rule and are listed in the README"],
  density: ["Density", "the desktop numbers, with what the touch rules give back beside each"],
  radius: ["Radius", "square everywhere; every exception is a name, not a number"],
  elevation: ["Elevation and scrims", "depth is a shadow and a dimmed backdrop, never a radius"],
};

function tokensSectionHtml(tokens: Token[]): string {
  const groups: string[] = [];
  for (const group of Object.keys(GROUP_TITLE) as Token["group"][]) {
    const inGroup = tokens.filter((t) => t.group === group);
    if (inGroup.length === 0) continue;
    const [title, hint] = GROUP_TITLE[group];
    const body =
      group === "colour"
        ? `<div class="ds-grid">${inGroup.map(tokenRow).join("")}</div>`
        : inGroup.map(tokenRow).join("");
    groups.push(
      `<div class="ds-box ds-wide"><strong>${title}</strong> <span class="muted small">${hint}</span>${body}</div>`,
    );
  }
  return (
    `<section id="tokens"><h2>Tokens</h2><div class="ds-grid">` +
    `<div class="ds-box ds-wide"><span class="muted small">Written by ` +
    `scripts/design-catalog.ts from web/src/tokens.css — every name the file defines is here, ` +
    `with the value read from the file. Re-run the script; do not hand-edit this section.</span></div>` +
    `${groups.join("")}</div></section>`
  );
}

// ── The fixture ────────────────────────────────────────────────────────────────

const RUN_OK = "3f2a1c4d-0b6e-4a51-9f2d-c0ffee000001";
const RUN_FAIL = "3f2a1c4d-0b6e-4a51-9f2d-c0ffee000002";

/** A small SVG stand-in for a photograph: deterministic bytes, and it reads as a photo. */
const PHOTO = Buffer.from(
  `<svg xmlns="http://www.w3.org/2000/svg" width="480" height="320">` +
    `<defs><linearGradient id="s" x1="0" y1="0" x2="0" y2="1">` +
    `<stop offset="0" stop-color="#2b3a67"/><stop offset="0.6" stop-color="#b5651d"/>` +
    `<stop offset="1" stop-color="#f4a261"/></linearGradient></defs>` +
    `<rect width="480" height="320" fill="url(#s)"/>` +
    `<circle cx="360" cy="120" r="34" fill="#ffd6a5"/>` +
    `<path d="M0 250 L120 180 L240 240 L360 170 L480 230 L480 320 L0 320 Z" fill="#1d2b3a"/>` +
    `</svg>`,
).toString("base64");

const FIXTURE = {
  ws: {
    // The transcript the states half needs: two Telegram sends (one delivered, one not),
    // two remote-pi dispatches (one still running, one failed) and an agent message
    // carrying a photograph. Newest first, the way the command paginates.
    conversation_messages_list: {
      messages: [
        {
          id: "cat-img",
          message_type: "assistant_message",
          date: "2026-09-28T15:20:00Z",
          content: [
            { type: "text", text: "The miradouro at sunset, from the walk you asked for:" },
            {
              type: "image",
              source: { type: "base64", media_type: "image/svg+xml", data: PHOTO },
            },
          ],
        },
        {
          id: "cat-pi-run",
          message_type: "tool_return_message",
          date: "2026-09-28T15:19:50Z",
          tool_call_id: "call-pi-run",
          status: "success",
          tool_return: `Started remote-pi run ${RUN_OK} session sess-01 on studio`,
        },
        {
          id: "cat-pi-run-call",
          message_type: "tool_call_message",
          date: "2026-09-28T15:19:40Z",
          tool_call: {
            name: "pi_run",
            tool_call_id: "call-pi-run",
            arguments: JSON.stringify({
              prompt: "Add the sunset stop to day 2 and redraw the map",
            }),
          },
        },
        {
          id: "cat-pi-fail",
          message_type: "tool_return_message",
          date: "2026-09-28T15:12:00Z",
          tool_call_id: "call-pi-fail",
          status: "error",
          tool_return: `Started remote-pi run ${RUN_FAIL}`,
        },
        {
          id: "cat-pi-fail-call",
          message_type: "tool_call_message",
          date: "2026-09-28T15:11:30Z",
          tool_call: {
            name: "pi_run",
            tool_call_id: "call-pi-fail",
            arguments: JSON.stringify({ prompt: "Rebuild the route map with the ferry leg" }),
          },
        },
        {
          id: "cat-send-bad",
          message_type: "tool_return_message",
          date: "2026-09-28T15:08:20Z",
          tool_call_id: "call-send-bad",
          status: "error",
          tool_return: "Error: the bot is blocked by the user",
        },
        {
          id: "cat-send-bad-call",
          message_type: "tool_call_message",
          date: "2026-09-28T15:08:10Z",
          tool_call: {
            name: "MessageChannel",
            tool_call_id: "call-send-bad",
            arguments: JSON.stringify({
              channel: "telegram",
              action: "send",
              message: "Tomorrow: trams 28 and 12, closed for maintenance.",
            }),
          },
        },
        {
          id: "cat-send-ok",
          message_type: "tool_return_message",
          date: "2026-09-28T15:06:20Z",
          tool_call_id: "call-send-ok",
          status: "success",
          tool_return: "Message sent to telegram (message_id: 4172)",
        },
        {
          id: "cat-send-ok-call",
          message_type: "tool_call_message",
          date: "2026-09-28T15:06:10Z",
          tool_call: {
            name: "MessageChannel",
            tool_call_id: "call-send-ok",
            arguments: JSON.stringify({
              channel: "telegram",
              action: "send",
              message: "Day 1 is set: Alfama in the morning, dinner in Graça at 20:30.",
            }),
          },
        },
        {
          id: "cat-user",
          message_type: "user_message",
          date: "2026-09-28T15:05:00Z",
          content:
            "Send the plan to Telegram, and have the studio machine redraw the map with the sunset stop.",
        },
      ],
    },
    // The gauge needs a context window to measure against; the conversation carries its own.
    conversation_retrieve: {
      conversation: {
        id: "conv-01",
        model: "llama/qwen3-32b",
        context_window_limit: 131072,
      },
    },
    // The memory tree the pane renders. One entry here carries no `size` — upstream always
    // sends one, so that is the shape only a test can reach; see the specimen's note.
    list_memory: {
      memfs_enabled: true,
      entries: [
        {
          relative_path: "system/persona.md",
          is_system: true,
          description: "Who I am and how I work",
          size: 900,
          content: "# Persona\n\nI plan carefully and write short.\n",
          references: ["system/human.md"],
        },
        {
          relative_path: "projects/lisbon-trip.md",
          is_system: false,
          description: "Dates, budget and bookings for October",
          size: 2100,
          content: "# Lisbon, October\n\nThree days, one day trip.\n",
          references: ["preferences/food.md"],
        },
        {
          relative_path: "preferences/food.md",
          is_system: false,
          description: "Markets, seafood, no early dinners",
          content: "# Food\n\nMarkets over restaurants.\n",
          references: [],
        },
        {
          relative_path: "projects/transit-notes.md",
          is_system: false,
          description: "Trams, the Sintra line, what to book ahead",
          size: 780,
          content: "# Transit\n\nThe Sintra line fills by 09:30.\n",
          references: [],
        },
      ],
    },
  },
  http: {
    // The Telegram specimen's one non-deterministic line: a pending pairing prints how long
    // its code has left, which the built-in fixture stamps off the *server's* clock while
    // every captured page runs a frozen one. So the override restamps it against `NOW`; the
    // route's account and chats stay the built-in fixture's, because `--fixture` merges one
    // level deep.
    "/api/channels/telegram": {
      pending: [
        {
          code: "K7M2QP",
          senderId: "9912004",
          senderName: "Ana",
          chatId: "9912004",
          expiresAt: "2026-09-28T15:25:00Z",
        },
      ],
    },
    // Same restamp for the WhatsApp specimen's waiting pairing; its account, its link
    // line and its one routed chat stay the built-in fixture's.
    "/api/channels/whatsapp": {
      pending: [
        {
          code: "T4W8RB",
          senderId: "15550199@s.whatsapp.net",
          senderName: "Ana",
          chatId: "15550199@s.whatsapp.net",
          expiresAt: "2026-09-28T15:25:00Z",
        },
      ],
    },
    // The two runs the transcript started, answering their own status poll. Every field
    // `PiRunFacts` requires is here on purpose: the card reads them all, and a run whose
    // status arrives half-shaped is a blank transcript, not a quiet card.
    [`/api/pi/runs/${RUN_OK}/status`]: {
      status: {
        runId: RUN_OK,
        state: "running",
        exitCode: null,
        error: null,
        session: "sess-01",
        prompt: "Pull the Sintra train times and save them to the trip note",
        target: "studio",
        startedAt: "2026-09-28T14:58:10Z",
        endedAt: null,
        eventCount: 42,
        bytesCaptured: 18_432,
        lastEventAt: "2026-09-28T15:00:02Z",
        quietSeconds: 4,
        nowTool: "web_fetch",
        nowInput: "https://www.cp.pt/passageiros/trens",
        lastSaid: "The 09:30 from Rossio has seats; the 10:00 is full.",
        model: "gpt-5-codex",
      },
    },
    [`/api/pi/runs/${RUN_FAIL}/status`]: {
      status: {
        runId: RUN_FAIL,
        state: "failed",
        exitCode: 1,
        error: "ssh: Could not resolve hostname studio",
        session: null,
        prompt: "Rebase the branch and force-push",
        target: "studio",
        startedAt: "2026-09-28T14:40:00Z",
        endedAt: "2026-09-28T14:40:06Z",
        eventCount: 3,
        bytesCaptured: 512,
        lastEventAt: "2026-09-28T14:40:06Z",
        quietSeconds: 1_194,
      },
    },
    // Wrapped, because the client reads `.files` off the body: hand it a bare array and
    // the run card's artifact list is `undefined`, which blanks the whole transcript.
    [`/api/pi/runs/${RUN_OK}/files`]: { files: [{ name: "sintra-trains.md", size: 1_024 }] },
    [`/api/pi/runs/${RUN_FAIL}/files`]: { files: [] },
    "/api/context-size": {
      context: 262144,
      compactAt: 225280,
      window: 262144,
      typed: { agent: null, conversation: null },
      typedScope: null,
      automatic: null,
      conversationOwnsWindow: true,
      mismatch: null,
    },
  },
};

/** Start `scripts/screenshots.ts` in serve mode and wait for it to name its port. */
async function startFixture(fixtureFile: string): Promise<{ origin: string; stop: () => void }> {
  const child = Bun.spawn(
    ["bun", "scripts/screenshots.ts", "--serve", "--fixture", fixtureFile, SCRATCH],
    { cwd: ROOT, stdout: "pipe", stderr: "pipe" },
  );
  const read = async (): Promise<string> => {
    const reader = child.stdout.getReader();
    const decoder = new TextDecoder();
    let text = "";
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      text += decoder.decode(value, { stream: true });
      const line = text.split("\n").find((l) => l.startsWith("fixture: "));
      if (line) {
        reader.releaseLock();
        return line.slice("fixture: ".length).trim();
      }
    }
    throw new Error("the fixture server said nothing on stdout");
  };
  const origin = await Promise.race([
    read(),
    new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error("the fixture server did not come up within 30s")), 30_000),
    ),
  ]);
  return { origin, stop: () => child.kill() };
}

// ── Capturing ──────────────────────────────────────────────────────────────────

async function newPage(browser: Browser): Promise<Page> {
  const page = await browser.newPage({
    viewport: browser === desktop ? DESKTOP : PHONE,
  });
  await page.clock.install({ time: NOW });
  return page;
}

let desktop!: Browser;
let phone!: Browser;
const browserFor = new WeakMap<Page, "desktop" | "phone">();

/** Load the app with the frozen clock advanced far enough for the view to settle. */
async function openApp(page: Page, origin: string, path = "/"): Promise<void> {
  await page.goto(`${origin}${path}`, { waitUntil: "domcontentloaded" });
  await page.clock.runFor(1000);
  await page.waitForSelector(".app", { timeout: 20_000 });
  await page.clock.runFor(3_000);
}

async function outerHtml(page: Page, selector: string, nth = 0): Promise<string> {
  const found = page.locator(selector).nth(nth);
  await found.waitFor({ state: "attached", timeout: 20_000 });
  const markup = await found.evaluate((el) => el.outerHTML);
  return staticMarkup(markup);
}

/**
 * A captured node with classes added — the honest half of a state that cannot be driven.
 *
 * The markup is still the live DOM's; only the class list changes, which is what a
 * `.streaming` or `.mode-strict` specimen actually is. Every caller says so in its caption.
 */
async function cloneWith(page: Page, selector: string, classes: string, nth = 0): Promise<string> {
  const found = page.locator(selector).nth(nth);
  await found.waitFor({ state: "attached", timeout: 20_000 });
  const markup = await found.evaluate((el, extra) => {
    const clone = el.cloneNode(true) as HTMLElement;
    clone.classList.add(...extra.split(" "));
    return clone.outerHTML;
  }, classes);
  return staticMarkup(markup);
}

function staticMarkup(markup: string): string {
  return (
    markup
      .replace(/<script\b[\s\S]*?<\/script>/gi, "")
      // The app's placeholder alt ("Image 1") says nothing in a page where the picture is the
      // specimen's whole subject, and the catalog is linted like the app is. The caption names
      // the same thing this fixture picture is.
      .replaceAll('alt="Image 1"', 'alt="The miradouro at sunset"')
      .trim()
  );
}

/** Collapse a run of whitespace the way the hand-written half is written: one line each. */
function compact(markup: string): string {
  return markup.replace(/\n\s+/g, " ").trim();
}

interface Specimen {
  title: string;
  /** What the caption's `from` comment names — a real file, checked by the test. */
  from: string;
  note: string;
  wide?: boolean;
  narrow?: boolean;
  run: (page: Page) => Promise<string>;
}

/**
 * The generated sections, one per part. More than one because a section taller than
 * `RENDER_CEILING` cannot be rendered by any mockup tool in this repo, and one Settings
 * section more than fits under it — the ceiling is a real split, asserted at write time.
 */
type Part = "transcript" | "panes" | "settings" | "channels" | "touch";

interface Scene {
  id: string;
  part: Part;
  kind: "desktop" | "phone";
  prepare: (page: Page, origin: string) => Promise<void>;
  specimens: Specimen[];
}

/** The Agent tab opened on one of its own sections. */
async function agentSection(page: Page, origin: string, section: string): Promise<void> {
  await openApp(page, origin);
  await openPane(page, "Agent");
  await page.locator(`.section-tabs button:text-is("${section}")`).click();
  await page.clock.runFor(1_500);
  await page.waitForSelector(".section-tabs", { timeout: 15_000 });
}

/** Settings opened on one section, through the deep link the app already has. */
async function settingsSection(page: Page, origin: string, section: string): Promise<void> {
  await page.goto(`${origin}?settings=${section}`, { waitUntil: "domcontentloaded" });
  await page.clock.runFor(1_000);
  await page.waitForSelector(".settings-pane", { timeout: 20_000 });
  await page.clock.runFor(2_000);
}

const scenes: Scene[] = [
  {
    id: "chat",
    part: "transcript",
    kind: "desktop",
    prepare: async (page, origin) => {
      await openApp(page, origin);
      await page.waitForSelector(".messages .entry", { timeout: 20_000 });
    },
    specimens: [
      {
        title: "Remote Pi runs: one working, one failed",
        from: "web/src/components/PiRunCard.tsx",
        note:
          "the status each card polls is answered by the fixture, so the working card shows its state tag, " +
          "what it is doing right now, the last thing it said and the file it pulled back; the failed one " +
          "shows the error line and no artifacts. Progress *frames* are pushed on the socket and no static " +
          "fixture holds them, so the elapsed clock on the foot reads what the frozen page clock says.",
        wide: true,
        run: async (page) =>
          [await outerHtml(page, ".pi-card", 0), await outerHtml(page, ".pi-card", 1)].join(""),
      },
      {
        title: "A message the agent sent on Telegram",
        from: "web/src/components/ChannelSendCard.tsx",
        note: "promoted out of the run because a message you came to read cannot hide behind a fold",
        wide: true,
        run: (page) => outerHtml(page, ".entry.channel-send", 0),
      },
      {
        title: "The same send that did not arrive",
        from: "web/src/components/ChannelSendCard.tsx",
        note: "the return came back an error, so the card says so instead of claiming delivery",
        wide: true,
        run: (page) => outerHtml(page, ".entry.channel-send", 1),
      },
      {
        title: "A photograph in a message",
        from: "web/src/components/ImageStrip.tsx",
        note: "the preview strip; the full file is on disk and named in the tool's own sentence",
        run: (page) => outerHtml(page, ".msg-images", 0),
      },
      {
        title: "The same photograph opened full size",
        from: "web/src/components/ImageLightbox.tsx",
        note: "driven by clicking the strip: `--on-image` and `--on-image-bg` are what make the ✕ readable on an unknown picture",
        wide: true,
        run: async (page) => {
          await page.locator(".msg-images img").first().click();
          await page.waitForSelector(".lightbox", { timeout: 10_000 });
          const markup = await outerHtml(page, ".lightbox");
          // Close it again: its scrim covers the page, and every later click in this
          // scene would land on it.
          await page.keyboard.press("Escape");
          await page.waitForSelector(".lightbox", { state: "detached", timeout: 10_000 });
          return markup;
        },
      },
      {
        title: "The context gauge",
        from: "web/src/components/ContextGauge.tsx",
        note: "in the header band: how full the room is before this conversation compacts",
        run: (page) => outerHtml(page, ".ctx-gauge"),
      },
      {
        title: "The gauge at 80% and over budget",
        from: "web/src/components/ContextGauge.tsx",
        note: "the captured gauge with `.warn` / `.over` added — those need a live turn's usage, which a fixture has none of",
        run: async (page) =>
          [
            `<div class="ds-row">${await cloneWith(page, ".ctx-gauge", "warn")}`,
            (await cloneWith(page, ".ctx-gauge", "over")) + "</div>",
          ].join(""),
      },
      {
        title: "The gauge's sheet",
        from: "web/src/components/ContextGauge.tsx",
        note: "driven by clicking the gauge: the last turn's cost, the number that decides when it compacts, and the editor for it",
        wide: true,
        run: async (page) => {
          await page.locator(".ctx-gauge").first().click();
          await page.waitForSelector(".ctx-big", { timeout: 10_000 });
          await page.clock.runFor(500);
          const sheet = await outerHtml(page, ".sheet-panel");
          // Back to the transcript: a later specimen needs the composer under it.
          await page.keyboard.press("Escape");
          await page.waitForSelector(".ctx-big", { state: "detached", timeout: 10_000 });
          return sheet;
        },
      },
      {
        title: "An answer still arriving",
        from: "web/src/components/MessageList.tsx",
        note: "the captured assistant row with `.streaming` added — the state exists only while the socket is delivering",
        run: (page) => cloneWith(page, ".bubble.assistant", "streaming"),
      },
      {
        title: "The agent thinking",
        from: "web/src/components/MessageList.tsx",
        note: "the captured assistant bubble with `.thinking` added",
        run: (page) => cloneWith(page, ".bubble.assistant", "thinking"),
      },
      {
        title: "A message that never got delivered",
        from: "web/src/components/MessageList.tsx",
        note: "the captured user row with `.undelivered .failed` added — history has no undelivered messages, only the live turn does",
        run: (page) => cloneWith(page, ".entry.user", "undelivered failed"),
      },
      {
        title: "The permission mode, four ways",
        from: "web/src/components/Composer.tsx",
        note: "one captured control with each `.mode-*` added: the colour is the whole message, ordered by how much the agent may do",
        run: (page) =>
          Promise.all(
            ["unrestricted", "acceptEdits", "standard", "strict"].map((mode) =>
              cloneWith(page, 'button[aria-label^="Permission mode"]', `flat mode-${mode}`),
            ),
          ).then((all) => `<div class="ds-row">${all.join("")}</div>`),
      },
    ],
  },
  {
    id: "queue",
    part: "transcript",
    kind: "desktop",
    // The queue strip only exists while a turn is running, so the node cloned here is the
    // hand-written specimen below the markers — still markup, still only a class added.
    prepare: async (page) => {
      await page.goto(`file://${CATALOG}`, { waitUntil: "domcontentloaded" });
    },
    specimens: [
      {
        title: "A paused queue",
        from: "web/src/App.tsx",
        note: "the catalog's own queue chips with `.paused` added — a paused queue is a live-run state no fixture can hold",
        run: (page) => cloneWith(page, ".queued:not(.steer-pill)", "paused"),
      },
    ],
  },
  {
    id: "memory",
    part: "panes",
    kind: "desktop",
    prepare: (page, origin) => agentSection(page, origin, "Memory"),
    specimens: [
      {
        title: "The Memory pane: folders, counts, and the file sizes inside them",
        from: "web/src/tabs/MemoryTab.tsx",
        note:
          "the tree the agent's own memory builds, opened with the pane's own “Expand all”: a folder " +
          "carries the count of what is inside it, a file carries its size. A file whose frame carries " +
          "no `size` at all renders no size rather than `NaNk` — upstream always sends one, so that " +
          "shape is proved by a test (`MemoryTab.dom.test.tsx`), not by this picture.",
        wide: true,
        run: async (page) => {
          await page.getByRole("button", { name: "Expand all" }).click();
          await page.clock.runFor(500);
          return outerHtml(page, ".pane");
        },
      },
    ],
  },
  {
    id: "skills",
    part: "panes",
    kind: "desktop",
    prepare: (page, origin) => agentSection(page, origin, "Skills"),
    specimens: [
      {
        title: "Skills, grouped by where they came from",
        from: "web/src/components/SkillsSections.tsx",
        note: "project · agent · global · bundled — the group head says which, and the hint says what writing there would mean",
        wide: true,
        run: (page) => outerHtml(page, ".pane"),
      },
    ],
  },
  ...["pi", "claude", "telegram", "slack", "whatsapp", "images", "about"].map((section): Scene => {
    // The three channel panes are their own section: each is a whole settings pane, and
    // all three together stand over the render ceiling `RENDER_CEILING` refuses.
    const part: Part = ["telegram", "slack", "whatsapp"].includes(section)
      ? "channels"
      : "settings";
    // Title, caption, and (optionally) the component whose markup the capture is; a
    // section that does not name one is the tab's own body.
    const titles: Record<string, [string, string, string?]> = {
      pi: ["Settings: Remote Pi", "the host, the key, and what an agent may hand off there"],
      claude: [
        "Settings: Claude Code workers",
        "the worker's endpoint and model, and what is stored for it",
      ],
      telegram: [
        "Settings: Telegram",
        "a running bot with a pairing still waiting for its code, and two chats bound — one a topic " +
          "of a group, so its row names the topic Remove unbinds alone",
        "web/src/components/TelegramSection.tsx",
      ],
      slack: [
        "Settings: Slack",
        "the two token tails, the agent this app speaks for, the member list `open` hides, and two " +
          "chats — one a thread, which is a row of its own because upstream gives it its own conversation",
        "web/src/components/SlackSection.tsx",
      ],
      whatsapp: [
        "Settings: WhatsApp",
        "a device linked on this machine in Message Yourself mode — and a linked account shows " +
          "no QR section at all, because the status line already says who is linked and the pane " +
          "only ever reads files back; one pairing still waits for its code, and the one routed " +
          "chat is the operator’s own",
        "web/src/components/WhatsAppSection.tsx",
      ],
      images: ["Settings: Image generation", "the drawing endpoint, its status, and a test draw"],
      about: ["Settings: About", "the version, the components' versions, and an update waiting"],
    };
    return {
      id: `settings-${section}`,
      part,
      kind: "desktop",
      prepare: (page, origin) => settingsSection(page, origin, section),
      specimens: [
        {
          title: titles[section]![0],
          from: titles[section]![2] ?? `web/src/tabs/SettingsTab.tsx`,
          note: `${titles[section]![1]} — captured from the fixture through \`?settings=${section}\``,
          wide: true,
          run: (page) => outerHtml(page, ".settings-pane"),
        },
      ],
    };
  }),
  {
    id: "touch",
    part: "touch",
    kind: "phone",
    prepare: async (page, origin) => {
      await openApp(page, origin);
      await page.waitForSelector(".bottombar", { timeout: 20_000 });
    },
    specimens: [
      {
        title: "The composer at touch density",
        from: "web/src/components/Composer.tsx",
        note: "captured at 390 with a coarse pointer: `--control-h` 40px and `--control-font` 16px are what a static page cannot show",
        narrow: true,
        wide: true,
        run: (page) => outerHtml(page, "form.composer"),
      },
      {
        title: "A bottom sheet at touch density",
        from: "web/src/components/Sheet.tsx",
        note: "the model picker, opened at 390 with a coarse pointer — a sheet is a bottom sheet here, not a centred panel",
        wide: true,
        narrow: true,
        run: async (page) => {
          await page.locator("button.model-btn").first().click();
          await page.waitForSelector(".sheet-panel", { timeout: 10_000 });
          return outerHtml(page, ".sheet");
        },
      },
      {
        title: "The phone bar",
        from: "web/src/App.tsx",
        note: "the four panes and the Settings door, at `--bar-h` over the safe area",
        narrow: true,
        run: (page) => outerHtml(page, ".bottombar"),
      },
    ],
  },
];

// ── Assembling ─────────────────────────────────────────────────────────────────

function figure(specimen: Specimen, markup: string): string {
  const classes = ["ds-spec", specimen.wide ? "ds-wide" : "", specimen.narrow ? "ds-narrow" : ""]
    .filter(Boolean)
    .join(" ");
  return (
    `<figure class="${classes}"><figcaption><strong>${esc(specimen.title)}</strong> ` +
    `<span class="muted small">${esc(specimen.from)}</span><br>` +
    `<span class="muted small">${esc(specimen.note)}</span></figcaption>` +
    `<!-- from ${specimen.from} -->\n` +
    `<div class="ds-frame">${compact(markup)}</div></figure>`
  );
}

const PART_TITLE: Record<Part, [string, string]> = {
  transcript: [
    "States in the transcript",
    "the cards and states a conversation only shows while it is running",
  ],
  panes: ["The agent's own panes", "the Memory and Skills panes no README image opens"],
  settings: [
    "The Settings sections",
    "the sections a compose token gates plus the ones with a state to show, each captured through its own deep link",
  ],
  channels: [
    "The channel panes",
    "one pane per channel token, each captured through its own deep link — the rows the rail " +
      "groups under its Channels heading, and the states only a real account can show",
  ],
  touch: [
    "The touch half",
    "captured at 390 with a coarse pointer, which is the only way `--control-h`, `--control-font` " +
      "and the bottom sheet appear at their phone values",
  ],
};

function statesSectionHtml(part: Part, captured: Map<string, string>): string {
  const [title, hint] = PART_TITLE[part];
  const figures: string[] = [];
  for (const scene of scenes.filter((s) => s.part === part)) {
    for (const specimen of scene.specimens) {
      const markup = captured.get(specimen.title);
      if (markup === undefined) continue;
      figures.push(figure(specimen, markup));
    }
  }
  return (
    `<section id="states-${part}"><h2>${title}</h2><div class="ds-grid">` +
    `<div class="ds-box ds-wide"><span class="muted small">${hint}. Written by ` +
    `scripts/design-catalog.ts. Each specimen is the fixture app's own markup, captured by ` +
    `driving it to that state; where a state cannot be reached without a live turn, the caption ` +
    `says which class was added to a captured node. Nothing here was typed out of the ` +
    `stylesheet.</span></div>${figures.join("")}</div></section>`
  );
}

function splice(current: string, generated: string): string {
  const start = current.indexOf(START);
  const end = current.indexOf(END);
  if (start < 0 || end < 0 || end < start) {
    throw new Error(
      `${CATALOG} has no ${START} / ${END} pair. The markers say which half the generator owns; ` +
        "add them around the generated region rather than regenerating the whole page.",
    );
  }
  const head = current.slice(0, start + START.length);
  const tail = current.slice(end);
  return `${head}\n${generated}\n${tail}`;
}

/** Every section's height at 390 with a coarse pointer, in the browser that already runs. */
async function measure(html: string): Promise<{ id: string; height: number }[]> {
  mkdirSync(SCRATCH, { recursive: true });
  const file = join(SCRATCH, "measure.html");
  const absolute = html.replace(
    /<link rel="stylesheet" href="\.\.\/src\/styles\.css">/,
    `<link rel="stylesheet" href="file://${STYLES}">`,
  );
  writeFileSync(file, absolute);
  const browser = await chromium.launch({
    ...(chromiumExecutable() ? { executablePath: chromiumExecutable() } : {}),
    args: [
      "--no-sandbox",
      "--blink-settings=primaryPointerType=2,availablePointerTypes=2,primaryHoverType=1,availableHoverTypes=1",
    ],
  });
  try {
    const page = await browser.newPage({ viewport: PHONE });
    await page.goto(`file://${file}`, { waitUntil: "load" });
    return await page.evaluate(() =>
      [...document.querySelectorAll("main.ds > section")].map((section) => ({
        id: `#${section.id}`,
        height: Math.ceil(section.getBoundingClientRect().height),
      })),
    );
  } finally {
    await browser.close();
  }
}

// ── Running ────────────────────────────────────────────────────────────────────

mkdirSync(SCRATCH, { recursive: true });
const fixtureFile = join(SCRATCH, "fixture.json");
writeFileSync(fixtureFile, JSON.stringify(FIXTURE, null, 2));

const tokens = parseTokens(readFileSync(TOKENS, "utf8"));
const launchArgs = (touch: string) => ["--no-sandbox", `--blink-settings=${touch}`];
desktop = await chromium.launch({
  ...(chromiumExecutable() ? { executablePath: chromiumExecutable() } : {}),
  args: launchArgs(
    "primaryPointerType=4,availablePointerTypes=4,primaryHoverType=2,availableHoverTypes=2",
  ),
});
phone = await chromium.launch({
  ...(chromiumExecutable() ? { executablePath: chromiumExecutable() } : {}),
  args: launchArgs(
    "primaryPointerType=2,availablePointerTypes=2,primaryHoverType=1,availableHoverTypes=1",
  ),
});

const { origin, stop } = await startFixture(fixtureFile);
console.log(`fixture: ${origin}`);
const captured = new Map<string, string>();

try {
  for (const scene of scenes) {
    const page = scene.kind === "desktop" ? await newPage(desktop) : await newPage(phone);
    browserFor.set(page, scene.kind);
    try {
      await scene.prepare(page, origin);
      for (const specimen of scene.specimens) {
        const markup = pinElapsed(await specimen.run(page));
        captured.set(specimen.title, markup);
        console.log(`  ✓ ${specimen.title}`);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message.split("\n")[0] : String(error);
      throw new Error(`scene "${scene.id}" failed: ${message}`);
    } finally {
      await page.close();
    }
  }
} finally {
  stop();
  await desktop.close();
  await phone.close();
}

const generated =
  `${tokensSectionHtml(tokens)}\n${statesSectionHtml("transcript", captured)}` +
  `\n${statesSectionHtml("panes", captured)}\n${statesSectionHtml("settings", captured)}` +
  `\n${statesSectionHtml("channels", captured)}\n${statesSectionHtml("touch", captured)}`;
const document_ = splice(readFileSync(CATALOG, "utf8"), generated);
const heights = await measure(document_);
const over = heights.filter((h) => h.height > RENDER_CEILING);
for (const h of heights) console.log(`  ${h.id} ${h.height}px`);
if (over.length > 0) {
  console.error(
    `\n✗ ${over.map((h) => `${h.id} is ${h.height}px`).join(", ")} — over the ${RENDER_CEILING}px ` +
      "every mockup renderer in this repo refuses. Split the section (or trim a specimen) ` " +
      "rather than shipping a section nobody can render.",
  );
  process.exit(1);
}
if (!process.env.DS_KEEP_FIXTURE) rmSync(SCRATCH, { recursive: true, force: true });
if (DRY) {
  console.log(`\n--dry: ${generated.length} bytes of generated markup, nothing written.`);
  process.exit(0);
}
writeFileSync(CATALOG, document_);
console.log(
  `\n✓ ${CATALOG}: ${tokens.length} tokens, ${captured.size} captured specimens, ` +
    `${generated.length} bytes between the markers.`,
);
