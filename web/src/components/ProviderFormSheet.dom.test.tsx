/**
 * The provider form's **Fetch models**, mounted: what the endpoint says it serves
 * now replaces the list, and what it dropped does not vanish.
 *
 * The second case is the one that matters. An id the endpoint stopped serving has
 * to stay visible and unticked with a line saying what saving will do — a form that
 * quietly deletes a model the operator never chose to remove is worse than one that
 * says nothing, and a failed fetch must leave the list exactly as it was found.
 */
import { describe, expect, test } from "bun:test";
import { click, mount, type RenderHandle, settle } from "../test/harness.tsx";
import { ProviderFormSheet } from "./ProviderFormSheet.tsx";
import { ToastLayer } from "./Toast.tsx";

const EDITING = {
  prefix: "llama",
  name: "llama 3b",
  type: "openai-compatible",
  api: "openai-completions",
  scope: "local" as const,
  baseUrl: "http://host.docker.internal:8080/v1",
  models: ["qwen3-14b", "qwen2-7b"],
  heldBack: [] as string[],
  hasKey: true,
  headerNames: [],
};

function stubProbe(answer: { ok: boolean; body: unknown }): void {
  globalThis.fetch = (async () =>
    answer.ok
      ? Response.json(answer.body)
      : new Response("401 Unauthorized — the key was rejected", {
          status: 401,
        })) as unknown as typeof globalThis.fetch;
}

async function form(): Promise<RenderHandle> {
  const handle = await mount(
    <>
      <ProviderFormSheet
        types={[]}
        editing={EDITING}
        onClose={() => {}}
        onSaved={() => {}}
        onConnected={() => {}}
      />
      <ToastLayer />
    </>,
  );
  await settle();
  return handle;
}

const button = (h: RenderHandle, label: string) =>
  h.all("button").find((el) => el.textContent?.trim().includes(label));

/** A model row of the form, by its id. */
const row = (h: RenderHandle, id: string) =>
  h
    .all("ul.menu-list button.menu-row")
    .find((el) => el.querySelector(".menu-row-title")?.textContent?.trim() === id);

const desc = (el: Element | undefined) =>
  el?.querySelector(".menu-row-desc")?.textContent?.trim() ?? "";

/** The model rows in render order — what a reordering bug would show up here. */
const titles = (h: RenderHandle) =>
  h.all("ul.menu-list button.menu-row .menu-row-title").map((el) => el.textContent?.trim() ?? "");

/** Whether a model row is ticked (the chip box, not a native checkbox). */
const ticked = (h: RenderHandle, id: string) =>
  row(h, id)?.querySelector(".menu-row-box")?.classList.contains("on") ?? false;

const text = (h: RenderHandle) =>
  h
    .all("*")
    .map((el) => el.textContent ?? "")
    .join(" ");

describe("Fetch models in the provider form", () => {
  test("it replaces the list and says what the endpoint stopped serving", async () => {
    stubProbe({ ok: true, body: { models: ["qwen3-14b", "gemma3n"], skipped: [] } });
    const h = await form();

    await click(button(h, "Fetch models")!);
    await settle();

    // The id the endpoint gained is in the list, ticked, and says it is new here.
    expect(row(h, "gemma3n")).toBeDefined();
    expect(desc(row(h, "gemma3n"))).toContain("new on this endpoint");
    // The one it dropped is not silently gone: kept in sight, apart, unticked, with
    // what saving does about it.
    expect(text(h)).toContain("No longer served");
    expect(desc(row(h, "qwen2-7b"))).toContain("stops being offered when you save");
  });

  test("a failed fetch keeps the list and says what the endpoint said", async () => {
    stubProbe({ ok: false, body: null });
    const h = await form();

    await click(button(h, "Fetch models")!);
    await settle();

    // The key's own words, because it is the operator's to read — and the list is
    // the one they opened the form with, not an empty one.
    expect(h.text(".toast")).toContain("the key was rejected");
    expect(row(h, "qwen3-14b")).toBeDefined();
    expect(row(h, "qwen2-7b")).toBeDefined();
    expect(text(h)).not.toContain("No longer served");
  });

  test("a model serving again after being held back stays held back", async () => {
    // The operator unticked it and saved. The endpoint still serves it, so a fetch must
    // not publish it behind their back: it is the one row they said no to.
    stubProbe({ ok: true, body: { models: ["qwen3-14b", "qwen2-7b"], skipped: [] } });
    const handle = await mount(
      <>
        <ProviderFormSheet
          types={[]}
          editing={{ ...EDITING, models: ["qwen3-14b"], heldBack: ["qwen2-7b"] }}
          onClose={() => {}}
          onSaved={() => {}}
          onConnected={() => {}}
        />
        <ToastLayer />
      </>,
    );
    await settle();

    await click(button(handle, "Fetch models")!);
    await settle();

    expect(ticked(handle, "qwen3-14b")).toBe(true);
    expect(ticked(handle, "qwen2-7b")).toBe(false);
    // No line of its own: the empty box in the row the operator left it in is the
    // whole statement, and a sentence under eight models was noise.
    expect(desc(row(handle, "qwen2-7b"))).toBe("");
  });
});

