/**
 * The ChatGPT plan as a provider, mounted: its row in every state of the sign-in, and
 * the two sheets that add and edit it. One fake server stands in for the BFF, so what a
 * sign-out leaves on the pane is what the routes would really answer next.
 */
import { afterEach, expect, test } from "bun:test";
import type { ChatGptLogin } from "../lib/chatgpt.ts";
import type { ProviderType } from "../lib/provider-registry.ts";
import type { SessionApi } from "../state/use-session.ts";
import { click, mount, type RenderHandle, settle } from "../test/harness.tsx";
import { ProvidersSection } from "./ProvidersSection.tsx";
import { ToastLayer } from "./Toast.tsx";

const ID = "openai-codex-oauth";
const TYPES: ProviderType[] = [
  {
    id: "openai-compatible",
    label: "OpenAI-compatible",
    scope: "local",
    api: "openai-completions",
    baseUrl: "",
    keyOptional: true,
  },
  {
    id: "chatgpt-plan",
    label: "ChatGPT plan",
    scope: "cloud",
    api: "openai-codex-responses",
    baseUrl: "",
    keyOptional: true,
    connection: ID,
    handlePrefix: "openai-codex",
    auth: "chatgpt",
  },
];

type State = "signed_in" | "signed_out" | "expired" | "waiting";

interface Server {
  state: State;
  /** The plan is a provider here. */
  added: boolean;
  /** The app-server holds a connection for it. */
  connected: boolean;
  defaultModel?: string | null;
  defaultModelServed?: boolean;
  writable?: boolean;
  usageDown?: boolean;
  /** How many agents are still on the plan while signed out; null when the BFF cannot say. */
  agentsLeft?: number | null;
  /** The sign-in's status cannot be read, or waits for this. */
  loginDown?: boolean;
  loginHeld?: Promise<void>;
  /** ChatGPT ends the login the moment its limits are read. */
  endsOnUsage?: boolean;
  /** Providers of the user's own. */
  providers?: unknown[];
}

const previousFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = previousFetch;
});

const account = { email: "you@example.com", plan: "plus" };

async function pane(server: Server) {
  const calls: string[] = [];
  /** Raw app-server commands other than the pane's reads. */
  const commands: string[] = [];
  const login = (): ChatGptLogin => {
    const extra = {
      writable: server.writable ?? true,
      usedBy: { mainModel: server.added, codexWorkers: false },
    };
    if (server.state === "signed_in") return { state: "signed_in", ...account, ...extra };
    const left = server.added ? { agentsLeft: server.agentsLeft ?? null } : {};
    if (server.state === "expired")
      return { state: "expired", ...account, error: null, ...extra, ...left };
    if (server.state === "waiting") {
      return {
        state: "waiting",
        url: "https://auth.openai.com/codex/device",
        code: "ABCD-12345",
        expiresAt: "2026-12-30T14:32:00Z",
        ...extra,
      };
    }
    return { state: "signed_out", error: null, ...extra, ...left };
  };
  globalThis.fetch = (async (input: unknown, init?: { method?: string; body?: string }) => {
    const path = String(input);
    const method = init?.method ?? "GET";
    if (method !== "GET") calls.push(`${method} ${path}${init?.body ? ` ${init.body}` : ""}`);
    if (path === "/api/chatgpt/usage") {
      if (server.endsOnUsage) {
        server.state = "expired";
        server.connected = false;
        return new Response("rejected", { status: 502 });
      }
      if (server.usageDown) return new Response("rate limited", { status: 502 });
      const limit = (windowDurationMins: number, usedPercent: number) => ({
        label: String(windowDurationMins),
        usedPercent,
        windowDurationMins,
        resetsAt: null,
      });
      return Response.json({ usage: { primary: limit(300, 12), secondary: limit(10_080, 34) } });
    }
    if (path.startsWith("/api/chatgpt")) {
      if (server.loginDown) return new Response("Too many requests", { status: 429 });
      await server.loginHeld;
      if (method === "POST") server.state = "waiting";
      if (method === "DELETE") {
        server.state = "signed_out";
        server.connected = false;
      }
      return Response.json(login());
    }
    if (path === "/api/providers/connection-models") return Response.json({});
    if (path.startsWith("/api/model-caps")) return Response.json({ models: {}, endpoints: {} });
    if (path.startsWith("/api/providers")) {
      if (method === "POST") {
        server.added = true;
        server.connected = true;
        return Response.json({
          provider: { prefix: "openai-codex", baseUrl: "" },
          mod: "unchanged",
        });
      }
      if (method === "DELETE") {
        server.added = false;
        server.connected = false;
        return Response.json({ removed: true, mod: "unchanged" });
      }
      return Response.json({
        types: TYPES,
        providers: server.providers ?? [],
        connections: server.connected
          ? { [ID]: { selected: ["gpt-a"], served: ["gpt-a", "gpt-b"] } }
          : {},
        defaultModel: server.defaultModel ?? null,
        defaultModelServed: server.defaultModelServed ?? true,
      });
    }
    return new Response("unexpected", { status: 500 });
  }) as unknown as typeof globalThis.fetch;

  const session = {
    ready: true,
    request: async (type: string) => {
      if (type === "list_connect_providers") {
        return {
          success: true,
          providers: [
            {
              id: ID,
              display_name: "ChatGPT Plus/Pro",
              provider_name: "chatgpt-plus-pro",
              provider_names: ["chatgpt-plus-pro", "openai-codex"],
              requires_api_key: false,
              is_oauth: true,
              connected: { is_connected: server.connected },
            },
          ],
        };
      }
      if (type === "list_models") {
        const handles = server.connected ? ["openai-codex/gpt-a"] : [];
        return {
          entries: handles.map((handle) => ({ id: handle, handle, label: handle })),
          available_handles: handles,
        };
      }
      commands.push(type);
      return {};
    },
    send: () => {},
  } as unknown as SessionApi;

  const h = await mount(
    <>
      <ProvidersSection session={session} />
      <ToastLayer />
    </>,
  );
  await settle();
  return { h, calls, commands };
}

