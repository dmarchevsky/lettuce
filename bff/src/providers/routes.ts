/**
 * Settings → Providers & models: what the operator added as a provider, and what
 * they declared about a model behind an endpoint that reports no capabilities of
 * its own (vision, reasoning, the real context window).
 *
 * Both live in one store and both drive the providers mod, which is the capability
 * truth for every prefix it registers — so a save here re-renders and reloads it,
 * and a declared window retunes every agent on that model (`session/context-size.ts`).
 * Keys stored here are write-only: no route echoes them.
 *
 * `index.ts` registers these where they sat, and its `requireSession` middleware
 * already gates `/api/*`.
 */

import type { Context, Hono } from "hono";
import { SignInNeededError } from "../chatgpt/login.ts";
import type { ChatGptProviderSync } from "../chatgpt/provider-sync.ts";
import { CHATGPT_READ_ONLY } from "../chatgpt/routes.ts";
import { errorMessage } from "../errors.ts";
import type { RouteEnv } from "../route-env.ts";
import type { ContextSizer } from "../session/context-size.ts";
import type { DefaultModelStore } from "./default-model.ts";
import type { FallbackMove } from "./fallback.ts";
import { isHandleServed } from "./fallback.ts";
import { type ReconciledProvider, reconcileChanged } from "./reconcile.ts";
import {
  CONNECTION_TYPES,
  connectionPrefix,
  type ParsedProvider,
  PROVIDER_TYPES,
  ProviderError,
  parseHeaderMap,
  parseProviderBody,
  partitionModelIds,
  probeProviderModels,
  providerType,
  slugifyName,
} from "./registry.ts";
import {
  isProbeable,
  nativeBaseUrl,
  type ServedContextCache,
  type ServedContextWindow,
} from "./served-context.ts";
import type { ProviderSight } from "./sight.ts";
import { ModelCapsError, type ModelCapsStore, parseModelCapsBody, splitHandle } from "./store.ts";
import { modModelIdProblem, providerLoadErrors } from "./vision.ts";

export interface ProviderRouteDeps {
  /** A save writes the providers mod, which goes over the connection. */
  isReady: () => boolean;
  modelCaps: ModelCapsStore;
  providerSight: ProviderSight;
  contextSizer: ContextSizer;
  resyncMods: (
    reason: string,
    options: { refreshCatalog: boolean; refreshProviders?: boolean },
  ) => Promise<unknown>;
  /** `connect_provider` on the local target; throws with what upstream said. */
  connect: (providerId: string, fields: { apiKey: string; baseUrl?: string }) => Promise<void>;
  /** `disconnect_provider` on the local target; throws with what upstream said. */
  disconnect: (providerId: string) => Promise<void>;
  /** The ChatGPT plan's connection, made from the BFF's own login. */
  chatGpt: Pick<ChatGptProviderSync, "isOn" | "enable" | "disable"> & {
    /** Somebody signs in here, so a session proves a person asked (`chatGptWritable`). */
    writable: boolean;
  };
  /** letta-code's mod diagnostics report (`MOD_DIAGNOSTICS_PATH`), or null. */
  readDiagnostics: () => Promise<string | null>;
  /** The fallback handle (`providers/default-model.ts`). */
  defaults: DefaultModelStore;
  /**
   * Moves scopes off models that stopped existing (`providers/fallback.ts`). Only
   * `heal` is asked of it here, so the route is not tied to the class behind it.
   */
  fallback: { heal(reason: string): Promise<FallbackMove[]> };
  /** One pass over every provider's endpoint (`providers/reconcile.ts`). */
  reconcile: () => Promise<ReconciledProvider[]>;
  /** The served-vs-train window probe (`providers/served-context.ts`). */
  servedContext: ServedContextCache;
}

/**
 * Why a provider of ours serves nothing (or less than it lists), or undefined.
 * Ids holding "/" come first: a provider saved before the shared id rule has
 * them, the render leaves them out, and no load error names them.
 * `unregistrable` says the message came from those ids — the one problem whose
 * fix, for a connection type, is Remove and not Edit.
 */
