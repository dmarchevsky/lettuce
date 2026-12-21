/**
 * What the dev harness scripts share: where to find a browser, how to sign in,
 * which build a stack actually serves, and how to move around the app.
 *
 * Everything here exists because a scratch driver kept re-deriving it wrong: an
 * endpoint guessed, a form post where JSON was required, a rail button waited on
 * while it was hidden by CSS, and a whole suite scored green against a bundle that
 * predated the branch. Re-deriving those four is roughly half the time a UI flow
 * spends on tooling rather than on the change.
 *
 * One password source, not one per script — `ui-check`, `smoke` and the sign-in
 * screens all drive the same local stack, and two names meant exporting the same
 * secret twice to run one check.
 *
 * Named entry points, so a driver imports one instead of re-deriving it:
 * `devSignIn` / `signInPage` / `requireTestPassword` (sign-in), `openPane` (rail and
 * bottom-bar navigation), `captureSurface` (lift a live DOM subtree into a mockup shell,
 * built by the pure `mockupShell` + `mockupStylesHref`),
 * `servedBuild` / `assertServedBuild` / `requireServedBuild` /
 * `judgeServedVersion` (which bundle a running stack actually serves, and which build a
 * release may be held to)
 * (which bundle a running stack actually serves), `cookieJarLine`, `chromiumExecutable`
 * and `headlessRenderArgs`. `scripts/dev-login.ts` is the shell form of the first group,
 * and `ui-check --list` / `--section <name>` runs one section instead of the suite.
 *
 * A **live turn** or a raw look at the wire is `scripts/frame-tap.ts` — it signs in
 * with the helper below, opens `/ws` with that cookie, and taps every frame
 * (`openFrameTap`) or drives a prompt to settle (`driveTurn`), failing loudly with
 * the frames it saw instead of hanging.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import type { Page } from "playwright";
import { readBuildInfo, versionString } from "../bff/src/build-info.ts";

/** The checkout this script lives in — the worktree, when run from one. */
export const ROOT = new URL("..", import.meta.url).pathname;

/**
 * The **main** checkout, which is where the per-machine files live.
 *
 * `.pi/local-secrets/` (and `docker/.env`) are gitignored, so a feature worktree
 * has none of them; `git rev-parse --git-common-dir` is how a worktree finds its
 * way back. Falls back to this checkout when git says nothing useful.
 */
export function checkoutRoot(): string {
  const result = Bun.spawnSync(["git", "rev-parse", "--git-common-dir"], { cwd: ROOT });
  const out = new TextDecoder().decode(result.stdout).trim();
  if (result.exitCode !== 0 || !out) return ROOT;
  // `.git` in the main checkout, `<main>/.git/worktrees/<name>` in a worktree.
  const common = out.startsWith("/") ? out : join(ROOT, out);
  return out.endsWith(".git")
    ? common.slice(0, -".git".length).replace(/\/$/, "")
    : join(common, "../..");
}

