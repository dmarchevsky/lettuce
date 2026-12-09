/**
 * Whether an approval request came from inside a running `CodeMode` script.
 *
 * The wire carries no provenance field: a nested approval is the same `control_request` frame a direct
 * call raises. The one marker is the id upstream mints for every scripted call
 * (`letta-code/src/tools/script-tool-scope.ts:207` makes `script-<uuid>`, and that id arrives as the
 * request's `tool_call_id`), while a direct call's id comes from the provider.
 *
 * So this is a convention, not a protocol contract, and it is used to *say* something and never to
 * gate: a wrong or missing marker costs a sentence on the card, never a blocked call.
 */
export function isScriptApprovalRequest(toolCallId: string): boolean {
  return toolCallId.startsWith("script-");
}

/**
 * The same question asked of the wire's `request` object, split out so the frame shape is testable at a
 * pin that can never produce one: at letta-code 0.34.93 a script cannot raise an approval, so nothing
 * else in the suite would notice if the field were read under the wrong name.
 */
export function approvalRequestFromScript(request: unknown): boolean {
  const toolCallId = (request as { tool_call_id?: unknown } | null | undefined)?.tool_call_id;
  return typeof toolCallId === "string" && isScriptApprovalRequest(toolCallId);
}
