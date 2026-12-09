import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { WsProtocolMessage } from "@letta-ai/letta-code/app-server-protocol";
import { ConversationDeletions, conversationDirName } from "../conversations/deletions.ts";
import type { UpstreamConnection } from "../upstream/connection.ts";
import { FrameBuffer } from "./buffer.ts";
import { type RegistryOptions, SessionRegistry, type SessionSocket } from "./registry.ts";

/**
 * What a deletion has to hold at the frame router: a browser may not address a deleted
 * conversation any more — not with a message, not with a rename, not with a history read — and the
 * record has to be retired once the removal has really happened, because the app-server hands the
 * id out again.
 */

const DELETED = "local-conv-2";
const LIVE = "local-conv-1";
const AGENT = "agent-1";

function setup(options: RegistryOptions = {}) {
  const root = mkdtempSync(join(tmpdir(), "lettuce-registry-deletions-"));
  const queue = join(root, "purge-queue");
  mkdirSync(queue, { recursive: true });
  const deletions = new ConversationDeletions({
    recordFile: join(root, "deleted.json"),
    queueDir: queue,
    log: () => {},
  });
  const toUpstream: Record<string, unknown>[] = [];
  const upstream = {
    getState: () => "connected",
    getInfo: () => null,
    isReady: () => true,
    send: (frame: Record<string, unknown>) => toUpstream.push(frame),
    isInternalRequest: () => false,
    markInternal: () => {},
    forgetScope: () => {},
    getGeneration: () => 1,
    onReconnect: () => {},
  } as unknown as UpstreamConnection;

  const registry = new SessionRegistry(upstream, 100, () => undefined, undefined, undefined, {
    deletions,
    ...options,
  });
  const received: Record<string, unknown>[] = [];
  const socket: SessionSocket = {
    send: (data) => received.push(JSON.parse(data) as Record<string, unknown>),
    close: () => {},
  };
  const session = registry.add(socket, { email: "someone@example.com" });
  const send = (command: Record<string, unknown>) =>
    registry.handleSessionMessage(session, JSON.stringify(command));
  const frame = (f: Record<string, unknown>) =>
    registry.handleUpstreamFrame(f as WsProtocolMessage);

  return {
    registry,
    deletions,
    queue,
    toUpstream,
    received,
    send,
    frame,
    askToDelete: () => deletions.request(AGENT, DELETED),
  };
}

describe("a deleted conversation cannot be addressed", () => {
  test("a command naming a deleted conversation never reaches upstream", () => {
    const t = setup();
    t.askToDelete();
    // The shape the web actually sends for a turn: the scope rides the `runtime` envelope, not a
    // top-level `conversation_id` (`use-conversation.ts`: `request("input", { runtime: scope })`).
    t.send({
      type: "input",
      runtime: { agent_id: AGENT, conversation_id: DELETED },
      request_id: "r1",
      payload: { kind: "create_message", messages: [{ role: "user", content: "still there?" }] },
    });
    expect(t.toUpstream).toEqual([]);
    expect(t.received).toContainEqual({
      type: "__bff_error",
      code: "conversation_deleted",
      message: `Conversation "${DELETED}" was deleted.`,
      request_id: "r1",
    });
  });

  test("every scope shape is refused — the envelope and the flat verbs alike", () => {
    const t = setup();
    t.askToDelete();
    const scope = { agent_id: AGENT, conversation_id: DELETED };
    for (const command of [
      // The `runtime` envelope is how a running conversation is addressed.
      { type: "abort_message", runtime: scope, request_id: "a" },
      { type: "sync", runtime: scope, request_id: "b" },
      { type: "approval_response", runtime: scope, request_id: "c" },
      // The flat conversation verbs name it directly.
      { type: "conversation_update", conversation_id: DELETED, agent_id: AGENT, request_id: "d" },
      {
        type: "conversation_messages_list",
        conversation_id: DELETED,
        agent_id: AGENT,
        request_id: "e",
      },
      { type: "conversation_fork", conversation_id: DELETED, agent_id: AGENT, request_id: "f" },
    ]) {
      t.send(command);
    }
    expect(t.toUpstream).toEqual([]);
    expect(t.received.filter((m) => m.code === "conversation_deleted")).toHaveLength(6);
  });

  test("a live conversation is untouched", () => {
    const t = setup();
    t.askToDelete();
    t.send({
      type: "input",
      runtime: { agent_id: AGENT, conversation_id: LIVE },
      request_id: "r",
    });
    expect(t.toUpstream.map((f) => f.type)).toEqual(["input"]);
  });

  test("without a deletion record the router behaves exactly as before", () => {
    const t = setup();
    t.send({
      type: "conversation_messages_list",
      conversation_id: DELETED,
      agent_id: AGENT,
      request_id: "r",
    });
    expect(t.toUpstream.map((f) => f.type)).toEqual(["conversation_messages_list"]);
  });
});

