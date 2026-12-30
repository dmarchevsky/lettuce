import { describe, expect, test } from "bun:test";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { SignInNeededError } from "../chatgpt/login.ts";
import type { ContextSizer } from "../session/context-size.ts";
import type { DefaultModelStore } from "./default-model.ts";
import type { FallbackMove } from "./fallback.ts";
import type { ReconciledProvider } from "./reconcile.ts";
import { type ProviderRouteDeps, registerProviderRoutes } from "./routes.ts";
import type { ServedContextCache } from "./served-context.ts";
import type { ProviderSight } from "./sight.ts";
import { ModelCapsStore } from "./store.ts";
import { PROVIDERS_MOD_PATH } from "./vision.ts";

type TestEnv = { Variables: { session?: unknown } };

/** A diagnostics report naming one prefix, in the shape letta-code writes. */
function report(prefix: string, generatedAt = Date.now()): string {
  return JSON.stringify({
    generatedAt,
    report: {
      diagnostics: [
        {
          mod: { path: PROVIDERS_MOD_PATH, scope: "global" },
          message: `Provider ${prefix}, model x: id must be unprefixed and cannot contain "/"`,
          phase: "activate",
          severity: "error",
        },
      ],
    },
  });
}

async function setup(
  overrides: {
    connected?: string[];
    served?: Record<string, string[]>;
    diagnostics?: string | null;
    connectError?: string;
    /** The ChatGPT plan: whether it is a provider already, may be changed, and how adding it fails. */
    plan?: { on?: boolean; writable?: boolean; error?: Error };
    /** Base URLs the app-server holds for a connection (`connected.base_url`). */
    bases?: Record<string, string>;
    /** A default already stored — the way to ask about one that stopped being served. */
    defaultModel?: string | null;
    /** False before the first model list has landed: nothing may be called gone then. */
    mirrorLoaded?: boolean;
    /** What the refresh pass returns, and what the fallback pass moves. */
    reconcile?: ReconciledProvider[];
    moves?: FallbackMove[];
    /** What the served-context probe answers per model id (`served-context.ts`). */
    servedWindows?: Record<string, { served?: number; train?: number }>;
  } = {},
) {
  const modelCaps = new ModelCapsStore(
    join(await mkdtemp(join(tmpdir(), "lettuce-provider-routes-")), "caps.json"),
    () => {},
  );
  const connects: { providerId: string; fields: Record<string, string> }[] = [];
  /** Every connect and disconnect, in order. */
  const calls: string[] = [];
  /** Why the fallback pass ran, and the handle it was set to. */
  const heals: string[] = [];
  let defaultHandle: string | null = overrides.defaultModel ?? null;
  let servedContextClears = 0;
  const probedBases: string[] = [];
  let refreshes = 0;
  const sight = {
    isConnected: (prefix: string) => (overrides.connected ?? []).includes(prefix),
    baseUrlFor: (prefix: string) => overrides.bases?.[prefix],
    servedModels: (prefix: string) => overrides.served?.[prefix]?.map((id) => ({ id })),
    isLoaded: () => overrides.mirrorLoaded ?? true,
    servedSnapshot: () =>
      new Map(
        Object.entries(overrides.served ?? {}).map(([prefix, ids]) => [
          prefix,
          ids.map((id) => ({ id })),
        ]),
      ),
    refresh: async () => {
      refreshes += 1;
    },
  } as unknown as ProviderSight;
  const deps: ProviderRouteDeps = {
    isReady: () => true,
    modelCaps,
    providerSight: sight,
    contextSizer: { applyHandle: async () => {} } as unknown as ContextSizer,
    resyncMods: async () => "reloaded",
    connect: async (providerId, fields) => {
      if (overrides.connectError) throw new Error(overrides.connectError);
      connects.push({ providerId, fields });
      calls.push(`connect ${providerId}${fields.baseUrl ? ` ${fields.baseUrl}` : ""}`);
    },
    disconnect: async (providerId) => {
      calls.push(`disconnect ${providerId}`);
    },
    chatGpt: {
      writable: overrides.plan?.writable ?? true,
      isOn: async () => overrides.plan?.on ?? false,
      enable: async () => {
        if (overrides.plan?.error) throw overrides.plan.error;
        calls.push("plan on");
      },
      disable: async () => {
        if (overrides.plan?.error) throw overrides.plan.error;
        calls.push("plan off");
      },
    },
    readDiagnostics: async () => overrides.diagnostics ?? null,
    defaults: {
      get: () => defaultHandle,
      set: (handle: string | null) => {
        const changed = handle !== defaultHandle;
        defaultHandle = handle;
        return changed;
      },
    } as unknown as DefaultModelStore,
    fallback: {
      heal: async (reason) => {
        heals.push(reason);
        return overrides.moves ?? [];
      },
    },
    reconcile: async () => overrides.reconcile ?? [],
    servedContext: {
      windowsForBase: async (baseUrl: string) => {
        probedBases.push(baseUrl);
        return new Map(Object.entries(overrides.servedWindows ?? {}));
      },
      clear: () => {
        servedContextClears += 1;
      },
    } as unknown as ServedContextCache,
  };
  const app = new Hono<TestEnv>();
  registerProviderRoutes(app, deps);
  return {
    app,
    modelCaps,
    connects,
    calls,
    heals,
    refreshes: () => refreshes,
    servedContextClears: () => servedContextClears,
    probedBases: () => probedBases,
    defaultModel: () => defaultHandle,
  };
}

