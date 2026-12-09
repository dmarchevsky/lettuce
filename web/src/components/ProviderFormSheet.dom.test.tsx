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
});
