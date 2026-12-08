import { afterEach, describe, expect, test } from "bun:test";
import {
  deleteConversationOnServer,
  isDeletedConversation,
  refreshDeletedConversations,
  withoutDeleted,
} from "./conversation-deletions.ts";

/**
 * The page's mirror of the BFF's deletion record. The lists filter with it, so two things matter:
 * a conversation the record holds never survives a filter, and one the record has let go must come
 * back — conversation ids get reused, so a stale mirror would hide a live conversation, which is
 * the failure this design is not allowed.
 */

const saved = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = saved;
});

function fetchReturning(body: unknown, ok = true) {
  const calls: RequestInit[] = [];
  globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
    calls.push(init ?? {});
    return {
      ok,
      status: ok ? 200 : 500,
      json: async () => body,
      text: async () => (ok ? "" : "is responding here"),
    };
  }) as unknown as typeof fetch;
  return calls;
}

const rows = [{ id: "local-conv-1" }, { id: "local-conv-2" }, { id: "local-conv-3" }];

describe("the deleted-conversation mirror", () => {
  test("a record read from the BFF filters every list, and a re-read that drops it un-hides", async () => {
    fetchReturning({ ids: ["local-conv-2"] });
    expect(await refreshDeletedConversations()).toEqual(["local-conv-2"]);
    expect(withoutDeleted(rows).map((r) => r.id)).toEqual(["local-conv-1", "local-conv-3"]);
    expect(isDeletedConversation("local-conv-2")).toBe(true);

    // The record retires when the removal has run (the BFF proves it on the next list); the same
    // id may then belong to a new conversation, so the mirror must forget it, not keep hiding.
    fetchReturning({ ids: [] });
    await refreshDeletedConversations();
    expect(withoutDeleted(rows).map((r) => r.id)).toEqual([
      "local-conv-1",
      "local-conv-2",
      "local-conv-3",
    ]);
  });

  test("a delete adds its id at once, and a refusal leaves the mirror alone", async () => {
    fetchReturning({ ids: [] });
    await refreshDeletedConversations();
    fetchReturning({ deleted: "local-conv-1" });
    await deleteConversationOnServer("agent-1", "local-conv-1");
    expect(withoutDeleted(rows).map((r) => r.id)).toEqual(["local-conv-2", "local-conv-3"]);

    globalThis.fetch = (async () => ({
      ok: false,
      status: 409,
      text: async () => "This conversation is responding here.",
    })) as unknown as typeof fetch;
    await expect(deleteConversationOnServer("agent-1", "local-conv-2")).rejects.toThrow(
      "responding",
    );
    // The refusal added nothing: only the conversation the BFF accepted is hidden.
    expect(isDeletedConversation("local-conv-2")).toBe(false);
  });
});
