import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

/**
 * The one global **default model** (`GET|PUT /api/providers/default-model`).
 *
 * A new agent starts on it unless another is picked (`web/src/components/AgentEditor.tsx`),
 * and it is the handle a scope falls back to when the model it points at stops being
 * served, so it answers a question nothing else in this app does: an agent whose
 * provider was removed, or whose endpoint stopped serving its model, otherwise
 * keeps pointing at a handle that no longer resolves — including the cron and
 * Telegram turns nobody is looking at. Upstream has a fallback only for a scope
 * that never chose a model at all
 * (`letta-code/src/backend/local/local-model-config.ts:213-243`), so this is ours
 * to hold, and the BFF is the one that knows what is served.
 *
 * One handle for the whole deployment, on purpose: an agent's own model already
 * is that agent's default, and a per-conversation fallback would be a fourth
 * place to answer the same question.
 *
 * Written as `{"handle": "provider/model"}` on the `bff-data` volume, next to the
 * other small operator settings (unset is simply no `handle` key). Validation is
 * the route's job: a stored handle that nothing serves makes every fallback a
 * no-op that looks like a success, so the route refuses it.
 */
export class DefaultModelStore {
  private handle: string | null = null;
  private writeQueue: Promise<void> = Promise.resolve();

  constructor(
    private readonly filePath: string,
    private readonly onWriteError: (error: unknown) => void,
  ) {
    if (!existsSync(filePath)) return;
    try {
      const parsed: unknown = JSON.parse(readFileSync(filePath, "utf8"));
      const handle = (parsed as { handle?: unknown } | null)?.handle;
      if (typeof handle === "string" && handle.includes("/")) this.handle = handle;
    } catch {
      // Unreadable: no default rather than a BFF that will not boot. The next save
      // rewrites the file whole.
    }
  }

  /** The handle in force, or null when none is set. */
  get(): string | null {
    return this.handle;
  }

  /** Stores a handle, or clears it when given null. Returns whether anything changed. */
  set(handle: string | null): boolean {
    if (handle === this.handle) return false;
    this.handle = handle;
    this.persist();
    return true;
  }

  private persist(): void {
    const body = this.handle === null ? "{}\n" : `${JSON.stringify({ handle: this.handle })}\n`;
    this.writeQueue = this.writeQueue.then(
      () =>
        new Promise<void>((resolve) => {
          try {
            mkdirSync(dirname(this.filePath), { recursive: true });
            const tmp = `${this.filePath}.tmp`;
            writeFileSync(tmp, body, { mode: 0o600 });
            renameSync(tmp, this.filePath);
          } catch (error) {
            this.onWriteError(error);
          }
          resolve();
        }),
    );
  }

  /** Resolves once every queued write has settled; never rejects. */
  drain(): Promise<void> {
    return this.writeQueue;
  }
}