function providerProblem(
  info: { type?: string; models?: string[] },
  loadError: string | undefined,
): { message: string; unregistrable: boolean } | undefined {
  const unregistrable = (info.models ?? []).filter((id) => modModelIdProblem(id) !== null);
  if (unregistrable.length > 0) {
    const count = unregistrable.length;
    const type = providerType(info.type);
    const what = `${count} ${count === 1 ? "model holds" : "models hold"} a "/", which a named provider cannot register`;
    const message = type?.connection
      ? `${what} — remove it and add ${type.label} again, which the app-server's own connection serves.`
      : `${what} — edit it and untick ${count === 1 ? "it" : "them"}.`;
    return { message, unregistrable: true };
  }
  return loadError ? { message: loadError, unregistrable: false } : undefined;
}

/**
 * Whether a provider we publish declares this handle — endpoint answering or not.
 *
 * The served mirror answers "can an agent answer on this right now", and it is empty
 * for a provider that is registered but not connected: adding a provider and naming
 * its models is exactly what happens before anything is connected, so a default
 * gated on the mirror alone could not be set at the moment it is most wanted. What a
 * provider publishes is ours to know (`store.ts` `models`), and a refresh *removes*
 * an id the endpoint stopped serving, so "no provider publishes it" stays the claim
 * that a handle is gone for good.
 */
function publishedHandle(modelCaps: ModelCapsStore, handle: string): boolean {
  const cut = handle.indexOf("/");
  if (cut <= 0) return false;
  const prefix = handle.slice(0, cut).toLowerCase();
  return (modelCaps.endpoints()[prefix]?.models ?? []).includes(handle.slice(cut + 1));
}

