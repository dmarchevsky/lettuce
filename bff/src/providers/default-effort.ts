import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

/**
 * The one global **default thinking effort** (`GET|PUT /api/providers/default-effort`):
 * the level a model starts on when it is set and none carries over
 * (`starting-level.ts` is the rule that reads it).
 *
 * Its own file rather than a key beside the default model: that one is a fallback for a
 * model that is gone, this is a starting value for a model that is set, and a shared
 * record would suggest they are one setting. Changing it rewrites no stored level.
 *
 * Written as `{"effort": "medium"}` on the `bff-data` volume.
 */

/** `model` is "whatever the provider publishes" (`published-effort.ts`); the rest are levels. */
export const DEFAULT_EFFORTS = ["model", "none", "low", "medium", "high"] as const;
export type DefaultEffort = (typeof DEFAULT_EFFORTS)[number];

/** In force until something is saved: predictable across models, unlike `model`. */
const SHIPPED: DefaultEffort = "medium";

export function isDefaultEffort(value: unknown): value is DefaultEffort {
  return (DEFAULT_EFFORTS as readonly unknown[]).includes(value);
}

export class DefaultEffortStore {
  private effort: DefaultEffort = SHIPPED;
  private writeQueue: Promise<void> = Promise.resolve();

  constructor(
    private readonly filePath: string,
    private readonly onWriteError: (error: unknown) => void,
  ) {
    if (!existsSync(filePath)) return;
    try {
      const parsed: unknown = JSON.parse(readFileSync(filePath, "utf8"));
      const effort = (parsed as { effort?: unknown } | null)?.effort;
      if (isDefaultEffort(effort)) this.effort = effort;
    } catch {
      // Unreadable: the shipped value rather than a BFF that will not boot. The next
      // save rewrites the file whole.
    }
  }

  get(): DefaultEffort {
    return this.effort;
  }

  set(effort: DefaultEffort): void {
    if (effort === this.effort) return;
    this.effort = effort;
    const body = `${JSON.stringify({ effort })}\n`;
    this.writeQueue = this.writeQueue.then(() => {
      try {
        mkdirSync(dirname(this.filePath), { recursive: true });
        const tmp = `${this.filePath}.tmp`;
        writeFileSync(tmp, body, { mode: 0o600 });
        renameSync(tmp, this.filePath);
      } catch (error) {
        this.onWriteError(error);
      }
    });
  }

  /** Resolves once every queued write has settled; never rejects. */
  drain(): Promise<void> {
    return this.writeQueue;
  }
}
