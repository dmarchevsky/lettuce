import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import type {
  AgentListResponseMessage,
  AgentRetrieveResponseMessage,
  ConnectProviderResponseMessage,
  ConversationRetrieveResponseMessage,
  DisconnectProviderResponseMessage,
  ExecuteCommandResponseMessage,
  ListInDirectoryResponseMessage,
  ReadFileResponseMessage,
  SkillDisableResponseMessage,
  SkillEnableResponseMessage,
  WriteFileResponseMessage,
  WsProtocolMessage,
} from "@letta-ai/letta-code/app-server-protocol";
import type { ServerWebSocket } from "bun";
import { type Context, Hono } from "hono";
import { serveStatic } from "hono/bun";
import {
  installAgentSkills,
  readSkillTree,
  SERVING_WEB_APPS_SKILL,
  skillsForAgentAppBlock,
} from "./agent-skills.ts";
import { AgentAncestry } from "./agents/ancestry.ts";
import {
  AgentAutoArchiveStore,
  type AutoArchiveSweepDeps,
  type AutoArchiveSweepSummary,
  parseAutoArchiveSetting,
  runAutoArchiveSweep,
} from "./agents/auto-archive.ts";
import {
  AvatarImageLibrary,
  AvatarRecentGlyphs,
  declaredAvatarSizeViolation,
  deleteFace,
  listFaces,
  MAX_AVATAR_IMAGE_BYTES,
  readAvatarBody,
} from "./agents/avatar-library.ts";
import { AgentAvatarStore, isAvatarImageId, parseAvatarPref } from "./agents/avatar-prefs.ts";
import { AgentFacts } from "./agents/facts.ts";
import { AgentIdList, isAgentId } from "./agents/id-list.ts";
import { AgentStepLimitStore, parseStepLimit } from "./agents/step-limit.ts";
import {
  AgentToolAccessStore,
  agentsWhere,
  inheritAccess,
  parseToolAccess,
} from "./agents/tool-access.ts";
import { checkUpgradeOrigin, isLoopbackHostname } from "./auth/origin.ts";
import { AttemptLockout, PasswordStore } from "./auth/password.ts";
import { checkRequestOrigin } from "./auth/request-origin.ts";
import { resolveSession } from "./auth/resolve-session.ts";
import { registerSignInRoutes } from "./auth/routes.ts";
import {
  buildSessionCookie,
  clearSessionCookie,
  encodeSession,
  type SessionPayload,
} from "./auth/session-cookie.ts";
import { SessionEpoch } from "./auth/session-epoch.ts";
import { GoogleSignIn, registerGoogleSignInRoutes } from "./auth/signin-google.ts";
import { registerChannelRoutes } from "./channels/routes.ts";
import { ChatGptLogin, createLoginFileIo } from "./chatgpt/login.ts";
import {
  CHATGPT_CONNECTION,
  CHATGPT_HANDLE_PREFIX,
  ChatGptProviderSync,
} from "./chatgpt/provider-sync.ts";
import { type ChatGptUsageResponse, registerChatGptRoutes } from "./chatgpt/routes.ts";
import { createProviderSwitch, createWorkerSwitch } from "./chatgpt/switch.ts";
import { registerClaudeRoutes } from "./claude/routes.ts";
import { type ClaudeFileIo, reapplyClaudeSettings } from "./claude/service.ts";
import { CodexProxy, codexProxyBaseUrl } from "./codex/chatgpt/proxy.ts";
import { AGENT_POLICY_MOD_PATH, renderAgentPolicyMod } from "./codex/policy-mod.ts";
import { registerCodexRoutes } from "./codex/routes.ts";
import { type CodexFileIo, reapplyCodexSettings } from "./codex/service.ts";
import { ResponseCompressor } from "./compress.ts";
import {
  agentAppsBootLine,
  type BffConfig,
  chatGptWritable,
  enabledFeatureNames,
  googleWritesAllowed,
  loadConfig,
  signinHasAddress,
  signinLabel,
  unauthenticatedAgentAppsNotice,
} from "./config.ts";
import { ConversationDeletions } from "./conversations/deletions.ts";
import {
  CODING_MARKER_LEGACY_PATH,
  CODING_MARKER_PATH,
  type CodingMarker,
  type Component,
  deploymentComponents,
  parseCodingMarker,
} from "./deployment.ts";
import { registerDreamRoutes } from "./dream/routes.ts";
import { errorMessage } from "./errors.ts";
import { contentDisposition } from "./files/content-disposition.ts";
import { inlineContentType } from "./files/content-type.ts";
import { guardDownload } from "./files/download.ts";
import { registerFilesRoutes } from "./files/routes.ts";
import {
  declaredSizeViolation,
  MAX_UPLOAD_BYTES,
  putWorkspaceFile,
  readUploadBody,
  uploadViolation,
} from "./files/upload.ts";
import {
  type GitRouteResult,
  gitCommitResponse,
  gitLogResponse,
  gitRepoResponse,
} from "./git/routes.ts";
import { checkGitAvailability, runGit } from "./git/service.ts";
import { createGoogleFsIo } from "./google/fs-io.ts";
import type { LostAccessPort } from "./google/lost-access.ts";
import { registerGoogleRoutes } from "./google/routes.ts";
import { GoogleService } from "./google/service.ts";
import {
  availableGoogleTools,
  GOOGLE_TOOLS_MOD_PATH,
  googleHandlers,
  googleToolsHiddenAt,
} from "./google/tools.ts";
import {
  DEFAULT_HTTP_CAPACITY,
  DEFAULT_HTTP_REFILL_PER_SECOND,
  HttpRateLimiter,
} from "./http-rate-limit.ts";
import { IMAGES_MOD_PATH, renderImagesMod } from "./images/mod.ts";
import { registerImagesRoutes } from "./images/routes.ts";
import { generateImageTool, ImagesSettingsStore, imageModelsTool } from "./images/service.ts";
import { imagesConfigured } from "./images/settings.ts";
import { handleInternalTools, isLoopback } from "./internal-tools/http.ts";
import { type ModsIo, type RenderedMod, syncMods } from "./internal-tools/install.ts";
import { readRenamed } from "./internal-tools/legacy.ts";
import { MODS_DIR, renderToolsMod } from "./internal-tools/mod.ts";
import { MOD_DIAGNOSTICS_PATH } from "./internal-tools/mod-diagnostics.ts";
import type { ToolHandler } from "./internal-tools/types.ts";
import { McpCredentialsStore, publicMcpServers, withCredentials } from "./mcp/credentials.ts";
import {
  ensureMcpServers,
  loadMcpServers,
  type McpIo,
  saveMcpServersFromEditor,
  updateMcpServers,
} from "./mcp/service.ts";
import { InvalidMcpServersError, SettingsUnreadableError } from "./mcp/settings.ts";
import { MCP_SKILL_NAME } from "./mcp/skill.ts";
import { McpCatalog } from "./mcp-bridge/catalog.ts";
import { mcpClient } from "./mcp-bridge/client.ts";
import { BRIDGE_TOOL_SPECS, bridgeHandlers, MCP_BRIDGE_MOD_PATH } from "./mcp-bridge/tools.ts";
import { registerPiRoutes } from "./pi/routes.ts";
import type { PiRunMeta } from "./pi/runner.ts";
import { PI_TOOL_NAMES, PI_TOOL_SPECS, PiService } from "./pi/service.ts";
import { installProcessGuards } from "./process-guards.ts";
import { filterServedModels } from "./providers/allowlist.ts";
import { DefaultModelStore } from "./providers/default-model.ts";
import { ModelFallback } from "./providers/fallback.ts";
import { reconcileProviders } from "./providers/reconcile.ts";
import { registerProviderRoutes } from "./providers/routes.ts";
import { ServedContextCache } from "./providers/served-context.ts";
import { ProviderSight } from "./providers/sight.ts";
import { ModelCapsStore } from "./providers/store.ts";
import {
  buildProviderModGroups,
  PROVIDERS_MOD_PATH,
  parseRegisteredProviderIds,
  parseVisionProviders,
  renderProvidersMod,
} from "./providers/vision.ts";
import { AgentNames } from "./push/agent-names.ts";
import { ApprovalWatcher } from "./push/approval-watcher.ts";
import { notify } from "./push/notify.ts";
import { registerPushRoutes } from "./push/routes.ts";
import { configureWebPush } from "./push/send.ts";
import { PushSubscriptionStore } from "./push/store.ts";
import { TurnOutcomeWatcher } from "./push/turn-watcher.ts";
import { createTaskLogStore } from "./runs/task-logs.ts";
import { registerTaskRunRoutes } from "./runs/task-routes.ts";
import { hardenedResponse, securityHeaders } from "./security-headers.ts";
import { parseScopeKey, scopeKeyOf } from "./session/buffer.ts";
import {
  accounting,
  agentModelHandle,
  ContextSizer,
  ContextSizeStore,
  contextBudget,
} from "./session/context-size.ts";
import {
  ContextWatchdog,
  conversationOwnWindow,
  effectiveContextLimit,
} from "./session/context-watchdog.ts";
import { WORKSPACE_ROOT, workspaceViolation } from "./session/protocol.ts";
import { SessionRegistry, type SessionUser } from "./session/registry.ts";
import { StepLimitWatchdog } from "./session/step-limit-watchdog.ts";
import { symlinkViolation } from "./session/symlink-guard.ts";
import { TurnErrorLog } from "./session/turn-errors.ts";
import { JsonUsageDisk, TurnUsageLog } from "./session/turn-usage.ts";
import { drainActiveTurns } from "./shutdown.ts";
import {
  readSkillContent,
  SkillContentMissingError,
  SkillContentRefusedError,
} from "./skills/content.ts";
import { hostSkillFs, upstreamSkillFs } from "./skills/fs.ts";
import { InvalidSkillScopeError, SkillCatalog } from "./skills/service.ts";
import { listSystemCron, withTopLevelOwners } from "./system-cron.ts";
import { UpdateChecker } from "./updates/check.ts";
import { registerUpdatesRoutes } from "./updates/routes.ts";
import { UpdateSettingsStore } from "./updates/settings.ts";
import { remoteAppServerNotice, UpstreamConnection } from "./upstream/connection.ts";
import {
  type FileResponse,
  fileCommand,
  type SentFileCommand,
  type UpstreamFileSend,
} from "./upstream/file-read-limit.ts";
import { readUiVersion } from "./version.ts";
import { ddgCaller } from "./web-tools/ddg.ts";
import { loadWebToolsSettings, retireSeededDdgMcp } from "./web-tools/install.ts";
import { renderWebToolsMod, WEB_TOOLS_MOD_PATH } from "./web-tools/mod.ts";
import { registerWebToolsRoutes } from "./web-tools/routes.ts";
import { fetchWebpage, type WebToolsBackends, webSearch } from "./web-tools/service.ts";

const config: BffConfig = loadConfig();
/** This build's release tag (see the `VERSION` file and CLAUDE.md). */
const uiVersion = readUiVersion();
const secureCookies = config.publicOrigin.startsWith("https://");

// Push is fully optional (see `config.push`'s doc comment) — null when the
// three VAPID settings aren't configured, same "degrade silently, run
// without it" pattern this repo already uses for the sandbox backend.
const pushStore = config.push
  ? new PushSubscriptionStore(config.push.subscriptionsFile, (error) =>
      log(`Push subscription persist failed: ${errorMessage(error)}`),
    )
  : null;
if (config.push) configureWebPush(config.push);
const agentPins = new AgentIdList(config.pinnedAgentsFile, (error) =>
  log(`Pinned agents persist failed: ${errorMessage(error)}`),
);
const agentArchive = new AgentIdList(config.archivedAgentsFile, (error) =>
  log(`Archived agents persist failed: ${errorMessage(error)}`),
);
const agentToolAccess = new AgentToolAccessStore(config.agentToolAccessFile, (error) =>
  log(`Agent tool access persist failed: ${errorMessage(error)}`),
);
const agentStepLimits = new AgentStepLimitStore(config.agentStepLimitFile, (error) =>
  log(`Agent step limit persist failed: ${errorMessage(error)}`),
);
const agentAutoArchive = new AgentAutoArchiveStore(config.agentAutoArchiveFile, (error) =>
  log(`Agent auto-archive persist failed: ${errorMessage(error)}`),
);
const agentAvatars = new AgentAvatarStore(config.avatarPrefsFile, (error) =>
  log(`Agent avatar preferences persist failed: ${errorMessage(error)}`),
);
// Uploaded faces and the sheet's recent glyphs — see `agents/avatar-library.ts`.
// Both are lazy about their directory, so booting without them is booting with
// every face back to its letter.
const avatarImages = new AvatarImageLibrary(config.avatarImageDir);
const avatarRecents = new AvatarRecentGlyphs(config.avatarRecentsFile, (error) =>
  log(`Avatar recents persist failed: ${errorMessage(error)}`),
);
// A call with no agent id (an agent shell's curl) gets the default: this is availability, not a boundary.
const googleAccessFor = (agentId: string | null) =>
  agentId ? agentToolAccess.get(agentId).google : "full";
// A subagent's own id is in no stored entry, so what it may start is decided by
// its ancestors too — letta-code tags every spawned subagent `parent:<id>`.
// Both ports ask about the same agents, so they share one retrieval.
const agentFacts = new AgentFacts(async (agentId) => {
  const response = await upstream.request<AgentRetrieveResponseMessage>(
    { type: "agent_retrieve", request_id: `bff-agent-${randomUUID()}`, agent_id: agentId },
    10_000,
  );
  return response.success
    ? { name: response.agent?.name ?? null, tags: response.agent?.tags ?? [] }
    : { name: null, tags: [] };
});
const agentAncestry = new AgentAncestry(async (agentId) => (await agentFacts.get(agentId)).tags);
const workerAccessFor = async (agentId: string) =>
  inheritAccess(await agentAncestry.chain(agentId), (id) => agentToolAccess.get(id));
// Push titles name the agent. Looked up through the permanent connection and
// cached; a failed lookup falls back to "Lettuce" rather than delaying the push.
const agentNames = new AgentNames(async (agentId) => (await agentFacts.get(agentId)).name);
const turnOutcomeWatcher = pushStore ? new TurnOutcomeWatcher(pushStore, log, agentNames) : null;
const approvalWatcher = pushStore ? new ApprovalWatcher(pushStore, log, agentNames) : null;
const turnErrors = new TurnErrorLog();
const turnUsage = new TurnUsageLog(
  () => new Date(),
  new JsonUsageDisk(config.contextUsageFile, (error) =>
    log(`context usage file not saved: ${errorMessage(error)}`),
  ),
);
/**
 * Which conversations the user has deleted (see `conversations/deletions.ts`). The app-server has
 * no delete verb and upstream refused one, so this is the whole of it: a record (so every device
 * stops listing the conversation and nothing may be addressed to it) plus one marker per
 * conversation in the queue the app-server's own start-up step drains before its store reads the
 * tree. Nothing here is ever sent upstream.
 */
const conversationDeletions: ConversationDeletions = new ConversationDeletions({
  recordFile: config.deletedConversationsFile,
  queueDir: config.purgeQueueDir,
  // The one thing that knows whether a conversation is answering, from any device or none.
  isResponding: (_agentId: string, conversationId: string): boolean =>
    registry.activeScopes().some((scope) => scope.conversation_id === conversationId),
  log,
});
// A turn that was in flight when its conversation was deleted still finishes upstream. It is
// announced to nobody: the conversation is gone from every device, and a push naming it would be
// the one way it came back (`push/turn-watcher.ts`).
turnOutcomeWatcher?.suppressDeleted((scopeKey) =>
  conversationDeletions.has(parseScopeKey(scopeKey)[1]),
);
/** Set just below, once the connection it needs exists. */
let contextWatchdog: ContextWatchdog | null = null;
let stepLimitWatchdog: StepLimitWatchdog | null = null;
/** Set where the served-model mirror exists; moves stranded scopes to the default. */
let modelFallback: ModelFallback | null = null;

function log(message: string): void {
  console.log(`[bff] ${new Date().toISOString()} ${message}`);
}

