/**
 * The context window a local server actually serves, read from the server itself.
 *
 * A llama.cpp endpoint carries two windows per loaded model in its own native API:
 * `meta.n_ctx` (the runtime slot size each request actually gets) and
 * `meta.n_ctx_train` (the model's training window). Only one of them reaches the
 * app-server's model list — upstream's #6432, letta-code 0.34.117, makes it the
 * served one — and the other is nowhere on the protocol. So the honest "served vs
 * train" answer cannot come from the mirrored model list at all: it has to be read
 * at the endpoint, with the same calls upstream's `pi-llama-cpp-provider.ts` makes
 * (`/models` metadata, with the older `/props` shape as the fallback).
 *
 * This is a display fact, not stored configuration: it is read on demand through a
 * short-TTL cache and never written down. The compaction maths keeps its one writer
 * (`session/context-size.ts`); nothing here feeds it.
 */

export interface ServedContextWindow {
  /** Runtime `n_ctx` in tokens — what one request actually gets. */
  served?: number;
  /** `n_ctx_train` in tokens — the model's training window, when reported. */
  train?: number;
}

/** How long a good answer is trusted, and a known-bad endpoint is left alone. */
const SUCCESS_TTL_MS = 60_000;
const FAILURE_TTL_MS = 30_000;
const PROBE_TIMEOUT_MS = 5_000;

/** The same derivation upstream makes: the native server sits one `/v1` up. */
export function nativeBaseUrl(baseUrl: string): string {
  const trimmed = baseUrl.trim().replace(/\/+$/, "");
  return trimmed.endsWith("/v1") ? trimmed.slice(0, -"/v1".length) : trimmed;
}

/**
 * The endpoint types whose native API answers the served-vs-train question:
 * llama.cpp's `/models` metadata, and a plain OpenAI-compatible endpoint whose
 * base is its own llama.cpp. Ollama and LM Studio carry the distinction on other
 * schemas and are deliberately not asked yet — probing them could only ever
 * answer "unknown", from the outside.
 */
export function isProbeable(typeId: string): boolean {
  return typeId === "llama-cpp" || typeId === "openai-compatible";
}

/**
 * The model records of a native `/models` answer. Current servers answer `data`
 * with `id`s; the older shape is `models` with `name`s — upstream reads both
 * (letta-code `pi-llama-cpp-provider.ts`), so neither may be called silence.
 */
function nativeModelRecords(payload: unknown): { id: string; raw: Record<string, unknown> }[] {
  const record = payload as { data?: unknown; models?: unknown } | null;
  const list = Array.isArray(record?.data) ? record?.data : record?.models;
  if (!Array.isArray(list)) return [];
  const out: { id: string; raw: Record<string, unknown> }[] = [];
  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const raw = item as Record<string, unknown>;
    const id = raw.id ?? raw.name;
    if (typeof id === "string" && id) out.push({ id, raw });
  }
  return out;
}

/** What the endpoint reports per model; empty when it reports nothing. */
export function parseNativeModels(payload: unknown): Map<string, ServedContextWindow> {
  const windows = new Map<string, ServedContextWindow>();
  for (const { id, raw } of nativeModelRecords(payload)) {
    const meta = raw.meta;
    if (!meta || typeof meta !== "object") continue;
    const served = positiveInt((meta as { n_ctx?: unknown }).n_ctx);
    const train = positiveInt((meta as { n_ctx_train?: unknown }).n_ctx_train);
    if (served === null && train === null) continue;
    const window: ServedContextWindow = {};
    if (served !== null) window.served = served;
    if (train !== null) window.train = train;
    windows.set(id, window);
  }
  return windows;
}

/** The pre-metadata llama.cpp shape: one model's `default_generation_settings.n_ctx`. */
export function parseNativeProps(payload: unknown): number | null {
  const settings = (payload as { default_generation_settings?: unknown } | null)
    ?.default_generation_settings;
  if (!settings || typeof settings !== "object") return null;
  return positiveInt((settings as { n_ctx?: unknown }).n_ctx);
}

function positiveInt(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? Math.round(value)
    : null;
}

export interface ServedContextDeps {
  fetch?: (url: string, init?: { signal?: AbortSignal }) => Promise<Response>;
  now?: () => number;
}

interface CacheRow {
  at: number;
  windows: Map<string, ServedContextWindow>;
}

export class ServedContextCache {
  private readonly fetchImpl: NonNullable<ServedContextDeps["fetch"]>;
  private readonly now: () => number;
  private readonly cache = new Map<string, CacheRow>();
  /** One probe per base URL at a time; a pane that asks twice shares it. */
  private readonly inflight = new Map<string, Promise<CacheRow>>();

  constructor(deps: ServedContextDeps = {}) {
    this.fetchImpl = deps.fetch ?? ((url, init) => fetch(url, init));
    this.now = deps.now ?? (() => Date.now());
  }

  /** Every window this endpoint reported for its loaded models; empty when unknown. */
  async windowsForBase(baseUrl: string): Promise<Map<string, ServedContextWindow>> {
    const native = nativeBaseUrl(baseUrl);
    const row = this.cache.get(native);
    if (row && this.now() - row.at < (row.windows.size > 0 ? SUCCESS_TTL_MS : FAILURE_TTL_MS)) {
      return row.windows;
    }
    const running = this.inflight.get(native);
    if (running) {
      const shared = await running;
      return shared.windows;
    }
    const probe = this.probe(native).finally(() => this.inflight.delete(native));
    this.inflight.set(native, probe);
    const done = await probe;
    return done.windows;
  }

  /** "Refresh models" re-reads the server, so a reloaded `n_ctx` shows at once. */
  clear(): void {
    this.cache.clear();
  }

  private async probe(native: string): Promise<CacheRow> {
    const row: CacheRow = { at: this.now(), windows: new Map() };
    try {
      const list = await this.fetchJson(`${native}/models`);
      row.windows = parseNativeModels(list);
      if (row.windows.size === 0) {
        // The older server shape answers one model at a time. One round trip per
        // listed model is enough: this is a display fact, and a server that answers
        // neither shape is unknown, not an error.
        for (const { id } of nativeModelRecords(list).slice(0, 8)) {
          const props = await this.fetchJson(`${native}/props?model=${encodeURIComponent(id)}`);
          const served = parseNativeProps(props);
          if (served !== null) row.windows.set(id, { served });
        }
      }
    } catch {
      // Unreachable or unparseable: cached as unknown for the shorter TTL.
    }
    this.cache.set(native, row);
    return row;
  }

  private async fetchJson(url: string): Promise<unknown> {
    const response = await this.fetchImpl(url, {
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return response.json();
  }
}
