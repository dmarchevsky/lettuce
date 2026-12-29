/**
 * Settings → Providers & models, mounted: the two verbs this pane is about.
 *
 * The refresh is the claim no source read can settle — that pressing it says what
 * it found in words, and that while it is asking the pane says so rather than
 * looking idle. And the default model row has to show what is stored, since a
 * fallback nobody can see is a fallback nobody trusts.
 *
 * `/api/providers` answers with one provider of ours, so the busy line can count
 * exactly one endpoint, and the refresh answer is the one the BFF would send for
 * an endpoint that gained two models and lost one.
 */
import { describe, expect, test } from "bun:test";
import type { SessionApi } from "../state/use-session.ts";
import { click, mount, pick, type RenderHandle, settle } from "../test/harness.tsx";
import { ProvidersSection } from "./ProvidersSection.tsx";
import { ToastLayer } from "./Toast.tsx";

const PROVIDER = {
  prefix: "llama",
  name: "llama 3b",
  type: "openai-compatible",
  api: "openai-completions",
  scope: "local",
  baseUrl: "http://host.docker.internal:8080/v1",
  models: ["qwen3-14b", "qwen2-7b"],
  heldBack: [] as string[],
  hasKey: false,
  headerNames: [],
};

/** Every `list_models` body sent, so a test can see the list being re-read. */
const listed: unknown[] = [];

const session = {
  ready: true,
  request: async (type: string, body?: unknown) => {
    if (type === "list_connect_providers") return { success: true, providers: [] };
    listed.push(body);
    return { entries: [], available_handles: [] };
  },
  send: () => {},
} as unknown as SessionApi;

/** Answer each route the pane fetches; `refresh` may be a promise a test holds open. */
function stubFetch(routes: {
  defaultModel?: string | null;
  /** What the BFF has stored, and how it answers a save of another. */
  defaultEffort?: string;
  saveEffort?: (body: unknown) => Response | Promise<Response>;
  defaultModelPublished?: boolean;
  defaultModelServed?: boolean;
  refresh?: unknown | Promise<unknown>;
  providers?: unknown[];
  /** What the served-context probe answers per handle ("The context line" below). */
  servedContext?: Record<string, { served?: number; train?: number }>;
  /** Per-model declarations, in the `/api/model-caps` shape. */
  modelCaps?: unknown;
}): void {
  globalThis.fetch = (async (input: unknown, init?: { body?: string }) => {
    const path = String(input);
    if (path === "/api/providers/default-effort" && routes.saveEffort) {
      return routes.saveEffort(JSON.parse(String(init?.body)));
    }
    if (path.startsWith("/api/model-caps")) {
      return Response.json({ models: routes.modelCaps ?? {}, endpoints: {} });
    }
    if (path.startsWith("/api/providers/served-context")) {
      return Response.json({ entries: routes.servedContext ?? {} });
    }
    if (path.startsWith("/api/providers/refresh")) {
      return Response.json(await routes.refresh);
    }
    if (path.startsWith("/api/providers")) {
      return Response.json({
        types: [],
        providers: routes.providers ?? [PROVIDER],
        connections: {},
        ...(routes.defaultEffort ? { defaultEffort: routes.defaultEffort } : {}),
        defaultModel: routes.defaultModel ?? null,
        defaultModelPublished: routes.defaultModelPublished ?? true,
        defaultModelServed: routes.defaultModelServed ?? true,
      });
    }
    return new Response("unexpected", { status: 500 });
  }) as unknown as typeof globalThis.fetch;
}

async function pane(): Promise<RenderHandle> {
  const handle = await mount(
    <>
      <ProvidersSection session={session} />
      <ToastLayer />
    </>,
  );
  await settle();
  return handle;
}

const button = (h: RenderHandle, label: string) =>
  h.all("button").find((el) => el.textContent?.trim().includes(label));

const lines = (h: RenderHandle) =>
  Array.from(h.all("p"))
    .map((el) => el.textContent?.trim() ?? "")
    .join("\n");

/** The pane's rows, which is where a stored value is rendered rather than a `<p>`. */
/** Both row kinds the pane uses: an object row (`.row`) and a read-only fact row (`.row-between`). */
const rows = (h: RenderHandle) =>
  Array.from(h.all(".row, .row-between"))
    .map((el) => el.textContent?.trim() ?? "")
    .join("\n");