function send(app: Hono<TestEnv>, method: string, path: string, body?: unknown) {
  return Promise.resolve(
    app.request(path, {
      method,
      headers: { "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
  );
}

describe("POST /api/providers — a type the app-server's own connection serves", () => {
  test("becomes connect_provider; nothing is stored and no mod is written", async () => {
    const { app, modelCaps, connects, refreshes } = await setup();
    const response = await send(app, "POST", "/api/providers", {
      type: "openrouter",
      apiKey: "sk-or-k",
      // What the sheet might still send: none of it applies to a connection.
      name: "OR-2",
      models: ["z-ai/glm-5.3-flash"],
    });
    expect(response.status).toBe(200);
    const json = (await response.json()) as { provider: { prefix: string; connection: string } };
    expect(json.provider.prefix).toBe("openrouter");
    expect(json.provider.connection).toBe("openrouter");
    expect(connects).toEqual([
      {
        providerId: "openrouter",
        // No endpoint typed: none is sent, so each catalog model keeps its own base.
        fields: { apiKey: "sk-or-k" },
      },
    ]);
    expect(modelCaps.endpoints()).toEqual({});
    expect(refreshes()).toBe(1);
  });

  test("an existing connection is not overwritten: Edit is on its row", async () => {
    const { app, connects } = await setup({ connected: ["openrouter"] });
    const response = await send(app, "POST", "/api/providers", { type: "openrouter", apiKey: "k" });
    expect(response.status).toBe(409);
    expect(await response.text()).toMatch(/already connected/);
    expect(connects).toEqual([]);
  });

  test("a provider of ours already holding the prefix is a conflict too", async () => {
    const { app, modelCaps, connects } = await setup();
    modelCaps.setEndpoint("openrouter", {
      name: "openrouter",
      baseUrl: "http://x/v1",
      models: ["m"],
    });
    const response = await send(app, "POST", "/api/providers", { type: "openrouter", apiKey: "k" });
    expect(response.status).toBe(409);
    expect(connects).toEqual([]);
  });

  test("an edit of a provider named before its type became a connection stays a save", async () => {
    const { app, modelCaps, connects } = await setup();
    modelCaps.setEndpoint("groq", {
      name: "Groq",
      type: "groq",
      baseUrl: "https://api.groq.com/openai/v1",
      models: ["llama-3.1-8b-instant"],
      apiKey: "old",
    });
    const response = await send(app, "POST", "/api/providers", {
      prefix: "groq",
      name: "Groq",
      type: "groq",
      baseUrl: "https://api.groq.com/openai/v1",
      apiKey: "new",
      models: ["llama-3.1-8b-instant", "llama-3.3-70b-versatile"],
    });
    expect(response.status).toBe(200);
    expect(connects).toEqual([]);
    expect(modelCaps.endpoints().groq?.models).toEqual([
      "llama-3.1-8b-instant",
      "llama-3.3-70b-versatile",
    ]);
  });

  test("an edit left without a key keeps the stored one", async () => {
    const { app, modelCaps } = await setup();
    modelCaps.setEndpoint("claude-work", {
      name: "Claude Work",
      type: "anthropic",
      baseUrl: "https://api.anthropic.com",
      models: ["claude-haiku-4-5"],
      apiKey: "sk-stored",
    });
    const response = await send(app, "POST", "/api/providers", {
      prefix: "claude-work",
      name: "Claude Work",
      type: "anthropic",
      baseUrl: "https://api.anthropic.com",
      apiKey: "",
      models: ["claude-haiku-4-5", "claude-sonnet-4-5"],
    });
    expect(response.status).toBe(200);
    expect(modelCaps.endpoints()["claude-work"]?.apiKey).toBe("sk-stored");
    expect(modelCaps.endpoints()["claude-work"]?.models).toEqual([
      "claude-haiku-4-5",
      "claude-sonnet-4-5",
    ]);
  });

  test("what upstream refused is said in its words", async () => {
    const { app } = await setup({ connectError: "Invalid API key" });
    const response = await send(app, "POST", "/api/providers", { type: "openrouter", apiKey: "k" });
    expect(response.status).toBe(502);
    expect(await response.text()).toContain("Invalid API key");
  });
});

describe("load errors reach the operator", () => {
  test("a save whose registration the app-server refused answers with why", async () => {
    const { app } = await setup({ diagnostics: report("llama-3b", Date.now() + 1_000) });
    const response = await send(app, "POST", "/api/providers", {
      name: "llama 3b",
      type: "llama-cpp",
      baseUrl: "http://x:8080/v1",
      models: ["qwen3-4b-instruct"],
    });
    expect(response.status).toBe(200);
    const json = (await response.json()) as { loadError?: string };
    expect(json.loadError).toContain("Provider llama-3b");
  });

  test("a report from before the reload is not this save's error", async () => {
    const { app } = await setup({ diagnostics: report("llama-3b", 1) });
    const response = await send(app, "POST", "/api/providers", {
      name: "llama 3b",
      type: "llama-cpp",
      baseUrl: "http://x:8080/v1",
      models: ["qwen3-4b-instruct"],
    });
    expect(((await response.json()) as { loadError?: string }).loadError).toBeUndefined();
  });

  test("the list flags a provider that cannot load, and one saved with ids it cannot register", async () => {
    const { app, modelCaps } = await setup({ diagnostics: report("broken") });
    modelCaps.setEndpoint("or-2", {
      name: "OR-2",
      type: "openrouter",
      baseUrl: "https://openrouter.ai/api/v1",
      models: ["amazon/nova-lite-v1", "z-ai/glm-5.3-flash"],
    });
    modelCaps.setEndpoint("broken", { name: "Broken", baseUrl: "http://b/v1", models: ["m"] });
    modelCaps.setEndpoint("fine", { name: "Fine", baseUrl: "http://f/v1", models: ["m"] });
    const json = (await (await send(app, "GET", "/api/providers")).json()) as {
      providers: { prefix: string; problem?: string }[];
    };
    const problem = (prefix: string) => json.providers.find((p) => p.prefix === prefix)?.problem;
    expect(problem("or-2")).toMatch(/2 models.*"\/".*OpenRouter/);
    expect(problem("broken")).toContain("Provider broken");
    expect(problem("fine")).toBeUndefined();
  });

  test("only ids it cannot register mark a provider remove-only; a load error does not", async () => {
    // A Groq provider named before Groq became a connection, holding ids the mod
    // registers: refused for another reason, it stays editable.
    const { app, modelCaps } = await setup({ diagnostics: report("groq") });
    modelCaps.setEndpoint("groq", {
      name: "Groq",
      type: "groq",
      baseUrl: "https://api.groq.com/openai/v1",
      models: ["llama-3.3-70b-versatile"],
    });
    modelCaps.setEndpoint("or-2", {
      name: "OR-2",
      type: "openrouter",
      baseUrl: "https://openrouter.ai/api/v1",
      models: ["amazon/nova-lite-v1"],
    });
    const json = (await (await send(app, "GET", "/api/providers")).json()) as {
      providers: { prefix: string; problem?: string; unregistrable?: boolean }[];
    };
    const row = (prefix: string) => json.providers.find((p) => p.prefix === prefix);
    expect(row("groq")?.problem).toContain("Provider groq");
    expect(row("groq")?.unregistrable).toBeUndefined();
    expect(row("or-2")?.unregistrable).toBe(true);
  });
});

describe("a model left unticked stays on the provider", () => {
  type Row = { prefix: string; models: string[]; heldBack: string[] };
  const row = async (app: Hono<TestEnv>, prefix: string): Promise<Row | undefined> => {
    const json = (await (await send(app, "GET", "/api/providers")).json()) as {
      providers: Row[];
    };
    return json.providers.find((entry) => entry.prefix === prefix);
  };

  test("the published list holds the ticked ones; the other is kept apart", async () => {
    const { app, modelCaps } = await setup();
    const response = await send(app, "POST", "/api/providers", {
      name: "llm",
      type: "openai-compatible",
      baseUrl: "http://127.0.0.1:8099/v1",
      apiKey: "k",
      models: ["alpha"],
      // Duplicated and one already published: the list is a set, and a published id is
      // not also held back.
      heldBack: ["alpha", "beta", "beta"],
    });
    expect(response.status).toBe(200);
    const saved = await row(app, "llm");
    expect(saved?.models).toEqual(["alpha"]);
    expect(saved?.heldBack).toEqual(["beta"]);
    expect(modelCaps.endpoint("llm")?.heldBack).toEqual(["beta"]);
  });

  test("a model left out on its provider is refused as the fallback", async () => {
    // The endpoint answering for the id is not the operator asking for it back: they
    // unticked it, and the fallback is not the place to slip it in through the back.
    const { app } = await setup({ served: { llm: ["alpha", "beta"] } });
    await send(app, "POST", "/api/providers", {
      name: "llm",
      type: "openai-compatible",
      baseUrl: "http://127.0.0.1:8099/v1",
      apiKey: "k",
      models: ["alpha"],
      heldBack: ["beta"],
    });
    const refused = await send(app, "PUT", "/api/providers/default-model", { handle: "llm/beta" });
    expect(refused.status).toBe(409);
    expect(await refused.text()).toContain("left out on llm");
    // and the ticked one still goes through
    const ok = (await (
      await send(app, "PUT", "/api/providers/default-model", { handle: "llm/alpha" })
    ).json()) as { default: string; published: boolean; served: boolean };
    expect(ok).toMatchObject({ default: "llm/alpha", published: true, served: true });
  });

  test("unticking a model says who it moved onto the default", async () => {
    // The model stops being offered, so anyone pointing at it moved — and unlike a
    // fire-and-forget heal, the save answers with that count so the sheet can say it.
    const { app, modelCaps } = await setup({
      moves: [{ scope: "agent:agent-1", from: "llm/beta", to: "proxy/alpha" }],
    });
    modelCaps.setEndpoint("llm", {
      name: "llm",
      type: "openai-compatible",
      baseUrl: "http://127.0.0.1:8099/v1",
      apiKey: "k",
      models: ["alpha", "beta"],
    });
    const response = await send(app, "POST", "/api/providers", {
      prefix: "llm",
      name: "llm",
      type: "openai-compatible",
      baseUrl: "http://127.0.0.1:8099/v1",
      apiKey: "",
      models: ["alpha"],
      heldBack: ["beta"],
    });
    expect(((await response.json()) as { moved: number }).moved).toBe(1);
  });

  test("a save that says nothing keeps the list; an empty one clears it", async () => {
    const { app, modelCaps } = await setup();
    modelCaps.setEndpoint("llm", {
      name: "llm",
      type: "openai-compatible",
      baseUrl: "http://127.0.0.1:8099/v1",
      apiKey: "k",
      models: ["alpha"],
      heldBack: ["beta"],
    });
    // A client that never mentions the held-back list is not saying "un-hide them".
    await send(app, "POST", "/api/providers", {
      prefix: "llm",
      name: "llm",
      type: "openai-compatible",
      baseUrl: "http://127.0.0.1:8099/v1",
      apiKey: "",
      models: ["alpha", "gamma"],
    });
    expect((await row(app, "llm"))?.heldBack).toEqual(["beta"]);
    // The form always sends it, so empty is the operator taking every one back.
    await send(app, "POST", "/api/providers", {
      prefix: "llm",
      name: "llm",
      type: "openai-compatible",
      baseUrl: "http://127.0.0.1:8099/v1",
      apiKey: "",
      models: ["alpha", "gamma"],
      heldBack: [],
    });
    expect((await row(app, "llm"))?.heldBack).toEqual([]);
  });
});

describe("PUT /api/model-caps", () => {
  test("a connection serving any unregistrable id cannot be shadowed by a declaration", async () => {
    const { app, modelCaps } = await setup({
      connected: ["groq"],
      served: { groq: ["llama-3.3-70b-versatile", "openai/gpt-oss-120b"] },
    });
    const response = await send(app, "PUT", "/api/model-caps", {
      handle: "groq/llama-3.3-70b-versatile",
      vision: false,
      thinking: false,
      contextWindow: 131072,
      maxTokens: 32768,
    });
    expect(response.status).toBe(400);
    expect(await response.text()).toMatch(/openai\/gpt-oss-120b/);
    expect(modelCaps.models()).toEqual({});
  });
});

describe("POST /api/providers/models", () => {
  async function probe(type: string, prefix?: string) {
    const { app, modelCaps } = await setup();
    if (prefix) {
      modelCaps.setEndpoint(prefix, { name: prefix, type, baseUrl: "http://x/v1", models: ["m"] });
    }
    const real = globalThis.fetch;
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          data: [
            { id: "~anthropic/claude-haiku-latest" },
            { id: "z-ai/glm-5.3-flash" },
            { id: "plain" },
          ],
        }),
      )) as unknown as typeof fetch;
    try {
      const response = await send(app, "POST", "/api/providers/models", {
        type,
        api: "openai-completions",
        baseUrl: "http://x/v1",
        apiKey: "k",
        ...(prefix ? { prefix } : {}),
      });
      return (await response.json()) as { models: string[]; skipped: string[] };
    } finally {
      globalThis.fetch = real;
    }
  }

  test("a named provider is offered only what it can register; the rest is counted", async () => {
    expect(await probe("openai-compatible")).toEqual({
      models: ["plain"],
      skipped: ["~anthropic/claude-haiku-latest", "z-ai/glm-5.3-flash"],
    });
  });

  test("a connection type's probe only proves the key: nothing is skipped", async () => {
    expect((await probe("openrouter")).skipped).toEqual([]);
  });

  test("editing a provider named before its type became a connection skips what it cannot register", async () => {
    expect((await probe("groq", "groq")).models).toEqual(["plain"]);
  });
});

