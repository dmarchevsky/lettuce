/**
 * The context line of a local model row, proved in a mount: the served window the
 * endpoint reports leads, the training window rides beside it only when it differs,
 * and an endpoint that answers nothing leaves today's plain number on screen.
 *
 * The three states are one row apart in markup, so the claim a reading cannot
 * settle — what the pane shows once `served-context` answers — is what this mounts.
 */
import { afterEach, expect, test } from "bun:test";
import type { SessionApi } from "../state/use-session.ts";
import { click, mount, settle } from "../test/harness.tsx";
import { ProvidersSection } from "./ProvidersSection.tsx";

function fakeSession(): SessionApi {
  return {
    ready: true,
    request: async (type: string) => {
      if (type === "list_connect_providers") return { providers: [], success: true };
      if (type === "list_models") {
        return {
          entries: [{ handle: "llama-cpp/Qwen", label: "Qwen" }],
          available_handles: ["llama-cpp/Qwen"],
        };
      }
      return {};
    },
  } as unknown as SessionApi;
}

async function setup(servedEntries: Record<string, { served?: number; train?: number }>) {
  const previousFetch = globalThis.fetch;
  globalThis.fetch = (async (input: unknown) => {
    const url = String(input);
    if (url.startsWith("/api/providers?") || url === "/api/providers") {
      return Response.json({
        types: [],
        providers: [
          {
            prefix: "llama-cpp",
            name: "Local Llama",
            type: "llama-cpp",
            api: "openai-completions",
            scope: "local",
            baseUrl: "http://192.0.2.7:8080/v1",
            models: ["Qwen"],
            heldBack: [],
            hasKey: false,
            headerNames: [],
          },
        ],
        connections: {},
        defaultModel: null,
        defaultModelPublished: true,
        defaultModelServed: true,
      });
    }
    if (url.startsWith("/api/model-caps")) {
      return Response.json({
        models: {
          "llama-cpp/Qwen": {
            vision: false,
            thinking: false,
            contextWindow: 135168,
            maxTokens: 8192,
          },
        },
        endpoints: {},
      });
    }
    if (url.startsWith("/api/providers/served-context")) {
      return Response.json({ entries: servedEntries });
    }
    throw new Error(`unexpected fetch: ${url}`);
  }) as typeof globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = previousFetch;
  });

  const handle = await mount(<ProvidersSection session={fakeSession()} />);
  await settle();
  // Expand the provider's model list; the first expansion is what asks.
  const expander = handle.all("button").find((el) => (el.textContent ?? "").includes("Model"));
  if (!expander) throw new Error("no model-list expander rendered");
  await click(expander);
  await settle();
  // The section renders several lists (the default row, the providers, the nested
  // model list); the claim is about the whole pane's words.
  return {
    listText: () =>
      handle
        .all("ul.list")
        .map((el) => el.textContent ?? "")
        .join(" "),
  };
}

test("served context: served and train are named together when they differ", async () => {
  const { listText } = await setup({ "llama-cpp/Qwen": { served: 16384, train: 135168 } });
  expect(listText()).toContain("served 16k · train 132k");
});

test("served context: one reported window is said alone", async () => {
  const { listText } = await setup({ "llama-cpp/Qwen": { served: 32768 } });
  expect(listText()).toContain("served 32k");
});

test("served context: an endpoint that answers nothing keeps the plain number", async () => {
  const { listText } = await setup({});
  const text = listText();
  expect(text).toContain("132k");
  expect(text).not.toContain("served");
});
