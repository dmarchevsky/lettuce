/**
 * Settings → Notifications as the section grammar wants it: the two verbs this
 * device has — subscribe, and send one at yourself — in one action row, and the
 * per-event checkboxes under a title of their own.
 *
 * Both buttons exist only on a subscribed device, so the whole push world is
 * stubbed here rather than faked through `navigator`/`window`: the module cache
 * of `lib/register-sw.ts` is process-wide and `lib/register-sw.test.ts` fills it,
 * which would make this file's result depend on which file ran first. `push.ts`
 * has exactly one importer (this section), so the stub reaches nothing else.
 */
import { expect, mock, test } from "bun:test";
import { mount, settle } from "../test/harness.tsx";

mock.module("../lib/push.ts", () => ({
  isIOS: () => false,
  isStandalone: () => false,
  isPushSupported: () => true,
  isSubscribed: async () => true,
  getPushPreferences: async () => ({ completed: true, failed: true, approval: false }),
  subscribeToPush: async () => {},
  unsubscribeFromPush: async () => {},
  updatePushPreferences: async () => {},
  sendTestPush: async () => {},
}));

const { NotificationsSection } = await import("./NotificationsSection.tsx");

/** Which group an element sits in — the DOM's answer, not the eye's. */
function groupOf(el: HTMLElement): string {
  return (
    el.closest(".pane-section")?.querySelector(".pane-section-title")?.textContent ?? ""
  ).trim();
}

test("the two device buttons share one row", async () => {
  const handle = await mount(<NotificationsSection />);
  await settle();

  expect(handle.all(".pane-section-title").map((el) => (el.textContent ?? "").trim())).toEqual([
    "This device",
    "What arrives",
  ]);

  // One action row for the device group, and it holds both verbs: two stacked
  // single-button blocks read as two settings, not as this device's two actions.
  const rows = handle.all(".button-row");
  expect(rows.length).toBe(1);
  expect(groupOf(rows[0]!)).toBe("This device");
  const buttons = Array.from(rows[0]!.querySelectorAll("button")).map(
    (el) => el.textContent?.trim() ?? "",
  );
  expect(buttons).toEqual(["Disable notifications", "Send a test notification"]);

  // The old heading class is nowhere, the section's prose is `.section-copy` (not
  // a small utility paragraph), and the event boxes are the group's own list.
  expect(handle.all(".section-note").length).toBe(0);
  expect(handle.all("p.muted.pad").length).toBe(0);
  expect(handle.all(".section-copy").length).toBe(1);
  expect(groupOf(handle.find("ul.menu-list")!)).toBe("What arrives");

  handle.unmount();
});