/** A `KEY=value` line of a dotenv file (quotes stripped), or undefined. Never echoes. */
export function envFileValue(file: string, key: string): string | undefined {
  if (!existsSync(file)) return undefined;
  for (const raw of readFileSync(file, "utf-8").split("\n")) {
    const line = raw.trim();
    if (!line.startsWith(`${key}=`)) continue;
    const value = line.slice(key.length + 1).replace(/^(["'])(.*)\1$/, "$2");
    if (value) return value;
  }
  return undefined;
}

/**
 * The one standard password of every review instance (dev-flow `devInstance =
 * per-flow`): `LETTUCE_TEST_PASSWORD` from the environment, else the line in
 * this checkout's `docker/.env`, else the main checkout's. Undefined when none.
 */
export function reviewPassword(): string | undefined {
  const key = "LETTUCE_TEST_PASSWORD";
  return (
    process.env[key] ||
    envFileValue(join(ROOT, "docker", ".env"), key) ||
    envFileValue(join(checkoutRoot(), "docker", ".env"), key)
  );
}

/**
 * The password a check signs in with: the standard review password (environment
 * or `docker/.env` — flows check their own review instance), else the gitignored
 * local file a developer keeps the machine's own stack's password in. To check
 * the machine's own stack (8090) at release, export LETTUCE_TEST_PASSWORD from
 * that file first.
 *
 * Three flows hand-rolled this sign-in, guessed the endpoint and the content
 * type, and one printed the password into its own transcript while looking for
 * it. Nothing here ever echoes a value — the error names where to put one, never
 * what was read.
 */
export const TEST_PASSWORD = process.env.LETTUCE_TEST_PASSWORD;

export function requireTestPassword(what: string): string {
  const review = reviewPassword();
  if (review) return review;
  const file = join(checkoutRoot(), ".pi", "local-secrets", "test-password.md");
  if (existsSync(file)) {
    const line = readFileSync(file, "utf-8")
      .split("\n")
      .map((s) => s.trim())
      .find((s) => s !== "" && !s.startsWith("#"));
    if (line) return line;
  }
  throw new Error(
    `This stack signs in with a password and ${what} has none. Set LETTUCE_TEST_PASSWORD ` +
      `(the main checkout's docker/.env holds the review instances' one), or put the password on its own ` +
      `line in ${file} (gitignored).`,
  );
}

/**
 * The session cookie for a stack, by whatever method it signs in with — no
 * browser involved.
 *
 * `/auth/login` is both the form and the endpoint, and it refuses a form post:
 * the body must be JSON `{"password": …}`. Under `SIGNIN=none` the same URL
 * mints a cookie with no body at all.
 */
export async function devSignIn(origin: string): Promise<string> {
  const status = await fetch(`${origin}/api/status`, { signal: AbortSignal.timeout(5000) })
    .then((r) => (r.ok ? r.json() : {}))
    .catch(() => ({}) as Record<string, unknown>);
  const password = (status as { signin?: string }).signin === "password";
  const response = await fetch(`${origin}/auth/login`, {
    method: "POST",
    headers: password ? { "content-type": "application/json" } : undefined,
    body: password
      ? JSON.stringify({ password: requireTestPassword("the dev-login helper") })
      : undefined,
    redirect: "manual",
  });
  const cookie = response.headers.get("set-cookie");
  if (!cookie) {
    throw new Error(`${origin}/auth/login gave no session cookie (HTTP ${response.status}).`);
  }
  return cookie.split(";")[0] as string;
}

/**
 * A Bun WebSocket carrying the session cookie, from driver code.
 *
 * Bun's global accepts an options bag (`{ headers }`); the lib.dom `WebSocket`
 * the typechecker sees in these scripts accepts only protocols — the drivers are
 * one program that needs `document` for their `page.evaluate` bodies, so lib.dom
 * wins the global and Bun's own `WebSocketInit` is unreachable. Naming the real
 * constructor once here beats a cast at every call site (and a `as any`, which is
 * what it was). At runtime under `bun` the global really is Bun's.
 */
export function openDevSocket(url: string | URL, cookie: string): WebSocket {
  // SAFETY: under `bun` the global WebSocket is Bun's and does take an options bag.
  const BunWebSocket = WebSocket as unknown as new (
    url: string | URL,
    init?: { headers?: Record<string, string>; protocols?: string | string[] },
  ) => WebSocket;
  return new BunWebSocket(url, { headers: { cookie } });
}

/**
 * Land a page on the app with a session, by whatever method this stack signed in
 * with. A password field on the page is how `SIGNIN=password` shows up here.
 */
export async function signInPage(page: Page, origin: string): Promise<void> {
  await page.goto(origin, { waitUntil: "networkidle" });
  if (await page.locator('input[type="password"]').first().count()) {
    const password = requireTestPassword("the browser sign-in");
    await page.locator('input[type="password"]').first().fill(password);
    await page.getByRole("button", { name: /sign in/i }).click();
    // The success path is a reload of the whole app, so wait for the app itself
    // rather than for the load event, which fires on the sign-in page.
    await page.waitForSelector(".app", { timeout: 20_000 });
  }
}

/**
 * Press a pane's door on whichever nav surface this viewport shows.
 *
 * Both the rail and the phone's bottom bar stay mounted at every width and CSS
 * picks one, so existence proves nothing — and the desktop rail's buttons carry
 * no title or aria-label to aim at, only text. A scratch driver that re-derived
 * this lost three Playwright timeouts waiting on a hidden button.
 */
export async function openPane(page: Page, name: string): Promise<void> {
  const rail = page.locator(`.rail button.rail-item:text-is("${name}")`);
  if ((await rail.count()) > 0 && (await rail.first().isVisible())) {
    await rail.first().click();
    return;
  }
  // `has-text`, not `text-is`: a slot carrying a running count reads as "Runs2", and
  // the pane is the same pane with or without one.
  const bar = page.locator(`.bottombar > button:has-text("${name}")`);
  if ((await bar.count()) === 0 || !(await bar.first().isVisible())) {
    throw new Error(`no "${name}" slot on the phone bar`);
  }
  await bar.first().click();
  // On a phone, arriving on Chat also opens the conversation list — the bar's Chat
  // press IS the list's way in — so asking for the pane is only half the ask. A
  // test that wants the list asserts on it itself; every other test wants the pane
  // under it.
  if ((await page.locator(".switcher").count()) > 0) {
    await page.keyboard.press("Escape");
    // Wait for it to be gone AND for its way out of the history to land: the entry
    // retires asynchronously, and a test that reads history.state too early sees a
    // stale overlay entry it did not create.
    await page.waitForSelector(".switcher", { state: "detached", timeout: 5_000 });
    await page.waitForTimeout(500);
  }
}

/** What `captureSurface` lifted off the live page. */
export interface CapturedSurface {
  /** The full mockup-shell document — write it out or use it as-is. */
  html: string;
  /** The viewport the page was at when the markup was lifted. */
  width: number;
  height: number;
}

/**
 * Escape text destined for an HTML attribute or a `<title>`.
 *
 * Capture markup is untrusted in the boring but real sense: a page's `class`
 * attribute and a document title are strings the app built, and an injected `"`
 * ends the attribute and starts a tag. The captured subtree is left alone (it is
 * already markup); only what this shell interpolates is escaped.
 */
function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** The pieces `mockupShell` assembles; every one already read off the live page. */
export interface MockupShellParts {
  /** The captured subtree, trusted markup (scripts stripped by the caller). */
  markup: string;
  /** `document.documentElement.className`, verbatim — escaped on the way in. */
  htmlClass?: string;
  /** `document.body.className`, verbatim — escaped on the way in. */
  bodyClass?: string;
  /** Where the stylesheet lives, relative to wherever this mock will be written. */
  stylesHref: string;
  title?: string;
  /** What to name in the header comment (the page the markup came from). */
  source?: string;
  width?: number;
  height?: number;
}

/**
 * The mockup document around captured markup — pure, so its escaping is testable.
 *
 * Split out of `captureSurface` because everything interesting about the shell is
 * string work: the header that tells the next person the markup is real, the
 * stylesheet link that keeps it styled, and the two class attributes that used to
 * be interpolated raw.
 */
export function mockupShell(parts: MockupShellParts): string {
  const size = parts.width && parts.height ? ` at ${parts.width}x${parts.height}` : "";
  const classAttr = (name: string, value?: string): string =>
    value ? ` ${name}="${escapeHtml(value)}"` : "";
  return [
    "<!doctype html>",
    `<!-- captured from ${escapeHtml(parts.source ?? "(unknown source)")}${size} by captureSurface();`,
    "     markup is the live DOM, the stylesheet link is the app's own — start here, do not invent. -->",
    `<html lang="en"${classAttr("class", parts.htmlClass)}>`,
    '<head><meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<title>${escapeHtml(parts.title ?? "captured surface")}</title>`,
    `<link rel="stylesheet" href="${escapeHtml(parts.stylesHref)}">`,
    "</head>",
    `<body${classAttr("class", parts.bodyClass)}>`,
    parts.markup,
    "</body>",
    "</html>",
  ].join("\n");
}

/**
 * The stylesheet link for a mock written to `outPath`, relative to it.
 *
 * `dirname(outPath)` is what makes a mock under `plan/mockups/` keep its styling;
 * with no out path the mock is assumed to land in the checkout root.
 */
export function mockupStylesHref(outPath?: string, root: string = ROOT): string {
  return relative(
    dirname(outPath ? resolve(outPath) : join(process.cwd(), "x.html")),
    join(root, "web", "src", "styles.css"),
  );
}

/**
 * Lift the real DOM subtree for `selector` into a self-contained mockup shell.
 *
 * This exists because flows hand-invented mockup markup and got the surface wrong: one
 * spent ~40 calls mocking a "Memory pane" whose markup and class names were invented,
 * twice. The live page is the only honest source of what a pane is called and contains,
 * so capture it instead of imagining it: `openPane` to the pane, then `captureSurface`
 * with a selector for its root, and start the mock from the returned markup.
 *
 * The shell links the checkout's own `web/src/styles.css` (the same fidelity trick
 * `scripts/mockup.ts` asserts on), so the captured markup keeps styling live as the
 * stylesheet moves. The subtree is captured as it stands — a pane whose layout depends
 * on its parent's flex context should be captured from that parent (e.g. `.app`), and
 * re-render at the returned width/height so media queries resolve as they were read.
 *
 * A selector matching nothing is a hard failure, naming the page it looked at: that is
 * exactly the invented-pane case, and silence here is what let flows build on markup
 * that does not exist.
 */
export async function captureSurface(
  page: Page,
  selector: string,
  opts: {
    /** Write the shell here (parent dirs created) and make the stylesheet link relative to it. */
    outPath?: string;
    /** Override the stylesheet link; default is this checkout's `web/src/styles.css`. */
    stylesHref?: string;
    title?: string;
  } = {},
): Promise<CapturedSurface> {
  const matched = await page.locator(selector).count();
  if (matched === 0) {
    throw new Error(
      `captureSurface("${selector}") matched nothing at ${page.url()}. There is no such ` +
        "surface on the live page — do not invent one. Find the real root (DevTools, or the " +
        "component that renders the pane) and capture that instead.",
    );
  }
  const [markup, htmlClass, bodyClass] = await Promise.all([
    page
      .locator(selector)
      .first()
      .evaluate((el) => el.outerHTML),
    page.evaluate(() => document.documentElement.className),
    page.evaluate(() => document.body.className),
  ]);
  const viewport = page.viewportSize() ?? { width: 1280, height: 800 };
  // A mock is a static document; a captured subtree carrying its page's scripts would
  // re-run them against markup no longer wired to anything.
  const staticMarkup = markup.replace(/<script\b[\s\S]*?<\/script>/gi, "");
  const doc = mockupShell({
    markup: staticMarkup,
    htmlClass,
    bodyClass,
    stylesHref: opts.stylesHref ?? mockupStylesHref(opts.outPath),
    title: opts.title ?? `captured ${selector}`,
    source: page.url(),
    width: viewport.width,
    height: viewport.height,
  });
  if (opts.outPath) {
    mkdirSync(dirname(opts.outPath), { recursive: true });
    writeFileSync(opts.outPath, doc);
  }
  return { html: doc, width: viewport.width, height: viewport.height };
}

/**
 * Which commit the running stack was built from, on both sides.
 *
 * `web/dist` is baked into the bff image and never mounted, so an image can be
 * arbitrarily older than the tree asking about it — and on the one-per-machine
 * stack, a parallel flow's `build:bff` can retag the image *under* a run in
 * progress. That is how a suite once scored a stale bundle as the branch and sent
 * the driver chasing its own code for fifteen minutes.
 *
 * The comparison is on the **sha**, not the whole version string: a worktree's
 * `VERSION` carries whatever tag its branch started from, so two checkouts of the
 * same commit legitimately disagree about the tag and honestly agree about the
 * code. `+unknown` means the image's builder had no git metadata to stamp, which
 * is a fact about the builder, not about the branch.
 */
export interface BuildIdentity {
  /** What the stack answers at `/versionz`, or null when it did not answer. */
  served: string | null;
  /** The sha this checkout is at, eight hex, or null when there was none. */
  expectedSha: string | null;
  /** The full string this checkout would stamp, for the message. */
  expected: string;
  ok: boolean;
  why: string;
  /** The served image was built from a dirty tree: it carries code no commit has. */
  dirty: boolean;
}

/**
 * Does the string a stack answers at `/versionz` name this commit?
 *
 * Split out of `servedBuild` because every wrong answer here is a suite that
 * measured the wrong bundle, and the shapes that produce one are all strings: a
 * seven-hex prefix, `dev`, `unknown`, an `HTTP 500` read back as a version, a build
 * stamped from a dirty tree. Pinning the comparison is cheap; giving the live fetch
 * a fake server per case is not.
 */
export function judgeServedBuild(
  served: string,
  expectedSha: string | null,
): { ok: boolean; why: string; dirty: boolean } {
  const dirty = served.endsWith("-dirty");
  const clean = served.replace(/-dirty$/, "");
  const servedSha = clean.includes("+") ? clean.split("+").pop()! : "";
  if (servedSha === "unknown") {
    return {
      ok: false,
      dirty,
      why: "the served image names no commit (+unknown): it was built with no git metadata to read",
    };
  }
  // A sha is eight hex and nothing else. `dev`, a truncated sha, or the text of a
  // failed request all fail here and say "not this build" — the safe direction, so
  // the fix is a rebuild rather than a quiet green.
  if (!/^[0-9a-f]{8}$/.test(servedSha)) {
    return { ok: false, dirty, why: `serving ${served}, which names no eight-hex commit` };
  }
  if (!expectedSha) {
    return {
      ok: false,
      dirty,
      why: `this checkout resolves no commit to compare ${served} against`,
    };
  }
  if (servedSha !== expectedSha) {
    return { ok: false, dirty, why: `serving ${served}, this checkout is ${expectedSha}` };
  }
  return { ok: true, dirty, why: `both at ${expectedSha}` };
}

/**
 * Does the string a stack answers at `/versionz` name this checkout's whole
 * release — tag and commit? The release gate's question, where an image is
 * held to its tag (a deploy-manager build may stamp `+unknown` and still be
 * on the tag; the dev gate's `judgeServedBuild` deliberately does not accept
 * that, because a local build always has a commit to name).
 *
 * The one place that decides "this build" for both gates, so a dev check and
 * a release check cannot drift into meaning different things by it: `-dirty`
 * is forgiven the same way, the tag/sha split is parsed the same way.
 */
export function judgeServedVersion(
  served: string,
  expected: string,
  allowUnstamped = false,
): { ok: boolean; unstamped: boolean; why: string } {
  const clean = served.replace(/-dirty$/, "");
  if (clean === expected) return { ok: true, unstamped: false, why: `both at ${expected}` };
  const base = expected.split("+")[0] ?? expected;
  if (allowUnstamped && clean === `${base}+unknown`) {
    // The whole point of accepting it: the tag is verifiable, the commit is not,
    // and pretending otherwise would make a deploy-manager build impossible to
    // check.
    return { ok: true, unstamped: true, why: `on the release tag ${base}, unstamped` };
  }
  return { ok: false, unstamped: false, why: `serving ${clean}, expected ${expected}` };
}

export async function servedBuild(origin: string): Promise<BuildIdentity> {
  const info = readBuildInfo(ROOT);
  const expected = versionString(info).replace(/-dirty$/, "");
  const expectedSha = info.sha;
  let served: string;
  try {
    const response = await fetch(`${origin}/versionz`, { signal: AbortSignal.timeout(5000) });
    served = response.ok ? (await response.text()).trim() : `HTTP ${response.status}`;
  } catch (cause) {
    return {
      served: null,
      expectedSha,
      expected,
      ok: false,
      dirty: false,
      why: `${origin}/versionz is unreachable: ${cause instanceof Error ? cause.message : cause}`,
    };
  }
  const verdict = judgeServedBuild(served, expectedSha);
  return {
    served,
    expectedSha,
    expected,
    ok: verdict.ok,
    dirty: verdict.dirty,
    why: verdict.why,
  };
}

/**
 * Refuse to measure a build that is not this checkout's.
 *
 * Call it immediately before the measuring, not once per deploy: on the shared
 * stack another flow's `build:bff` can land mid-pass, which is how a probe once
 * "fixed" a stale build that was not stale with a full rebuild.
 *
 * `--allow-stale-build` (or `LETTUCE_ALLOW_STALE_BUILD=1`) prints the mismatch as
 * a warning and carries on — for a scratch probe that only wants a look.
 */
export async function assertServedBuild(
  origin: string,
  allowStale = envAllowStaleBuild(),
): Promise<string> {
  const identity = await servedBuild(origin);
  if (identity.ok) {
    // The one way a green proof can still mislead: a `-dirty` stamp means the
    // bundle carries edits no commit has, so what passed is not what would ship.
    // Loud, because the fix is a commit and a rebuild, not a flag.
    if (identity.dirty) {
      console.log("  NOTE  the served build was stamped -dirty: it carries uncommitted code.");
    }
    return identity.served as string;
  }
  const fix =
    "Run `bun run build:bff` from this checkout, then " +
    "`docker compose -f docker/compose.yml up -d bff`. To measure it anyway, pass " +
    "`--allow-stale-build` or set LETTUCE_ALLOW_STALE_BUILD=1.";
  if (allowStale) {
    console.log(
      `  WARN  served build is not this checkout — ${identity.why}. Measuring it anyway.`,
    );
    return identity.served ?? "unreachable";
  }
  throw new Error(`The stack at ${origin} is not this checkout: ${identity.why}. ${fix}`);
}

/**
 * The gate form of `assertServedBuild`, for a script that has nothing to report
 * but the refusal: one line naming both sides and its exit code, instead of a
 * stack trace the operator has to read past to find the fix.
 */
export async function requireServedBuild(
  origin: string,
  allowStale = envAllowStaleBuild(),
): Promise<string> {
  try {
    return await assertServedBuild(origin, allowStale);
  } catch (error) {
    console.error(`\n\u2717 ${error instanceof Error ? error.message : error}`);
    process.exit(1);
  }
}

/**
 * The flags every harness script takes, parsed the same way.
 *
 * The origin stays the positional argument, because `bun run ui-check 127.0.0.1:9999`
 * already reads that way in the docs — but a flag value must not be mistaken for it,
 * which is why `--section` takes its own argument.
 *
 * A run carrying `DEV_FLOW_PORT` is a per-flow run, and silently falling back to the
 * machine's own stack there measures the operator's app: the stale-build refusal that
 * follows aims `build:bff` + `up -d bff` at a stack that was never the subject. So the
 * fallback is refused there, and the run must name its own instance.
 */
export interface HarnessArgs {
  origin: string;
  /** The first positional argument, whatever it means to the caller. */
  positional: string;
  /** Lowercased `--section` needles; empty means every section. */
  sections: string[];
  list: boolean;
  shots: string[];
  staleBuild: boolean;
  /** `--fixture <file>` — synthetic data for a hermetic generator; empty when unset. */
  fixture: string;
  /** `--no-seed` opts out; default true — a run seeds what the suite needs to draw. */
  seed: boolean;
}

export function parseArgs(argv: string[], fallbackOrigin?: string): HarnessArgs {
  const defaulted = fallbackOrigin === undefined;
  const fallback = fallbackOrigin ?? "http://127.0.0.1:8090";
  const args: HarnessArgs = {
    origin: fallback,
    positional: "",
    sections: [],
    list: false,
    shots: [],
    staleBuild: envAllowStaleBuild(),
    fixture: "",
    seed: true,
  };
  const list = true;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i] as string;
    const next = (): string => {
      i += 1;
      return (argv[i] ?? "").toLowerCase();
    };
    const split = (value: string): void => {
      args.sections.push(
        ...value
          .split(",")
          .map((s) => s.trim())
          .filter((s) => s !== ""),
      );
    };
    if (arg === "--section" || arg === "--sections") {
      split(next());
    } else if (arg === "--fixture") {
      // Read verbatim, not through `next()` — which lowercases, and a path is
      // case-bearing. And taken here rather than left to fall through, or the
      // path lands in `positional` (an output dir, a shot name, whatever the
      // caller's positional means) — the trap `--timeout 240` springs in frame-tap.
      i += 1;
      args.fixture = (argv[i] ?? "").trim();
    } else if (arg === "--shot" || arg === "--shots") {
      args.shots.push(
        ...next()
          .split(",")
          .map((s) => s.trim())
          .filter((s) => s !== ""),
      );
    } else if (arg === "--list") {
      args.list = list;
    } else if (arg === "--allow-stale-build") {
      args.staleBuild = true;
    } else if (arg === "--no-seed") {
      args.seed = false;
    } else if (!arg.startsWith("--")) {
      args.positional = arg;
      args.origin = arg;
    }
  }
  if (!args.positional && defaulted && process.env.DEV_FLOW_PORT) {
    console.error(
      `  DEV_FLOW_PORT=${process.env.DEV_FLOW_PORT} is set — this is a per-flow run, and with no origin it would ` +
        `measure the machine's own stack on ${fallback}. Name your instance instead: ` +
        `pass http://127.0.0.1:${process.env.DEV_FLOW_PORT} as the first argument`,
    );
    process.exit(1);
  }
  return args;
}

function envAllowStaleBuild(): boolean {
  return process.env.LETTUCE_ALLOW_STALE_BUILD === "1";
}

/**
 * Playwright's own resolution first, then the newest cached build it has ever
 * downloaded — including the headless shell `npx playwright install --with-deps`
 * leaves behind. `undefined` means "use Playwright's default", i.e. the error it
 * prints when nothing is installed, which names the fix rather than hiding it.
 */
export function chromiumExecutable(): string | undefined {
  if (process.env.PLAYWRIGHT_CHROMIUM) return process.env.PLAYWRIGHT_CHROMIUM;
  const cache = join(homedir(), ".cache", "ms-playwright");
  if (!existsSync(cache)) return undefined;
  const builds = readdirSync(cache)
    .filter((name) => name.startsWith("chromium"))
    .sort()
    .reverse();
  for (const build of builds) {
    for (const rel of [
      join(build, "chrome-linux64", "chrome"),
      join(build, "chrome-headless-shell-linux64", "chrome-headless-shell"),
    ]) {
      const candidate = join(cache, rel);
      if (existsSync(candidate)) return candidate;
    }
  }
  return undefined;
}

/**
 * One line of a Netscape cookie jar — the format `curl -b` and `curl -c` read.
 *
 * Seven tab-separated fields with the cookie name and its value in their own
 * columns. Merging them into field six (the obvious-looking thing to do) makes curl
 * send a garbage cookie and authenticate as nobody, silently — which is exactly how
 * a handle printed green turned out to be worthless. Keeping the formatter here is
 * what lets `tests/harness.test.ts` pin it.
 *
 * The leading `#HttpOnly_` keeps the value out of `document.cookie`, honest for a
 * handle handed to a command line, and an expiry of 0 makes it a session cookie.
 */
export function cookieJarLine(origin: string, cookie: string): string {
  let hostname: string;
  try {
    ({ hostname } = new URL(origin));
  } catch {
    throw new Error(`cookieJarLine needs an origin with a scheme, got "${origin}"`);
  }
  const name = cookie.split("=")[0] as string;
  const value = cookie.slice(name.length + 1);
  return `#HttpOnly_${hostname}\tFALSE\t/\tFALSE\t0\t${name}\t${value}`;
}

/**
 * The headless-chromium recipe for rendering one HTML file to a PNG, shared with
 * `scripts/mockup.ts` because writing mockups means rendering them, and the
 * incantation is five flags long: without the pointer flags the CSS media queries
 * resolve for a coarse pointer and the mock shows the phone layout at 1280px.
 *
 * `touch` asks for the other device: a coarse pointer with no hover, which is what a
 * phone reports. Without it a 390px render shows the phone *layout* (the width
 * queries) at desktop *density*, because every `(pointer: coarse)` rule (the ≥44px
 * fingertip floor, the 16px control font) stays off. That is not the phone anyone
 * holds. Pointer type 2 is coarse and hover type 1 is none (Blink's enums; 4 and 2
 * are the fine/hover pair below).
 */
export function headlessRenderArgs(
  htmlPath: string,
  pngPath: string,
  width: number,
  height: number,
  touch = false,
) {
  return [
    "--headless",
    "--no-sandbox",
    "--disable-gpu",
    "--hide-scrollbars",
    `--window-size=${width},${height}`,
    // The flag that cannot be guessed and lies when it is wrong:
    // chrome-headless-shell reports `pointer: none` / `hover: none` unless
    // `--blink-settings` says otherwise, so every `(pointer: fine)` and
    // `(hover: hover)` rule silently does not apply — a desktop mock comes back
    // with the phone composer and looks like a styling bug in the app. The
    // plausible-looking `--primaryPointerType=4` form is ignored by the shell:
    // verified against a `matchMedia` probe with this very binary.
    touch
      ? "--blink-settings=primaryPointerType=2,availablePointerTypes=2,primaryHoverType=1,availableHoverTypes=1"
      : "--blink-settings=primaryPointerType=4,availablePointerTypes=4,primaryHoverType=2,availableHoverTypes=2",
    `--screenshot=${pngPath}`,
    htmlPath,
  ];
}

/**
 * A browser-shaped BFF session with frame capture — the wire half every
 * container gate kept re-deriving (two flows paid the frame-shape archaeology
 * tax hand-writing this in scratch scripts). Sign in with `devSignIn`, then
 * `openBffSession` and drive real frames: `send` any allowlisted command,
 * `waitFor` any frame predicate. `driveTurn` sends one user message into a
 * started runtime and resolves on the turn settling. Typed frame access goes
 * through `str`/`num` so a wrong field reads as empty instead of throwing.
 */
export type BffFrame = Record<string, unknown>;

export interface BffSession {
  frames: BffFrame[];
  waitFor: (predicate: (frame: BffFrame) => boolean, timeoutMs?: number) => Promise<BffFrame>;
  send: (command: Record<string, unknown>) => void;
  close: () => void;
}

/** The string a frame field holds; "" when it holds anything else. */
export const str = (frame: BffFrame, key: string): string =>
  typeof frame[key] === "string" ? (frame[key] as string) : "";

export function openBffSession(origin: string, cookie: string): Promise<BffSession> {
  const wsUrl = `${origin.replace(/^http/, "ws")}/ws`;
  return new Promise((resolve, reject) => {
    const socket = openDevSocket(wsUrl, cookie);
    const frames: BffFrame[] = [];
    const waiters: { predicate: (f: BffFrame) => boolean; resolve: (f: BffFrame) => void }[] = [];
    socket.addEventListener("message", (event: MessageEvent) => {
      let frame: BffFrame;
      try {
        frame = JSON.parse(String(event.data)) as BffFrame;
      } catch {
        // The BFF only ever sends JSON, so anything else is a broken frame rather
        // than a test failure — but say it out loud instead of letting it vanish,
        // which is how a proxy eating its own response would read as a timeout.
        console.log(`  NOTE  a non-JSON frame arrived on /ws: ${String(event.data).slice(0, 80)}`);
        return;
      }
      frames.push(frame);
      for (let i = waiters.length - 1; i >= 0; i -= 1) {
        if (waiters[i]!.predicate(frame)) {
          waiters.splice(i, 1)[0]!.resolve(frame);
        }
      }
    });
    socket.addEventListener("error", reject);
    socket.addEventListener("open", () =>
      resolve({
        frames,
        waitFor: (predicate, timeoutMs = 10_000) =>
          new Promise((res, rej) => {
            const existing = frames.find(predicate);
            if (existing) return res(existing);
            const timer = setTimeout(
              () =>
                rej(new Error(`Timed out; saw: ${frames.map((f) => str(f, "type")).join(", ")}`)),
              timeoutMs,
            );
            waiters.push({
              predicate,
              resolve: (f) => {
                clearTimeout(timer);
                res(f);
              },
            });
          }),
        send: (command) => socket.send(JSON.stringify(command)),
        close: () => socket.close(),
      }),
    );
  });
}

/** Send one user message into a scope whose runtime has started; resolve with
 *  the frame that settled the turn (`turn_finished`, or an error shape) within
 *  `ms`. The settle frame is returned, not asserted on — callers check `type`. */
export async function driveTurn(
  session: BffSession,
  scope: { agent_id: string; conversation_id: string },
  text: string,
  ms = 120_000,
): Promise<{ frame: BffFrame; clientMessageId: string }> {
  const clientMessageId = crypto.randomUUID();
  session.send({
    type: "input",
    runtime: scope,
    payload: {
      kind: "create_message",
      messages: [{ role: "user", content: text, client_message_id: clientMessageId }],
    },
  });
  const frame = await session.waitFor(
    (f) =>
      str(f, "type") === "turn_finished" ||
      str(f, "type") === "turn_finished_message" ||
      str(f, "type") === "__bff_error" ||
      str(f, "type") === "error",
    ms,
  );
  return { frame, clientMessageId };
}
