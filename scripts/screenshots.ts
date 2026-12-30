/**
 * Generates the README's screenshots from synthetic data: desktop chat, phone
 * chat and the desktop Settings pane.
 *
 * Why a mock upstream rather than the real stack: a README image is public, and
 * every screenshot taken off a live install carries that install's truth — the
 * operator's real email in the About panel, their agent names, their
 * conversation titles, and whatever the auth mode happens to say. Those are
 * not things you can review out of a PNG after it has been published. Here the
 * only data the app can render is the fixture below, so the output is safe by
 * construction rather than by inspection.
 *
 * The mock answers the browser client's own contract (see
 * `web/src/lib/session-client.ts`): the client resolves a request purely by
 * `request_id`, so a server that echoes the id back with a canned payload
 * drives the real UI without the BFF, the app-server, Docker, or a model.
 *
 * Usage: bun run screenshots [--shot <names>] [--fixture <file.json>] [--list] [outputDir]
 * Requires: `bun run build` first (serves web/dist), and a Chromium build.
 *
 * `--shot` picks which images to render (comma-separated substring; `--list`
 * prints the names), because diagnosing one fixture crash used to mean rendering
 * all three every time. An app-server route this mock does not model is a hard
 * failure, not an empty object: see `unmodeledRoutes`.
 *
 * ## Injecting fixture data (--fixture)
 *
 * Proving a surface at scale — what does the Memory pane do with 178 files in 73
 * folders — used to mean forking this file and editing its fixture by hand, which
 * is a fork that has to be redone every time the built-in fixture moves. --fixture
 * <file.json> is the supported way instead: the file's entries are merged over
 * what the built-in fixture would have answered, and nothing on disk changes.
 *
 * ```json
 * {
 *   "ws": {
 *     "list_memory": {
 *       "memfs_enabled": true,
 *       "entries": [{ "relative_path": "projects/lettuce/notes/deploy.md" }, … ]
 *     }
 *   },
 *   "http": { "/api/pi/runs": { "runs": [ … ], "other": 0 } }
 * }
 * ```
 *
 * A memory entry is shaped the way the pane reads it: `relative_path` is what
 * builds the tree (`web/src/lib/memory-tree.ts`), and entries carrying `path`
 * instead answer 200 with an empty tree — the fixture looks fine and the PNG is
 * blank. Note too that the built-in fixture models no `list_memory` at all (no
 * README shot opens the pane), so the `agent-memory` image is a picture of
 * nothing but what this file supplies.
 *
 * `ws` is keyed by app-server command `type`, `http` by pathname. A key with a
 * trailing `/` matches a prefix (`"/api/codex/": …`). The value merges ONE level
 * deep into the built-in response — so `{"prompt": "x"}` on `/api/status` keeps
 * every other field — and a value that is an array, a scalar or a route the
 * built-in fixture does not model replaces it whole (which also means the
 * unmodelled-route failure does not fire for a route the caller supplied).
 * Everything else about the run is unchanged: same build, same hermetic mock, no
 * live stack — so a generated PNG is still public-safe by construction.
 *
 * The shots marked *(opt-in)* render only when named with `--shot`, so a plain
 * `bun run screenshots` still writes exactly the README's PNGs.
 *
 * ## Serving the fixture without rendering (--serve)
 *
 * `--serve` starts the same server and stops there: it prints `fixture: <origin>` on stdout
 * and waits to be killed. That is how `scripts/design-catalog.ts` captures specimens from
 * this fixture — one fixture, one answer set, no fork of it in the catalog generator.
 *
 * ## The demo GIF (--shot demo)
 *
 * `docs/images/demo.gif`, the README's hero, is the same mock with one addition:
 * while it records, a sent message is answered with a scripted turn
 * (`demoTurn`: a web search, a `cron_create`, a streamed answer), and the Tasks
 * and Memory panes list what that turn made. Frames are screenshots, encoded
 * in pure JS by `scripts/lib/gif.ts`, so no ffmpeg is needed. It takes about a
 * minute; `DEMO_FRAMES=<dir>` also writes every frame as a PNG for review.
 */

import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { extname, join } from "node:path";
import { type Browser, chromium, type Page } from "playwright";
import { openPane, parseArgs } from "./harness.ts";
import { GifRecorder } from "./lib/gif.ts";

const ROOT = new URL("..", import.meta.url).pathname;
const WEB_DIST = join(ROOT, "web", "dist");
const SERVE_ONLY = process.argv.slice(2).includes("--serve");
const {
  positional,
  shots: SHOT_FILTER,
  list: LIST,
  fixture: FIXTURE_FILE,
} = parseArgs(process.argv.slice(2), "");
const OUT_DIR = positional === "" ? join(ROOT, "docs", "images") : positional;

const SHOTS = [
  { name: "desktop-chat", label: "desktop chat: the transcript and the composer" },
  { name: "mobile-chat", label: "phone chat at 390px" },
  { name: "desktop-settings", label: "desktop Settings, opened on the providers section" },
  {
    name: "agent-memory",
    label: "the Memory pane over whatever --fixture injected (opt-in: not a README image)",
    optIn: true,
  },
  {
    name: "files-history",
    label: "the Files pane with its git history sheet open (opt-in)",
    optIn: true,
  },
  {
    name: "agent-skills",
    label: "the Agent tab's Skills section, grouped by scope (opt-in)",
    optIn: true,
  },
  {
    name: "agent-secrets",
    label: "the Agent tab's Secrets section (opt-in)",
    optIn: true,
  },
  {
    name: "settings-telegram",
    label: "Settings, opened on Telegram: a running bot, a pending pairing, two chats (opt-in)",
    optIn: true,
  },
  {
    name: "settings-slack",
    label: "Settings, opened on Slack: an allowlisted app with two chats (opt-in)",
    optIn: true,
  },
  {
    name: "settings-images",
    label: "Settings, opened on Image generation (opt-in)",
    optIn: true,
  },
  {
    name: "settings-codex",
    label: "Settings, opened on Codex workers (opt-in)",
    optIn: true,
  },
  {
    name: "settings-about",
    label: "Settings, opened on About with an update available (opt-in)",
    optIn: true,
  },
  {
    name: "demo",
    label: "the README's animated tour, docs/images/demo.gif (opt-in: slow, about a minute)",
    optIn: true,
  },
];

/**
 * Which shots this run renders. A filter that matches nothing is an error, not a
 * green run that rendered nothing: `--shot chat` and `--shot chats` look the same
 * to type and only one of them is a picture. With no filter, opt-in shots stay
 * unrendered — the README's set is exactly the three above it.
 */
const chosen = SHOTS.filter((shot) =>
  SHOT_FILTER.length === 0 ? !shot.optIn : SHOT_FILTER.some((needle) => shot.name.includes(needle)),
);

/**
 * App-server routes the client asked for and this mock does not model.
 *
 * The old behaviour was to answer `{}` to anything unmapped, which is how the
 * generator died on main with nobody noticing: the Runs chip read a field off an
 * empty object, the React tree threw, and the run still wrote its PNGs and exited
 * as if it had worked. A fixture that rots silently is worse than no fixture, so
 * an unmapped route is now a 500 that names itself, the render fails, and what is
 * missing is stated rather than inferred from a blank panel.
 */
const unmodeledRoutes = new Set<string>();

if (SHOT_FILTER.length > 0 && chosen.length === 0) {
  console.error(
    `✗ --shot ${SHOT_FILTER.join(",")} selected nothing. The shots are:\n` +
      SHOTS.map((shot) => `   - ${shot.name}`).join("\n"),
  );
  process.exit(1);
}
const render = new Set(chosen.map((shot) => shot.name));

// ── Injected fixture ───────────────────────────────────────────────────────

/**
 * What --fixture may supply: see the header for the merge rule.
 *
 * A payload is an object (merged one level deep over the built-in response) or an
 * array (replaces it whole) — those are the only two things a route's body can be,
 * and anything else is a typo worth refusing at boot rather than rendering.
 */
type FixturePayload = Record<string, unknown> | unknown[];
interface FixtureOverrides {
  ws?: Record<string, FixturePayload>;
  http?: Record<string, FixturePayload>;
}

const isPayload = (value: unknown): value is FixturePayload =>
  typeof value === "object" && value !== null;

function readFixture(file: string): FixtureOverrides {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    throw new Error(
      `--fixture ${file} is not readable JSON: ${error instanceof Error ? error.message : error}`,
    );
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`--fixture ${file} must hold an object with "ws" and/or "http" keys.`);
  }
  const routes = (value: unknown, key: string): Record<string, FixturePayload> => {
    if (value === undefined) return {};
    if (!value || typeof value !== "object" || Array.isArray(value))
      throw new Error(`--fixture ${file}: "${key}" must be an object of route → payload.`);
    const out: Record<string, FixturePayload> = {};
    for (const [route, payload] of Object.entries(value)) {
      if (!isPayload(payload))
        throw new Error(`--fixture ${file}: ${key}["${route}"] must be an object or an array.`);
      out[route] = payload;
    }
    return out;
  };
  const { ws, http } = parsed as { ws?: unknown; http?: unknown };
  return { ws: routes(ws, "ws"), http: routes(http, "http") };
}

const FIXTURE: FixtureOverrides = FIXTURE_FILE ? readFixture(FIXTURE_FILE) : {};

/** One level deep: the override's own keys win; a non-object override replaces. */
function mergeOnto(base: Record<string, unknown>, override: FixturePayload): FixturePayload {
  return isPayload(override) && !Array.isArray(override) && !Array.isArray(base)
    ? { ...base, ...override }
    : override;
}