/** Conversations sized since this process started; the oldest is forgotten first. */
const SIZED_SCOPES_MAX = 500;
const sizedConversations = new Set<string>();

/**
 * The window in force is a per-conversation fact that only ever got retuned at
 * agent scope, so a conversation nobody has opened since a bad value was written
 * keeps it forever. First sight of a scope is the cheap moment to check it: one
 * background pass per conversation, before its first turn can outrun its own
 * compaction point, and never in a turn's way.
 */
function sizeConversationOnSight(frame: WsProtocolMessage): void {
  const runtime = (frame as { runtime?: unknown }).runtime as
    | { agent_id?: unknown; conversation_id?: unknown }
    | undefined;
  const agentId = typeof runtime?.agent_id === "string" ? runtime.agent_id : null;
  const conversationId =
    typeof runtime?.conversation_id === "string" ? runtime.conversation_id : null;
  if (!agentId || !conversationId || conversationId === "default") return;
  if (sizedConversations.has(conversationId)) return;
  sizedConversations.add(conversationId);
  while (sizedConversations.size > SIZED_SCOPES_MAX) {
    const oldest = sizedConversations.values().next().value;
    if (oldest === undefined) break;
    sizedConversations.delete(oldest);
  }
  void contextSizer.ensureConversation(agentId, conversationId).catch(() => false);
}

/** One frame from the app-server, as every BFF consumer and then the browsers see it. */
function handleFrame(frame: WsProtocolMessage): void {
  // Before the fan-out: a browser refetches usage when it sees a usage
  // delta, and must find this step already counted.
  turnUsage.observe(frame);
  contextWatchdog?.observe(frame);
  stepLimitWatchdog?.observe(frame);
  if (frame.type === "runtime_start_response") sizeConversationOnSight(frame);
  if (frame.type === "update_model_response" && frame.success === true) {
    // A switch is the one moment a scope's window is known to be the *previous*
    // model's: upstream either preserves it or writes the new model's raw size,
    // never the window our arithmetic aims compaction at. Fire-and-forget like the
    // sizing pass above — a slow engine costs a round-trip, never the switch.
    const runtime = frame.runtime as { agent_id?: unknown; conversation_id?: unknown } | undefined;
    const agentId = typeof runtime?.agent_id === "string" ? runtime.agent_id : null;
    const conversationId =
      typeof runtime?.conversation_id === "string" ? runtime.conversation_id : null;
    if (agentId) {
      void contextSizer.retuneAfterModelSwitch(agentId, conversationId).catch(() => false);
    }
  }
  if (frame.type === "conversation_retrieve_response") healConversationOnSight(frame);
  const sightUpdate = providerSight.observe(frame);
  // Every handle this process has ever seen served is what the fallback is allowed
  // to move an agent off (`providers/fallback.ts`). Fed before any heal, so the
  // first list of a cold start arms it and nothing before it can.
  modelFallback?.observe(handlesInMirror());
  // After the mirror saw the whole list: browsers do not get what was unticked.
  registry.handleUpstreamFrame(filterServedModels(frame, modelCaps.hiddenModels()));
  turnErrors.observe(frame);
  turnOutcomeWatcher?.observe(frame, (scopeKey) => registry.isScopeWatched(scopeKey));
  approvalWatcher?.observe(frame, (scopeKey) => registry.isScopeWatched(scopeKey));
  if (sightUpdate.modelsMayHaveChanged) {
    // A relayed connect/disconnect: re-fetch both lists, then re-render.
    void resyncMods("model list may have changed", {
      refreshCatalog: false,
      refreshProviders: true,
    }).catch(() => {});
    void modelFallback?.heal("a connection changed").catch(() => {});
  } else if (sightUpdate.modelsChanged) {
    void resyncMods("model list changed", { refreshCatalog: false }).catch(() => {});
    // The mirror just moved, so this is the moment a model that went away is provably
    // gone — which is what a fallback pass needs, and why it is here rather than timed.
    void modelFallback?.heal("model list changed").catch(() => {});
  }
}

/** Every `prefix/model` handle on the mirror right now. */
function handlesInMirror(): string[] {
  const handles: string[] = [];
  for (const [prefix, models] of providerSight.servedSnapshot()) {
    for (const model of models) handles.push(`${prefix}/${model.id}`);
  }
  return handles;
}

/**
 * A conversation the BFF just relayed, whose own model is gone: move it to the
 * default. Opening a thread is when a dead handle stops being a stored fact and
 * becomes the model about to be asked to answer (`providers/fallback.ts`).
 */
function healConversationOnSight(frame: WsProtocolMessage): void {
  const conversation = (frame as { conversation?: unknown }).conversation as
    | Record<string, unknown>
    | undefined;
  if (!conversation || !modelFallback) return;
  const agentId = typeof conversation.agent_id === "string" ? conversation.agent_id : "";
  const conversationId = typeof conversation.id === "string" ? conversation.id : "";
  const handle = typeof conversation.model === "string" ? conversation.model : null;
  if (!agentId || !conversationId) return;
  void modelFallback.healConversation(agentId, conversationId, handle).catch(() => null);
}

// ── The ChatGPT sign-in ─────────────────────────────────────────────────────
// One login for Codex workers and the ChatGPT plan provider, on the `bff-auth`
// volume because agent shells can read everything under LETTA_STATE_DIR.

const chatGptLogin = new ChatGptLogin({
  io: createLoginFileIo(config.signinDir),
  log,
  onChange: () => chatGptSync.settle(),
});
const codexProxySwitch = createWorkerSwitch(config.signinDir);
const chatGptSync = new ChatGptProviderSync({
  login: chatGptLogin,
  enabled: createProviderSwitch(config.signinDir),
  isReady: () => upstream.isReady(),
  async connect(oauthConfig) {
    const response = await upstream.request<ConnectProviderResponseMessage>({
      type: "connect_provider",
      request_id: `bff-connect-${randomUUID()}`,
      target: "local",
      provider_id: CHATGPT_CONNECTION,
      fields: {},
      oauth_config: oauthConfig,
    });
    if (!response.success) throw new Error(response.error || "ChatGPT plan: connect failed");
  },
  disconnect: () => disconnectProvider(CHATGPT_CONNECTION),
  async isConnected() {
    try {
      await providerSight.refresh();
    } catch {
      return true;
    }
    return providerSight.isConnected(CHATGPT_HANDLE_PREFIX);
  },
  tokenRefused: () =>
    readPlanUsage(true).then(
      (response) => response.error?.code === "unauthorized",
      () => false,
    ),
  async onDisconnected() {
    // The mirror has to know the models are gone first; nobody waits on the moves.
    await providerSight.refresh().catch(() => {});
    void modelFallback?.heal("ChatGPT plan disconnected").catch(() => {});
  },
  log,
});
// A token lives 10 days and is renewed with two left (`chatgpt/provider-sync.ts`).
setInterval(() => chatGptSync.settle(chatGptSync.check()), 60 * 60 * 1000);

/** The plan's limits, asked of ChatGPT by the app-server with the token it was given. */
function readPlanUsage(fresh: boolean): Promise<ChatGptUsageResponse> {
  return upstream.request<ChatGptUsageResponse>({
    type: "chatgpt_usage_read",
    request_id: `bff-chatgpt-usage-${randomUUID()}`,
    target: "local",
    ...(fresh ? { force_refresh: true } : {}),
  });
}

/** How long a status answer waits to count agents: Bun drops a request at 10 s without one. */
const AGENTS_LEFT_TIMEOUT_MS = 5_000;

/** How many agents are still on the plan, once a sign-out under way has moved what it can. */
async function planAgentsLeft(): Promise<number | null> {
  if (!upstream.isReady() || !modelFallback) return null;
  const fallback = modelFallback;
  const count = chatGptSync
    .reconcile()
    .then(() => fallback.countOn(CHATGPT_HANDLE_PREFIX))
    .catch(() => null);
  return Promise.race([count, Bun.sleep(AGENTS_LEFT_TIMEOUT_MS).then(() => null)]);
}

async function disconnectProvider(providerId: string): Promise<void> {
  const response = await upstream.request<DisconnectProviderResponseMessage>({
    type: "disconnect_provider",
    request_id: `bff-disconnect-${randomUUID()}`,
    target: "local",
    provider_id: providerId,
  });
  if (!response.success) throw new Error(response.error || `${providerId}: disconnect failed`);
}

// ── The one permanent upstream connection ────────────────────────────────────
// Opened here at boot, before any browser exists, and never closed. This is
// also what starts the app-server's process services (cron scheduler, Telegram
// adapters), which only boot on first client attach.

const upstream = new UpstreamConnection({
  url: config.appServerUrl,
  // null/undefined keeps today's container shape: loopback, no auth header at all.
  authToken: config.appServerToken,
  onFrame: (upstreamFrame: WsProtocolMessage) => {
    // A turn the step-limit watchdog stopped is reported as upstream's own cap
    // would report it, so every consumer reads the rewritten finish.
    for (const frame of stepLimitWatchdog?.translate(upstreamFrame) ?? [upstreamFrame]) {
      handleFrame(frame);
    }
  },
  onStateChange: (state, info) => {
    log(`Upstream state: ${state}`);
    registry.broadcastUpstreamState(state, info);
    if (state === "connected") {
      chatGptSync.reconnected();
      skillCatalog.reset();
      // Whatever a step-limit stop was waiting for is gone with the old socket:
      // its turn's finish was either consumed or lost, and a stop kept across
      // the gap would rewrite the next cancelled finish in that conversation.
      stepLimitWatchdog?.reset();
      void installShippedSkills();
      // One after another: each of these rewrites the shared MCP list, and two
      // read-modify-writes at once would drop one's change.
      void ensureMcpServers(mcpIo, log)
        .then((servers) => log(`MCP: ${servers.length} shared server(s) configured`))
        .catch((error) => log(`MCP: could not sync shared servers: ${errorMessage(error)}`))
        .then(() => retireSeededDdgMcp(codexIo, mcpIo))
        .then(
          (removed) => removed && log("MCP: removed duckduckgo — web search is a native tool now"),
        )
        .catch((error) => log(`MCP: could not retire duckduckgo: ${errorMessage(error)}`))
        .then(() => googleService.reapply())
        .catch((error) => log(`Google: could not re-render config: ${errorMessage(error)}`))
        .then(() => resyncMods("connected", { refreshCatalog: true, refreshProviders: true }))
        .catch(() => {});
      void reapplyCodexSettings(codexIo, {
        profileEnabled: config.features.codex,
        proxyBaseUrl: codexProxyBaseUrl(config.port),
      })
        .then((applied) => applied && log("Codex: re-rendered config from saved settings"))
        .catch((error) => log(`Codex: could not re-render config: ${errorMessage(error)}`));
      void reapplyClaudeSettings(claudeIo, { profileEnabled: config.features.claude })
        .then((applied) => applied && log("Claude Code: re-rendered config from saved settings"))
        .catch((error) => log(`Claude Code: could not re-render config: ${errorMessage(error)}`));
      void checkCodingMarker().catch((error) =>
        log(`Coding CLIs: could not read the install marker: ${errorMessage(error)}`),
      );
      // Arm the auto-archive schedule (idempotent: a reconnect never stacks timers).
      armAutoArchiveSweeper();
      // Last of the connect passes: it reads the agents as they now are and
      // writes each one's context window. Off the critical path on purpose — the
      // caps it works from come from this process's own store, not from the mod,
      // so nothing waits on it.
      void contextSizer
        .applyAll()
        .then((summary) => log(summary))
        .catch((error) => log(`context sizing: ${errorMessage(error)}`));
    }
  },
  log,
});

// Boot-time honesty about a remote app-server: an unauthenticated socket to
// another host is refused, and even an authenticated one loses everything that
// calls back into the BFF over loopback. Say it once here rather than let the
// operator discover it as a silent 401 and five missing tools.
const remoteAppServerLine = remoteAppServerNotice(config.appServerUrl, config.appServerToken);
if (remoteAppServerLine) {
  // No token means the socket will be refused — that is a warning. With a token
  // the connection works and the line is the honest footnote about what is
  // missing anyway, so it must not shout.
  log(`${config.appServerToken ? "note:" : "WARNING:"} ${remoteAppServerLine}`);
}

const registry = new SessionRegistry(upstream, config.frameBufferSize, log, undefined, undefined, {
  cacheRuntimeStart: config.runtimeStartCache,
  deletions: conversationDeletions,
});

// Compacts a conversation the app-server's own pressure trigger cannot save —
// see `session/context-watchdog.ts` for why the declared window is not enough.
contextWatchdog = new ContextWatchdog({
  ratio: config.contextWatchdogRatio,
  usage: turnUsage,
  upstream,
  log,
  // Measure a conversation against the room the sizer worked out for it when it
  // knows one: an inflated window would otherwise hide a full conversation from
  // the ratio, which is how one ends up over its compaction point unnoticed.
  compactPoint: (agentId, conversationId) =>
    contextSizer.compactPointFor(
      conversationId && conversationId !== "default"
        ? `conv:${conversationId}`
        : `agent:${agentId}`,
    ),
});

// Stops a turn at its agent's step limit (Agent → General) — see
// `session/step-limit-watchdog.ts` for why the BFF does it and not letta-code.
stepLimitWatchdog = new StepLimitWatchdog({
  limitFor: (agentId) => agentStepLimits.get(agentId),
  upstream,
  log,
});

// Auto-archive (`agents/auto-archive.ts`): archive each configured agent's
// past-age / over-cap open conversations. The BFF runs it because it owns the
// one always-up upstream socket the list and the archive verb ride on; the
// busy skip reuses the registry's activity snapshot, the same one the
// deletion guard reads.
const autoArchiveSweep: AutoArchiveSweepDeps = {
  upstream: {
    isReady: () => upstream.isReady(),
    request: (command, timeoutMs) => upstream.request(command, timeoutMs),
  },
  rules: () => agentAutoArchive.all(),
  busyConversationIds: (agentId) =>
    new Set(
      registry
        .activeScopes()
        .filter((scope) => scope.agent_id === agentId)
        .map((scope) => scope.conversation_id),
    ),
  onArchived: (conversationId) => registry.broadcastConversationArchived(conversationId),
  log,
};

let autoArchivePassRunning = false;
async function runAutoArchivePass(why: string): Promise<AutoArchiveSweepSummary | null> {
  // A slow pass plus a route hit must not run two sweeps at once: the counts
  // would double and every nudge would fire twice. The flag guards the one
  // door every caller enters — the timers and the loopback route alike.
  if (autoArchivePassRunning) {
    log(`Auto-archive (${why}): a pass is already running — skipped`);
    return null;
  }
  autoArchivePassRunning = true;
  try {
    const summary = await runAutoArchiveSweep(autoArchiveSweep);
    if (summary.swept > 0 || summary.archived > 0) {
      log(
        `Auto-archive (${why}): swept ${summary.swept} agent(s), ` +
          `archived ${summary.archived} conversation(s)`,
      );
    }
    return summary;
  } catch (error) {
    log(`Auto-archive (${why}): ${errorMessage(error)}`);
    return null;
  } finally {
    autoArchivePassRunning = false;
  }
}

/**
 * One timer pair, created once: a reconnect must not stack intervals on the
 * one schedule. The first pass waits 30 s after the connection is first ready
 * — long enough that the connect-time passes above have settled — and the
 * hourly one rides the same arm.
 */
let autoArchiveArmed = false;
function armAutoArchiveSweeper(): void {
  if (autoArchiveArmed) return;
  autoArchiveArmed = true;
  setTimeout(() => {
    void runAutoArchivePass("first pass after connect");
    setInterval(() => void runAutoArchivePass("hourly"), 60 * 60 * 1000);
  }, 30_000);
}

// Context sizes the operator typed, and the window they imply for letta-code.
// Everything the Context sheet shows about compaction comes from this pair —
// see `session/context-size.ts` for why the window is derived rather than typed.
const contextSizes = new ContextSizeStore(config.contextSizeFile, (error) =>
  log(`context size file not saved: ${errorMessage(error)}`),
);
const contextSizer = new ContextSizer(
  { upstream, caps: () => modelCaps.models(), log },
  contextSizes,
);

