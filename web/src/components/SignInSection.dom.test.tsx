/**
 * Settings → Sign-in as the section grammar wants it: two named groups, the facts
 * of the deployment first and the one writable thing about it — the password —
 * under a title of its own with its single action in one action row.
 *
 * The claim a mount has to carry: `Change password` used to be a `.section-note`
 * heading with a bare button under it, so the group existed only to the eye. Here
 * it is a `<section>`, and the submit is the group's `.button-row`.
 */
import { expect, test } from "bun:test";
import { mount, settle } from "../test/harness.tsx";
import { SignInSection } from "./SignInSection.tsx";

async function setupPassword() {
  const handle = await mount(
    <SignInSection
      signin="password"
      email="owner@example.com"
      passwordUpdatedAt="2026-01-04T10:00:00.000Z"
    />,
  );
  await settle();
  return handle;
}

/** Which group an element sits in — the DOM's answer, not the eye's. */
function groupOf(el: HTMLElement): string {
  return (
    el.closest(".pane-section")?.querySelector(".pane-section-title")?.textContent ?? ""
  ).trim();
}

test("changing the password is a titled group with one action row", async () => {
  const handle = await setupPassword();

  expect(handle.all(".pane-section-title").map((el) => (el.textContent ?? "").trim())).toEqual([
    "This deployment",
    "Change password",
  ]);

  // The old heading class is gone from this section entirely, and the facts are
  // the read-only row shape under their own title.
  expect(handle.all(".section-note").length).toBe(0);
  expect(handle.all("ul.list > li.row-between.pad").length).toBeGreaterThanOrEqual(3);
  expect(groupOf(handle.find("ul.list")!)).toBe("This deployment");

  // The password fields belong to the group that names them, not to the pane.
  const current = handle
    .all("label.field")
    .find((el) => (el.textContent ?? "").startsWith("Current password"))!;
  expect(groupOf(current)).toBe("Change password");

  // One action row for the group, and it holds exactly the submit.
  const rows = handle.all(".button-row");
  expect(rows.length).toBe(1);
  expect(groupOf(rows[0]!)).toBe("Change password");
  const buttons = Array.from(rows[0]!.querySelectorAll("button")).map(
    (el) => el.textContent?.trim() ?? "",
  );
  expect(buttons).toEqual(["Change password"]);

  // The group's prose is `.section-copy`, so the pane says it at the size every
  // other section says its prose.
  expect(handle.all(".section-copy").length).toBe(1);
  expect(handle.text(".section-copy")).toContain("Five wrong attempts");

  handle.unmount();
});
