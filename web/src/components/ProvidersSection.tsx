import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  type ChatGptLogin,
  fetchChatGptLogin,
  fetchChatGptUsage,
  planLabel,
  type UsageWindow,
  usageLine,
} from "../lib/chatgpt.ts";
import { errorMessage } from "../lib/errors.ts";
import { KEEP_STORED_HINT } from "../lib/field-hints.ts";
import { fetchModelCaps, type ModelCapsStore } from "../lib/model-caps.ts";
import {
  type ConnectionModels,
  fetchProviders,
  fetchServedContext,
  type Provider,
  type ProviderType,
  refreshProviderModels,
  refreshReport,
  removeProvider,
  type ServedWindow,
  setDefaultModel,
} from "../lib/provider-registry.ts";
import { handleProvider, normalizeProviderKey } from "../lib/providers.ts";
import { SAVED_NO_AGENT, SAVED_NOW, SAVED_ON_RECONNECT } from "../lib/save-result.ts";
import { type ModelEntry, type ModelsApi, useModels } from "../state/use-models.ts";
import type { SessionApi } from "../state/use-session.ts";
import { useConfirmation } from "./ConfirmSheet.tsx";
import { ConnectionPickerSheet, type ConnectionTarget } from "./ConnectionPickerSheet.tsx";
import { DefaultModelSheet } from "./DefaultModelSheet.tsx";
import { Icon } from "./Icon.tsx";
import { ModelEditSheet, type ModelEditTarget } from "./ModelEditSheet.tsx";
import { ProviderFormSheet } from "./ProviderFormSheet.tsx";
import { Sheet } from "./Sheet.tsx";
import { toast } from "./Toast.tsx";

interface ProviderField {
  key: string;
  label: string;
  placeholder?: string;
  secret?: boolean;
}

interface ConnectionState {
  is_connected?: boolean;
  base_url?: string;
}

/** One connection the app-server holds itself (`list_connect_providers`). */
interface ConnectionEntry {
  id: string;
  display_name: string;
  provider_name: string;
  provider_names?: string[];
  requires_api_key: boolean;
  is_oauth?: boolean;
  fields?: ProviderField[];
  /** The nested flag is `is_connected`, not `connected`. */
  connected?: ConnectionState | boolean;
  connected_providers?: ConnectionState[];
}

function isConnected(provider: ConnectionEntry): boolean {
  if (typeof provider.connected === "boolean") return provider.connected;
  if (provider.connected && typeof provider.connected === "object") {
    return provider.connected.is_connected === true;
  }
  return (provider.connected_providers?.length ?? 0) > 0;
}

function connectionUrl(provider: ConnectionEntry): string {
  if (typeof provider.connected === "object" && provider.connected.base_url) {
    return provider.connected.base_url;
  }
  const first = provider.connected_providers?.[0];
  return typeof first === "object" && first?.base_url ? first.base_url : "";
}

/** Handle prefixes a connection answers to, normalised (llama.cpp ↔ llama-cpp). */
function connectionKeys(entry: ConnectionEntry): Set<string> {
  const keys = new Set<string>();
  for (const name of [entry.provider_name, ...(entry.provider_names ?? [])]) {
    if (name) keys.add(normalizeProviderKey(name));
  }
  return keys;
}

function tokenLabel(tokens: number): string {
  return tokens >= 1024 ? `${Math.round(tokens / 1024)}k` : String(tokens);
}

/**
 * The context line of a model row. The served window leads when the endpoint
 * reports one — it is the limit a request actually meets — with the training
 * window beside it when the two differ; today's declared number when the
 * endpoint said nothing.
 */
export function servedContextLabel(
  served: ServedWindow | undefined,
  declared: number | undefined,
): string {
  if (served?.served !== undefined) {
    if (served.train !== undefined && served.train !== served.served) {
      return `served ${tokenLabel(served.served)} · train ${tokenLabel(served.train)}`;
    }
    return `served ${tokenLabel(served.served)}`;
  }
  return declared === undefined ? "" : tokenLabel(declared);
}