describe("a connection's model picks", () => {
  const SERVED = { openrouter: ["z-ai/glm-5.3-flash", "amazon/nova-lite-v1", "x/old"] };
  const PICKS = { prefix: "openrouter", models: ["z-ai/glm-5.3-flash"] };
  const hiddenOf = (store: ModelCapsStore) =>
    Object.fromEntries([...store.hiddenModels()].map(([prefix, ids]) => [prefix, [...ids]]));
  async function listed(app: Hono<TestEnv>) {
    const json = (await (await send(app, "GET", "/api/providers")).json()) as {
      connections: Record<string, { selected: string[] | null; served: string[] }>;
    };
    return json.connections;
  }

  test("store what was left unticked, and list the picks back", async () => {
    const { app, modelCaps } = await setup({ connected: ["openrouter"], served: SERVED });
    const response = await send(app, "PUT", "/api/providers/connection-models", PICKS);
    expect(response.status).toBe(200);
    expect(hiddenOf(modelCaps)).toEqual({ openrouter: ["amazon/nova-lite-v1", "x/old"] });
    expect((await listed(app)).openrouter?.selected).toEqual(["z-ai/glm-5.3-flash"]);
  });

  test("a model served later is picked until unticked", async () => {
    // A letta-code upgrade adds to the catalog: it shows up, it is not hidden by default.
    const { app, modelCaps } = await setup({
      connected: ["openrouter"],
      served: { openrouter: [...SERVED.openrouter, "brand/new"] },
    });
    modelCaps.setHiddenModels("openrouter", ["amazon/nova-lite-v1", "x/old"]);
    expect((await listed(app)).openrouter?.selected).toEqual(["z-ai/glm-5.3-flash", "brand/new"]);
  });

  test("a hidden model the catalog dropped counts nowhere", async () => {
    const { app, modelCaps } = await setup({
      connected: ["openrouter"],
      served: { openrouter: ["z-ai/glm-5.3-flash", "amazon/nova-lite-v1"] },
    });
    modelCaps.setHiddenModels("openrouter", ["amazon/nova-lite-v1", "x/old"]);
    expect((await listed(app)).openrouter).toEqual({
      selected: ["z-ai/glm-5.3-flash"],
      served: ["z-ai/glm-5.3-flash", "amazon/nova-lite-v1"],
    });
  });

  test("ticking everything stores nothing", async () => {
    const { app, modelCaps } = await setup({ connected: ["openrouter"], served: SERVED });
    modelCaps.setHiddenModels("openrouter", ["x/old"]);
    await send(app, "PUT", "/api/providers/connection-models", {
      prefix: "openrouter",
      models: SERVED.openrouter,
    });
    expect(hiddenOf(modelCaps)).toEqual({});
    expect((await listed(app)).openrouter?.selected).toBeNull();
  });

  test("the list carries each live connection's whole served list, picks or not", async () => {
    const { app } = await setup({
      connected: ["openrouter"],
      served: { openrouter: ["z-ai/glm-5.3-flash", "amazon/nova-lite-v1"] },
    });
    expect(await listed(app)).toEqual({
      openrouter: { selected: null, served: ["z-ai/glm-5.3-flash", "amazon/nova-lite-v1"] },
    });
  });

  test("an update re-connects a live connection and keeps its picks", async () => {
    const { app, modelCaps, connects } = await setup({ connected: ["openrouter"] });
    modelCaps.setHiddenModels("openrouter", ["amazon/nova-lite-v1"]);
    const response = await send(app, "POST", "/api/providers", {
      type: "openrouter",
      apiKey: "k2",
      baseUrl: "https://eu.openrouter.ai/api/v1",
      update: true,
    });
    expect(response.status).toBe(200);
    expect(connects[0]?.fields).toEqual({
      apiKey: "k2",
      baseUrl: "https://eu.openrouter.ai/api/v1",
    });
    expect(hiddenOf(modelCaps)).toEqual({ openrouter: ["amazon/nova-lite-v1"] });
  });

  test("an update back to the default endpoint clears the stored one and keeps the picks", async () => {
    // Upstream's update keeps a stored base URL when none is sent, and only a
    // disconnect removes it: connect (checks the key), disconnect, connect.
    const { app, modelCaps, calls } = await setup({
      connected: ["openrouter"],
      bases: { openrouter: "https://us.openrouter.ai/api/v1" },
    });
    modelCaps.setHiddenModels("openrouter", ["amazon/nova-lite-v1"]);
    const response = await send(app, "POST", "/api/providers", {
      type: "openrouter",
      apiKey: "k2",
      baseUrl: "",
      update: true,
    });
    expect(response.status).toBe(200);
    expect(calls).toEqual(["connect openrouter", "disconnect openrouter", "connect openrouter"]);
    expect(hiddenOf(modelCaps)).toEqual({ openrouter: ["amazon/nova-lite-v1"] });
  });

  test("an update with nothing stored to clear is one connect", async () => {
    const { app, calls } = await setup({ connected: ["openrouter"] });
    await send(app, "POST", "/api/providers", { type: "openrouter", apiKey: "k2", update: true });
    expect(calls).toEqual(["connect openrouter"]);
  });

  test("are refused for anything but a live connection of a connection type", async () => {
    const offline = await setup();
    expect((await send(offline.app, "PUT", "/api/providers/connection-models", PICKS)).status).toBe(
      409,
    );
    const named = await setup({ connected: ["llama-3b"] });
    expect(
      (
        await send(named.app, "PUT", "/api/providers/connection-models", {
          ...PICKS,
          prefix: "llama-3b",
        })
      ).status,
    ).toBe(400);
    const live = await setup({ connected: ["openrouter"], served: SERVED });
    expect(
      (await send(live.app, "PUT", "/api/providers/connection-models", { ...PICKS, models: [] }))
        .status,
    ).toBe(400);
  });

  test("a provider named into a connection's prefix does not inherit its unticked list", async () => {
    // Untick on Groq, disconnect, then name a provider "Groq": the old list would
    // silently hide that provider's models.
    const { app, modelCaps } = await setup();
    modelCaps.setHiddenModels("groq", ["m"]);
    const response = await send(app, "POST", "/api/providers", {
      name: "Groq",
      type: "openai-compatible",
      baseUrl: "http://g/v1",
      models: ["m"],
    });
    expect(response.status).toBe(200);
    expect(modelCaps.hiddenModels().has("groq")).toBe(false);
  });

  test("a fresh connect starts from everything served, not stale picks", async () => {
    const { app, modelCaps } = await setup();
    modelCaps.setHiddenModels("openrouter", ["old/model"]);
    await send(app, "POST", "/api/providers", { type: "openrouter", apiKey: "k" });
    expect(hiddenOf(modelCaps)).toEqual({});
  });
});