/** `"/api/codex/"` covers any pathname under it; any other key is exact. */
function httpOverrideFor(pathname: string): FixturePayload | null {
  let found: FixturePayload | null = null;
  for (const [route, value] of Object.entries(FIXTURE.http ?? {})) {
    if (route.endsWith("/") ? pathname.startsWith(route) : pathname === route) found = value;
  }
  return found;
}

function wsOverrideFor(type: string): FixturePayload | null {
  return FIXTURE.ws?.[type] ?? null;
}

const DESKTOP = { width: 1280, height: 800 };
const PHONE = { width: 390, height: 844 };

/**
 * The upstream release this tree pins, read out of `VERSION` (`v<x.y.z>-letta_<v>`)
 * so the fixture cannot drift from the stack it is meant to look like.
 */
const LETTA_CODE_VERSION =
  readFileSync(join(ROOT, "VERSION"), "utf8")
    .match(/-letta_(.+)$/)?.[1]
    ?.trim() ?? "0.0.0";

/**
 * This build's release tag, read straight from `VERSION` — the About panel
 * prints it, so it has to be the truth about this checkout.
 */
const APP_VERSION = readFileSync(join(ROOT, "VERSION"), "utf8").trim();

/** The same tag with its patch bumped: what "an update is available" looks like. */
function nextReleaseTag(tag: string): string {
  return tag.replace(
    /(\d+)(-letta_)/,
    (_all, patch: string, suffix: string) => `${Number(patch) + 1}${suffix}`,
  );
}

const AGENT_ASSISTANT = "agent-01";
const AGENT_RESEARCH = "agent-02";
const CONVERSATION_TRIP = "conv-01";

// ── Fixture ────────────────────────────────────────────────────────────────
// Everything below is invented. No real addresses, hostnames, paths, or
// project names — keep it that way, because this file's output is published.

const APP_SERVER_INFO = {
  backend: "local",
  letta_code_version: LETTA_CODE_VERSION,
  protocol_version: 2,
  capabilities: {
    agent_management: true,
    conversation_management: true,
    memory_management: true,
    runtime_start: true,
    launch_subagent: true,
    runtime_workspace_sandbox: false,
    runtime_external_tools_update: true,
    structured_outputs: true,
    split_channels: false,
  },
};

const AGENTS = [
  { id: AGENT_ASSISTANT, name: "Assistant" },
  { id: AGENT_RESEARCH, name: "Research" },
];

const CONVERSATIONS: Record<string, unknown[]> = {
  [AGENT_ASSISTANT]: [
    {
      id: CONVERSATION_TRIP,
      summary: "Lisbon trip planning",
      archived: false,
      updated_at: "2026-09-28T15:20:00Z",
    },
    {
      id: "conv-02",
      summary: "Weekly review",
      archived: false,
      updated_at: "2026-09-27T09:05:00Z",
    },
    {
      id: "conv-03",
      summary: "Reading list",
      archived: false,
      updated_at: "2026-09-25T18:40:00Z",
    },
  ],
  [AGENT_RESEARCH]: [
    {
      id: "conv-04",
      summary: "Transit options",
      archived: false,
      updated_at: "2026-09-26T11:15:00Z",
    },
  ],
};

/**
 * Newest first, matching how `conversation_messages_list` paginates —
 * `transcriptFromHistory` reverses the array before applying it.
 */
const MESSAGES: Record<string, unknown[]> = {
  [CONVERSATION_TRIP]: [
    {
      id: "msg-05",
      message_type: "assistant_message",
      date: "2026-09-28T15:20:00Z",
      content:
        "Here's a workable three-day plan for the first week of October:\n\n" +
        "- **Day 1** — Alfama and the miradouro loop, dinner in Graça\n" +
        "- **Day 2** — Belém in the morning, LX Factory after lunch\n" +
        "- **Day 3** — Day trip to Sintra; book the palace tickets ahead\n\n" +
        "Weather that week should be 22-24°C with maybe one rainy day, so I put " +
        "the indoor stops on day 2. I saved the full itinerary to " +
        "`lisbon-itinerary.md` in your workspace.",
    },
    {
      id: "msg-04",
      message_type: "assistant_message",
      date: "2026-09-28T15:19:30Z",
      content:
        "Flights from your home airport are cheapest midweek, so I aimed for " +
        "Tuesday to Friday. Two things worth knowing before you book.",
    },
    {
      id: "msg-03",
      message_type: "tool_return_message",
      date: "2026-09-28T15:19:10Z",
      tool_call_id: "call-01",
      status: "success",
      tool_return: "6 results: October averages 23C, 8 rainy days, sea 19C.",
    },
    {
      id: "msg-02",
      message_type: "tool_call_message",
      date: "2026-09-28T15:19:05Z",
      tool_call: {
        name: "web_search",
        tool_call_id: "call-01",
        arguments: '{"query":"Lisbon weather first week of October"}',
      },
    },
    {
      id: "msg-01",
      message_type: "user_message",
      date: "2026-09-28T15:18:40Z",
      content:
        "Plan three days in Lisbon for the first week of October. I like walking, " +
        "food markets, and one day trip. Keep it relaxed.",
    },
  ],
};

const CRON_TASKS = [
  {
    id: "cron-01",
    conversation_id: CONVERSATION_TRIP,
    name: "Morning briefing",
    description: "Daily 07:00",
    cron: "0 7 * * *",
    timezone: "UTC",
    recurring: true,
    prompt: "Summarise overnight email and today's calendar.",
    status: "active",
    last_fired_at: "2026-09-28T07:00:00Z",
    fire_count: 42,
    scheduled_for: "2026-09-29T07:00:00Z",
    last_run_outcome: "success",
    last_run_error: null,
  },
  {
    id: "cron-02",
    conversation_id: "conv-02",
    name: "Weekly review",
    description: "Fridays 18:00",
    cron: "0 18 * * 5",
    timezone: "UTC",
    recurring: true,
    prompt: "Draft a review of what got done this week.",
    status: "active",
    last_fired_at: "2026-09-26T18:00:00Z",
    fire_count: 11,
    scheduled_for: "2026-10-03T18:00:00Z",
    last_run_outcome: "success",
    last_run_error: null,
  },
  {
    id: "cron-03",
    conversation_id: "conv-03",
    name: "Inbox tidy",
    description: "Mondays 21:00 (paused)",
    cron: "0 21 * * 1",
    timezone: "UTC",
    recurring: true,
    prompt: "Archive read newsletters and flag anything unanswered.",
    status: "paused",
    last_fired_at: "2026-09-15T21:00:00Z",
    fire_count: 4,
    scheduled_for: null,
    last_run_outcome: null,
    last_run_error: null,
  },
];

const MODELS = [
  {
    id: "llama/qwen3-32b",
    handle: "llama/qwen3-32b",
    label: "Qwen3 32B (local)",
    description: "Served by llama.cpp on this machine",
  },
  {
    id: "llama/llama-3.1-8b",
    handle: "llama/llama-3.1-8b",
    label: "Llama 3.1 8B (local)",
    description: "Fast local model for short turns",
  },
  {
    id: "ollama/gemma3-12b",
    handle: "ollama/gemma3-12b",
    label: "Gemma 3 12B (Ollama)",
    description: "Served by Ollama on this machine",
  },
];

/**
 * Settings → Providers & models shows a configured endpoint, not the empty
 * state: the shape is `Provider` from `web/src/lib/provider-registry.ts`, and
 * the README's Settings shot should read as a working install.
 */
const PROVIDERS = [
  {
    // The provider's name is its handle prefix (`llama` → `llama/qwen3-32b`), so
    // these model ids are the bare half of the handles in MODELS: claimed by the
    // row instead of landing under "Other models".
    prefix: "llama",
    name: "llama",
    type: "llama-cpp",
    api: "openai-completions",
    scope: "local",
    baseUrl: "http://host.docker.internal:8080/v1",
    models: ["qwen3-32b", "llama-3.1-8b"],
    hasKey: false,
    headerNames: [],
  },
  {
    prefix: "ollama",
    name: "ollama",
    type: "ollama",
    api: "ollama",
    scope: "local",
    baseUrl: "http://host.docker.internal:11434",
    models: ["gemma3-12b"],
    hasKey: false,
    headerNames: [],
  },
];

/**
 * ── The panes beyond the chat ───────────────────────────────────────────────
 *
 * The three README images need none of this, but the catalog is captured from
 * the same app, and a pane that renders empty there specimens nothing. Every
 * shape below is read off the browser client that asks for it — named beside the
 * block — because a wrong key renders a blank pane exactly like a missing route
 * does, and is harder to notice. `web/src` is the only source of truth here.
 */

/** The Files pane's folder for the assistant (`lib/workspace.ts`: `/work/<agent-id>`). */
const WORKSPACE = `/work/${AGENT_ASSISTANT}`;

/**
 * A public-safe picture for the file viewer and the face library: the app's own
 * icon, already published, read from the checkout rather than base64-littered
 * into this file. `read_file` answers images as base64 (`lib/download.ts`) and
 * `/api/avatars/:id` answers bytes, which is the same buffer two ways.
 */
function pictureBase64(): string {
  try {
    return readFileSync(join(ROOT, "web", "public", "icon-512.png")).toString("base64");
  } catch {
    return "";
  }
}

/**
 * `get_tree` with `depth: 1` (`tabs/FilesTab.tsx`): `path` is relative to the
 * requested root, `type` is `file` or `dir`, and `modified`/`size` are the epoch
 * ms and bytes the BFF merges in from its own stat (`bff/src/files/`). Only the
 * root is ever listed, so only the root has an answer.
 */
