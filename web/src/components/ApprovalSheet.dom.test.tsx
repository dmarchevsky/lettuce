/**
 * What the approval card says about where a request came from.
 *
 * A `CodeMode` script that wants a write raises the same approval frame a direct call does, and our
 * sheet shows one at a time — so the card is the only place a person can learn that a generated script
 * is asking, and how many more prompts are queued behind the one on screen. That is a claim about the
 * rendered tree, so it lives here rather than in someone's reading of `ApprovalSheet.tsx`.
 */
import { expect, test } from "bun:test";
import type { PendingApproval } from "../state/use-conversation.ts";
import { mount } from "../test/harness.tsx";
import { ApprovalSheet } from "./ApprovalSheet.tsx";

function approval(over: Partial<PendingApproval> = {}): PendingApproval {
  return {
    requestId: "perm-toolu_1",
    toolName: "mcp_call_write",
    input: { server: "invoice-sync", tool: "post_payment", amount: 18450 },
    toolCallId: "toolu_1",
    blockedPath: null,
    suggestions: [],
    diffs: [],
    fromScript: false,
    ...over,
  };
}

function sheet(approvalValue: PendingApproval, waiting = 0) {
  return mount(<ApprovalSheet approval={approvalValue} waiting={waiting} onRespond={() => {}} />);
}

test("a request a script asked for says so and counts what waits", async () => {
  const handle = await sheet(approval({ toolCallId: "script-9c0c", fromScript: true }), 2);

  expect(handle.find(".approval-origin")).not.toBeNull();
  expect(handle.text(".approval-origin")).toContain("Code Mode script");
  expect(handle.text(".approval-origin")).toContain("not a step of its own");
  expect(handle.text(".approval-origin")).toContain("2 more approvals are waiting after this one.");
  // The card still shows what is being approved — the note is added to it, not traded for it.
  expect(handle.text(".tool-args")).toContain("post_payment");
  expect(handle.button("Approve")).not.toBeNull();
  handle.unmount();
});

test("one waiting approval is not pluralised into a list", async () => {
  const handle = await sheet(approval({ toolCallId: "script-9c0c", fromScript: true }), 1);
  expect(handle.text(".approval-origin")).toContain("1 more approval is waiting after this one.");
  handle.unmount();
});

test("the last approval in the queue does not claim more are waiting", async () => {
  const handle = await sheet(approval({ toolCallId: "script-9c0c", fromScript: true }), 0);
  expect(handle.text(".approval-origin")).toContain("Code Mode script");
  expect(handle.text(".approval-origin")).not.toContain("waiting after this one");
  handle.unmount();
});

test("a direct request claims nothing about a script", async () => {
  const handle = await sheet(approval());
  // Absent, not empty: an unrecognised origin must read exactly as the card did before.
  expect(handle.find(".approval-origin")).toBeNull();
  expect(handle.text(".sheet-head")).toContain("Approve mcp_call_write?");
  handle.unmount();
});

test("a queue the agent raised itself still says how long it is", async () => {
  const handle = await sheet(approval(), 2);
  // The count is not a script-only claim: six prompts are a queue whoever raised them.
  expect(handle.text(".approval-origin")).toContain("2 more approvals are waiting");
  expect(handle.text(".approval-origin")).not.toContain("Code Mode script");
  handle.unmount();
});

test("a TrustWorkspace approval reads its settings preview as text", async () => {
  const handle = await sheet(
    approval({
      toolName: "TrustWorkspace",
      input: {
        description:
          'Trust "/work/Review"?\nThis permanently enables project hooks and permissions, including future changes.\n.letta/settings.json\nhooks.post_turn = {"command":"summarize.sh"}',
      },
    }),
  );
  expect(handle.text(".sheet-head")).toContain("Approve TrustWorkspace?");
  expect(handle.text(".approval-preview")).toContain('Trust "/work/Review"?');
  expect(handle.text(".approval-preview")).toContain(
    'hooks.post_turn = {"command":"summarize.sh"}',
  );
  // The preview replaced the JSON block; it did not sit beside it.
  expect(handle.find(".tool-args")).toBeNull();
  expect(handle.button("Approve")).not.toBeNull();
  handle.unmount();
});

test("an approval that does have arguments keeps the JSON block", async () => {
  const handle = await sheet(approval());
  expect(handle.find(".approval-preview")).toBeNull();
  expect(handle.text(".tool-args")).toContain("post_payment");
  handle.unmount();
});