describe("A model left unticked stays on the provider", () => {
  /** The save body, captured the way the sheet sends it. */
  let saved: Record<string, unknown> | null = null;

  function stubSave(): void {
    saved = null;
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (typeof init?.body === "string") saved = JSON.parse(init.body) as Record<string, unknown>;
      return Response.json({ provider: { ...EDITING }, mod: "reloaded", moved: 1 });
    }) as unknown as typeof globalThis.fetch;
  }

  const held = () =>
    mount(
      <>
        <ProviderFormSheet
          types={[]}
          editing={{ ...EDITING, models: ["qwen3-14b"], heldBack: ["qwen2-7b"] }}
          onClose={() => {}}
          onSaved={() => {}}
          onConnected={() => {}}
        />
        <ToastLayer />
      </>,
    );

  test("ticking and unticking never moves a row", async () => {
    // The complaint behind this one: unticking used to send the model to the bottom of
    // the list, so the row you had just pressed was somewhere else when you went back.
    stubSave();
    const h = await form();
    await settle();

    expect(titles(h)).toEqual(["qwen3-14b", "qwen2-7b"]);
    await click(row(h, "qwen3-14b")!);
    await settle();
    expect(titles(h)).toEqual(["qwen3-14b", "qwen2-7b"]);
    expect(ticked(h, "qwen3-14b")).toBe(false);

    await click(row(h, "qwen3-14b")!);
    await settle();
    expect(titles(h)).toEqual(["qwen3-14b", "qwen2-7b"]);
    expect(ticked(h, "qwen3-14b")).toBe(true);
  });

  test("a held-back row keeps its place too, and the save still says held back", async () => {
    stubSave();
    const h = await held();
    await settle();

    // The stored order is published-then-held: the held one sits where the operator left
    // it, not demoted to the end of the list.
    expect(titles(h)).toEqual(["qwen3-14b", "qwen2-7b"]);
    await click(button(h, "Save")!);
    await settle();
    expect(saved?.models).toEqual(["qwen3-14b"]);
    expect(saved?.heldBack).toEqual(["qwen2-7b"]);
  });

  test("it is still in the list, unticked, with no probe asked for it", async () => {
    stubSave();
    const h = await held();
    await settle();

    // The complaint this answers: unchecking used to delete the row, so changing your
    // mind meant fetching the whole list again.
    expect(row(h, "qwen2-7b")).toBeDefined();
    expect(ticked(h, "qwen2-7b")).toBe(false);
    expect(desc(row(h, "qwen2-7b"))).toBe("");
    expect(ticked(h, "qwen3-14b")).toBe(true);
  });

  test("ticking it again publishes it, and the save says so", async () => {
    stubSave();
    const h = await held();
    await settle();

    await click(row(h, "qwen2-7b")!);
    await settle();
    await click(button(h, "Save")!);
    await settle();

    expect(saved).not.toBeNull();
    expect(saved?.models).toEqual(["qwen3-14b", "qwen2-7b"]);
    expect(saved?.heldBack).toEqual([]);
  });

  test("leaving it unticked saves it as held back, not as published or gone", async () => {
    stubSave();
    const h = await held();
    await settle();

    await click(button(h, "Save")!);
    await settle();

    expect(saved?.models).toEqual(["qwen3-14b"]);
    // Not offered, and not deleted: the record keeps it so the next Edit lists it.
    expect(saved?.heldBack).toEqual(["qwen2-7b"]);
    // And the move it caused is said out loud, not left for the operator to discover.
    expect(h.text(".toast")).toContain("1 agent moved to the default model");
  });
});
