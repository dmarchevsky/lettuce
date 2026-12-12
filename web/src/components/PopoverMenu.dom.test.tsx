import { describe, expect, test } from "bun:test";
import { useState } from "react";
import { mount, settle } from "../test/harness.tsx";
import { PopoverMenu } from "./PopoverMenu.tsx";

/**
 * What the shell owes every ⋯ menu, read off a mount: it is the app's own box, it takes
 * the keyboard when it opens, the arrows move that focus (a disabled row is not a stop),
 * exactly three things close it — Escape, a press anywhere else, and the caller's
 * toggle — and it gives focus back to the button it came from. The press on the anchor is
 * the one outside press that must NOT close it here: the caller's own click closes and
 * re-opens it if this answers the press too.
 *
 * The caller hands over the button, not a rect, so a mount hands over a real element whose
 * `getBoundingClientRect` says where the row is — the same numbers the box is placed by and
 * the same numbers the outside-press hit-test answers to.
 */

/** A row's ⋯ on the right of a desktop column. */
const rectAt = (top: number): DOMRect =>
  ({ left: 60, right: 96, top, bottom: top + 32, x: 60, y: top }) as DOMRect;
/** A point inside that rect, and one far outside it. */
const ON_ANCHOR = { clientX: 78, clientY: 115 };
const ELSEWHERE = { clientX: 400, clientY: 400 };

/** The ⋯ button, in the page where a real one is: the menu measures it when it is laid out. */
function makeAnchor(top = 100): HTMLElement {
  const button = document.createElement("button");
  button.className = "conversation-more";
  button.getBoundingClientRect = () => rectAt(top);
  document.body.append(button);
  return button;
}

function open(closes: number[], anchor = makeAnchor()) {
  return mount(
    <PopoverMenu
      anchor={anchor}
      placement="below"
      label="Actions for Kitchen renovation budget"
      onClose={() => closes.push(1)}
    >
      <button type="button" role="menuitem">
        Rename
      </button>
      <button type="button" role="menuitem" disabled>
        Archive
      </button>
      <button type="button" role="menuitem">
        Delete…
      </button>
    </PopoverMenu>,
  );
}

const press = (el: Element, key: string) =>
  settle(() => {
    el.dispatchEvent(new window.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  });

const pointerdown = (target: Element, at: { clientX: number; clientY: number }) =>
  settle(() => {
    target.dispatchEvent(new window.PointerEvent("pointerdown", { ...at, bubbles: true }));
  });

describe("PopoverMenu", () => {
  test("it is the app's own menu box, labelled", async () => {
    const closes: number[] = [];
    const view = await open(closes);
    const box = view.find('[role="menu"]');
    expect(box?.className).toContain("switcher-menu");
    expect(box?.className).toContain("floating");
    expect(view.text('[role="menu"]')?.length).toBeGreaterThan(0);
    expect(box?.getAttribute("aria-label")).toBe("Actions for Kitchen renovation budget");
    // Placed against the button, and fixed so a scrolling list cannot clip it.
    expect(box?.getAttribute("style")).toContain("top: 136px");
  });

  test("focus lands on the first enabled item on open", async () => {
    const closes: number[] = [];
    const view = await open(closes);
    const items = view.all('[role="menuitem"]');
    expect(document.activeElement).toBe(items[0]!);
    // The disabled row is skipped, so the second stop is the third button.
    expect(items[1]!.hasAttribute("disabled")).toBe(true);
  });

  test("ArrowDown and End move focus between items", async () => {
    const closes: number[] = [];
    const view = await open(closes);
    const [first, , last] = view.all('[role="menuitem"]');
    // ArrowDown past a disabled row lands on the next movable one, not on the disabled one.
    await press(first!, "ArrowDown");
    expect(document.activeElement).toBe(last!);
    await press(last!, "ArrowDown");
    expect(document.activeElement).toBe(first!); // wraps
    await press(first!, "End");
    expect(document.activeElement).toBe(last!);
    await press(last!, "Home");
    expect(document.activeElement).toBe(first!);
    await press(first!, "ArrowUp");
    expect(document.activeElement).toBe(last!);
  });

  test("Escape closes the menu", async () => {
    const closes: number[] = [];
    const view = await open(closes);
    await press(view.find('[role="menu"]')!, "Escape");
    expect(closes.length).toBe(1);
  });

  test("a press outside closes it, a press on the anchor does not", async () => {
    const closes: number[] = [];
    const anchor = makeAnchor();
    const view = await open(closes, anchor);
    // A press on an item is the item's own business, not a dismissal.
    await pointerdown(view.all('[role="menuitem"]')[0]!, ON_ANCHOR);
    expect(closes.length).toBe(0);
    // The button that opened it belongs to the caller, which toggles it closed.
    await pointerdown(document.body, ON_ANCHOR);
    expect(closes.length).toBe(0);
    await pointerdown(anchor, ON_ANCHOR);
    expect(closes.length).toBe(0);
    await pointerdown(document.body, ELSEWHERE);
    expect(closes.length).toBe(1);
  });

  test("closing gives the focus back to the button that opened it", async () => {
    const closes: number[] = [];
    const anchor = makeAnchor();
    function Host() {
      const [open, setOpen] = useState(true);
      if (!open) return null;
      return (
        <PopoverMenu
          anchor={anchor}
          placement="below"
          label="Actions for Kitchen renovation budget"
          onClose={() => {
            closes.push(1);
            setOpen(false);
          }}
        >
          <button type="button" role="menuitem">
            Rename
          </button>
        </PopoverMenu>
      );
    }
    const view = await mount(<Host />);
    await settle();
    const first = view.find('[role="menuitem"]')!;
    expect(document.activeElement).toBe(first);
    await press(first, "Escape");
    await settle();
    // Escape did not leave focus on <body>, where the next Tab would start over.
    expect(closes.length).toBe(1);
    expect(document.activeElement).toBe(anchor);
  });

  test("a menu that would hang off the bottom opens upward instead", async () => {
    // The last row of a short list: the ⋯ is near the bottom edge, and a three-row menu
    // under it would put Delete… off-screen with no way to reach it.
    const closes: number[] = [];
    const anchor = makeAnchor(window.innerHeight - 40);
    const height = 160;
    const original = Object.getOwnPropertyDescriptor(window.HTMLElement.prototype, "offsetHeight");
    Object.defineProperty(window.HTMLElement.prototype, "offsetHeight", {
      configurable: true,
      get: () => height,
    });
    try {
      const view = await open(closes, anchor);
      const style = view.find('[role="menu"]')?.getAttribute("style") ?? "";
      expect(style).toContain("bottom:");
      expect(style).not.toContain("top:");
    } finally {
      if (original) Object.defineProperty(window.HTMLElement.prototype, "offsetHeight", original);
      else delete (window.HTMLElement.prototype as { offsetHeight?: unknown }).offsetHeight;
    }
  });
});
