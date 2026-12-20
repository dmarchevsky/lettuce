import { describe, expect, test } from "bun:test";
import { AppServerRequestTimeoutError } from "@letta-ai/letta-code/app-server-client";
import type { UpstreamConnection } from "../upstream/connection.ts";
import { type RegistryOptions, SessionRegistry, type SessionSocket } from "./registry.ts";

/**
 * `isScopeWatched` decides whether a push is sent or silently dropped, so these
 * pin down the one thing that must be true: only a *visible* session with the
 * conversation on screen suppresses a notification.
 *
 * It used to ask whether any session was merely subscribed. A backgrounded
 * desktop tab keeps its WebSocket open for hours, so one open tab suppressed
 * every push on every device — the bug these exist to keep fixed.
 */
const fakeUpstream = {
  getState: () => "connected",
  getInfo: () => null,
  isReady: () => true,
  send: () => {},
  isInternalRequest: () => false,
  markInternal: () => {},
  getGeneration: () => 1,
  onReconnect: () => {},
} as unknown as UpstreamConnection;

function setup() {
  const registry = new SessionRegistry(fakeUpstream, 100, () => {});
  const socket: SessionSocket = { send: () => {}, close: () => {} };
  const open = () => registry.add(socket, { email: "someone@example.com" });
  const watch = (id: string, visible: boolean, scope: { a: string; c: string } | null) =>
    registry.handleSessionMessage(
      id,
      JSON.stringify({
        type: "__bff_watching",
        visible,
        scope: scope ? { agent_id: scope.a, conversation_id: scope.c } : null,
      }),
    );
  return { registry, open, watch };
}

const SCOPE = "agent-1::conv-1";
const here = { a: "agent-1", c: "conv-1" };
const elsewhere = { a: "agent-1", c: "conv-2" };

describe("isScopeWatched", () => {
  test("a visible session with the conversation on screen is watching", () => {
    const { registry, open, watch } = setup();
    watch(open(), true, here);
    expect(registry.isScopeWatched(SCOPE)).toBe(true);
  });

  test("a hidden tab is not watching, even though its socket is still open", () => {
    const { registry, open, watch } = setup();
    watch(open(), false, here);
    expect(registry.isScopeWatched(SCOPE)).toBe(false);
  });

  test("a visible session on another conversation is not watching this one", () => {
    const { registry, open, watch } = setup();
    watch(open(), true, elsewhere);
    expect(registry.isScopeWatched(SCOPE)).toBe(false);
  });

  test("a session that never reported watches nothing", () => {
    const { registry, open } = setup();
    open();
    expect(registry.isScopeWatched(SCOPE)).toBe(false);
  });

  test("one visible session is enough, among hidden ones", () => {
    const { registry, open, watch } = setup();
    watch(open(), false, here);
    watch(open(), true, here);
    expect(registry.isScopeWatched(SCOPE)).toBe(true);
  });

  test("issuing scoped commands does not by itself count as watching", () => {
    // `session.scopes` still grows for replay and fan-out; push suppression
    // deliberately no longer rides on it.
    const { registry, open } = setup();
    const id = open();
    registry.handleSessionMessage(
      id,
      JSON.stringify({
        type: "conversation_messages_list",
        runtime: { agent_id: here.a, conversation_id: here.c },
      }),
    );
    expect(registry.isScopeWatched(SCOPE)).toBe(false);
  });

  test("a closed session stops watching", () => {
    const { registry, open, watch } = setup();
    const id = open();
    watch(id, true, here);
    registry.remove(id);
    expect(registry.isScopeWatched(SCOPE)).toBe(false);
  });
});

/**
 * Activity must reach every session, not only those subscribed to the busy
 * conversation — the whole point is to show turns running elsewhere.
 */
describe("activity broadcast", () => {
  function recordingSocket() {
    const sent: { type: string; active?: unknown }[] = [];
    const socket: SessionSocket = { send: (raw) => sent.push(JSON.parse(raw)), close: () => {} };
    return { socket, sent };
  }
  const busy = {
    type: "update_device_status",
    runtime: { agent_id: "agent-1", conversation_id: "conv-1" },
    device_status: { is_processing: true },
  } as never;

  test("a session subscribed elsewhere still hears about it, and late joiners get it in hello", () => {
    const registry = new SessionRegistry(fakeUpstream, 100, () => {});
    const early = recordingSocket();
    const id = registry.add(early.socket, { email: "someone@example.com" });
    registry.handleSessionMessage(
      id,
      JSON.stringify({
        type: "__bff_resume",
        from_seq: null,
        scopes: [{ agent_id: "agent-1", conversation_id: "conv-2" }],
      }),
    );

    registry.handleUpstreamFrame(busy);
    // The scope arrives with its `started_at` stamp (epoch ms, stamped at the
    // flip into processing) — the clock is the point of it, so the exact
    // number is not this test's claim.
    expect(early.sent.filter((m) => m.type === "__bff_activity").map((m) => m.active)).toEqual([
      [{ agent_id: "agent-1", conversation_id: "conv-1", started_at: expect.any(Number) }],
    ]);

    const late = recordingSocket();
    registry.add(late.socket, { email: "someone@example.com" });
    expect(late.sent.find((m) => m.type === "__bff_hello")?.active).toEqual([
      { agent_id: "agent-1", conversation_id: "conv-1", started_at: expect.any(Number) },
    ]);
  });

  test("an upstream drop clears the set", () => {
    const registry = new SessionRegistry(fakeUpstream, 100, () => {});
    const tab = recordingSocket();
    registry.add(tab.socket, { email: "someone@example.com" });
    registry.handleUpstreamFrame(busy);
    registry.broadcastUpstreamState("disconnected", null);
    expect(tab.sent.filter((m) => m.type === "__bff_activity").at(-1)?.active).toEqual([]);
  });
});

/**
 * A response to a request the BFF made itself is not a browser's response, and
 * it is not an unsolicited frame either. Without the internal-id check it fell
 * through to the broadcast path, so a `bff-download-*` `read_file_response`
 * carried whole file contents to every connected session — and into the replay
 * buffer, where a later reconnect replayed them again.
 */