/**
 * The model in force for a scope, the way the model picker resolves it: the
 * conversation's own override first, then the agent's.
 */
function modelHandleFrom(
  conversation: ConversationRetrieveResponseMessage | null,
  agent: unknown,
): string | null {
  const model = conversation?.conversation?.model;
  if (typeof model === "string" && model) return model;
  return agentModelHandle(agent);
}

/** Same, for a caller holding nothing but the ids. */
async function modelHandleFor(
  agentId: string,
  conversationId: string | null,
): Promise<string | null> {
  let conversation: ConversationRetrieveResponseMessage | null = null;
  if (conversationId && conversationId !== "default") {
    conversation = await upstream
      .request<ConversationRetrieveResponseMessage>(
        {
          type: "conversation_retrieve",
          request_id: `bff-sizer-conv-${randomUUID()}`,
          conversation_id: conversationId,
        },
        10_000,
      )
      .catch(() => null);
  }
  const agent = await upstream.request<AgentRetrieveResponseMessage>(
    { type: "agent_retrieve", request_id: `bff-sizer-agent-${randomUUID()}`, agent_id: agentId },
    10_000,
  );
  return modelHandleFrom(conversation, agent.success ? (agent.agent ?? null) : null);
}

// Skills this repo ships to every agent (docker/agent-skills), installed into
// the app-server's global skills directory on each connect — see
// `agent-skills.ts` for why this is not a bind mount. The files travel in the
// bff image at the same relative path as in the repo, so dev works unchanged.
const agentSkillsDir =
  process.env.AGENT_SKILLS_DIR ?? new URL("../../docker/agent-skills", import.meta.url).pathname;
/**
 * What this process has already written, keyed by path and content. A reconnect
 * to an app-server that never stopped does not need every skill file again, and
 * a reconnect pass is exactly when a turn is waiting. A state directory replaced
 * under a running BFF is re-synced on the BFF's next restart — the same restart
 * that drops this record.
 */
const shippedSkillsWritten = new Set<string>();

/**
 * Which skills are ours rather than the operator's, for `/api/skills`. Read once:
 * the shipped set is baked into the image, and reading the whole tree — every
 * file's contents, synchronously — on each list was a pause on the event loop
 * for a set of names that cannot change while the process runs.
 */
const managedSkillNames = new Map<string, string>([
  ...readSkillTree(agentSkillsDir).map(
    (file) => [file.path.split("/")[0] ?? "", "this app"] as const,
  ),
  [MCP_SKILL_NAME, "Settings → MCP"],
]);
async function installShippedSkills(): Promise<void> {
  // With no port block published, the serving skill says so instead of naming ports
  // no agent can use — it can only be overwritten, never taken back (no delete verb
  // in the file protocol), so the swap has to happen on every connect. Say which way
  // it went: "why does the agent keep talking about ports" is otherwise undiagnosable.
  const files = skillsForAgentAppBlock(readSkillTree(agentSkillsDir), config.agentApps.published);
  await installAgentSkills(
    files,
    async (path, content) => {
      const written = `${path}|${createHash("sha256").update(content).digest("base64url")}`;
      if (shippedSkillsWritten.has(written)) return;
      const response = await upstream.request<WriteFileResponseMessage>({
        type: "write_file",
        path,
        content,
        request_id: `bff-skill-${randomUUID()}`,
      });
      if (response?.success !== true) throw new Error(response?.error ?? "write_file failed");
      shippedSkillsWritten.add(written);
      // Said here, not before the loop: this runs on every `connected`, so a line
      // printed outside the write would claim a swap that the dedup skipped. And the
      // swap is worth a line because the file protocol can never take it back.
      if (!config.agentApps.published && path.endsWith(`${SERVING_WEB_APPS_SKILL}/SKILL.md`)) {
        log(`Agent skills: wrote ${SERVING_WEB_APPS_SKILL} saying the port block is not published`);
      }
    },
    log,
  );
}

/**
 * The BFF's own upstream round trip, with a `request_id` mint so a retried read can
 * ask again as a new request — see `upstream/file-read-limit.ts`, which owns the
 * one rule for what an answered file command means.
 */
const fileSend: UpstreamFileSend = {
  request: <T extends FileResponse>(payload: SentFileCommand) => upstream.request<T>(payload),
  newRequestId: () => `bff-file-${randomUUID()}`,
};

// Codex workers' files, reached through the app-server like every other file
// the BFF touches — see `codex/settings.ts`. Only these routes (and the
// `channels/` module, which shares this io) use it, never a browser:
// `/root/.letta` is outside the workspace clamp on purpose.
const codexIo: CodexFileIo = {
  async read(path) {
    return fileCommand<ReadFileResponseMessage, string>(
      fileSend,
      () => ({ type: "read_file", path, encoding: "utf8" }),
      (response) => (typeof response.content === "string" ? response.content : null),
      `read ${path}`,
    );
  },
  async write(path, content) {
    const response = await upstream.request<WriteFileResponseMessage>({
      type: "write_file",
      path,
      content,
      request_id: `bff-codex-write-${randomUUID()}`,
    });
    if (response?.success !== true) throw new Error(response?.error ?? `Could not write ${path}`);
  },
  async listFiles(dir) {
    return fileCommand<ListInDirectoryResponseMessage, string[]>(
      fileSend,
      () => ({ type: "list_in_directory", path: dir, include_files: true }),
      (response) => response.files ?? [],
      `list ${dir}`,
    );
  },
};

// Which coding CLIs the app-server image actually installed, read from the
// marker the Dockerfile writes (docker/codex/Dockerfile). `null` = not read
// yet, or an image that predates the marker — the mismatch check says which.
// Every image built from today's Dockerfile holds both CLIs whatever the tokens
// say, so what is left to catch is the stale one: an image from before the CLIs
// stopped being a build choice, which a token can still be on against. Kept
// because a running container is always older than the tree that describes it.
// The marker moved to /opt/lettuce with the `letta-ui` rename; the old path is
// still tried because the marker lives in the image, and the image is only
// rebuilt when letta-code is bumped.
let codingMarker: CodingMarker | null = null;

async function checkCodingMarker(): Promise<void> {
  const text = await readRenamed(codexIo, CODING_MARKER_PATH, CODING_MARKER_LEGACY_PATH);
  if (text === null) {
    log(
      `Coding CLIs: the app-server image predates the install marker (${CODING_MARKER_PATH}); ` +
        `nothing can be verified against it — rebuild app-server to get an image that records what it carries.`,
    );
    return;
  }
  codingMarker = parseCodingMarker(text);
  for (const [name, on] of [
    ["codex", config.features.codex],
    ["claude", config.features.claude],
  ] as const) {
    if (on && !codingMarker.names.includes(name)) {
      log(
        `! ${name} is enabled by COMPOSE_PROFILES but is not installed in the app-server image — ` +
          `rebuild it: docker compose -f docker/compose.yml build app-server && … up -d`,
      );
    }
  }
}

/** Where `gh` keeps its logins inside the app-server (`GH_CONFIG_DIR` in compose). */
const GH_HOSTS_PATH = "/root/.letta/gh/hosts.yml";
const GH_PROBE_TIMEOUT_MS = 2000;

/**
 * Whether the app-server's `gh` has a login record — the credential `WatchPR`
 * shells out through, and compose sets no `GITHUB_TOKEN` to fall back on. Read
 * over the file protocol like the install marker (no exec, no new mount): a
 * hosts.yml with a token entry is what `gh auth status` itself answers on.
 * It proves the record, not the token — a revoked token still reads signed in.
 * Null when it cannot be read or answered in time: /api/status rides on every
 * page load, so a deaf app-server must buy "unknown", never a stalled boot.
 */
async function probeGhLogin(): Promise<boolean | null> {
  // Nothing to decorate without a gh marker row, and no round trip to spend.
  if (!codingMarker?.versions.has("gh") || !upstream.isReady()) return null;
  const read = codexIo
    .read(GH_HOSTS_PATH)
    .then((text) => text !== null && text.includes("oauth_token"))
    .catch(() => null);
  const patience = new Promise<null>((resolve) => {
    const timer = setTimeout(() => resolve(null), GH_PROBE_TIMEOUT_MS);
    timer.unref?.();
  });
  return Promise.race([read, patience]);
}

/** Settings → About's version list — see `deployment.ts` for where each comes from. */
async function deploymentRows(): Promise<Component[]> {
  return deploymentComponents({
    features: config.features,
    tunnel: config.access === "cloudflared",
    pinVersions: config.pinVersions,
    webReader: config.webTools.ddgMcpUrl !== null,
    marker: codingMarker,
    lettaCodeVersion: upstream.getInfo()?.letta_code_version ?? null,
    // Probed when asked, not cached: the sign-in can appear while this process
    // runs (a `gh auth login` inside the container), and the probe answers
    // "unknown" fast when it cannot answer at all — see `probeGhLogin`.
    ghSignedIn: await probeGhLogin(),
  });
}

// Claude Code workers' files, over the same channel as Codex's — plus the
// folder half of `list_in_directory`, which is how `claude/` finds the project
// directories under `projects/`. See `claude/service.ts`.
const claudeIo: ClaudeFileIo = {
  ...codexIo,
  async listDirs(dir) {
    return fileCommand<ListInDirectoryResponseMessage, string[]>(
      fileSend,
      () => ({ type: "list_in_directory", path: dir, include_files: true }),
      (response) => response.folders ?? [],
      `list ${dir}`,
    );
  },
};

// Settings → Skills (see `skills/`). Bundled skills are in the app-server image,
// so they come over the connection; every other root is read from the BFF's
// read-only mounts, because the protocol's listings skip symlinks.
const bundledSkillFs = upstreamSkillFs({
  async list(dir) {
    return fileCommand<ListInDirectoryResponseMessage, { folders: string[]; files: string[] }>(
      fileSend,
      () => ({ type: "list_in_directory", path: dir, include_files: true }),
      (response) => ({ folders: response.folders ?? [], files: response.files ?? [] }),
      `list ${dir}`,
    );
  },
  async read(path) {
    const content = await codexIo.read(path);
    if (content === null) throw new Error(`ENOENT: ${path}`);
    return content;
  },
});
const skillCatalog = new SkillCatalog(hostSkillFs, bundledSkillFs, () => managedSkillNames);

// The shared MCP list and its skill (see `mcp/`), through the app-server like
// the Codex files. Reads reuse `codexIo.read` — same file, same ENOENT → null.
// The http/sse servers' tokens and headers are the exception: they stay on
// `bff-data`, out of every agent shell's reach (`mcp/credentials.ts`).
const mcpIo: McpIo = {
  credentials: new McpCredentialsStore(config.mcpCredentialsFile),
  read: (path) => codexIo.read(path),
  write: (path, content) => codexIo.write(path, content),
  async enableSkill(skillPath) {
    const response = await upstream.request<SkillEnableResponseMessage>({
      type: "skill_enable",
      skill_path: skillPath,
      request_id: `bff-mcp-skill-enable-${randomUUID()}`,
    });
    if (response?.success !== true) throw new Error(response?.error ?? "skill_enable failed");
  },
  async disableSkill(name) {
    const response = await upstream.request<SkillDisableResponseMessage>({
      type: "skill_disable",
      name,
      request_id: `bff-mcp-skill-disable-${randomUUID()}`,
    });
    // Nothing linked is the state we want, not a failure.
    if (response?.success !== true && !/not found/i.test(response?.error ?? "")) {
      throw new Error(response?.error ?? "skill_disable failed");
    }
  },
};

// ── Native tools: the BFF's letta-code mods ──────────────────────────────────
// Three mods in the app-server's global mods directory register native tools
// that call back into the BFF over loopback (`internal-tools/`): web search
// and page reading (`web-tools/`), the curated Google tools (`google/tools.ts`)
// and the generic MCP bridge (`mcp-bridge/`).
const webToolsBackends = (): WebToolsBackends => ({
  searxngUrl: config.webTools.searxngUrl,
  ddg: config.webTools.ddgMcpUrl ? ddgCaller(config.webTools.ddgMcpUrl) : null,
});
// Settings → Image generation (`images/`): endpoint, model and key on the
// `bff-data` volume at 0600, never on letta-home — the agent shells mount that
// tree read-write, and an API key is not theirs to read. The BFF makes every
// draw itself, so the mod carries no credentials.
const imagesSettings = new ImagesSettingsStore(config.imagesSettingsFile, (error) =>
  log(`Image generation: settings persist failed: ${errorMessage(error)}`),
);
// The remote pi worker: settings, keys and captured
// run streams are all BFF-local on `bff-data`; the BFF itself is the ssh
// client, so nothing here crosses the upstream connection.
/** One in-flight progress chain per remote-pi run; see `onProgress`. */
const piProgressChain = new Map<string, Promise<void>>();
const piService = new PiService({
  paths: { dir: config.piDir },
  featureEnabled: () => config.features.pi,
  log,
  // Push-over-poll: each throttled meta flush (and the settle) rides the
  // browser WSS as `__bff_pi_progress`, so the card/list/chip retire their
  // polling. The factory runs only when a session opted in, so the tail read
  // never happens for nobody. Two flushes of one run may overlap their tail
  // reads; a per-run chain keeps them ordered, because a card that reads its
  // events counter going backwards is worse than one that lags a beat.
  onProgress: (meta) => {
    const runId: string = meta.runId;
    const last = piProgressChain.get(runId) ?? Promise.resolve();
    const chain = last
      .then(() => registry.broadcastPiProgress(() => piService.progressFacts(meta)))
      .catch(() => {
        /* a dropped frame is not a dropped run; the next tick (or the browser's
         * watchdog) recovers the facts */
      })
      .finally(() => {
        // Only retire our own link: a newer frame may already own the chain.
        if (piProgressChain.get(runId) === chain) piProgressChain.delete(runId);
      });
    piProgressChain.set(runId, chain);
  },
  // Settle pushes: a finished remote run is exactly what a waiting human wants
  // without an agent turn relaying it. Deep link lands on the Runs tab once
  // that view ships; unknown query params are inert before then. And the
  // dispatching conversation gets the same news as a <task-notification>, so
  // the agent learns by event instead of a pi_wait/pi_status poll loop.
  onSettle: (meta) => {
    // Every terminal state reports into the conversation, `detached` included.
    // Silence is what taught agents to poll: a run that ended without the
    // upstream settle line, or that a BFF restart orphaned, used to tell nobody
    // anything, so the agent that trusted the wake-up learned to wait instead —
    // and a report that never arrives is indistinguishable from a run that never
    // finishes. The phone stays out of it for a detach: "your run was lost track
    // of" is a line for the transcript, not a notification.
    const pushes = meta.state !== "detached";
    if (pushes && pushStore)
      void notify(
        pushStore,
        {
          title: `Remote pi ${meta.state}`,
          body: meta.prompt.split("\n")[0]?.slice(0, 90) ?? meta.runId,
          url: `/?tab=runs&run=${encodeURIComponent(meta.runId)}`,
        },
        meta.state === "failed" ? "failed" : "completed",
        log,
      );
    if (meta.agentId && meta.conversationId) {
      void reportToConversation(meta);
    }
  },
});

/**
 * Post one run's verdict into the conversation that dispatched it, retrying
 * while the app-server connection is not up yet.
 *
 * The report is built **once** — reading the capture tail and asking the worker for
 * its manifest is real work, and repeating it per retry would spend two ssh round
 * trips per orphan exactly when the app-server is already busy booting. Only the
 * send is retried, for two minutes, because `sendInternal` refuses until the
 * connection is up and a boot reconcile reports its orphans right then: a report
 * logged and dropped there is the silence this path exists to end, so a late report
 * beats a lost one. After the window give up and say so.
 */
const REPORT_SEND_RETRIES = 24;
const REPORT_SEND_RETRY_MS = 5_000;

