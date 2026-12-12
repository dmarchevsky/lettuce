import { describe, expect, test } from "bun:test";
import type { SessionApi } from "../state/use-session.ts";
import { click, mount, settle, type } from "../test/harness.tsx";
import { FileViewer } from "./FileViewer.tsx";

/**
 * The file viewer's unsaved-draft guard, mounted: closing a dirty viewer asks
 * through the confirmation sheet, its quiet button is "Keep editing" (not
 * "Cancel", which would read as cancelling the discard), and keeping the draft
 * really keeps it — the textarea still holds what was typed, and the caller was
 * never asked to close.
 *
 * Only `session.request` is faked: `read_file` answers a text file and
 * `write_file` is never reached by these paths.
 */

const FILE = "notes/lisbon.md";
const STORED = "Torn paper, a borrowed bicycle.\n";

function fakeSession(): SessionApi {
  return {
    ready: true,
    request: async () => ({ success: true, content: STORED }),
  } as unknown as SessionApi;
}

/** The topmost sheet panel — the confirmation is rendered after the viewer. */
function top(view: { all(selector: string): HTMLElement[] }): HTMLElement {
  const panels = view.all(".sheet-panel");
  const last = panels[panels.length - 1];
  if (!last) throw new Error("no sheet is open");
  return last;
}

function buttonIn(el: HTMLElement, text: string): HTMLButtonElement {
  const found = Array.from(el.querySelectorAll<HTMLButtonElement>("button")).find(
    (b) => (b.textContent ?? "").trim() === text,
  );
  if (!found) throw new Error(`no button "${text}" in the top sheet`);
  return found;
}

async function mountDirtyViewer(closed: string[]) {
  const view = await mount(
    <FileViewer session={fakeSession()} path={FILE} onClose={() => closed.push("closed")} />,
  );
  await settle();
  await click(view.button("Edit")!);
  await settle();
  const editor = view.find(".file-editor");
  expect(editor).not.toBeNull();
  await type(editor!, "Torn paper, a hired bicycle.\n");
  return view;
}

describe("FileViewer", () => {
  test("closing a dirty viewer asks through the sheet", async () => {
    const closed: string[] = [];
    const view = await mountDirtyViewer(closed);
    await click(view.find(".sheet-close")!);
    await settle();
    // The ask is the last thing on screen, and it names both exits.
    const sheet = top(view);
    expect(view.all(".sheet-panel").length).toBe(2);
    expect(sheet.getAttribute("aria-label")).toBe("Discard unsaved changes?");
    expect(sheet.querySelector(".warning")?.textContent).toContain("lisbon.md");
    expect(buttonIn(sheet, "Keep editing").className).toContain("ghost");
    expect(buttonIn(sheet, "Discard").className).toContain("danger");
    // Nothing has closed: the guard is the ask, not the close.
    expect(closed).toEqual([]);
  });

  test("Keep editing leaves the draft intact", async () => {
    const closed: string[] = [];
    const view = await mountDirtyViewer(closed);
    await click(view.find(".sheet-close")!);
    await settle();
    await click(buttonIn(top(view), "Keep editing"));
    await settle();
    expect(closed).toEqual([]);
    expect(view.all(".sheet-panel").length).toBe(1);
    const editor = view.find(".file-editor") as HTMLTextAreaElement;
    expect(editor.value).toBe("Torn paper, a hired bicycle.\n");
  });

  test("Discard closes and keeps nothing", async () => {
    const closed: string[] = [];
    const view = await mountDirtyViewer(closed);
    await click(view.find(".sheet-close")!);
    await settle();
    await click(buttonIn(top(view), "Discard"));
    await settle();
    expect(closed).toEqual(["closed"]);
  });

  test("closing a clean viewer asks for nothing", async () => {
    const closed: string[] = [];
    const view = await mount(
      <FileViewer session={fakeSession()} path={FILE} onClose={() => closed.push("closed")} />,
    );
    await settle();
    await click(view.find(".sheet-close")!);
    await settle();
    expect(closed).toEqual(["closed"]);
    // One panel, still the viewer: the caller unmounts it, and no sheet was asked.
    expect(view.all(".sheet-panel").length).toBe(1);
  });

  test("read mode offers Download, Close, then Edit", async () => {
    const view = await mount(<FileViewer session={fakeSession()} path={FILE} onClose={() => {}} />);
    await settle();
    const labels = Array.from(
      view.find(".sheet-actions")!.querySelectorAll("button"),
      (b) => b.textContent?.trim() ?? "",
    );
    expect(labels).toEqual(["Download", "Close", "Edit"]);
    // The one shape: the leading action is out of the way, Close is the ghost,
    // and Edit is the only filled button in the row.
    const [download, close, edit] = Array.from(
      view.find(".sheet-actions")!.querySelectorAll("button"),
    );
    expect(download!.className).toContain("leading");
    expect(close!.className).toContain("ghost");
    expect(edit!.className).toBe("button");
  });
});
