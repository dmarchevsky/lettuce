import {
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  useEffect,
  useRef,
} from "react";
import { useBackToClose } from "../state/use-back-to-close.ts";

/**
 * Where the box sits against the button it hangs from:
 * `above` opens upward from the button's top edge (the phone's agents, at the bottom of
 * the screen), `beside` opens to its right (the rail's avatar column, where below an
 * avatar is the next agent), `below` hangs under it (a conversation row).
 */
export type MenuPlacement = "above" | "below" | "beside";

interface Props {
  /** The ⋯ button's rect, read by the caller at the moment it opens the menu. */
  anchor: DOMRect;
  placement: MenuPlacement;
  /** Names the menu out loud: "Actions for Grove". */
  label: string;
  onClose: () => void;
  children: ReactNode;
}

/** The inset the box keeps from a viewport edge it would otherwise run past. */
const EDGE = 8;
/** The gap between the button and the box. */
const GAP = 4;
/** `.switcher-menu` caps its own width at this (`max-width`); a left-anchored box needs
 * the number to know in advance whether it would run off the right edge. */
const MAX_WIDTH = 260;

function styleFor(anchor: DOMRect, placement: MenuPlacement): CSSProperties {
  if (placement === "above") {
    return {
      right: Math.max(EDGE, window.innerWidth - anchor.right),
      bottom: Math.max(EDGE, window.innerHeight - anchor.top + GAP),
    };
  }
  if (placement === "beside") {
    return { left: anchor.right + GAP, right: "auto", top: Math.max(EDGE, anchor.top) };
  }
  const left = Math.max(EDGE, anchor.left);
  if (left + MAX_WIDTH > window.innerWidth - EDGE) {
    // A row's ⋯ sits at the row's right edge, so in a narrow column a box hanging from
    // its left runs past the viewport. Hang it from the right edge instead.
    return { right: Math.max(EDGE, window.innerWidth - anchor.right), top: anchor.bottom + GAP };
  }
  // `.switcher-menu` anchors itself to its container's right edge; a box positioned by
  // its left has to say that any right is not wanted.
  return { left, right: "auto", top: anchor.bottom + GAP };
}

/** The movable items, in order: a disabled row is not one (it cannot take focus). */
function itemsOf(box: HTMLElement | null): HTMLButtonElement[] {
  if (!box) return [];
  return [...box.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not([disabled])')];
}

/**
 * A ⋯ menu: the anchored box, and everything about closing it and driving it.
 *
 * One shell for both menus the app has, so neither re-decides how a menu closes: it is
 * fixed to the viewport over the `anchor` rect (clamped inside the viewport), it closes on
 * Back, on Escape and on a press anywhere else, it takes focus on its first item, and the
 * arrows move that focus. Callers bring items and callbacks only, and read the button's
 * rect when they open — the caller keeps the row in view, the same way it did before.
 *
 * Fixed rather than absolute because every list a ⋯ lives in scrolls, and a menu
 * positioned inside one is clipped by it. That is also the caller's one remaining job: a
 * box fixed to a rect is fixed to where that rect *was*, so it is the caller's scroll that
 * has to happen before the rect is read.
 */
export function PopoverMenu({ anchor, placement, label, onClose, children }: Props) {
  const box = useRef<HTMLDivElement>(null);
  useBackToClose(onClose);

  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      // A press on an item is the item's own business (its click runs the action).
      if (target && box.current?.contains(target)) return;
      // A press on the button that opened this one is the caller's toggle, which closes
      // it; closing here too would answer the same press twice and put the menu back up.
      if (
        event.clientX >= anchor.left &&
        event.clientX <= anchor.right &&
        event.clientY >= anchor.top &&
        event.clientY <= anchor.bottom
      )
        return;
      onClose();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [onClose, anchor]);

  // `role="menu"` promises the arrows, and the arrows start from an item.
  useEffect(() => {
    itemsOf(box.current)[0]?.focus();
  }, []);

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const items = itemsOf(box.current);
    if (items.length === 0) return;
    const at = items.indexOf(document.activeElement as HTMLButtonElement);
    let to: number;
    if (event.key === "ArrowDown") to = at < 0 ? 0 : (at + 1) % items.length;
    else if (event.key === "ArrowUp") to = at <= 0 ? items.length - 1 : at - 1;
    else if (event.key === "Home") to = 0;
    else if (event.key === "End") to = items.length - 1;
    else return;
    event.preventDefault();
    items[to]?.focus();
  };

  return (
    <div
      className="switcher-menu floating"
      role="menu"
      aria-label={label}
      ref={box}
      style={styleFor(anchor, placement)}
      onKeyDown={onKeyDown}
    >
      {children}
    </div>
  );
}