const FILE_TREE = [
  {
    path: "lisbon-itinerary.md",
    type: "file",
    size: 2_140,
    modified: Date.parse("2026-09-28T15:20:00Z"),
  },
  {
    path: "sintra-day-trip.md",
    type: "file",
    size: 1_480,
    modified: Date.parse("2026-09-28T14:02:00Z"),
  },
  { path: "budget.csv", type: "file", size: 412, modified: Date.parse("2026-09-26T08:41:00Z") },
  {
    path: "alfama-view.png",
    type: "file",
    size: 51_904,
    modified: Date.parse("2026-09-27T19:12:00Z"),
  },
  { path: "notes", type: "dir", modified: Date.parse("2026-09-28T09:30:00Z") },
  { path: "generated", type: "dir", modified: Date.parse("2026-09-25T11:05:00Z") },
];

/** `read_file` (`components/FileViewer.tsx`): `{ content }`, base64 for an image. */
const FILE_CONTENT: Record<string, () => string> = {
  [`${WORKSPACE}/lisbon-itinerary.md`]: () =>
    [
      "# Lisbon, first week of October",
      "",
      "## Day 1 — Alfama and the miradouro loop",
      "",
      "- Morning: Sé Cathedral, then up through Alfama to Miradouro de Santa Luzia",
      "- Lunch at the neighbourhood tasca, grilled fish, no reservations needed",
      "- Evening in Graça, the viewpoint at sunset",
      "",
      "## Day 2 — Belém, then LX Factory",
      "",
      "- Tram 15 early, the monastery before the tour groups",
      "- Afternoon at LX Factory; the bookshop is worth the walk in",
      "",
      "## Day 3 — Sintra",
      "",
      "- Book the Pena Palace slot the week before; the Sintra line is crowded by 10:00",
      "",
      "## Open questions",
      "",
      "- One rainy-day plan (the coaches museum has worked before)",
      "",
    ].join("\n"),
  [`${WORKSPACE}/budget.csv`]: () =>
    ["item,eur", "flights,520", "accommodation,610", "food,340", "sintra day,85"].join("\n"),
  [`${WORKSPACE}/sintra-day-trip.md`]: () =>
    "# Sintra, one day\n\nTrain from Rossio at 08:30, Pena at 09:30, seafood in Setúbal on the way back.\n",
};

/** The repository the Files pane finds in the workspace (`lib/git.ts`). */
const GIT_BRANCH = "trip/itinerary";

/**
 * `GET /api/git/log` (`lib/git.ts` `GitLogResponse`). The refs keep their exact
 * spelling on purpose: a branch named `trip/itinerary` is exactly the case the
 * stylesheet must not title-case, so this fixture is what proves it.
 */
const GIT_COMMITS = [
  {
    sha: "9f2c1a7b4d8e6f0a1b2c3d4e5f60718293a4b5c6",
    shortSha: "9f2c1a7",
    author: "Operator",
    date: "2026-09-28T15:21:04+01:00",
    refs: ["HEAD -> trip/itinerary", "origin/trip/itinerary"],
    isCurrent: true,
    subject: "Add the Sintra day trip and the palace booking note",
  },
  {
    sha: "4a7b8c9d0e1f2a3b4c5d6e7f8091a2b3c4d5e6f7",
    shortSha: "4a7b8c9",
    author: "Operator",
    date: "2026-09-28T11:47:22+01:00",
    refs: ["main"],
    isCurrent: false,
    subject: "Swap the second-hand bookshop for LX Factory on day 2",
  },
  {
    sha: "e1d2c3b4a5968778695a4b3c2d1e0f9a8b7c6d5e",
    shortSha: "e1d2c3b",
    author: "Assistant",
    date: "2026-09-27T20:05:51+01:00",
    refs: [],
    isCurrent: false,
    subject: "Note the tasca for day 1 and the sunset viewpoint",
  },
  {
    sha: "0badc0ffee0ddf00d1c2b3a4958677685a4b3c2d",
    shortSha: "0badc0f",
    author: "Assistant",
    date: "2026-09-26T08:44:10+01:00",
    refs: ["budget"],
    isCurrent: false,
    subject: "Budget: flights, bed, food, one day trip",
  },
  {
    sha: "11223344556677889900aabbccddeeff00112233",
    shortSha: "1122334",
    author: "Operator",
    date: "2026-09-25T18:30:00+01:00",
    refs: [],
    isCurrent: false,
    subject: "Start the itinerary with the three days we talked about",
  },
];

/** One commit's detail view (`lib/git.ts` `GitCommitInfo`): stats, no patch. */
const GIT_COMMIT_DETAIL = {
  sha: "9f2c1a7b4d8e6f0a1b2c3d4e5f60718293a4b5c6",
  shortSha: "9f2c1a7",
  author: "Operator",
  date: "2026-09-28T15:21:04+01:00",
  message:
    "Add the Sintra day trip and the palace booking note.\n\nPena needs a timed slot, so it moves to day 3 and the\nrainy-day plan goes under open questions.",
  messageTruncated: false,
  files: [
    { status: "M", path: "lisbon-itinerary.md", oldPath: null, additions: 18, deletions: 3 },
    { status: "A", path: "sintra-day-trip.md", oldPath: null, additions: 9, deletions: 0 },
    { status: "M", path: "budget.csv", oldPath: null, additions: 1, deletions: 0 },
  ],
  fileCount: 3,
  filesTruncated: false,
};

/** `search_branches` (`components/BranchSheet.tsx`). */
const GIT_BRANCHES = [
  { name: GIT_BRANCH, is_current: true, is_remote: false },
  { name: "main", is_current: false, is_remote: false },
  { name: "budget", is_current: false, is_remote: false },
  { name: `origin/${GIT_BRANCH}`, is_current: false, is_remote: true },
  { name: "origin/main", is_current: false, is_remote: true },
];

/** Agent secrets (`components/SecretsSection.tsx` reads `secrets[]` of `{key,value}`). */
const AGENT_SECRETS = [
  { key: "TRANSIT_API_KEY", value: "transit-demo-key-000000" },
  { key: "WEATHER_EMAIL", value: "you@example.com" },
];

/**
 * The Memory tree, from `list_memory` (`tabs/MemoryTab.tsx`): `relative_path`
 * builds the tree, `size` prints beside the row and `references` builds the
 * graph. `--fixture` merges over this, so a scale proof still wins.
 */
const MEMORY_ENTRIES = [
  {
    relative_path: "system/persona.md",
    is_system: true,
    description: "Who I am and how I work",
    size: 900,
    content: "# Persona\n\nI plan carefully and write short.\n",
    references: ["system/human.md"],
  },
  {
    relative_path: "system/human.md",
    is_system: true,
    description: "What I know about you",
    size: 1_400,
    content: "# Human\n\nLikes walking, food markets and one day trip per trip.\n",
    references: ["projects/lisbon-trip.md"],
  },
  {
    relative_path: "projects/lisbon-trip.md",
    is_system: false,
    description: "Dates, budget and bookings for October",
    size: 2_100,
    content: "# Lisbon, October\n\nThree days, one day trip, see [[preferences/food.md]].\n",
    references: ["preferences/food.md", "projects/transit-notes.md"],
  },
  {
    relative_path: "projects/transit-notes.md",
    is_system: false,
    description: "Trams, the Sintra line, and what to book ahead",
    size: 780,
    content: "# Transit\n\nThe Sintra line fills by 09:30.\n",
    references: [],
  },
  {
    relative_path: "preferences/food.md",
    is_system: false,
    description: "Markets, seafood, no early dinners",
    size: 620,
    content: "# Food\n\nMarkets over restaurants. Dinner after 20:00.\n",
    references: [],
  },
];

/** The Memory pane's history list (`memory_history`: `commits[]`). */
const MEMORY_COMMITS = [
  {
    sha: "3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d5e6f",
    message: "Add the Sintra booking note",
    timestamp: "2026-09-28T15:22:00Z",
    author_name: "Assistant",
  },
  {
    sha: "7a8b9c0d1e2f3a4b5c6d7e8f90a1b2c3d4e5f607",
    message: "Record the market preference",
    timestamp: "2026-09-26T07:10:00Z",
    author_name: "Assistant",
  },
];

/**
 * Settings → Telegram (`lib/channels.ts` `TelegramStatus`): a running bot with one
 * pairing still waiting to be approved, and two bound chats — one a direct message,
 * one a topic inside a group, which is the shape that gives a row its `topic …` tail
 * and makes Remove mean that row alone.
 */
const TELEGRAM_STATUS = {
  configured: true,
  account: {
    accountId: "default",
    displayName: "Lettuce",
    enabled: true,
    dmPolicy: "pairing",
    groupMode: "mentions",
    tokenTail: "8f2a",
    updatedAt: "2026-09-27T18:04:00Z",
  },
  routes: [
    {
      chatId: "4471902",
      threadId: null,
      agentId: AGENT_ASSISTANT,
      conversationId: CONVERSATION_TRIP,
      enabled: true,
    },
    {
      chatId: "-1001777004412",
      threadId: "37",
      agentId: AGENT_RESEARCH,
      conversationId: "conv-04",
      enabled: true,
    },
  ],
  pending: [
    {
      code: "K7M2QP",
      senderId: "9912004",
      senderName: "Ana",
      chatId: "9912004",
      expiresAt: new Date(Date.now() + 5 * 60_000).toISOString(),
    },
  ],
};