describe("internal upstream responses", () => {
  function fileResponse(requestId: string) {
    return {
      type: "read_file_response",
      request_id: requestId,
      path: "/work/agent-1/secret.md",
      content: "TOP SECRET",
      success: true,
    } as never;
  }

  function setup(ids: string[]) {
    const upstream = {
      getState: () => "connected",
      getInfo: () => null,
      isReady: () => true,
      send: () => {},
      isInternalRequest: (id: string) => ids.includes(id),
      markInternal: () => {},
      onReconnect: () => {},
    } as unknown as UpstreamConnection;
    const registry = new SessionRegistry(upstream, 100, () => {});
    const sent: Record<string, unknown>[] = [];
    const socket: SessionSocket = { send: (raw) => sent.push(JSON.parse(raw)), close: () => {} };
    registry.add(socket, { email: "someone@example.com" });
    return { registry, sent };
  }

  test("an internal response is neither relayed nor buffered", () => {
    const { registry, sent } = setup(["bff-download-abc"]);
    expect(sent.map((m) => m.type)).toEqual(["__bff_hello"]);

    registry.handleUpstreamFrame(fileResponse("bff-download-abc"));

    expect(sent.map((m) => m.type)).toEqual(["__bff_hello"]);
    expect(registry.latestSeq).toBe(0);
  });

  test("an orphaned response for a departed session still falls through", () => {
    const { registry, sent } = setup([]);
    registry.handleUpstreamFrame(fileResponse("web-1"));
    expect(sent).toHaveLength(2);
    expect(registry.latestSeq).toBe(1);
  });
});

/**
 * The lexical clamp says a path is under /work; that says nothing about whether
 * a component of it is a symlink pointing elsewhere. The app-server resolves
 * nothing — `read_file` reads straight through — so the BFF has to check the
 * components itself or the workspace boundary is decorative.
 */
describe("symlink escape", () => {
  test("a planted link inside the workspace cannot be read through", () => {
    const upstream = {
      getState: () => "connected",
      getInfo: () => null,
      isReady: () => true,
      send: () => {},
      isInternalRequest: () => false,
      markInternal: () => {},
      onReconnect: () => {},
    } as unknown as UpstreamConnection;
    const sent: Record<string, unknown>[] = [];
    const socket: SessionSocket = { send: (raw) => sent.push(JSON.parse(raw)), close: () => {} };
    const registry = new SessionRegistry(
      upstream,
      100,
      () => {},
      "/work",
      (path: string) => ({
        isSymbolicLink: () => path === "/work/agent-1/link",
      }),
    );
    const id = registry.add(socket, { email: "someone@example.com" });

    registry.handleSessionMessage(
      id,
      JSON.stringify({
        type: "read_file",
        request_id: "r1",
        path: "/work/agent-1/link/settings.json",
      }),
    );
    const refusal = sent.find((m) => m.request_id === "r1");
    expect(refusal?.type).toBe("__bff_error");
    expect(String(refusal?.message)).toContain("symlink");
  });

  test("a real path with no links still goes through", () => {
    const upstream = {
      getState: () => "connected",
      getInfo: () => null,
      isReady: () => true,
      send: () => {},
      isInternalRequest: () => false,
      markInternal: () => {},
      onReconnect: () => {},
    } as unknown as UpstreamConnection;
    const sent: Record<string, unknown>[] = [];
    const socket: SessionSocket = { send: (raw) => sent.push(JSON.parse(raw)), close: () => {} };
    const registry = new SessionRegistry(
      upstream,
      100,
      () => {},
      "/work",
      () => ({
        isSymbolicLink: () => false,
      }),
    );
    const id = registry.add(socket, { email: "someone@example.com" });

    registry.handleSessionMessage(
      id,
      JSON.stringify({ type: "read_file", request_id: "r2", path: "/work/agent-1/notes.md" }),
    );
    expect(sent.find((m) => m.type === "__bff_error" && m.request_id === "r2")).toBeUndefined();
  });
});

describe("broadcastPiProgress", () => {
  function piSetup() {
    const registry = new SessionRegistry(fakeUpstream, 100, () => {});
    const sent: Record<string, unknown>[] = [];
    const socket: SessionSocket = { send: (raw) => sent.push(JSON.parse(raw)), close: () => {} };
    const open = () => registry.add(socket, { email: "someone@example.com" });
    const watchPi = (id: string, pi: boolean) =>
      registry.handleSessionMessage(
        id,
        JSON.stringify({ type: "__bff_watching", scope: null, visible: true, pi }),
      );
    return { registry, sent, open, watchPi };
  }

  test("the facts factory is never called while nobody opted in", async () => {
    const { registry, open } = piSetup();
    open();
    let built = false;
    await registry.broadcastPiProgress(() => {
      built = true;
      return { runId: "r1" };
    });
    expect(built).toBe(false);
  });

  test("an opted-in session receives the frame, others do not", async () => {
    const { registry, sent, open, watchPi } = piSetup();
    const watcher = open();
    open();
    watchPi(watcher, true);
    await registry.broadcastPiProgress(() => ({ runId: "r1", state: "running" }));
    const frames = sent.filter((m) => m.type === "__bff_pi_progress");
    // `add` greets each session with a hello; only the watcher gets a frame.
    expect(frames).toHaveLength(1);
    expect(frames[0]?.runId).toBe("r1");
  });

  test("opting back out stops the frames", async () => {
    const { registry, sent, open, watchPi } = piSetup();
    const id = open();
    watchPi(id, true);
    watchPi(id, false);
    await registry.broadcastPiProgress(() => ({ runId: "r1" }));
    expect(sent.filter((m) => m.type === "__bff_pi_progress")).toHaveLength(0);
  });
});

/**
 * A repeat `runtime_start` asks the app-server for a state replay it has already
 * done for this connection, and on a slow disk that replay is seconds during
 * which nobody else is answered. The BFF can answer it locally; these pin both
 * the answer and every case that must still go upstream.
 */
