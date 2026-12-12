import { describe, expect, test } from "bun:test";
import { useState } from "react";
import type { AgentsApi, ConversationSummary } from "../state/use-agents.ts";
import { click, mount, settle } from "../test/harness.tsx";
import { ConversationMenu } from "./ConversationMenu.tsx";
import { DeleteConversationSheet } from "./DeleteConversationSheet.tsx";

/**
 * The ⋯ menu's verbs, read off a mount: that Delete sits beside the others (not hidden, not a
 * long-press or a swipe), that it is the row that opens the confirm sheet, and that choosing it
 * deletes nothing by itself — the sheet is where the person sees what the deletion takes.
 */

const conversation: ConversationSummary = {
  id: "local-conv-2",
  summary: "Kitchen renovation budget",
  archived: false,
  updatedAt: "2026-09-28T10:00:00.000Z",
} as ConversationSummary;

function stubAgents(calls: string[]) {
  return {
    agentId: "agent-1",
    renameConversation: async () => calls.push("rename"),
    setArchived: async () => calls.push("archive"),
    deleteConversation: async () => calls.push("delete"),
  } as unknown as AgentsApi;
}

/** The menu measures the button it hangs from, so a mount has to hand over a real one. */
function makeAnchor(): HTMLElement {
  const button = document.createElement("button");
  button.className = "conversation-more";
  button.getBoundingClientRect = () =>
    ({ left: 60, right: 96, top: 100, bottom: 132, x: 60, y: 100 }) as DOMRect;
  document.body.append(button);
  return button;
}

const menu = (calls: string[], onDelete: () => void) =>
  mount(
    <ConversationMenu
      agents={stubAgents(calls)}
      conversation={conversation}
      busy={false}
      guard={async (action) => void (await action())}
      anchor={makeAnchor()}
      placement="below"
      onDelete={onDelete}
      onClose={() => calls.push("close")}
    />,
  );

describe("ConversationMenu", () => {
  test("the menu is Rename, Archive, then Delete…", async () => {
    const calls: string[] = [];
    const view = await menu(calls, () => calls.push("ask-delete"));
    const items = view.all('[role="menuitem"]').map((el) => el.textContent?.trim());
    expect(items).toEqual(["Rename", "Archive", "Delete…"]);
    // The destructive row is marked as one, the way the agent menu's is.
    expect(view.find('[role="menuitem"].danger')?.textContent).toContain("Delete");
    expect(view.find('[role="menuitem"].danger')?.textContent).not.toContain("Archive");
  });

  test("Delete… opens the sheet and deletes nothing by itself", async () => {
    const calls: string[] = [];
    // The way the lists hold it: the menu closes, the caller opens the sheet.
    function Host() {
      const [menuOpen, setMenuOpen] = useState(true);
      const [asked, setAsked] = useState(false);
      return (
        <>
          {menuOpen ? (
            <ConversationMenu
              agents={stubAgents(calls)}
              conversation={conversation}
              busy={false}
              guard={async (action) => void (await action())}
              anchor={makeAnchor()}
              placement="below"
              onDelete={() => setAsked(true)}
              onClose={() => {
                calls.push("close");
                setMenuOpen(false);
              }}
            />
          ) : null}
          {asked ? (
            <DeleteConversationSheet
              agents={stubAgents(calls)}
              agentName="Grove"
              conversation={conversation}
              responding={false}
              onClose={() => setAsked(false)}
            />
          ) : null}
        </>
      );
    }
    const view = await mount(<Host />);
    await settle();
    await click(view.byText("Delete…")!);
    await settle();
    // The menu closed, the sheet opened, and no verb has run — not rename, not archive, not delete.
    expect(calls).toEqual(["close"]);
    expect(view.find('[role="menuitem"]')).toBeNull();
    expect(view.text(".sheet-head h2")).toBe("Delete conversation");
    expect(view.find(".sheet-body strong")?.textContent).toBe("Kitchen renovation budget");
  });
});