/**
 * Settings → Slack (`lib/channels.ts` `SlackStatus`): one app, allowlisting one
 * member, with two chats already routed — a direct message, and one *thread* of a
 * channel mention, because upstream gives a thread its own conversation and its own
 * row. `dmPolicy` is `allowlist` rather than the open default because the specimen is
 * there to show the member list, which is the one field `open` hides.
 */
const SLACK_STATUS = {
  configured: true,
  account: {
    accountId: "slack-default",
    displayName: null,
    enabled: true,
    dmPolicy: "allowlist",
    allowedUsers: ["U01AB2CDE3"],
    agentId: AGENT_ASSISTANT,
    appTokenTail: "90aa",
    botTokenTail: "stuv",
    updatedAt: "2026-09-27T18:04:00Z",
  },
  routes: [
    {
      chatId: "D04H2KLMN9",
      threadId: null,
      agentId: AGENT_ASSISTANT,
      conversationId: CONVERSATION_TRIP,
      enabled: true,
    },
    {
      chatId: "C06P1JTQ8LR",
      threadId: "1759048226.000100",
      agentId: AGENT_ASSISTANT,
      conversationId: "conv-02",
      enabled: true,
    },
  ],
  pending: [],
};

/**
 * Settings → WhatsApp (`lib/channels.ts` `WhatsAppStatus`): one account with no token
 * at all, so what it shows instead is the device link — `linked` with a `meId`, read off
 * the credential record the gateway wrote when a QR was scanned. Self-chat is on, so the
 * only routed chat is the operator's own (the row carries the same number `meId` names,
 * which is what earns its ` · Message Yourself` tail), and one pairing is still waiting:
 * in self-chat your own number is a stranger until its code is approved.
 */
const WHATSAPP_STATUS = {
  configured: true,
  account: {
    accountId: "7d1f4a86-2c5b-4f0e-9a1d-6b3e8c2f5a70",
    enabled: true,
    dmPolicy: "pairing",
    allowedUsers: [],
    agentId: AGENT_ASSISTANT,
    selfChatMode: true,
    groupMode: "disabled",
    updatedAt: "2026-09-27T18:04:00Z",
  },
  routes: [
    {
      chatId: "15550100@s.whatsapp.net",
      threadId: null,
      agentId: AGENT_ASSISTANT,
      conversationId: CONVERSATION_TRIP,
      enabled: true,
    },
  ],
  pending: [
    {
      code: "T4W8RB",
      senderId: "15550199@s.whatsapp.net",
      senderName: "Ana",
      chatId: "15550199@s.whatsapp.net",
      expiresAt: new Date(Date.now() + 5 * 60_000).toISOString(),
    },
  ],
  // The file read, not a socket: the record exists, so the pane says linked.
  linked: true,
  meId: "15550100@s.whatsapp.net",
};

/** Settings → About's update row (`lib/updates.ts` `UpdateStatus`). */
const UPDATE_STATUS = {
  state: "available",
  enabled: true,
  running: APP_VERSION,
  tag: APP_VERSION,
  latest: nextReleaseTag(APP_VERSION),
  url: "https://github.com/example/lettuce/releases/latest",
  checked_at: "2026-09-28T15:00:00Z",
  error: null,
  asked: false,
};

/** Runs pane: subagent task logs (`lib/task-runs.ts` `TaskRunListPage`). */
const TASK_RUNS = [
  {
    taskId: "subagent-01",
    kind: "subagent",
    subagentType: "researcher",
    description: "Compare October weather for Lisbon and Porto",
    runDir: "/var/lettuce/task-logs/run-01",
    startedAt: "2026-09-28T15:19:04Z",
    lastActivityAt: "2026-09-28T15:19:38Z",
    bytes: 18_432,
    events: 24,
    status: "completed",
  },
  {
    taskId: "subagent-02",
    kind: "codex",
    subagentType: "codex",
    description: "Tidy the budget spreadsheet formulas",
    runDir: "/var/lettuce/task-logs/run-02",
    startedAt: "2026-09-28T15:18:02Z",
    lastActivityAt: "2026-09-28T15:21:44Z",
    bytes: 9_120,
    events: 15,
    status: "running",
  },
  {
    taskId: "subagent-03",
    kind: "claude-code",
    subagentType: "claude-code",
    description: "Draft the Sintra day-trip page",
    runDir: "/var/lettuce/task-logs/run-03",
    startedAt: "2026-09-27T19:41:00Z",
    lastActivityAt: "2026-09-27T19:44:31Z",
    bytes: 4_096,
    events: 9,
    status: "failed",
  },
];

/** Settings → Claude Code (`lib/claude.ts` `ClaudeSettings`). */
const CLAUDE_SETTINGS = {
  enabled: true,
  mode: "endpoint",
  baseUrl: "http://host.docker.internal:8080/v1",
  model: "claude-sonnet-4",
  subscriptionModel: "",
  hasAuthToken: true,
  hasOauthToken: false,
};

const CLAUDE_RUN_TIP = {
  sessionId: "3f2a1b0c-9d8e-7f60-5142-a3b4c5d6e7f8",
  cwd: `${WORKSPACE}/notes`,
  agentId: AGENT_ASSISTANT,
  model: "claude-sonnet-4",
  status: "completed",
  startedAt: "2026-09-27T19:41:00Z",
  lastActivityAt: "2026-09-27T19:44:31Z",
  prompt: "Draft the Sintra day-trip page from the itinerary.",
};

/** The Claude runs list (`lib/claude.ts` `ClaudeRunSummary`). */
const CLAUDE_RUNS = [CLAUDE_RUN_TIP];

/**
 * One Claude transcript (`lib/claude.ts` `ClaudeRun`): the summary less the
 * owner, plus duration, steps and usage. Served only for the session id above.
 */
const CLAUDE_RUN_DETAIL = {
  sessionId: CLAUDE_RUN_TIP.sessionId,
  cwd: CLAUDE_RUN_TIP.cwd,
  model: CLAUDE_RUN_TIP.model,
  status: "completed",
  startedAt: CLAUDE_RUN_TIP.startedAt,
  lastActivityAt: CLAUDE_RUN_TIP.lastActivityAt,
  prompt: CLAUDE_RUN_TIP.prompt,
  durationMs: 211_000,
  steps: [
    { kind: "prompt", text: CLAUDE_RUN_TIP.prompt, at: CLAUDE_RUN_TIP.startedAt },
    {
      kind: "command",
      callId: "claude-call-1",
      tool: "Read",
      input: "sintra-day-trip.md",
      output: "# Sintra, one day",
      truncated: false,
      at: "2026-09-27T19:42:10Z",
    },
    {
      kind: "message",
      text: "Wrote the day-trip page: Pena at 09:30, the Sintra line before 08:30, seafood in Setúbal on the way back.",
      at: "2026-09-27T19:44:31Z",
    },
  ],
  usage: { inputTokens: 3_120, cachedInputTokens: 1_024, outputTokens: 480 },
};

/** Settings → Remote Pi (`lib/pi.ts` `PiSettingsPayload`), configured but unprobed. */
const PI_SETTINGS = {
  settings: {
    enabled: true,
    host: "lab.example.com",
    port: 22,
    user: "letta",
    publicKey: "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIJletucedemokeylettucedemokeyde 000",
    keySource: "generated",
    pathPrepend: "/home/letta/.local/bin",
    command: "pi",
    workdir: "/home/letta/work",
    model: null,
    hasKey: true,
  },
  check: null,
  agents: [],
};

/** Settings → Image generation (`lib/images.ts`): settings wrapped, status bare. */
const IMAGES_SETTINGS = {
  settings: {
    enabled: true,
    api: "openai",
    baseUrl: "http://host.docker.internal:7860/v1",
    hasKey: true,
    model: "sd_xl_base_1.0",
    size: "1024x1024",
    defaults: { steps: null, cfg: null, sampler: null, scheduler: null },
    previewSize: "512x512",
    timeoutMs: 120_000,
  },
};
const IMAGES_STATUS = {
  enabled: true,
  api: "openai",
  configured: true,
  baseUrl: IMAGES_SETTINGS.settings.baseUrl,
  model: IMAGES_SETTINGS.settings.model,
  size: IMAGES_SETTINGS.settings.size,
  hasKey: true,
  modErrors: [],
  modInstalled: true,
};

/**
 * Settings → Skills (`lib/skills.ts` `SkillList`): every scope in `SKILL_SCOPES`
 * so the grouped listing has something to group, one global skill disableable
 * (`link`), one the BFF reinstalls (`managedBy`).
 */
const SKILLS = [
  {
    id: "trip-planner",
    name: "trip-planner",
    description: "Plan a multi-day trip: days, travel time, and what to book ahead",
    path: `${WORKSPACE}/skills/trip-planner/SKILL.md`,
    source: "project",
  },
  {
    id: "budget-notes",
    name: "budget-notes",
    description: "Keep a trip budget as a plain CSV and say what changed",
    path: "agent:memfs/skills/budget-notes/SKILL.md",
    source: "agent",
  },
  {
    id: "mcp-servers",
    name: "mcp-servers",
    description: "Add and check MCP servers from the shared list",
    path: "/root/.letta/skills/mcp-servers/SKILL.md",
    source: "global",
    link: "mcp-servers",
  },
  {
    id: "serving-web-apps",
    name: "serving-web-apps",
    description: "Serve a small web app the user can open from their phone",
    path: "/root/.letta/skills/serving-web-apps/SKILL.md",
    source: "global",
    managedBy: "lettuce",
    overrides: ["bundled"],
  },
  {
    id: "pdf-forms",
    name: "pdf-forms",
    description: "Fill and flatten a PDF form",
    path: "/opt/letta-code/skills/pdf-forms/SKILL.md",
    source: "bundled",
  },
];

