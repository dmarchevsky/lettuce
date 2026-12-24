/**
 * The Filter sheet's Display section as the one switch for the live turn's
 * steps: checked by default (folded into the activity line), and one tap from
 * extended. A claim about the rendered sheet, so it lives in a real DOM.
 */
import { expect, test } from "bun:test";
import { click, mount } from "../test/harness.tsx";
import { FilterSheet } from "./ComposerSheets.tsx";

function sheet(compact: boolean, onCompactSteps?: (v: boolean) => void) {
  return mount(
    <FilterSheet
      active={new Set()}
      onToggle={() => {}}
      hidden={new Set()}
      onToggleDetail={() => {}}
      onClear={() => {}}
      showTimestamps
      onShowTimestamps={() => {}}
      compactSteps={compact}
      onCompactSteps={onCompactSteps ?? (() => {})}
      onClose={() => {}}
    />,
  );
}

const row = (h: Awaited<ReturnType<typeof sheet>>) =>
  h.all(".menu-row").find((node) => node.textContent?.includes("Collapsed steps"));

test("Display offers Collapsed steps checked", async () => {
  const h = await sheet(true);
  const r = row(h);
  expect(r).not.toBeNull();
  expect(r?.textContent).toContain("Fold the live turn's steps into one line");
  // The checkbox face carries the state: pressed, and the box filled.
  expect(r?.getAttribute("aria-pressed")).toBe("true");
  expect(r?.querySelector(".menu-row-box.on")).not.toBeNull();
  h.unmount();
});

test("the switch flips toward extended", async () => {
  const asked: boolean[] = [];
  const h = await sheet(true, (v) => asked.push(v));
  await click(row(h) as HTMLElement);
  expect(asked).toEqual([false]);
  h.unmount();
});
