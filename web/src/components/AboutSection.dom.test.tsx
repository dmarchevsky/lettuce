import { afterEach, expect, test } from "bun:test";
import type { UpdateStatus } from "../lib/updates.ts";
import { click, mount, settle } from "../test/harness.tsx";
import { AboutSection } from "./AboutSection.tsx";
import { ToastLayer } from "./Toast.tsx";

/**
 * What About shows about updates — a claim no source read can settle, since it is
 * a mount plus a fetch: the row's word per state, the link, when the button is
 * there to press, and what the switch sends. All of it is one row now, so all of it
 * is read out of `.update-row`.
 */

const BASE = {
  enabled: true,
  asked: true,
  running: "v0.51.1-letta_0.34.70+e41026bd",
  tag: "v0.51.1-letta_0.34.70",
  latest: null,
  url: null,
  checked_at: null,
  error: null,
};

const twoHoursAgo = new Date(Date.now() - 2 * 60 * 60_000).toISOString();

const STATES = {
  available: {
    ...BASE,
    state: "available",
    latest: "v0.52.0-letta_0.34.70",
    url: "https://github.com/dmarchevsky/lettuce/releases/tag/v0.52.0-letta_0.34.70",
    checked_at: twoHoursAgo,
  },
  current: { ...BASE, state: "current", latest: BASE.tag, checked_at: twoHoursAgo },
  unreachable: {
    ...BASE,
    state: "unreachable",
    latest: "v0.52.0-letta_0.34.70",
    url: "https://github.com/dmarchevsky/lettuce/releases/tag/v0.52.0-letta_0.34.70",
    checked_at: twoHoursAgo,
    error: "GitHub answered 503",
  },
  unknown: { ...BASE, state: "unknown", checked_at: twoHoursAgo },
  development: { ...BASE, state: "development", tag: null },
  off: { ...BASE, state: "off", enabled: false },
} satisfies Record<string, UpdateStatus>;

type StateName = keyof typeof STATES;

interface Options {
  /** The status `/api/updates` answers with; a string picks one of `STATES`. */
  status?: UpdateStatus | StateName;
  /** What `Check now` answers with. */
  afterCheck?: UpdateStatus;
  /** Refuse every request, the way an unreachable BFF would. */
  failing?: boolean;
}

async function setup(options: Options = {}) {
  const calls: { path: string; method: string; body?: string }[] = [];
  let current: UpdateStatus =
    typeof options.status === "string"
      ? STATES[options.status]
      : (options.status ?? STATES.current);
  const previous = globalThis.fetch;
  globalThis.fetch = (async (input: unknown, init?: { method?: string; body?: string }) => {
    const path = String(input);
    const method = init?.method ?? "GET";
    calls.push({ path, method, body: init?.body });
    if (options.failing) throw new Error("offline");
    if (method === "POST") current = options.afterCheck ?? current;
    if (method === "PUT") {
      const body = JSON.parse(String(init?.body)) as { checkEnabled: boolean };
      current = {
        ...current,
        enabled: body.checkEnabled,
        state: body.checkEnabled ? "current" : "off",
      };
    }
    return Response.json(current);
  }) as typeof globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = previous;
  });

  const handle = await mount(
    <>
      <AboutSection
        user={{ email: "owner@example.com" }}
        signin="password"
        version={BASE.running}
      />
      <ToastLayer />
    </>,
  );
  await settle();
  return {
    handle,
    calls,
    /** The update row, or null when there is nothing to say about updates. */
    row: () => handle.find(".update-row"),
    /** What the row answers, in words (the tag or the state word). */
    update: () => handle.find(".update-row .update-value")?.textContent?.trim() ?? null,
    link: () => handle.find(".update-row .update-value a"),
    checkButton: () => handle.button("Check now"),
    /** The switch: a box the app draws, never a native checkbox. */
    toggle: () => handle.find(".update-switch"),
    /** Everything after the label, in order: what one row has to hold. */
    tail: () => handle.find(".update-row .update-tail")?.textContent?.trim() ?? null,
  };
}

