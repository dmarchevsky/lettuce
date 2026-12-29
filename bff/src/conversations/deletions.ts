/**
 * Deleting a conversation, which the app-server cannot do.
 *
 * There is no `conversation_delete` in the app-server protocol at this pin — the family is
 * `list / retrieve / create / update / recompile / fork / messages_list / compact`
 * (`protocol_v2.ts:1233-1290`), and `agent_delete` is the only delete in it, which takes the
 * agent *and all its conversations*. Upstream was asked and refused (#5901, not planned; the two
 * PRs that implemented it, #5906 and #5942, closed unmerged), and its advice — delete the files —
 * does not work against a running server: the local backend lists conversations from an in-memory
 * cache filled by a one-shot scan of the directory (`local-store.ts:651-652, :2613-2615`) and its
 * refresh pass walks the cached keys (`:2637-2641`), so a directory removed under the server keeps
 * being listed and any write re-creates it.
 *
 * So a delete here is two halves, and this file is the first one. **The request**: remember the
 * conversation (so every device stops listing it and nothing can be addressed to it any more) and
 * leave one empty marker file per conversation in a queue directory. **The removal** is the
 * app-server container's own start-up step (`docker/codex/app-server-entrypoint.sh`), which runs
 * before the store reads the tree and is therefore able to be honest about it. This module never
 * deletes anything itself, and nothing here is ever sent upstream: the one app-server WebSocket is
 * not part of a deletion at any point.
 *
 * Two things this has to get right, because both fail quietly:
 *
 * - **The marker name is the store's own spelling** — `base64url("conversation:<id>")`, matching
 *   `encodePathSegment` × `conversationKey` in the local store. A marker nobody can act on would
 *   leave the transcript on disk forever, silently.
 * - **Conversation ids are reused.** `nextConversationId` hands out *max surviving + 1*
 *   (`local-store.ts:3076-3084`) and the sequence is recomputed at load from what survived, so
 *   deleting the newest conversation frees its number and the next one created wears it. A record
 *   that outlives its removal would hide that live conversation, and a marker that does would erase
 *   it. Hence one rule: **a record lives exactly as long as its marker**. Only the start-up step
 *   carries a marker out, and it does so before the store loads, so a marker missing from a queue
 *   that can be read is the proof that the removal is done and the id is free. A marker is only ever
 *   written for a person's request, never to repair a record:
 *   docs/upstream-notes.md#no-conversation-delete.
 */

import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

/** What a browser may name as a conversation id. `default` is refused separately: the store
 * treats it as a sentinel (its directory key is `default:<agentId>`, not a conversation). */
const CONVERSATION_ID = /^[A-Za-z0-9_.:-]{1,128}$/;

export interface DeletionRecord {
  agentId: string;
  requestedAt: string;
}

export interface DeletionsDeps {
  /** The record of deleted conversations, on `bff-data` like every other shared preference. */
  recordFile: string;
  /** The queue directory shared with the app-server container (see compose). */
  queueDir: string;
  /**
   * Whether a conversation has a response in flight, as the app-server reports it to this
   * connection (`session/activity.ts`). Injected rather than imported: the record stays a plain
   * store, and the one thing that knows is the BFF's frame router.
   */
  isResponding?: (agentId: string, conversationId: string) => boolean;
  log: (message: string) => void;
}

export type DeletionRequest =
  | { ok: true; conversationId: string; dir: string }
  | { ok: false; status: 400 | 409 | 500; message: string };

/** The directory the local backend uses for one conversation. Keep in step with upstream. */
export function conversationDirName(conversationId: string): string {
  return Buffer.from(`conversation:${conversationId}`).toString("base64url");
}

/** Whether a queue marker names something the start-up step is allowed to remove. */
export function isMarkerDirName(name: string): boolean {
  return /^[A-Za-z0-9_-]{1,171}$/.test(name);
}

export class ConversationDeletions {
  private records = new Map<string, DeletionRecord>();