export function registerProviderRoutes<Env extends RouteEnv>(
  app: Hono<Env>,
  deps: ProviderRouteDeps,
): void {
  const {
    isReady,
    modelCaps,
    providerSight,
    contextSizer,
    resyncMods,
    connect,
    disconnect,
    chatGpt,
    readDiagnostics,
    defaults,
    fallback,
    reconcile,
    servedContext,
  } = deps;

  // What the operator declares about models behind endpoints that report no
  // capabilities (plain OpenAI-compatible and its BYOK aliases): vision,
  // thinking, the real context window. The declarations drive the providers mod
  // — which is THE capability truth for every prefix it registers — so a save
  // re-renders and reloads it and answers with the same `mod` state the
  // web-tools switch uses ("reload-pending" when no agent exists yet).
  // Keys stored here are write-only: no route echoes them, same rule as the
  // provider connections themselves.

  app.get("/api/model-caps", (c) => {
    // Endpoint snapshots minus the key: a declared provider no Settings
    // connection owns (an env-seeded one like halogen) still needs its URL and
    // name to render as a served model. Keys stay write-only, same as everywhere.
    const endpoints = Object.fromEntries(
      Object.entries(modelCaps.endpoints()).map(([prefix, info]) => [
        prefix,
        {
          ...(info.baseUrl ? { baseUrl: info.baseUrl } : {}),
          ...(info.name ? { name: info.name } : {}),
        },
      ]),
    );
    return c.json({ models: modelCaps.models(), endpoints });
  });

  app.put("/api/model-caps", async (c) => {
    if (!isReady()) return c.text("App-server is not connected", 503);
    let saved: ReturnType<typeof parseModelCapsBody>;
    try {
      saved = parseModelCapsBody(await c.req.json().catch(() => null));
    } catch (error) {
      if (error instanceof ModelCapsError) return c.text(error.message, 400);
      return c.text(errorMessage(error), 400);
    }
    const prefix = saved.handle.slice(0, saved.handle.indexOf("/"));
    // A declaration shadows the whole prefix, and a shadow must list every served
    // model; one the mod cannot register means the shadow would refuse to load.
    const unshadowable = providerSight
      .servedModels(prefix)
      ?.find((model) => modModelIdProblem(model.id) !== null);
    if (unshadowable) {
      return c.text(
        `${prefix}/ also serves "${unshadowable.id}", which a named provider cannot register, so no model of it can be declared here — its connection reports its own capabilities.`,
        400,
      );
    }
    modelCaps.setModel(saved.handle, saved.caps);
    // Snapshot what the live connection currently has, so the group survives
    // the connection going away; a blank key keeps the stored one (the protocol
    // can never read it back, so the save form starts blank every time).
    const baseUrl = providerSight.baseUrlFor(prefix);
    modelCaps.setEndpoint(prefix, {
      ...(saved.apiKey ? { apiKey: saved.apiKey } : {}),
      ...(baseUrl ? { baseUrl } : {}),
    });
    // Awaited so the answer says whether it is live; the reload retries on its
    // own while no agent exists to carry it.
    const mod = await resyncMods("Settings → model capabilities", {
      refreshCatalog: false,
      refreshProviders: true,
    }).catch(() => null);
    // A different declared window moves the point where the engine refuses, so
    // every agent on this model is retuned to it (session/context-size.ts).
    void contextSizer.applyHandle(saved.handle).catch(() => {});
    return c.json({ model: { handle: saved.handle, ...saved.caps }, mod: mod ?? "failed" });
  });

  app.delete("/api/model-caps", async (c) => {
    if (!isReady()) return c.text("App-server is not connected", 503);
    const parts = splitHandle(c.req.query("handle"));
    if (!parts) return c.text('handle must look like "provider/model"', 400);
    const removed = modelCaps.removeModel(`${parts.prefix}/${parts.model}`);
    const mod = await resyncMods("Settings → model capabilities", {
      refreshCatalog: false,
      refreshProviders: true,
    }).catch(() => null);
    return c.json({ removed, mod: mod ?? "failed" });
  });

  // The providers the operator added (Settings → Providers & models). Each is a
  // named endpoint with a handle prefix of its own, registered by the providers
  // mod — see `providers/registry.ts` for why this cannot be `connect_provider`.
  // The list never carries a key; a save with a blank key keeps the stored one.

  app.get("/api/providers", async (c) => {
    const loadErrors = providerLoadErrors(await readDiagnostics().catch(() => null));
    const providers = Object.entries(modelCaps.endpoints()).map(([prefix, info]) => {
      const problem = providerProblem(info, loadErrors.get(prefix));
      return {
        prefix,
        name: info.name ?? prefix,
        type: info.type ?? "",
        api: info.api ?? "openai-completions",
        scope: info.scope ?? "local",
        baseUrl: info.baseUrl ?? "",
        models: info.models ?? [],
        // What the operator unticked and kept: the edit sheet re-lists these, the
        // published list above does not contain them.
        heldBack: info.heldBack ?? [],
        hasKey: Boolean(info.apiKey),
        // Names only: a header value is a secret like a key, and this list is
        // what the edit form shows before anything is typed.
        headerNames: Object.keys(info.headers ?? {}).sort(),
        ...(problem ? { problem: problem.message } : {}),
        ...(problem?.unregistrable ? { unregistrable: true } : {}),
      };
    });
    // Each live connection's whole served list, from the BFF's own mirror: the
    // browsers' list leaves out what was unticked (`allowlist.ts`), and a picker has
    // to offer it. `selected` is what is served and not hidden, so a model the
    // catalog gained since is picked and one it dropped counts nowhere; null means
    // nothing was ever unticked.
    const connections = Object.fromEntries(
      CONNECTION_TYPES.flatMap((type) => {
        const prefix = connectionPrefix(type);
        if (!providerSight.isConnected(prefix)) return [];
        const served = (providerSight.servedModels(prefix) ?? []).map((m) => m.id);
        const hidden = modelCaps.hiddenModels().get(prefix);
        return [
          [
            type.connection,
            { selected: hidden ? served.filter((id) => !hidden.has(id)) : null, served },
          ],
        ];
      }),
    );
    // The fallback handle, so the pane renders it without a second request, and
    // whether anything serves it *now* — a default that has since disappeared has to
    // be said in the pane, because every fallback from then on is a no-op.
    const defaultHandle = defaults.get();
    const published = defaultHandle === null || publishedHandle(modelCaps, defaultHandle);
    // "Nothing is known yet" is its own answer, and it is a process-wide one: the
    // mirror flips loaded on the first list that lands, so this covers a restart (every
    // handle absent from an empty mirror) and not one endpoint being slower than another.
    // The pane's warning and this route's refusal both stand down while nothing is known,
    // which is the whole point: an empty mirror excludes nothing.
    const known = providerSight.isLoaded();
    return c.json({
      types: PROVIDER_TYPES,
      providers,
      connections,
      defaultModel: defaultHandle,
      defaultModelPublished: published,
      defaultModelServed:
        defaultHandle === null || !known || isHandleServed(providerSight, defaultHandle),
    });
  });

  // The models picked from a connection the app-server holds. What is stored is the
  // served models left out (`allowlist.ts`), so later additions show up. Only for
  // a connection type's live connection — a provider we render carries its own list.
  // The body's `prefix` is the connection's id, which is what the browser lists by.
  app.put("/api/providers/connection-models", async (c) => {
    const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
    const id = typeof body?.prefix === "string" ? body.prefix : "";
    const type = CONNECTION_TYPES.find((candidate) => candidate.connection === id);
    if (!type) return c.text(`${id || "That"} is not a connection the app-server holds`, 400);
    const prefix = connectionPrefix(type);
    if (!providerSight.isConnected(prefix)) return c.text(`${type.label} is not connected`, 409);
    const models = Array.isArray(body?.models)
      ? body.models.filter((id): id is string => typeof id === "string" && id.trim() !== "")
      : [];
    if (models.length === 0) return c.text("Pick at least one model", 400);
    const picked = new Set(models);
    const served = (providerSight.servedModels(prefix) ?? []).map((m) => m.id);
    modelCaps.setHiddenModels(
      prefix,
      served.filter((id) => !picked.has(id)),
    );
    return c.json({ prefix: id, models: served.filter((model) => picked.has(model)) });
  });

  app.post("/api/providers", async (c) => {
    if (!isReady()) return c.text("App-server is not connected", 503);
    let parsed: ParsedProvider;
    const body: unknown = await c.req.json().catch(() => null);
    try {
      parsed = parseProviderBody(body, {
        stored: storedProvider((body as { prefix?: unknown } | null)?.prefix),
      });
    } catch (error) {
      if (error instanceof ProviderError) return c.text(error.message, 400);
      return c.text(errorMessage(error), 400);
    }
    const stored = modelCaps.endpoints()[parsed.prefix];
    if (parsed.connection) {
      const update = (body as { update?: unknown }).update === true;
      return connectProvider(c, parsed, stored !== undefined, update);
    }
    if (stored?.name && stored.name !== parsed.name) {
      return c.text(
        `Another provider already answers to "${parsed.name}" — two providers cannot share the handle ${parsed.prefix}.`,
        409,
      );
    }
    // The plan's names, connected or not: signed out it holds no connection, and comes back to both.
    const planName = CONNECTION_TYPES.find(
      (type) =>
        type.auth && (type.connection === parsed.prefix || type.handlePrefix === parsed.prefix),
    );
    if (!stored && planName && (planName.connection === parsed.prefix || (await chatGpt.isOn()))) {
      return c.text(
        `${parsed.prefix} belongs to the ${planName.label} — name the provider something else.`,
        409,
      );
    }
    if (!stored && providerSight.isConnected(parsed.prefix)) {
      return c.text(
        `The app-server already has a connection serving ${parsed.prefix}/ — name the provider something else.`,
        409,
      );
    }
    modelCaps.unretire(parsed.prefix);
    // Unticked on a connection that once held this prefix: stale now that a named
    // provider owns it, and it would hide that provider's own models.
    modelCaps.clearHiddenModels(parsed.prefix);
    modelCaps.setEndpoint(parsed.prefix, {
      name: parsed.name,
      type: parsed.type,
      api: parsed.api,
      scope: parsed.scope,
      baseUrl: parsed.baseUrl,
      models: parsed.models,
      // The complete held-back set from this form, so re-ticking a model never needs
      // another probe of the endpoint (`store.ts` `hidden`).
      heldBack: parsed.heldBack,
      ...(parsed.apiKey ? { apiKey: parsed.apiKey } : {}),
      ...(parsed.headers !== undefined ? { headers: parsed.headers } : {}),
    });
    // Nothing here declares what a model can do — vision, reasoning and the real
    // context window are per model and set on the model, so a save here must not
    // write (or flatten) a single capability.
    // Models this edit no longer lists: any agent left pointing at one of them is
    // moved to the default, off the response's way (`providers/fallback.ts`).
    const dropped = (stored?.models ?? []).filter((id) => !parsed.models.includes(id));
    const reloadStarted = Date.now();
    const mod = await resyncMods("Settings → providers", {
      refreshCatalog: false,
      refreshProviders: true,
    }).catch(() => null);
    // Leaving a model out can strand an agent that was pointing at one of them, and an
    // edit owes what a refresh already says: that it moved someone, or that nothing did
    // because no default is set. Fire-and-forget here read as a save that did nothing.
    const moved =
      dropped.length > 0 ? (await fallback.heal("provider edited").catch(() => [])).length : 0;
    // A reload answers success even when the app-server refused the registration;
    // only its diagnostics report says so, and only one written by this reload counts.
    const loadError =
      mod === "reloaded"
        ? providerLoadErrors(await readDiagnostics().catch(() => null), reloadStarted).get(
            parsed.prefix,
          )
        : undefined;
    return c.json({
      provider: {
        prefix: parsed.prefix,
        name: parsed.name,
        type: parsed.type,
        api: parsed.api,
        scope: parsed.scope,
        baseUrl: parsed.baseUrl,
        models: parsed.models,
        headerNames: Object.keys(
          parsed.headers ?? modelCaps.endpoint(parsed.prefix)?.headers ?? {},
        ).sort(),
      },
      mod: mod ?? "failed",
      // Scopes the untick moved onto the default model — see above.
      moved,
      ...(loadError ? { loadError } : {}),
    });
  });

  /**
   * A type the app-server's own connection serves (`ProviderType.connection`):
   * the key and endpoint go to `connect_provider` — for a plan, the BFF's own login
   * does (`connectPlan`) — and no mod is rendered for it.
   * Upstream's connect is create-or-update, so an existing connection is refused
   * rather than having its key silently replaced — its row's Edit does that.
   */
  async function connectProvider(
    c: Context,
    parsed: ParsedProvider,
    ownedHere: boolean,
    update: boolean,
  ) {
    const providerId = parsed.connection as string;
    if (ownedHere) {
      return c.text(
        `A provider of yours already uses the handle ${parsed.prefix}/ — remove it before connecting ${parsed.name}.`,
        409,
      );
    }
    if (parsed.auth) {
      const refused = await connectPlan(c, parsed);
      return refused ?? connected(c, parsed, false);
    }
    // `update` is the row's Edit: re-issuing connect_provider is upstream's own
    // edit (create-or-update), so only a fresh add is refused over a live one.
    if (!update && providerSight.isConnected(providerId)) {
      return c.text(
        `${parsed.name} is already connected — use Edit on its row to change the key.`,
        409,
      );
    }
    const fields = {
      apiKey: parsed.apiKey ?? "",
      // Only a custom endpoint: a stored one replaces every catalog model's base.
      ...(parsed.baseUrl ? { baseUrl: parsed.baseUrl } : {}),
    };
    try {
      await connect(providerId, fields);
    } catch (error) {
      return c.text(errorMessage(error), 502);
    }
    // Back to the catalog's endpoint: upstream's update keeps a stored base URL
    // when none is sent, and only a disconnect removes it. The connect above has
    // checked the key, so the gap between these two is the only risk left.
    if (update && !parsed.baseUrl && providerSight.baseUrlFor(providerId)) {
      try {
        await disconnect(providerId);
        await connect(providerId, fields);
      } catch (error) {
        return c.text(
          `${parsed.name} was disconnected to clear its endpoint and did not connect again: ${errorMessage(error)}`,
          502,
        );
      }
    }
    return connected(c, parsed, update);
  }

  /** Hands the app-server the ChatGPT login. What stands in the way, or null once connected. */
  async function connectPlan(c: Context, parsed: ParsedProvider): Promise<Response | null> {
    if (!chatGpt.writable) return c.text(CHATGPT_READ_ONLY, 403);
    if (await chatGpt.isOn()) return c.text(`${parsed.name} is already a provider here.`, 409);
    if (providerSight.isConnected(parsed.prefix)) {
      return c.text(
        `The app-server already has a ${parsed.name} connection of its own. Disconnect it first.`,
        409,
      );
    }
    try {
      await chatGpt.enable();
      return null;
    } catch (error) {
      return c.text(errorMessage(error), error instanceof SignInNeededError ? 409 : 502);
    }
  }

  /** The answer once a connection is live. */
  async function connected(c: Context, parsed: ParsedProvider, update: boolean) {
    // A fresh connection starts from everything it serves; picks from an earlier
    // one would hide models the operator never chose against. An edit keeps them.
    if (!update) modelCaps.clearHiddenModels(parsed.prefix);
    await providerSight.refresh().catch(() => {});
    return c.json({
      provider: {
        prefix: parsed.prefix,
        name: parsed.name,
        type: parsed.type,
        api: parsed.api,
        scope: parsed.scope,
        baseUrl: parsed.baseUrl,
        models: parsed.models,
        connection: parsed.connection,
      },
      mod: "unchanged",
    });
  }

  app.delete("/api/providers", async (c) => {
    if (!isReady()) return c.text("App-server is not connected", 503);
    const prefix = slugifyName(c.req.query("prefix"));
    if (!prefix) return c.text("prefix is required", 400);
    const plan = CONNECTION_TYPES.find((type) => type.auth && type.connection === prefix);
    // One of ours saved under that name before it was refused goes first, as itself.
    if (plan && !modelCaps.endpoints()[prefix]) {
      try {
        await chatGpt.disable();
      } catch (error) {
        return c.text(errorMessage(error), 502);
      }
      return c.json({ removed: true, mod: "unchanged" });
    }
    const removed = modelCaps.removeProvider(prefix);
    const mod = await resyncMods("Settings → providers", {
      refreshCatalog: false,
      refreshProviders: true,
    }).catch(() => null);
    // Every agent on one of its models is now pointing at nothing. Their moves are
    // logged, not returned: removing one provider should not wait on a list.
    if (removed) void fallback.heal("provider removed").catch(() => {});
    return c.json({ removed, mod: mod ?? "failed" });
  });

  /**
   * What an endpoint says it serves. POST with the key in the body, not a query
   * string: a URL is the one thing that ends up in logs.
   */
  /**
   * What a probe is asked about: the endpoint fields of the form, with a blank
   * key falling back to the stored one — an edit form starts blank every time
   * because nothing can read a key back. The header rows typed so far join the
   * stored set (same fallback rule); when the form sent no `headers` field at
   * all, the stored set probes as-is.
   */
  async function probeFields(c: Context): Promise<{
    api: string;
    baseUrl: string;
    key: string;
    headers: Record<string, string>;
    connection: boolean;
  }> {
    const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
    const typed = typeof body?.apiKey === "string" ? body.apiKey.trim() : "";
    const prefix = slugifyName(body?.prefix);
    const baseUrl = typeof body?.baseUrl === "string" ? body.baseUrl : "";
    // The stored key and headers go only where they were saved for. The probe's
    // URL comes from the request, so falling back unconditionally would post a
    // provider's secret to whatever address the form — or a forged request —
    // names. Changing the URL in the form means typing the key again.
    const saved = prefix ? modelCaps.endpoints()[prefix] : undefined;
    const savedUrl = saved?.baseUrl ?? providerType(saved?.type)?.baseUrl ?? "";
    const trusted = saved !== undefined && sameEndpoint(baseUrl, savedUrl);
    const key = typed || (trusted ? (saved?.apiKey ?? "") : "");
    const stored = (trusted ? saved?.headers : undefined) ?? {};
    let headers = stored;
    if (body?.headers !== undefined && body.headers !== null) {
      try {
        headers = { ...stored, ...parseHeaderMap(body.headers) };
      } catch {
        // A probe only reports: a malformed row is refused by the save, and a
        // probe with whatever the rest of the form says is still useful.
      }
    }
    return {
      api: typeof body?.api === "string" ? body.api : "openai-completions",
      baseUrl,
      key,
      headers,
      connection: Boolean(providerType(body?.type)?.connection) && !storedProvider(prefix),
    };
  }

  /** Whether two base URLs name the same endpoint: scheme, host, port and path. */
  function sameEndpoint(left: string, right: string): boolean {
    const canonical = (value: string): string | null => {
      try {
        const url = new URL(value.trim());
        return `${url.protocol}//${url.host}${url.pathname.replace(/\/+$/, "")}`;
      } catch {
        return null;
      }
    };
    const a = canonical(left);
    return a !== null && a === canonical(right);
  }

  /**
   * The sheet's Edit sends the prefix it edits: a provider of ours stored there
   * keeps its key when the field is left blank and stays a provider you name, even
   * one saved before its type became a connection.
   */
  function storedProvider(prefix: unknown): boolean {
    const slug = slugifyName(prefix);
    return slug !== "" && modelCaps.endpoints()[slug] !== undefined;
  }

  /** A failed probe says what the endpoint said — it is the operator's to read. */
  function providerText(error: unknown): string {
    return error instanceof ProviderError ? error.message : errorMessage(error);
  }

  app.post("/api/providers/models", async (c) => {
    const probe = await probeFields(c);
    if (!probe.baseUrl) return c.text("baseUrl is required", 400);
    try {
      const models = await probeProviderModels({
        api: probe.api,
        baseUrl: probe.baseUrl,
        apiKey: probe.key,
        headers: probe.headers,
      });
      // A connection serves its own catalog, so its probe only proves the key; a
      // named provider is offered only ids the mod can register.
      return c.json(probe.connection ? { models, skipped: [] } : partitionModelIds(models));
    } catch (error) {
      return c.text(providerText(error), 400);
    }
  });

  /**
   * "Refresh models": ask every provider's endpoint what it serves now, and make
   * what is published match (`providers/reconcile.ts`). Read-only for a provider
   * whose endpoint does not answer, and it says so — the answer is the point.
   */
  app.post("/api/providers/refresh", async (c) => {
    if (!isReady()) return c.text("App-server is not connected", 503);
    let results: ReconciledProvider[];
    try {
      results = await reconcile();
    } catch (error) {
      return c.text(providerText(error), 500);
    }
    const changed = reconcileChanged(results);
    const mod = changed
      ? ((await resyncMods("Settings → providers", {
          refreshCatalog: false,
          refreshProviders: true,
        }).catch(() => null)) ?? "failed")
      : "unchanged";
    // The mirror is refreshed *before* a render (index.ts's `resyncMods`), so after
    // this one it still holds what the mod registered until now. Re-read it before
    // the fallback pass, or a model retired a moment ago still looks served.
    if (changed) await providerSight.refresh().catch(() => {});
    // The served windows are a display fact with a short TTL; this is the one
    // moment the operator asked for a fresh look at the server, so drop the cache.
    servedContext.clear();
    // A refresh is the one moment we know a model went away for a reason we can
    // name, so it is also when the default gets to do its work — and how many
    // agents it moved belongs in the same report.
    const moved = changed ? await fallback.heal("model refresh").catch(() => []) : [];
    return c.json({ providers: results, moved: moved.length, mod });
  });

  /**
   * The fallback handle on its own, because the model sheet needs it without the
   * whole provider list: when a conversation's model is gone, the sheet has to be
   * able to name what it can move to.
   */
  app.get("/api/providers/default-model", (c) => c.json({ default: defaults.get() }));

  /**
   * One handle's standing, for the two screens that have to say something about it:
   * the model sheet (is the conversation's model gone, and is there a default to
   * move to?) and nothing else. The browser cannot answer either question — it is
   * shown the served list *minus* what a connection's picks left out, so an absent
   * handle on the page may be gone or merely unticked, and only this side knows
   * which. `served` is the mirror, `hidden` is the picks.
   */
  app.get("/api/providers/model-status", (c) => {
    const queried = c.req.query("handle") ?? "";
    const cut = queried.indexOf("/");
    const hidden =
      cut > 0 &&
      (modelCaps
        .hiddenModels()
        .get(queried.slice(0, cut))
        ?.has(queried.slice(cut + 1)) ??
        false);
    const fallback = defaults.get();
    // Same rule as `GET /api/providers`: an empty mirror is not a list that excludes
    // anything, so nothing may be called gone from one.
    const known = providerSight.isLoaded();
    return c.json({
      served: !known || (cut > 0 && isHandleServed(providerSight, queried)),
      hidden,
      default: fallback,
      defaultServed: !known || fallback === null || isHandleServed(providerSight, fallback),
    });
  });

  /**
   * The same question about a list of handles in one request, for the one screen with
   * a list to ask about: the default-model sheet adds rows from the providers' own
   * lists and has to judge them before offering them. Per-row requests would be one per
   * model and would let a row be pickable while its neighbour greys over.
   */
  app.get("/api/providers/model-served", (c) => {
    const asked = (c.req.queries("handle") ?? []).filter((handle) => handle.includes("/"));
    // An empty mirror excludes nothing, so nothing may be called unserved from one.
    if (!providerSight.isLoaded()) return c.json({ served: asked });
    const hidden = modelCaps.hiddenModels();
    const served = asked.filter((handle) => {
      if (isHandleServed(providerSight, handle)) return true;
      const cut = handle.indexOf("/");
      return hidden.get(handle.slice(0, cut))?.has(handle.slice(cut + 1)) ?? false;
    });
    return c.json({ served });
  });

  /**
   * The served-vs-train context window of local models, read at the endpoint itself
   * (`providers/served-context.ts`). The protocol carries exactly one
   * `context_window` per model, so "which window is the real one" cannot be answered
   * from the model list — llama.cpp's native API carries both.
   *
   * Answers `{ entries: { <handle>: { served?, train? } } }`. A prefix resolves to
   * the operator's own provider base first, then to a live connection's base; a
   * cloud provider is never probed, and a local endpoint that answers nothing (or
   * is unreachable) simply gets no entry — the row keeps its plain number.
   */
  app.get("/api/providers/served-context", async (c) => {
    const asked = (c.req.queries("handle") ?? []).filter((handle) => handle.includes("/"));
    const entries: Record<string, ServedContextWindow> = {};
    const settledByNative = new Map<string, Promise<Map<string, ServedContextWindow>>>();
    const waiting: [string, string, Promise<Map<string, ServedContextWindow>>][] = [];
    for (const handle of asked) {
      const parts = splitHandle(handle);
      if (!parts) continue;
      const endpoint = modelCaps.endpoints()[parts.prefix];
      let baseUrl = "";
      if (endpoint) {
        // A provider the operator added: local, and of a type whose native API
        // carries the answer. An empty type is a declared-endpoint provider —
        // that is exactly what `openai-compatible` means here.
        if ((endpoint.scope ?? "local") !== "local") continue;
        if (!isProbeable(endpoint.type ?? "")) continue;
        baseUrl = endpoint.baseUrl ?? "";
      } else {
        // A prefix the app-server's own connection serves: the connection id is
        // the type id, so a cloud connection (OpenRouter's base_url and all) is
        // never probed — the BFF does not send GETs to a third-party host.
        if (!isProbeable(parts.prefix)) continue;
        baseUrl = providerSight.baseUrlFor(parts.prefix) ?? "";
      }
      if (!baseUrl.startsWith("http")) continue;
      const native = nativeBaseUrl(baseUrl);
      let settled = settledByNative.get(native);
      if (!settled) {
        // A probe that could not even be started must not reject a sibling's read.
        settled = servedContext.windowsForBase(baseUrl).catch(() => new Map());
        settledByNative.set(native, settled);
      }
      waiting.push([handle, parts.model, settled]);
    }
    for (const [handle, model, settled] of waiting) {
      const windows = await settled;
      const found = windows.get(model);
      if (found) entries[handle] = found;
    }
    return c.json({ entries });
  });

  /**
   * The fallback handle.
   *
   * Two things make a handle eligible, and the pane cannot tell them apart on its
   * own: something is serving it right now (the mirror), or one of the operator's
   * providers publishes it (the store). The first is what the fallback needs at the
   * moment it fires; the second is what the operator has when a provider is
   * registered and not yet connected — which is exactly when they are setting a
   * default. What is refused is a handle no provider publishes and nothing serves: a
   * default that answers nothing, forever, is worse than no default, and the refusal
   * is where that gets said. The sheet is stricter than this on its own — it offers
   * only handles an endpoint answers now (`DefaultModelSheet.tsx`); this door stays
   * wider because it is not only the sheet that walks through it.
   */
  app.put("/api/providers/default-model", async (c) => {
    if (!isReady()) return c.text("App-server is not connected", 503);
    const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
    const handle = typeof body?.handle === "string" ? body.handle.trim() : "";
    if (handle === "") {
      defaults.set(null);
      return c.json({ default: null, moved: 0 });
    }
    if (!handle.includes("/")) {
      return c.text('A model must be picked from the list ("provider/model")', 400);
    }
    const published = publishedHandle(modelCaps, handle);
    // A model the operator left unticked on its provider is not a fallback waiting to be
    // picked. They said that provider should not offer it, and an endpoint that still
    // answers for the id is not them asking for it back (`store.ts` `heldBack`); it is
    // said apart from the refusal below because the two ask for different fixes.
    const parts = splitHandle(handle);
    if (parts && (modelCaps.endpoints()[parts.prefix]?.heldBack?.includes(parts.model) ?? false)) {
      return c.text(
        `${handle} is left out on ${parts.prefix}, so it is not offered — tick it on the provider first`,
        409,
      );
    }
    // Only a loaded mirror may say "nothing is serving it": before the first list
    // lands an empty mirror excludes nothing, and refusing there would make the
    // setting unusable right after a restart — the opposite of why the check exists.
    const served = !providerSight.isLoaded() || isHandleServed(providerSight, handle);
    if (!published && !served) {
      return c.text(
        `${handle} is not a model any provider publishes, and no endpoint is serving it`,
        409,
      );
    }
    const changed = defaults.set(handle);
    const moved = changed ? await fallback.heal("default model set").catch(() => []) : [];
    // `published` and `served` ride back because they are two different answers, and
    // the pane says them differently: a default on a provider that is not connected
    // yet is fine and will start working, one nothing serves is a live problem.
    return c.json({ default: handle, moved: moved.length, published, served });
  });
}