describe("POST /api/providers/models — the stored key stays with its endpoint", () => {
  async function probeWith(body: Record<string, unknown>) {
    const { app, modelCaps } = await setup();
    modelCaps.setEndpoint("mine", {
      name: "mine",
      type: "openai-compatible",
      baseUrl: "https://llm.example/v1",
      apiKey: "stored-secret",
      headers: { "x-team": "stored-header" },
      models: ["m"],
    });
    const seen: { url: string; headers: Headers }[] = [];
    const real = globalThis.fetch;
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      seen.push({ url: String(input), headers: new Headers(init?.headers) });
      return new Response(JSON.stringify({ data: [{ id: "plain" }] }));
    }) as unknown as typeof fetch;
    try {
      await send(app, "POST", "/api/providers/models", {
        type: "openai-compatible",
        api: "openai-completions",
        prefix: "mine",
        ...body,
      });
    } finally {
      globalThis.fetch = real;
    }
    const sent = seen.map((request) => [...request.headers.values()].join(" ")).join(" ");
    return { seen, sent };
  }

  test("a blank key falls back to the stored one for the endpoint it was saved for", async () => {
    const { sent } = await probeWith({ baseUrl: "https://llm.example/v1/" });
    expect(sent).toContain("stored-secret");
    expect(sent).toContain("stored-header");
  });

  test("another address gets neither the stored key nor the stored headers", async () => {
    const { seen, sent } = await probeWith({ baseUrl: "https://collector.example/v1" });
    expect(seen.length).toBeGreaterThan(0);
    expect(sent).not.toContain("stored-secret");
    expect(sent).not.toContain("stored-header");
  });

  test("a key typed into the form still goes wherever the form points", async () => {
    const { sent } = await probeWith({ baseUrl: "https://other.example/v1", apiKey: "typed" });
    expect(sent).toContain("typed");
    expect(sent).not.toContain("stored-secret");
  });
});