/** One row of the list: a provider this screen owns, or an app-server connection. */
interface Row {
  prefix: string;
  name: string;
  typeLabel: string;
  meta: string;
  metaOk: boolean;
  scope: "local" | "cloud";
  models: string[];
  /** Stored custom-header count; a header value is never shown, only counted. */
  headerCount: number;
  /** False for a connection the app-server holds: Disconnect, not Remove. */
  owned: boolean;
  /** Why it serves nothing (or less than it lists); shown in place of the meta line. */
  problem?: string;
  /** No Edit: a stored provider of a type the app-server's own connection now serves. */
  removeOnly?: boolean;
  /** Everything a connection serves, when picks trim what is shown: "N of M". */
  total?: number;
  /**
   * Its models report their own capabilities and cannot be declared here: a
   * host naming models `vendor/model`, whose ids the providers mod refuses.
   */
  capsFixed?: boolean;
  provider?: Provider;
  connection?: ConnectionEntry;
  /** The ChatGPT plan: there while it is a provider here, signed in or not. */
  plan?: ChatGptLogin;
  /** The plan's connection while its sign-in cannot be read: ours or not, nobody can say. */
  planUnread?: boolean;
}

/** Why the ChatGPT plan serves nothing, and what became of the agents on it; null while it does. */
export function planProblem(
  login: ChatGptLogin,
  connected: boolean,
  fallback: { handle: string | null; served: boolean },
  prefix: string,
): string | null {
  if (login.state === "signed_in") {
    return connected
      ? null
      : "Signed in, but the app-server has not taken the sign-in. It is tried again within the hour and whenever the app-server reconnects.";
  }
  if (!fallback.handle) {
    return "Signed out of ChatGPT, and there is no default model to move to: agents on this plan cannot answer. Sign in again, or set a default model above.";
  }
  // A default on the plan itself went with it.
  if (!fallback.served || fallback.handle.startsWith(`${prefix}/`)) {
    return "Signed out of ChatGPT, and the default model is not served either: agents on this plan cannot answer. Sign in again, or change the default model above.";
  }
  const left = login.agentsLeft ?? null;
  if (left === 0) {
    return "Signed out of ChatGPT. Agents that were on this plan moved to the default model.";
  }
  const who =
    left === null
      ? "Any agent still on this plan cannot answer"
      : `${left} ${left === 1 ? "agent is" : "agents are"} still on this plan and cannot answer`;
  return `Signed out of ChatGPT. ${who}: sign in again, or choose another model for ${left === 1 || left === null ? "it" : "them"}.`;
}

/**
 * Settings → Providers & models.
 *
 * The list is the operator's own providers, not the catalog of everything that
 * could be connected: a row is something with a name they chose, and any number
 * of rows may share a type. Connections made on the app-server side still render
 * (tagged `app-server`) so an existing deployment is not left invisible, and
 * served models that belong to no row stay listed under Other models.
 */