// ── Demo turn (the `demo` GIF only) ────────────────────────────────────────

/**
 * Set while the `demo` shot runs, and only then: what turns the mock from a
 * snapshot into a live session, so every PNG shot still renders exactly what it
 * always did.
 */
let demoActive = false;

/** What the demo types into the composer. */
const DEMO_PROMPT = "Add a food market to each day, and remind me to book Sintra on Friday.";

/** The memory the demo's Agent → Memory stop shows. */
const DEMO_MEMORY = (
  [
    ["system/persona.md", true, "Who I am and how I work", 900],
    ["system/human.md", true, "What I know about you", 1400],
    ["projects/lisbon-trip.md", false, "Dates, budget and bookings for October", 2100],
    ["projects/reading-list.md", false, "Books queued and finished", 800],
    ["preferences/food.md", false, "Likes markets and seafood; no early dinners", 600],
  ] as const
).map(([relative_path, is_system, description, size]) => ({
  relative_path,
  is_system,
  description,
  size,
  content: `# ${relative_path}\n\n${description}.\n`,
}));

/** The streamed answer, split the way a model streams it: a few words at a time. */
const DEMO_ANSWER =
  "Done — I added a market stop to each day:\n\n" +
  "- **Day 1** — Mercado de Campo de Ourique for lunch, a short walk from Estrela\n" +
  "- **Day 2** — Time Out Market by Cais do Sodré, on the way back from Belém\n" +
  "- **Day 3** — Mercado do Livramento in Setúbal if you skip Sintra; otherwise the Sintra Saturday market\n\n" +
  "I updated `lisbon-itinerary.md`, and set a reminder for **Friday at 09:00** to book the Sintra palace tickets.";

/** One upstream frame of the demo turn, and how long after the previous one it lands. */
type DemoStep = [delayMs: number, frame: Record<string, unknown>];

function demoTurn(): DemoStep[] {
  const otid = "demo-assistant";
  const message = (fields: Record<string, unknown>) =>
    ({
      type: "stream_delta",
      delta: { type: "message", date: new Date().toISOString(), ...fields },
    }) as Record<string, unknown>;
  const loop = (status: string) => ({ type: "update_loop_status", loop_status: { status } });
  const steps: DemoStep[] = [
    [150, loop("WAITING_FOR_API_RESPONSE")],
    [
      1400,
      message({
        id: "demo-call-1",
        message_type: "tool_call_message",
        otid: "demo-tool-1",
        tool_call: {
          name: "web_search",
          tool_call_id: "demo-call-1",
          arguments: '{"query":"Lisbon food markets open October"}',
        },
      }),
    ],
    [
      1600,
      message({
        id: "demo-return-1",
        message_type: "tool_return_message",
        tool_call_id: "demo-call-1",
        status: "success",
        tool_return:
          "8 results: Campo de Ourique, Time Out Market, Livramento (Setúbal), Sintra Saturday market…",
      }),
    ],
    [
      400,
      message({
        id: "demo-call-2",
        message_type: "tool_call_message",
        otid: "demo-tool-2",
        tool_call: {
          name: "cron_create",
          tool_call_id: "demo-call-2",
          arguments: '{"name":"Book Sintra tickets","cron":"0 9 * * 5","recurring":false}',
        },
      }),
    ],
    [
      900,
      message({
        id: "demo-return-2",
        message_type: "tool_return_message",
        tool_call_id: "demo-call-2",
        status: "success",
        tool_return: "Scheduled “Book Sintra tickets” for Friday 09:00.",
      }),
    ],
    [700, loop("PROCESSING_API_RESPONSE")],
  ];
  // A few words per delta, at a pace a reader can follow in the GIF.
  const words = DEMO_ANSWER.match(/\S+\s*/g) ?? [];
  for (let i = 0; i < words.length; i += 3) {
    steps.push([
      110,
      message({
        id: `demo-text-${i}`,
        message_type: "assistant_message",
        otid,
        content: [{ type: "text", text: words.slice(i, i + 3).join("") }],
      }),
    ]);
  }
  steps.push([300, loop("WAITING_ON_INPUT")], [0, { type: "turn_finished" }]);
  return steps;
}

/** The task the demo turn's `cron_create` made, listed first once the turn has run. */
const DEMO_TASK = {
  id: "cron-demo",
  conversation_id: CONVERSATION_TRIP,
  name: "Book Sintra tickets",
  description: "Friday 09:00, once",
  cron: "0 9 * * 5",
  timezone: "UTC",
  recurring: false,
  prompt: "Remind me to book the Sintra palace tickets.",
  status: "active",
  last_fired_at: null,
  fire_count: 0,
  scheduled_for: "2026-10-02T09:00:00Z",
  last_run_outcome: null,
  last_run_error: null,
};
let demoTaskCreated = false;

/** Resolves when the demo turn has sent its last frame. */
let demoTurnDone: Promise<void> = Promise.resolve();

/** Play the demo turn onto `ws`, stamped with the sender's scope and a rising sequence. */
function playDemoTurn(ws: { send(data: string): unknown }, runtime: unknown): void {
  let seq = 100;
  demoTurnDone = (async () => {
    for (const [delay, frame] of demoTurn()) {
      await Bun.sleep(delay);
      seq += 1;
      ws.send(JSON.stringify({ ...frame, runtime, __seq: seq }));
      if ((frame.delta as { tool_call_id?: unknown } | undefined)?.tool_call_id === "demo-call-2") {
        demoTaskCreated = true;
      }
    }
  })();
}

// ── Protocol mock ──────────────────────────────────────────────────────────

/** The reply for one inbound app-server command, keyed by its request id. */
function respondTo(command: Record<string, unknown>): FixturePayload {
  const built = builtinResponseTo(command);
  const override = wsOverrideFor(String(command.type));
  return override === null || !isPayload(built)
    ? built
    : mergeOnto(built as Record<string, unknown>, override);
}

function builtinResponseTo(command: Record<string, unknown>): Record<string, unknown> {
  const requestId = command.request_id;
  const type = command.type;
  const base = { request_id: requestId, success: true };

  switch (type) {
    case "agent_list":
      return { ...base, type: "agent_list_response", agents: AGENTS };
    case "conversation_list": {
      const agentId = String(command.agent_id ?? AGENT_ASSISTANT);
      return {
        ...base,
        type: "conversation_list_response",
        conversations: CONVERSATIONS[agentId] ?? [],
      };
    }
    case "conversation_messages_list": {
      const conversationId = String(command.conversation_id ?? CONVERSATION_TRIP);
      return {
        ...base,
        type: "conversation_messages_list_response",
        messages: MESSAGES[conversationId] ?? [],
      };
    }
    case "conversation_retrieve":
      // What the composer's model button and the model picker mark as current.
      return {
        ...base,
        type: "conversation_retrieve_response",
        conversation: { id: CONVERSATION_TRIP, model: "llama/qwen3-32b" },
      };
    case "list_models":
      return {
        ...base,
        type: "list_models_response",
        entries: MODELS,
        available_handles: MODELS.map((model) => model.handle),
      };
    case "cron_list":
      return {
        ...base,
        type: "cron_list_response",
        tasks: demoActive && demoTaskCreated ? [DEMO_TASK, ...CRON_TASKS] : CRON_TASKS,
      };
    case "list_memory":
      // The tree the Memory pane lists; `--fixture` merges over it, which is how
      // a surface gets proved at scale without editing this file.
      return {
        ...base,
        type: "list_memory_response",
        memfs_enabled: true,
        entries: demoActive ? DEMO_MEMORY : MEMORY_ENTRIES,
      };
    case "memory_history":
      return { ...base, type: "memory_history_response", commits: MEMORY_COMMITS };
    case "get_tree": {
      // Only the agent's own workspace is ever listed; anything else answers the
      // empty tree a real empty folder gets, rather than failing the render.
      const path = String(command.path ?? "");
      return {
        ...base,
        type: "get_tree_response",
        entries: path === WORKSPACE || path === `${WORKSPACE}/` ? FILE_TREE : [],
      };
    }
    case "read_file": {
      const path = String(command.path ?? "");
      if (path.endsWith(".png")) {
        return {
          ...base,
          type: "read_file_response",
          encoding: "base64",
          content: pictureBase64(),
        };
      }
      const reader = FILE_CONTENT[path];
      return reader
        ? { ...base, type: "read_file_response", content: reader() }
        : { ...base, type: "read_file_response", success: false, error: `no such file: ${path}` };
    }
    case "search_branches":
      return { ...base, type: "search_branches_response", branches: GIT_BRANCHES };
    case "secret_list":
      return { ...base, type: "secret_list_response", secrets: AGENT_SECRETS };
    case "app_server_info":
      return { ...base, type: "app_server_info_response", ...APP_SERVER_INFO };
    default:
      // Anything the UI asks for that this mock does not model: answer rather
      // than hang, so a missing case shows up as an empty panel instead of a
      // 30-second timeout in the screenshot run.
      return { ...base, type: `${String(type)}_response` };
  }
}

// ── HTTP + WS server ───────────────────────────────────────────────────────

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".webmanifest": "application/manifest+json",
  ".map": "application/json; charset=utf-8",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
};

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });
}

