import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { reconcileChanged, reconcileProviders } from "./reconcile.ts";
import { ModelCapsStore } from "./store.ts";

function store(): ModelCapsStore {
  return new ModelCapsStore(
    join(mkdtempSync(join(tmpdir(), "lettuce-reconcile-")), "caps.json"),
    () => {},
  );
}

/** A provider we own: a named endpoint with a list of its own. */
function provider(
  modelCaps: ModelCapsStore,
  prefix: string,
  models: string[],
  baseUrl = "http://127.0.0.1:8099/v1",
): void {
  modelCaps.setEndpoint(prefix, {
    name: prefix,
    type: "custom-openai",
    api: "openai-completions",
    scope: "local",
    baseUrl,
    apiKey: "k",
    models,
  });
}

/** A probe that answers with whatever the test says, and records what it was asked. */
function prober(answer: (prefix: string) => string[] | Error) {
  const asked: { prefix: string; baseUrl: string }[] = [];
  return {
    asked,
    probe: async (input: { api: string; baseUrl: string; apiKey: string }) => {
      const prefix = new URL(input.baseUrl).hostname.split(".")[0] ?? "";
      asked.push({ prefix, baseUrl: input.baseUrl });
      const result = answer(prefix);
      if (result instanceof Error) throw result;
      return result;
    },
  };
}

describe("reconcileProviders — the endpoint is the existence check", () => {
  test("a held-back id the endpoint stopped serving is gone, not remembered forever", async () => {
    // The endpoint is this provider's existence check; a held-back id it no longer serves
    // is not waiting to be offered again, and keeping it would outlive the model itself.
    const modelCaps = store();
    provider(modelCaps, "llm", ["alpha"]);
    modelCaps.setEndpoint("llm", { heldBack: ["beta", "gone"] });

    const result = await reconcileProviders({
      modelCaps,
      probe: prober(() => ["alpha", "beta"]).probe,
    });

    expect(result).toEqual([{ prefix: "llm", name: "llm", added: [], removed: [] }]);
    expect(modelCaps.endpoint("llm")?.heldBack).toEqual(["beta"]);
  });

  test("retiring the last published model does not forget what was held back", async () => {
    // Retiring a model deletes the endpoint group when it was the last one, and the write
    // that puts the group back would otherwise put it back empty-handed.
    const modelCaps = store();
    provider(modelCaps, "llm", ["gone"]);
    modelCaps.setEndpoint("llm", { heldBack: ["beta"] });

    await reconcileProviders({ modelCaps, probe: prober(() => ["beta"]).probe });

    expect(modelCaps.endpoint("llm")?.models).toEqual([]);
    expect(modelCaps.endpoint("llm")?.heldBack).toEqual(["beta"]);
  });

  test("a model held back in the edit sheet is not published by a refresh", async () => {
    // The distinction the held-back list exists for: the endpoint serving a model is not
    // the operator asking for it back. They unticked it, and it stays un-offered.
    const modelCaps = store();
    provider(modelCaps, "llm", ["alpha"]);
    modelCaps.setEndpoint("llm", { heldBack: ["beta"] });

    const result = await reconcileProviders({
      modelCaps,
      probe: prober(() => ["alpha", "beta"]).probe,
    });

    expect(result).toEqual([{ prefix: "llm", name: "llm", added: [], removed: [] }]);
    expect(modelCaps.endpoint("llm")?.models).toEqual(["alpha"]);
    // And the refresh does not eat the memory either: the next edit sheet still lists it.
    expect(modelCaps.endpoint("llm")?.heldBack).toEqual(["beta"]);
    expect(reconcileChanged(result)).toBe(false);
  });

  test("publishes a model the endpoint gained and retires one it stopped serving", async () => {
    const modelCaps = store();
    provider(modelCaps, "llm", ["alpha", "gone"]);

    const result = await reconcileProviders({
      modelCaps,
      probe: prober(() => ["alpha", "beta"]).probe,
    });

    expect(result).toEqual([{ prefix: "llm", name: "llm", added: ["beta"], removed: ["gone"] }]);
    expect(modelCaps.endpoint("llm")?.models).toEqual(["alpha", "beta"]);
    expect(reconcileChanged(result)).toBe(true);
  });

  test("a retired model's capability declaration goes with it", async () => {
    const modelCaps = store();
    provider(modelCaps, "llm", ["alpha", "gone"]);
    // The one thing that would silently put a retired handle back in the list: a
    // declaration re-publishes the model it describes.
    modelCaps.setModel("llm/gone", {
      vision: true,
      thinking: false,
      contextWindow: 4096,
      maxTokens: 1024,
    });
    modelCaps.setModel("llm/alpha", {
      vision: false,
      thinking: true,
      contextWindow: 8192,
      maxTokens: 2048,
    });

    await reconcileProviders({ modelCaps, probe: prober(() => ["alpha"]).probe });

    expect(Object.keys(modelCaps.models())).not.toContain("llm/gone");
    expect(modelCaps.models()["llm/alpha"]).toEqual({
      vision: false,
      thinking: true,
      contextWindow: 8192,
      maxTokens: 2048,
    });
  });

  test("a model still served is left alone, declaration and all", async () => {
    const modelCaps = store();
    provider(modelCaps, "llm", ["alpha"]);
    modelCaps.setModel("llm/alpha", {
      vision: true,
      thinking: false,
      contextWindow: 8192,
      maxTokens: 2048,
    });

    const result = await reconcileProviders({
      modelCaps,
      probe: prober(() => ["alpha"]).probe,
    });

    expect(result[0]).toEqual({ prefix: "llm", name: "llm", added: [], removed: [] });
    expect(reconcileChanged(result)).toBe(false);
    expect(modelCaps.models()["llm/alpha"]).toEqual({
      vision: true,
      thinking: false,
      contextWindow: 8192,
      maxTokens: 2048,
    });
  });

  test("an endpoint that does not answer keeps its list and is reported unreachable", async () => {
    const modelCaps = store();
    provider(modelCaps, "llm", ["alpha"]);
    const logs: string[] = [];

    const result = await reconcileProviders({
      modelCaps,
      log: (message) => logs.push(message),
      probe: prober(() => new Error("connect ECONNREFUSED")).probe,
    });

    expect(result[0]?.unreachable).toContain("ECONNREFUSED");
    expect(result[0]?.removed).toEqual([]);
    expect(modelCaps.endpoint("llm")?.models).toEqual(["alpha"]);
    expect(reconcileChanged(result)).toBe(false);
    expect(logs.join(" ")).toContain("did not answer");
  });

  test("an endpoint that lists nothing is not read as having dropped everything", async () => {
    const modelCaps = store();
    provider(modelCaps, "llm", ["alpha"]);

    const result = await reconcileProviders({ modelCaps, probe: prober(() => []).probe });

    expect(result[0]?.unreachable).toBeTruthy();
    expect(modelCaps.endpoint("llm")?.models).toEqual(["alpha"]);
  });

  test("an id no named provider can register is never published", async () => {
    const modelCaps = store();
    provider(modelCaps, "llm", ["alpha"]);

    const result = await reconcileProviders({
      modelCaps,
      probe: prober(() => ["alpha", "vendor/model"]).probe,
    });

    expect(result[0]?.added).toEqual([]);
    expect(modelCaps.endpoint("llm")?.models).toEqual(["alpha"]);
  });

  test("losing its last model leaves the provider standing with none", async () => {
    const modelCaps = store();
    provider(modelCaps, "llm", ["alpha"]);

    const result = await reconcileProviders({
      modelCaps,
      // Serves something, just nothing this provider can publish.
      probe: prober(() => ["vendor/model"]).probe,
    });

    expect(result[0]?.removed).toEqual(["alpha"]);
    // Gone from the published list, but the connection itself is still there to edit.
    expect(modelCaps.endpoint("llm")?.models).toEqual([]);
    expect(modelCaps.endpoint("llm")?.baseUrl).toBe("http://127.0.0.1:8099/v1");
  });

  test("a connection the app-server owns is not ours to reconcile", async () => {
    const modelCaps = store();
    modelCaps.setEndpoint("openrouter", {
      name: "OpenRouter",
      type: "openrouter",
      baseUrl: "https://openrouter.ai/api/v1",
      models: ["deepseek/deepseek-chat"],
    });
    const { asked, probe } = prober(() => ["anything"]);

    const result = await reconcileProviders({ modelCaps, probe });

    expect(result).toEqual([]);
    expect(asked).toEqual([]);
  });
});