describe("repeat runtime_start", () => {
  const scope = { agent_id: "agent-1", conversation_id: "conv-1" };
  const cwd = "/work/agent-1";
  const start = (requestId: string, extra: Record<string, unknown> = {}) => ({
    type: "runtime_start",
    request_id: requestId,
    ...scope,
    wait_for_replay: true,
    cwd,
    ...extra,
  });
  const status = (isProcessing: boolean) =>
    ({
      type: "update_device_status",
      runtime: scope,
      device_status: { is_processing: isProcessing },
    }) as never;
  const queued = {
    type: "update_queue",
    runtime: scope,
    queue: [{ id: "q1" }],
  } as never;
  const subagents = {
    type: "update_subagent_state",
    runtime: scope,
    subagents: [{ subagent_id: "sub-1", name: "worker", state: "running" }],
  } as never;

  function setup(options: RegistryOptions = {}) {
    const forwarded: Record<string, unknown>[] = [];
    const sent: Record<string, unknown>[] = [];
    const clock = { now: 1_000, generation: 1 };
    const upstream = {
      getState: () => "connected",
      getInfo: () => null,
      isReady: () => true,
      send: (frame: Record<string, unknown>) => forwarded.push(frame),
      isInternalRequest: () => false,
      markInternal: () => {},
      getGeneration: () => clock.generation,
      onReconnect: () => {},
    } as unknown as UpstreamConnection;
    const registry = new SessionRegistry(upstream, 100, () => {}, undefined, undefined, {
      cacheNow: () => clock.now,
      ...options,
    });
    const socket: SessionSocket = { send: (raw) => sent.push(JSON.parse(raw)), close: () => {} };
    const id = registry.add(socket, { email: "someone@example.com" });
    const ask = (command: Record<string, unknown>) =>
      registry.handleSessionMessage(id, JSON.stringify(command));
    /**
     * Ask once the way the wire works: the app-server replays state, then answers.
     * The order is the whole difficulty of this feature — a cache that only opens
     * an entry when the answer arrives throws away every frame of that replay.
     */
    const startOnce = (frames: never[] = []) => {
      ask(start("web-1"));
      for (const frame of frames) registry.handleUpstreamFrame(frame);
      registry.handleUpstreamFrame({
        type: "runtime_start_response",
        request_id: forwarded[0]?.request_id,
        success: true,
      } as never);
      sent.length = 0;
    };
    return { registry, forwarded, sent, ask, startOnce, clock };
  }

  test("the first open goes upstream: nothing is remembered yet", () => {
    const { ask, forwarded } = setup();
    ask(start("web-1"));
    expect(forwarded).toHaveLength(1);
  });

  test("the next open is answered here, with the live state the replay was for", () => {
    const { forwarded, sent, ask, startOnce } = setup();
    startOnce([status(true), queued]);

    ask(start("web-2"));

    expect(forwarded).toHaveLength(1);
    expect(sent.map((m) => m.type)).toEqual([
      "update_device_status",
      "update_queue",
      "runtime_start_response",
    ]);
    const reply = sent.at(-1) as Record<string, unknown>;
    expect(reply.request_id).toBe("web-2");
    expect(reply.success).toBe(true);
    expect(reply.answered_from_cache).toBe(true);
    expect(reply.runtime).toEqual(scope);
  });

  test("the newest status is the one handed over", () => {
    const { sent, ask, startOnce } = setup();
    startOnce([status(true), status(false)]);

    ask(start("web-2"));

    expect(sent.filter((m) => m.type === "update_device_status")).toHaveLength(1);
    expect(sent[0]?.device_status).toEqual({ is_processing: false });
  });

  test("another cwd is another runtime, so it goes upstream", () => {
    const { forwarded, ask, startOnce } = setup();
    startOnce([status(false)]);
    ask(start("web-2", { cwd: "/elsewhere" }));
    expect(forwarded).toHaveLength(2);
  });

  test("a start carrying anything else is the app-server's question", () => {
    const { forwarded, ask, startOnce } = setup();
    startOnce([status(false)]);
    ask(start("web-2", { mode: "acceptEdits" }));
    expect(forwarded).toHaveLength(2);
  });

  test("a new upstream connection is a different answer", () => {
    const { forwarded, ask, startOnce, clock } = setup();
    startOnce([status(false)]);
    clock.generation += 1;
    ask(start("web-2"));
    expect(forwarded).toHaveLength(2);
  });

  test("an upstream drop invalidates the answer even at the same generation", () => {
    const { forwarded, ask, startOnce, registry } = setup();
    startOnce([status(false)]);
    registry.broadcastUpstreamState("disconnected", null);
    registry.broadcastUpstreamState("connected", null);
    ask(start("web-2"));
    expect(forwarded).toHaveLength(2);
  });

  test("a start the app-server refused is never remembered as a success", () => {
    const { forwarded, ask, registry } = setup();
    ask(start("web-1"));
    registry.handleUpstreamFrame({
      type: "runtime_start_response",
      request_id: forwarded[0]?.request_id,
      success: false,
      error: "No such conversation",
    } as never);
    registry.handleUpstreamFrame(status(false));

    ask(start("web-2"));

    expect(forwarded).toHaveLength(2);
  });

  test("a busy conversation that has gone silent asks the server again", () => {
    const { forwarded, sent, ask, startOnce, clock } = setup();
    startOnce([status(true)]);
    clock.now += 61_000;

    ask(start("web-2"));

    expect(forwarded).toHaveLength(2);
    expect(sent.map((m) => m.type)).not.toContain("runtime_start_response");
  });

  test("an idle conversation stays answerable however long it sits", () => {
    const { forwarded, ask, startOnce, clock } = setup();
    startOnce([status(false)]);
    clock.now += 600_000;
    ask(start("web-2"));
    expect(forwarded).toHaveLength(1);
  });

  test("an approval waiting on a human goes back upstream", () => {
    const { forwarded, ask, startOnce, registry } = setup();
    startOnce([status(true)]);
    // The replay is what re-delivers the card the user has to click, so while one
    // is outstanding the app-server has to be the one asked. Flat scope fields,
    // which is how `control_request` carries them on the wire.
    registry.handleUpstreamFrame({
      type: "control_request",
      request_id: "approval-1",
      agent_id: "agent-1",
      conversation_id: "conv-1",
      request: { tool_name: "bash", input: { command: "rm -r /" } },
    } as never);

    ask(start("web-2"));

    expect(forwarded).toHaveLength(2);
  });

  test("a turn that has ended goes back upstream", () => {
    const { forwarded, ask, startOnce, registry } = setup();
    startOnce([status(true)]);
    // Upstream evicts the idle runtime with the turn, so the next open is a cold
    // start as far as the server is concerned and must not be answered here.
    registry.handleUpstreamFrame({ type: "turn_finished", runtime: scope } as never);

    ask(start("web-2"));

    expect(forwarded).toHaveLength(2);
  });

  test("RUNTIME_START_CACHE=off puts every start back upstream", () => {
    const { forwarded, ask, startOnce } = setup({ cacheRuntimeStart: false });
    startOnce([status(false)]);
    ask(start("web-2"));
    expect(forwarded).toHaveLength(2);
  });

  test("a running subagent travels with the answer", () => {
    const { forwarded, sent, ask, startOnce } = setup();
    startOnce([status(true), subagents]);

    ask(start("web-2"));

    expect(forwarded).toHaveLength(1);
    // A reload mid-turn would otherwise lose the child's progress and its Stop.
    expect(sent.map((m) => m.type)).toEqual([
      "update_device_status",
      "update_subagent_state",
      "runtime_start_response",
    ]);
  });

  test("a start nobody asked to answer is still remembered", () => {
    const { forwarded, sent, ask, registry } = setup();
    // No `request_id`, so nothing comes back to settle it — but the replay it
    // causes still tells this connection the runtime is up, which is all the
    // next open needs.
    ask({ type: "runtime_start", ...scope, wait_for_replay: true, cwd });
    registry.handleUpstreamFrame(status(false));
    expect(forwarded).toHaveLength(1);

    ask(start("web-2"));

    expect(forwarded).toHaveLength(1);
    expect(sent.some((m) => m.type === "runtime_start_response")).toBe(true);
  });
});