async function reportToConversation(meta: PiRunMeta): Promise<void> {
  let content: string;
  try {
    content = await piService.settleReport(meta);
  } catch (error) {
    log(`Remote pi: settle report failed: ${errorMessage(error)}`);
    return;
  }
  for (let attempt = 0; ; attempt += 1) {
    try {
      // `sendInternal`, not `send`: the app-server answers any `input` that
      // carries a request_id with `input_accepted`, and unless the id is
      // registered as BFF-internal that answer is treated as an
      // unsolicited frame — sequenced, buffered, and relayed to every tab
      // watching the conversation with a request id nobody issued.
      upstream.sendInternal({
        type: "input",
        request_id: randomUUID(),
        runtime: { agent_id: meta.agentId, conversation_id: meta.conversationId },
        payload: { kind: "create_message", messages: [{ role: "user", content }] },
      });
      return;
    } catch (error) {
      if (attempt >= REPORT_SEND_RETRIES) {
        log(`Remote pi: settle report failed: ${errorMessage(error)}`);
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, REPORT_SEND_RETRY_MS).unref?.());
    }
  }
}
void piService
  .reconcile()
  .catch((error) => log(`Remote pi: reconcile failed: ${errorMessage(error)}`));
// Run captures only grow; sweep at boot and every 6 h (A8: newest 300 kept,
// anything older than 14 days goes).
setInterval(
  () =>
    void piService
      .retentionSweep()
      .catch((error) => log(`Remote pi: retention sweep failed: ${errorMessage(error)}`)),
  6 * 3_600_000,
).unref?.();
const mcpCatalog = new McpCatalog({
  // The one place saved tokens and headers meet a server object: every bridge
  // and Google tool call takes its server from this catalog.
  servers: async () => {
    const servers = await loadMcpServers(mcpIo);
    try {
      return withCredentials(servers, await mcpIo.credentials.load());
    } catch (error) {
      // A damaged credentials file costs the servers that need a token, not
      // every MCP tool: the rest still answer.
      log(`MCP: ${errorMessage(error)} — connecting without saved tokens`);
      return servers;
    }
  },
  client: mcpClient,
  log,
});
// `googleService` is declared further down; the port only calls it at tool time.
const googleLostAccess: LostAccessPort = {
  publicOrigin: config.publicOrigin,
  markLost: (why) => googleService.markLost(why),
};
const toolHandlers: ReadonlyMap<string, ToolHandler> = new Map<string, ToolHandler>([
  ["web_search", (args, context) => webSearch(args, webToolsBackends(), context?.signal)],
  ["fetch_webpage", (args, context) => fetchWebpage(args, webToolsBackends(), context?.signal)],
  [
    "generate_image",
    (args, context) => generateImageTool(args, { settings: () => imagesSettings.load() }, context),
  ],
  ["image_models", (args) => imageModelsTool(args, { settings: () => imagesSettings.load() })],
  ...bridgeHandlers(mcpCatalog, mcpClient, {
    url: config.google.mcpUrl,
    lostAccess: googleLostAccess,
    accessFor: googleAccessFor,
  }),
  ...googleHandlers({
    catalog: () => mcpCatalog.current(),
    googleUrl: config.google.mcpUrl,
    client: mcpClient,
    lostAccess: googleLostAccess,
    accessFor: googleAccessFor,
  }),
  ...piService.handlers(),
]);
const modsIo: ModsIo = {
  read: codexIo.read,
  write: codexIo.write,
  // `reload` needs an agent runtime to run in; which agent does not matter —
  // it reloads the global mods for the whole process.
  async reloadMods() {
    const list = await upstream.request<AgentListResponseMessage>({
      type: "agent_list",
      request_id: `bff-mods-agents-${randomUUID()}`,
      query: { limit: 1 },
    });
    const agentId = list.success ? list.agents[0]?.id : undefined;
    if (!agentId) return false;
    const response = await upstream.request<ExecuteCommandResponseMessage>({
      type: "execute_command",
      command_id: "reload",
      request_id: `bff-mods-reload-${randomUUID()}`,
      runtime: { agent_id: agentId, conversation_id: "default" },
    });
    if (!response.success) throw new Error(response.output || "reload failed");
    return true;
  },
};

// What the operator has declared about capability-less models (Settings →
// Providers & models), and the mirror of the currently served list that the
// providers mod is rendered from (bff/src/providers/). The legacy
// VISION_PROVIDERS env is a first-boot seed into the store — a value that
// will not parse is a mistake in the operator's environment, not a reason to
// stay down: log it loudly and seed nothing.
const visionSeed = (() => {
  try {
    return parseVisionProviders(process.env.VISION_PROVIDERS);
  } catch (error) {
    log(`Providers: ignoring VISION_PROVIDERS — ${errorMessage(error)}`);
    return [];
  }
})();
const modelCaps = new ModelCapsStore(config.modelCapsFile, (error) =>
  log(`Model capabilities persist failed: ${errorMessage(error)}`),
);
const seeded = modelCaps.seedFromVisionProviders(visionSeed);
if (seeded > 0) {
  log(`Providers: capability store seeded from VISION_PROVIDERS (${seeded} model(s))`);
}

// The served-model mirror, kept from every model/provider list that passes
// over the permanent connection (browsers' refreshes included) plus forced
// refreshes around renders. A change here re-renders the providers mod, which
// is how an endpoint that gained a model gets it published without a restart.
const providerSight = new ProviderSight({
  request: (command) => upstream.request(command),
  newRequestId: () => `bff-sight-${randomUUID()}`,
  log,
});

// The served-vs-train context windows read at each local endpoint (Settings →
// Providers: `providers/served-context.ts`). Display-only, short TTL.
const servedContext = new ServedContextCache();

// The fallback model, and the pass that uses it: a scope whose model stopped
// existing is moved here instead of failing on a handle that resolves to nothing.
// Both read the mirror above and never write it.
const defaultModel = new DefaultModelStore(config.defaultModelFile, (error) =>
  log(`Default model persist failed: ${errorMessage(error)}`),
);
modelFallback = new ModelFallback({
  defaults: defaultModel,
  sight: providerSight,
  request: async (command) =>
    (await upstream.request(command)) as { success?: boolean; error?: string },
  newRequestId: () => randomUUID(),
  // A turn in flight is on the model its context was built for; it moves on the
  // next trigger instead of being switched underneath itself.
  busy: (agentId, conversationId) =>
    registry
      .activeScopes()
      .some(
        (scope) =>
          scope.agent_id === agentId &&
          (conversationId === undefined || scope.conversation_id === conversationId),
      ),
  log,
});

/** Every mod as it should be now, from the saved switch and the last catalog. */
async function renderAllMods(): Promise<RenderedMod[]> {
  // Three files over the connection, none of them waiting on another. A mod sync
  // runs on connect, after every settings save and on a model-list change, so
  // the two round-trips spent reading them in series were paid on every one.
  const [web, pi, images, currentProvidersMod] = await Promise.all([
    loadWebToolsSettings(codexIo),
    piService.load(),
    imagesSettings.load(),
    codexIo.read(PROVIDERS_MOD_PATH).catch(() => null),
  ]);
  const { tools } = mcpCatalog.snapshot();
  const access = agentToolAccess.all();
  const googleHidden = Object.fromEntries(
    Object.entries(access).map(([agentId, a]) => [agentId, googleToolsHiddenAt(a.google)]),
  );
  const mods: RenderedMod[] = [
    {
      path: WEB_TOOLS_MOD_PATH,
      // Effective-enabled: the `search` token must be on for the stored switch
      // to count at all — with the profile off the sidecars do not exist.
      source: renderWebToolsMod({
        enabled: web.enabled && config.features.web,
        port: config.port,
      }),
    },
    {
      path: GOOGLE_TOOLS_MOD_PATH,
      source: renderToolsMod({
        title: "lettuce google-tools v1",
        tools: availableGoogleTools(tools, config.google.mcpUrl).specs,
        port: config.port,
        hidden: googleHidden,
      }),
    },
    {
      path: MCP_BRIDGE_MOD_PATH,
      source: renderToolsMod({
        title: "lettuce mcp-bridge v1",
        tools: tools.length > 0 ? BRIDGE_TOOL_SPECS : [],
        port: config.port,
      }),
    },
    {
      path: AGENT_POLICY_MOD_PATH,
      source: renderAgentPolicyMod({
        codexBlocked: agentsWhere(access, (a) => !a.codex),
        claudeBlocked: agentsWhere(access, (a) => !a.claude),
        accessBase: `http://127.0.0.1:${config.port}`,
      }),
    },
  ];
  // The remote pi worker: the stored switch counts only when the `pi`
  // profile token is on, and Agent → Tools access hides the pi tools from a
  // blocked agent's turn the same way Google tools are hidden.
  const piHidden = Object.fromEntries(
    Object.entries(access)
      .filter(([, a]) => a.pi === false)
      .map(([agentId]) => [agentId, [...PI_TOOL_NAMES]]),
  );
  mods.push({
    path: `${MODS_DIR}/lettuce-pi-tools.mjs`,
    source: renderToolsMod({
      title: "lettuce pi-tools v1",
      tools: pi.enabled && config.features.pi ? PI_TOOL_SPECS : [],
      port: config.port,
      hidden: piHidden,
    }),
  });
  // Image generation: the `images` token gates it wholesale, and the stored
  // settings have to name an endpoint and a model — a tool that cannot draw is
  // worse for the agent than no tool at all.
  mods.push({
    path: IMAGES_MOD_PATH,
    source: renderImagesMod({
      enabled: config.features.images && imagesConfigured(images),
      port: config.port,
      api: images.api,
    }),
  });
  // The providers mod mirrors the served model list, so it can only be
  // rendered from a complete mirror: `null` means the mirror is still empty
  // for a prefix that needs one (the BFF connected before the first model
  // list landed) and the existing file must stand — a partial render would
  // erase live models. Retry until the mirror is filled.
  const providerGroups = buildProviderModGroups({
    models: modelCaps.models(),
    endpoints: modelCaps.endpoints(),
    served: providerSight.servedSnapshot(),
    baseUrlOf: (prefix) => providerSight.baseUrlFor(prefix),
    isLive: (prefix) => providerSight.isConnected(prefix),
    alreadyRegistered: parseRegisteredProviderIds(currentProvidersMod),
    retired: modelCaps.retired(),
  });
  if (providerGroups) {
    providersMirrorAttempts = 0;
    mods.push({ path: PROVIDERS_MOD_PATH, source: renderProvidersMod(providerGroups) });
  } else {
    log("Providers: served-model mirror incomplete — providers mod left as-is");
    scheduleProvidersMirrorRetry();
  }
  return mods;
}

/**
 * Mod files this BFF no longer writes, by name. Every one of them was renamed
 * in the `letta-ui` → `lettuce` rename, and each still registers its tools if
 * it survives on disk, so `syncMods` overwrites them with an inert stub. Once
 * every install's mods directory has been through a sync this list can go,
 * along with the stub writer.
 */
const RETIRED_MOD_PATHS: readonly string[] = [
  `${MODS_DIR}/letta-ui-web-tools.mjs`,
  `${MODS_DIR}/letta-ui-google-tools.mjs`,
  `${MODS_DIR}/letta-ui-mcp-bridge.mjs`,
  `${MODS_DIR}/letta-ui-agent-policy.mjs`,
  `${MODS_DIR}/letta-ui-providers.mjs`,
];

// Serialised: a Google change, an MCP save and a reconnect can all land at once.
let modsChain: Promise<unknown> = Promise.resolve();
/** Retries a reload that could not run yet (no agent existed) until one can. */
let modsReloadRetry: ReturnType<typeof setInterval> | null = null;
/** Retry for a providers render deferred on an empty model-list mirror. */
let providersMirrorRetry: ReturnType<typeof setTimeout> | null = null;
/**
 * How long either retry keeps trying before it stops: ten minutes of 30-second
 * attempts. Both wait on something outside this process (an agent to carry a
 * `reload`, an endpoint to report its model list), and a retry that never gives
 * up is background traffic plus a failing log line forever.
 */
const RETRY_MAX_ATTEMPTS = 20;
const RETRY_INTERVAL_MS = 30_000;
let providersMirrorAttempts = 0;

function scheduleProvidersMirrorRetry(): void {
  if (providersMirrorRetry) return;
  if (providersMirrorAttempts >= RETRY_MAX_ATTEMPTS) {
    log(
      `Providers: the served-model mirror never filled after ${RETRY_MAX_ATTEMPTS} attempts — ` +
        "the providers mod keeps the models it has. It is retried on the next connection.",
    );
    providersMirrorAttempts = 0;
    return;
  }
  providersMirrorAttempts += 1;
  providersMirrorRetry = setTimeout(() => {
    providersMirrorRetry = null;
    void resyncMods("providers mirror retry", {
      refreshCatalog: false,
      refreshProviders: true,
    }).catch(() => {});
  }, RETRY_INTERVAL_MS);
}

function resyncMods(
  reason: string,
  options: { refreshCatalog: boolean; refreshProviders?: boolean },
) {
  const run = modsChain.then(async () => {
    if (!upstream.isReady()) return "unchanged" as const;
    // The providers mod is rendered from the mirror, so refresh it first.
    if (options.refreshProviders) await providerSight.refresh();
    if (options.refreshCatalog) await mcpCatalog.refresh();
    const result = await syncMods(modsIo, await renderAllMods(), RETIRED_MOD_PATHS);
    if (result !== "unchanged") log(`Native tools: mods ${result} (${reason})`);
    if (result === "reload-pending") scheduleModsReload();
    return result;
  });
  modsChain = run.catch((error) =>
    log(`Native tools: could not sync mods (${reason}): ${errorMessage(error)}`),
  );
  return run;
}

function scheduleModsReload(): void {
  if (modsReloadRetry) return;
  let attempts = 0;
  modsReloadRetry = setInterval(() => {
    if (!upstream.isReady()) return;
    attempts += 1;
    if (attempts > RETRY_MAX_ATTEMPTS) {
      if (modsReloadRetry) clearInterval(modsReloadRetry);
      modsReloadRetry = null;
      log(
        `Native tools: the mods reload never ran after ${RETRY_MAX_ATTEMPTS} attempts — ` +
          "it is retried on the next connection.",
      );
      return;
    }
    void modsIo
      .reloadMods()
      .then((done) => {
        if (!done || !modsReloadRetry) return;
        clearInterval(modsReloadRetry);
        modsReloadRetry = null;
        log("Native tools: mods reloaded");
      })
      .catch((error) => log(`Native tools: reload failed: ${errorMessage(error)}`));
  }, RETRY_INTERVAL_MS);
}

/**
 * After a Google change the sidecar restarts with its new permissions over a
 * few seconds (supervisor.py polls every 2 s), so its tool list is re-read a
 * few times rather than once.
 */
let googleRefreshTimers: ReturnType<typeof setTimeout>[] = [];
function refreshToolsAfterGoogleChange(): void {
  for (const timer of googleRefreshTimers) clearTimeout(timer);
  googleRefreshTimers = [4_000, 12_000, 30_000].map((delay) =>
    setTimeout(
      () => void resyncMods("Google changed", { refreshCatalog: true }).catch(() => {}),
      delay,
    ),
  );
}

// The symlink guard inspects the workspace through this process's own mount. If
// that mount is absent — running the BFF outside the container, or a compose
// file that forgot it — every component stats as ENOENT and the guard passes
// everything. That is fail-open, so say so loudly rather than leaving it to be
// discovered by an escape.
const workspaceMounted = existsSync(WORKSPACE_ROOT);
if (!workspaceMounted) {
  log(
    `! ${WORKSPACE_ROOT} is not mounted in this process: the symlink guard cannot ` +
      `verify workspace paths and will allow any lexically-in-root path. Mount the ` +
      `host workspaces directory at ${WORKSPACE_ROOT} (see docker/compose.yml).`,
  );
}

// Before the first handshake: what escapes as an uncaught exception must be
// judged by kind, not taken as a death sentence — see process-guards.ts.
installProcessGuards({ log });

upstream.start();

// ── HTTP ─────────────────────────────────────────────────────────────────────
interface AppVariables {
  session: SessionPayload | null;
}

const app = new Hono<{ Variables: AppVariables }>();

