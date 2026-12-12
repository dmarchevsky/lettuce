import type { AgentsApi, ConversationSummary } from "../state/use-agents.ts";
import { Icon } from "./Icon.tsx";
import { type MenuPlacement, PopoverMenu } from "./PopoverMenu.tsx";

interface Props {
  agents: AgentsApi;
  conversation: ConversationSummary;
  busy: boolean;
  /** Runs an action with the list's busy flag held. */
  guard: (action: () => Promise<void>) => Promise<void>;
  /** The ⋯ button it belongs to; the menu measures it when it is laid out. */
  anchor: HTMLElement;
  placement: MenuPlacement;
  /** Ask to delete: the caller opens the confirm sheet, so one sheet serves both lists. */
  onDelete: () => void;
  onClose: () => void;
}

/**
 * A conversation's ⋯ menu: Rename, Archive and Delete. One component for the phone
 * switcher and the desktop sidebar, so the two lists offer the same actions.
 *
 * Only the items live here — the box, its place on screen and everything that closes it
 * are `PopoverMenu`'s, so this menu behaves like the agent's: it is fixed to the
 * viewport against the button, closes on Back, Escape or a press elsewhere, and takes
 * the keyboard as soon as it opens.
 *
 * Delete is a row like the others and never deletes by itself: it closes the menu and hands off
 * to the sheet, which is where the person sees what the deletion takes. On the phone that makes
 * the ⋯ press the only route to it — nothing about deleting a conversation is one swipe away.
 */
export function ConversationMenu({
  agents,
  conversation,
  busy,
  guard,
  anchor,
  placement,
  onDelete,
  onClose,
}: Props) {
  return (
    <PopoverMenu
      anchor={anchor}
      placement={placement}
      label={`Actions for ${conversation.summary}`}
      onClose={onClose}
    >
      <button
        type="button"
        role="menuitem"
        disabled={busy}
        onClick={() => {
          onClose();
          const next = prompt("Conversation name", conversation.summary);
          if (next && next !== conversation.summary) {
            void guard(() => agents.renameConversation(conversation.id, next));
          }
        }}
      >
        <Icon name="edit" /> Rename
      </button>
      <button
        type="button"
        role="menuitem"
        disabled={busy}
        onClick={() => {
          onClose();
          void guard(() => agents.setArchived(conversation.id, !conversation.archived));
        }}
      >
        <Icon name={conversation.archived ? "unarchive" : "archive"} />{" "}
        {conversation.archived ? "Unarchive" : "Archive"}
      </button>
      <button
        type="button"
        role="menuitem"
        className="danger"
        disabled={busy}
        onClick={() => {
          onClose();
          onDelete();
        }}
      >
        <Icon name="trash" /> Delete…
      </button>
    </PopoverMenu>
  );
}
