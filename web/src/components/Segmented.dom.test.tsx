import { describe, expect, test } from "bun:test";
import { click, mount } from "../test/harness.tsx";
import { Segmented } from "./Segmented.tsx";

/**
 * The one view switch, mounted: one chip is current, the other answers a press with
 * its own value, and the row says what it is without pretending to be a tablist —
 * the claim `AvatarSheet` made with `role="tab"` and no panels behind it.
 */

async function switcher(onPick: (value: string) => void) {
  return mount(
    <Segmented
      label="Memory view"
      value="tree"
      options={[
        { value: "tree", label: "Tree" },
        { value: "graph", label: "Graph" },
      ]}
      onChange={onPick}
    />,
  );
}

describe("Segmented", () => {
  test("the current choice carries aria-current and the others say nothing", async () => {
    const view = await switcher(() => {});
    expect(view.find('[role="group"]')?.getAttribute("aria-label")).toBe("Memory view");
    expect(view.find('button[aria-current="true"]')?.textContent).toBe("Tree");
    expect(view.all("button")).toHaveLength(2);
    expect(view.button("Graph")?.hasAttribute("aria-current")).toBe(false);
    // The look's own marker, which is what the stylesheet and the visual checks read.
    expect(view.button("Tree")?.className).toContain("active");
    // A tab promises aria-selected and panels; this control has neither.
    expect(view.find('[role="tab"], [role="tablist"], [aria-selected]')).toBeNull();
  });

  test("pressing the other chip calls onChange with its value", async () => {
    const picked: string[] = [];
    const view = await switcher((value) => picked.push(value));
    await click(view.button("Graph")!);
    expect(picked).toEqual(["graph"]);
  });

  test("a value with no chip yet marks nothing", async () => {
    const view = await mount(
      <Segmented value={null} options={[{ value: "a", label: "A" }]} onChange={() => undefined} />,
    );
    expect(view.find('[aria-current="true"]')).toBeNull();
  });

  test("the className is the row's own, so a pane bar is not wrapped twice", async () => {
    const view = await mount(
      <Segmented
        className="pane-bar section-tabs"
        value="a"
        options={[{ value: "a", label: "A" }]}
        onChange={() => undefined}
      />,
    );
    const row = view.find('[role="group"]');
    expect(row?.className).toBe("segmented pane-bar section-tabs");
    expect(row?.parentElement).toBe(view.el);
  });

  test("an attached control rides inside the chip's own pill", async () => {
    const view = await mount(
      <Segmented
        className="tool-chips"
        value="google"
        options={[
          {
            value: "google",
            label: "Google",
            attach: <button type="button" aria-pressed aria-label="Allow Google for this agent" />,
          },
        ]}
        onChange={() => undefined}
      />,
    );
    const pair = view.find(".chip-pair");
    expect(pair?.querySelectorAll("button")).toHaveLength(2);
    expect(pair?.parentElement).toBe(view.find('[role="group"]'));
    expect(pair?.firstElementChild?.getAttribute("aria-label")).toBe("Allow Google for this agent");
  });
});