const planRow = (h: RenderHandle) =>
  h.all("ul.list > li").find((el) => el.querySelector("strong")?.textContent === "ChatGPT plan");
const inRow = (h: RenderHandle, label: string) =>
  [...(planRow(h)?.querySelectorAll("button") ?? [])].find((el) => el.textContent === label);
const inDialog = (h: RenderHandle, label: string) =>
  h.all("[role=dialog] button").findLast((el) => el.textContent?.trim() === label) as
    | HTMLButtonElement
    | undefined;

const running: Server = { state: "signed_in", added: true, connected: true };

test("the row names the plan, the account and both limits", async () => {
  const { h } = await pane({ ...running });
  const text = planRow(h)?.textContent ?? "";
  expect(text).toContain("Plus");
  expect(text).toContain("Connected · you@example.com");
  expect(text).toContain("5-hour limit: 12% used");
  expect(text).toContain("7-day limit: 34% used");
  expect(text).toContain("Models (1 of 2)");
  h.unmount();
});

test("limits that cannot be read are left out, and the row stands", async () => {
  const { h } = await pane({ ...running, usageDown: true });
  const text = planRow(h)?.textContent ?? "";
  expect(text).toContain("Connected · you@example.com");
  expect(text).not.toContain("limit");
  h.unmount();
});

test("signed out, the row stays and says what became of its agents", async () => {
  const out: Server = { state: "signed_out", added: true, connected: false };
  const said = async (over: Partial<Server>) => {
    const { h } = await pane({ ...out, ...over });
    const text = planRow(h)?.querySelector("p.warning")?.textContent ?? "";
    expect(planRow(h)?.textContent).toContain("signed out");
    expect(inRow(h, "Sign in")).toBeDefined();
    await click(inRow(h, "Disconnect") as HTMLButtonElement);
    expect(h.text("[role=dialog]")).not.toContain("You stay signed in");
    h.unmount();
    return text;
  };
  expect(await said({ defaultModel: "llama/a", agentsLeft: 0 })).toContain(
    "moved to the default model",
  );
  // Moved is said only when it is known: a busy agent stays, and a restart forgets who to move.
  const one = await said({ defaultModel: "llama/a", agentsLeft: 1 });
  expect(one).toContain("1 agent is still on this plan and cannot answer");
  expect(one).not.toContain("moved");
  expect(await said({ defaultModel: "llama/a", agentsLeft: 3 })).toContain("3 agents are still");
  expect(await said({ defaultModel: "llama/a", agentsLeft: null })).not.toContain("moved");
  expect(await said({})).toContain("there is no default model");
  // A default that is not served, or is on the plan itself, caught nobody.
  expect(await said({ defaultModel: "llama/a", defaultModelServed: false })).toContain(
    "cannot answer",
  );
  expect(await said({ defaultModel: "openai-codex/gpt-a" })).toContain("cannot answer");
  expect(await said({ state: "expired", defaultModel: "llama/a", agentsLeft: 0 })).toContain(
    "moved",
  );
});

