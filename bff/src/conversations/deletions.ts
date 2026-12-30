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
 *   that outlives its removal would hide a live conversation, which is the one failure this design
 *   is not allowed — hence `retireIfGone`, and hence the collision test.
 *
 * The third half of the protocol lives in the start-up step and keeps this honest: a marker it
 * drains is renamed to `<name>.done`, a **receipt** that says the removal finished. Without it,
 * a BFF start after the drain could not tell "already removed" from "never queued" and would
 * re-queue the marker — and a re-queued marker erases the *newer* conversation that recycled the
 * id at the next start (GitHub #268, LET-64). So: the constructor retires a record whose receipt
 * exists and consumes the receipt; it queues a marker again only when neither marker nor receipt
 * exists, which means the ask died between its two writes. Retirement anywhere consumes a
 * leftover receipt, and a constructor sweep clears receipts no record still needs.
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

/** The other half of `conversationDirName`: name a receipt back at its conversation id, or
 * null when the name decodes to no conversation. Same grammar as the start-up step's check. */
function decodeConversationId(encoded: string): string | null {
  if (!isMarkerDirName(encoded)) return null;
  const decoded = Buffer.from(encoded, "base64url").toString("utf8");
  if (!decoded.startsWith("conversation:")) return null;
  const id = decoded.slice("conversation:".length);
  return CONVERSATION_ID.test(id) ? id : null;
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
    const bootRetire: string[] = [];
    for (const id of this.records.keys()) {
      if (this.markerExists(id)) continue;
      if (this.receiptExists(id)) {
        // The start-up step proved this removal finished. Retire the record — the id is back
        // in circulation and a stale record would hide whoever wears it next.
        this.records.delete(id);
        bootRetire.push(id);
        continue;
      }
      // A record with neither marker nor receipt never reached the queue: the ask died between
      // its two writes. Requeue it so the next start finishes what the last one interrupted.
      this.writeMarker(id);
    }
    // Consume the receipts only once the retirement is on disk: a crash between the two would
    // otherwise leave a record with neither marker nor receipt — the requeue this retires beats.
    if (bootRetire.length > 0 && this.persist()) {
      for (const id of bootRetire) this.removeQuietly(this.receiptPath(id));
    }
    this.sweepQueue();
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
    try {
      return readdirSync(this.deps.queueDir).filter((name) => name.endsWith(".req")).length;
    } catch {
      return 0;
    }
  }

  markerPath(conversationId: string): string {
    return join(this.deps.queueDir, `${conversationDirName(conversationId)}.req`);
  }

  markerExists(conversationId: string): boolean {
    return existsSync(this.markerPath(conversationId));
  }

  /** The start-up step's proof that a removal finished (see this file's header). */
  receiptPath(conversationId: string): string {
    return join(this.deps.queueDir, `${conversationDirName(conversationId)}.done`);
  }

  receiptExists(conversationId: string): boolean {
    return existsSync(this.receiptPath(conversationId));
  }

  /**
   * Ask for a conversation to be deleted. Idempotent — asking twice is the same ask.
   *
   * The record is written before the marker on purpose: if the process dies in between, the
   * conversation is hidden from every device and the next start of this class requeues the
   * marker (see the constructor), so the delete lands late. The reverse order could leave a
   * marker for a conversation nobody asked to delete, or a delete that silently did nothing.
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
      this.retireMatching((id) => id === conversationId);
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
   * Drop a record once its conversation is really gone.
   *
   * Two proofs, either enough: the app-server no longer lists the id (so its store has been
   * restarted since the removal), **or** a receipt stands where the marker was — the removal is
   * done on disk, so anything now listed under that id is its new owner and must not stay hidden.
   * The second proof is what catches a conversation a cron created into the recycled id inside
   * the app-server: no `conversation_create_response` ever reaches the BFF for it.
   */
  retireIfGone(agentId: string, listedIds: readonly string[]): string[] {
    const listed = new Set(listedIds);
    return this.retireMatching(
      (id, record) =>
        record.agentId === agentId &&
        !this.markerExists(id) &&
        (!listed.has(id) || this.receiptExists(id)),
    );
  }

  /**
   * The id-reuse self-heal: the app-server just created a conversation carrying a recorded id, so
   * that record is stale and hiding a live conversation. Hiding a live conversation is the one
   * failure this list must not have, so this wins over any other consideration. The queue is
   * cleared too: a marker left for a live conversation's id erases it at the next start (the
   * exact erasure GitHub #268 reported), and a leftover receipt would hide its next owner.
   */
  retireIfReused(conversationId: string): boolean {
    if (!this.records.has(conversationId)) return false;
    this.retireMatching((id) => id === conversationId);
    this.removeQuietly(this.markerPath(conversationId));
    this.deps.log(
      `conversation ${conversationId} was created again after its deletion — dropping the stale record`,
    );
    return true;
  }

  /**
   * Take the deleted ones out of a `conversation_list_response` before any browser sees it.
   *
   * The browser's own filter is a nicety on top of this: relaying the truth is what makes every
   * list right the first time — on a cold load before any record has been fetched, on a device
   * whose record fetch failed, and for every consumer of the same frame (the per-agent counts come
   * through this same response). Ordering matters with `retireIfGone`: retirement decides from what
   * the **store** lists, so it must see the frame before this narrows it.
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

  /** Retire a record the app-server's own answer proves is finished. See `filterListFrame`. */
  private retireMatching(keep: (id: string, record: DeletionRecord) => boolean): string[] {
    const retired = [...this.records.entries()]
      .filter(([id, record]) => keep(id, record))
      .map(([id]) => id);
    if (retired.length === 0) return retired;
    for (const id of retired) this.records.delete(id);
    // The record must leave the record file before its receipt does, or a crash between the
    // two re-arms the interrupted-ask requeue that would erase the recycled id's new owner.
    const saved = this.persist();
    if (saved) {
      for (const id of retired) this.removeQuietly(this.receiptPath(id));
    }
    return retired;
  }

  /**
   * Clear leftover queue files no record still needs — receipts and markers alike.
   *
   * A receipt can outlive its record: boot-order races, or retirement on the no-marker proof.
   * Left in place it would retire a NEW record for the recycled id without the new removal ever
   * running. A marker can outlive its record only through #268's own damage on a build that
   * predates receipts — `request()` writes the record before the marker and rolls it back on
   * failure — and such a marker is primed to erase a live conversation at the next start, so it
   * goes too. A name that decodes to no conversation id is a bug a person should see, same rule
   * as the start-up step's, and stays.
   */
  private sweepQueue(): void {
    let names: string[];
    try {
      names = readdirSync(this.deps.queueDir).filter(
        (n) => n.endsWith(".done") || n.endsWith(".req"),
      );
    } catch {
      return;
    }
    for (const name of names) {
      const isReceipt = name.endsWith(".done");
      const id = decodeConversationId(name.slice(0, isReceipt ? -".done".length : -".req".length));
      if (id === null || this.records.has(id)) continue;
      this.removeQuietly(join(this.deps.queueDir, name));
      this.deps.log(`dropped a leftover removal ${isReceipt ? "receipt" : "marker"} for ${id}`);
    }
  }

  /** A queue bookkeeping file is never worth throwing over: the queue may not even be a
   * directory (a missing compose mount), and the caller's own error is the one to report. */
  private removeQuietly(path: string): void {
    try {
      rmSync(path, { force: true });
    } catch {
      // The receipt or marker stays; every reader here treats its presence conservatively.
    }
  }

  private addRecord(conversationId: string, agentId: string): void {
    if (this.records.has(conversationId)) return;
    this.records.set(conversationId, { agentId, requestedAt: new Date().toISOString() });
    this.persist();
  }

  private writeMarker(conversationId: string): boolean {
    try {
      mkdirSync(this.deps.queueDir, { recursive: true });
      const path = this.markerPath(conversationId);
      if (!existsSync(path)) writeFileSync(path, "");
      return true;
    } catch (error) {
      // Loud, because the delete is otherwise reported as done: the queue is the only thing that
      // will ever remove the transcript, and a delete that never lands is worse than an error.
      this.deps.log(`could not queue the removal of ${conversationId}: ${String(error)}`);
      return false;
    }
  }

  private persist(): boolean {
    const body = JSON.stringify(Object.fromEntries(this.records), null, 2);
    const temp = `${this.deps.recordFile}.tmp`;
    try {
      mkdirSync(this.deps.recordFile.replace(/\/[^/]*$/, ""), { recursive: true });
      writeFileSync(temp, body);
      renameSync(temp, this.deps.recordFile);
      return true;
    } catch (error) {
      this.deps.log(`could not save the deleted-conversation list: ${String(error)}`);
      return false;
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
