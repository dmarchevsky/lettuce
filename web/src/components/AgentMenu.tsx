import { Icon } from "./Icon.tsx";
import { type MenuPlacement, PopoverMenu } from "./PopoverMenu.tsx";

interface Props {
  agentName: string;
  pinned: boolean;
  archived: boolean;
  /** The ⋯ button it belongs to; the menu measures it when it is laid out. */
  anchor: HTMLElement;
  /**
   * "above" in the phone switcher, whose agents sit at the bottom of the
   * screen; "below" in the desktop sidebar, where the button is at the top;
   * "beside" in the rail, whose avatars are a tall narrow column — below an
   * avatar is the next agent.
   */
  placement: MenuPlacement;
  onEdit: () => void;
  onTogglePin: () => void;
  onToggleArchive: () => void;
  onDelete: () => void;
  onClose: () => void;
}

/**
 * An agent's ⋯ menu: Edit, Pin / Unpin, Archive / Unarchive, Delete. One
 * component for the phone switcher and the desktop sidebar — and, since the
 * rail uses it too, for all three places an agent has a ⋯.
 *
 * Only the items live here. The box, its place on screen and everything that closes it are
 * `PopoverMenu`'s; the caller keeps the list scrolled, because a fixed menu left over a
 * button that has scrolled away floats away from its row.
 */
export function AgentMenu({
  agentName,
  pinned,
  archived,
  anchor,
  placement,
  onEdit,
  onTogglePin,
  onToggleArchive,
  onDelete,
  onClose,
}: Props) {
  const pick = (action: () => void) => () => {
    onClose();
    action();
  };

  return (
    <PopoverMenu
      anchor={anchor}
      placement={placement}
      label={`Actions for ${agentName}`}
      onClose={onClose}
    >
      <button type="button" role="menuitem" onClick={pick(onEdit)}>
        <Icon name="edit" /> Edit
      </button>
      {/* An archived agent is hidden from the lists, so pinning it to their
          top means nothing; unarchive first. */}
      {archived ? null : (
        <button type="button" role="menuitem" onClick={pick(onTogglePin)}>
          <Icon name="pin" /> {pinned ? "Unpin" : "Pin to top"}
        </button>
      )}
      <button type="button" role="menuitem" onClick={pick(onToggleArchive)}>
        <Icon name={archived ? "unarchive" : "archive"} /> {archived ? "Unarchive" : "Archive"}
      </button>
      <button type="button" role="menuitem" className="danger" onClick={pick(onDelete)}>
        <Icon name="trash" /> Delete…
      </button>
    </PopoverMenu>
  );
}
