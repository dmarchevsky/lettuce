import {
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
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
  /**
   * The ⋯ button the box hangs from. The element rather than its rect: the list it lives
   * in can scroll after the menu opened, and a box placed from a rect captured at press
   * time would then float over the wrong row — and its outside-press hit-test, reading
   * the same stale rect, would swallow the press meant for whatever row is under it.
   */
  anchor: HTMLElement;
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

/** The box on its first frame, before the anchor has been measured: laid out (so its own
 * height is known to the flip below) but not painted anywhere wrong. */
const UNMEASURED: CSSProperties = { visibility: "hidden" };

function styleFor(anchor: DOMRect, placement: MenuPlacement, boxHeight: number): CSSProperties {
  if (placement === "above") {
    return {
      right: Math.max(EDGE, window.innerWidth - anchor.right),
      bottom: Math.max(EDGE, window.innerHeight - anchor.top + GAP),
    };
  }
  if (placement === "beside") {
    return { left: anchor.right + GAP, right: "auto", top: Math.max(EDGE, anchor.top) };
  }

  // Horizontal: a row's ⋯ sits at the row's right edge, so in a narrow column a box
  // hanging from its left would run past the viewport — hang it from the right instead.
  const left = Math.max(EDGE, anchor.left);
  const fromLeft = left + MAX_WIDTH <= window.innerWidth - EDGE;
  const horizontal: CSSProperties = fromLeft
    ? // `.switcher-menu` anchors itself to its container's right edge; a box positioned
      // by its left has to say that any right is not wanted.
      { left, right: "auto" }
    : { right: Math.max(EDGE, window.innerWidth - anchor.right) };

  // Vertical, one deliberate decision rather than a layout engine: a row near the bottom
  // of a short list would hang its whole menu off-screen, and the last item — Delete… —
  // would be unreachable. So when the box does not fit under the button and there is
  // more room above it, it opens upward instead.
  const roomBelow = window.innerHeight - anchor.bottom - GAP - EDGE;
  const roomAbove = anchor.top - GAP - EDGE;
  const flipUp = boxHeight > roomBelow && roomAbove > roomBelow && roomAbove > 0;
  if (flipUp)
    return { ...horizontal, bottom: Math.max(EDGE, window.innerHeight - anchor.top + GAP) };
  return { ...horizontal, top: anchor.bottom + GAP };
}

/** Is this viewport point inside that rect? */
function inside(rect: DOMRect, x: number, y: number): boolean {
  return x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;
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
 * fixed to the viewport against the `anchor` button (clamped inside the viewport), it
 * closes on Back, on Escape and on a press anywhere else, it takes focus on its first
 * item and gives it back to the button when it goes away, and the arrows move that focus.
 * Callers bring items and callbacks only, and close the menu when their list scrolls —
 * a box fixed to a button that has scrolled out of the list is fixed to nothing.
 *
 * Fixed rather than absolute because every list a ⋯ lives in scrolls, and a menu
 * positioned inside one is clipped by it.
 */
export function PopoverMenu({ anchor, placement, label, onClose, children }: Props) {
  const box = useRef<HTMLDivElement>(null);
  /** The anchor's rect as measured on the frame the box was laid out — the same numbers
   * the box was placed by, and the ones the hit-test below answers to. */
  const [rect, setRect] = useState<DOMRect | null>(null);
  /** The box's own height, read in the same layout pass as `rect`; the flip needs it. */
  const boxHeight = useRef(0);
  useBackToClose(onClose);

  useLayoutEffect(() => {
    // Measured here, not at press time: the caller has scrolled its row into view by now,
    // and this runs before the browser paints, so the box never shows at the wrong place.
    boxHeight.current = box.current?.offsetHeight ?? 0;
    setRect(anchor.getBoundingClientRect());
  }, [anchor]);

  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      // A press on an item is the item's own business (its click runs the action).
      if (target && box.current?.contains(target)) return;
      // A press on the button that opened this one is the caller's toggle, which closes
      // it; closing here too would answer the same press twice and put the menu back up.
      if (rect && (anchor.contains(target) || inside(rect, event.clientX, event.clientY))) return;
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
  }, [onClose, rect, anchor]);

  // `role="menu"` promises the arrows, and the arrows start from an item. A layout effect,
  // both halves: on the way out the box is still in the document, so the focus it is
  // holding is still its own — by the time a passive cleanup runs, a removed focused node
  // has already dropped focus to `<body>` and there is nothing left to read.
  useLayoutEffect(() => {
    const node = box.current;
    itemsOf(node)[0]?.focus();
    return () => {
      // Focus came here on open, so it goes back where it came from: an Escape that left
      // it on `<body>` would make the next Tab start over at the top of the document.
      // Only when the menu still had it — a tap elsewhere has already taken it somewhere
      // on purpose.
      if (node?.contains(document.activeElement)) anchor.focus();
    };
  }, [anchor]);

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
      style={rect ? styleFor(rect, placement, boxHeight.current) : UNMEASURED}
      onKeyDown={onKeyDown}
    >
      {children}
    </div>
  );
}
