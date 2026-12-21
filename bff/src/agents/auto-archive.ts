import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { errorMessage } from "../errors.ts";
import { isAgentId } from "./id-list.ts";

/**
 * Per-agent auto-archive rules (Agent → General): age in whole days and/or a
 * keep-open count. Each number is a rule on its own; a rule applies only while
 * it is filled in, and an agent with no entry has no rule.
 *
 * The store copies `agents/step-limit.ts`: id-keyed JSON on the `bff-data`
 * volume, entries only while a rule is on, an unreadable line means that agent
 * has no rule rather than a BFF that fails to boot. The rule itself is the pure
 * `selectAutoArchiveArchivals` below so it is unit-proven without a stack; the
 * sweep that runs it lives in this file too (see `runAutoArchiveSweep`).
 */

export interface AutoArchiveRule {
  /** Archive every open conversation whose last message is older than this many days. */
  days?: number;
  /** Trim the eligible set oldest-first until at most this many conversations stay open. */
  keepOpen?: number;
}

/** What the store and the routes exchange: a rule where each side is a number or off (null). */
export interface AutoArchiveSetting {
  days: number | null;
  keepOpen: number | null;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** A day rule is a whole number 1–365. Null means off; undefined means invalid. */
export function parseAutoArchiveDays(value: unknown): number | null | undefined {
  if (value === null || value === undefined) return null;
  if (typeof value === "number" && Number.isSafeInteger(value) && value >= 1 && value <= 365) {
    return value;
  }
  return undefined;
}

/** A keep-open rule is a whole number 1–999. Null means off; undefined means invalid. */
export function parseAutoArchiveKeepOpen(value: unknown): number | null | undefined {
  if (value === null || value === undefined) return null;
  if (typeof value === "number" && Number.isSafeInteger(value) && value >= 1 && value <= 999) {
    return value;
  }
  return undefined;
}

/**
 * Parse a PUT body into a setting. An absent side is off, so `{}` and
 * `{ days: null, keepOpen: null }` both clear the record. Returns undefined
 * for anything invalid — a non-object, or a side that is neither null nor its
 * whole-number range.
 */
export function parseAutoArchiveSetting(body: unknown): AutoArchiveSetting | undefined {
  if (!body || typeof body !== "object" || Array.isArray(body)) return undefined;
  const raw = body as { days?: unknown; keepOpen?: unknown };
  const days = parseAutoArchiveDays(raw.days);
  const keepOpen = parseAutoArchiveKeepOpen(raw.keepOpen);
  if (days === undefined || keepOpen === undefined) return undefined;
  return { days, keepOpen };
}

export class AgentAutoArchiveStore {
  private entries = new Map<string, AutoArchiveRule>();
  private writeQueue: Promise<void> = Promise.resolve();

  constructor(
    private readonly filePath: string,
    private readonly onWriteError: (error: unknown) => void,
  ) {
    if (!existsSync(filePath)) return;
    try {
      const parsed: unknown = JSON.parse(readFileSync(filePath, "utf8"));
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return;
      for (const [agentId, raw] of Object.entries(parsed)) {
        // A line is kept only if it names an agent and carries at least one
        // valid rule; everything else is junk the last writer did not put
        // there and says nothing about what the operator wants.
        if (!isAgentId(agentId) || !raw || typeof raw !== "object" || Array.isArray(raw)) continue;
        const entry = raw as { days?: unknown; keepOpen?: unknown };
        const days = parseAutoArchiveDays(entry.days);
        const keepOpen = parseAutoArchiveKeepOpen(entry.keepOpen);
        const rule: AutoArchiveRule = {};
        if (typeof days === "number") rule.days = days;
        if (typeof keepOpen === "number") rule.keepOpen = keepOpen;
        if (rule.days === undefined && rule.keepOpen === undefined) continue;
        this.entries.set(agentId, rule);
      }
    } catch {
      // Unreadable: no agent has a rule rather than the BFF failing to boot.
    }
  }

  /** The agent's rule, or null when it has none (auto-archive off for it). */
  get(agentId: string): AutoArchiveRule | null {
    return this.entries.get(agentId) ?? null;
  }

  /** Every configured agent — what a sweep pass pages over. */
  all(): { agentId: string; rule: AutoArchiveRule }[] {
    return [...this.entries].map(([agentId, rule]) => ({ agentId, rule }));
  }

  /** Returns whether anything changed. A setting with both sides null clears the agent. */
  set(agentId: string, setting: AutoArchiveSetting): boolean {
    if (!isAgentId(agentId)) throw new Error("Not an agent id");
    const before = this.get(agentId);
    const beforeDays = before?.days ?? null;
    const beforeKeepOpen = before?.keepOpen ?? null;
    if (beforeDays === setting.days && beforeKeepOpen === setting.keepOpen) return false;
    if (setting.days === null && setting.keepOpen === null) this.entries.delete(agentId);
    else {
      const rule: AutoArchiveRule = {};
      if (setting.days !== null) rule.days = setting.days;
      if (setting.keepOpen !== null) rule.keepOpen = setting.keepOpen;
      this.entries.set(agentId, rule);
    }
    this.persist();
    return true;
  }