/** The group titles, without the `.count` each one may carry. */
const titles = (h: RenderHandle) =>
  h.all(".pane-section-title").map((el) => {
    const count = el.querySelector(".count")?.textContent ?? "";
    return (el.textContent ?? "").replace(count, "").trim();
  });

describe("Refresh models", () => {
  test("it says it is asking, then says what changed", async () => {
    let release!: (value: unknown) => void;
    stubFetch({
      defaultModel: "llama/qwen3-14b",
      refresh: new Promise((resolve) => {
        release = resolve;
      }),
    });
    const h = await pane();

    await click(button(h, "Refresh models")!);
    await settle();
    // Not an idle pane while an endpoint is being asked: the count is the answer's promise.
    expect(lines(h)).toContain("Asking 1 endpoint and the app-server what they serve…");
    expect(button(h, "Refreshing…")).toBeDefined();

    release({
      providers: [
        { prefix: "llama", name: "llama 3b", added: ["gemma3n", "phi4"], removed: ["qwen2-7b"] },
      ],
      moved: 2,
      mod: "reloaded",
    });
    await settle();

    expect(lines(h)).toContain("llama 3b: 2 new models published, 1 no longer served (qwen2-7b)");
    expect(lines(h)).toContain("2 agents moved to the default model");
    expect(button(h, "Refresh models")).toBeDefined();
  });

  test("an endpoint that did not answer is said apart from one with nothing new", async () => {
    stubFetch({
      refresh: {
        providers: [
          {
            prefix: "llama",
            name: "llama 3b",
            added: [],
            removed: [],
            unreachable: "ECONNREFUSED",
          },
        ],
        moved: 0,
        mod: "unchanged",
      },
    });
    const h = await pane();
    await click(button(h, "Refresh models")!);
    await settle();
    expect(lines(h)).toContain("llama 3b: its endpoint did not answer (ECONNREFUSED)");
  });
});

describe("A model left out of a provider", () => {
  test("is not in the pane's list, though the app-server still reports it", async () => {
    // The endpoint serves it and the served mirror names it under the prefix; the
    // operator's untick is the answer to "is this offered", so the pane lists it no more.
    stubFetch({
      providers: [{ ...PROVIDER, models: ["qwen3-14b"], heldBack: ["qwen2-7b"] }],
    });
    const held = await mount(
      <>
        <ProvidersSection
          session={
            {
              ready: true,
              request: async () => ({
                // Both ids come back as served, `available_handles` included: with an
                // empty one the list this pane reads collapses to nothing, the union has
                // nothing to re-add, and the test would pass with the filter deleted.
                entries: [
                  { id: "qwen3-14b", handle: "llama/qwen3-14b" },
                  { id: "qwen2-7b", handle: "llama/qwen2-7b" },
                ],
                available_handles: ["llama/qwen3-14b", "llama/qwen2-7b"],
              }),
              send: () => {},
            } as unknown as SessionApi
          }
        />
        <ToastLayer />
      </>,
    );
    await settle();

    // The tag is its own line under the row, not part of `.row`.
    const text = Array.from(held.all("*"))
      .map((el) => el.textContent ?? "")
      .join(" ")
      .replace(/\s+/g, " ");
    expect(text).toMatch(/Models? \(1\)/); // one offered: the tag says so in the singular
    // Neither in the provider's list nor under "Other models" — that section answers
    // "nobody owns this", and an unticked model belongs to this provider, it is simply
    // not offered. Showing it there would also hand back the Edit affordance for a model
    // the provider deliberately does not publish.
    expect(text).not.toContain("qwen2-7b");
    expect(text).not.toContain("Other models");
  });
});