  constructor(private readonly deps: DeletionsDeps) {
    try {
      const parsed: unknown = JSON.parse(readFileSync(deps.recordFile, "utf8"));
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        for (const [id, value] of Object.entries(parsed as Record<string, unknown>)) {
          const record = value as { agentId?: unknown; requestedAt?: unknown };
          if (typeof record?.agentId === "string" && CONVERSATION_ID.test(id)) {
            this.records.set(id, {
              agentId: record.agentId,
              requestedAt: typeof record.requestedAt === "string" ? record.requestedAt : "",
            });
          }
        }
      }
    } catch {
      // Nothing readable yet: nothing is deleted, which is the safe direction.
    }
    // The usual start: the app-server came up first and has just carried these out.
    this.retireDrained();
  }

  ids(): string[] {
    return [...this.records.keys()];
  }

  has(conversationId: string): boolean {
    return this.records.has(conversationId);
  }

  record(conversationId: string): DeletionRecord | undefined {
    return this.records.get(conversationId);
  }

  /** How many removals are waiting for the app-server's next start (`0` is the normal answer). */
  pendingCount(): number {
    return this.queuedMarkers()?.size ?? 0;
  }

  /** The marker files waiting in the queue, or null when the queue itself cannot be read. */
  private queuedMarkers(): Set<string> | null {
    try {
      return new Set(readdirSync(this.deps.queueDir).filter((name) => name.endsWith(".req")));
    } catch {
      return null;
    }
  }

  markerPath(conversationId: string): string {
    return join(this.deps.queueDir, `${conversationDirName(conversationId)}.req`);
  }

  markerExists(conversationId: string): boolean {
    return existsSync(this.markerPath(conversationId));
  }

  /**
   * Ask for a conversation to be deleted. Idempotent — asking twice is the same ask.
   *
   * The record is written before the marker on purpose: if the process dies in between, the next
   * start of this class drops the record and the conversation is simply back, to be deleted again.
   * The reverse order would leave a marker for a conversation every device still lists, and erase
   * it at the next start with whatever was written to it since.
   */
  request(agentId: string, conversationId: string): DeletionRequest {
    if (typeof conversationId !== "string" || !CONVERSATION_ID.test(conversationId)) {
      return { ok: false, status: 400, message: "That is not a conversation id." };
    }
    // `.` and `..` match the charset above, and the marker is an encoded name rather than a path
    // join, so they are no traversal risk — but they are not conversations either, and a queue
    // marker is only ever acted on by a step that trusts this list to name conversations.
    if (/^\.+$/.test(conversationId)) {
      return { ok: false, status: 400, message: "That is not a conversation id." };
    }
    if (conversationId === "default") {
      return {
        ok: false,
        status: 400,
        message: "The agent's default conversation cannot be deleted.",
      };
    }
    if (typeof agentId !== "string" || agentId.length === 0) {
      return { ok: false, status: 400, message: "Missing agent id." };
    }
    // The marker's name is capped by what the removal step will accept, and base64url grows: the
    // store's own spelling is `conversation:` + the id, so a long id can outgrow the grammar even
    // though the id itself looked fine. Deciding here, where there is someone to answer, is the
    // honest place — a marker the removal step refuses is a conversation hidden forever with its
    // bytes still on disk.
    if (!isMarkerDirName(conversationDirName(conversationId))) {
      return { ok: false, status: 400, message: "That conversation id is too long to delete." };
    }
    // Deleting something with a turn in flight is the dangerous case, and the browser cannot see
    // it on its own: only the BFF's connection is subscribed to every scope, so a cron- or
    // Telegram-fired turn is busy here even with no device watching. Stopping it first is not
    // offered — upstream's abort cannot cancel a local generation — so the answer is to wait.
    if (this.deps.isResponding?.(agentId, conversationId)) {
      return {
        ok: false,
        status: 409,
        message: "This conversation is responding here; let the answer finish before deleting it.",
      };
    }
    this.addRecord(conversationId, agentId);
    if (!this.writeMarker(conversationId)) {
      // Roll the record back rather than hide a conversation whose transcript nothing will ever
      // remove: a delete that silently did not happen is the failure this module exists to avoid.
      // Unless an earlier request is still queued — that one will be carried out, so listing the
      // conversation again would only invite somebody to write to it first.
      if (!this.markerExists(conversationId)) {
        this.records.delete(conversationId);
        this.persist();
      }
      return {
        ok: false,
        status: 500,
        message: `Lettuce could not queue the removal of this conversation (${this.deps.queueDir} is not writable).`,
      };
    }
    this.deps.log(
      `conversation ${conversationId} deleted (removed from disk when the app-server next starts)`,
    );
    return { ok: true, conversationId, dir: conversationDirName(conversationId) };
  }

  /**
   * Drop every record whose removal has been carried out, and say which: its marker is gone.
   *
   * What the store lists is deliberately not consulted. An id that is listed while its marker is
   * gone belongs to a **new** conversation (see the header), and the app-server can create one
   * without this connection hearing of it — a scheduled task that opens a new conversation does —
   * so waiting for the id to leave the list would hide that conversation for good.
   *
   * A queue that cannot be read (a compose mount that did not come up) proves nothing: its markers
   * are still waiting somewhere, and will be carried out.
   */
  retireDrained(): string[] {
    const queued = this.queuedMarkers();
    if (queued === null) return [];
    const retired = this.ids().filter((id) => !queued.has(`${conversationDirName(id)}.req`));
    if (retired.length === 0) return retired;
    for (const id of retired) this.records.delete(id);
    this.persist();
    return retired;
  }

  /**
   * Drop the records, and the markers, of ids the app-server has handed to a new conversation.
   *
   * Only a leftover can still be queued then: v0.68.3 queued removals again after they had been
   * carried out, and a BFF replaced on its own meets them before any app-server start drains them.
   * Hiding a live conversation is the one failure this list must not have, so this wins.
   */
  retireReused(newIds: readonly string[]): string[] {
    const retired = newIds.filter((id) => this.records.has(id));
    if (retired.length === 0) return retired;
    for (const id of retired) {
      this.records.delete(id);
      try {
        rmSync(this.markerPath(id), { force: true });
      } catch (error) {
        // Not fatal: the start-up step spares a conversation created after its marker.
        this.deps.log(`could not drop the stale marker of ${id}: ${String(error)}`);
      }
    }
    this.persist();
    return retired;
  }

  /** Whether a listed conversation is newer than the deletion recorded for its id. */
  isReused(id: string, createdAt: unknown): boolean {
    const record = this.records.get(id);
    if (!record || typeof createdAt !== "string") return false;
    return Date.parse(createdAt) > Date.parse(record.requestedAt);
  }

  /**
   * Take the deleted ones out of a `conversation_list_response` before any browser sees it.
   *
   * The browser's own filter is a nicety on top of this: relaying the truth is what makes every
   * list right the first time — on a cold load before any record has been fetched, on a device
   * whose record fetch failed, and for every consumer of the same frame (the per-agent counts come
   * through this same response). Ordering matters with `retireDrained`: a record whose removal
   * is done has to go first, or this would take out the conversation that reused its id.
   */
  filterListFrame<T>(frame: T): T {
    if (this.records.size === 0) return frame;
    if ((frame as { type?: unknown }).type !== "conversation_list_response") return frame;
    const items = (frame as unknown as { conversations?: unknown }).conversations;
    if (!Array.isArray(items)) return frame;
    const kept = items.filter((item) => {
      const id = (item as { id?: unknown } | null)?.id;
      return typeof id !== "string" || !this.records.has(id);
    });
    if (kept.length === items.length) return frame;
    return {
      ...(frame as unknown as Record<string, unknown>),
      conversations: kept,
    } as unknown as T;
  }

  private addRecord(conversationId: string, agentId: string): void {
    if (this.records.has(conversationId)) return;
    this.records.set(conversationId, { agentId, requestedAt: new Date().toISOString() });
    this.persist();
  }

  private writeMarker(conversationId: string): boolean {
    try {
      // Written even when one is already there: the start-up step spares a conversation created
      // after its marker, so the marker's time has to be the time of this request. Renamed into
      // place so that a failure leaves an earlier marker as it was. The queue directory is not
      // created here: compose mounts it, and an empty one of our own would read as drained.
      const path = this.markerPath(conversationId);
      writeFileSync(`${path}.tmp`, "");
      renameSync(`${path}.tmp`, path);
      return true;
    } catch (error) {
      // Loud, because the delete is otherwise reported as done: the queue is the only thing that
      // will ever remove the transcript, and a delete that never lands is worse than an error.
      this.deps.log(`could not queue the removal of ${conversationId}: ${String(error)}`);
      return false;
    }
  }

  private persist(): void {
    const body = JSON.stringify(Object.fromEntries(this.records), null, 2);
    const temp = `${this.deps.recordFile}.tmp`;
    try {
      mkdirSync(this.deps.recordFile.replace(/\/[^/]*$/, ""), { recursive: true });
      writeFileSync(temp, body);
      renameSync(temp, this.deps.recordFile);
    } catch (error) {
      this.deps.log(`could not save the deleted-conversation list: ${String(error)}`);
    }
  }
}