  /** Resolves once every queued write has settled; never rejects. */
  drain(): Promise<void> {
    return this.writeQueue;
  }

  private persist(): void {
    const snapshot = JSON.stringify(Object.fromEntries(this.entries), null, 2);
    this.writeQueue = this.writeQueue
      .catch(() => undefined)
      .then(() => {
        try {
          const temp = `${this.filePath}.tmp`;
          writeFileSync(temp, snapshot);
          renameSync(temp, this.filePath);
        } catch (error) {
          this.onWriteError(error);
        }
      });
  }
}

/**
 * The list row as far as the rule cares. `conversation_list` rows carry all of
 * these; tests feed plain objects, so nothing here depends on the SDK type.
 */
export interface AutoArchiveConversation {
  id: string;
  archived?: boolean | null;
  last_message_at?: string | null;
  updated_at?: string | null;
  created_at?: string | null;
}

/**
 * How stale a conversation is, the same fallback order upstream's own list
 * sorts by: `last_message_at ?? updated_at ?? created_at`. Null when none
 * parses — upstream puts such rows on the oldest side, so null must mean
 * archive-eligible, not fresh.
 */
export function stalenessMs(conversation: AutoArchiveConversation): number | null {
  for (const raw of [
    conversation.last_message_at,
    conversation.updated_at,
    conversation.created_at,
  ]) {
    if (typeof raw !== "string") continue;
    const time = Date.parse(raw);
    if (!Number.isNaN(time)) return time;
  }
  return null;
}

function oldestFirst(a: AutoArchiveConversation, b: AutoArchiveConversation): number {
  const ta = stalenessMs(a);
  const tb = stalenessMs(b);
  if (ta === null && tb === null) return 0;
  if (ta === null) return -1;
  if (tb === null) return 1;
  return ta - tb;
}

/**
 * Which conversation ids to archive under one agent's rule. Pure on purpose:
 * the list rows, the rule, the busy set and the clock go in, ids come out.
 *
 * The archive candidates are the open conversations; the age rule narrows them
 * to the ones past its age. With a keep-open rule the sweep archives candidates
 * oldest-first until the open count is at most keep-open — so with both rules
 * the age limit only ever prunes the excess above the floor, and recent work is
 * untouchable. Without one, every candidate is archived. A conversation with a
 * turn in progress (`busyIds`) is never archived, but it stays open and so
 * still counts toward the keep-open floor.
 */
export function selectAutoArchiveArchivals(
  conversations: readonly AutoArchiveConversation[],
  cfg: AutoArchiveRule,
  busyIds: ReadonlySet<string>,
  now: number,
): string[] {
  if (cfg.days === undefined && cfg.keepOpen === undefined) return [];
  const open = conversations.filter((c) => c.id && !c.archived);
  // The busy skip outranks every rule; busy rows still count in `open` above
  // because an archived conversation must leave answering ones to keep the
  // floor honest.
  const candidates = open.filter((c) => !busyIds.has(c.id));
  const ageCutoff = cfg.days === undefined ? null : now - cfg.days * DAY_MS;
  const eligible = candidates.filter((c) => {
    if (ageCutoff === null) return true;
    const time = stalenessMs(c);
    return time === null || time < ageCutoff;
  });
  if (cfg.keepOpen === undefined) return eligible.map((c) => c.id);
  let over = open.length - cfg.keepOpen;
  if (over <= 0) return [];
  eligible.sort(oldestFirst);
  const picked: string[] = [];
  for (const c of eligible) {
    if (over <= 0) break;
    picked.push(c.id);
    over -= 1;
  }
  return picked;
}

/** The list page size and page cap: at most 10 pages of 500 are walked per agent. */
const LIST_LIMIT = 500;
const MAX_PAGES = 10;

/** The seam `runAutoArchiveSweep` needs from the BFF's one upstream connection. */
export interface AutoArchiveSweepUpstream {
  isReady(): boolean;
  request(
    command: Record<string, unknown> & { type: string; request_id: string },
    timeoutMs?: number,
  ): Promise<unknown>;
}

export interface AutoArchiveSweepDeps {
  upstream: AutoArchiveSweepUpstream;
  /** The agents with a rule — `AgentAutoArchiveStore.all()`. */
  rules: () => readonly { agentId: string; rule: AutoArchiveRule }[];
  /** The ids with a turn in progress for this agent, from the registry's activity snapshot. */
  busyConversationIds: (agentId: string) => ReadonlySet<string>;
  /** Once per conversation this pass archived: the browser nudge (`session/protocol.ts`). */
  onArchived: (conversationId: string) => void;
  log: (message: string) => void;
}

/** What one pass reports: agents swept, conversations archived, and the per-agent split. */
export interface AutoArchiveSweepSummary {
  swept: number;
  archived: number;
  perAgent: { agentId: string; days?: number; keepOpen?: number; archived: number }[];
  /** True only on the manual sweep route's answer when a pass was already running. */
  skipped?: boolean;
}

interface ConversationListRow {
  id?: unknown;
  archived?: boolean | null;
  last_message_at?: string | null;
  updated_at?: string | null;
  created_at?: string | null;
}

/**
 * Every conversation row of one agent, walked with the list's own `after`
 * cursor up to `MAX_PAGES` pages. The local backend answers `conversation_list`
 * newest-stale-first and knows no `archive_status` filter, so every row —
 * archived included — comes here and the decision drops it. Null when the
 * first page failed: nothing is known about this agent then.
 */
export async function listAgentConversations(
  upstream: AutoArchiveSweepUpstream,
  agentId: string,
  log: (message: string) => void,
): Promise<AutoArchiveConversation[] | null> {
  const rows: AutoArchiveConversation[] = [];
  // The `after` cursor is a position in a list upstream re-sorts on every call:
  // a conversation that gets a message mid-walk moves toward the front and the
  // next page repeats it. Duplicate ids would count twice against the
  // keep-open floor and archive below it, so each row is taken once.
  const seen = new Set<string>();
  let after: string | undefined;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const seenBefore = seen.size;
    let conversations: ConversationListRow[];
    try {
      const response = (await upstream.request({
        type: "conversation_list",
        request_id: `bff-auto-archive-list-${agentId}-${page}-${randomUUID()}`,
        query: { agent_id: agentId, limit: LIST_LIMIT, ...(after ? { after } : {}) },
      })) as { success: boolean; conversations?: ConversationListRow[]; error?: string };
      if (!response.success) {
        log(`Auto-archive: conversation_list refused for ${agentId}: ${response.error}`);
        break;
      }
      conversations = response.conversations ?? [];
    } catch (error) {
      log(`Auto-archive: conversation_list failed for ${agentId}: ${errorMessage(error)}`);
      // A failed first page means nothing is known; a later page failing
      // still leaves the pages already walked worth deciding over.
      return page === 0 ? null : rows;
    }
    for (const row of conversations) {
      if (typeof row?.id === "string" && !seen.has(row.id)) {
        seen.add(row.id);
        rows.push({
          id: row.id,
          archived: row.archived,
          last_message_at: row.last_message_at,
          updated_at: row.updated_at,
          created_at: row.created_at,
        });
      }
    }
    // A page that repeated everything already seen is a stuck cursor, not news;
    // walking it again would only spend the page budget.
    if (conversations.length < LIST_LIMIT || seen.size === seenBefore) return rows;
    after = String(conversations[conversations.length - 1]?.id ?? "");
    if (!after) return rows;
  }
  return rows.length > 0 ? rows : null;
}

