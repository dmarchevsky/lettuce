/**
 * Image generation's four groups, and the one line the section answers in: what the
 * host and the tool amount to is the tinted status line above the groups, not a bare
 * sentence between the fields, and the host's own model list is a group with a count
 * rather than a heading floating over a card.
 *
 * The fake `fetch` answers the four routes the section reads: the settings, the
 * tool's status, the host's model list, and a test draw.
 */
import { afterEach, expect, test } from "bun:test";
import type { ImagesModelsSummary, ImagesSettings, ImagesStatus } from "../lib/images.ts";
import { click, mount, settle, type } from "../test/harness.tsx";
import { ImagesSection } from "./ImagesSection.tsx";
import { ToastLayer } from "./Toast.tsx";

interface Fixture {
  handle: Awaited<ReturnType<typeof mount>>;
  field(label: string): HTMLElement;
  enableToggle(): HTMLElement;
  groupOf(el: HTMLElement): string;
}

function stored(over: Partial<ImagesSettings> = {}): ImagesSettings {
  return {
    enabled: true,
    api: "sd-cpp",
    baseUrl: "http://192.0.2.9:1234",
    hasKey: false,
    model: "flux",
    size: "1024x1024",
    defaults: { steps: null, cfg: null, sampler: null, scheduler: null },
    previewSize: null,
    timeoutMs: 180000,
    ...over,
  };
}

const STATUS: ImagesStatus = {
  enabled: true,
  api: "sd-cpp",
  configured: true,
  baseUrl: "http://192.0.2.9:1234",
  model: "flux",
  size: null,
  hasKey: false,
  modErrors: [],
  modInstalled: true,
};

const MODELS: ImagesModelsSummary = {
  flavor: "sdcpp",
  current: "flux",
  models: [{ id: "flux", label: "Flux.2 [dev]", current: true }],
  samplers: ["euler"],
  schedulers: ["normal"],
  limits: { maxWidth: 1024, maxHeight: 1024, maxBatchCount: null },
  defaults: { steps: 20, cfg: 4, sampler: "euler", scheduler: null, width: 1024, height: 1024 },
  error: null,
};

async function setup(over: Partial<ImagesSettings> = {}): Promise<Fixture> {
  const settings = stored(over);

  const previousFetch = globalThis.fetch;
  globalThis.fetch = (async (url: unknown) => {
    switch (String(url)) {
      case "/api/images/status":
        return Response.json(STATUS);
      case "/api/images/models":
        return Response.json({ summary: MODELS, defaultModel: null });
      default:
        return Response.json({ settings });
    }
  }) as typeof globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = previousFetch;
  });

  const handle = await mount(
    <>
      <ImagesSection />
      <ToastLayer />
    </>,
  );
  await settle();

  return {
    handle,
    field: (label) =>
      handle.all("label.field").find((el) => (el.textContent ?? "").startsWith(label)) ??
      (() => {
        throw new Error(`no field labelled ${label}`);
      })(),
    enableToggle: () =>
      handle
        .all("button.menu-row")
        .find((el) => (el.textContent ?? "").includes("Native image generation")) ??
      (() => {
        throw new Error("no enable toggle");
      })(),
    groupOf: (el) =>
      (el.closest(".pane-section")?.querySelector(".pane-section-title")?.textContent ?? "").trim(),
  };
}

test("the host answer is the status line", async () => {
  const f = await setup();

  // The four groups the section always had, now titled — and the host's list is
  // titled with its own count, which is the count's only place.
  const titles = (handle: Fixture["handle"]) =>
    handle.all(".pane-section-title").map((el) => {
      const count = el.querySelector(".count")?.textContent ?? "";
      return (el.textContent ?? "").replace(count, "").trim();
    });
  expect(titles(f.handle)).toEqual([
    "Endpoint",
    "Models on this host",
    "Generation defaults",
    "Test draw",
  ]);
  expect(f.groupOf(f.enableToggle())).toBe("Endpoint");
  expect(f.groupOf(f.field("Request timeout"))).toBe("Generation defaults");
  expect(f.groupOf(f.field("Prompt"))).toBe("Test draw");
  expect(f.handle.all(".section-note").length).toBe(0);
  expect(f.handle.find(".pane-section-title .count")?.textContent).toBe("1");

  // The answer is the status line, and it is above the groups it reports on.
  const flow = f.handle.all(".pane-status, .pane-section");
  const line = f.handle.find(".pane-status");
  expect(line?.textContent).toBe("Configured & ready.");
  expect(flow.indexOf(line as HTMLElement)).toBe(0);

  // The OpenAI kind has no host list to show, so its groups are the other three.
  const openai = await setup({ api: "openai", model: "flux.1-dev" });
  expect(titles(openai.handle)).toEqual(["Endpoint", "Generation defaults", "Test draw"]);
  openai.handle.unmount();

  f.handle.unmount();
});