function serveStatic(pathname: string): Response | null {
  const relative = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
  const file = join(WEB_DIST, relative);
  // Refuse anything that escapes the build directory.
  if (!file.startsWith(WEB_DIST) || !existsSync(file)) return null;
  const body = Bun.file(file);
  return new Response(body, {
    headers: { "content-type": MIME[extname(file)] ?? "application/octet-stream" },
  });
}

/** A URL this server cannot parse names no route, and that is not an error. */
function pathnameOf(url: string): string {
  try {
    return new URL(url).pathname;
  } catch {
    return "";
  }
}

async function handleHttp(request: Request): Promise<Response> {
  const built = await builtinHttp(request);
  const pathname = pathnameOf(request.url);
  const override = httpOverrideFor(pathname);
  if (override === null) return built;
  // A route the caller supplied IS modelled, even if the built-in fixture never
  // heard of it — otherwise the run would fail for the gap it just filled.
  unmodeledRoutes.delete(pathname);
  if (built.status !== 200) return json(override);
  const body = (await built
    .clone()
    .json()
    .catch(() => ({}))) as Record<string, unknown>;
  return json(mergeOnto(body, override));
}

/** A URL's query, or an empty one when the URL cannot be parsed. */
function paramsOf(url: string): URLSearchParams {
  try {
    return new URL(url).searchParams;
  } catch {
    return new URLSearchParams();
  }
}

/**
 * The answers behind the panes the README images do not open — git history, the
 * file tree, runs, skills, Telegram, image generation, updates, the face
 * library. Kept in one map rather than scattered through `builtinHttp`, because
 * each entry exists for one client in `web/src`, named beside it: this is the
 * half of the fixture the catalog is captured from, so a pane missing here is a
 * specimen of nothing.
 *
 * Null means "not mine", and the caller falls through to the unmodelled-route
 * refusal that names the gap.
 */
function paneRoutes(pathname: string, params: URLSearchParams): Response | null {
  if (pathname === "/api/git/repo") {
    // `{ repo, root, branch }` (`lib/git.ts`), and the folder the Files pane has
    // open is always the agent workspace here.
    return json({ repo: true, root: WORKSPACE, branch: GIT_BRANCH });
  }
  if (pathname === "/api/git/log") {
    return json({
      repo: true,
      root: WORKSPACE,
      branch: GIT_BRANCH,
      commits: GIT_COMMITS,
      hasMore: false,
      skip: 0,
      limit: GIT_COMMITS.length,
    });
  }
  if (pathname === "/api/git/commit") {
    return json({ repo: true, root: WORKSPACE, commit: GIT_COMMIT_DETAIL });
  }
  if (pathname === "/api/skills/content") {
    // The browser names a skill by id + source and never a path, so the answer
    // echoes what was asked (`lib/skills.ts` `SkillContent`).
    const id = params.get("id") ?? "trip-planner";
    return json({
      id,
      name: id,
      source: params.get("source") ?? "project",
      path: `skills/${id}/SKILL.md`,
      frontmatter: [
        ["name", id],
        ["description", "Plan the work, then do it in the order written."],
      ],
      body: `\n# ${id}\n\nSteps:\n\n1. Read what is already there.\n2. Change one thing at a time.\n3. Say what the result was.\n`,
      shownBytes: 180,
      totalBytes: 180,
      truncated: false,
    });
  }
  if (pathname === "/api/task-runs") {
    // The Runs pane's subagent list (`lib/task-runs.ts`); `runs` must be an array.
    return json({ runs: TASK_RUNS, next: null, has_more: false });
  }
  if (pathname === "/api/claude/settings") return json({ settings: CLAUDE_SETTINGS });
  if (pathname === "/api/claude/runs") return json({ runs: CLAUDE_RUNS, other: 0 });
  if (pathname.startsWith("/api/claude/runs/")) {
    return json({ run: { ...CLAUDE_RUN_DETAIL, sessionId: pathname.split("/").pop() } });
  }
  if (pathname === "/api/pi/settings") return json(PI_SETTINGS);
  if (pathname === "/api/images/settings") return json(IMAGES_SETTINGS);
  if (pathname === "/api/images/status") return json(IMAGES_STATUS);
  // One route per channel, each answered because `features` below says every token is on.
  // A token-off channel is a 404 (`bff/src/channels/routes.ts`) and then no section at all,
  // so the honest fixture for a section is a deployment that has its token.
  if (pathname === "/api/channels/telegram") return json(TELEGRAM_STATUS);
  if (pathname === "/api/channels/slack") return json(SLACK_STATUS);
  if (pathname === "/api/channels/whatsapp") return json(WHATSAPP_STATUS);
  if (pathname === "/api/updates") return json(UPDATE_STATUS);
  if (pathname === "/api/avatars") {
    // The face library (`lib/agent-flags.ts` `FaceLibrary`): the tiles are the
    // ids, and `/api/avatars/:id` below serves the bytes.
    return json({
      images: [
        {
          id: "alfama-view.png",
          bytes: 51_904,
          mtime: Date.parse("2026-09-27T19:12:00Z"),
          usedBy: [AGENT_ASSISTANT],
        },
        { id: "icon-512.png", bytes: 8_100, mtime: Date.parse("2026-09-20T10:00:00Z"), usedBy: [] },
      ],
      recents: ["🥬", "📚", "🧭"],
    });
  }
  if (pathname === "/api/avatars/recents") return json({ recents: ["🥬", "📚", "🧭"] });
  if (pathname.startsWith("/api/avatars/")) {
    // A saved face's bytes; the same public-safe picture every other surface uses.
    const base64 = pictureBase64();
    if (base64 === "") return json({ error: "no picture to serve" }, 404);
    return new Response(Buffer.from(base64, "base64"), {
      headers: { "content-type": "image/png" },
    });
  }
  return null;
}

