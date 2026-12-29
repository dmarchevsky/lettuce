/**
 * The agent editor's model field, mounted: what it says when the agent's model is
 * gone.
 *
 * An agent whose endpoint stopped serving its model is exactly what the default model
 * exists for, and the field is where an operator finds out. The claim cannot come from
 * the list on the page — it is trimmed by a connection's picks, and empty while it
 * loads — so the field asks the BFF, and these tests are that question and the three
 * ways it can be answered: gone, merely hidden, or nothing said yet.
 */
import { afterEach, describe, expect, test } from "bun:test";
import type { AgentsApi } from "../state/use-agents.ts";
import type { ModelEntry, ModelsApi } from "../state/use-models.ts";
import type { SessionApi } from "../state/use-session.ts";
import { click, mount, type RenderHandle, settle, type } from "../test/harness.tsx";
import { AgentEditor, ModelField } from "./AgentEditor.tsx";

function entry(handle: string): ModelEntry {
  const label = handle.split("/").pop() ?? handle;
  return {
    id: label.toLowerCase(),
    handle,
    label,
    description: "",
    reasoningEffort: null,
    levels: [],
  };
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

/**
 * `null` for `default` is "no fallback set"; `served` is the mirror's answer for the
 * handle in force, and `hidden` that it is merely left out of a connection's picks.
 */
const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

function stubStatus(answer: { served: boolean; hidden: boolean; default: string | null }): void {
  globalThis.fetch = (async (input: unknown) => {
    // Only the route this field asks about: a request to anything else is a bug, and
    // answering it too would hide it.
    if (!String(input).startsWith("/api/providers/model-status")) return realFetch(input as never);
    return Response.json({ ...answer, defaultServed: answer.default !== null });
  }) as unknown as typeof globalThis.fetch;
}

async function field(value: string | null): Promise<RenderHandle & { picked: (string | null)[] }> {
  const picked: (string | null)[] = [];
  const handle = await mount(
    <ModelField
      models={api(["llama/gemma", "llama/beta"])}
      value={value}
      emptyLabel="Preset default"
      onChange={(next) => picked.push(next)}
    />,
  );
  await settle();
  return Object.assign(handle, { picked });
}

const warnings = (h: RenderHandle) =>
  Array.from(h.all("p.warning"))
    .map((el) => el.textContent?.trim() ?? "")
    .join(" ");

const row = (h: RenderHandle, title: string) =>
  h
    .all("button.menu-row")
    .find((el) => el.querySelector(".menu-row-title")?.textContent?.trim() === title);

const open = async (h: RenderHandle) => {
  await click(h.all("button.field-trigger")[0]!);
  await settle();
};

describe("the agent's model field", () => {
  test("it names a model that is gone and puts the default one tap away", async () => {
    stubStatus({ served: false, hidden: false, default: "llama/beta" });
    const h = await field("llama/gone");
    await open(h);

    expect(warnings(h)).toContain("llama/gone is no longer served by any endpoint.");
    expect(warnings(h)).toContain("The default model is beta.");
    await click(row(h, "Switch to beta")!);
    expect(h.picked).toEqual(["llama/beta"]);
  });

  test("a model merely left out of a connection's picks is not called gone", async () => {
    stubStatus({ served: true, hidden: true, default: "llama/beta" });
    const h = await field("llama/unticked");
    await open(h);

    expect(warnings(h)).not.toContain("no longer served");
    expect(row(h, "llama/unticked (not in the list)")).toBeDefined();
  });

  test("nothing is claimed when the answer does not arrive", async () => {
    globalThis.fetch = (async () =>
      new Response("nope", { status: 500 })) as unknown as typeof globalThis.fetch;
    const h = await field("llama/gone");
    await open(h);

    // A failed probe is not evidence: the field keeps its old, smaller claim.
    expect(warnings(h)).not.toContain("no longer served");
    expect(row(h, "llama/gone (not in the list)")).toBeDefined();
  });

  test("a field with no model picked asks nothing", async () => {
    stubStatus({ served: true, hidden: false, default: null });
    const h = await field(null);
    await open(h);
    expect(warnings(h)).not.toContain("no longer served");
  });
});

describe("the model a new agent starts on", () => {
  /** The dialog over a BFF whose default model is `answer`, recording what it creates. */
  async function dialog(answer: Record<string, unknown> | null, pending?: Promise<void>) {
    globalThis.fetch = (async (input: unknown) => {
      if (String(input) !== "/api/providers") return new Response("no", { status: 404 });
      await pending;
      return answer ? Response.json(answer) : new Response("down", { status: 503 });
    }) as unknown as typeof globalThis.fetch;
    const created: (string | null)[] = [];
    const agents = {
      createAgent: async (_: string, draft: { modelHandle: string | null }) => {
        created.push(draft.modelHandle);
        return { id: "a1", faceFailed: false, levelFailed: false };
      },
    } as unknown as AgentsApi;
    const list = ["or/deepseek", "or/kimi"].map((handle) => ({
      id: handle,
      handle,
      label: handle.slice(3),
      updateArgs: {},
    }));
    const session = {
      ready: true,
      request: async () => ({ entries: list, available_handles: list.map((m) => m.handle) }),
      send: () => {},
    } as unknown as SessionApi;
    const h = await mount(<AgentEditor session={session} agents={agents} onClose={() => {}} />);
    await settle();
    await type(h.find('input[placeholder="my-assistant"]') as HTMLInputElement, "Bertha");
    const model = () => h.find("button.field-trigger")?.textContent;
    const create = async () => {
      await click(h.button("Create")!);
      await settle();
    };
    return { h, created, model, create };
  }

  test("the default model, named in the field", async () => {
    const d = await dialog({ defaultModel: "or/deepseek", defaultModelServed: true });
    expect(d.model()).toBe("Default model (deepseek)");
    await d.create();
    expect(d.created).toEqual(["or/deepseek"]);
  });

  test("a model picked in the dialog wins over it", async () => {
    const d = await dialog({ defaultModel: "or/deepseek", defaultModelServed: true });
    await open(d.h);
    await click(row(d.h, "kimi")!);
    await d.create();
    expect(d.created).toEqual(["or/kimi"]);
  });

  test("with none set, none served or no answer, the app-server picks", async () => {
    for (const answer of [
      { defaultModel: null, defaultModelServed: true },
      { defaultModel: "or/gone", defaultModelServed: false },
      null,
    ]) {
      const d = await dialog(answer);
      expect(d.model()).toBe("Preset default");
      await d.create();
      expect(d.created).toEqual([null]);
      d.h.unmount();
    }
  });

  test("Create pressed before the default is known waits for it", async () => {
    let release: () => void = () => {};
    const d = await dialog(
      { defaultModel: "or/deepseek", defaultModelServed: true },
      new Promise<void>((resolve) => {
        release = resolve;
      }),
    );
    await d.create();
    expect(d.created).toEqual([]);
    release();
    await settle();
    expect(d.created).toEqual(["or/deepseek"]);
  });
});