// Applied before anything else so every response carries the hardening set,
// including the ones produced by the auth middleware below.
const hardened = securityHeaders({ publicOrigin: config.publicOrigin });
app.use("*", async (c, next) => {
  for (const [name, value] of Object.entries(hardened)) c.header(name, value);
  await next();
});

app.get("/healthz", (c) => c.text("ok\n"));

app.get("/readyz", (c) =>
  upstream.isReady() ? c.text("ok\n") : c.text(`app-server ${upstream.getState()}\n`, 503),
);

// Which build is this, unauthenticated like /readyz and for the same reason:
// `bun run deploy-check` asks it from outside, with no session, to prove the
// container runs the commit it was built from rather than an older artifact.
// It reveals a version and a commit hash — the same things /readyz reveals about
// state, and no more. The commit itself is not secret and the repo is public.
app.get("/versionz", (c) => c.text(`${uiVersion}\n`));

// Resolves the session for every other route, minting one transparently from
// a Cloudflare Access JWT the first time it sees one with no cookie yet.
// After that first hit, every request (including this one) uses the cheap
// cookie check — no per-request JWKS/JWT verification. Applied as middleware
// (rather than one dedicated login route) so it also covers plain XHRs like
// `/api/status`, not just top-level navigations. The `/ws` upgrade, which runs
// before Hono, resolves through the same function.
const sessionEpoch = new SessionEpoch(config.signinDir, log);
const sessionDeps = { config, mint: mintSession, log, epoch: () => sessionEpoch.current() };

// A state-changing request must come from this app's own origin — see
// `auth/request-origin.ts` for why `SameSite=Lax` alone does not say that.
// Ahead of the session middleware, so a forged request is refused before a
// Cloudflare Access JWT can mint anything for it.
const refuseForeignOrigin = async (c: Context, next: () => Promise<void>) => {
  const origin = checkRequestOrigin(
    c.req.raw,
    config.access,
    config.publicOrigin,
    config.agentApps.guardedHostPorts,
  );
  if (!origin.ok) {
    log(`Refused ${c.req.method} ${c.req.path}: ${origin.reason}`);
    return c.text("Forbidden origin", 403);
  }
  await next();
};
app.use("/api/*", refuseForeignOrigin);
app.use("/push/*", refuseForeignOrigin);
app.use("/auth/*", refuseForeignOrigin);

app.use("*", async (c, next) => {
  const resolved = await resolveSession(c.req.raw, sessionDeps);
  if (resolved?.setCookie) c.header("set-cookie", resolved.setCookie, { append: true });
  c.set("session", resolved?.session ?? null);
  await next();
});

// Throttle the API and push routes per user. The WS command path has had a
// limiter since the render loop that OOM'd the app-server; these routes are the
// more expensive half, because a download makes the app-server read a whole
// file and the BFF hold it in memory.
//
// Registered AFTER the session middleware above on purpose: keying the bucket
// needs the resolved identity. Registering it earlier would make every signed-in
// user share the single anonymous bucket, so one person's flood would throttle
// everyone else. Health probes sit outside these prefixes, so an orchestrator's
// polling never counts against a user's bucket.
const httpLimiter = new HttpRateLimiter(DEFAULT_HTTP_CAPACITY, DEFAULT_HTTP_REFILL_PER_SECOND);
const throttleAs = (anonymousBucket: string) => async (c: Context, next: () => Promise<void>) => {
  const session = c.get("session");
  const retryAfter = httpLimiter.take(session ? session.email : anonymousBucket);
  if (retryAfter !== null) {
    return c.text("Too many requests", {
      status: 429,
      headers: { "retry-after": String(retryAfter) },
    });
  }
  await next();
};
const throttle = throttleAs("__anonymous__");
app.use("/api/*", throttle);
app.use("/push/*", throttle);
// Credential attempts are anonymous until they succeed, so without a limit here
// the volume cap would cover every route except the one worth flooding.
// `AttemptLockout` in `auth/password.ts` is the slower, password-aware half of
// the same story. Its own bucket, because `/api/status` is anonymous and
// polled: sharing one would let anybody who can reach the port keep the owner
// from signing in just by asking for the status page fast enough.
app.use("/auth/*", throttleAs("__anonymous_auth__"));

// The session gate for everything under `/api` and `/push`. Thirty-four handlers
// used to begin with the same hand-written check, which means a route that forgot
// it served agent data to an anonymous visitor and nothing — no test, no lint
// rule — would have noticed. Hono middleware only covers routes registered after
// it, so this sits above every route, including the `register*Routes` calls that
// mount their families where their handlers used to sit.
const ANONYMOUS_API_PATHS = new Set([
  // Renders a sign-in screen: it answers with `authenticated: false` by design.
  "/api/status",
  // An agent's link for a human to click; it redirects to Settings when signed out.
  "/api/google/reconnect",
  // Google's redirect back. No cookie rides along on another origin, and the
  // single-use `state` minted by the gated /connect is what authorises it.
  "/api/google/oauth/callback",
]);
const requireSession = async (c: Context, next: () => Promise<void>) => {
  if (!c.get("session") && !ANONYMOUS_API_PATHS.has(c.req.path)) {
    return c.text("Unauthorized", 401);
  }
  return next();
};
app.use("/api/*", requireSession);
app.use("/push/*", requireSession);

// The web client reads five fields: `authenticated`, `access`, `signin`,
// `setup_required` and `user.email`. Everything else here is operational detail —
// the running letta-code version, backend kind, protocol version, how many
// sessions are connected — and this route is UNAUTHENTICATED, so an anonymous
// visitor could fingerprint the deployment straight from it. The full payload is
// served only to a signed-in session, where it is useful for debugging; an
// anonymous caller gets the minimum needed to render a sign-in screen.
app.get("/api/status", async (c) => {
  const session = c.get("session");
  // Whether the first-run password is still missing. The store memoises it, so
  // this stays one file read per process rather than one per poll.
  const setupRequired = config.signin === "password" && !(await passwords.claimed());
  const deployment = {
    access: config.access,
    signin: config.signin,
    setup_required: setupRequired,
  };

  if (!session) return c.json({ authenticated: false, ...deployment });

  return c.json({
    authenticated: true,
    ...deployment,
    user: { email: session.email },
    // What Settings → Access and → Sign-in report. Behind the session like every
    // other operational field: where the port listens is not something an
    // anonymous visitor gets to learn.
    host_bind: config.hostBind,
    public_origin: config.publicOrigin,
    password_updated_at: config.signin === "password" ? passwords.updatedAt() : null,
    version: uiVersion,
    // Which integrations this deployment offers (from COMPOSE_PROFILES) — the
    // web hides the matching Settings sections and lists on this.
    features: config.features,
    // What the app-server image actually has installed; null until read, or
    // when the image predates the marker. Compare against `features` — a token
    // on with the CLI missing is a stale image, which the connect log also says.
    coding_installed: codingMarker?.names ?? null,
    // Settings → About's version list; see `deployment.ts`.
    components: await deploymentRows(),
    upstream: {
      state: upstream.getState(),
      info: upstream.getInfo(),
      generation: upstream.getGeneration(),
    },
    sessions: registry.sessionCount,
    latest_seq: registry.latestSeq,
  });
});

// The sign-in surface for this instance's method: a password form, the first-run
// setup, or — with SIGNIN=none — the one door that hands out a session for
// nothing. See `auth/routes.ts`.
const passwords = new PasswordStore(config.signinDir);
const lockout = new AttemptLockout();

registerSignInRoutes(app, {
  config,
  passwords,
  lockout,
  mint: mintSession,
  revokeSessions,
  published: Boolean(process.env.LETTA_HOST_BIND?.trim()),
  log,
  hardened,
});

// `SIGNIN=google` only: the credentials come from the environment precisely
// because signing in happens before Settings can be reached.
const googleSignIn = new GoogleSignIn({
  clientId: config.google.envClientId,
  clientSecret: config.google.envClientSecret,
  redirectUri: `${config.publicOrigin}/auth/google/callback`,
});

registerGoogleSignInRoutes(app, {
  config,
  signIn: googleSignIn,
  enabled: config.signin === "google",
  redirectUri: `${config.publicOrigin}/auth/google/callback`,
  mint: mintSession,
  log,
  hardened,
});

// One owner, so signing out means signing out: every device's cookie stops
// working, not only the one in this browser's jar. Only a real session gets to
// do that — an anonymous post still has its own (already useless) cookie cleared.
app.post("/auth/logout", (c) => {
  if (c.get("session")) revokeSessions();
  c.header("set-cookie", clearSessionCookie(secureCookies));
  return c.json({ ok: true });
});

registerPushRoutes(app, {
  store: pushStore,
  vapidPublicKey: config.push?.vapidPublicKey ?? null,
  log,
});

// ── MCP servers ─────────────────────────────────────────────────────────────
// One shared list for every agent, in a settings file only the BFF writes and
// only `letta mcp` (run from agent shells with HOME pointed at it) reads — see
// `mcp/settings.ts` for why upstream's per-agent settings.json cannot hold it.
// The browser never gets a write handle on it: an MCP entry is a command line
// that agent shells will exec.

// Secrets are write-only: GET answers names and flags (`publicMcpServers`),
// and PUT says per secret keep (blank) / replace (value) / remove (left out).
app.get("/api/mcp", async (c) => {
  if (!upstream.isReady()) return c.text("App-server is not connected", 503);

  try {
    const servers = await loadMcpServers(mcpIo);
    return c.json({ servers: publicMcpServers(servers, await mcpIo.credentials.load()) });
  } catch (error) {
    if (error instanceof SettingsUnreadableError) return c.text(error.message, 502);
    return c.text(errorMessage(error), 502);
  }
});

app.put("/api/mcp", async (c) => {
  if (!upstream.isReady()) return c.text("App-server is not connected", 503);

  const body = await c.req.json().catch(() => null);
  // The file needs no reload — the next `letta mcp` call and the next turn's
  // skill listing see it from disk — but the bridge's catalog and its mod do.
  let saved: Awaited<ReturnType<typeof saveMcpServersFromEditor>>;
  try {
    saved = await saveMcpServersFromEditor(mcpIo, (body as { servers?: unknown } | null)?.servers);
  } catch (error) {
    if (error instanceof InvalidMcpServersError) return c.text(error.message, 400);
    return c.text(errorMessage(error), 502);
  }
  void resyncMods("Settings → MCP", { refreshCatalog: true }).catch(() => {});
  return c.json({ ok: true, servers: publicMcpServers(saved.servers, saved.credentials) });
});

// ── Skills ──────────────────────────────────────────────────────────────────
// Upstream publishes the skill list only on a live conversation runtime, which
// is evicted between turns — so the BFF discovers it itself. See
// `skills/discovery.ts`.

// ── Pinned and archived agents ──────────────────────────────────────────────
// What the switcher and sidebar list first, and what they hide; see
// `agents/id-list.ts`. One GET for all three, so a list renders once: the avatar
// choices (`agents/avatar-prefs.ts`) ride along because the agent list arrives
// over the websocket with no room for them and four surfaces render an avatar at
// boot, so a per-agent fetch would flash defaults.

app.get("/api/agents/flags", (c) => {
  return c.json({
    pinned: agentPins.list(),
    archived: agentArchive.list(),
    avatars: agentAvatars.all(),
  });
});

// Archiving also unpins: a hidden agent has no business leading the list.
app.put("/api/agents/archived/:agentId", async (c) => {
  const body = (await c.req.json().catch(() => null)) as { archived?: unknown } | null;
  if (typeof body?.archived !== "boolean") return c.text("Body must be { archived: boolean }", 400);
  const agentId = c.req.param("agentId");
  if (!isAgentId(agentId)) return c.text("Not an agent id", 400);
  const archived = agentArchive.set(agentId, body.archived);
  const pinned = body.archived ? agentPins.set(agentId, false) : agentPins.list();
  return c.json({ pinned, archived });
});

app.get("/api/agents/pins", (c) => {
  return c.json({ pinned: agentPins.list() });
});

app.put("/api/agents/pins/:agentId", async (c) => {
  const body = (await c.req.json().catch(() => null)) as { pinned?: unknown } | null;
  if (typeof body?.pinned !== "boolean") return c.text("Body must be { pinned: boolean }", 400);
  const agentId = c.req.param("agentId");
  if (!isAgentId(agentId)) return c.text("Not an agent id", 400);
  return c.json({ pinned: agentPins.set(agentId, body.pinned) });
});

// ── Deleted conversations ───────────────────────────────────────────────────
// The app-server protocol cannot delete a conversation and upstream has refused to add it, so
// this is the BFF's own verb: `POST` records the deletion and queues the removal, `GET` is what
// every device filters its lists with. The bytes themselves go at the app-server's next start
// (`conversations/deletions.ts`, docker/codex/app-server-entrypoint.sh) — which is what the
// confirm sheet says out loud rather than implying the transcript is gone at the press.

app.get("/api/conversations/deleted", (c) => c.json({ ids: conversationDeletions.ids() }));

app.post("/api/conversations/deleted", async (c) => {
  const body = (await c.req.json().catch(() => null)) as {
    agent_id?: unknown;
    conversation_id?: unknown;
  } | null;
  const agentId = typeof body?.agent_id === "string" ? body.agent_id : "";
  const conversationId = typeof body?.conversation_id === "string" ? body.conversation_id : "";

  const result = conversationDeletions.request(agentId, conversationId);
  if (!result.ok) return c.text(result.message, result.status);

  // Everything the BFF keeps for a conversation is live-only, and an id can be handed out again
  // once the store restarts — so drop it all now rather than let it leak or be inherited.
  registry.dropScope(agentId, conversationId);
  turnErrors.forget(scopeKeyOf(agentId, conversationId));
  turnUsage.forget(scopeKeyOf(agentId, conversationId));
  stepLimitWatchdog?.forget(scopeKeyOf(agentId, conversationId));
  // Every other device hears it on its socket and re-reads the record; a tab that was closed
  // catches up on the list fetch it does when it comes back.
  registry.broadcastConversationDeleted(conversationId);
  return c.json({ deleted: conversationId });
});

// ── Per-agent tool access ───────────────────────────────────────────────────
// Codex workers and Google, narrowed per agent (Agent → Tools); enforced by the
// rendered mods, see `agents/tool-access.ts`.

// ── Per-agent avatar ────────────────────────────────────────────────────────
// The tint, glyph or uploaded face picked for one agent
// (`agents/avatar-prefs.ts`). The whole map comes back so one write can refresh
// every list that shows an avatar, and saving a glyph records it as recent —
// saved, not tapped, so browsing the library does not rewrite the list.

app.put("/api/agents/avatar/:agentId", async (c) => {
  const agentId = c.req.param("agentId");
  if (!isAgentId(agentId)) return c.text("Not an agent id", 400);
  const pref = parseAvatarPref(await c.req.json().catch(() => null));
  if (!pref) {
    return c.text(
      'Body must be { tint?: "#rrggbb", glyph?: string, image?: faceId } (empty clears)',
      400,
    );
  }
  // A pref may not name a face the library does not hold: an agent pointing at
  // missing bytes has no face at all — the picture is blank and the letter is gone
  // behind it. The obvious way to get there is another tab deleting the face
  // between this screen loading and saving, which is why the check is here and not
  // only in the UI that lists the faces.
  if (pref.image && !avatarImages.get(pref.image)) {
    return c.text("That face is no longer in the library", 409);
  }
  agentAvatars.set(agentId, pref);
  avatarRecents.push(pref.glyph);
  return c.json({ avatars: agentAvatars.all(), recents: avatarRecents.list() });
});

// ── The face library ────────────────────────────────────────────────────────
// Uploaded faces shared by every agent (`agents/avatar-library.ts`): the sheet
// shows the whole library, so the list carries who is wearing each face and an
// upload answers with the fresh list — one round trip refreshes the strip.
// The recents routes are registered before `/:id` so they are not read as an id.

app.get("/api/avatars", (c) =>
  c.json({ images: listFaces(avatarImages, agentAvatars), recents: avatarRecents.list() }),
);