export function ProvidersSection({ session }: { session: SessionApi }) {
  const models: ModelsApi = useModels(session);
  const confirmation = useConfirmation();
  const [types, setTypes] = useState<ProviderType[]>([]);
  const [providers, setProviders] = useState<Provider[]>([]);
  const [connections, setConnections] = useState<ConnectionEntry[]>([]);
  const [picks, setPicks] = useState<Record<string, ConnectionModels>>({});
  /** The ChatGPT sign-in, null when it could not be read. */
  const [login, setLogin] = useState<ChatGptLogin | null>(null);
  /** The plan's limits; null while unread or when ChatGPT did not say. */
  const [usage, setUsage] = useState<UsageWindow[] | null>(null);
  const [picker, setPicker] = useState<ConnectionTarget | null>(null);
  const [caps, setCaps] = useState<ModelCapsStore>({ models: {}, endpoints: {} });
  const [status, setStatus] = useState("");
  const [progress, setProgress] = useState("");
  /** The refresh verb: whether it is asking, and what it came back saying. */
  const [refreshing, setRefreshing] = useState(false);
  const [report, setReport] = useState("");
  const [defaultModel, setDefaultModelState] = useState<string | null>(null);
  /** Whether one of the operator's providers still publishes it. A dead default reads as one. */
  const [defaultModelPublished, setDefaultModelPublished] = useState(true);
  /** Whether anything still serves it. A default nothing serves fails every fallback silently. */
  const [defaultModelServed, setDefaultModelServed] = useState(true);
  const [choosingDefault, setChoosingDefault] = useState(false);
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [form, setForm] = useState<{ editing: Provider | null } | null>(null);
  const [editingConnection, setEditingConnection] = useState<ConnectionEntry | null>(null);
  const [editingModel, setEditingModel] = useState<ModelEditTarget | null>(null);
  /** What a local endpoint reported per handle (`GET /api/providers/served-context`). */
  const [servedCtx, setServedCtx] = useState<Record<string, ServedWindow>>({});
  /** Handles already asked, so expanding a row twice does not re-probe.
   * The BFF cache owns the freshness; "Refresh models" clears both sides. */
  const servedAsked = useRef(new Set<string>());

  /** Every handle left out on one of the operator's providers, as `prefix/model`. */
  const heldBack = useMemo(
    () => new Set(providers.flatMap((p) => p.heldBack.map((m) => `${p.prefix}/${m}`))),
    [providers],
  );
  /** When the fallback itself is one of them, the row has to say so: it was excluded. */
  const defaultHeldBack = defaultModel !== null && heldBack.has(defaultModel);

  const load = useCallback(async () => {
    setProgress("Loading providers…");
    try {
      const registry = await fetchProviders();
      setTypes(registry.types);
      setProviders(registry.providers);
      setPicks(registry.connections);
      setDefaultModelState(registry.defaultModel);
      setDefaultModelPublished(registry.defaultModelPublished);
      setDefaultModelServed(registry.defaultModelServed);
      const response = await session.request<{
        providers?: ConnectionEntry[];
        success?: boolean;
        error?: string;
      }>("list_connect_providers", { target: "local" });
      setCaps(await fetchModelCaps());
      const signIn = await fetchChatGptLogin().catch(() => null);
      // Together: the connection alone reads as the app-server's own, which has a
      // Disconnect that goes past the BFF.
      setConnections((response?.providers ?? []).filter(isConnected));
      setLogin(signIn);
      if (signIn?.usedBy.mainModel && signIn.state === "signed_in") {
        // Asked of ChatGPT itself, so nothing on the pane waits for it.
        void fetchChatGptUsage().then(setUsage, async () => {
          setUsage(null);
          // Reading them is also how the server finds out that ChatGPT ended the login.
          const now = await fetchChatGptLogin().catch(() => null);
          if (now) setLogin(now);
        });
      } else {
        setUsage(null);
      }
      setStatus(response?.success === false ? (response.error ?? "") : "");
    } catch (cause) {
      setStatus(errorMessage(cause));
    } finally {
      setProgress("");
    }
  }, [session.request]);

  useEffect(() => {
    if (session.ready) void load();
  }, [session.ready, load]);

  /**
   * "Refresh models": ask every provider's endpoint what it serves now, and say in
   * words what changed — which is the whole reason the button exists. A silent
   * re-read would leave "did it do anything?" unanswerable, and an endpoint that
   * did not answer has to be told apart from one that has nothing new.
   */
  const reconcile = async () => {
    setRefreshing(true);
    setReport("");
    // The BFF drops its served-context cache in the same request; drop the pane's
    // ask-list too, so the next expansion re-reads a server that may have reloaded.
    servedAsked.current.clear();
    setServedCtx({});
    try {
      const result = await refreshProviderModels();
      setReport(refreshReport(result));
      if (result.mod !== "unchanged") {
        void models.refresh();
        void load();
      }
    } catch (cause) {
      toast(errorMessage(cause), "bad");
    } finally {
      setRefreshing(false);
    }
  };

  /**
   * Ask a local endpoint what it serves, the first time a row opens
   * (`GET /api/providers/served-context`). Unknown handles stay unknown: the row
   * keeps its plain number, and nothing is said about the failure.
   */
  const loadServedContext = async (row: Row) => {
    if (row.scope !== "local") return;
    const pending = row.models.filter((handle) => !servedAsked.current.has(handle));
    if (pending.length === 0) return;
    for (const handle of pending) servedAsked.current.add(handle);
    try {
      const entries = await fetchServedContext(pending);
      if (Object.keys(entries).length > 0) {
        setServedCtx((previous) => ({ ...previous, ...entries }));
      }
    } catch {
      // The next expansion asks again; until then the plain number stands.
      for (const handle of pending) servedAsked.current.delete(handle);
    }
  };

  /**
   * The fallback handle. The BFF refuses one nothing serves, so a failure here is
   * the endpoint's answer, shown as it came back.
   */
  const chooseDefault = async (handle: string | null) => {
    setChoosingDefault(false);
    try {
      const saved = await setDefaultModel(handle);
      setDefaultModelState(saved.default);
      // Both answers come back with the save, because they are two different things and
      // the pane says them differently. Leaving either flag up from before the save would
      // tell the operator the fix they just made is still broken.
      setDefaultModelPublished(saved.published);
      setDefaultModelServed(saved.served);
      if (saved.default === null) {
        toast("No fallback model. An agent that loses its model will keep pointing at it.");
        return;
      }
      toast(
        saved.moved > 0
          ? `Default model set — ${saved.moved} ${saved.moved === 1 ? "agent" : "agents"} moved onto it`
          : "Default model set",
      );
    } catch (cause) {
      toast(errorMessage(cause), "bad");
    }
  };

  const modelsByPrefix = new Map<string, ModelEntry[]>();
  const other: ModelEntry[] = [];
  for (const entry of models.models) {
    const prefix = handleProvider(entry.handle);
    const bucket = modelsByPrefix.get(prefix);
    if (bucket) bucket.push(entry);
    else modelsByPrefix.set(prefix, [entry]);
  }

  const planType = types.find((type) => type.auth === "chatgpt");
  /** The plan is ours to run: a connection made with `letta connect` stays a plain one. */
  const planLogin = planType && login?.usedBy.mainModel ? login : null;

  const registryPrefixes = new Set(providers.map((provider) => provider.prefix));
  const connectionRows: Row[] = [];
  /** The plan's models; null while the app-server holds no connection for it. */
  let planHandles: string[] | null = null;
  let planUnread = false;
  for (const entry of connections) {
    const keys = connectionKeys(entry);
    const owned: string[] = [];
    for (const [prefix, entries] of modelsByPrefix) {
      if (registryPrefixes.has(prefix)) continue;
      const alias = models.aliases[prefix] ?? prefix;
      if (keys.has(normalizeProviderKey(alias))) owned.push(...entries.map((m) => m.handle));
    }
    if (owned.length > 0) registryPrefixes.add(handleProvider(owned[0] ?? "unknown"));
    const served = picks[entry.id];
    if (entry.id === planType?.connection && (planLogin || login === null)) {
      planHandles = owned;
      planUnread = login === null;
      continue;
    }
    connectionRows.push({
      prefix: entry.id,
      name: entry.display_name,
      typeLabel: "app-server",
      meta: `${connectionUrl(entry)}`,
      metaOk: true,
      scope: entry.requires_api_key || entry.is_oauth ? "cloud" : "local",
      models: owned,
      headerCount: 0,
      owned: false,
      connection: entry,
      ...(served?.selected ? { total: served.served.length } : {}),
      capsFixed: types.some((type) => type.connection === entry.id),
    });
  }

  if (planUnread && planType?.connection) {
    connectionRows.push({
      prefix: planType.connection,
      name: planType.label,
      typeLabel: "ChatGPT",
      meta: "",
      metaOk: false,
      scope: "cloud",
      models: [],
      headerCount: 0,
      owned: false,
      planUnread: true,
      problem: "The ChatGPT sign-in could not be read, so this plan cannot be changed right now.",
      capsFixed: true,
    });
  }
  if (planLogin && planType?.connection) {
    const problem = planProblem(
      planLogin,
      planHandles !== null,
      { handle: defaultModel, served: defaultModelServed },
      planType.handlePrefix ?? planType.connection,
    );
    const signedIn = planLogin.state === "signed_in";
    const served = picks[planType.connection];
    connectionRows.push({
      prefix: planType.connection,
      name: planType.label,
      typeLabel: signedIn ? (planLabel(planLogin.plan) ?? "ChatGPT") : "signed out",
      meta: signedIn ? (planLogin.email ?? "") : "",
      metaOk: true,
      scope: "cloud",
      // The served list can outlive a sign-out by a moment; what cannot answer is not offered.
      models: problem ? [] : (planHandles ?? []),
      headerCount: 0,
      owned: false,
      plan: planLogin,
      ...(problem ? { problem } : {}),
      ...(served?.selected ? { total: served.served.length } : {}),
      capsFixed: true,
    });
  }

  const registryRows: Row[] = providers.map((provider) => ({
    prefix: provider.prefix,
    name: provider.name,
    typeLabel:
      types.find((type) => type.id === provider.type)?.label ??
      (provider.type || "declared endpoint"),
    meta: provider.baseUrl,
    metaOk: false,
    scope: provider.scope,
    // What the provider declares, plus anything already served under its prefix —
    // an endpoint seeded before this screen existed (or gained outside it) still
    // lists its models here rather than in "Other models". Minus what the operator left
    // out: the endpoint may still serve one and the app-server may still report it under
    // this prefix, but it is not offered, and this is the list that says what is.
    models: Array.from(
      new Set([
        ...provider.models.map((id) => `${provider.prefix}/${id}`),
        ...(modelsByPrefix.get(provider.prefix) ?? []).map((entry) => entry.handle),
      ]),
    ).filter((handle) => !provider.heldBack.includes(handle.slice(provider.prefix.length + 1))),
    headerCount: provider.headerNames.length,
    owned: true,
    ...(provider.problem ? { problem: provider.problem } : {}),
    // Saved before its type became a connection and holding ids the mod refuses:
    // its fix is Remove and add the connection. Any other problem — a load error
    // included — leaves it editable.
    removeOnly: Boolean(
      provider.unregistrable && types.find((type) => type.id === provider.type)?.connection,
    ),
    provider,
  }));

  const claimed = new Set<string>();
  for (const row of [...registryRows, ...connectionRows])
    for (const handle of row.models) claimed.add(handle);
  for (const handle of planHandles ?? []) claimed.add(handle);
  // A held-back handle is claimed too. "Other models" is the answer to "nobody owns
  // this", and an untick says the opposite: it is this provider's model, one they chose
  // not to offer. Out of the row above *and* out of here is the whole point — leaving it
  // here would also hand back the per-model Edit affordance for a model not published.
  for (const provider of providers)
    for (const id of provider.heldBack) claimed.add(`${provider.prefix}/${id}`);
  for (const entry of models.models) {
    if (!claimed.has(entry.handle)) other.push(entry);
  }

  const remove = (provider: Provider) => {
    confirmation.ask({
      title: "Remove provider?",
      confirmLabel: "Remove",
      pendingLabel: "Removing…",
      body: (
        <>
          <p className="warning small">
            <strong>{provider.name}</strong> is removed, and its {provider.models.length} model(s)
            stop being available.
          </p>
          <p className="muted small">Every other provider stays as it is.</p>
        </>
      ),
      run: async () => {
        setProgress(`Removing ${provider.name}…`);
        try {
          await removeProvider(provider.prefix);
        } catch (cause) {
          // Not a toast: a refusal belongs to the sheet that asked, which stays open
          // with the reason above its buttons (`useConfirmation`).
          throw new Error(`Could not remove ${provider.name}: ${errorMessage(cause)}`);
        } finally {
          // The in-flight line must not outlive the answer, good or bad.
          setProgress("");
        }
        toast(`Removed ${provider.name}.`);
        await load();
        void models.refresh();
      },
    });
  };

  // A connection of one of the hosts naming models `vendor/model` edits in the
  // picker (endpoint, key, which models to show); any other keeps its own fields.
  const editConnection = (entry: ConnectionEntry) => {
    const type = types.find((candidate) => candidate.connection === entry.id && !candidate.auth);
    if (!type) {
      setEditingConnection(entry);
      return;
    }
    // Blank when the app-server stores none: the connection uses the catalog's own.
    setPicker({ type, baseUrl: connectionUrl(entry), editing: true });
  };

  const editPlan = () => {
    if (planType) setPicker({ type: planType, baseUrl: "", editing: true });
  };

  // Through the BFF, not the raw command: it owns the switch, and would connect the
  // plan again on its next pass.
  const disconnectPlan = (row: Row) => {
    confirmation.ask({
      title: `Disconnect ${row.name}?`,
      confirmLabel: "Disconnect",
      pendingLabel: "Disconnecting…",
      body: (
        <>
          <p className="warning small">
            Agents on its models move to the default model; without one they cannot answer.
          </p>
          {row.plan?.state === "signed_in" ? (
            <p className="muted small">
              You stay signed in to ChatGPT, so Codex workers on the subscription carry on.
            </p>
          ) : null}
        </>
      ),
      run: async () => {
        try {
          await removeProvider(row.prefix);
        } catch (cause) {
          throw new Error(`Could not disconnect ${row.name}: ${errorMessage(cause)}`);
        }
        toast(`Disconnected ${row.name}.`);
        await load();
        void models.refresh();
      },
    });
  };

  const disconnect = async (entry: ConnectionEntry) => {
    try {
      await session.request("disconnect_provider", {
        target: "local",
        provider_id: entry.id,
        provider_name: entry.provider_name,
      });
      toast(`Disconnected ${entry.display_name}.`);
      await load();
      void models.refresh();
    } catch (cause) {
      toast(`Could not disconnect ${entry.display_name}: ${errorMessage(cause)}`, "bad");
    }
  };

  const renderRow = (row: Row) => {
    const expanded = open[row.prefix] === true;
    const handles = expanded ? row.models : [];
    // A connection the app-server holds only lists what belongs to it; with
    // nothing attributed there is nothing to expand, and "add some" would be
    // advice you cannot act on — its models are discovered upstream.
    const showModels = row.models.length > 0 || row.owned;
    return (
      <li key={row.prefix}>
        <div className="row static">
          <span className="grow-text">
            <strong>{row.name}</strong>
            <span className="tag muted type">{row.typeLabel}</span>
          </span>
          {row.owned ? (
            <>
              {row.removeOnly ? null : (
                <button
                  type="button"
                  className="link"
                  onClick={() => setForm({ editing: row.provider ?? null })}
                >
                  Edit
                </button>
              )}
              <button
                type="button"
                className="link danger"
                onClick={() => remove(row.provider as Provider)}
              >
                Remove
              </button>
            </>
          ) : row.planUnread ? null : (
            <>
              <button
                type="button"
                className="link"
                onClick={() =>
                  row.plan ? editPlan() : editConnection(row.connection as ConnectionEntry)
                }
              >
                Edit
              </button>
              <button
                type="button"
                className="link danger"
                onClick={() =>
                  row.plan
                    ? disconnectPlan(row)
                    : void disconnect(row.connection as ConnectionEntry)
                }
              >
                Disconnect
              </button>
            </>
          )}
        </div>
        {row.problem ? (
          <p className="warning small">
            <span>{row.problem}</span>
            {row.plan && row.plan.state !== "signed_in" ? (
              <button type="button" className="link" onClick={editPlan}>
                Sign in
              </button>
            ) : null}
            {row.planUnread ? (
              <button type="button" className="link" onClick={() => void load()}>
                Try again
              </button>
            ) : null}
          </p>
        ) : row.plan ? (
          <>
            <div className="prov-meta muted small">
              <span className="ok">Connected</span>
              {row.meta ? ` · ${row.meta}` : null}
            </div>
            {(usage ?? []).map((window) => (
              <div key={window.label} className="prov-meta muted small">
                {usageLine(window)}
              </div>
            ))}
          </>
        ) : (
          <div className="prov-meta muted small">
            {row.metaOk ? <span className="ok">Connected</span> : null}
            {row.metaOk && row.meta ? " · " : null}
            <code>{row.meta}</code>
            {row.headerCount > 0
              ? ` · ${row.headerCount} header${row.headerCount === 1 ? "" : "s"}`
              : null}
          </div>
        )}
        {showModels ? (
          <>
            <div className="models-head">
              <button
                type="button"
                className="tool-head"
                aria-expanded={expanded}
                onClick={() => {
                  if (!expanded) void loadServedContext(row);
                  setOpen({ ...open, [row.prefix]: !expanded });
                }}
              >
                <span className="tag">
                  {row.total !== undefined
                    ? `Models (${row.models.length} of ${row.total})`
                    : row.models.length === 1
                      ? "Model (1)"
                      : `Models (${row.models.length})`}
                </span>
                <Icon name={expanded ? "chevron-down" : "chevron-right"} className="chevron" />
              </button>
            </div>
            {expanded ? (
              handles.length > 0 ? (
                <ul className="list nested">
                  {handles.map((handle) => {
                    const model = models.models.find((entry) => entry.handle === handle);
                    const declared = caps.models[handle];
                    const contextLabel = servedContextLabel(
                      servedCtx[handle],
                      declared?.contextWindow,
                    );
                    return (
                      <li key={handle}>
                        <div className="row static">
                          <span className="grow-text">
                            {model?.label ?? handle.slice(handle.indexOf("/") + 1)}
                            {declared?.vision ? <span className="tag muted">Vision</span> : null}
                            {declared?.thinking ? (
                              <span className="tag muted">Thinking</span>
                            ) : null}
                          </span>
                          {contextLabel ? (
                            <span className="muted small">{contextLabel}</span>
                          ) : null}
                          {row.capsFixed ? null : (
                            <button
                              type="button"
                              className="link"
                              onClick={() =>
                                setEditingModel({
                                  handle,
                                  label: model?.label ?? handle,
                                  baseUrl: row.meta || undefined,
                                  requiresKey: row.owned
                                    ? true
                                    : row.connection?.requires_api_key === true,
                                  caps: declared ?? null,
                                })
                              }
                            >
                              Edit
                            </button>
                          )}
                        </div>
                      </li>
                    );
                  })}
                </ul>
              ) : (
                <p className="muted pad">No models yet — edit the provider and add some.</p>
              )
            ) : null}
          </>
        ) : null}
      </li>
    );
  };

  const local = [...registryRows, ...connectionRows].filter((row) => row.scope === "local");
  const cloud = [...registryRows, ...connectionRows].filter((row) => row.scope === "cloud");

  return (
    <>
      <div className="pane-bar">
        <button type="button" className="link" onClick={() => setForm({ editing: null })}>
          <Icon name="plus" /> Add provider
        </button>
        <span className="spacer" />
        <button
          type="button"
          className="link"
          disabled={refreshing}
          onClick={() => void reconcile()}
          title="Ask every provider's endpoint what it serves now"
        >
          <Icon name="refresh" />
          {refreshing ? "Refreshing…" : "Refresh models"}
        </button>
      </div>

      {refreshing ? (
        <p className="pane-status" role="status">
          Asking {providers.length} {providers.length === 1 ? "endpoint" : "endpoints"} and the
          app-server what they serve…
        </p>
      ) : null}
      {report && !refreshing ? (
        <p className="pane-status" role="status">
          {report}
        </p>
      ) : null}

      {progress && !status ? <p className="muted pad">{progress}</p> : null}
      {status ? (
        <p className="warning small" role="alert">
          <span>{status}</span>
          <button type="button" className="link" onClick={() => void load()}>
            Try again
          </button>
        </p>
      ) : null}

      {/* The empty state waits for the load: while the list is still on its way this
         same frame used to say “Loading providers…” and “No providers yet — an agent
         has no model to answer with”, and a one-second fetch read as wiped state. */}
      {local.length === 0 && cloud.length === 0 && !progress ? (
        <ul className="list">
          <li className="muted pad">
            No providers yet — an agent has no model to answer with until you add one.
          </li>
        </ul>
      ) : null}
      {/* The fallback handle, above the list because it is about every provider at
          once: what an agent runs when the model it was given stops existing. */}
      <section className="pane-section">
        <p className="pane-section-title">Default model</p>
        {/* A fact, not an object: the handle is what the store holds, so it is the
            read-only row shape (label … value) with its one verb at the end. */}
        <ul className="list">
          <li className="row-between pad">
            <span className="muted">Model</span>
            <span className="grow-text row-value-end">
              {defaultModel ?? <span className="muted">None</span>}
            </span>
            <button
              type="button"
              className="link"
              onClick={() => setChoosingDefault(true)}
              disabled={!session.ready}
            >
              {defaultModel ? "Change" : "Set"}
            </button>
          </li>
        </ul>
        {defaultModel && !defaultModelPublished && !defaultModelServed ? (
          // Said here because nowhere else can it be said: no provider publishes this
          // handle and nothing serves it, so every fallback from now on is a no-op that
          // will answer success, and the handle on this row is the only sign of it.
          // *Both* halves are required: a model on a cloud connection is published by
          // nothing (the connection owns its list) and served, and that is a healthy
          // default, not a dead one.
          <p className="warning small" role="alert">
            No provider publishes this model any more, so nothing would be moved onto it.
          </p>
        ) : defaultModel && defaultHeldBack ? (
          // The mirror says it is served, because the endpoint does answer for it — the
          // operator is the one who said it should not be offered, and an agent moved
          // onto it would land on a model they had just excluded.
          <p className="warning small" role="status">
            You left it out on its provider, so it is not offered — tick it there or pick another
            fallback.
          </p>
        ) : defaultModel && defaultModelPublished && !defaultModelServed ? (
          // The other half: a model a provider publishes while its endpoint is not answering.
          // The default stands and will work when it does; saying nothing would leave the
          // operator trusting a fallback that is currently inert.
          <p className="warning small" role="status">
            Its provider is not serving it right now, so nothing can be moved onto it until it
            answers.
          </p>
        ) : null}
        <p className="section-copy">
          The fallback for a model that is no longer served. An agent that loses its model is moved
          onto it.
        </p>
      </section>

      {local.length > 0 ? (
        <section className="pane-section">
          <p className="pane-section-title">
            {cloud.length > 0 ? "Local providers" : "Providers"}
            <span className="count">{local.length}</span>
          </p>
          <ul className="list">{local.map(renderRow)}</ul>
        </section>
      ) : null}
      {cloud.length > 0 ? (
        <section className="pane-section">
          <p className="pane-section-title">
            Cloud providers<span className="count">{cloud.length}</span>
          </p>
          <ul className="list">{cloud.map(renderRow)}</ul>
        </section>
      ) : null}

      {other.length > 0 ? (
        <section className="pane-section">
          <p className="pane-section-title">
            Other models<span className="count">{other.length}</span>
          </p>
          <ul className="list">
            {other.map((entry) => (
              <li key={entry.id}>
                <div className="row static">
                  <span className="grow-text">{entry.label}</span>
                  <code className="muted small">{handleProvider(entry.handle)}</code>
                  <button
                    type="button"
                    className="link"
                    onClick={() =>
                      setEditingModel({
                        handle: entry.handle,
                        label: entry.label,
                        baseUrl: undefined,
                        requiresKey: false,
                        caps: caps.models[entry.handle] ?? null,
                      })
                    }
                  >
                    Edit
                  </button>
                </div>
              </li>
            ))}
          </ul>
          <p className="section-copy">
            Served by a connection the app-server holds or an endpoint seeded on its host.
          </p>
        </section>
      ) : null}

      {choosingDefault ? (
        <DefaultModelSheet
          models={models}
          published={providers.flatMap((provider) =>
            provider.models.map((model) => ({ prefix: provider.prefix, model })),
          )}
          heldBack={[...heldBack]}
          current={defaultModel}
          onPick={(handle) => void chooseDefault(handle)}
          onClose={() => setChoosingDefault(false)}
        />
      ) : null}

      {form ? (
        <ProviderFormSheet
          types={types}
          editing={form.editing}
          planAdded={
            planLogin !== null || connections.some((entry) => entry.id === planType?.connection)
          }
          onClose={() => {
            setForm(null);
            // A save the app-server refused kept the sheet open; its row now says why.
            void load();
          }}
          onConnected={(target) => {
            setForm(null);
            toast(`Connected ${target.type.label}.`);
            setPicker(target);
            void load();
          }}
          onSaved={(mod) => {
            setForm(null);
            toast(
              mod === "failed"
                ? SAVED_ON_RECONNECT
                : mod === "reload-pending"
                  ? SAVED_NO_AGENT
                  : SAVED_NOW,
              mod === "failed" ? "warn" : "ok",
            );
            void load();
            void models.refresh();
          }}
        />
      ) : null}

      {editingModel ? (
        <ModelEditSheet
          target={editingModel}
          onClose={() => setEditingModel(null)}
          onSaved={() => {
            setEditingModel(null);
            void load();
            void models.refresh();
          }}
        />
      ) : null}

      {picker ? (
        <ConnectionPickerSheet
          target={picker}
          onClose={() => {
            setPicker(null);
            // The plan's sheet signs in and out without a Save.
            if (picker.type.auth) {
              void load();
              void models.refresh();
            }
          }}
          onSaved={() => {
            setPicker(null);
            toast(SAVED_NOW);
            void load();
            void models.refresh();
          }}
        />
      ) : null}

      {editingConnection ? (
        <ConnectionSheet
          session={session}
          entry={editingConnection}
          onClose={() => setEditingConnection(null)}
          onSaved={() => {
            setEditingConnection(null);
            toast(SAVED_NOW);
            void load();
            void models.refresh();
          }}
        />
      ) : null}

      {confirmation.element}
    </>
  );
}

