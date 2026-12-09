/**
 * Which conversations have been deleted, as the BFF knows it.
 *
 * The app-server protocol has no delete verb, so a deletion is the BFF's own operation
 * (`bff/src/conversations/deletions.ts`): it records the conversation, and the transcript leaves
 * the disk when the app-server next starts. That has two consequences for this file:
 *
 * - **The list of deleted ids is shared state**, held by the BFF and read by every device, so a
 *   phone's delete takes the conversation out of the desktop's list on its next fetch. The set
 *   here is a page-lifetime mirror of `GET /api/conversations/deleted`.
 * - **A delete is not instantaneous**, and the UI says so rather than implying the bytes are gone.
 *   Until the app-server restarts, the conversation still exists upstream; the reason the lists
 *   hide it is that nothing may be addressed to it any more — which is also why a stale tab gets
 *   `conversation_deleted` from the BFF rather than a working conversation.
 */

let deleted = new Set<string>();

/** Whether this id is one the user has deleted (as far as this page knows). */
export function isDeletedConversation(conversationId: string): boolean {
  return deleted.has(conversationId);
}

/** Drop the deleted ones out of a list. Cheap no-op when nothing has been deleted. */
export function withoutDeleted<T extends { id: string }>(list: readonly T[]): T[] {
  return deleted.size === 0 ? [...list] : list.filter((item) => !deleted.has(item.id));
}

/** Re-read the record. Called at boot and after every delete, so the mirror stays honest. */
export async function refreshDeletedConversations(): Promise<string[]> {
  const response = await fetch("/api/conversations/deleted");
  if (!response.ok) throw new Error((await response.text()) || `HTTP ${response.status}`);
  const body = (await response.json()) as { ids?: string[] };
  deleted = new Set(Array.isArray(body.ids) ? body.ids : []);
  return [...deleted];
}

/**
 * Ask for a conversation to be deleted. Throws with the BFF's own sentence on refusal — the
 * interesting one is a conversation that is answering, which the sheet shows where the person
 * just pressed the button.
 */
export async function deleteConversationOnServer(
  agentId: string,
  conversationId: string,
): Promise<void> {
  const response = await fetch("/api/conversations/deleted", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ agent_id: agentId, conversation_id: conversationId }),
  });
  if (!response.ok) throw new Error((await response.text()) || `HTTP ${response.status}`);
  deleted.add(conversationId);
}
