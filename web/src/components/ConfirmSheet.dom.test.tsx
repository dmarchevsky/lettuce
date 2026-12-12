import { describe, expect, test } from "bun:test";
import { click, mount, settle } from "../test/harness.tsx";
import { useConfirmation } from "./ConfirmSheet.tsx";

/**
 * The one confirmation, mounted: what its footer is made of, that the danger
 * button answers exactly once, and that a refusal is shown rather than
 * swallowed — the three things `window.confirm` could not do.
 */

function Probe({
  run,
  request = {},
}: {
  run: () => void | Promise<unknown>;
  request?: { confirmLabel?: string; pendingLabel?: string };
}) {
  const { ask, element } = useConfirmation();
  return (
    <>
      <button
        type="button"
        onClick={() =>
          ask({
            title: "Delete widget",
            body: (
              <>
                <p className="warning small">
                  Deleting <strong>widget</strong> removes it. This cannot be undone.
                </p>
                <p className="muted small">Nothing else is touched.</p>
              </>
            ),
            run,
            ...request,
          })
        }
      >
        Ask
      </button>
      {element}
    </>
  );
}

async function askOne(
  run: () => void | Promise<unknown>,
  request: { confirmLabel?: string; pendingLabel?: string } = {},
) {
  const view = await mount(<Probe run={run} request={request} />);
  await settle();
  expect(view.find(".sheet")).toBeNull();
  await click(view.button("Ask")!);
  await settle();
  expect(view.find(".sheet")).not.toBeNull();
  return view;
}

describe("ConfirmSheet", () => {
  test("the danger button runs the action once and closes", async () => {
    const calls: string[] = [];
    let release!: () => void;
    const view = await askOne(
      () =>
        new Promise<void>((resolve) => {
          calls.push("run");
          release = resolve;
        }),
    );
    // The footer's shape is the claim: a ghost that closes, one danger that acts,
    // and the compact width a confirmation is owed.
    expect(view.button("Cancel")?.className).toContain("ghost");
    expect(view.button("Delete")?.className).toContain("danger");
    expect(view.find(".sheet-panel")?.className).toContain("sheet-compact");

    const del = view.button("Delete")!;
    await click(del);
    // In flight: the label becomes the pending one and neither button answers, so
    // a double-tap cannot double-delete.
    expect(view.text(".sheet-actions .danger")).toBe("Delete…");
    expect((view.find(".sheet-actions .danger") as HTMLButtonElement | null)?.disabled).toBe(true);
    expect((view.find(".sheet-actions .ghost") as HTMLButtonElement | null)?.disabled).toBe(true);
    await click(del);
    await settle();
    expect(calls).toEqual(["run"]);
    expect(view.find(".sheet")).not.toBeNull();

    release();
    await settle();
    expect(view.find(".sheet")).toBeNull();
  });

  test("Cancel closes and runs nothing", async () => {
    const calls: string[] = [];
    const view = await askOne(() => {
      calls.push("run");
    });
    await click(view.button("Cancel")!);
    await settle();
    expect(calls).toEqual([]);
    expect(view.find(".sheet")).toBeNull();
  });

  test("a rejection keeps the sheet open and says why", async () => {
    const calls: string[] = [];
    const view = await askOne(() => {
      calls.push("run");
      throw new Error("something started answering here");
    });
    await click(view.button("Delete")!);
    await settle();
    // A refusal is not a half-answer: the question is still on screen, pressable.
    expect(calls).toEqual(["run"]);
    expect(view.text(".sheet-status")).toContain("something started answering here");
    expect(view.button("Delete")?.disabled).toBe(false);
    expect(view.find('[aria-label="Close"]')).not.toBeNull();
  });

  test("a refusal the caller could have swallowed still reaches the sheet", async () => {
    // The shape three call sites used to have: the verb reported its own failure in a
    // toast and returned quietly, so the question closed on a half-answer. A `run` that
    // rejects is what keeps the promise — here with a label of its own, as a real
    // delete has.
    const view = await askOne(() => Promise.reject(new Error("the store said no")), {
      confirmLabel: "Remove",
      pendingLabel: "Removing…",
    });
    await click(view.button("Remove")!);
    await settle();
    expect(view.text(".sheet-status")).toBe("the store said no");
    expect(view.find(".sheet")).not.toBeNull();
    // And it can be asked again: the danger button is pressable, not a spent match.
    expect(view.button("Remove")?.disabled).toBe(false);
  });
});