describe("retiring the record (ids are reused)", () => {
  test("the list no longer carrying it and no marker queued retires it", () => {
    const t = setup();
    t.askToDelete();
    // Still queued: the store may have restarted without the start-up step having run.
    t.frame({ type: "conversation_list_response", conversations: [{ id: LIVE, agent_id: AGENT }] });
    expect(t.deletions.ids()).toEqual([DELETED]);
    rmSync(join(t.queue, `${conversationDirName(DELETED)}.req`));
    t.frame({ type: "conversation_list_response", conversations: [{ id: LIVE, agent_id: AGENT }] });
    expect(t.deletions.ids()).toEqual([]);
  });

  test("what the browsers are shown is not what retirement decides from", () => {
    const t = setup();
    t.askToDelete();
    rmSync(join(t.queue, `${conversationDirName(DELETED)}.req`));
    // The store still lists the conversation — its start-up step has not run yet — so the record
    // has to stand. Narrow the frame first and retirement reads the BFF's own hiding as proof the
    // removal happened, which is exactly how a reused id ends up hidden from every device.
    t.frame({
      type: "conversation_list_response",
      conversations: [
        { id: DELETED, agent_id: AGENT },
        { id: LIVE, agent_id: AGENT },
      ],
    });
    expect(t.deletions.ids()).toEqual([DELETED]);
    // And the browser was shown neither of the two truths about the deleted one.
    const seen = t.received.filter((m) => m.type === "conversation_list_response");
    expect(seen).toHaveLength(1);
    const listed = seen[0] as unknown as { conversations: { id: string }[] };
    expect(listed.conversations.map((c) => c.id)).toEqual([LIVE]);
  });

  test("a conversation created into the recorded id wins over the record", () => {
    const t = setup();
    t.askToDelete();
    t.frame({
      type: "conversation_create_response",
      conversation: { id: DELETED, agent_id: AGENT },
    });
    expect(t.deletions.ids()).toEqual([]);
    // And it is addressable again from now on: hiding a live conversation is the one failure.
    t.toUpstream.length = 0;
    t.send({
      type: "conversation_messages_list",
      conversation_id: DELETED,
      agent_id: AGENT,
      request_id: "r",
    });
    expect(t.toUpstream.map((f) => f.type)).toEqual(["conversation_messages_list"]);
  });
});

describe("telling the browsers", () => {
  test("every session hears the deletion, so no device waits for its next fetch", () => {
    const t = setup();
    const other: Record<string, unknown>[] = [];
    const second = t.registry.add(
      { send: (data) => other.push(JSON.parse(data)), close: () => {} } as SessionSocket,
      { email: "someone@example.com" },
    );
    expect(typeof second).toBe("string");
    t.askToDelete();
    t.registry.broadcastConversationDeleted(DELETED);
    const frame = { type: "__bff_conversation_deleted", conversation_id: DELETED };
    expect(t.received).toContainEqual(frame);
    expect(other).toContainEqual(frame);
  });

  test("a retirement tells them too — a stale mirror must not hide a reused id", () => {
    const t = setup();
    t.askToDelete();
    rmSync(join(t.queue, `${conversationDirName(DELETED)}.req`));
    // The store restarted without the conversation: the record retires here, and the browsers have
    // to be told to re-read it — otherwise this tab goes on filtering an id that the next
    // conversation may be given.
    t.frame({ type: "conversation_list_response", conversations: [{ id: LIVE, agent_id: AGENT }] });
    expect(t.deletions.ids()).toEqual([]);
    expect(t.received).toContainEqual({
      type: "__bff_conversation_deleted",
      conversation_id: DELETED,
    });
  });
});

describe("what a browser is shown", () => {
  test("a list answer never carries a deleted conversation, whoever asked", () => {
    const t = setup();
    t.askToDelete();
    // Uncorrelated, so it goes down the broadcast path — the one a cold-starting device's list
    // arrives on, before that device has read the deletion record for itself.
    t.frame({
      type: "conversation_list_response",
      conversations: [
        { id: DELETED, agent_id: AGENT },
        { id: LIVE, agent_id: AGENT },
      ],
    });
    const seen = t.received.filter((m) => m.type === "conversation_list_response");
    expect(seen).toHaveLength(1);
    const listed = seen[0] as unknown as { conversations: { id: string }[] };
    expect(listed.conversations.map((c) => c.id)).toEqual([LIVE]);
    // Nothing was removed — the marker is still queued — so the record stands. That the record and
    // the narrowing do not interfere is what the retirement test above is for.
    expect(t.deletions.ids()).toEqual([DELETED]);
  });
});

describe("what the BFF keeps for the conversation", () => {
  test("the replay window forgets it, so a stale tab cannot have it back", () => {
    const buffer = new FrameBuffer(10);
    const scope = `${AGENT}::${DELETED}`;
    const other = `${AGENT}::${LIVE}`;
    const frameFor = (type: string, conversationId: string) =>
      ({
        type,
        runtime: { agent_id: AGENT, conversation_id: conversationId },
      }) as unknown as WsProtocolMessage;
    buffer.append(frameFor("x", DELETED), scope);
    buffer.append(frameFor("y", LIVE), other);
    expect(buffer.dropScope(scope)).toBe(1);
    const replay = buffer.replayFrom(0, new Set([scope]));
    expect(replay.frames).toEqual([]);
    expect(buffer.replayFrom(0, new Set([other])).frames).toHaveLength(1);
  });

  test("a delete only ever queues a marker; nothing here touches the state tree", () => {
    const t = setup();
    t.askToDelete();
    expect(readdirSync(t.queue).filter((n) => n.endsWith(".req"))).toHaveLength(1);
  });
});