/**
 * Upstream streams `list_memory` five entries per frame, all under one
 * request id, `done: true` only on the last (letta-code
 * `src/websocket/listener/commands/memory.ts`). The SPA resolves its request
 * on the first frame it sees, so the merge here is what keeps the Memory tab
 * from presenting the first five files as the whole list — and what keeps the
 * leftover chunks out of the broadcast path, which used to hand every open
 * tab a whole agent's memory and stuff the replay buffer with it.
 */
describe("memory listing chunks", () => {
  function memorySetup(command: Record<string, unknown> = {}) {
    const forwarded: Record<string, unknown>[] = [];
    const sent: Record<string, unknown>[] = [];
    const otherSent: Record<string, unknown>[] = [];
    const upstream = {
      getState: () => "connected",
      getInfo: () => null,
      isReady: () => true,
      send: (frame: Record<string, unknown>) => forwarded.push(frame),
      isInternalRequest: () => false,
      markInternal: () => {},
      getGeneration: () => 1,
      onReconnect: () => {},
    } as unknown as UpstreamConnection;
    const registry = new SessionRegistry(upstream, 100, () => {});
    const socket: SessionSocket = { send: (raw) => sent.push(JSON.parse(raw)), close: () => {} };
    const other: SessionSocket = {
      send: (raw) => otherSent.push(JSON.parse(raw)),
      close: () => {},
    };
    const id = registry.add(socket, { email: "someone@example.com" });
    registry.add(other, { email: "other@example.com" });
    registry.handleSessionMessage(
      id,
      JSON.stringify({ type: "list_memory", request_id: "web-1", agent_id: "agent-1", ...command }),
    );
    const bffId = forwarded[0]?.request_id as string;
    expect(typeof bffId).toBe("string");
    const entry = (i: number) => ({
      relative_path: `notes/${i}.md`,
      content: `# ${i}`,
      size: 3,
      is_system: false,
      description: null,
    });
    const chunk = (ids: number[], done: boolean, extra: Record<string, unknown> = {}) =>
      ({
        type: "list_memory_response",
        request_id: bffId,
        entries: ids.map(entry),
        done,
        total: 6,
        success: true,
        memfs_enabled: true,
        memfs_initialized: true,
        ...extra,
      }) as never;
    const responses = (box: Record<string, unknown>[]) =>
      box.filter((m) => m.type === "list_memory_response");
    return { registry, id, sent, otherSent, forwarded, chunk, responses };
  }

  test("every chunk arrives as one merged response, to the requester only", () => {
    const { registry, sent, otherSent, chunk, responses } = memorySetup();

    registry.handleUpstreamFrame(chunk([1, 2], false));
    registry.handleUpstreamFrame(chunk([3, 4], false));
    expect(responses(sent)).toHaveLength(0);
    expect(responses(otherSent)).toHaveLength(0);

    registry.handleUpstreamFrame(chunk([5, 6], true));

    const mine = responses(sent);
    expect(mine).toHaveLength(1);
    const merged = mine[0] as Record<string, unknown>;
    expect(merged.request_id).toBe("web-1");
    expect((merged.entries as { relative_path: string }[]).map((e) => e.relative_path)).toEqual([
      "notes/1.md",
      "notes/2.md",
      "notes/3.md",
      "notes/4.md",
      "notes/5.md",
      "notes/6.md",
    ]);
    expect(merged.done).toBe(true);
    expect(merged.total).toBe(6);
    expect(merged.success).toBe(true);
    expect(merged.memfs_enabled).toBe(true);
    // The other session never sees another agent's memory, and nothing was
    // sequenced into the replay buffer either.
    expect(responses(otherSent)).toHaveLength(0);
    expect(registry.latestSeq).toBe(0);
  });

  /**
   * The Memory tab asks for `include_references` so it can draw which files link
   * to which (upstream parses the [[wiki links]] in `memory.ts` and returns a
   * resolved path per entry). The merge is a concatenation, so the only way this
   * breaks is a merge that rebuilds entries instead of carrying them — and the
   * chunker splits on content size, so a later chunk could otherwise stand in
   * for an earlier one and lose the arrays with it.
   */
  test("per-file link references survive the merge", () => {
    const { registry, sent, forwarded, responses } = memorySetup({ include_references: true });
    const bffId = forwarded[0]?.request_id as string;
    expect(forwarded[0]?.include_references).toBe(true);

    const file = (path: string, references: string[]) => ({
      relative_path: path,
      content: `# ${path}`,
      size: 8,
      is_system: false,
      description: null,
      references,
    });
    registry.handleUpstreamFrame({
      type: "list_memory_response",
      request_id: bffId,
      entries: [file("index/home.md", ["people/ana.md"])],
      done: false,
      total: 2,
      success: true,
    } as never);
    registry.handleUpstreamFrame({
      type: "list_memory_response",
      request_id: bffId,
      entries: [file("people/ana.md", ["index/home.md"])],
      done: true,
      total: 2,
      success: true,
    } as never);

    const mine = responses(sent);
    expect(mine).toHaveLength(1);
    const entries = (mine[0] as { entries: { relative_path: string; references?: string[] }[] })
      .entries;
    expect(entries.map((e) => [e.relative_path, e.references])).toEqual([
      ["index/home.md", ["people/ana.md"]],
      ["people/ana.md", ["index/home.md"]],
    ]);
  });

  test("a listing that fits in one frame answers once, unchanged", () => {
    const { registry, sent, chunk, responses } = memorySetup();

    registry.handleUpstreamFrame(chunk([1], true));

    const mine = responses(sent);
    expect(mine).toHaveLength(1);
    expect((mine[0] as { request_id: string }).request_id).toBe("web-1");
    expect((mine[0] as { entries: unknown[] }).entries).toHaveLength(1);
  });

  test("an empty listing answers once with nothing", () => {
    const { registry, sent, chunk, responses } = memorySetup();

    registry.handleUpstreamFrame(chunk([], true));

    const mine = responses(sent);
    expect(mine).toHaveLength(1);
    expect((mine[0] as { entries: unknown[] }).entries).toHaveLength(0);
    expect(mine[0]?.success).toBe(true);
  });

  test("a refusal settles the listing immediately", () => {
    const { registry, sent, chunk, responses } = memorySetup();

    registry.handleUpstreamFrame(
      chunk([], false, { success: false, error: "memfs unavailable", total: 0 }) as never,
    );

    const mine = responses(sent);
    expect(mine).toHaveLength(1);
    expect(mine[0]?.success).toBe(false);
    expect(mine[0]?.error).toBe("memfs unavailable");
    expect(mine[0]?.request_id).toBe("web-1");
  });

  test("a refusal after partial chunks relays the failure, not the partials", () => {
    const { registry, sent, chunk, responses } = memorySetup();

    registry.handleUpstreamFrame(chunk([1, 2], false));
    registry.handleUpstreamFrame(chunk([], true, { success: false, error: "disk gone" }) as never);

    const mine = responses(sent);
    expect(mine).toHaveLength(1);
    expect(mine[0]?.success).toBe(false);
    expect(mine[0]?.error).toBe("disk gone");
    expect((mine[0] as { entries?: unknown[] }).entries ?? []).toHaveLength(0);
  });

  test("a chunk orphaned by a departed session reaches nobody", () => {
    const { registry, id, sent, otherSent, chunk, responses } = memorySetup();

    registry.handleUpstreamFrame(chunk([1, 2], false));
    registry.remove(id); // the tab went away mid-stream
    registry.handleUpstreamFrame(chunk([3, 4], true));

    expect(responses(sent)).toHaveLength(0);
    expect(responses(otherSent)).toHaveLength(0);
    expect(registry.latestSeq).toBe(0);
  });

  test("the watchdog of a departed session says nothing", () => {
    const { registry, id, sent, chunk, responses } = memorySetup();
    const armed: (() => void)[] = [];
    const real = globalThis.setTimeout;
    globalThis.setTimeout = ((fn: () => void) => {
      armed.push(fn);
      return 0 as unknown as ReturnType<typeof setTimeout>;
    }) as typeof setTimeout;
    try {
      registry.handleUpstreamFrame(chunk([1, 2], false));
      registry.remove(id);
      armed[armed.length - 1]?.();
      expect(responses(sent)).toHaveLength(0);
    } finally {
      globalThis.setTimeout = real;
    }
  });

  test("a stream that never says done fails loudly instead of hanging", () => {
    const { registry, sent, chunk, responses } = memorySetup();
    const armed: (() => void)[] = [];
    const real = globalThis.setTimeout;
    globalThis.setTimeout = ((fn: () => void) => {
      armed.push(fn);
      return 0 as unknown as ReturnType<typeof setTimeout>;
    }) as typeof setTimeout;
    try {
      registry.handleUpstreamFrame(chunk([1, 2], false));
      expect(responses(sent)).toHaveLength(0);
      expect(armed.length).toBeGreaterThan(0);
      armed[armed.length - 1]?.();

      const mine = responses(sent);
      expect(mine).toHaveLength(1);
      expect(mine[0]?.success).toBe(false);
      expect(String(mine[0]?.error)).toContain("ended early");
      expect(mine[0]?.request_id).toBe("web-1");
      // What did arrive is still handed over, so the tab is not left emptier
      // than the stream got.
      expect((mine[0] as { entries: unknown[] }).entries).toHaveLength(2);
    } finally {
      globalThis.setTimeout = real;
    }
  });
});

