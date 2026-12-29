import type { ModState } from "./model-caps.ts";

/**
 * Settings → Providers & models: the providers the operator added.
 *
 * Each is a named endpoint with a handle prefix of its own, registered by the BFF
 * (`bff/src/providers/registry.ts`). The name is the identity — `llama 3b`
 * becomes `llama-3b/<model>` — so two providers may share a type but never a
 * name. A key is write-only: it is sent on save and never read back, so an edit
 * that leaves the field blank keeps the stored one.
 */

export interface ProviderType {
  id: string;
  label: string;
  scope: "local" | "cloud";
  /** The pi-ai api the endpoint speaks; shown so a type is more than a name. */
  api: string;
  /** Prefilled base URL, still editable. */
  baseUrl: string;
  keyOptional: boolean;
  /**
   * Set when the app-server's own connection serves this type: its catalog names
   * models `vendor/model`, which a provider you name cannot register. A save
   * connects it, one per type, with this id as its handle prefix.
   */
  connection?: string;
  /** What a base URL other than `baseUrl` costs; see `customEndpointNote`. */
  endpointNote?: string;
}

export interface Provider {
  prefix: string;
  name: string;
  /** Catalog type id; empty for a provider declared model-by-model. */
  type: string;
  api: string;
  scope: "local" | "cloud";
  baseUrl: string;
  models: string[];
  /**
   * Ids kept on the provider but unticked, so the edit sheet can re-list them without
   * probing again. Not offered to an agent, and not in `models`.
   */
  heldBack: string[];
  hasKey: boolean;
  /** Stored custom-header names. Values are write-only, like the key. */
  headerNames: string[];
  /** Why it serves nothing (or less than it lists), when it does. */
  problem?: string;
  /** The problem is ids holding "/", which no edit of a named provider can register. */
  unregistrable?: boolean;
}

export interface ProviderDraft {
  name: string;
  type: string;
  baseUrl: string;
  apiKey: string;
  models: string[];
  /** The complete held-back set: what the form shows unticked. Absent keeps nothing. */
  heldBack?: string[];
  /**
   * The complete header set, sent only when the form touched headers at all
   * (`undefined` keeps the stored set, like a blank key keeps the stored one).
   */
  headers?: Record<string, string>;
  /** Re-connect a live connection (its row's Edit) instead of refusing it. */
  update?: boolean;
  /** The stored provider an Edit saves over. */
  prefix?: string;
}

/** A live connection the app-server holds, as `GET /api/providers` reports it. */
export interface ConnectionModels {
  /** The picks; null when none are stored and everything served is shown. */
  selected: string[] | null;
  /** Everything it serves, untrimmed by the picks. */
  served: string[];
}

async function ok(response: Response): Promise<Response> {
  if (!response.ok) throw new Error((await response.text()) || `HTTP ${response.status}`);
  return response;
}

export async function fetchProviders(): Promise<{
  types: ProviderType[];
  providers: Provider[];
  connections: Record<string, ConnectionModels>;
  defaultEffort: DefaultEffort;
  defaultModel: string | null;
  /** Whether one of the operator's providers publishes that handle. */
  defaultModelPublished: boolean;
  /** Whether anything serves that handle right now. */
  defaultModelServed: boolean;
}> {
  const body = (await (await ok(await fetch("/api/providers"))).json()) as Partial<{
    types: ProviderType[];
    providers: Provider[];
    connections: Record<string, ConnectionModels>;
    defaultEffort: DefaultEffort;
    defaultModel: string | null;
    defaultModelPublished: boolean;
    defaultModelServed: boolean;
  }>;
  return {
    types: body.types ?? [],
    // `heldBack` defaulted here rather than at every reader: a list the sheet is holding
    // unticked is never a decision the caller should have to re-derive from absence.
    providers: (body.providers ?? []).map((provider) => ({
      ...provider,
      heldBack: provider.heldBack ?? [],
    })),
    connections: body.connections ?? {},
    defaultEffort: body.defaultEffort ?? "medium",
    defaultModel: body.defaultModel ?? null,
    defaultModelPublished: body.defaultModelPublished ?? true,
    defaultModelServed: body.defaultModelServed ?? true,
  };
}

/**
 * The level a model starts on when it is set and none carries over. The BFF owns the
 * list (`bff/src/providers/default-effort.ts`); `model` follows what the provider
 * publishes.
 */
export type DefaultEffort = "model" | "none" | "low" | "medium" | "high";

export async function saveDefaultEffort(effort: DefaultEffort): Promise<void> {
  await ok(
    await fetch("/api/providers/default-effort", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ effort }),
    }),
  );
}