describe("The default model row", () => {
  test("the default model value reads from the row end", async () => {
    stubFetch({ defaultModel: null });
    const h = await pane();
    // The value never glues to its label ("ModelNone"): the row's right group carries
    // the value flush before the verb, right-aligned like every About row.
    const value = h.find("li.row-between.pad .grow-text");
    expect(value?.textContent).toBe("None");
    expect(value?.className).toContain("row-value-end");
  });

  test("it shows the stored handle and offers Change", async () => {
    stubFetch({ defaultModel: "llama.cpp/qwen3-14b" });
    const h = await pane();
    expect(rows(h)).toContain("llama.cpp/qwen3-14b");
    expect(button(h, "Change")).toBeDefined();
  });

  test("the default model is a fact row", async () => {
    stubFetch({ defaultModel: "llama/qwen3-14b" });
    const h = await pane();

    // The section is named groups, in order, and none of them headed the old way.
    expect(titles(h)).toEqual(["Default model", "Default thinking effort", "Providers"]);
    expect(h.all(".section-note").length).toBe(0);

    // What is stored is a read-only fact, not an object with buttons on it: label …
    // value, the verb at the right end, and no `.row.static` under the title.
    const row = h.find(".pane-section > ul.list > li.row-between.pad");
    const group = row?.closest(".pane-section");
    expect(group?.querySelector(".pane-section-title")?.textContent?.trim()).toBe("Default model");
    expect(row?.textContent?.replace(/\s+/g, " ").trim()).toContain("Model");
    expect(row?.textContent).toContain("llama/qwen3-14b");
    expect(row?.querySelector("button.link")?.textContent?.trim()).toBe("Change");
    // Not the object row any more: no `.row.static` anywhere in this group.
    expect(group?.querySelector(".row.static")).toBe(null);
  });

  test("a default nothing serves is said, not left to fail every move quietly", async () => {
    // The handle is stored, no provider publishes it any more, and every fallback from
    // here would answer success having moved nobody. This row is the only place that
    // can say it.
    stubFetch({
      defaultModel: "llama/gone",
      defaultModelPublished: false,
      defaultModelServed: false,
    });
    const h = await pane();
    expect(h.text(".warning")).toContain("No provider publishes this model any more");
  });

  test("a real model whose provider is not answering is said differently", async () => {
    // The other half of "nothing serves it": the provider is real and publishes the
    // model, its endpoint is just down. The default stands; it is inert until it
    // answers, and that is the sentence the operator needs — not a dead default.
    stubFetch({ defaultModel: "llama/qwen3-14b", defaultModelServed: false });
    const h = await pane();
    expect(h.text(".warning")).toContain("not serving it right now");
  });

  test("a model served by a cloud connection is a healthy default, not a dead one", async () => {
    // A cloud connection's provider entry carries no model list of its own — the
    // connection owns it — so `published` is false for its models while `served` is
    // true. The move keys on served, so this default works, and an alert here would be
    // crying wolf on the ordinary case.
    stubFetch({
      defaultModel: "anthropic/claude-sonnet-4",
      defaultModelPublished: false,
      defaultModelServed: true,
    });
    const h = await pane();
    expect(h.text(".warning")).toBe("");
    expect(rows(h)).toContain("anthropic/claude-sonnet-4");
  });

  test("a default the operator left out on its provider is said as excluded", async () => {
    // The endpoint answers for it, so `served` is true and the other two warnings would
    // stay silent — while the model is one they had just ticked off.
    stubFetch({
      defaultModel: "llama/qwen2-7b",
      defaultModelPublished: false,
      defaultModelServed: true,
      providers: [{ ...PROVIDER, models: ["qwen3-14b"], heldBack: ["qwen2-7b"] }],
    });
    const h = await pane();
    expect(h.text(".warning")).toContain("left it out on its provider");
  });

  test("the sheet does not offer a model left out on the provider", async () => {
    stubFetch({
      defaultModel: null,
      providers: [{ ...PROVIDER, models: ["qwen3-14b"], heldBack: ["qwen2-7b"] }],
    });
    const h = await pane();
    await click(button(h, "Set")!);
    await settle();
    // The newest sheet on the body — earlier tests leave their portals behind, and they
    // mention this model.
    const sheets = document.querySelectorAll(".sheet");
    const text = (sheets[sheets.length - 1]?.textContent ?? "").replace(/\s+/g, " ");
    expect(text).toContain("qwen3-14b");
    expect(text).not.toContain("qwen2-7b");
  });

  test("with none set it says so and offers Set", async () => {
    stubFetch({ defaultModel: null });
    const h = await pane();
    expect(rows(h)).toContain("None");
    expect(button(h, "Set")).toBeDefined();
  });

  test("the sheet lists what the providers publish and refuses what nothing serves", async () => {
    // The operator's case exactly: a provider is registered, nothing has connected to
    // it, and the served list is empty — a sheet fed only the served list said "no
    // models" and the setting could not be made at all. It is listed now, and it cannot
    // be picked: a fallback nothing answers is no fallback, which is the other half of
    // why this row exists.
    stubFetch({ defaultModel: null });
    const h = await pane();
    await click(button(h, "Set")!);
    await settle();
    // The sheet is a portal outside the mounted host, so it is read off the document.
    const sheet = (document.body.textContent ?? "").replace(/\s+/g, " ");
    expect(sheet).toContain("qwen3-14b");
    expect(sheet).toContain("nothing is serving it right now");
    // Every sheet this file has opened is still a portal on the body, so the newest
    // match is the one on screen.
    const rows = [...document.querySelectorAll("button.menu-row")].filter(
      (el) => el.querySelector(".menu-row-title")?.textContent === "qwen3-14b",
    );
    expect(rows[rows.length - 1]?.hasAttribute("disabled")).toBe(true);
  });
});