test("one row holds the answer, the way to re-ask and the switch", async () => {
  const f = await setup({ status: "available" });
  expect(f.row()?.className).toContain("update-row");
  expect(f.tail()).toBe("v0.52.0-letta_0.34.70Check now");
  // The box is a button that says its state with aria-pressed, like every other
  // box in the app; there is no platform checkbox anywhere in the DOM.
  expect(f.toggle()?.getAttribute("aria-pressed")).toBe("true");
  // The sentence the row no longer shows is still sayable: named to a reader, and
  // told to anyone who hovers.
  expect(f.toggle()?.getAttribute("aria-label")).toBe("Ask GitHub for a newer release");
  expect(f.toggle()?.getAttribute("title")).toBe(
    "Ask GitHub for a newer release — one request every six hours at most; nothing is downloaded",
  );
  // The app has no native checkbox anywhere, and this row is no exception.
  expect(f.handle.all("input[type=checkbox]").length).toBe(0);
  f.handle.unmount();
});

test("a newer release is the linked tag and nothing else", async () => {
  const f = await setup({ status: "available" });
  expect(f.update()).toBe("v0.52.0-letta_0.34.70");
  expect(f.link()?.getAttribute("href")).toBe(
    "https://github.com/dmarchevsky/lettuce/releases/tag/v0.52.0-letta_0.34.70",
  );
  // No `available` word beside it, and the age is the button's tooltip, not a line.
  expect(f.link()?.getAttribute("title")).toBe("v0.52.0-letta_0.34.70");
  expect(f.checkButton()?.getAttribute("title")).toBe("checked 2 h ago");
  f.handle.unmount();
});

test("the newest release, and one that could not be asked, are different words", async () => {
  const current = await setup({ status: "current" });
  expect(current.update()).toBe("up to date");
  expect(current.link()).toBeNull();
  current.handle.unmount();

  const failed = await setup({ status: "unreachable" });
  expect(failed.update()).toBe("couldn't check");
  // The previous answer is kept rather than blanked, but the word says it is stale.
  expect(failed.checkButton()?.getAttribute("title")).toBe("checked 2 h ago");
  failed.handle.unmount();
});

test("an answer neither side can order reads as not checked, not as up to date", async () => {
  const f = await setup({ status: "unknown" });
  expect(f.update()).toBe("couldn't check");
  f.handle.unmount();
});

test("the first read shows that something is happening rather than a hole", async () => {
  // A fetch that has not answered yet: the cold cache is the case a visitor sees
  // as a missing row for up to ten seconds.
  const previous = globalThis.fetch;
  let release: ((value: Response) => void) | null = null;
  globalThis.fetch = (() =>
    new Promise<Response>((resolve) => (release = resolve))) as unknown as typeof globalThis.fetch;
  const handle = await mount(
    <AboutSection user={{ email: "owner@example.com" }} signin="password" version={BASE.running} />,
  );
  await settle();
  const row = () => handle.find(".update-row .update-value")?.textContent?.trim() ?? null;
  expect(row()).toBe("checking…");
  // Nothing has been said about the switch, so the row does not show one.
  expect(handle.find(".update-switch")).toBeNull();

  await settle(() => release?.(Response.json({ ...STATES.current, asked: true })));
  expect(row()).toBe("up to date");
  globalThis.fetch = previous;
  handle.unmount();
});

test("a press the throttle answered from the cache says GitHub was not asked", async () => {
  const f = await setup({ status: "current" });
  // The forced answer comes back with `asked: false`, which is how the button
  // learns it spent no request.
  globalThis.fetch = (async () =>
    Response.json({ ...STATES.current, asked: false })) as unknown as typeof globalThis.fetch;
  await click(f.checkButton()!);
  await settle();
  expect(f.handle.find(".toast")?.textContent ?? "").toContain("Already asked");
  f.handle.unmount();
});

test("a build with no release tag says so and offers nothing to press", async () => {
  const f = await setup({ status: "development" });
  expect(f.update()).toBe("development build");
  expect(f.checkButton()).toBeNull();
  expect(f.calls.some((c) => c.method === "POST")).toBe(false);
  f.handle.unmount();
});

