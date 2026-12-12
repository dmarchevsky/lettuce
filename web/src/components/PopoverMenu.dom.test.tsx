import { describe, expect, test } from "bun:test";
import { mount, settle } from "../test/harness.tsx";
import { PopoverMenu } from "./PopoverMenu.tsx";

/**
 * What the shell owes every ⋯ menu, read off a mount: it is the app's own box, it takes
 * the keyboard when it opens, the arrows move that focus (a disabled row is not a stop),
 * and exactly three things close it — Escape, a press anywhere else, and the caller's
 * toggle. The press on the anchor is the one outside press that must NOT close it here:
 * the caller's own click closes and re-opens it if this answers the press too.
 */

/** The button's rect: a row's ⋯ on the right of a desktop column. */
const anchor = { left: 60, right: 96, top: 100, bottom: 132, x: 60, y: 100 } as DOMRect;
/** A point inside that rect, and one far outside it. */
const ON_ANCHOR = { clientX: 78, clientY: 115 };
const ELSEWHERE = { clientX: 400, clientY: 400 };

function open(closes: number[]) {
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
    const view = await open(closes);
    // A press on an item is the item's own business, not a dismissal.
    await pointerdown(view.all('[role="menuitem"]')[0]!, ON_ANCHOR);
    expect(closes.length).toBe(0);
    // The button that opened it belongs to the caller, which toggles it closed.
    await pointerdown(document.body, ON_ANCHOR);
    expect(closes.length).toBe(0);
    await pointerdown(document.body, ELSEWHERE);
    expect(closes.length).toBe(1);
  });
});
