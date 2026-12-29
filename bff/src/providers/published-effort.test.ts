import { describe, expect, test } from "bun:test";
import { PublishedEfforts, publishedEffort } from "./published-effort.ts";

describe("publishedEffort", () => {
  test("published, off by default, absent and malformed", () => {
    expect(publishedEffort({ default_effort: "max", default_enabled: true })).toBe("max");
    // OpenRouter does not say what an absent `default_enabled` means; it is not "off".
    expect(publishedEffort({ default_effort: "high" })).toBe("high");
    expect(publishedEffort({ default_effort: "high", default_enabled: false })).toBe("none");
    expect(publishedEffort({ default_effort: "none" })).toBe("none");
    for (const nothing of [
      { mandatory: false },
      {},
      null,
      undefined,
      "high",
      { default_effort: 3 },
    ]) {
      expect(publishedEffort(nothing)).toBeNull();
    }
    expect(publishedEffort({ default_effort: "ludicrous" })).toBeNull();
  });
});

const LIST = {
  data: [
    { id: "z-ai/glm-5.3", reasoning: { default_effort: "max" } },
    { id: "xiaomi/mimo-v2.6-pro", reasoning: { mandatory: false } },
    { id: "plain/model" },
    null,
  ],
};

function efforts(start: { wanted?: boolean; live?: boolean; baseUrl?: string } = {}) {
  const world = {
    wanted: start.wanted ?? true,
    live: start.live ?? true,
    baseUrl: start.baseUrl,
    answer: (): Response => Response.json(LIST),
  };
  const asked: string[] = [];
  const logs: string[] = [];
  const published = new PublishedEfforts({
    wanted: () => world.wanted,
    connection: () => ({ live: world.live, baseUrl: world.baseUrl }),
    fetch: async (url) => {
      asked.push(url);
      return world.answer();
    },
    log: (message) => logs.push(message),
  });
  return { published, world, asked, logs };
}

describe("PublishedEfforts", () => {
  test("it reads the connection's own list, once until asked again", async () => {
    const h = efforts();
    await h.published.ensure();
    await h.published.ensure();
    expect(h.asked).toEqual(["https://openrouter.ai/api/v1/models"]);
    expect(h.published.get("openrouter/z-ai/glm-5.3")).toBe("max");
    expect(h.published.get("openrouter/xiaomi/mimo-v2.6-pro")).toBeNull();
    // Another provider serving the same model name publishes nothing.
    expect(h.published.get("proxy/z-ai/glm-5.3")).toBeNull();

    await h.published.refresh();
    expect(h.asked.length).toBe(2);
    h.world.baseUrl = "https://router.example/v1/";
    await h.published.ensure();
    expect(h.asked.at(-1)).toBe("https://router.example/v1/models");
  });

  test("no request is made while another option is chosen", async () => {
    const other = efforts({ wanted: false });
    await other.published.refresh();
    await other.published.ensure();
    expect(other.asked).toEqual([]);
    // Nor without a live OpenRouter connection to be reading for.
    const offline = efforts({ live: false });
    await offline.published.refresh();
    expect(offline.asked).toEqual([]);
  });

  test("a list that cannot be read is one log line and nothing published", async () => {
    const h = efforts();
    await h.published.refresh();
    for (const answer of [
      () => new Response("no", { status: 503 }),
      () => new Response("<html>"),
      () => Response.json({ models: [] }),
      () => {
        throw new Error("offline");
      },
    ]) {
      h.logs.length = 0;
      h.world.answer = answer;
      await h.published.refresh();
      expect(h.logs.length).toBe(1);
      expect(h.published.get("openrouter/z-ai/glm-5.3")).toBeNull();
    }
    // A failure is not remembered as an answer: the next connect asks again.
    h.world.answer = () => Response.json(LIST);
    await h.published.ensure();
    expect(h.published.get("openrouter/z-ai/glm-5.3")).toBe("max");
  });
});