function oneWhere(els: HTMLElement[], needle: string, where: string): HTMLElement {
  const el = els.find((node) => (node.textContent ?? "").includes(needle));
  if (!el) throw new Error(`no ${where} containing ${JSON.stringify(needle)}`);
  return el;
}

function modelsOf(handle: { all(sel: string): HTMLElement[] }): HTMLElement {
  return handle
    .all(".pane-section")
    .find((el) =>
      (el.querySelector(".pane-section-title")?.textContent ?? "").startsWith("Models on"),
    ) as HTMLElement;
}

test("a host answer is the status line, not a paragraph", async () => {
  // Two kinds of line sit between the fields, and only one of them is a report.
  // The saved-key note explains a policy, so it is the group's prose; what the host
  // named, and what it wants first, are answers the section reports.
  const f = await setup({ hasKey: true });

  oneWhere(f.handle.all(".section-copy"), "A saved API key stays stored", ".section-copy");

  const hints = oneWhere(f.handle.all(".pane-status"), "Samplers:", ".pane-status");
  expect(hints.getAttribute("role")).toBe("status");
  // The group's title carries its count, so name the group by its words alone.
  expect(
    hints.closest(".pane-section")?.querySelector(".pane-section-title")?.textContent,
  ).toContain("Models on this host");
  expect(f.handle.all("p.muted.small").length).toBe(0);
  f.handle.unmount();

  // An endpoint nobody has typed yet is an answer about the host, not a hint.
  const blank = await setup({ baseUrl: "" });
  const ask = oneWhere(blank.handle.all(".pane-status"), "Set the endpoint URL first", "status");
  expect(ask.closest(".pane-section")?.querySelector(".pane-section-title")?.textContent).toContain(
    "Models on this host",
  );
  blank.handle.unmount();

  // An endpoint typed but not saved reports itself too: the list can only come
  // from the saved host, and that is an answer, not a hint under a field.
  const typed = await setup();
  await type(
    typed.field("Endpoint URL").querySelector("input") as HTMLElement,
    "http://192.0.2.7:4321",
  );
  oneWhere(typed.handle.all(".pane-status"), "Save the new endpoint first", "status");
  expect(typed.handle.all("p.muted.small").length).toBe(0);
  // …and it is the group's only reported line: the sampler hints wait for the saved host.
  expect(modelsOf(typed.handle).querySelectorAll(".pane-status").length).toBe(1);
  typed.handle.unmount();

  // A fresh install has no saved host at all, so a typed endpoint is a change to save
  // rather than a host answer: the group keeps saying one thing, not two.
  const fresh = await setup({ baseUrl: "" });
  await type(
    fresh.field("Endpoint URL").querySelector("input") as HTMLElement,
    "http://192.0.2.7:4321",
  );
  const lines = [...modelsOf(fresh.handle).querySelectorAll(".pane-status")].map((el) =>
    (el.textContent ?? "").trim(),
  );
  expect(lines.length).toBe(1);
  expect(lines[0]).toContain("Save the new endpoint first");
  fresh.handle.unmount();
});

test("the save row lives with the defaults it writes", async () => {
  const f = await setup();
  expect(f.handle.button("Save")).toBeNull();

  // Dirtied from the switch up in Endpoint, the Save still sits with the record it
  // writes — the generation defaults — which is what its row is for.
  await click(f.enableToggle());
  const save = f.handle.button("Save");
  if (!save) throw new Error("dirtying the draft did not offer a Save");
  expect(f.groupOf(save)).toBe("Generation defaults");
  // The row sits in the group whose fields it writes, not the one that got dirty.
  expect(f.groupOf(f.field("Default model (recipe)"))).toBe("Generation defaults");

  const marker = save.parentElement?.querySelector("span");
  if (!marker) throw new Error("the Save has no marker beside it");
  expect(marker.textContent).toBe("Unsaved changes");
  expect(f.groupOf(marker)).toBe("Generation defaults");

  f.handle.unmount();
});