/**
 * One sweep over every configured agent: page its list, drop archived and
 * busy rows, apply the rule, and archive each hit with
 * `conversation_update {body:{archived:true}}` — the same verb the Archive
 * menu item uses. The busy set is read when the agent's pass starts; a turn
 * that begins mid-window loses at most a list row one menu click from back.
 */
export async function runAutoArchiveSweep(
  deps: AutoArchiveSweepDeps,
): Promise<AutoArchiveSweepSummary> {
  const summary: AutoArchiveSweepSummary = { swept: 0, archived: 0, perAgent: [] };
  const entries = deps
    .rules()
    .filter(({ rule }) => rule.days !== undefined || rule.keepOpen !== undefined);
  if (entries.length === 0) return summary;
  const now = Date.now();
  for (const { agentId, rule } of entries) {
    if (!deps.upstream.isReady()) break; // the socket fell mid-pass; the next pass finishes the job
    const conversations = await listAgentConversations(deps.upstream, agentId, deps.log);
    if (conversations === null) continue;
    const picks = selectAutoArchiveArchivals(
      conversations,
      rule,
      deps.busyConversationIds(agentId),
      now,
    );
    let archived = 0;
    for (const conversationId of picks) {
      try {
        const response = (await deps.upstream.request({
          type: "conversation_update",
          request_id: `bff-auto-archive-${randomUUID()}`,
          conversation_id: conversationId,
          body: { archived: true },
        })) as { success: boolean; error?: string };
        if (response.success) {
          archived += 1;
          deps.onArchived(conversationId);
        } else {
          deps.log(
            `Auto-archive: ${agentId}/${conversationId} refused: ${response.error ?? "unknown"}`,
          );
        }
      } catch (error) {
        deps.log(`Auto-archive: ${agentId}/${conversationId} failed: ${errorMessage(error)}`);
      }
    }
    summary.swept += 1;
    summary.archived += archived;
    summary.perAgent.push({
      agentId,
      ...(rule.days !== undefined ? { days: rule.days } : {}),
      ...(rule.keepOpen !== undefined ? { keepOpen: rule.keepOpen } : {}),
      archived,
    });
  }
  return summary;
}
