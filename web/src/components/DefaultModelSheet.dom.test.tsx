/**
 * The default-model sheet, mounted: what you may point the fallback at.
 *
 * The claim here is the one the pane cannot make from its own list — that a model a
 * provider publishes but nothing answers is not a fallback yet. A fallback that is
 * dead when it is needed is worse than no fallback, so the row is there, it says why,
 * and it cannot be picked. And a row the BFF vouches for stays pickable even though
 * the browser's served list has no row for it, because a model a connection left out
 * of its picks is missing from that list and still answers.
 */
import { afterEach, describe, expect, test } from "bun:test";
import type { ModelEntry, ModelsApi } from "../state/use-models.ts";
import { click, mount, type RenderHandle, settle } from "../test/harness.tsx";
import { DefaultModelSheet } from "./DefaultModelSheet.tsx";

function entry(handle: string): ModelEntry {
  const [, label] = split(handle);
  return {
    id: handle,
    handle,
    label,
    description: "",
    reasoningEffort: null,
    levels: [],
  };
}

function split(handle: string): [string, string] {
  const cut = handle.indexOf("/");
  return [handle.slice(0, cut), handle.slice(cut + 1)];
}

function api(handles: string[]): ModelsApi {
  return {
    models: handles.map(entry),
    availability: "filtered",
    loading: false,
    error: null,
    providers: [],
    aliases: {},
    refresh: async () => {},
  };
}

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

/**
 * The BFF's one batch answer, as a table of what an endpoint answers: a handle missing
 * from `alive` is one nothing serves, and the route is asked once for the whole list.
 */
function stubServed(alive: string[]): void {
  globalThis.fetch = (async (input: unknown) => {
    const url = new URL(String(input), "http://localhost");
    const asked = url.searchParams.getAll("handle");
    return Response.json({ served: asked.filter((handle) => alive.includes(handle)) });
  }) as unknown as typeof fetch;
}

const row = (h: RenderHandle, title: string) =>
  h.all("button.menu-row").find((el) => el.querySelector(".menu-row-title")?.textContent === title);
const desc = (el: Element | undefined) =>
  el?.querySelector(".menu-row-desc")?.textContent?.trim() ?? "";
const isDisabled = (el: Element | undefined) => el?.hasAttribute("disabled") ?? false;

/** Let the per-handle probes land. */
const wait = () => settle();

async function sheet(
  published: { prefix: string; model: string }[],
  picks: string[],
  heldBack: string[] = [],
  current: string | null = null,
) {
  const picked: (string | null)[] = [];
  const h = await mount(
    <DefaultModelSheet
      models={api(picks)}
      published={published}
      heldBack={heldBack}
      current={current}
      onPick={(handle) => {
        picked.push(handle);
      }}
      onClose={() => {}}
    />,
  );
  await settle();
  return { h, picked: () => picked };
}

describe("Choosing the default model", () => {
  test("a model left out on the provider is not in the list at all", async () => {
    // The operator's complaint, twice over: the endpoint still answers for a model they
    // unticked, so the served list offered it as a fallback. Leaving it out on the
    // provider is a decision, and the fallback is not where it slips back in.
    stubServed(["proxy/kept"]);
    const { h } = await sheet(
      [{ prefix: "proxy", model: "kept" }],
      ["proxy/kept", "proxy/dropped"],
      ["proxy/dropped"],
    );
    await wait();
    expect(row(h, "dropped")).toBeUndefined();
    expect(row(h, "kept")).toBeDefined();
  });

  test("a default that was left out is not offered back by the sheet either", async () => {
    // The row a model sheet keeps — "your handle, though it is not in the list" — would
    // hand the excluded model straight back, which is the whole thing being refused.
    stubServed(["proxy/kept"]);
    const { h } = await sheet(
      [{ prefix: "proxy", model: "kept" }],
      ["proxy/kept", "proxy/dropped"],
      ["proxy/dropped"],
      "proxy/dropped",
    );
    await wait();
    expect(h.el.textContent).not.toContain("dropped");
    expect(h.el.textContent).not.toContain("not in the list");
  });

  test("a model nothing serves is listed, says so, and cannot be picked", async () => {
    stubServed([]);
    const { h, picked } = await sheet([{ prefix: "proxy", model: "ghost" }], ["llama/qwen"]);
    await settle();

    const ghost = row(h, "ghost");
    expect(ghost).toBeDefined();
    expect(desc(ghost)).toContain("nothing is serving it");
    expect(isDisabled(ghost)).toBe(true);

    await click(ghost!);
    await settle();
    expect(picked()).toEqual([]);
  });

  test("one an endpoint answers is pickable even when the list has no row for it", async () => {
    // Left out of a connection's picks: absent from the browser's list, and served.
    stubServed(["proxy/quiet"]);
    const { h, picked } = await sheet([{ prefix: "proxy", model: "quiet" }], ["llama/qwen"]);
    await settle();

    await wait();
    const quiet = row(h, "quiet");
    expect(isDisabled(quiet)).toBe(false);
    // Understated on purpose: the BFF counts a handle a connection still lists, and the
    // row will not claim an endpoint was probed when it was not.
    expect(desc(quiet)).toBe("your provider publishes it");

    await click(quiet!);
    await settle();
    expect(picked()).toEqual(["proxy/quiet"]);
  });

  test("nothing can be picked while the answer is on its way", async () => {
    // The gap this pins: a click that lands before the probe returns would save a
    // default nothing answers, so the rows start held and the answer only ever opens
    // them. A test that only stubs an instant answer cannot see this window.
    let release!: (served: string[]) => void;
    const answer = new Promise<string[]>((resolve) => {
      release = resolve;
    });
    globalThis.fetch = (async () =>
      Response.json({ served: await answer })) as unknown as typeof fetch;

    const { h, picked } = await sheet([{ prefix: "proxy", model: "later" }], ["llama/qwen"]);
    await settle();
    expect(desc(row(h, "later"))).toContain("checking");
    await click(row(h, "later")!);
    await settle();
    expect(picked()).toEqual([]);

    release(["proxy/later"]);
    await wait();
    expect(isDisabled(row(h, "later"))).toBe(false);
    await click(row(h, "later")!);
    await settle();
    expect(picked()).toEqual(["proxy/later"]);
  });

  test("a probe that says nothing blocks nothing", async () => {
    // The route is down: a served model must not be called dead by a failed request.
    globalThis.fetch = (async () => {
      throw new Error("offline");
    }) as unknown as typeof fetch;
    const { h, picked } = await sheet([{ prefix: "proxy", model: "mystery" }], ["llama/qwen"]);
    await settle();
    await wait();

    await click(row(h, "mystery")!);
    await settle();
    expect(picked()).toEqual(["proxy/mystery"]);
  });
});