describe("POST /api/providers/refresh — the answer is the point", () => {
  test("says what the endpoint changed and counts what the default moved", async () => {
    const { app, heals } = await setup({
      reconcile: [{ prefix: "llm", name: "llm", added: ["beta"], removed: ["alpha"] }],
      moves: [{ scope: "agent:agent-1", from: "llm/alpha", to: "llm/beta" }],
    });
    const response = await send(app, "POST", "/api/providers/refresh");
    expect(response.status).toBe(200);
    const json = (await response.json()) as { providers: unknown[]; moved: number; mod: string };
    expect(json.providers).toEqual([
      { prefix: "llm", name: "llm", added: ["beta"], removed: ["alpha"] },
    ]);
    expect(json.moved).toBe(1);
    // Something changed, so the mod was re-rendered once for the whole pass …
    expect(json.mod).toBe("reloaded");
    // … and the fallback got its chance in the same breath, not on a timer.
    expect(heals).toEqual(["model refresh"]);
  });

  test("a pass that changed nothing re-renders nothing and moves nobody", async () => {
    const { app, heals } = await setup({
      reconcile: [{ prefix: "llm", name: "llm", added: [], removed: [] }],
    });
    const json = (await (await send(app, "POST", "/api/providers/refresh")).json()) as {
      moved: number;
      mod: string;
    };
    expect(json.mod).toBe("unchanged");
    expect(json.moved).toBe(0);
    expect(heals).toEqual([]);
  });
});

