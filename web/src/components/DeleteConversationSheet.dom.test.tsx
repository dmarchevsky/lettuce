import { describe, expect, test } from "bun:test";
import type { AgentsApi, ConversationSummary } from "../state/use-agents.ts";
import { click, mount, settle } from "../test/harness.tsx";
import { DeleteConversationSheet } from "./DeleteConversationSheet.tsx";

/**
 * What the confirm sheet says, read off a mount: the title it will remove, that only one of its
 * two buttons is destructive, and — because the app-server cannot delete a conversation and this
 * one happens later, at its next start — that the sheet admits the deletion is not instantaneous.
 */

const conversation: ConversationSummary = {
  id: "local-conv-2",
  summary: "Kitchen renovation budget",
  archived: false,
  updatedAt: "2026-09-28T10:00:00.000Z",
} as ConversationSummary;

describe("DeleteConversationSheet", () => {
  test("the title is echoed and only Delete is destructive", async () => {
    const calls: string[] = [];
    const closed: string[] = [];
    const view = await mount(
      <DeleteConversationSheet
        agents={
          {
            agentId: "agent-1",
            deleteConversation: async () => {
              calls.push("delete");
            },
          } as unknown as AgentsApi
        }
        agentName="Grove"
        conversation={conversation}
        responding={false}
        onClose={() => closed.push("closed")}
      />,
    );
    await settle();
    // Echoed, not typed: a conversation title is long and often duplicated, so the echo is a last
    // look rather than a puzzle, and the ⋯ press before it is the deliberate part.
    expect(view.find(".sheet-body strong")?.textContent).toBe("Kitchen renovation budget");
    expect(view.text(".sheet-body .warning")).toContain("cannot be undone");
    // What survives, in the sheet's own words — and the honest caveat about *when*.
    expect(view.text(".sheet-body")).toContain("Grove's memory and its other conversations stay");
    expect(view.text(".sheet-body")).toContain("leaves the disk the next time Lettuce restarts");
    // Two buttons; the ghost one closes and asks for nothing.
    const cancel = view.button("Cancel");
    expect(cancel?.className).toContain("ghost");
    await click(cancel!);
    expect(closed).toEqual(["closed"]);
    expect(calls).toEqual([]);
    expect(view.find(".sheet-status")).toBeNull();
  });

  test("Delete runs the deletion and reports a refusal instead of pretending", async () => {
    const calls: string[] = [];
    const closed: string[] = [];
    const view = await mount(
      <DeleteConversationSheet
        agents={
          {
            agentId: "agent-1",
            deleteConversation: async (_agentId: string, conversationId: string) => {
              calls.push(conversationId);
            },
          } as unknown as AgentsApi
        }
        agentName="Grove"
        conversation={conversation}
        responding={false}
        onClose={() => closed.push("closed")}
      />,
    );
    await settle();
    await click(view.button("Delete")!);
    await settle();
    expect(calls).toEqual(["local-conv-2"]);
    expect(closed).toEqual(["closed"]);
  });

  test("a refusing BFF lands the reason in the sheet, with nothing deleted", async () => {
    const view = await mount(
      <DeleteConversationSheet
        agents={
          {
            agentId: "agent-1",
            deleteConversation: async () => {
              throw new Error("is responding here; let the answer finish before deleting it");
            },
          } as unknown as AgentsApi
        }
        agentName="Grove"
        conversation={conversation}
        responding={false}
        onClose={() => undefined}
      />,
    );
    await settle();
    await click(view.button("Delete")!);
    await settle();
    expect(view.text(".sheet-status")).toContain("is responding here");
    // Still on screen, still deletable later: a refusal is not a half-delete.
    expect(view.button("Delete")).not.toBeNull();
    expect(view.find('[aria-label="Close"]')).not.toBeNull();
  });

  test("a responding conversation shows the reason and disables Delete", async () => {
    const calls: string[] = [];
    const view = await mount(
      <DeleteConversationSheet
        agents={
          {
            agentId: "agent-1",
            deleteConversation: async () => {
              calls.push("delete");
            },
          } as unknown as AgentsApi
        }
        agentName="Grove"
        conversation={conversation}
        responding={true}
        onClose={() => undefined}
      />,
    );
    await settle();
    // It says why, in the agent's name, and what stopping cannot do.
    expect(view.text(".sheet-body")).toContain(
      "Grove is responding in this conversation. Let the answer finish first — deleting cannot stop it.",
    );
    const del = view.button("Delete");
    expect(del?.disabled).toBe(true);
    await click(del!);
    await settle();
    expect(calls).toEqual([]);
  });
});