/**
 * The frame-router's own check: nothing a browser sends may be addressed to a conversation that
 * has been deleted. A client-side list filter is what makes the conversation *look* gone; this is
 * what makes it gone, including for a stale tab on a device that has not refreshed.
 *
 * The scope arrives in two shapes and both have to be read: the conversation verbs name it as a
 * top-level `conversation_id` (`conversation_update`, `conversation_messages_list`,
 * `conversation_fork`), while everything that acts *inside* a conversation carries it in the
 * `runtime` envelope (`input`, `approval_response`, `abort_message`, `sync`, `remove_queue_item`,
 * `resume_queue`) — reading only the first would leave a stale tab sending messages into a
 * deleted conversation, which is the exact case this exists to refuse. Conversation ids are
 * global in the local store (one `conversation:<id>` directory), so the id alone decides.
 *
 * Returns the refusal text, or null when the command may go through.
 */
export function deletedConversationRefusal(
  command: { type: string; conversation_id?: unknown; runtime?: unknown },
  deletions: ConversationDeletions,
): string | null {
  // A cron's `conversation_id` names where it should fire, not the conversation this command is
  // acting on: refusing it would refuse `cron_list` (a read) and freeze the edit of an unrelated
  // schedule that happens to still name the deleted target. The gap that leaves is recorded in the
  // plan: a cron pointed at a deleted conversation keeps firing into it and re-creates its
  // directory, which is a follow-up for cron, not something to half-patch from here.
  if (command.type.startsWith("cron_")) return null;
  const runtime =
    command.runtime && typeof command.runtime === "object"
      ? (command.runtime as { conversation_id?: unknown })
      : null;
  const id =
    typeof command.conversation_id === "string"
      ? command.conversation_id
      : typeof runtime?.conversation_id === "string"
        ? runtime.conversation_id
        : null;
  if (id === null || !deletions.has(id)) return null;
  return `Conversation "${id}" was deleted.`;
}
