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

/** What the BFF says about each handle asked about, keyed by handle. */
function stubStatus(answer: Record<string, { served: boolean; hidden: boolean }>): void {
  globalThis.fetch = (async (input: unknown) => {
    // The app fetches a relative path, so there is no origin to resolve against.
    const handle = new URL(String(input), "http://localhost").searchParams.get("handle") ?? "";
    const found = answer[handle] ?? { served: true, hidden: false };
    return Response.json({ ...found, default: null, defaultServed: false });
  }) as unknown as typeof fetch;
}

const row = (h: RenderHandle, title: string) =>
  h.all("button.menu-row").find((el) => el.querySelector(".menu-row-title")?.textContent === title);
const desc = (el: Element | undefined) =>
  el?.querySelector(".menu-row-desc")?.textContent?.trim() ?? "";
const isDisabled = (el: Element | undefined) => el?.hasAttribute("disabled") ?? false;

/** Let the per-handle probes land. */
const wait = () => settle();

async function sheet(published: { prefix: string; model: string }[], picks: string[]) {
  let picked: (string | null)[] = [];
  const h = await mount(
    <DefaultModelSheet
      models={api(picks)}
      published={published}
      current={null}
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
  test("a model nothing serves is listed, says so, and cannot be picked", async () => {
    stubStatus({ "proxy/ghost": { served: false, hidden: false } });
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
    stubStatus({ "proxy/quiet": { served: false, hidden: true } });
    const { h, picked } = await sheet([{ prefix: "proxy", model: "quiet" }], ["llama/qwen"]);
    await settle();

    await wait();
    const quiet = row(h, "quiet");
    expect(isDisabled(quiet)).toBe(false);
    expect(desc(quiet)).toContain("an endpoint answers it");

    await click(quiet!);
    await settle();
    expect(picked()).toEqual(["proxy/quiet"]);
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
