/**
 * The save model of a drafted Settings section, proved in a mount: the Save exists only while the
 * draft differs from what the server holds, and nothing is written until it is pressed.
 *
 * Codex shipped without either half — its Save was always there and always PUT whatever was on the
 * screen, so a section that had been left alone still offered a write, and an edit could be made and
 * silently kept by pressing nothing. A pure test of the section cannot see either claim: the first is
 * what the footer shows, the second is what never leaves the page. The fake `fetch` below is the
 * whole seam — the section reads and writes one route, so the PUT list is the record of what it sent.
 */
import { afterEach, expect, test } from "bun:test";
import type { CodexSettings } from "../lib/codex.ts";
import { click, mount, settle, type } from "../test/harness.tsx";
import { CodexSection } from "./CodexSection.tsx";
import { ToastLayer } from "./Toast.tsx";

interface Fixture {
  handle: Awaited<ReturnType<typeof mount>>;
  /** Every PUT body the section has sent, in order. */
  puts: unknown[];
  /** The Endpoint URL / Model inputs, by their labels. */
  field(label: string): HTMLElement;
  /** The "Allow Codex workers" toggle row. */
  enableToggle(): HTMLElement;
  save(): HTMLButtonElement | null;
  marker(): string;
}

function stored(over: Partial<CodexSettings> = {}): CodexSettings {
  return {
    enabled: false,
    baseUrl: "http://192.0.2.10:8080/v1",
    model: "qwen3-coder",
    hasApiKey: true,
    reasoningEffort: null,
    contextWindow: null,
    streamIdleTimeoutSeconds: null,
    ...over,
  };
}

async function setup(
  options: { settings?: CodexSettings; suggestedBaseUrl?: string | null } = {},
): Promise<Fixture> {
  const settings = options.settings ?? stored();
  const puts: unknown[] = [];

  const previousFetch = globalThis.fetch;
  globalThis.fetch = (async (_url: unknown, init?: { method?: string; body?: string }) => {
    if ((init?.method ?? "GET") === "PUT") {
      puts.push(JSON.parse(String(init?.body)));
      return Response.json({ settings });
    }
    return Response.json({
      settings,
      suggestedBaseUrl: options.suggestedBaseUrl ?? null,
    });
  }) as typeof globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = previousFetch;
  });

  const handle = await mount(
    <>
      <CodexSection />
      <ToastLayer />
    </>,
  );
  await settle();

  return {
    handle,
    puts,
    field: (label) =>
      handle.all("label.field").find((el) => (el.textContent ?? "").startsWith(label)) ??
      (() => {
        throw new Error(`no field labelled ${label}`);
      })(),
    enableToggle: () =>
      handle
        .all("button.menu-row")
        .find((el) => (el.textContent ?? "").includes("Allow Codex workers")) ??
      (() => {
        throw new Error("no enable toggle");
      })(),
    save: () => handle.button("Save"),
    marker: () => handle.byText("Unsaved changes")?.textContent?.trim() ?? "",
  };
}

test("the Save row appears only with unsaved changes", async () => {
  const f = await setup();

  // Nothing touched: no Save at all, so nothing can be pressed.
  expect(f.save()).toBeNull();
  expect(f.marker()).toBe("");

  // Retyping exactly what is stored is not a change — the draft is compared to the
  // stored settings, not to what was typed.
  await type(f.field("Model").querySelector("input") as HTMLInputElement, "qwen3-coder");
  expect(f.save()).toBeNull();

  // The enable switch is part of the draft like every other field: flipping it alone is enough.
  await click(f.enableToggle());
  const save = f.save();
  expect(save).not.toBeNull();
  expect(save?.disabled).toBe(false);
  expect(f.marker()).toBe("Unsaved changes");

  // Flipping it back is not dirty again: the comparison is to the stored value, both ways.
  await click(f.enableToggle());
  expect(f.save()).toBeNull();
  f.handle.unmount();
});

test("nothing reaches the server until Save is pressed", async () => {
  const f = await setup();

  await click(f.enableToggle());
  await type(
    f.field("Endpoint URL").querySelector("input") as HTMLInputElement,
    "http://192.0.2.20:8080/v1",
  );

  // The draft lives only in the page: an edit that never pressed Save wrote nothing, and
  // undoing it in the page changes that fact retroactively rather than retro-writing.
  await click(f.enableToggle());
  expect(f.puts.length).toBe(0);
});

test("an endpoint the server only suggests is not an unsaved change", async () => {
  // A fresh install: nothing stored, but the BFF offers this machine's own endpoint and the form
  // shows it. The baseline is what the form started from, so the section is still pristine.
  const f = await setup({
    settings: stored({ baseUrl: "", hasApiKey: false }),
    suggestedBaseUrl: "http://192.0.2.10:8080/v1",
  });
  expect((f.field("Endpoint URL").querySelector("input") as HTMLInputElement).value).toBe(
    "http://192.0.2.10:8080/v1",
  );
  expect(f.save()).toBeNull();
  f.handle.unmount();
});

test("the fields sit under the three group titles", async () => {
  const f = await setup();

  const titles = f.handle.all(".pane-section-title").map((el) => (el.textContent ?? "").trim());
  expect(titles).toEqual(["Worker", "Endpoint", "Model behaviour"]);

  // Which group a control belongs to is the DOM, not the eye: markup that drifted
  // out of its `<section>` would read fine and group wrong.
  const groupOf = (el: HTMLElement) =>
    (el.closest(".pane-section")?.querySelector(".pane-section-title")?.textContent ?? "").trim();
  expect(groupOf(f.enableToggle())).toBe("Worker");
  expect(groupOf(f.field("Endpoint URL"))).toBe("Endpoint");
  expect(groupOf(f.field("Stream idle timeout (seconds)"))).toBe("Model behaviour");

  // The grammar's parts, not a neighbour's: the old heading class nowhere, one
  // prose block per group that has prose, and a field hint is a `.field-help`.
  expect(f.handle.all(".section-note").length).toBe(0);
  expect(f.handle.all(".section-copy").length).toBe(2);
  expect(f.field("Context window (tokens)").querySelector(".field-help")?.textContent).toContain(
    "Codex knows only OpenAI",
  );

  f.handle.unmount();
});
