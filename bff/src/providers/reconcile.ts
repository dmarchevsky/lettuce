import { errorMessage } from "../errors.ts";
import { partitionModelIds, probeProviderModels, providerType } from "./registry.ts";
import type { EndpointInfo, ModelCapsStore } from "./store.ts";

/**
 * Re-reading every provider's endpoint, and making what we publish match it.
 *
 * Why this exists at all: for a provider this app added, **the providers mod we
 * render is the app-server's model list for that prefix**, and a mod registration
 * is static (`bff/src/providers/vision.ts:355-380` emits `models:` and never
 * `listModels`, and upstream builds the provider from exactly that —
 * `letta-code/src/backend/dev/pi-mod-provider.ts:83-97`). So a forced
 * `list_models` can never add or drop one: the only way a model added to llama.cpp
 * reaches the pickers is for the BFF to ask the endpoint and rewrite the list.
 *
 * The rule the whole feature runs on: **the endpoint decides which ids exist.** For
 * a provider this app added, what it serves is what is published — which is also
 * what makes a model added to llama.cpp appear without anyone editing the provider,
 * and it means an id left unticked in the provider's form is not remembered past the
 * next refresh (the operator chose that trade: a model that exists and is silent is
 * worse than one that comes back after being unticked). A connection the app-server
 * holds is different, and is not touched here at all: its picks are its own list
 * (`providers/store.ts`'s hidden models), and their existence is upstream's to know.
 *
 * So, per provider we own:
 *
 * - an id the endpoint serves that was never stored becomes published (that is what
 *   "the endpoint gained a model" means here);
 * - an id stored and no longer served is retired, **with its capability
 *   declaration** — a declaration re-publishes the handle it describes
 *   (`bff/src/providers/vision.ts:290-298`), so retiring without it un-retires;
 * - an id stored and still served is left exactly as it is.
 *
 * A provider whose endpoint does not answer keeps its list whole: "I could not
 * reach it" is not evidence that its models are gone, and emptying a working
 * provider because an endpoint was restarting is the worse bug by far. (A probe
 * that reaches an endpoint listing *nothing* is already an error upstream in
 * `probeProviderModels`, so an empty answer cannot be mistaken for success here.)
 */

/** What one provider's endpoint said, as the answer the UI reports. */
export interface ReconciledProvider {
  prefix: string;
  name: string;
  /** Ids newly published by this pass. */
  added: string[];
  /** Ids retired by this pass because the endpoint no longer serves them. */
  removed: string[];
  /** What the endpoint (or the network) said, when it did not answer. */
  unreachable?: string;
}

export interface ReconcileDeps {
  modelCaps: ModelCapsStore;
  /**
   * The probe, injectable so a test can make an endpoint appear, change and go
   * silent. Defaults to the same probe the provider form's **Fetch models** uses,
   * which is the point: a refresh and a fetch cannot disagree about an endpoint.
   */
  probe?: (input: {
    api: string;
    baseUrl: string;
    apiKey: string;
    headers?: Record<string, string>;
  }) => Promise<string[]>;
  log?: (message: string) => void;
}

/**
 * Is this endpoint ours to reconcile? A stored group whose catalog type is served
 * by the app-server's own connection (a provider saved before its type became a
 * connection) is not: its models are named `vendor/model`, which a named provider
 * cannot register, and its live list is the app-server's business.
 */
function oursToReconcile(info: EndpointInfo): boolean {
  if (!info.baseUrl) return false;
  return providerType(info.type)?.connection === undefined;
}

/**
 * One pass over every provider this app owns. Everything is written through the
 * store, so the caller re-renders the mod once for the whole pass.
 */