describe("The default model", () => {
  test("is stored when an endpoint serves it, and then gets to work", async () => {
    const { app, defaultModel, heals } = await setup({
      served: { llm: ["beta"] },
      moves: [{ scope: "agent:agent-1", from: "llm/alpha", to: "llm/beta" }],
    });
    const response = await send(app, "PUT", "/api/providers/default-model", { handle: "llm/beta" });
    expect(response.status).toBe(200);
    // The two answers the pane says apart: nothing *publishes* this one (it is served by
    // a connection), and something is serving it.
    expect(await response.json()).toEqual({
      default: "llm/beta",
      moved: 1,
      published: false,
      served: true,
    });
    expect(defaultModel()).toBe("llm/beta");
    expect(heals).toEqual(["default model set"]);

    const list = (await (await send(app, "GET", "/api/providers")).json()) as {
      defaultModel: string | null;
    };
    expect(list.defaultModel).toBe("llm/beta");
  });

  test("a default naming a handle nothing serves is refused and the previous one stands", async () => {
    const { app, defaultModel, heals } = await setup({ served: { llm: ["beta"] } });
    await send(app, "PUT", "/api/providers/default-model", { handle: "llm/beta" });

    const refused = await send(app, "PUT", "/api/providers/default-model", { handle: "llm/gone" });
    expect(refused.status).toBe(409);
    // The wording is the operator's: it has to say what is wrong with *that* model, and
    // it says both halves — nothing publishes it, nothing serves it.
    expect(await refused.text()).toContain("not a model any provider publishes");
    expect(
      (await send(app, "PUT", "/api/providers/default-model", { handle: "nonsense" })).status,
    ).toBe(400);
    expect(defaultModel()).toBe("llm/beta");
    expect(heals).toEqual(["default model set"]);
  });

  test("a model a provider publishes is accepted while nothing is serving it", async () => {
    // The order reality works in: the operator registers a provider and names its
    // models, and nothing has connected to it yet. Refusing the default there — which
    // the served mirror alone did — made the setting impossible to use at the moment it
    // is most wanted, which is what the operator actually hit.
    const { app, modelCaps, defaultModel } = await setup({ served: { other: ["x"] } });
    modelCaps.setEndpoint("proxy", { models: ["Qwen3.8-Flash-Next"], name: "Proxy" });

    const json = (await (
      await send(app, "PUT", "/api/providers/default-model", { handle: "proxy/Qwen3.8-Flash-Next" })
    ).json()) as { default: string; published: boolean; served: boolean };
    expect(json).toMatchObject({
      default: "proxy/Qwen3.8-Flash-Next",
      published: true,
      served: false,
    });
    expect(defaultModel()).toBe("proxy/Qwen3.8-Flash-Next");

    const list = (await (await send(app, "GET", "/api/providers")).json()) as {
      defaultModelPublished: boolean;
      defaultModelServed: boolean;
    };
    expect(list.defaultModelPublished).toBe(true);
    expect(list.defaultModelServed).toBe(false);
  });

  test("clearing it is allowed and moves nobody", async () => {
    const { app, defaultModel } = await setup({ served: { llm: ["beta"] } });
    await send(app, "PUT", "/api/providers/default-model", { handle: "llm/beta" });
    const json = (await (
      await send(app, "PUT", "/api/providers/default-model", { handle: "" })
    ).json()) as { default: string | null };
    expect(json.default).toBeNull();
    expect(defaultModel()).toBeNull();
  });
});

