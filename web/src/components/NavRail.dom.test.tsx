import { describe, expect, test } from "bun:test";
import type { AgentsApi } from "../state/use-agents.ts";
import { click, mount, settle } from "../test/harness.tsx";
import { NavRail } from "./NavRail.tsx";

/**
 * The desktop rail's agent ⋯ is the same toggle as the switcher's and carried the
 * same lazy-updater read of `event.currentTarget`. It does not crash today (unlike
 * the switcher, proved red in Switcher.dom.test) — the read survives only because
 * nothing else defers this handler's flush. The capture is hoisted as prevention, and
 * this test guards the toggle: menu opens on the pressed button, second press closes.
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

const railProps = {
  agents,
  activeAgentIds: new Set<string>(),
  runsEnabled: false,
  tab: "Chat",
  onSelectPane: () => undefined,
  onOpenPanel: () => undefined,
  onPreviewAgent: () => undefined,
  onOwnAvatar: () => undefined,
  settingsOpen: false,
  settingsSection: "notifications",
  onPickSection: () => undefined,
  onCloseSettings: () => undefined,
  onOpenSettings: () => undefined,
  railCollapsed: false,
  onToggleRailPin: () => undefined,
  onShowAll: () => undefined,
  onEditAgent: () => undefined,
  onNewAgent: () => undefined,
} as unknown as React.ComponentProps<typeof NavRail>;

describe("NavRail", () => {
  test("the rail agent ⋯ opens its menu from the pressed button and closes on the second press", async () => {
    const view = await mount(<NavRail {...railProps} />);
    const more = view.find(".rail-agent-more");
    expect(more).toBeDefined();
    await click(more!);
    await settle();
    expect(view.all(".switcher-menu.floating").length).toBe(1);
    await click(more!);
    await settle();
    expect(view.all(".switcher-menu.floating").length).toBe(0);
    // The rail survived both presses — the blank page is what this test exists for.
    expect(view.find(".rail")).toBeDefined();
  });
});