test("signed in with no connection says so instead of looking healthy", async () => {
  const { h } = await pane({ ...running, connected: false });
  expect(planRow(h)?.textContent).toContain("the app-server has not taken the sign-in");
  expect(inRow(h, "Sign in")).toBeUndefined();
  h.unmount();
});

test("while the sign-in cannot be read, the plan's connection offers no way past the BFF", async () => {
  const server: Server = { ...running, loginDown: true };
  const { h, commands } = await pane(server);
  expect(planRow(h)?.textContent).toContain("could not be read");
  expect(inRow(h, "Disconnect")).toBeUndefined();
  expect(inRow(h, "Edit")).toBeUndefined();
  server.loginDown = false;
  await click(inRow(h, "Try again") as HTMLButtonElement);
  await settle();
  expect(planRow(h)?.textContent).toContain("Connected · you@example.com");
  expect(commands).toEqual([]);
  h.unmount();
});

test("the connection is not listed as the app-server's own while the sign-in is on its way", async () => {
  const held = Promise.withResolvers<void>();
  const { h } = await pane({ ...running, loginHeld: held.promise });
  expect(h.button("Disconnect")).toBeNull();
  held.resolve();
  await settle();
  expect(planRow(h)?.textContent).toContain("Connected · you@example.com");
  h.unmount();
});

test("a login found dead while reading the limits turns the row to signed out", async () => {
  const { h } = await pane({ ...running, endsOnUsage: true });
  await settle();
  expect(planRow(h)?.textContent).toContain("signed out");
  expect(inRow(h, "Sign in")).toBeDefined();
  h.unmount();
});

test("editing another provider does not offer the plan as its type", async () => {
  const { h } = await pane({
    state: "signed_out",
    added: false,
    connected: false,
    providers: [
      {
        prefix: "mine",
        name: "mine",
        type: "openai-compatible",
        api: "openai-completions",
        scope: "cloud",
        baseUrl: "https://example.com/v1",
        models: ["m"],
        heldBack: [],
        hasKey: true,
        headerNames: [],
      },
    ],
  });
  await click(h.button("Edit") as HTMLButtonElement);
  await click(h.find(".picker-trigger") as HTMLButtonElement);
  expect(h.text("[role=dialog]")).toContain("OpenAI-compatible");
  expect(h.text("[role=dialog]")).not.toContain("ChatGPT plan");
  h.unmount();
});

test("a connection made with letta connect stays the app-server's own row", async () => {
  const { h, calls, commands } = await pane({ state: "signed_out", added: false, connected: true });
  expect(planRow(h)).toBeUndefined();
  expect(h.text("ul.list")).not.toContain("signed out");
  await click(h.button("Disconnect") as HTMLButtonElement);
  await settle();
  expect(commands).toEqual(["disconnect_provider"]);
  expect(calls).toEqual([]);
  h.unmount();
});

test("disconnecting asks first and goes through the BFF, which owns the switch", async () => {
  const { h, calls, commands } = await pane({ ...running });
  await click(inRow(h, "Disconnect") as HTMLButtonElement);
  expect(calls).toEqual([]);
  expect(h.text("[role=dialog]")).toContain("You stay signed in to ChatGPT");
  await click(inDialog(h, "Disconnect") as HTMLButtonElement);
  await settle();
  expect(calls).toEqual([`DELETE /api/providers?prefix=${ID}`]);
  expect(commands).toEqual([]);
  expect(planRow(h)).toBeUndefined();
  h.unmount();
});