test("switched off, the row keeps its place with no word and no button", async () => {
  const f = await setup({ status: "off" });
  // Nothing in words: the empty box is the whole statement, and a forced read
  // answers `off`, so a button would promise nothing.
  expect(f.row()).not.toBeNull();
  expect(f.update()).toBe("");
  expect(f.checkButton()).toBeNull();
  expect(f.toggle()?.getAttribute("aria-pressed")).toBe("false");
  f.handle.unmount();
});

test("saving the switch does not claim GitHub is being asked", async () => {
  // The row says `checking…` while a check is in flight, because that is what is
  // happening. Saving the switch is not, so the answer stays as it was.
  const previous = globalThis.fetch;
  let release: ((value: Response) => void) | null = null;
  let asks = 0;
  globalThis.fetch = (async () => {
    asks += 1;
    if (asks === 1) return Response.json(STATES.current);
    return new Promise<Response>((resolve) => (release = resolve));
  }) as unknown as typeof globalThis.fetch;
  const handle = await mount(
    <AboutSection user={{ email: "owner@example.com" }} signin="password" version={BASE.running} />,
  );
  await settle();
  const answer = () => handle.find(".update-row .update-value")?.textContent?.trim() ?? null;
  expect(answer()).toBe("up to date");
  await click(handle.find(".update-switch")!);
  await settle();
  expect(answer()).toBe("up to date");
  await settle(() => release?.(Response.json({ ...STATES.current, enabled: false, state: "off" })));
  expect(answer()).toBe("");
  globalThis.fetch = previous;
  handle.unmount();
});

test("`Check now` asks again and shows the new answer", async () => {
  const f = await setup({ status: "current", afterCheck: STATES.available });
  expect(f.update()).toBe("up to date");
  await click(f.checkButton()!);
  await settle();
  expect(f.calls.some((c) => c.path === "/api/updates/check" && c.method === "POST")).toBe(true);
  expect(f.update()).toBe("v0.52.0-letta_0.34.70");
  f.handle.unmount();
});

test("the switch sends the field the BFF accepts and the row follows it", async () => {
  const f = await setup({ status: "current" });
  expect(f.toggle()?.getAttribute("aria-pressed")).toBe("true");
  await click(f.toggle()!);
  await settle();
  const put = f.calls.find((c) => c.method === "PUT");
  expect(put?.path).toBe("/api/updates/settings");
  expect(JSON.parse(String(put?.body))).toEqual({ checkEnabled: false });
  expect(f.update()).toBe("");
  expect(f.toggle()?.getAttribute("aria-pressed")).toBe("false");
  f.handle.unmount();
});

test("the version facts are rows of a titled group", async () => {
  const f = await setup({ status: "current" });

  // The same row shape Access and Sign-in use: label … value, read-only, under a
  // name. Four of them here — signed-in, sign-in method, the version and update.
  const rows = f.handle.all("ul.list > li.row-between.pad");
  expect(rows.length).toBe(4);
  for (const row of rows) {
    expect(
      row.closest(".pane-section")?.querySelector(".pane-section-title")?.textContent?.trim(),
    ).toBe("This install");
    // Not the object-row shape, which is for a list whose rows carry verbs.
    expect(row.querySelector(".row.static")).toBeNull();
  }

  // Each row is a label and a value, in that order.
  const pairs = rows.map((row) => {
    const [label, value] = Array.from(row.children) as HTMLElement[];
    return `${label?.textContent?.trim() ?? "?"} = ${value?.textContent?.replace(/\s+/g, " ").trim() ?? "?"}`;
  });
  expect(pairs).toEqual([
    "Signed in as = owner@example.com",
    "Sign-in = Password",
    `lettuce = ${BASE.running}`,
    "Update = up to dateCheck now",
  ]);
  expect(f.handle.all(".section-note").length).toBe(0);

  f.handle.unmount();
});

test("a BFF that will not answer still renders the fact sheet, and says nothing about updates", async () => {
  const f = await setup({ failing: true });
  expect(f.row()).toBeNull();
  // No answer means no knowledge, so the switch stays out too rather than claiming
  // a setting nobody read.
  expect(f.toggle()).toBeNull();
  expect(f.handle.text(".list")).toContain("lettuce");
  f.handle.unmount();
});