describe("The context line of a local model row", () => {
  /**
   * The three states of the served-vs-train line: the served window leads when the
   * endpoint reports one, the training window rides beside it only when it differs,
   * and an endpoint that answers nothing leaves the declared number alone.
   */
  async function expandedRows(servedContext: Record<string, { served?: number; train?: number }>) {
    stubFetch({
      servedContext,
      modelCaps: {
        "llama/qwen3-14b": {
          vision: false,
          thinking: false,
          contextWindow: 131072,
          maxTokens: 8192,
        },
      },
    });
    const h = await pane();
    const expander = button(h, "Models (");
    if (!expander) throw new Error("no model-list expander rendered");
    await click(expander);
    await settle();
    return h
      .all("li")
      .map((el) => el.textContent ?? "")
      .join(" ")
      .replace(/\s+/g, " ");
  }

  test("served and train are named together when they differ", async () => {
    expect(await expandedRows({ "llama/qwen3-14b": { served: 16384, train: 131072 } })).toContain(
      "served 16k · train 128k",
    );
  });

  test("one reported window is said alone", async () => {
    expect(await expandedRows({ "llama/qwen3-14b": { served: 32768 } })).toContain("served 32k");
  });

  test("an endpoint that answers nothing keeps the plain number", async () => {
    const text = await expandedRows({});
    expect(text).toContain("128k");
    expect(text).not.toContain("served");
  });
});

describe("The default thinking effort", () => {
  const select = (h: RenderHandle) =>
    h.find('select[aria-label="Default thinking effort"]') as HTMLSelectElement;

  test("it reads Medium until something else is stored, and offers five options", async () => {
    stubFetch({});
    const h = await pane();
    expect(select(h).value).toBe("medium");
    expect(Array.from(select(h).options).map((option) => option.textContent)).toEqual([
      "Model's default",
      "Off",
      "Low",
      "Medium",
      "High",
    ]);
    expect(lines(h)).toContain("no thinking level carries over");
    expect(lines(h)).toContain("keeps its thinking effort if this model offers it");

    stubFetch({ defaultEffort: "model" });
    expect(select(await pane()).value).toBe("model");
  });

  test("picking an option saves it at once and refreshes the model list", async () => {
    const saves: unknown[] = [];
    stubFetch({
      saveEffort: (body) => {
        saves.push(body);
        return Response.json(body);
      },
    });
    const h = await pane();
    listed.length = 0;
    await pick(select(h), "none");
    await settle();
    expect(saves).toEqual([{ effort: "none" }]);
    expect(select(h).value).toBe("none");
    // The list carries each model's starting level, so the old one is stale now.
    expect(listed).toEqual([{ force: true }]);
    expect(h.text(".toast")).toContain("Default thinking effort set");
  });

  test("a refused save puts the stored value back and says why", async () => {
    stubFetch({ defaultEffort: "low", saveEffort: () => new Response("no room", { status: 500 }) });
    const h = await pane();
    await pick(select(h), "high");
    await settle();
    expect(select(h).value).toBe("low");
    expect(h.text(".toast")).toContain("no room");
  });
});
