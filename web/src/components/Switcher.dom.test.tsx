import { describe, expect, test } from "bun:test";
import type { AgentsApi } from "../state/use-agents.ts";
import type { SessionApi } from "../state/use-session.ts";
import { click, mount, settle } from "../test/harness.tsx";
import { Switcher } from "./Switcher.tsx";

/**
 * The agent's ⋯ is a toggle: the first press stores the pressed button and opens
 * the menu, the second closes it. The button must be captured while the click is
 * still being handled — a lazy state updater runs after React has cleared
 * `event.currentTarget`, and the menu shell then measures a null anchor, which
 * once blanked the whole app (v0.59.0). This mounts the real switcher and clicks
 * the real ⋯ so the contract is proved at the caller, where the trap lives.
 */

const agents = {
  agents: [{ id: "agent-1", name: "Aster" }],
  conversations: [],
  agentId: "agent-1",
  conversationId: null,
  loading: false,
  error: null,
  pinned: new Set<string>(),
  archivedAgents: new Set<string>(),
  avatars: {},
  selectAgent: () => undefined,
  selectConversation: () => undefined,
  refreshAgents: async () => undefined,
  refreshConversations: async () => undefined,
  retrieveAgent: async () => ({}),
  createAgent: async () => ({ id: "x", faceFailed: false }),
  cloneAgent: async () => ({ id: "x", faceFailed: false, notCopied: [] }),
  updateAgent: async () => undefined,
  saveAgentCompaction: async () => undefined,
  deleteAgent: async () => undefined,
  deleteConversation: async () => undefined,
  setPinned: async () => undefined,
  setAgentArchived: async () => undefined,
} as unknown as AgentsApi;

const session = {
  request: async () => ({}),
  activeScopes: new Set<string>(),
  activeAgentIds: new Set<string>(),
} as unknown as SessionApi;

describe("Switcher", () => {
  test("the agent ⋯ opens its menu from the pressed button and closes on the second press", async () => {
    const view = await mount(
      <Switcher
        agents={agents}
        session={session}
        onClose={() => undefined}
        onNewAgent={() => undefined}
        onEditAgent={() => undefined}
      />,
    );
    const more = view.find(".switcher-agents .switcher-more");
    expect(more).toBeDefined();
    await click(more!);
    await settle();
    expect(view.all(".switcher-menu.floating").length).toBe(1);
    await click(more!);
    await settle();
    expect(view.all(".switcher-menu.floating").length).toBe(0);
    // The app survived both presses — the blank page is what this test exists for.
    expect(view.find(".switcher")).toBeDefined();
  });
});
