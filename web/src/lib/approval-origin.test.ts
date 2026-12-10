import { describe, expect, test } from "bun:test";
import { approvalRequestFromScript, isScriptApprovalRequest } from "./approval-origin.ts";

describe("isScriptApprovalRequest", () => {
  // This is the leg no review instance can click through at letta-code 0.34.93 — a script cannot raise
  // an approval at this pin — so the mapping from the wire's id to the card's claim lives here, proven
  // on its own rather than only through a hand-built `PendingApproval`.
  test("the id upstream mints for a scripted call reads as one", () => {
    expect(isScriptApprovalRequest("script-9c0c8f2e-1f2")).toBe(true);
  });

  test("a provider's id for a direct call does not", () => {
    expect(isScriptApprovalRequest("toolu_bdrk_01Hx")).toBe(false);
    expect(isScriptApprovalRequest("call_7f3")).toBe(false);
    expect(isScriptApprovalRequest("")).toBe(false);
  });

  test("only the prefix counts: an id that merely contains it is not a script", () => {
    expect(isScriptApprovalRequest("tool-script-1")).toBe(false);
  });
});

describe("approvalRequestFromScript", () => {
  // The shape is upstream's `control_request.request` for a nested approval: same subtype, same fields,
  // and the tool call id is the only thing that says who asked.
  const frame = (toolCallId: unknown) => ({
    subtype: "can_use_tool",
    tool_name: "mcp_call_write",
    tool_call_id: toolCallId,
    input: { server: "invoice-sync" },
    permission_suggestions: [],
    blocked_path: null,
  });

  test("the frame a script raises reads as one", () => {
    expect(approvalRequestFromScript(frame("script-9c0c8f2e-1f2"))).toBe(true);
  });

  test("the frame a direct call raises does not", () => {
    expect(approvalRequestFromScript(frame("toolu_bdrk_01Hx"))).toBe(false);
    expect(approvalRequestFromScript(frame(undefined))).toBe(false);
    expect(approvalRequestFromScript(frame(42))).toBe(false);
    expect(approvalRequestFromScript({})).toBe(false);
    expect(approvalRequestFromScript(null)).toBe(false);
  });
});