// Raw bytes, not multipart: the client resizes and re-encodes before it sends, and
// a `FormData` wrapper would only hide what is being posted. The type is decided
// by magic bytes in the store, never by this request's Content-Type.
app.post("/api/avatars", async (c) => {
  const tooLarge = declaredAvatarSizeViolation(c.req.header("content-length") ?? null);
  if (tooLarge) return c.text(tooLarge, 413);
  const bytes = await readAvatarBody(c.req.raw.body);
  if (!bytes) {
    return c.text(`A face is at most ${MAX_AVATAR_IMAGE_BYTES / 1024} KiB`, 413);
  }
  const stored = avatarImages.put(bytes);
  if ("error" in stored) return c.text(stored.error, stored.status);
  return c.json({ id: stored.id, images: listFaces(avatarImages, agentAvatars) });
});

app.get("/api/avatars/recents", (c) => c.json({ recents: avatarRecents.list() }));

app.put("/api/avatars/recents", async (c) => {
  const body = (await c.req.json().catch(() => null)) as { glyphs?: unknown } | null;
  if (!body || !Array.isArray(body.glyphs)) return c.text("Body must be { glyphs: string[] }", 400);
  return c.json({ recents: avatarRecents.set(body.glyphs) });
});

// A face id is a content hash, so this is the one response in the app that may
// be cached for a year: the URL changes the moment the bytes would have to differ.
app.get("/api/avatars/:id", (c) => {
  const image = avatarImages.get(c.req.param("id"));
  if (!image) return c.text("No such face", 404);
  return hardenedResponse(hardened, image.bytes, {
    "content-type": image.contentType,
    "content-length": String(image.bytes.byteLength),
    // `private`, not `public` like the hashed static bundle below: this route
    // answers only to a session cookie, and a CDN in front of the app would
    // happily serve a face from its cache to whoever held the URL.
    "cache-control": "private, max-age=31536000, immutable",
  });
});

// Removing a face also clears it from every agent wearing it (`deleteFace`),
// because a pref pointing at bytes that are gone is a broken image on four
// surfaces. `cleared` names them so the UI can say who is back to a letter.
app.delete("/api/avatars/:id", (c) => {
  const id = c.req.param("id");
  if (!isAvatarImageId(id)) return c.text("Not a face id", 400);
  const result = deleteFace(avatarImages, agentAvatars, id);
  if (!result.removed && result.cleared.length === 0) return c.text("No such face", 404);
  return c.json({
    images: listFaces(avatarImages, agentAvatars),
    avatars: result.avatars,
    cleared: result.cleared,
  });
});

app.get("/api/agents/tool-access/:agentId", (c) => {
  const agentId = c.req.param("agentId");
  if (!isAgentId(agentId)) return c.text("Not an agent id", 400);
  return c.json(agentToolAccess.get(agentId));
});

app.put("/api/agents/tool-access/:agentId", async (c) => {
  const agentId = c.req.param("agentId");
  if (!isAgentId(agentId)) return c.text("Not an agent id", 400);
  const access = parseToolAccess(await c.req.json().catch(() => null));
  if (!access) {
    return c.text(
      'Body must be { codex: boolean, claude: boolean, google: "full" | "read" | "off", pi?: boolean }',
      400,
    );
  }
  if (agentToolAccess.set(agentId, access)) {
    // Awaited so the answer says whether it is live; a new turn picks it up either way.
    const mods = await resyncMods("Agent → Tools", { refreshCatalog: false }).catch(() => null);
    return c.json({ ...agentToolAccess.get(agentId), mods: mods ?? "failed" });
  }
  return c.json({ ...agentToolAccess.get(agentId), mods: "unchanged" });
});

// Agent → General's step limit. No mod resync: the step-limit watchdog reads
// the store at every step, so a change applies from the agent's next step.
app.get("/api/agents/step-limit/:agentId", (c) => {
  const agentId = c.req.param("agentId");
  if (!isAgentId(agentId)) return c.text("Not an agent id", 400);
  return c.json({ limit: agentStepLimits.get(agentId) });
});

app.put("/api/agents/step-limit/:agentId", async (c) => {
  const agentId = c.req.param("agentId");
  if (!isAgentId(agentId)) return c.text("Not an agent id", 400);
  const body = (await c.req.json().catch(() => null)) as { limit?: unknown } | null;
  const limit = parseStepLimit(body?.limit);
  if (limit === undefined) {
    return c.text("Body must be { limit: positive integer | null }", 400);
  }
  agentStepLimits.set(agentId, limit);
  return c.json({ limit: agentStepLimits.get(agentId) });
});

// Agent → General's auto-archive rules (Agent tab; `agents/auto-archive.ts`).
// Neither number is checked against the sweep here: the sweeper re-reads the
// store at every pass, so a change applies to the next one without a nudge.
app.get("/api/agents/auto-archive/:agentId", (c) => {
  const agentId = c.req.param("agentId");
  if (!isAgentId(agentId)) return c.text("Not an agent id", 400);
  const rule = agentAutoArchive.get(agentId);
  return c.json({ days: rule?.days ?? null, keepOpen: rule?.keepOpen ?? null });
});

app.put("/api/agents/auto-archive/:agentId", async (c) => {
  const agentId = c.req.param("agentId");
  if (!isAgentId(agentId)) return c.text("Not an agent id", 400);
  const body = (await c.req.json().catch(() => null)) as unknown;
  const setting = parseAutoArchiveSetting(body);
  if (setting === undefined) {
    return c.text("Body must be { days: 1-365 | null, keepOpen: 1-999 | null }", 400);
  }
  agentAutoArchive.set(agentId, setting);
  const rule = agentAutoArchive.get(agentId);
  return c.json({ days: rule?.days ?? null, keepOpen: rule?.keepOpen ?? null });
});

// The Tasks tab's read-only cron jobs (`system-cron.ts`), every agent's: the tab
// picks which to show. Read by the BFF itself, so the browser never names a path
// outside the workspace.
app.get("/api/system-cron", async (c) => {
  if (!upstream.isReady()) return c.text("App-server is not connected", 503);
  try {
    const jobs = await withTopLevelOwners(await listSystemCron(codexIo), (id) =>
      agentAncestry.chain(id),
    );
    return c.json({ timezone: process.env.TZ || "UTC", jobs });
  } catch (error) {
    return c.text(errorMessage(error), 502);
  }
});

app.get("/api/skills", async (c) => {
  if (!upstream.isReady()) return c.text("App-server is not connected", 503);
  const agentId = c.req.query("agent_id");
  if (!agentId) return c.text("agent_id is required", 400);
  try {
    return c.json(await skillCatalog.list(agentId, c.req.query("cwd")));
  } catch (error) {
    if (error instanceof InvalidSkillScopeError) return c.text(error.message, 400);
    return c.text(errorMessage(error), 502);
  }
});

/**
 * One skill's own `SKILL.md`, for the reader Settings → Skills and Agent → Skills open.
 *
 * It takes a skill's `id` and `source`, never a path: the file is whatever discovery resolved for that pair,
 * re-checked against the skills roots after it is resolved. See `skills/content.ts` for why the rule is
 * "stay inside a root", not "no symlinks" — every `skill_enable`d skill is a link by design.
 */
app.get("/api/skills/content", async (c) => {
  if (!upstream.isReady()) return c.text("App-server is not connected", 503);
  const agentId = c.req.query("agent_id");
  if (!agentId) return c.text("agent_id is required", 400);
  try {
    return c.json(
      await readSkillContent(
        {
          list: (id, cwd) => skillCatalog.list(id, cwd),
          fsFor: (source) => (source === "bundled" ? bundledSkillFs : hostSkillFs),
        },
        {
          agentId,
          cwd: c.req.query("cwd"),
          id: c.req.query("id") ?? "",
          source: c.req.query("source") ?? "",
        },
      ),
    );
  } catch (error) {
    if (error instanceof InvalidSkillScopeError || error instanceof SkillContentRefusedError) {
      return c.text(error.message, 400);
    }
    if (error instanceof SkillContentMissingError) return c.text(error.message, 404);
    return c.text(errorMessage(error), 502);
  }
});

// ── Codex workers ───────────────────────────────────────────────────────────
// Settings → Codex, and the run viewer. See `codex/` for what the files are and
// why the BFF, not the browser, touches them.

const codexPlanAllowed = async () => config.features.codex && (await codexProxySwitch.isOn());
const codexProxy = new CodexProxy({ login: chatGptLogin, allowed: codexPlanAllowed, log });

registerCodexRoutes(app, {
  isReady: () => upstream.isReady(),
  codexEnabled: config.features.codex,
  planWritable: chatGptWritable(config),
  io: codexIo,
  login: chatGptLogin,
  proxyBaseUrl: codexProxyBaseUrl(config.port),
  proxySwitch: codexProxySwitch,
});

registerChatGptRoutes(app, {
  login: chatGptLogin,
  writable: chatGptWritable(config),
  usedBy: async () => ({
    mainModel: await chatGptSync.isOn(),
    codexWorkers: await codexPlanAllowed(),
  }),
  agentsLeft: planAgentsLeft,
  isReady: () => upstream.isReady(),
  async readUsage() {
    let response = await readPlanUsage(false);
    if (response.error?.code === "unauthorized") {
      await chatGptSync.replaceRefused();
      response = await readPlanUsage(true);
    }
    if (!response.success || !response.usage) {
      throw new Error(
        response.error?.message || "ChatGPT did not say how much of the plan is used",
      );
    }
    return response.usage;
  },
});

// Settings → Telegram and Settings → Slack: a channel's account, routes and pairing,
// edited straight in the gateway's own state files — see `channels/state.ts` for why
// the BFF, not the protocol, touches them.
/**
 * The human names of a bound pair, for the pairing notice Telegram gets.
 * Best effort over the one permanent connection (the same internal round
 * trip the context sizer uses): whatever cannot be resolved reads null, and
 * nothing throws — the notice must send with names or without.
 */
async function telegramBindingNames(agentId: string, conversationId: string) {
  // One retrieve each, in parallel — same-by-id round trips the context sizer
  // uses, so neither worst case stacks (≈8 s total, not 16) nor does a name
  // hide past some list page.
  const [agent, conversation] = await Promise.all([
    upstream
      .request<AgentRetrieveResponseMessage>(
        { type: "agent_retrieve", request_id: `bff-telegram-${randomUUID()}`, agent_id: agentId },
        8_000,
      )
      .catch(() => null),
    conversationId === "default"
      ? Promise.resolve(null)
      : upstream
          .request<ConversationRetrieveResponseMessage>(
            {
              type: "conversation_retrieve",
              request_id: `bff-telegram-${randomUUID()}`,
              conversation_id: conversationId,
            },
            8_000,
          )
          .catch(() => null),
  ]);
  return {
    agent: oneLine(agent?.success ? agent.agent?.name : null, 60),
    conversation: oneLine(conversation?.success ? conversation.conversation?.summary : null, 80),
  };
}