/** Which of a connection's served models the browsers are shown. */
export async function saveConnectionModels(prefix: string, models: string[]): Promise<void> {
  await ok(
    await fetch("/api/providers/connection-models", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ prefix, models }),
    }),
  );
}

/** A save's answer; `loadError` is the app-server refusing what was stored. */
export interface SaveResult {
  provider: Provider;
  mod: ModState;
  /** Scopes an untick moved onto the default model; absent when the save listed nothing out. */
  moved?: number;
  loadError?: string;
}

export async function saveProvider(draft: ProviderDraft): Promise<SaveResult> {
  const response = await ok(
    await fetch("/api/providers", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(draft),
    }),
  );
  return (await response.json()) as SaveResult;
}

export async function removeProvider(prefix: string): Promise<{ removed: boolean; mod: ModState }> {
  const response = await ok(
    await fetch(`/api/providers?prefix=${encodeURIComponent(prefix)}`, { method: "DELETE" }),
  );
  return (await response.json()) as { removed: boolean; mod: ModState };
}

/**
 * What an endpoint says it serves. The key goes in the body, never the URL, and
 * `prefix` lets the BFF use a stored key when the field was left blank — the
 * same fallback applies to the stored headers, joined by whatever rows the
 * form carries.
 */
export async function probeModels(input: {
  api: string;
  baseUrl: string;
  apiKey: string;
  type: string;
  prefix?: string;
  headers?: Record<string, string>;
}): Promise<ProbeResult> {
  const response = await ok(
    await fetch("/api/providers/models", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    }),
  );
  const body = (await response.json()) as Partial<ProbeResult>;
  return { models: body.models ?? [], skipped: body.skipped ?? [] };
}

/** What a Test answered: the ids a provider can publish, and those it cannot. */
export interface ProbeResult {
  models: string[];
  skipped: string[];
}

/** The Test toast. A connection serves its own catalog, so its probe proves the key at most. */
export function probeToast(found: ProbeResult, connection: boolean, keyed: boolean): string {
  // A host's /models can be public (OpenRouter's is), so a probe without a key
  // proves the host answers and nothing about a key.
  if (connection) return keyed ? "reachable — key accepted" : "reachable";
  const count = found.models.length;
  const head = `reachable — ${count} ${count === 1 ? "model" : "models"}`;
  return found.skipped.length > 0 ? `${head}, ${found.skipped.length} skipped` : head;
}

/**
 * The picker's ticks for a connection the app-server holds. Its served list is
 * the catalog bundled with letta-code, a snapshot from that release; `live` is
 * what the host lists today (`probeModels`), or null when that probe failed.
 *
 * Nothing stored: tick what is served and still listed, so a model delisted since
 * the release starts unticked. Something stored: keep it as picked, and only mark
 * the picks the host no longer lists — a later delisting never silently changes a
 * selection. `notInCatalog` counts live models this connection cannot serve.
 */
export function connectionPicks(input: {
  served: readonly string[];
  live: readonly string[] | null;
  stored: readonly string[] | null;
}): { selected: string[]; notListed: string[]; notInCatalog: number } {
  const live = input.live ? new Set(input.live) : null;
  const served = new Set(input.served);
  const selected = input.stored
    ? [...input.stored]
    : input.served.filter((id) => !live || live.has(id));
  return {
    selected,
    notListed: live && input.stored ? selected.filter((id) => served.has(id) && !live.has(id)) : [],
    notInCatalog: input.live ? input.live.filter((id) => !served.has(id)).length : 0,
  };
}

/** The type's note when `url` is a custom endpoint, not blank or its own default. */
export function customEndpointNote(type: ProviderType, url: string): string | null {
  const trimmed = (value: string) => value.trim().replace(/\/+$/, "");
  const typed = trimmed(url);
  if (!type.endpointNote || !typed || typed === trimmed(type.baseUrl)) return null;
  return type.endpointNote;
}

/**
 * "Refresh models": what one provider's endpoint said, and what the BFF did about
 * it (`bff/src/providers/reconcile.ts`). `unreachable` is what the endpoint (or the
 * network) answered — the provider keeps its list whole in that case, and the
 * operator has to be able to tell that apart from "nothing new".
 */
export interface ReconciledProvider {
  prefix: string;
  name: string;
  added: string[];
  removed: string[];
  unreachable?: string;
}

export interface RefreshResult {
  providers: ReconciledProvider[];
  /** How many agents the default model took off a model that went away. */
  moved: number;
  /** The providers mod's state after the pass ("unchanged" when nothing moved). */
  mod: string;
}