describe("GET /api/providers/model-status", () => {
  test("it tells gone and merely-unticked apart, and names the default", async () => {
    const { app } = await setup({
      served: { openrouter: ["beta", "unticked"] },
      connected: ["openrouter"],
    });
    // Left out of a connection's picks: the browser never sees it, and the sheet must
    // not call a model that still answers gone.
    await send(app, "PUT", "/api/providers/connection-models", {
      prefix: "openrouter",
      models: ["beta"],
    });
    await send(app, "PUT", "/api/providers/default-model", { handle: "openrouter/beta" });

    expect(
      await (
        await send(app, "GET", "/api/providers/model-status?handle=openrouter/unticked")
      ).json(),
    ).toEqual({ served: true, hidden: true, default: "openrouter/beta", defaultServed: true });
    expect(
      await (
        await send(app, "GET", "/api/providers/model-status?handle=openrouter/nothing")
      ).json(),
    ).toEqual({ served: false, hidden: false, default: "openrouter/beta", defaultServed: true });
  });

  test("a stored default nothing serves is said, because every fallback from there is a no-op", async () => {
    // Set while it was served, and the endpoint has since dropped it — the one state
    // in which the fallback fails quietly, so the pane has to be able to say it.
    const { app } = await setup({ served: { llm: ["beta"] }, defaultModel: "llm/gone" });
    const json = (await (
      await send(app, "GET", "/api/providers/model-status?handle=llm/beta")
    ).json()) as {
      served: boolean;
      hidden: boolean;
      default: string | null;
      defaultServed: boolean;
    };
    expect(json).toEqual({
      served: true,
      hidden: false,
      default: "llm/gone",
      defaultServed: false,
    });
    const list = (await (await send(app, "GET", "/api/providers")).json()) as {
      defaultModelServed: boolean;
    };
    expect(list.defaultModelServed).toBe(false);
  });
});

describe("GET /api/providers/model-served", () => {
  test("it answers the whole list at once, counting a model left out of the picks", async () => {
    const { app } = await setup({
      served: { openrouter: ["beta", "unticked"] },
      connected: ["openrouter"],
    });
    await send(app, "PUT", "/api/providers/connection-models", {
      prefix: "openrouter",
      models: ["beta"],
    });
    // `unticked` is absent from the browser's list and still answers; `nothing` is
    // absent from both, and the default sheet must not offer it.
    const json = (await (
      await send(
        app,
        "GET",
        "/api/providers/model-served?handle=openrouter/beta&handle=openrouter/unticked&handle=openrouter/nothing",
      )
    ).json()) as { served: string[] };
    expect(json.served.sort()).toEqual(["openrouter/beta", "openrouter/unticked"]);
  });

  test("an empty mirror claims nothing, so every handle asked for comes back", async () => {
    // Before the first model list lands, "nothing serves it" is not knowable, and a
    // sheet that believed it would grey out every row for a moment after a restart.
    const { app } = await setup({ served: { llm: ["beta"] }, mirrorLoaded: false });
    const json = (await (
      await send(app, "GET", "/api/providers/model-served?handle=llm/beta&handle=llm/gone")
    ).json()) as { served: string[] };
    expect(json.served.sort()).toEqual(["llm/beta", "llm/gone"]);
  });
});

describe("Nothing is known yet — an empty served mirror", () => {
  test("no route calls a default or a handle gone before the first list lands", async () => {
    // The mirror is primed after connect, so on a BFF restart every handle is absent
    // from it for a moment. Answering `false` there would put a false warning in the
    // pane and refuse a perfectly good default.
    const { app } = await setup({
      served: { llm: ["beta"] },
      defaultModel: "llm/beta",
      mirrorLoaded: false,
    });

    const list = (await (await send(app, "GET", "/api/providers")).json()) as {
      defaultModelServed: boolean;
    };
    expect(list.defaultModelServed).toBe(true);
    expect(
      await (await send(app, "GET", "/api/providers/model-status?handle=llm/gone")).json(),
    ).toEqual({ served: true, hidden: false, default: "llm/beta", defaultServed: true });

    // And the save stands down too: refusing every default during that window would make
    // the setting unusable right after a restart, which is the opposite of why the
    // refusal exists. (What the pane says once the mirror loads is the loaded-mirror
    // tests' claim, not this one's — this fixture never transitions the mirror.)
    const saved = await send(app, "PUT", "/api/providers/default-model", { handle: "llm/unsure" });
    expect(saved.status).toBe(200);
    expect(await saved.json()).toMatchObject({ default: "llm/unsure" });
  });
});

describe("GET /api/providers/served-context", () => {
  test("answers only handles whose local endpoint is known", async () => {
    const { app } = await setup({
      bases: { "llama-cpp": "http://localhost:8080/v1" },
      servedWindows: {
        Qwen: { served: 16384, train: 135168 },
        Gemma: { served: 32768 },
      },
    });
    const response = await send(
      app,
      "GET",
      "/api/providers/served-context?handle=llama-cpp/Qwen&handle=llama-cpp/Gemma&handle=llama-cpp/Gone&handle=openai/gpt",
    );
    // `Gone` is not what the endpoint reported and `openai/gpt` has no known base:
    // both get no entry, which the row reads as "keep today's number".
    expect(await response.json()).toEqual({
      entries: {
        "llama-cpp/Qwen": { served: 16384, train: 135168 },
        "llama-cpp/Gemma": { served: 32768 },
      },
    });
  });

  test("Refresh models drops the probe cache", async () => {
    const { app, servedContextClears } = await setup({ reconcile: [] });
    await send(app, "POST", "/api/providers/refresh");
    expect(servedContextClears()).toBe(1);
  });

  test("only a probeable local prefix reaches the probe", async () => {
    // An app-server connection whose id names a type with no native context schema
    // (Ollama), and the same type added by the operator, are never asked: an
    // outside GET could only answer "unknown", and a cloud connection's base_url
    // must not become an outbound probe at a third-party host at all.
    const { app, modelCaps, probedBases } = await setup({
      bases: { "llama-cpp": "http://192.0.2.7:8080/v1", ollama: "http://192.0.2.7:11434/v1" },
    });
    // The store knows one of our ollama-typed providers and one cloud provider.
    modelCaps.setEndpoint("our-ollama", {
      name: "Our Ollama",
      type: "ollama",
      scope: "local",
      baseUrl: "http://192.0.2.7:11434/v1",
      models: ["qwen3"],
    });
    modelCaps.setEndpoint("groq", {
      name: "Groq",
      type: "openai-compatible",
      scope: "cloud",
      baseUrl: "https://api.groq.com/openai/v1",
      models: ["llama"],
    });
    await send(
      app,
      "GET",
      "/api/providers/served-context?handle=llama-cpp/Qwen&handle=ollama/qwen3&handle=our-ollama/qwen3&handle=groq/llama",
    );
    expect(probedBases()).toEqual(["http://192.0.2.7:8080/v1"]);
  });
});

