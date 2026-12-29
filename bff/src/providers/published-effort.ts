import { errorMessage } from "../errors.ts";
import { isKnownEffort } from "./starting-level.ts";

/**
 * The thinking effort a provider publishes as each model's own default, for the
 * **Model's default** choice (`default-effort.ts`).
 *
 * OpenRouter is the only source: its model list carries `reasoning.default_effort` and
 * `reasoning.default_enabled`, which letta-code's catalog drops. The request carries no
 * key and nothing about this deployment, and is made only while that choice is in force
 * and an OpenRouter connection is live. Anything unexpected reads as "nothing
 * published", which the starting rule answers with Medium.
 */

export const PUBLISHING_PREFIX = "openrouter";
const DEFAULT_BASE_URL = "https://openrouter.ai/api/v1";
const TIMEOUT_MS = 5_000;

/** One model's `reasoning` record as a level, or null when it publishes none. */
export function publishedEffort(reasoning: unknown): string | null {
  if (!reasoning || typeof reasoning !== "object") return null;
  const record = reasoning as { default_enabled?: unknown; default_effort?: unknown };
  // Off by default outranks the effort beside it, which is what to preselect once
  // someone turns thinking on. An absent `default_enabled` claims nothing either way.
  if (record.default_enabled === false) return "none";
  return isKnownEffort(record.default_effort) ? record.default_effort : null;
}

export interface PublishedEffortsDeps {
  /** Is **Model's default** the choice in force? Nothing is requested otherwise. */
  wanted(): boolean;
  /** Is an OpenRouter connection live, and on which base URL (undefined = its own)? */
  connection(): { live: boolean; baseUrl?: string };
  fetch?: (url: string, init: { signal: AbortSignal }) => Promise<Response>;
  log?: (message: string) => void;
}

export class PublishedEfforts {
  private byModel = new Map<string, string>();
  /** The list last read whole, so `ensure` knows there is nothing to do. */
  private loadedFrom: string | null = null;
  private inflight: Promise<void> | null = null;

  constructor(private readonly deps: PublishedEffortsDeps) {}

  /** What is published for `openrouter/<model>`; null for every other prefix. */
  get(handle: string): string | null {
    if (!handle.startsWith(`${PUBLISHING_PREFIX}/`)) return null;
    return this.byModel.get(handle.slice(PUBLISHING_PREFIX.length + 1)) ?? null;
  }

  /** Read the list unless this connection's was already read. */
  ensure(): Promise<void> {
    const source = this.source();
    return source === null || source === this.loadedFrom ? Promise.resolve() : this.refresh();
  }

  /** Read the list again. Never rejects: a failure is one log line and nothing published. */
  refresh(): Promise<void> {
    const source = this.source();
    if (source === null) return Promise.resolve();
    this.inflight ??= this.read(source).finally(() => {
      this.inflight = null;
    });
    return this.inflight;
  }

  private source(): string | null {
    if (!this.deps.wanted()) return null;
    const { live, baseUrl } = this.deps.connection();
    return live ? `${(baseUrl || DEFAULT_BASE_URL).replace(/\/+$/, "")}/models` : null;
  }

  private async read(source: string): Promise<void> {
    try {
      const request = this.deps.fetch ?? fetch;
      const response = await request(source, { signal: AbortSignal.timeout(TIMEOUT_MS) });
      if (!response.ok) throw new Error(`it answered ${response.status}`);
      const models = ((await response.json()) as { data?: unknown } | null)?.data;
      if (!Array.isArray(models)) throw new Error("its answer is not a model list");
      const next = new Map<string, string>();
      for (const model of models as ({ id?: unknown; reasoning?: unknown } | null)[]) {
        const effort = publishedEffort(model?.reasoning);
        if (typeof model?.id === "string" && effort) next.set(model.id, effort);
      }
      this.byModel = next;
      this.loadedFrom = source;
    } catch (error) {
      this.byModel = new Map();
      this.loadedFrom = null;
      this.deps.log?.(
        `Default thinking effort: could not read what OpenRouter publishes, so its models start on Medium (${errorMessage(error)})`,
      );
    }
  }
}