/** Ask every provider's endpoint what it serves now, and let the BFF reconcile. */
export async function refreshProviderModels(): Promise<RefreshResult> {
  const response = await ok(await fetch("/api/providers/refresh", { method: "POST" }));
  const body = (await response.json()) as Partial<RefreshResult>;
  return { providers: body.providers ?? [], moved: body.moved ?? 0, mod: body.mod ?? "failed" };
}

/**
 * The refresh's answer in one line, because the whole point of the verb is to be
 * told something (`look` step: one line per provider, in words). Kept pure so the
 * sentence the operator reads is the sentence a test asserts.
 */
export function refreshReport(result: RefreshResult): string {
  const said = result.providers.map(describeProvider).filter((line) => line !== "");
  const parts = [
    said.length > 0 ? said.join(" · ") : "No provider of ours has an endpoint to ask.",
  ];
  if (result.moved > 0) {
    parts.push(
      `${result.moved} ${result.moved === 1 ? "agent" : "agents"} moved to the default model`,
    );
  }
  return parts.join(" — ");
}

function describeProvider(provider: ReconciledProvider): string {
  if (provider.unreachable) {
    return `${provider.name}: its endpoint did not answer (${clip(provider.unreachable)})`;
  }
  const bits: string[] = [];
  if (provider.added.length > 0) {
    bits.push(
      `${provider.added.length} new ${provider.added.length === 1 ? "model" : "models"} published`,
    );
  }
  if (provider.removed.length > 0) {
    bits.push(`${provider.removed.length} no longer served (${provider.removed.join(", ")})`);
  }
  return `${provider.name}: ${bits.length > 0 ? bits.join(", ") : "nothing new"}`;
}

/** An endpoint's own error text is for reading, not for filling the pane with. */
function clip(text: string): string {
  return text.length > 120 ? `${text.slice(0, 117)}…` : text;
}

/** The fallback handle, as the pane shows it (null is "none set"). */
export async function setDefaultModel(
  handle: string | null,
): Promise<{ default: string | null; moved: number; published: boolean; served: boolean }> {
  const response = await ok(
    await fetch("/api/providers/default-model", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ handle }),
    }),
  );
  const body = (await response.json()) as Partial<{
    default: string | null;
    moved: number;
    published: boolean;
    served: boolean;
  }>;
  return {
    default: body.default ?? null,
    moved: body.moved ?? 0,
    published: body.published ?? true,
    served: body.served ?? true,
  };
}

/**
 * One handle's standing, from the side that can actually say: the browser is shown
 * the served list *minus* what a connection's picks left out, so an absent handle
 * on the page may be gone or merely unticked. `default` comes back with it, because
 * the sheet that asks has nowhere else to learn what it can move to.
 */
export interface ModelStatus {
  served: boolean;
  hidden: boolean;
  default: string | null;
  defaultServed: boolean;
}

/**
 * Which of these handles an endpoint answers now — or a connection deliberately left
 * out of its picks, which answers too. One request for the whole list: the sheet that
 * asks has a list of rows to judge before it can offer any of them.
 */
export async function fetchServedHandles(handles: string[]): Promise<Set<string>> {
  if (handles.length === 0) return new Set();
  const params = new URLSearchParams();
  for (const handle of handles) params.append("handle", handle);
  const body = (await (
    await ok(await fetch(`/api/providers/model-served?${params.toString()}`))
  ).json()) as { served?: string[] };
  return new Set(body.served ?? []);
}

/**
 * What the endpoints themselves report as each model's context window — the served
 * runtime window and, when it differs, the training window
 * (`bff/src/providers/served-context.ts`). A handle the endpoint cannot answer for
 * gets no entry; that is "unknown", not an error, and the row keeps its plain number.
 */
export interface ServedWindow {
  /** Tokens the server actually gives one request (`n_ctx`). */
  served?: number;
  /** Tokens the model was trained on (`n_ctx_train`), when reported. */
  train?: number;
}

export async function fetchServedContext(handles: string[]): Promise<Record<string, ServedWindow>> {
  if (handles.length === 0) return {};
  const params = new URLSearchParams();
  for (const handle of handles) params.append("handle", handle);
  const body = (await (
    await ok(await fetch(`/api/providers/served-context?${params.toString()}`))
  ).json()) as { entries?: Record<string, ServedWindow> };
  return body.entries ?? {};
}

export async function fetchModelStatus(handle: string): Promise<ModelStatus> {
  const body = (await (
    await ok(await fetch(`/api/providers/model-status?handle=${encodeURIComponent(handle)}`))
  ).json()) as Partial<ModelStatus>;
  return {
    served: body.served ?? false,
    hidden: body.hidden ?? false,
    default: body.default ?? null,
    defaultServed: body.defaultServed ?? false,
  };
}