describe("closing browser sockets", () => {
  function tab(registry: SessionRegistry, exp?: number) {
    const closes: Array<{ code?: number; reason?: string }> = [];
    registry.add(
      { send: () => {}, close: (code, reason) => closes.push({ code, reason }) },
      { email: "someone@example.com", ...(exp === undefined ? {} : { exp }) },
    );
    return closes;
  }

  test("closeAll drops every tab — what a revoked session epoch asks for", () => {
    const registry = new SessionRegistry(fakeUpstream, 100, () => {});
    const first = tab(registry);
    const second = tab(registry, 2_000);
    expect(registry.closeAll(4000, "Sessions revoked")).toBe(2);
    expect(first).toEqual([{ code: 4000, reason: "Sessions revoked" }]);
    expect(second).toHaveLength(1);
  });

  test("closeExpired drops only the tabs whose session has run out", () => {
    const registry = new SessionRegistry(fakeUpstream, 100, () => {});
    const expired = tab(registry, 1_000);
    const live = tab(registry, 2_000);
    const unbounded = tab(registry);
    expect(registry.closeExpired(1_500, 4401, "Session expired")).toBe(1);
    expect(expired).toEqual([{ code: 4401, reason: "Session expired" }]);
    expect(live).toEqual([]);
    expect(unbounded).toEqual([]);
  });

  test("the hello frame does not echo the session's expiry to the page", () => {
    const registry = new SessionRegistry(fakeUpstream, 100, () => {});
    const sent: string[] = [];
    registry.add(
      { send: (data) => sent.push(data), close: () => {} },
      { email: "someone@example.com", exp: 5 },
    );
    expect(JSON.parse(sent[0] ?? "{}").user).toEqual({ email: "someone@example.com" });
  });
});

/**
 * LET-29: an old conversation can carry tens of megabytes of inline pictures,
 * and a frame that size is what stops a transcript arriving at all. The BFF
 * owns the reply to `conversation_messages_list`, so it is where the browser's
 * copy gets bounded — and where a send that did not go out has to say so.
 */