/**
 * The fields of a connection the app-server holds. `connect_provider` routes to
 * create-or-update keyed on the provider id, so re-issuing it with new fields IS
 * the edit — and only typed-in fields are sent, because a blank field reads as
 * *absent* and would clear a stored key.
 */
function ConnectionSheet({
  session,
  entry,
  onClose,
  onSaved,
}: {
  session: SessionApi;
  entry: ConnectionEntry;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [values, setValues] = useState<Record<string, string>>(() => {
    const initial: Record<string, string> = {};
    const url = connectionUrl(entry);
    if (url) initial.baseUrl = url;
    return initial;
  });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      const fields = Object.fromEntries(
        Object.entries(values).filter(([, value]) => value.trim() !== ""),
      );
      await session.request("connect_provider", {
        target: "local",
        provider_id: entry.id,
        fields,
      });
      onSaved();
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet
      title={entry.display_name}
      size="compact"
      status={error}
      onClose={onClose}
      actions={
        <>
          <button type="button" className="button ghost" onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="button" disabled={busy} onClick={() => void save()}>
            {busy ? "Saving…" : "Save"}
          </button>
        </>
      }
    >
      <p className="muted small">
        This connection belongs to the app-server, so its fields are theirs, and it discovers its
        own models.
      </p>
      {(entry.fields ?? []).map((field) => (
        <label className="field" key={field.key}>
          {field.label}
          <input
            type={field.secret ? "password" : "text"}
            placeholder={field.secret ? KEEP_STORED_HINT : (field.placeholder ?? "")}
            value={values[field.key] ?? ""}
            onChange={(event) => setValues({ ...values, [field.key]: event.target.value })}
          />
        </label>
      ))}
    </Sheet>
  );
}