/** A name that reaches a chat notice: one line, clipped, whatever it holds. */
function oneLine(value: string | null | undefined, max: number): string | null {
  const text = (value ?? "").replace(/\s+/g, " ").trim();
  if (!text) return null;
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

// Settings → Telegram, Settings → Slack and Settings → WhatsApp: the bot accounts, the
// linked device's account, routes and pairing, edited straight in the gateway's own
// state files — see `channels/state.ts` for why the BFF, not the browser, touches
// them. Per-channel gating lives in the routes: no profile token means no gateway,
// and one token means only its own channel. `ChannelId` is a subset of the feature
// flags' keys by design, so the lookup cannot drift from the flag record.
registerChannelRoutes(app, {
  isReady: () => upstream.isReady(),
  channelEnabled: (channel) => config.features[channel],
  io: codexIo,
  bindingNames: telegramBindingNames,
  log,
});

// Settings → Web: the native web tools' switch, backend status and a test
// search — all of it in `web-tools/routes.ts`.
registerWebToolsRoutes(app, {
  isReady: () => upstream.isReady(),
  searchEnabled: config.features.web,
  io: codexIo,
  resyncMods,
  backends: webToolsBackends,
  searxngUrl: config.webTools.searxngUrl,
  ddgMcpUrl: config.webTools.ddgMcpUrl,
});

// Settings → Image generation: the endpoint the agents' `generate_image` draws
// through, its status, and a test draw — all BFF-local, all in `images/routes.ts`.
registerImagesRoutes(app, {
  imagesEnabled: config.features.images,
  store: imagesSettings,
  isReady: () => upstream.isReady(),
  read: codexIo.read,
  resyncMods,
});

// Settings → About's update check: one GitHub request, lazily, reported and never
// applied — the upgrade itself is `scripts/update.sh` on the host.
const updateSettings = new UpdateSettingsStore(config.updateSettingsFile);
const updateChecker = new UpdateChecker({
  runningVersion: uiVersion,
  log: (message) => log(message),
});
registerUpdatesRoutes(app, { checker: updateChecker, settings: updateSettings, log });

// Settings → Providers & models: the providers the operator added and what they
// declared about each model. Both live in one store and both drive the providers
// mod; the routes are in `providers/routes.ts`.
registerProviderRoutes(app, {
  isReady: () => upstream.isReady(),
  modelCaps,
  providerSight,
  contextSizer,
  resyncMods,
  defaults: defaultModel,
  fallback: { heal: (reason) => modelFallback?.heal(reason) ?? Promise.resolve([]) },
  reconcile: () => reconcileProviders({ modelCaps, log }),
  servedContext,
  async connect(providerId, fields) {
    // `baseUrl` is not among the fields upstream advertises for these hosts, but
    // `resolveProviderConnectionFields` reads it for every provider and stores it.
    const response = await upstream.request<ConnectProviderResponseMessage>({
      type: "connect_provider",
      request_id: `bff-connect-${randomUUID()}`,
      target: "local",
      provider_id: providerId,
      fields,
    });
    if (!response.success) throw new Error(response.error || `${providerId}: connect failed`);
  },
  disconnect: disconnectProvider,
  chatGpt: {
    writable: chatGptWritable(config),
    isOn: () => chatGptSync.isOn(),
    enable: () => chatGptSync.enable(),
    disable: () => chatGptSync.disable(),
  },
  readDiagnostics: () => codexIo.read(MOD_DIAGNOSTICS_PATH),
});

// The Context sheet's numbers: the context size in force (typed or declared),
// what the model promises per reply, and where the conversation therefore
// compacts. Reading it also sizes the agent, which is how an agent created after
// the last connect gets a window that matches its model. GET answers with the
// values as they are; PUT stores a typed size and writes the window it implies.
app.get("/api/context-size", async (c) => {
  if (!upstream.isReady()) return c.text("App-server is not connected", 503);
  const agentId = c.req.query("agent_id");
  if (!agentId) return c.text("agent_id is required", 400);
  const conversationId = c.req.query("conversation_id") || null;
  try {
    const retrieve = () =>
      Promise.all([
        upstream.request<AgentRetrieveResponseMessage>(
          {
            type: "agent_retrieve",
            request_id: `bff-size-agent-${randomUUID()}`,
            agent_id: agentId,
          },
          10_000,
        ),
        conversationId && conversationId !== "default"
          ? upstream.request<ConversationRetrieveResponseMessage>(
              {
                type: "conversation_retrieve",
                request_id: `bff-size-conv-${randomUUID()}`,
                conversation_id: conversationId,
              },
              10_000,
            )
          : Promise.resolve(null),
      ]);
    let [agent, conversation] = await retrieve();
    // Retune before answering: an agent whose window disagrees with its model's
    // declaration is retuned here, once. The agent just fetched is passed in, so
    // this costs nothing extra; only the rare case that actually wrote a window (a
    // newly created agent) is worth reading it back, and it is read back so the
    // number shown is the number just written.
    const resized = await contextSizer
      .ensure(agentId, agent.success ? (agent.agent ?? null) : null)
      .catch(() => false);
    // The same for the conversation's own window — the scope `ensure` never
    // reached, and the one that can carry a raw size from before the reserve
    // arithmetic existed. Both records are already in hand, so this costs extra
    // reads only when the conversation really does carry an override.
    const resizedConversation = await contextSizer
      .ensureConversation(
        agentId,
        conversationId ?? "",
        agent.success ? (agent.agent ?? null) : null,
        conversation?.conversation ?? null,
      )
      .catch(() => false);
    if (resized || resizedConversation) [agent, conversation] = await retrieve();
    const handle = modelHandleFrom(conversation, agent.success ? (agent.agent ?? null) : null);
    const declared = contextSizer.capsFor(handle);
    const inForce = effectiveContextLimit(
      agent.success ? (agent.agent ?? null) : null,
      conversation?.conversation ?? null,
    );
    return c.json(
      accounting({
        limit: inForce,
        typedAgent: contextSizes.get(`agent:${agentId}`),
        typedConversation: conversationId ? contextSizes.get(`conv:${conversationId}`) : null,
        declared,
        conversationOwnsWindow: conversationOwnWindow(conversation?.conversation ?? null) !== null,
      }),
    );
  } catch (error) {
    return c.text(errorMessage(error), 502);
  }
});

// The same floor the sheet enforces: a window below this cannot hold a system
// prompt, a tool schema and a summary, whatever the server claims (`use-context-limit.ts`).
const MIN_CONTEXT_SIZE = 30_000;

app.put("/api/context-size", async (c) => {
  if (!upstream.isReady()) return c.text("App-server is not connected", 503);
  const body = (await c.req.json().catch(() => null)) as {
    agent_id?: unknown;
    conversation_id?: unknown;
    scope?: unknown;
    tokens?: unknown;
  } | null;
  const agentId = typeof body?.agent_id === "string" ? body.agent_id : null;
  if (!agentId) return c.text("agent_id is required", 400);
  const conversationId = typeof body?.conversation_id === "string" ? body.conversation_id : null;
  const scope =
    body?.scope === "conversation" && conversationId
      ? ({ kind: "conversation", agentId, conversationId } as const)
      : ({ kind: "agent", agentId } as const);
  const tokens = body?.tokens === null || body?.tokens === undefined ? null : Number(body.tokens);
  if (tokens !== null && (!Number.isFinite(tokens) || tokens < MIN_CONTEXT_SIZE)) {
    return c.text(`A context size is at least ${MIN_CONTEXT_SIZE.toLocaleString()} tokens`, 400);
  }
  try {
    const handle = await modelHandleFor(
      agentId,
      scope.kind === "conversation" ? conversationId : null,
    );
    // A size that cannot hold the model's own output leaves nothing to compact
    // into: the window it implies is the size itself and every request is then
    // refused, so refuse the size instead of storing it.
    if (tokens !== null) {
      const maxOutput = contextSizer.capsFor(handle)?.maxTokens ?? null;
      const budget = contextBudget(maxOutput);
      if (tokens <= budget) {
        return c.text(
          maxOutput === null
            ? `A context size is at least ${budget.toLocaleString()} tokens`
            : `A context size must be more than ${budget.toLocaleString()} tokens: the ${maxOutput.toLocaleString()}-token output has to fit inside it, with room for the summary`,
          400,
        );
      }
    }
    const { output, written } = await contextSizer.setSize(scope, tokens, handle);
    return c.json({ output, written });
  } catch (error) {
    return c.text(errorMessage(error), 502);
  }
});

// What agents currently have as native tools from the MCP side: the curated
// Google tools the grant allows, and which servers the bridge reaches.
app.get("/api/native-tools", async (c) => {
  // Gated like its siblings: the catalog is a cache, and an empty one after a
  // BFF restart reads as "no MCP servers configured" unless the answer says
  // the app-server is not connected yet.
  if (!upstream.isReady()) return c.text("App-server is not connected", 503);
  const { tools, failures } = mcpCatalog.snapshot();
  const servers = [...new Set(tools.map((t) => t.server.name))];
  return c.json({
    google: availableGoogleTools(tools, config.google.mcpUrl).specs.map((s) => s.name),
    bridge: { servers, tools: tools.length, failures: Object.fromEntries(failures) },
  });
});

// ── Claude Code workers ─────────────────────────────────────────────────────
// Settings → Claude Code, and the run viewer. See `claude/` for what the files
// are; the io plumbing is the same `codexIo` — one app-server file channel.

registerClaudeRoutes(app, {
  isReady: () => upstream.isReady(),
  claudeEnabled: config.features.claude,
  io: claudeIo,
});

// ── Subagent run transcripts ────────────────────────────────────────────────
// Runs → subagent runs: every task's durable log, read off this container's own
// bind of the scratchpad the app-server writes (`docker/compose.yml`), not over
// the socket. That is what lets a finished run open after the process that ran it
// is gone — and what makes these two routes answer while the app-server is down.
// No profile token applies to a directory the app-server always writes, so the
// gate is the session `index.ts` puts in front of `/api/*` and nothing else.
const taskRuns = createTaskLogStore();
registerTaskRunRoutes(app, taskRuns);

// ── Dream (memory consolidation) ─────────────────────────────────────────
// The Memory tab's Run dream / Auto dream surface: the BFF composes the fixed
// per-agent run script under the task-logs root and answers status from it;
// execution happens inside the app-server container, carried by a subagent or
// a cron task the Tasks tab can see. See `dream/`.
registerDreamRoutes(app, {
  request: (command) => upstream.request(command) as Promise<Record<string, unknown>>,
  log,
});

// ── Remote pi worker ─────────────────────────────────────────────────────
// Everything here is BFF-local: settings and keys on `bff-data`, runs captured
// from the BFF's own ssh spawns. No upstream file channel, no app-server
// involved — so `pi/routes.ts` holds the handlers and takes the service,
// the profile token and the mod resync as arguments.
registerPiRoutes(app, {
  piService,
  piEnabled: config.features.pi,
  resyncMods,
  hardened,
});

// ── Google (Gmail / Calendar / Tasks) ───────────────────────────────────────
// Agents use Google through the `google-mcp` sidecar; this is where the user
// decides how far. The policy and the token live on volumes only the BFF and
// the sidecar mount — never the app-server, where agent shells run — so an
// agent cannot change its own access. See `google/`.

/** The shared MCP list is only how agents find the sidecar; access is decided there. */
async function syncGoogleMcpEntry(serving: boolean): Promise<void> {
  if (!upstream.isReady()) return; // retried by `reapply` on the next connect
  // Every Google change passes through here (save, connect, disconnect,
  // reapply), and each can change which Google tools the sidecar offers.
  refreshToolsAfterGoogleChange();
  // Inside the queue, so a Google change landing next to a Settings → MCP save
  // adds to the list as it is afterwards rather than as it was when this began.
  const wrote = await updateMcpServers(mcpIo, (servers) => {
    const listed = servers.some((server) => server.url === config.google.mcpUrl);
    if (serving === listed) return servers;
    return serving
      ? [...servers, { name: "google", transport: "http", url: config.google.mcpUrl }]
      : servers.filter((server) => server.url !== config.google.mcpUrl);
  });
  if (wrote) log(`Google: ${serving ? "added to" : "removed from"} the shared MCP list`);
}

const googleService = new GoogleService({
  io: createGoogleFsIo(config.google.policyDir, config.google.credsDir),
  fetch: (input, init) => fetch(input, init),
  redirectUri: config.google.redirectUri,
  syncMcpEntry: syncGoogleMcpEntry,
  // The `google` profile token: stored settings intact, sidecar and MCP entry
  // off while it is absent. See `GoogleServiceDeps.profileEnabled`.
  profileEnabled: () => config.features.google,
  // The env client, when present, is the live one for the consent too — the same
  // pair `SIGNIN=google` signs in with. Settings keeps its own pair as the
  // fallback; see `GoogleServiceDeps.envClient`.
  envClient: {
    clientId: config.google.envClientId,
    clientSecret: config.google.envClientSecret,
  },
  log,
});

registerGoogleRoutes(app, {
  googleService,
  profileEnabled: config.features.google,
  writesAllowed: googleWritesAllowed(config),
  mcpUrl: config.google.mcpUrl,
  redirectUri: config.google.redirectUri,
  publicOrigin: config.publicOrigin,
  hardened,
});

// Failed turns for one conversation, which the transcript cannot reload on its
// own: the app-server never stores them. See `session/turn-errors.ts`.
app.get("/api/turn-errors", (c) => {
  const agentId = c.req.query("agent_id");
  const conversationId = c.req.query("conversation_id");
  if (!agentId || !conversationId) return c.text("Missing agent_id or conversation_id", 400);
  return c.json({ errors: turnErrors.list(scopeKeyOf(agentId, conversationId)) });
});

// Token usage of the last turn and the one in flight, per conversation, so
// every device shows the same gauge. See `session/turn-usage.ts`.
app.get("/api/turn-usage", (c) => {
  const agentId = c.req.query("agent_id");
  const conversationId = c.req.query("conversation_id");
  if (!agentId || !conversationId) return c.text("Missing agent_id or conversation_id", 400);
  return c.json(turnUsage.get(scopeKeyOf(agentId, conversationId)));
});

// A real HTTP URL for a workspace file, so a chat-message link or the Files
// tab can hand the browser a plain download instead of driving the read_file
// WS command itself. Goes through the app-server exactly like every other
// file command — no new upstream surface, just a new way to reach the
// existing one over HTTP instead of the browser's multiplexed WS session.
// How much of a file `/api/files/download` will hold, and how many of them at
// once. Upstream answers `read_file` in base64 (it caps the raw file at 25 MB),
// and the response is held twice here — the base64 text and the decoded bytes —
// so one 25 MB download is ~60 MB of heap. Nothing else bounds how many run at
// the same time, and this is the process holding the only upstream connection:
// an OOM here cancels every turn in flight, with no drain to save them — an
// unsignalled kill is the one shutdown the drain in `shutdown.ts` cannot cover.
// Two, not four: the same ceiling `files/upload.ts` sets for the same reason, so
// the worst case is ~120 MB rather than ~240 MB, and a fourth file queues.
const MAX_DOWNLOAD_BYTES = 25 * 1024 * 1024;
const MAX_DOWNLOADS_IN_FLIGHT = 2;
let downloadsInFlight = 0;

app.get("/api/files/download", async (c) => {
  const path = c.req.query("path");
  if (!path) return c.text("Missing path", 400);

  const violation = workspaceViolation({ type: "read_file", path });
  if (violation) return c.text(violation, 400);

  // Same reason as the WS path: a symlink under /work resolves outside it and
  // the app-server follows it without resolving.
  const symlink = symlinkViolation(path, WORKSPACE_ROOT);
  if (symlink) return c.text(symlink, 400);

  const inline = c.req.query("inline") != null;

  // The bytes are on this process's own mount: stream them from there. Only a
  // BFF running outside the container (bare `bun run dev`, no mount) still asks
  // the app-server for them.
  if (workspaceMounted) {
    const guard = guardDownload({ maxBytes: MAX_DOWNLOAD_BYTES }, path);
    if (!guard.ok) return c.text(guard.text, guard.status as 400 | 404 | 413);
    // `?inline=1` (chat-message links) asks for a viewable response; only PDFs
    // and raster images actually get one — see `inlineContentType`.
    const inlineType = inline ? inlineContentType(guard.filename) : null;
    return new Response(Bun.file(guard.real), {
      headers: {
        ...hardened,
        "content-type": inlineType ?? "application/octet-stream",
        "content-disposition": contentDisposition(
          guard.filename,
          inlineType ? "inline" : "attachment",
        ),
        "content-length": String(guard.size),
      },
    });
  }

  if (!upstream.isReady()) return c.text("App-server is not connected", 503);

  if (downloadsInFlight >= MAX_DOWNLOADS_IN_FLIGHT) {
    return c.text("Too many downloads at once", 503);
  }
  downloadsInFlight += 1;
  try {
    return await readWorkspaceFile(path, inline);
  } finally {
    downloadsInFlight -= 1;
  }
});

/** One workspace file, read through the app-server and turned into a download. */
async function readWorkspaceFile(path: string, inline: boolean): Promise<Response> {
  let response: ReadFileResponseMessage;
  try {
    response = await upstream.request<ReadFileResponseMessage>({
      type: "read_file",
      path,
      request_id: `bff-download-${randomUUID()}`,
      encoding: "base64",
    });
  } catch (error) {
    return hardenedResponse(hardened, errorMessage(error), {}, 502);
  }

  if (!response.success || typeof response.content !== "string") {
    return hardenedResponse(hardened, response.error ?? "Failed to read file", {}, 404);
  }

  // Four base64 characters per three raw bytes. Checked before decoding, so an
  // oversized file costs the base64 text only, never the second copy.
  if ((response.content.length >> 2) * 3 > MAX_DOWNLOAD_BYTES) {
    return hardenedResponse(
      hardened,
      `File is too large to download (${Math.floor(MAX_DOWNLOAD_BYTES / (1024 * 1024))} MB max)`,
      {},
      413,
    );
  }

  // A Buffer IS a Uint8Array, so it goes straight to Response. Wrapping it in
  // `new Uint8Array(bytes)` would copy the whole decoded file again for no
  // reason — and this route already holds the base64 string from upstream plus
  // the decoded bytes.
  const bytes = Buffer.from(response.content, "base64");
  const filename = path.split("/").pop() || "download";
  // `?inline=1` (chat-message links) asks for a viewable response; only PDFs
  // and raster images actually get one — see `inlineContentType`.
  const inlineType = inline ? inlineContentType(filename) : null;
  return hardenedResponse(hardened, bytes, {
    "content-type": inlineType ?? "application/octet-stream",
    "content-disposition": contentDisposition(filename, inlineType ? "inline" : "attachment"),
    "content-length": String(bytes.length),
  });
}

// ── Upload a file into the workspace (Files → Upload) ─────────────────────
// The mirror of /api/files/download above: raw bytes in, one base64 `write_file`
// out, so a phone can put a photo or a PDF where an agent can read it. The
// handlers live in `files/upload.ts` because the app-server applies no workspace
// root to a base64 write: the whole guard chain — clamp, plain filename, symlink
// walk, size cap, in-flight cap — is ours, and it is unit-tested there. The
// per-user limiter and the session gate already cover `/api/*`.
app.post("/api/files/upload", async (c) => {
  const path = c.req.query("path");
  if (!path) return c.text("Missing path", 400);
  const violation = uploadViolation(path);
  if (violation) return hardenedResponse(hardened, violation, {}, 400);

  const tooLarge = declaredSizeViolation(c.req.header("content-length") ?? null);
  if (tooLarge) return hardenedResponse(hardened, tooLarge, {}, 413);

  if (!upstream.isReady()) return c.text("App-server is not connected", 503);

  // Read chunk-wise so an undeclared body over the cap is refused while it
  // arrives rather than after it is buffered.
  const bytes = await readUploadBody(c.req.raw.body);
  if (!bytes) {
    return hardenedResponse(
      hardened,
      `File is too large to upload (${Math.floor(MAX_UPLOAD_BYTES / (1024 * 1024))} MB max)`,
      {},
      413,
    );
  }

  const result = await putWorkspaceFile(path, bytes, (frame) =>
    upstream.request<WriteFileResponseMessage>(frame),
  );
  if (result.status !== 200) {
    return hardenedResponse(hardened, result.text ?? "Failed to write file", {}, result.status);
  }
  return c.json(result.json);
});

// ── Delete a workspace file or folder (Files → the row's trash) ───────────
// The one file verb the app-server protocol does not have: no delete, no rename,
// no move. So it happens here, over the BFF's own bind of the workspace, and the
// whole guard chain (session, clamp, the floor under it, symlink walk, realpath
// re-check) lives in `files/delete.ts` with its own tests. Nothing goes upstream.
// The mount is in `files/routes.ts` so a test can hand a real Hono app a real
// request; see `files/routes.test.ts`.
registerFilesRoutes(app, { hardened });

// ── Git history (Files → History) ──────────────────────────────────────────
// Upstream exposes only branch commands and the app-server image ships no git
// binary, so the log is read here, against the BFF's own mount of /work,
// and nothing goes upstream. The handlers (session, workspace clamp, symlink
// guard, realpath re-check, then git) live in `git/routes.ts`; this is only
// the HTTP plumbing. See that file and `git/log.ts` for the reasoning.

app.get("/api/git/repo", async (c) => {
  return gitResponse(
    c,
    await gitRepoResponse({ hasSession: !!c.get("session") }, { path: c.req.query("path") }),
  );
});

app.get("/api/git/log", async (c) => {
  return gitResponse(
    c,
    await gitLogResponse(
      { hasSession: !!c.get("session") },
      {
        path: c.req.query("path"),
        limit: c.req.query("limit"),
        skip: c.req.query("skip"),
      },
    ),
  );
});

app.get("/api/git/commit", async (c) => {
  return gitResponse(
    c,
    await gitCommitResponse(
      { hasSession: !!c.get("session") },
      { path: c.req.query("path"), sha: c.req.query("sha") },
    ),
  );
});

function gitResponse(c: Context, result: GitRouteResult): Response {
  // The handler picked the status; plain numbers do not satisfy Hono's json
  // overload, which is the entire reason for the cast.
  const status = result.status as 200;
  return result.json !== undefined
    ? c.json(result.json, status)
    : c.text(result.text ?? "", status);
}

// ── Static SPA ───────────────────────────────────────────────────────────────
// Registered last: Hono matches in order, so /api, /auth and the health probes
// above always win. In local development Vite serves the app instead and
// proxies those paths here, so a missing build is not an error.
const webDist = process.env.WEB_DIST ?? "web/dist";

// An unknown path under the API namespaces is a mistake, not a client-side
// route. Without these the fallback below answered `/api/typo` with 200 + the
// HTML shell, so the browser client's `.json()` failed on `<` instead of
// reporting a missing endpoint, and anything asserting a status code got a false
// pass. Registered here (Hono matches in order) so every real route above wins.
app.all("/api/*", (c) => c.text("Not found", 404));
app.all("/push/*", (c) => c.text("Not found", 404));

// Cache policy for the build, wrapping only the two static routes below. Every
// name Vite emits under `/assets/` carries a content hash, so those bytes never
// change and `immutable` for a year is honest; the shell, the service worker and
// the manifest must be revalidated every visit or an update never lands. Bun's
// file response carries no cache header at all, which is why a fresh install
// refetched the whole bundle on every open.
app.use("*", async (c, next) => {
  await next();
  c.header(
    "cache-control",
    c.req.path.startsWith("/assets/")
      ? "public, max-age=31536000, immutable"
      : "no-cache, no-store, must-revalidate",
  );
});

// Any real file in the build — hashed `/assets/*`, and the root-level PWA files
// `sw.js`, `manifest.webmanifest`, `icon-*.png`. Without this the catch-all
// below answered `/sw.js` and `/manifest.webmanifest` with the HTML shell, so
// the service worker never registered and the manifest never parsed — the app
// looked like a PWA in source but could not be installed. `serveStatic` calls
// `next()` when the file is absent, so client routes still fall through.
app.get("*", serveStatic({ root: webDist }));

// SPA fallback — every unmatched GET renders the app shell so client-side
// routes survive a reload or a deep link.
app.get("*", serveStatic({ path: `${webDist}/index.html` }));

/** A fresh session for `email`, and the `set-cookie` value that carries it. */
function mintSession(email: string): { session: SessionPayload; cookie: string } {
  const session: SessionPayload = {
    email,
    exp: Math.floor(Date.now() / 1000) + config.sessionTtlSeconds,
    via: config.signin,
    epoch: sessionEpoch.current(),
  };
  const token = encodeSession(session, config.sessionSecret);
  return { session, cookie: buildSessionCookie(token, config.sessionTtlSeconds, secureCookies) };
}

/**
 * End every session minted so far. The epoch bump is what refuses the cookies;
 * the open sockets were authenticated once, at their upgrade, so they are
 * dropped too — with an ordinary close, so each client reconnects and is judged
 * on the cookie it holds now: the device that just changed the password comes
 * straight back, every other one is told it is signed out.
 */
function revokeSessions(): void {
  sessionEpoch.bump();
  registry.closeAll(SESSIONS_REVOKED_CLOSE_CODE, "Sessions revoked");
}

/** An application close code the client treats like any dropped link: reconnect. */
const SESSIONS_REVOKED_CLOSE_CODE = 4000;

// ── WebSocket ────────────────────────────────────────────────────────────────
interface SocketData {
  /** Null for an upgrade accepted only to be told it is signed out; see `/ws`. */
  user: SessionUser | null;
  sessionId: string;
}

/**
 * Close code for "signed out". A refused upgrade (401) reaches the browser as
 * a bare 1006, indistinguishable from being offline, so the client retried
 * forever; a close code after the handshake is the one signal it can read.
 */
const AUTH_REQUIRED_CLOSE_CODE = 4401;

// PUBLIC_ORIGIN is only a declaration of intent; the bind address is the
// enforcement — for the half of it that is ours. Under Compose the boundary is the
// published port on the host (`BFF_BIND`, declared here as LETTA_HOST_BIND and
// checked at boot), and the BFF must answer on the namespace's interfaces: a DNAT
// never arrives on the container's own loopback, which is the whole reason the old
// DEV_BYPASS_ALLOW_REMOTE existed. With no host bind declared nothing is publishing
// us, so this is a bare `bun run dev` and an unauthenticated one binds itself to
// loopback instead of leaning on the developer to remember.
const bindHostname =
  config.signin === "none" && !process.env.LETTA_HOST_BIND?.trim() ? "127.0.0.1" : "0.0.0.0";

// gzip for the build's text assets and JSON; see `compress.ts`. Downloads and
// avatars are bytes somebody else already chose the encoding of.
const compressor = new ResponseCompressor({
  immutable: (path) => path.startsWith("/assets/"),
  skip: (path) => path === "/api/files/download" || path.startsWith("/api/avatars"),
});

const server = Bun.serve<SocketData>({
  port: config.port,
  hostname: bindHostname,

  async fetch(request, bunServer) {
    const url = new URL(request.url);

    if (url.pathname === "/ws") {
      // A WebSocket handshake is not subject to CORS, and SameSite=Lax does not
      // cover upgrades — so without this check any page the signed-in user
      // visits could open a socket to this BFF and act as them.
      const origin = checkUpgradeOrigin(
        request.headers.get("origin"),
        config.access,
        config.publicOrigin,
        request.headers.get("host"),
        config.agentApps.guardedHostPorts,
      );
      if (!origin.ok) {
        log(`Refused /ws upgrade: ${origin.reason}`);
        return hardenedResponse(hardened, "Forbidden origin", {}, 403);
      }

      // Signed out is accepted and then closed with AUTH_REQUIRED_CLOSE_CODE
      // (see `open` below), so the client can tell it apart from offline. A
      // session minted from the Access JWT rides back on the 101's cookie.
      const resolved = await resolveSession(request, sessionDeps);
      // The authenticated identity rides along in `data`, so the socket never
      // has to re-derive it from cookies after the upgrade.
      const upgraded = bunServer.upgrade(request, {
        ...(resolved?.setCookie ? { headers: { "set-cookie": resolved.setCookie } } : {}),
        data: {
          user: resolved ? { email: resolved.session.email, exp: resolved.session.exp } : null,
          sessionId: "",
        } satisfies SocketData,
      });
      if (upgraded) return undefined;
      return hardenedResponse(hardened, "WebSocket upgrade failed", {}, 400);
    }

    // The auto-archive sweep's ops handle: the same loopback rule as the mods
    // surface (`internal-tools/http.ts`) — browsers never arrive on loopback,
    // and a same-host proxy forward carries `Origin`.
    if (url.pathname === "/internal/auto-archive/sweep") {
      if (
        request.method !== "POST" ||
        !isLoopback(bunServer.requestIP(request)?.address) ||
        request.headers.get("origin")
      ) {
        return new Response("Not found", { status: 404 });
      }
      // One door with the timers: the flag inside `runAutoArchivePass` is what
      // keeps a route hit off the back of a slow scheduled pass. A skipped
      // pass answers with zeroes and the flag's reason, not a fake swept count.
      const summary = await runAutoArchivePass("manual");
      return new Response(
        JSON.stringify(summary ?? { swept: 0, archived: 0, perAgent: [], skipped: true }),
        {
          headers: { "content-type": "application/json" },
        },
      );
    }

    // A subscription-mode Codex worker's model calls (`codex/chatgpt/proxy.ts`).
    const proxied = await codexProxy.handle(request, {
      clientAddress: bunServer.requestIP(request)?.address,
      keepOpen: () => bunServer.timeout(request, 0),
    });
    if (proxied) return proxied;

    // The web-tools mod's calls: loopback only, before Hono's session layer.
    const internal = await handleInternalTools(
      request,
      bunServer.requestIP(request)?.address,
      () => toolHandlers,
      workerAccessFor,
    );
    if (internal) return internal;

    // The peer address rides along as Hono's env: the one route that needs it
    // (`GET /auth/login` under SIGNIN=none) has no other way to learn it.
    const response = await app.fetch(request, {
      clientAddress: bunServer.requestIP(request)?.address,
    });
    return compressor.apply(request, url.pathname, response);
  },

  websocket: {
    open(ws: ServerWebSocket<SocketData>) {
      if (!ws.data.user) {
        ws.send(JSON.stringify({ type: "__bff_auth_required" }));
        ws.close(AUTH_REQUIRED_CLOSE_CODE, "Authentication required");
        return;
      }
      ws.data.sessionId = registry.add(
        {
          send: (data) => ws.send(data),
          close: (code, reason) => ws.close(code, reason),
        },
        ws.data.user,
      );
    },

    message(ws: ServerWebSocket<SocketData>, message: string | Buffer) {
      if (!ws.data.sessionId) return;
      registry.handleSessionMessage(
        ws.data.sessionId,
        typeof message === "string" ? message : message.toString("utf8"),
      );
    },

    close(ws: ServerWebSocket<SocketData>) {
      // Browser socket only. The upstream connection is untouched, so any
      // in-flight turn keeps running.
      registry.remove(ws.data.sessionId);
    },
  },
});

// A socket is authenticated at its upgrade and never again, so an open tab would
// otherwise outlive its 30-day session for as long as it stayed open.
setInterval(() => {
  registry.closeExpired(Math.floor(Date.now() / 1000), AUTH_REQUIRED_CLOSE_CODE, "Session expired");
}, 60_000).unref();

log(`Access: ${config.access === "cloudflared" ? "Cloudflare Tunnel" : "direct"}`);
log(`Sign-in: ${signinLabel(config.signin)}`);
const featureNames = enabledFeatureNames(config.features);
log(
  `Features: ${
    featureNames.length > 0 ? featureNames.join(", ") : "(none — no feature token in LETTA_MODE)"
  }`,
);
log(`Listening on ${bindHostname}:${server.port} (public origin ${config.publicOrigin})`);
log(`Host port listens on ${config.hostBind}`);
log(`App-server: ${config.appServerUrl}`);
// Whether agents can serve anything the network reaches is a decision with a port
// block behind it, and the block comes from configuration this process is handed —
// so the log says which way it went rather than leaving it to be inferred from
// whether an agent's link happens to load.
log(agentAppsBootLine(config.agentApps));
const agentAppsNotice = unauthenticatedAgentAppsNotice(config);
if (agentAppsNotice) {
  log(`! ${agentAppsNotice}`);
}
// A misbuilt image without git would otherwise be noticed only as a quiet 503
// on the first History open; say it out loud once here instead.
void checkGitAvailability(runGit, (message) => log(message));
log(
  signinHasAddress(config.signin)
    ? `Allowlisted addresses: ${config.allowedUsers.join(", ") || "(none — nobody can sign in)"}`
    : `Allowlist: not used by SIGNIN=${config.signin}`,
);
// Setting the list for a method that gets no address to match is a
// configuration that reads as if it protected something.
if (!signinHasAddress(config.signin) && config.allowedUsers.length > 0) {
  log(
    `NOTE: ALLOWED_USERS is set, but SIGNIN=${config.signin} has no address to check — it is unused.`,
  );
}

// Cookies are scoped by host, not by port, and a `Secure` cookie is the only kind
// plain http never carries. So when the app is served over http on the host
// agent apps are opened on, the browser attaches the session cookie to every
// request it makes to an agent's app — and the agent reads it off its own server.
// Nothing to warn about when the block is not published: there is no app to share
// the cookie with.
if (config.agentApps.published) {
  const publicUrl = new URL(config.publicOrigin);
  const appHost = process.env.AGENT_APP_HOST?.trim().toLowerCase() ?? "";
  const shared = appHost
    ? appHost === publicUrl.hostname.toLowerCase()
    : isLoopbackHostname(publicUrl.hostname);
  if (publicUrl.protocol === "http:" && shared && config.signin !== "none") {
    log(
      `! Agent apps (host ports ${config.agentApps.host.first}-${config.agentApps.host.last}) are opened on ${
        appHost || publicUrl.hostname
      }, the same ` +
        "plain-http host as this app, so the browser sends your session cookie to them. " +
        "Give them their own hostname (AGENT_APP_HOST) or serve this app over https.",
    );
  }
}

// A deleted conversation waits in this queue for the app-server's own start-up step to remove its
// transcript, so it is the one part of the state tree this container writes. Saying it at boot is
// the only way a delete that never landed would ever be noticed: the UI has already forgotten the
// conversation, and the files have not.
log(
  existsSync(config.purgeQueueDir)
    ? `purge queue ${config.purgeQueueDir}: ${conversationDeletions.pendingCount()} conversation deletion(s) waiting for the app-server to start`
    : `purge queue MISSING at ${config.purgeQueueDir} — deleting a conversation cannot be queued; check the compose mount`,
);

if (config.signin === "none") {
  log("!".repeat(72));
  log("SIGN-IN IS OFF — nothing authenticates a visitor: anyone who reaches");
  log(`this port is the owner. Host bind ${config.hostBind}; keep it on a machine only you use.`);
  log("!".repeat(72));
}

// Reading the store here also warms the memo `setup_required` is built from, so
// the first `/api/status` after this never reads the file.
if (config.signin === "password") {
  void passwords.claimed().then((claimed) => {
    if (claimed) return;
    log("!".repeat(72));
    log("NO PASSWORD SET — this instance is unclaimed. Open it and choose one:");
    log(`the first visitor to get there owns it. ${config.publicOrigin}`);
    log("!".repeat(72));
  });
}

// Closing the upstream connection cancels every turn in flight (it is the only
// subscriber of every scope), so shutdown first drains: browsers keep being
// served and the connection stays open until no turn is running, bounded by
// SHUTDOWN_DRAIN_TIMEOUT_SECONDS. A second signal skips the wait.
let shuttingDown = false;
let secondSignal: () => void = () => {};
const interrupted = new Promise<void>((resolve) => {
  secondSignal = resolve;
});

async function shutdown(signal: string): Promise<void> {
  log(`Received ${signal}, shutting down`);
  // From here the drain owns the close: a keepalive expiry mid-drain would
  // cancel the very turns the drain is waiting on (LET-18).
  upstream.requestShutdown();
  await drainActiveTurns({
    // A background worker can outlive the turn that started it, and its answers
    // stream through this process.
    activeScopes: () => [
      ...(upstream.isReady() ? registry.activeScopes() : []),
      ...Array.from({ length: codexProxy.activeWorkers }, (_, i) => ({
        agent_id: "codex-worker",
        conversation_id: `worker-${i + 1}`,
      })),
    ],
    timeoutMs: config.shutdownDrainTimeoutMs,
    log,
    interrupted,
  });
  upstream.stop();
  await server.stop(true);
  // A renewal spends the stored refresh token: leaving before its answer is on disk
  // would end the login. Bounded by the request's own timeout.
  await Promise.race([chatGptLogin.idle(), interrupted]);
  process.exit(0);
}

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    if (shuttingDown) {
      log(`Received ${signal} again, not waiting any longer`);
      secondSignal();
      return;
    }
    shuttingDown = true;
    void shutdown(signal);
  });
}