async function builtinHttp(request: Request): Promise<Response> {
  const pathname = pathnameOf(request.url);

  if (pathname === "/api/status") {
    // access + signin drive the About panel's "Sign-in" row and Settings →
    // Access. "cf-access" reads as a real deployment; "none" would print
    // "not authenticated".
    return json({
      authenticated: true,
      access: "cloudflared",
      signin: "cf-access",
      setup_required: false,
      // The one fixture field that turns a section off rather than leaving it empty.
      // Every token is on, because `features` read as a whole is the whole feature list:
      // a name left out is a name turned off, and a channel with no token has no Settings
      // section at all — so the only honest fixture for a channel's section is a
      // deployment that runs that channel. Each channel is its own pane now, so no pane
      // stands near the render ceiling `scripts/design-catalog.ts` refuses.
      features: {
        web: true,
        google: true,
        codex: true,
        claude: true,
        pi: true,
        images: true,
        telegram: true,
        slack: true,
        whatsapp: true,
      },
      // The About pane's fact sheet reads its version rows off `/api/status`
      // itself (`bff/src/deployment.ts`), not off the update check.
      version: APP_VERSION,
      components: [{ name: "letta-code", version: LETTA_CODE_VERSION }],
      user: { email: "you@example.com" },
      upstream: {
        state: "connected",
        info: APP_SERVER_INFO,
        generation: 1,
      },
      sessions: 1,
      latest_seq: 12,
    });
  }

  if (pathname === "/api/providers") {
    // A configured provider, so Settings opens on a working install rather than
    // on "no providers yet". `types` stays empty: it only fills the Add form's
    // type menu, which no shot opens.
    return json({ types: [], providers: PROVIDERS, connections: {} });
  }
  if (pathname === "/api/agents/flags") {
    // Faces, so the rail and the header are not two hash-coloured letters: a
    // chosen glyph and tint are what the real pref store holds.
    return json({
      pinned: [],
      archived: [],
      avatars: {
        // Bold silhouettes on a tint they contrast with: at the rail's ~13px a
        // pale glyph on a pale tint reads as a letter, which is the whole thing
        // these faces exist to avoid.
        [AGENT_ASSISTANT]: { glyph: "🥬", tint: "#db4b4b" },
        [AGENT_RESEARCH]: { glyph: "📚", tint: "#e0af68" },
      },
    });
  }
  if (pathname === "/api/turn-errors") return json({ errors: [] });
  if (pathname === "/api/turn-usage") {
    // The real shape is `TurnUsage` (web/src/lib/usage.ts), and `readTurnUsage`
    // refuses anything without numeric promptTokens/completionTokens — so the
    // header gauge reads a filled context instead of "— / 128k".
    return json({
      current: {
        promptTokens: 14_200,
        cachedTokens: 4_200,
        lastPromptTokens: 18_400,
        lastCachedTokens: 4_200,
        cacheReported: true,
        completionTokens: 480,
        reasoningTokens: 0,
        steps: 2,
        contextTokens: 18_400,
      },
    });
  }
  if (pathname === "/api/mcp") return json({ servers: [] });
  if (pathname === "/api/context-size") {
    // The Context sheet's numbers (`ContextAccounting`, web/src/lib/context-size.ts),
    // derived here the way the BFF derives them: a declared 32k window, compaction
    // short of it, and nothing typed by hand — which is what the "automatic" source
    // reads as in the gauge.
    return json({
      context: 32_768,
      source: "declared",
      maxOutput: 4_096,
      compactAt: 28_672,
      window: 30_720,
      typed: { agent: null, conversation: null },
      automatic: null,
    });
  }
  if (pathname === "/api/model-caps") {
    // Declarations the operator would have made for a local endpoint that reports
    // nothing (`ModelCapsStore`). `models` and `endpoints` must both be objects:
    // the reader defaults them, but a missing one is a panel that renders empty.
    return json({
      models: {
        "llama/qwen3-32b": {
          vision: false,
          thinking: true,
          contextWindow: 32_768,
          maxTokens: 4_096,
        },
      },
      endpoints: {},
    });
  }
  if (pathname === "/api/skills") return json({ skills: SKILLS, errors: [] });
  if (pathname === "/api/native-tools") {
    return json({ google: [], bridge: { servers: [], tools: 0, failures: {} } });
  }
  if (pathname === "/api/codex/settings") {
    return json({
      settings: {
        enabled: false,
        mode: "endpoint",
        baseUrl: "http://host.docker.internal:8080/v1",
        model: "gpt-5-codex",
        subscriptionModel: "",
        hasApiKey: false,
        reasoningEffort: null,
        contextWindow: null,
        streamIdleTimeoutSeconds: null,
      },
      suggestedBaseUrl: "http://host.docker.internal:8080/v1",
    });
  }
  if (pathname === "/api/chatgpt") {
    return json({
      state: "signed_out",
      error: null,
      writable: true,
      usedBy: { mainModel: false, codexWorkers: false },
    });
  }
  if (pathname.startsWith("/api/codex/runs")) {
    // `runs` must be an array: CodexRunsList calls `.some()` on it directly,
    // so an absent field takes down the whole React tree, not just this panel.
    return json({ runs: [] });
  }
  if (pathname.startsWith("/api/pi/runs")) {
    // The same shape rule for the remote-pi list, which the header's Runs chip
    // asks for at boot: `fetchPiRuns` reads `body.runs`, and `other` is the count
    // of runs on agents other than the open one.
    return json({ runs: [], other: 0 });
  }
  // Asked at boot (`refreshDeletedConversations`): nothing has been deleted here.
  if (pathname === "/api/conversations/deleted") return json({ ids: [] });
  // The Tasks pane's host-level jobs (`fetchSystemCron`); the fixture has none.
  if (pathname === "/api/system-cron") return json({ jobs: [] });
  if (pathname === "/api/web-tools/settings") return json({ settings: { enabled: false } });
  if (pathname === "/api/web-tools/status") {
    return json({ searxng: "unreachable", ddg: "unreachable", enabled: false });
  }
  if (pathname === "/api/google") {
    return json({
      settings: {
        enabled: false,
        clientId: "",
        hasClientSecret: false,
        permissions: { gmail: null, calendar: null, tasks: null },
        grant: null,
        effective: { gmail: null, calendar: null, tasks: null },
        serving: false,
        needsReconnect: false,
      },
      sidecarUp: false,
      redirectUri: "https://letta.example.com/api/google/oauth/callback",
      writable: true,
    });
  }
  if (pathname.startsWith("/api/agents/step-limit/")) {
    // The Agent tab reads its per-agent model-call limit (`lib/agent-step-limit.ts`);
    // `null` is "none set", which is what a fresh install has. Only asked when a
    // shot opens the Agent tab — the Memory shot is the first that does.
    return json({ limit: null });
  }
  if (pathname.startsWith("/api/agents/tool-access/")) {
    return json({ codex: false, google: "off" });
  }
  const pane = paneRoutes(pathname, paramsOf(request.url));
  if (pane) return pane;
  if (pathname === "/push/vapid-key") return json({ key: "" });
  if (pathname.startsWith("/api/") || pathname.startsWith("/push/")) {
    // Anything else this run does not model. Naming the route is the point: a
    // caller's `.json()` succeeds against a stub and its panel renders empty, so
    // the only honest signal a fixture can give is a failed render that says which
    // shape to add — see `unmodeledRoutes`.
    unmodeledRoutes.add(pathname);
    return json({ error: `screenshots fixture has no route for ${pathname}` }, 500);
  }

  return (
    serveStatic(pathname) ??
    serveStatic("/index.html") ??
    new Response("Not found", { status: 404 })
  );
}

/**
 * Bind the first free port in a high range.
 *
 * `port: 0` (let the OS choose) is the obvious answer and does not work here:
 * Bun reports EADDRINUSE for it in some environments, which turns a
 * screenshot run into a confusing port-conflict error. Scanning a range above
 * the ports this project uses (8080/8090/5173) keeps the harness from ever
 * colliding with a real stack on the same machine.
 */
function serveOnFreePort(
  makeServer: (port: number) => ReturnType<typeof Bun.serve>,
  from: number,
  attempts: number,
): { server: ReturnType<typeof Bun.serve>; port: number } {
  let lastError: unknown = null;
  for (let offset = 0; offset < attempts; offset += 1) {
    const port = from + offset;
    try {
      return { server: makeServer(port), port };
    } catch (error) {
      lastError = error;
    }
  }
  throw new Error(
    `No free port in ${from}-${from + attempts - 1}: ` +
      (lastError instanceof Error ? lastError.message : String(lastError)),
  );
}

const makeServer = (port: number) =>
  Bun.serve<Record<string, never>>({
    port,
    hostname: "127.0.0.1",
    async fetch(request, bunServer) {
      if (new URL(request.url).pathname === "/ws") {
        const ok = bunServer.upgrade(request, { data: {} });
        return ok ? undefined : new Response("upgrade failed", { status: 400 });
      }
      return handleHttp(request);
    },
    websocket: {
      open(ws) {
        ws.send(
          JSON.stringify({
            type: "__bff_hello",
            session_id: "screenshot-session",
            user: { email: "you@example.com" },
            upstream: "connected",
            app_server_info: APP_SERVER_INFO,
            latest_seq: 12,
            active: [],
          }),
        );
      },
      message(ws, raw) {
        let parsed: unknown;
        try {
          parsed = JSON.parse(String(raw));
        } catch {
          return;
        }
        if (!parsed || typeof parsed !== "object") return;
        const command = parsed as Record<string, unknown>;

        if (command.type === "__bff_resume") {
          ws.send(
            JSON.stringify({
              type: "__bff_resume_result",
              from_seq: command.from_seq ?? null,
              latest_seq: 12,
              replayed: 0,
              resync_required: false,
            }),
          );
          return;
        }
        if (command.type === "__bff_watching") return;
        const payload = command.payload as { kind?: unknown } | undefined;
        if (demoActive && command.type === "input" && payload?.kind === "create_message") {
          ws.send(
            JSON.stringify({
              request_id: command.request_id,
              type: "input_accepted",
              accepted: true,
            }),
          );
          playDemoTurn(ws, command.runtime);
          return;
        }

        ws.send(JSON.stringify(respondTo(command)));
      },
    },
  });

const { server } = serveOnFreePort(makeServer, 8200, 40);

if (SERVE_ONLY) {
  if (!existsSync(join(WEB_DIST, "index.html"))) {
    console.error(`No build at ${WEB_DIST}. Run \`bun run build\` first.`);
    process.exit(1);
  }
  // The contract `scripts/design-catalog.ts` reads: the origin on stdout, then nothing.
  // Nothing else prints, so a caller can wait for this line and nothing else.
  console.log(`fixture: ${server.url.origin}`);
  await new Promise<never>(() => {});
}

// ── Capture ────────────────────────────────────────────────────────────────

/** Prefer a system Chromium; fall back to Playwright's own download. */
function chromiumExecutable(): string | undefined {
  const candidates = [
    process.env.CHROME_PATH,
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/usr/bin/google-chrome",
  ].filter((path): path is string => Boolean(path));
  return candidates.find((path) => existsSync(path));
}

/** Page errors seen since a page opened, so a crash after load is attributable. */
const pageErrorsByPage = new WeakMap<Page, string[]>();
const pageNoiseByPage = new WeakMap<Page, string[]>();

/** Start recording uncaught page errors for `page` from now on. */
function trackPageErrors(page: Page): string[] {
  const errors: string[] = [];
  pageErrorsByPage.set(page, errors);
  const noise: string[] = [];
  pageNoiseByPage.set(page, noise);
  page.on("pageerror", (error) => errors.push(`${error.message}\n${error.stack ?? ""}`));
  page.on("console", (msg) => {
    if (msg.type() === "error" || msg.type() === "warning")
      noise.push(`${msg.type()}: ${msg.text()}`);
  });
  return errors;
}

/** Everything the page can say about why it never rendered what was expected. */
function pageDiagnosis(page: Page): string {
  const errors = (pageErrorsByPage.get(page) ?? []).join(" | ") || "(none)";
  const noise = (pageNoiseByPage.get(page) ?? []).slice(0, 8).join(" | ") || "(none)";
  return `page errors: ${errors}\nconsole: ${noise}`;
}

async function open(browser: Browser, viewport: { width: number; height: number }): Promise<Page> {
  const page = await browser.newPage({ viewport });
  trackPageErrors(page);
  await page.goto(`${server.url.origin}/`, { waitUntil: "networkidle" });
  // The transcript arrives over the socket after the shell paints; wait for it
  // rather than a fixed sleep so a slow machine cannot capture a half-built view.
  // `.entry` is one transcript row (MessageList.tsx). Waiting on it proves the
  // socket round trip completed, not just that the shell painted.
  try {
    await page.waitForSelector(".messages .entry", { timeout: 15_000 });
  } catch (error) {
    // A transcript that never arrives is a fixture that stopped matching the
    // client, and a bare timeout says nothing about which half moved.
    const text = await page.evaluate(() => document.body.textContent?.slice(0, 600) ?? "");
    throw new Error(
      `${String(error)}\n${pageDiagnosis(page)}\nvisible text: ${text.replace(/\n+/g, " / ")}`,
    );
  }
  await page.waitForTimeout(400);
  return page;
}