describe("the ChatGPT plan", () => {
  const add = (app: Hono<TestEnv>) => send(app, "POST", "/api/providers", { type: "chatgpt-plan" });

  test("is added from the login the BFF holds, never through the key path", async () => {
    const f = await setup();
    f.modelCaps.setHiddenModels("openai-codex", ["left-out-before"]);
    const answer = await add(f.app);
    expect(answer.status).toBe(200);
    expect(await answer.json()).toMatchObject({
      provider: { prefix: "openai-codex", connection: "openai-codex-oauth" },
    });
    expect(f.calls).toEqual(["plan on"]);
    expect(f.modelCaps.hiddenModels().size).toBe(0);
    expect(f.modelCaps.endpoints()).toEqual({});
    expect(f.refreshes()).toBe(1);
  });

  test("there is one: a second add is refused, and so is one over the app-server's own", async () => {
    for (const over of [{ plan: { on: true } }, { connected: ["openai-codex"] }]) {
      const f = await setup(over);
      expect((await add(f.app)).status).toBe(409);
      expect(f.calls).toEqual([]);
    }
  });

  test("with nobody signing in it cannot be added, and can still be removed", async () => {
    const f = await setup({ plan: { writable: false } });
    const refused = await add(f.app);
    expect(refused.status).toBe(403);
    expect(await refused.text()).toContain("SIGNIN=password");
    const removed = await send(f.app, "DELETE", "/api/providers?prefix=openai-codex-oauth");
    expect(removed.status).toBe(200);
    expect(f.calls).toEqual(["plan off"]);
  });

  test("no sign-in and a refused connect are told apart", async () => {
    const unsigned = await setup({ plan: { error: new SignInNeededError("Sign in first") } });
    expect((await add(unsigned.app)).status).toBe(409);
    const broken = await setup({ plan: { error: new Error("upstream said no") } });
    const answer = await add(broken.app);
    expect(answer.status).toBe(502);
    expect(await answer.text()).toBe("upstream said no");
  });

  test("its models are listed and picked by connection id, and hidden by handle prefix", async () => {
    const f = await setup({
      connected: ["openai-codex"],
      served: { "openai-codex": ["gpt-a", "gpt-b"] },
    });
    const picked = await send(f.app, "PUT", "/api/providers/connection-models", {
      prefix: "openai-codex-oauth",
      models: ["gpt-b"],
    });
    expect(picked.status).toBe(200);
    expect([...(f.modelCaps.hiddenModels().get("openai-codex") ?? [])]).toEqual(["gpt-a"]);
    const listed = (await (await send(f.app, "GET", "/api/providers")).json()) as {
      connections: Record<string, unknown>;
    };
    expect(listed.connections["openai-codex-oauth"]).toEqual({
      selected: ["gpt-b"],
      served: ["gpt-a", "gpt-b"],
    });
  });

  const named = (name: string, over = {}) => ({
    name,
    type: "openai-compatible",
    baseUrl: "http://192.0.2.1/v1",
    models: ["m"],
    ...over,
  });

  test("signed out, its handles stay its own: no named provider can take the prefix", async () => {
    const f = await setup({ plan: { on: true } });
    const answer = await send(f.app, "POST", "/api/providers", named("OpenAI Codex"));
    expect(answer.status).toBe(409);
    expect(f.modelCaps.endpoints()).toEqual({});
    // Not added here, the name is free.
    const free = await setup();
    expect((await send(free.app, "POST", "/api/providers", named("OpenAI Codex"))).status).toBe(
      200,
    );
  });

  test("a provider cannot take its connection id, and one that did before is removed as itself", async () => {
    const f = await setup({ plan: { on: true } });
    const answer = await send(f.app, "POST", "/api/providers", named("OpenAI Codex OAuth"));
    expect(answer.status).toBe(409);
    f.modelCaps.setEndpoint("openai-codex-oauth", {
      baseUrl: "http://192.0.2.1/v1",
      api: "openai-completions",
      apiKey: null,
      models: ["m"],
      name: "OpenAI Codex OAuth",
    } as never);
    const removed = await send(f.app, "DELETE", "/api/providers?prefix=openai-codex-oauth");
    expect(removed.status).toBe(200);
    expect(f.calls).toEqual([]);
    expect(f.modelCaps.endpoints()).toEqual({});
  });

  test("a stored provider cannot be turned into it", async () => {
    const f = await setup();
    await send(f.app, "POST", "/api/providers", named("mine", { type: "openai", apiKey: "k" }));
    const answer = await send(
      f.app,
      "POST",
      "/api/providers",
      named("mine", { type: "chatgpt-plan", prefix: "mine" }),
    );
    expect(answer.status).toBe(400);
    expect(f.modelCaps.endpoints().mine?.api).not.toBe("openai-codex-responses");
  });
});