export async function reconcileProviders(deps: ReconcileDeps): Promise<ReconciledProvider[]> {
  const probe = deps.probe ?? probeProviderModels;
  const results: ReconciledProvider[] = [];

  for (const [prefix, info] of Object.entries(deps.modelCaps.endpoints())) {
    const name = info.name ?? prefix;
    if (!oursToReconcile(info)) continue;

    let reported: string[];
    try {
      reported = await probe({
        api: info.api ?? "openai-completions",
        baseUrl: info.baseUrl as string,
        apiKey: info.apiKey ?? "",
        ...(info.headers ? { headers: info.headers } : {}),
      });
    } catch (error) {
      const message = errorMessage(error);
      deps.log?.(`Providers: ${prefix} did not answer (${message}) — its list is unchanged`);
      results.push({ prefix, name, added: [], removed: [], unreachable: message });
      continue;
    }

    // Read the group again after the probe: a probe can take fifteen seconds, and a
    // save that landed in one of them must not be overwritten by what was read
    // before it. The diff is against what is stored *now*. And a provider removed in
    // that window is not written back into existence: it is reported as gone.
    const current = deps.modelCaps.endpoint(prefix);
    if (current === undefined) {
      deps.log?.(
        `Providers: ${prefix} was removed while its endpoint was being asked — nothing written`,
      );
      continue;
    }
    const stored = current.models ?? [];
    if (reported.length === 0 && stored.length > 0) {
      // An endpoint that lists nothing is not evidence that its models are gone —
      // the real probe refuses that answer for the same reason (`registry.ts`).
      const message = "the endpoint listed no models";
      deps.log?.(`Providers: ${prefix} listed nothing — its list is unchanged`);
      results.push({ prefix, name, added: [], removed: [], unreachable: message });
      continue;
    }
    const served = new Set(reported);
    const registrable = partitionModelIds(reported).models;
    // Held back on purpose in the edit sheet: the endpoint serving it is not the
    // operator asking for it back, so a refresh publishes it no more than it would
    // a model the provider never saw.
    const heldBack = new Set(current.heldBack ?? []);
    const added = registrable.filter((id) => !stored.includes(id) && !heldBack.has(id));
    const removed = stored.filter((id) => !served.has(id));
    // A held-back id the endpoint no longer serves is gone, not merely un-offered: the
    // endpoint is the existence check for this provider, so the memory of it goes too.
    // Anything still served keeps its untick.
    const stillHeld = [...heldBack].filter((id) => served.has(id));
    if (added.length === 0 && removed.length === 0 && stillHeld.length === heldBack.size) {
      results.push({ prefix, name, added: [], removed: [] });
      continue;
    }

    // Drop each retired declaration first (that is what actually removes it from
    // the render), then write the whole group back with the fields it has now —
    // `removeModel` deletes the group when its last model goes, and a provider that
    // loses its last model keeps existing with none rather than vanishing.
    for (const id of removed) {
      deps.modelCaps.removeModel(`${prefix}/${id}`);
    }
    const kept = stored.filter((id) => !removed.includes(id));
    const still = deps.modelCaps.endpoint(prefix) ?? current;
    deps.modelCaps.setEndpoint(prefix, {
      ...(still.baseUrl ? { baseUrl: still.baseUrl } : {}),
      ...(still.name ? { name: still.name } : {}),
      ...(still.type ? { type: still.type } : {}),
      ...(still.api ? { api: still.api } : {}),
      ...(still.scope ? { scope: still.scope } : {}),
      ...(still.apiKey ? { apiKey: still.apiKey } : {}),
      ...(still.headers !== undefined ? { headers: still.headers } : {}),
      models: [...kept, ...added],
      // Written on every pass, because retiring the last model deletes the group and
      // this write re-creates it: without this the provider would come back having
      // forgotten every model the operator had left out.
      heldBack: stillHeld,
    });
    deps.log?.(
      `Providers: ${prefix} published ${added.length > 0 ? added.join(", ") : "nothing new"}` +
        (removed.length > 0 ? `, retired ${removed.join(", ")}` : ""),
    );
    results.push({ prefix, name, added, removed });
  }

  return results;
}

/** Did the pass change anything the mod has to be re-rendered for? */
export function reconcileChanged(results: readonly ReconciledProvider[]): boolean {
  return results.some((result) => result.added.length > 0 || result.removed.length > 0);
}