describe("history replies and oversized sends", () => {
  function wired() {
    const upstreamSends: Record<string, unknown>[] = [];
    const upstream = {
      getState: () => "connected",
      getInfo: () => null,
      isReady: () => true,
      send: (frame: Record<string, unknown>) => {
        upstreamSends.push(frame);
      },
      isInternalRequest: () => false,
      markInternal: () => {},
      getGeneration: () => 1,
      onReconnect: () => {},
    } as unknown as UpstreamConnection;

    const logs: string[] = [];
    const registry = new SessionRegistry(upstream, 100, (message) => logs.push(message));
    const toBrowser: string[] = [];
    const sessionId = registry.add(
      { send: (data) => void toBrowser.push(data), close: () => {} },
      { email: "someone@example.com" },
    );
    return { registry, sessionId, upstreamSends, logs, toBrowser };
  }

  /** The sentence that marks a row as one the image tool wrote (see `session/history-images.ts`). */
  function savedTo(count: number): { type: "text"; text: string } {
    const names = Array.from({ length: count }, (_, i) => `generated/a-fox-${i + 1}.png`).join(
      ", ",
    );
    return { type: "text", text: `Drew ${count} pictures at 1024x1024. Saved to ${names}.` };
  }

  async function replyFrames(have: string[]): Promise<Record<string, unknown>[]> {
    for (let i = 0; i < 200 && have.length < 2; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    // The first frame is the hello every session is sent when it opens.
    return have.slice(1).map((raw) => JSON.parse(raw) as Record<string, unknown>);
  }

  test("an oversized picture in a history reply is bounded before the browser sees it", async () => {
    const { registry, sessionId, upstreamSends, logs, toBrowser } = wired();
    registry.handleSessionMessage(
      sessionId,
      JSON.stringify({
        type: "conversation_messages_list",
        request_id: "web-9",
        runtime: { agent_id: "agent-1", conversation_id: "conv-1" },
      }),
    );
    const forwarded = upstreamSends[0] as { type: string; request_id: string };
    expect(forwarded.type).toBe("conversation_messages_list");

    registry.handleUpstreamFrame({
      type: "conversation_messages_list_response",
      request_id: forwarded.request_id,
      success: true,
      messages: [
        {
          id: "m1",
          role: "user",
          content: [
            savedTo(1),
            {
              type: "image",
              mimeType: "image/png",
              data: Buffer.alloc(200_000, 9).toString("base64"),
            },
          ],
        },
      ],
    } as never);

    const [reply] = await replyFrames(toBrowser);
    expect(reply?.request_id).toBe("web-9");
    const messages = (reply?.messages ?? []) as { content: { type: string }[] }[];
    expect(messages[0]?.content.map((part) => part.type)).toEqual(["text"]);
    expect(logs.some((line) => line.includes("undecodable dropped"))).toBe(true);
  });

  test("a normal history reply is forwarded as it arrived", async () => {
    const { registry, sessionId, upstreamSends, logs, toBrowser } = wired();
    registry.handleSessionMessage(
      sessionId,
      JSON.stringify({ type: "conversation_messages_list", request_id: "web-10" }),
    );
    const forwarded = upstreamSends[0] as { request_id: string };
    registry.handleUpstreamFrame({
      type: "conversation_messages_list_response",
      request_id: forwarded.request_id,
      success: true,
      messages: [{ id: "m1", content: [{ type: "text", text: "just text" }] }],
    } as never);

    const [reply] = await replyFrames(toBrowser);
    expect(reply?.request_id).toBe("web-10");
    const messages = (reply?.messages ?? []) as { content: unknown[] }[];
    expect(messages[0]?.content).toEqual([{ type: "text", text: "just text" }]);
    expect(logs.filter((line) => line.includes("History reply"))).toEqual([]);
  });

  test("a history reply over four megabytes of pictures says how big it was", async () => {
    // Nothing is previewed here — an attachment has no file behind it — so this is
    // the case where the only thing the log can offer is the size, which is
    // exactly what the ticket's silent failure was missing.
    const { registry, sessionId, upstreamSends, logs, toBrowser } = wired();
    registry.handleSessionMessage(
      sessionId,
      JSON.stringify({ type: "conversation_messages_list", request_id: "web-11" }),
    );
    const forwarded = upstreamSends[0] as { request_id: string };
    registry.handleUpstreamFrame({
      type: "conversation_messages_list_response",
      request_id: forwarded.request_id,
      success: true,
      messages: [
        {
          id: "m1",
          content: [
            { type: "text", text: "a photo, whole" },
            {
              type: "image",
              mimeType: "image/png",
              data: Buffer.alloc(6_000_000, 7).toString("base64"),
            },
          ],
        },
      ],
    } as never);

    const [reply] = await replyFrames(toBrowser);
    // Forwarded whole: an attachment is not ours to shrink.
    const messages = (reply?.messages ?? []) as { content: { data?: string }[] }[];
    expect(messages[0]?.content).toHaveLength(2);
    expect(logs.some((line) => line.includes("5.7 MiB of inline images became"))).toBe(true);
  });

  test("an oversized frame whose send was not accepted is logged with its size", () => {
    const logs: string[] = [];
    const registry = new SessionRegistry(fakeUpstream, 100, (message) => logs.push(message));
    const results: number[] = [];
    for (const result of [0, -1, 1]) {
      registry.add(
        {
          send: () => {
            results.push(result);
            return result;
          },
          close: () => {},
        },
        { email: `someone${results.length}@example.com` },
      );
    }
    const frameLines = (lines: string[]): string[] =>
      lines.filter((line) => line.includes("frame to a browser"));
    expect(frameLines(logs)).toEqual([]);

    // A big unsolicited frame reaches every session; the hello frames were small.
    registry.handleUpstreamFrame({
      type: "tool_return_message",
      otid: "o1",
      tool_return: "x".repeat(1_500_000),
    } as never);

    const lines = frameLines(logs);
    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain("dropped");
    expect(lines[1]).toContain("backpressure");
  });
});

describe("a message too big for a history reply to carry", () => {
  function wire() {
    const toBrowser: string[] = [];
    const toUpstream: string[] = [];
    const socket: SessionSocket = { send: (raw: string) => toBrowser.push(raw), close: () => {} };
    const upstream = {
      getState: () => "connected",
      getInfo: () => null,
      isReady: () => true,
      send: (frame: { type: string }) => toUpstream.push(JSON.stringify(frame)),
      isInternalRequest: () => false,
      markInternal: () => {},
      getGeneration: () => 1,
      onReconnect: () => {},
    } as unknown as UpstreamConnection;
    const registry = new SessionRegistry(upstream, 100, () => {});
    const id = registry.add(socket, { email: "someone@example.com" });
    return { registry, id, toBrowser, toUpstream };
  }

  const inputWith = (chars: number) => ({
    type: "input",
    request_id: "req-1",
    runtime: { agent_id: "agent-1", conversation_id: "conv-1" },
    payload: {
      kind: "create_message",
      messages: [
        {
          role: "user",
          client_message_id: "c1",
          content: [
            { type: "text", text: "four photos" },
            {
              type: "image",
              source: { type: "base64", media_type: "image/png", data: "A".repeat(chars) },
            },
          ],
        },
      ],
    },
  });

  /** Everything the BFF told the browser that was not the hello it sends on open. */
  const answers = (toBrowser: string[]) =>
    toBrowser
      .map((raw) => JSON.parse(raw) as Record<string, unknown>)
      .filter((frame) => frame.type !== "__bff_hello");

  test("it is answered where it came from and never written", () => {
    const { registry, id, toBrowser, toUpstream } = wire();
    registry.handleSessionMessage(id, JSON.stringify(inputWith(3_000_000)));
    expect(toUpstream).toEqual([]);
    const [reply] = answers(toBrowser);
    expect(reply?.type).toBe("__bff_error");
    expect(reply?.request_id).toBe("req-1");
    expect(reply?.code).toBe("attachment_too_large");
    expect(String(reply?.message)).toContain("stops opening");
  });

  test("an ordinary message is forwarded as it always was", () => {
    const { registry, id, toBrowser, toUpstream } = wire();
    registry.handleSessionMessage(id, JSON.stringify(inputWith(50_000)));
    expect(toUpstream.length).toBe(1);
    expect(answers(toBrowser)).toEqual([]);
  });
});

describe("a history page that never comes", () => {
  const { lstatSync } = require("node:fs");

  function wired(
    pages: { messages: unknown[]; has_more?: boolean; next_before?: string | null }[],
    /** When set, every rescue page fails this way instead of answering. */
    rejectPage?: () => Error,
  ) {
    const toBrowser: string[] = [];
    const toUpstream: string[] = [];
    const socket: SessionSocket = {
      send: (raw: string) => toBrowser.push(String(raw)),
      close: () => {},
    };
    let internal = 0;
    let onReconnectFn: (() => void) | null = null;
    const markedInternal: string[] = [];
    const upstream = {
      getState: () => "connected",
      getInfo: () => null,
      isReady: () => true,
      send: (frame: { type: string }) => toUpstream.push(JSON.stringify(frame)),
      isInternalRequest: (id: string) => markedInternal.includes(id),
      markInternal: (id: string) => markedInternal.push(id),
      getGeneration: () => 1,
      onReconnect: (fn: () => void) => {
        onReconnectFn = fn;
      },
      reconnect: () => onReconnectFn?.(),
      markedInternal,
      request: async (command: { request_id: string }) => {
        internal += 1;
        if (rejectPage) throw rejectPage();
        const page = pages.shift() ?? { messages: [], has_more: false, next_before: null };
        return {
          type: "conversation_messages_list_response",
          request_id: command.request_id,
          success: true,
          ...page,
        };
      },
    } as unknown as UpstreamConnection;
    const registry = new SessionRegistry(upstream, 100, () => {}, "/tmp", lstatSync, {
      historyRescueMs: 5,
    });
    const id = registry.add(socket, { email: "someone@example.com" });
    const answers = () =>
      toBrowser
        .map((raw) => JSON.parse(raw) as Record<string, unknown>)
        .filter((f) => f.type !== "__bff_hello");
    return {
      registry,
      id,
      toUpstream,
      answers,
      internals: () => internal,
      markedInternal,
      reconnect: () => onReconnectFn?.(),
    };
  }

  const listCommand = {
    type: "conversation_messages_list",
    request_id: "req-1",
    conversation_id: "conv-1",
    query: { limit: 4 },
  };

  const wait = async (fn: () => boolean) => {
    for (let i = 0; i < 100; i += 1) {
      if (fn()) return true;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    return false;
  };

  test("it is answered from pages instead, under the id the browser asked with", async () => {
    const { registry, id, answers, internals } = wired([
      { messages: [{ id: "m4" }, { id: "m3" }], has_more: true, next_before: "m3" },
      { messages: [{ id: "m2" }, { id: "m1" }], has_more: false, next_before: null },
    ]);
    registry.handleSessionMessage(id, JSON.stringify(listCommand));
    expect(await wait(() => answers().length > 0)).toBe(true);
    const [reply] = answers();
    expect(reply?.type).toBe("conversation_messages_list_response");
    expect(reply?.request_id).toBe("req-1");
    expect((reply?.messages as unknown[]) ?? []).toHaveLength(4);
    expect(reply?.has_more).toBe(false);
    expect(internals()).toBe(2);
  });

  test("the answer that arrives afterwards goes nowhere", async () => {
    const { registry, id, toUpstream, answers } = wired([
      { messages: [{ id: "m1" }], has_more: false, next_before: null },
    ]);
    registry.handleSessionMessage(id, JSON.stringify(listCommand));
    expect(await wait(() => answers().length > 0)).toBe(true);
    // The id the browser's request was forwarded under — upstream may still deliver on it.
    const forwarded = JSON.parse(toUpstream[0] ?? "{}") as { request_id?: string };
    registry.handleUpstreamFrame({
      type: "conversation_messages_list_response",
      request_id: forwarded.request_id,
      success: true,
      messages: [{ id: "late" }],
    } as never);
    expect(answers()).toHaveLength(1);
  });

  test("a rescued request is finished, so a reconnect does not re-read the doomed page", async () => {
    const pages = [{ messages: [{ id: "m1" }], has_more: false, next_before: null }];
    const harness = wired(pages);
    const { registry, id, toUpstream, answers } = harness;
    registry.handleSessionMessage(id, JSON.stringify(listCommand));
    expect(await wait(() => answers().length > 0)).toBe(true);
    const forwarded = JSON.parse(toUpstream[0] ?? "{}") as { request_id?: string };
    const before = toUpstream.length;
    // The fake kept the reconnect callback the registry subscribed with; fire it now.
    (harness as unknown as { reconnect: () => void }).reconnect();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(toUpstream).toHaveLength(before);
    // And the id it can no longer answer for is claimed internal, so its late response goes nowhere.
    expect(String(forwarded.request_id)).toMatch(/^bff-/);
    expect(harness.markedInternal).toContain(String(forwarded.request_id));
  });

  test("a page that runs out its own clock ends the wait with the reason, not a silent timeout", async () => {
    // The size cliff's signature: the rescue's own clock expires, one message at a time. The request
    // must be closed (journal settled, id internal) and the browser told what it cannot get.
    const harness = wired([], () => new AppServerRequestTimeoutError("bff-rescue-1"));
    const { registry, id, toUpstream, answers, markedInternal } = harness;
    registry.handleSessionMessage(id, JSON.stringify(listCommand));
    expect(await wait(() => answers().some((f) => f.type === "__bff_error"))).toBe(true);
    const refusal = answers().find((f) => f.type === "__bff_error") as Record<string, unknown>;
    expect(refusal.request_id).toBe("req-1");
    expect(String(refusal.message)).toContain("too big to be read");
    const forwarded = String(JSON.parse(toUpstream[0] ?? "{}").request_id);
    expect(markedInternal).toContain(forwarded);
    // The doomed original, if it ever turns up, reaches nobody — not this tab, not another's replay.
    const before = answers().length;
    registry.handleUpstreamFrame({
      type: "conversation_messages_list_response",
      request_id: forwarded,
      success: true,
      messages: [{ id: "late" }],
    } as never);
    expect(answers()).toHaveLength(before);
  });

  test("a connection that cannot be asked is not reported as the conversation being unreadable", async () => {
    // A socket down fails every page instantly, and that says nothing about size: the journaled read
    // has to survive for the reconnect that would actually answer it, and no verdict may be shown.
    const harness = wired([], () => new Error("App-server connection is not ready"));
    const { registry, id, toUpstream, answers, markedInternal } = harness;
    registry.handleSessionMessage(id, JSON.stringify(listCommand));
    expect(await wait(() => harness.internals() >= 3)).toBe(true);
    expect(answers().some((f) => f.type === "__bff_error")).toBe(false);
    expect(markedInternal).toEqual([]);
    const before = toUpstream.length;
    harness.reconnect();
    await new Promise((resolve) => setTimeout(resolve, 20));
    // Still journaled, so the reconnect re-sends the read — the recovery this path must not cancel.
    expect(toUpstream.length).toBeGreaterThan(before);
  });

  test("a healthy conversation is left alone: the answer that comes is the answer", async () => {
    const { registry, id, toUpstream, answers, internals } = wired([]);
    registry.handleSessionMessage(id, JSON.stringify(listCommand));
    const forwarded = JSON.parse(toUpstream[0] ?? "{}") as { request_id?: string };
    registry.handleUpstreamFrame({
      type: "conversation_messages_list_response",
      request_id: forwarded.request_id,
      success: true,
      messages: [{ id: "m1" }],
      has_more: false,
      next_before: null,
    } as never);
    // Bounding a page for the browser is async, so the answer lands a tick later.
    expect(await wait(() => answers().length > 0)).toBe(true);
    // The rescue never fires for a conversation that answers: nothing was paged.
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(internals()).toBe(0);
    expect(answers()).toHaveLength(1);
  });
});

/**
 * The browser's own liveness probe (LET-42). A phone comes back to a socket the tunnel already dropped,
 * so the client asks whether the path works — and the answer must cost the app-server nothing, or the
 * watchdog would be visible traffic on every device.
 */
describe("the browser's liveness probe", () => {
  function wiredPing() {
    const toBrowser: Record<string, unknown>[] = [];
    const toUpstream: Record<string, unknown>[] = [];
    const upstream = {
      getState: () => "connected",
      getInfo: () => null,
      isReady: () => true,
      send: (frame: Record<string, unknown>) => {
        toUpstream.push(frame);
      },
      isInternalRequest: () => false,
      markInternal: () => {},
      getGeneration: () => 1,
      onReconnect: () => {},
    } as unknown as UpstreamConnection;
    const registry = new SessionRegistry(upstream, 100, () => {});
    const socket: SessionSocket = {
      send: (text: string | Buffer) => {
        toBrowser.push(
          JSON.parse(typeof text === "string" ? text : text.toString("utf8")) as Record<
            string,
            unknown
          >,
        );
        return 1;
      },
      close: () => {},
    };
    const id = registry.add(socket, { email: "someone@example.com" });
    // `add` itself greets the session; the probe starts after the greeting.
    toBrowser.length = 0;
    toUpstream.length = 0;
    const send = (command: Record<string, unknown>) =>
      registry.handleSessionMessage(id, JSON.stringify(command));
    return { registry, id, send, toBrowser, toUpstream };
  }

  test("a ping gets a pong and nothing goes upstream", () => {
    const { send, toBrowser, toUpstream } = wiredPing();
    send({ type: "__bff_ping" });
    // One frame back, and it carries no sequence number: a pong is not an event to replay.
    expect(toBrowser).toEqual([{ type: "__bff_pong" }]);
    expect(toUpstream).toEqual([]);
  });

  test("a session over its command budget still gets a pong", () => {
    const { send, toBrowser, toUpstream } = wiredPing();
    // Blow the 120-commands-per-10s budget with ordinary reads, then show the two differ.
    for (let i = 0; i < 130; i += 1) send({ type: "agent_list", request_id: `flood-${i}` });
    toBrowser.length = 0;
    toUpstream.length = 0;

    send({ type: "agent_list", request_id: "refused" });
    expect(toBrowser.some((f) => String(f.message ?? "").includes("Rate limit"))).toBe(true);

    send({ type: "__bff_ping" });
    expect(toBrowser.filter((f) => f.type === "__bff_pong")).toHaveLength(1);
    expect(toUpstream).toEqual([]);
  });
});

/**
 * Bun drops a `send` to a browser that is not keeping up — the answer comes
 * back `0` and the frame is gone. The client cannot notice on its own: a
 * session only receives its own scopes' frames from a global sequence, so a
 * hole in the middle reads as a healthy stream. The BFF is the one who knows,
 * so it is the one that must say so — with the one verdict the client already
 * acts on, asked once per gap, and a log line every time.
 */
describe("a dropped send forces a resync", () => {
  const streamFrame = {
    type: "update_device_status",
    runtime: { agent_id: "agent-1", conversation_id: "conv-1" },
    device_status: { is_processing: true },
  } as never;

  function droppingSetup(dropTypes: Set<string>) {
    const logs: string[] = [];
    const registry = new SessionRegistry(fakeUpstream, 100, (line) => logs.push(line));
    const toBrowser: Record<string, unknown>[] = [];
    const socket: SessionSocket = {
      send: (text: string) => {
        const parsed = JSON.parse(text) as Record<string, unknown>;
        if (dropTypes.has(String(parsed.type))) return 0;
        toBrowser.push(parsed);
        return text.length;
      },
      close: () => {},
    };
    const id = registry.add(socket, { email: "someone@example.com" });
    toBrowser.length = 0;
    const notices = () =>
      toBrowser.filter((f) => f.type === "__bff_resume_result" && f.resync_required === true);
    return { registry, id, toBrowser, notices, logs };
  }

  test("a dropped fan-out send tells that session to resync", () => {
    const { registry, toBrowser, notices, logs } = droppingSetup(new Set(["update_device_status"]));
    registry.handleUpstreamFrame(streamFrame);
    expect(notices()).toHaveLength(1);
    expect(notices()[0]?.latest_seq).toBeTypeOf("number");
    expect(logs.some((l) => l.includes("backpressure; told it to resync"))).toBe(true);
    // A healthy frame afterwards gets no further notice.
    registry.handleUpstreamFrame({ type: "__bff_noop" } as never);
    expect(notices()).toHaveLength(1);
    expect(toBrowser.some((f) => f.type === "__bff_noop")).toBe(true);
  });

  test("repeated drops tell the session once and arm again after a resume", () => {
    const { registry, id, toBrowser, notices } = droppingSetup(new Set(["update_device_status"]));
    registry.handleUpstreamFrame(streamFrame);
    registry.handleUpstreamFrame(streamFrame);
    registry.handleUpstreamFrame(streamFrame);
    expect(notices()).toHaveLength(1);

    // The client's resume acknowledges the gap and re-arms the notice.
    toBrowser.length = 0;
    registry.handleSessionMessage(
      id,
      JSON.stringify({ type: "__bff_resume", from_seq: null, scopes: [] }),
    );
    registry.handleUpstreamFrame(streamFrame);
    expect(notices()).toHaveLength(1);
  });

  test("a drop during a replay tells that session too", async () => {
    const { registry, id, toBrowser, notices, logs } = droppingSetup(
      new Set(["update_device_status"]),
    );
    registry.handleUpstreamFrame(streamFrame); // seq 1: dropped, notified (out of view below)
    registry.handleUpstreamFrame(streamFrame); // seq 2: deduped, counted
    toBrowser.length = 0;
    logs.length = 0;
    registry.handleSessionMessage(id, JSON.stringify({ type: "__bff_resume", from_seq: 0 }));
    // The closing gap's deduped drops reach the log when the resume reports them.
    expect(logs.some((l) => l.includes("lost 1 more frame(s)"))).toBe(true);
    // The replay loop yields between frames, so let it run.
    for (let i = 0; i < 5; i += 1) await new Promise((r) => setImmediate(r));
    expect(toBrowser.some((f) => f.type === "__bff_resume_result" && f.replayed === 2)).toBe(true);
    // Both replayed sends dropped: a fresh gap, one notice for it.
    expect(notices()).toHaveLength(1);
  });

  test("a session whose sends are accepted never hears about backpressure", () => {
    const { registry, notices } = droppingSetup(new Set());
    registry.handleUpstreamFrame(streamFrame);
    registry.handleUpstreamFrame(streamFrame);
    expect(notices()).toHaveLength(0);
  });
});