/** Opens Add provider and picks the plan as its type. */
async function addPlan(h: RenderHandle) {
  await click(
    h.all("button").find((el) => el.textContent?.includes("Add provider")) as HTMLButtonElement,
  );
  await click(h.find(".picker-trigger") as HTMLButtonElement);
  return h
    .all("[role=dialog] button.menu-row")
    .find((el) => el.textContent?.includes("ChatGPT plan")) as HTMLButtonElement;
}

test("adding it asks for a sign-in and nothing else, and Connect waits for that", async () => {
  const server: Server = { state: "signed_out", added: false, connected: false };
  const { h, calls } = await pane(server);
  await click(await addPlan(h));
  await settle();
  const dialog = h.text("[role=dialog]");
  for (const label of ["Base URL", "API key", "Custom headers", "Fetch models", "Test"]) {
    expect(dialog).not.toContain(label);
  }
  expect(dialog).toContain("Agents can read this sign-in's access token");
  expect(dialog).toContain("10 days");
  expect(inDialog(h, "Connect")?.disabled).toBe(true);

  await click(inDialog(h, "Sign in to ChatGPT") as HTMLButtonElement);
  await settle();
  expect((h.find("[role=dialog] .mono-input") as HTMLInputElement).value).toBe("ABCD-12345");
  expect(inDialog(h, "Connect")?.disabled).toBe(true);
  expect(calls).toEqual(["POST /api/chatgpt/login"]);
  h.unmount();
});

test("signed in, Connect adds it and the models are picked next", async () => {
  const { h, calls } = await pane({ state: "signed_in", added: false, connected: false });
  await click(await addPlan(h));
  await settle();
  await click(inDialog(h, "Connect") as HTMLButtonElement);
  await settle();
  expect(calls).toHaveLength(1);
  expect(calls[0]).toStartWith("POST /api/providers ");
  expect(calls[0]).toContain('"type":"chatgpt-plan"');
  expect(h.text("[role=dialog]")).toContain("openai-codex/<model>");
  await click(inDialog(h, "Save") as HTMLButtonElement);
  await settle();
  expect(calls[1]).toBe(
    `PUT /api/providers/connection-models {"prefix":"${ID}","models":["gpt-a"]}`,
  );
  expect(planRow(h)).toBeDefined();
  h.unmount();
});

test("there is one plan: it cannot be picked a second time", async () => {
  const { h } = await pane({ ...running });
  const choice = await addPlan(h);
  expect(choice.disabled).toBe(true);
  expect(choice.textContent).toContain("already added");
  h.unmount();
});

test("where nobody signs in, the sheet is read-only and does not talk about endpoints", async () => {
  const { h } = await pane({
    state: "signed_in",
    added: false,
    connected: false,
    writable: false,
  });
  await click(await addPlan(h));
  await settle();
  expect(h.text("[role=dialog]")).toContain("SIGNIN=password");
  expect(h.text("[role=dialog]")).not.toContain("run workers on an endpoint");
  expect(inDialog(h, "Connect")?.disabled).toBe(true);
  h.unmount();
});

test("Edit shows the sign-in with the models, and signing out there reaches the row", async () => {
  const { h, calls } = await pane({ ...running, defaultModel: "llama/a", agentsLeft: 0 });
  await click(inRow(h, "Edit") as HTMLButtonElement);
  await settle();
  expect(h.text("[role=dialog]")).toContain("Signed in as you@example.com · Plus plan");
  expect(h.text("[role=dialog]")).toContain("Models — 1 of 2 selected");
  expect(h.text("[role=dialog]")).not.toContain("API key");

  await click(inDialog(h, "Sign out") as HTMLButtonElement);
  await click(inDialog(h, "Sign out") as HTMLButtonElement);
  await settle();
  expect(calls).toEqual(["DELETE /api/chatgpt"]);
  expect(h.text("[role=dialog]")).not.toContain("selected");
  expect(inDialog(h, "Save")?.disabled).toBe(true);
  await click(inDialog(h, "Cancel") as HTMLButtonElement);
  await settle();
  expect(planRow(h)?.textContent).toContain("moved to the default model");
  h.unmount();
});
