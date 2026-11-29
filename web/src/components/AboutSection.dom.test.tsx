import { afterEach, expect, test } from "bun:test";
import type { UpdateStatus } from "../lib/updates.ts";
import { click, mount, settle } from "../test/harness.tsx";
import { AboutSection } from "./AboutSection.tsx";
import { ToastLayer } from "./Toast.tsx";

/**
 * What About shows about updates — a claim no source read can settle, since it is
 * a mount plus a fetch: the row's word per state, the link, when the button is
 * there to press, and what the switch sends.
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
    /** The `Update` row's value cell, or null when there is no such row. */
    update: () =>
      handle
        .all(".list > li")
        .find((li) => (li.querySelector("span")?.textContent ?? "").trim() === "Update")
        ?.lastElementChild?.textContent?.trim() ?? null,
    link: () => handle.find("a.link"),
    note: () => handle.find(".pad-x .row-between span")?.textContent?.trim() ?? "",
    checkButton: () => handle.button("Check now"),
    toggle: () => handle.find(".menu-row"),
  };
}

test("a newer release reads as its tag, linked to the release page", async () => {
  const f = await setup({ status: "available" });
  expect(f.update()).toBe("v0.52.0-letta_0.34.70 available");
  expect(f.link()?.getAttribute("href")).toBe(
    "https://github.com/dmarchevsky/lettuce/releases/tag/v0.52.0-letta_0.34.70",
  );
  expect(f.note()).toBe("checked 2 h ago");
  f.handle.unmount();
});

test("the newest release, and one that could not be asked, are different words", async () => {
  const current = await setup({ status: "current" });
  expect(current.update()).toBe("up to date");
  expect(current.note()).toBe("checked 2 h ago");
  current.handle.unmount();

  const failed = await setup({ status: "unreachable" });
  expect(failed.update()).toBe("couldn't check");
  // The previous answer is kept rather than blanked, but the word says it is stale.
  expect(failed.note()).toBe("checked 2 h ago");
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
  const row = () =>
    handle
      .all(".list > li")
      .find((li) => (li.querySelector("span")?.textContent ?? "").trim() === "Update")
      ?.lastElementChild?.textContent?.trim() ?? null;
  expect(row()).toBe("checking…");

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

test("switched off, the row is gone and only the switch is left", async () => {
  const f = await setup({ status: "off" });
  expect(f.update()).toBeNull();
  expect(f.checkButton()).toBeNull();
  expect(f.toggle()?.getAttribute("aria-pressed")).toBe("false");
  f.handle.unmount();
});

test("`Check now` asks again and shows the new answer", async () => {
  const f = await setup({ status: "current", afterCheck: STATES.available });
  expect(f.update()).toBe("up to date");
  await click(f.checkButton()!);
  await settle();
  expect(f.calls.some((c) => c.path === "/api/updates/check" && c.method === "POST")).toBe(true);
  expect(f.update()).toBe("v0.52.0-letta_0.34.70 available");
  f.handle.unmount();
});

test("the switch sends the field the BFF accepts, and the row follows it", async () => {
  const f = await setup({ status: "current" });
  expect(f.toggle()?.getAttribute("aria-pressed")).toBe("true");
  await click(f.toggle()!);
  await settle();
  const put = f.calls.find((c) => c.method === "PUT");
  expect(put?.path).toBe("/api/updates/settings");
  expect(JSON.parse(String(put?.body))).toEqual({ checkEnabled: false });
  expect(f.update()).toBeNull();
  f.handle.unmount();
});

test("a BFF that will not answer still renders the fact sheet, and says nothing about updates", async () => {
  const f = await setup({ failing: true });
  expect(f.update()).toBeNull();
  // No answer means no knowledge, so the switch stays out too rather than claiming
  // a setting nobody read.
  expect(f.toggle()).toBeNull();
  expect(f.handle.text(".list")).toContain("lettuce");
  f.handle.unmount();
});