describe("reconcileProviders — the pass does not overwrite what changed while it was probing", () => {
  test("an edit that lands during a probe is the one kept", async () => {
    const modelCaps = store();
    provider(modelCaps, "llm", ["alpha"]);

    // A probe can take fifteen seconds. A save that lands in one of them is newer
    // than the snapshot the pass started from, and must win.
    const probe = async () => {
      modelCaps.setEndpoint("llm", { baseUrl: "http://moved/v1", apiKey: "new-key" });
      return ["alpha", "beta"];
    };
    const result = await reconcileProviders({ modelCaps, probe });

    // Something changed, so the group is written back — and what it is written from
    // has to be the group as it is now, not as it was read before the probe.
    expect(result).toEqual([{ prefix: "llm", name: "llm", added: ["beta"], removed: [] }]);
    expect(modelCaps.endpoint("llm")?.baseUrl).toBe("http://moved/v1");
    expect(modelCaps.endpoint("llm")?.apiKey).toBe("new-key");
  });
});

describe("reconcileProviders — a provider removed mid-pass stays removed", () => {
  test("a Remove landing during a probe is not undone by the pass", async () => {
    const modelCaps = store();
    provider(modelCaps, "llm", ["alpha"]);

    const probe = async () => {
      modelCaps.removeProvider("llm");
      return ["alpha", "beta"];
    };
    const result = await reconcileProviders({ modelCaps, probe });

    // The pass must not write the provider, its key and its models back into
    // existence just because it started before the Remove did.
    expect(result).toEqual([]);
    expect(modelCaps.endpoint("llm")).toBeUndefined();
  });
});
