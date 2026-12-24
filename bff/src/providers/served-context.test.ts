import { describe, expect, test } from "bun:test";
import {
  nativeBaseUrl,
  parseNativeModels,
  parseNativeProps,
  ServedContextCache,
} from "./served-context.ts";

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    headers: { "content-type": "application/json" },
  });
}

const MODELS_BOTH = {
  data: [
    {
      id: "Qwen3-14B-Q5",
      meta: { n_ctx: 16384, n_ctx_train: 135168 },
    },
    { id: "gemma-3-4b-it", meta: { n_ctx: 32768, n_ctx_train: 32768 } },
    { id: "no-meta" },
  ],
};

const MODELS_NO_META = { data: [{ id: "alpha" }, { id: "beta" }] };

describe("served context probe", () => {
  test("native base URL is the OpenAI base one /v1 up", () => {
    expect(nativeBaseUrl("http://localhost:8080/v1")).toBe("http://localhost:8080");
    expect(nativeBaseUrl("http://localhost:8080/v1/")).toBe("http://localhost:8080");
    expect(nativeBaseUrl("http://host:9/llama")).toBe("http://host:9/llama");
  });

  test("parses served and train from the native /models metadata", () => {
    const windows = parseNativeModels(MODELS_BOTH);
    expect(windows.get("Qwen3-14B-Q5")).toEqual({ served: 16384, train: 135168 });
    expect(windows.get("gemma-3-4b-it")).toEqual({ served: 32768, train: 32768 });
    expect(windows.has("no-meta")).toBe(false);
  });

  test("one field alone is still an answer", () => {
    const windows = parseNativeModels({ data: [{ id: "a", meta: { n_ctx: 4096 } }] });
    expect(windows.get("a")).toEqual({ served: 4096 });
    const trainOnly = parseNativeModels({ data: [{ id: "a", meta: { n_ctx_train: 8192 } }] });
    expect(trainOnly.get("a")).toEqual({ train: 8192 });
  });

  test("the /props fallback answers the served window alone", () => {
    expect(parseNativeProps({ default_generation_settings: { n_ctx: 2048 } })).toBe(2048);
    expect(parseNativeProps({ default_generation_settings: {} })).toBeNull();
    expect(parseNativeProps(null)).toBeNull();
  });

  test("a probe is cached while fresh, and Refresh clears it", async () => {
    let calls = 0;
    let now = 0;
    const cache = new ServedContextCache({
      now: () => now,
      fetch: async () => {
        calls += 1;
        return jsonResponse(MODELS_BOTH);
      },
    });
    const windows = await cache.windowsForBase("http://localhost:8080/v1");
    expect(windows.get("Qwen3-14B-Q5")?.served).toBe(16384);
    now += 30_000;
    await cache.windowsForBase("http://localhost:8080/v1");
    expect(calls).toBe(1);
    now += 31_000;
    await cache.windowsForBase("http://localhost:8080/v1");
    expect(calls).toBe(2);
    cache.clear();
    await cache.windowsForBase("http://localhost:8080/v1");
    expect(calls).toBe(3);
  });

  test("the older data-less shape answers through /props by name", async () => {
    const seen: string[] = [];
    const cache = new ServedContextCache({
      fetch: async (url) => {
        seen.push(url);
        if (url.includes("/props")) {
          return jsonResponse({ default_generation_settings: { n_ctx: 4096 } });
        }
        return jsonResponse({ models: [{ name: "legacy-model" }] });
      },
    });
    const windows = await cache.windowsForBase("http://localhost:8080/v1");
    expect(windows.get("legacy-model")).toEqual({ served: 4096 });
    expect(seen.some((url) => url.includes("props?model=legacy-model"))).toBe(true);
  });

  test("metadata in the older container is read too", () => {
    const windows = parseNativeModels({
      models: [{ name: "older", meta: { n_ctx: 8192, n_ctx_train: 32768 } }],
    });
    expect(windows.get("older")).toEqual({ served: 8192, train: 32768 });
  });

  test("a server without /models metadata falls back to /props per model", async () => {
    const seen: string[] = [];
    const cache = new ServedContextCache({
      fetch: async (url) => {
        seen.push(url);
        if (url.includes("/props")) {
          return jsonResponse({ default_generation_settings: { n_ctx: 1024 } });
        }
        return jsonResponse(MODELS_NO_META);
      },
    });
    const windows = await cache.windowsForBase("http://localhost:8080/v1");
    expect(windows.get("alpha")).toEqual({ served: 1024 });
    expect(windows.get("beta")).toEqual({ served: 1024 });
    expect(seen.filter((url) => url.includes("/props"))).toHaveLength(2);
  });

  test("an unreachable endpoint is unknown, not an error, and retried sooner", async () => {
    let calls = 0;
    let now = 0;
    const cache = new ServedContextCache({
      now: () => now,
      fetch: async () => {
        calls += 1;
        throw new Error("connect ECONNREFUSED");
      },
    });
    expect((await cache.windowsForBase("http://localhost:8080/v1")).size).toBe(0);
    now += 29_000; // still inside the shorter unknown TTL
    await cache.windowsForBase("http://localhost:8080/v1");
    expect(calls).toBe(1);
    now += 2_000; // past it: an unknown answer is retried sooner than a good one
    await cache.windowsForBase("http://localhost:8080/v1");
    expect(calls).toBe(2);
  });

  test("concurrent callers share one probe", async () => {
    let calls = 0;
    const cache = new ServedContextCache({
      fetch: async () => {
        calls += 1;
        return jsonResponse(MODELS_BOTH);
      },
    });
    const [a, b] = await Promise.all([
      cache.windowsForBase("http://localhost:8080/v1"),
      cache.windowsForBase("http://localhost:8080"),
    ]);
    expect(calls).toBe(1);
    expect(a.get("Qwen3-14B-Q5")?.train).toBe(135168);
    expect(b.get("Qwen3-14B-Q5")?.train).toBe(135168);
  });
});
