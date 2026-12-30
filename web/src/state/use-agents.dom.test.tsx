/**
 * Creating an agent, driven through the hook the New agent dialog uses.
 *
 * The preset path is pinned command by command: a copy of another agent (`cloneAgent`)
 * shares its closing steps, and sharing them must not move anything a preset sends.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { renderHook, settle } from "../test/harness.tsx";
import { type AgentsApi, useAgents } from "./use-agents.ts";
import type { SessionApi } from "./use-session.ts";

interface Sent {
  type: string;
  body: Record<string, unknown> | undefined;
}

const gaps = { notCopied: ["linked.md"], notExecutable: ["run.sh"], sameReflection: false };
const realFetch = globalThis.fetch;
let sent: Sent[] = [];
/** Every HTTP write the hook made, as `METHOD path body`. */
let writes: string[] = [];
let httpReply: (path: string) => Response | null = () => null;

beforeEach(() => {
  sent = [];
  writes = [];
  httpReply = () => null;
  globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
    const path = String(input);
    if (init?.method) writes.push(`${init.method} ${path} ${String(init.body)}`);
    const custom = httpReply(path);
    if (custom) return custom;
    if (path.startsWith("/api/agents/avatar/")) return Response.json({ avatars: {} });
    if (path === "/api/agents/flags")
      return Response.json({ pinned: [], archived: [], avatars: {} });
    return Response.json({ ids: [] });
  }) as unknown as typeof globalThis.fetch;
});
afterEach(() => {
  globalThis.fetch = realFetch;
});

const answers: Record<string, unknown> = {
  agent_list: { success: true, agents: [{ id: "agent-new", name: "Mine" }] },
  conversation_list: { success: true, conversations: [{ id: "conv-1", summary: null }] },
  create_agent: { success: true, agent_id: "agent-new", name: "Letta Code" },
  agent_update: { success: true },
  conversation_create: { success: true, conversation: { id: "conv-1" } },
};

async function hook(): Promise<{ current(): AgentsApi }> {
  const session = {
    ready: true,
    upstream: "connected",
    deletionPulse: 0,
    archivalNotice: null,
    request: async (type: string, body?: Record<string, unknown>) => {
      sent.push({ type, body });
      return answers[type];
    },
  } as unknown as SessionApi;
  const handle = await renderHook(() => useAgents(session));
  await settle();
  sent = [];
  writes = [];
  return handle;
}

describe("creating an agent from a preset", () => {
  test("sends exactly create, name, first conversation, then the list refresh", async () => {
    const api = await hook();
    let result: unknown;
    await settle(() => {
      void api
        .current()
        .createAgent("memo", {
          name: " Mine ",
          system: "",
          modelHandle: "llama/gemma",
          avatar: { glyph: "🥬" },
        })
        .then((value) => {
          result = value;
        });
    });
    await settle();

    expect(sent.slice(0, 4)).toEqual([
      { type: "create_agent", body: { personality: "memo", model: "llama/gemma" } },
      { type: "agent_update", body: { agent_id: "agent-new", body: { name: "Mine" } } },
      { type: "conversation_create", body: { body: { agent_id: "agent-new" } } },
      { type: "agent_list", body: { query: { limit: 100 } } },
    ]);
    expect(writes).toEqual([`PUT /api/agents/avatar/agent-new {"glyph":"🥬"}`]);
    expect(result).toEqual({ id: "agent-new", faceFailed: false });
    expect(api.current().agentId).toBe("agent-new");
    expect(api.current().conversationId).toBe("conv-1");
  });

  test("without a model or a face it sends neither", async () => {
    const api = await hook();
    await settle(() => {
      void api.current().createAgent("blank", { name: "Mine", system: "", modelHandle: null });
    });
    await settle();
    expect(sent[0]).toEqual({ type: "create_agent", body: { personality: "blank" } });
    expect(writes).toEqual([]);
  });
});

describe("creating an agent as a copy", () => {
  const draft = { name: " Mine ", system: "", modelHandle: null, avatar: { glyph: "🥬" } };

  test("the BFF copies first; only then does the conversation open and the face land", async () => {
    httpReply = (path) => {
      if (path !== "/api/agents/clone") return null;
      expect(sent).toEqual([]);
      return Response.json({ id: "agent-new", ...gaps });
    };
    const api = await hook();
    let result: unknown;
    await settle(() => {
      void api
        .current()
        .cloneAgent("agent-old", draft)
        .then((value) => {
          result = value;
        });
    });
    await settle();
    expect(writes).toEqual([
      `POST /api/agents/clone {"source":"agent-old","name":"Mine","model":null}`,
      `PUT /api/agents/avatar/agent-new {"glyph":"🥬"}`,
    ]);
    expect(sent.slice(0, 2).map((command) => command.type)).toEqual([
      "conversation_create",
      "agent_list",
    ]);
    expect(result).toEqual({ id: "agent-new", faceFailed: false, ...gaps });
    expect(api.current().agentId).toBe("agent-new");
  });

  test("a refused copy rejects with the BFF's reason and opens nothing", async () => {
    httpReply = (path) =>
      path === "/api/agents/clone" ? new Response("Could not copy Old", { status: 502 }) : null;
    const api = await hook();
    let reason = "";
    await settle(() => {
      void api
        .current()
        .cloneAgent("agent-old", draft)
        .catch((cause: Error) => {
          reason = cause.message;
        });
    });
    await settle();
    expect(reason).toBe("Could not copy Old");
    expect(sent).toEqual([]);
  });
});