/**
 * Capture one screenshot, refusing to write a blank frame.
 *
 * A React error inside a tab renders nothing at all, and a blank PNG looks
 * exactly like a successful capture until someone opens the README. Asserting
 * on content and surfacing page errors here means a broken fixture fails the
 * run instead of shipping an empty image.
 */
async function shot(page: Page, name: string, contentSelector: string): Promise<void> {
  const pageErrors = pageErrorsByPage.get(page) ?? [];

  const visible = await page
    .locator(contentSelector)
    .first()
    .isVisible()
    .catch(() => false);
  if (!visible) {
    throw new Error(
      `Nothing matched ${contentSelector} for "${name}" — refusing to write a blank ` +
        `screenshot. Page errors: ${pageErrors.join(" | ") || "(none)"}`,
    );
  }
  if (pageErrors.length > 0) {
    throw new Error(`Page errors while capturing "${name}": ${pageErrors.join(" | ")}`);
  }

  const path = join(OUT_DIR, `${name}.png`);
  await page.screenshot({ path });
  console.log(`  wrote ${path}`);
}

/**
 * The README's animated tour: a turn streamed into the trip conversation (a web
 * search, a scheduled reminder, the answer), then the Agent's memory, the Tasks
 * list and Settings, back to the chat. Same mock as the PNGs, so it is as
 * public-safe as they are; the only difference is `demoActive`, which lets the
 * mock answer a sent message with a scripted turn.
 */
async function recordDemo(browser: Browser): Promise<void> {
  demoActive = true;
  try {
    const page = await open(browser, DESKTOP);
    const gif = new GifRecorder(page);
    await gif.hold(1800);

    const composer = page.locator("textarea").first();
    await composer.click();
    // A few characters per frame: a screenshot costs ~80 ms, so one per keystroke
    // made the typing the slowest part of the tour.
    for (let i = 0; i < DEMO_PROMPT.length; i += 5) {
      await page.keyboard.type(DEMO_PROMPT.slice(i, i + 5));
      await gif.snap();
    }
    await gif.hold(500);
    await composer.press("Enter");
    // The turn starts on the send; record until its last frame, then let it settle.
    await page.waitForTimeout(50);
    await gif.recordWhile(demoTurnDone, 30_000, 600);
    await gif.hold(2500);

    await openPane(page, "Agent");
    await page.locator('.section-tabs button:text-is("Memory")').click();
    await page.waitForSelector("ul.memory-tree li", { timeout: 15_000 });
    const expand = page.locator('button.link:text-is("Expand all")');
    if ((await expand.count()) > 0) await expand.first().click();
    await gif.record(400);
    await gif.hold(2500);

    await openPane(page, "Tasks");
    await gif.record(400);
    await gif.hold(2500);

    // Settings' door is the rail's foot cell (see openSettings in ui-check.ts).
    await page.locator("nav.rail .rail-settings-cell").click();
    await page.waitForSelector(".settings-pane", { timeout: 15_000 });
    await gif.record(400);
    await gif.hold(2500);

    await page.keyboard.press("Escape");
    await openPane(page, "Chat");
    await page.waitForSelector(".messages .entry", { timeout: 15_000 });
    await gif.record(400);

    // Same refusal as the PNGs: the last frame must be the transcript, error-free.
    const pageErrors = pageErrorsByPage.get(page) ?? [];
    if (pageErrors.length > 0)
      throw new Error(`Page errors during the demo: ${pageErrors.join(" | ")}`);
    if (!(await page.locator(".messages .entry").first().isVisible())) {
      throw new Error(`The demo did not end on the transcript.\n${pageDiagnosis(page)}`);
    }
    const path = join(OUT_DIR, "demo.gif");
    const bytes = gif.write(path);
    // DEMO_FRAMES=<dir> also writes each frame as a PNG, to review the tour still by still.
    if (process.env.DEMO_FRAMES) gif.dumpFrames(process.env.DEMO_FRAMES);
    console.log(`  wrote ${path} (${gif.frameCount} frames, ${(bytes / 1e6).toFixed(1)} MB)`);
    await page.close();
  } finally {
    demoActive = false;
    demoTaskCreated = false;
  }
}

if (LIST) {
  for (const shot of SHOTS) console.log(`${shot.name}\t${shot.label}`);
  process.exit(0);
}

if (!existsSync(join(WEB_DIST, "index.html"))) {
  console.error(`No build at ${WEB_DIST}. Run \`bun run build\` first.`);
  process.exit(1);
}

mkdirSync(OUT_DIR, { recursive: true });

const executablePath = chromiumExecutable();
console.log(`chromium: ${executablePath ?? "(playwright default)"}`);
const browser = await chromium.launch({
  ...(executablePath ? { executablePath } : {}),
  args: ["--no-sandbox"],
});

try {
  if (render.has("desktop-chat")) {
    const page = await open(browser, DESKTOP);
    await shot(page, "desktop-chat", ".messages .entry");
    await page.close();
  }
  if (render.has("mobile-chat")) {
    const page = await open(browser, PHONE);
    await shot(page, "mobile-chat", ".messages .entry");
    await page.close();
  }
  if (render.has("desktop-settings")) {
    // `?settings=<section>` opens Settings on that section on load
    // (web/src/lib/settings-link.ts), so this needs no clicking.
    const page = await browser.newPage({ viewport: DESKTOP });
    trackPageErrors(page);
    await page.goto(`${server.url.origin}/?settings=providers`, { waitUntil: "networkidle" });
    await page.waitForSelector(".settings-pane", { timeout: 15_000 });
    await page.waitForTimeout(600);
    await shot(page, "desktop-settings", ".settings-pane");
    await page.close();
  }
  if (render.has("agent-memory")) {
    // The Memory pane is a section of the Agent tab, and its size is whatever
    // --fixture injected — which is the whole point of this shot: it is how a
    // surface gets proved at scale (a 178-file tree) without forking this file.
    const page = await open(browser, DESKTOP);
    await openPane(page, "Agent");
    await page.locator('.section-tabs button:text-is("Memory")').click();
    await page.waitForSelector("ul.memory-tree li", { timeout: 15_000 });
    // Folders start folded, so "expand all" is what makes the render a test of
    // the whole tree rather than of its first screen.
    const expand = page.locator('button.link:text-is("Expand all")');
    if ((await expand.count()) > 0) await expand.first().click();
    await page.waitForTimeout(600);
    // The counts the pane prints for itself, quoted so a review can tell 178
    // files from 3 without opening the PNG.
    const counts = (await page.locator(".pane .muted.small").allInnerTexts()).filter((text) =>
      /folder/.test(text),
    );
    console.log(`  memory counts: ${counts.join(" | ") || "(none rendered)"}`);
    await shot(page, "agent-memory", "ul.memory-tree");
    await page.close();
  }
  if (render.has("demo")) await recordDemo(browser);

  /**
   * Settings opened on one section: the same `?settings=<section>` deep link the
   * README's Settings image uses, so no clicking and no extra state.
   */
  async function settingsShot(name: string, section: string): Promise<void> {
    const page = await browser.newPage({ viewport: DESKTOP });
    trackPageErrors(page);
    await page.goto(`${server.url.origin}/?settings=${section}`, { waitUntil: "networkidle" });
    await page.waitForSelector(".settings-pane", { timeout: 15_000 });
    await page.waitForTimeout(500);
    await shot(page, name, ".settings-pane");
    await page.close();
  }

  /** The Agent tab opened on one of its own sections. */
  async function agentShot(name: string, section: string, selector: string): Promise<void> {
    const page = await open(browser, DESKTOP);
    await openPane(page, "Agent");
    await page.locator(`.section-tabs button:text-is("${section}")`).click();
    await page.waitForTimeout(600);
    await shot(page, name, selector);
    await page.close();
  }

  if (render.has("files-history")) {
    // The Files pane and its History sheet together: the listing proves `get_tree`,
    // the sheet proves the log, and the branch name in it is the case the
    // stylesheet must not title-case.
    const page = await open(browser, DESKTOP);
    await openPane(page, "Files");
    await page.waitForSelector(".file-row", { timeout: 15_000 });
    await page.locator('button[title="Browse git history"]').click();
    await page.waitForSelector("ul.git-commits li", { timeout: 15_000 });
    await page.waitForTimeout(400);
    await shot(page, "files-history", "ul.git-commits");
    await page.close();
  }
  if (render.has("agent-skills")) await agentShot("agent-skills", "Skills", ".pane .section-tabs");
  if (render.has("agent-secrets")) await agentShot("agent-secrets", "Secrets", ".section-tabs");
  if (render.has("settings-telegram")) await settingsShot("settings-telegram", "telegram");
  if (render.has("settings-slack")) await settingsShot("settings-slack", "slack");
  if (render.has("settings-images")) await settingsShot("settings-images", "images");
  if (render.has("settings-codex")) await settingsShot("settings-codex", "codex");
  if (render.has("settings-about")) await settingsShot("settings-about", "about");
} finally {
  await browser.close();
  server.stop();
}

console.log(`\nScreenshots in ${OUT_DIR}`);
if (unmodeledRoutes.size > 0) {
  // Named after the PNGs are written, so a run that rendered something still
  // tells you what it had to stub to do it. These are the routes a future render
  // will read a shape off and throw on.
  console.error(
    `\n✗ the fixture modelled none of these routes the client asked for:\n` +
      [...unmodeledRoutes].map((route) => `   - ${route}`).join("\n"),
  );
  process.exit(1);
}
