import { afterAll, afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import type { AuthProbe } from "./auth-probe.ts";
import {
  BffRequestError,
  type LinkState,
  requestTimeoutMsFor,
  SessionClient,
  type SessionClientEvents,
  type WatchdogTimings,
} from "./session-client.ts";

/** Just enough of a WebSocket to drive the client's lifecycle by hand. */
class FakeSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static instances: FakeSocket[] = [];
  readyState = FakeSocket.CONNECTING;
  /** Whatever the client wrote, so a test can read the `request_id` it minted. */
  readonly sent: string[] = [];
  /** Whether the client closed this socket itself — the watchdog's verdict, not the network's. */
  closed = false;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onclose: ((event: { code: number }) => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(readonly url: string) {
    FakeSocket.instances.push(this);
  }
  send(data: string) {
    this.sent.push(data);
  }
  close() {
    this.closed = true;
  }
  /** The server refused or the network failed before the handshake. */
  fail(code = 1006) {
    this.onclose?.({ code });
  }
}

const saved = {
  WebSocket: globalThis.WebSocket,
  document: globalThis.document,
  window: globalThis.window,
};
const noop = () => {};
// The client listens for the tab coming back. A stub that drops the handler would leave the
// "foregrounding pings at once" rule untested, so this records listeners and `showTab()` fires them the way
// a phone's wake does.
const docListeners = new Map<string, Set<() => void>>();
const fakeDocument = {
  visibilityState: "visible",
  addEventListener(type: string, fn: () => void) {
    const set = docListeners.get(type) ?? new Set<() => void>();
    docListeners.set(type, set);
    set.add(fn);
  },
  removeEventListener(type: string, fn: () => void) {
    docListeners.get(type)?.delete(fn);
  },
};
// The suite's happy-dom `window` stays where it is when one exists: react-dom reads real window
// classes on every commit, and a bare stub here once crashed a late commit from an earlier render
// test and poisoned every render test after it. A bare run (no preload) still gets the client's
// two `window` listeners (`online`, `focus`) dropped safely.
Object.assign(globalThis, {
  WebSocket: FakeSocket,
  document: fakeDocument,
  window: globalThis.window ?? { addEventListener: noop, removeEventListener: noop },
});

/** Put the tab in `state` and fire `visibilitychange`, which is what the client reacts to. */
function showTab(state: "visible" | "hidden") {
  fakeDocument.visibilityState = state;
  for (const fn of [...(docListeners.get("visibilitychange") ?? [])]) fn();
}
// A client unregisters on `stop()`, which a failing expectation before it skips. A leaked listener would
// fire on every later `showTab()` and drive a dead fake socket, so the map is wiped between tests.
afterEach(() => docListeners.clear());
afterAll(() => Object.assign(globalThis, saved));

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

/** Poll until `done` holds, with one loose ceiling — the r90 shape: fixed
 *  sleeps on the real backoff lose under full-suite load. */
async function settle(what: string, done: () => boolean): Promise<void> {
  for (let i = 0; i < 300; i += 1) {
    if (done()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`timed out waiting for ${what}`);
}

function setup(probeResult: AuthProbe, timings?: WatchdogTimings) {
  const states: LinkState[] = [];
  const onAuthExpired = mock(() => {});
  const probe = mock(async () => probeResult);
  const events = {
    onFrame: noop,
    onStateChange: (link: LinkState) => states.push(link),
    onResyncRequired: noop,
    onHello: noop,
    onAppServerInfo: noop,
    onError: noop,
    onActivity: noop,
    onPiProgress: noop,
    onConversationDeleted: noop,
    onConversationArchived: noop,
    onAuthExpired,
  } satisfies SessionClientEvents;
  const client = new SessionClient("ws://test/ws", events, probe, timings);
  client.start();
  return { client, states, onAuthExpired, probe, latest: () => FakeSocket.instances.at(-1)! };
}

beforeEach(() => {
  FakeSocket.instances = [];
});

describe("SessionClient sign-in expiry", () => {
  // The backoff base is injected small (reconnectBaseMs): the tests then poll
  // for the retry socket instead of sleeping past the real 300 ms, and stay
  // honest about ordering — a retry that fired too early fails the fail()
  // choreography, and a lost one hits the loose ceiling.
  const FAST = { reconnectBaseMs: 20 };

  test("close code 4401 signs out at once, without probing or retrying", () => {
    const { client, states, onAuthExpired, probe, latest } = setup("ok", FAST);
    latest().fail(4401);
    expect(states.at(-1)).toBe("signed-out");
    expect(onAuthExpired).toHaveBeenCalledTimes(1);
    expect(probe).not.toHaveBeenCalled();
    expect(FakeSocket.instances).toHaveLength(1);
    client.stop();
  });

  test("one failed open just retries; the second asks why", async () => {
    const { client, probe, latest } = setup("unreachable", FAST);
    latest().fail();
    expect(probe).not.toHaveBeenCalled();
    // Retry fires on the backoff timer: wait for the socket it opens.
    await settle("the retry socket", () => FakeSocket.instances.length >= 2);
    latest().fail();
    await tick();
    expect(probe).toHaveBeenCalledTimes(1);
    client.stop();
  });

  test("a probe that finds the login expired signs out and stops retrying", async () => {
    const { client, states, onAuthExpired, latest } = setup("expired", FAST);
    latest().fail();
    await settle("the retry socket", () => FakeSocket.instances.length >= 2);
    latest().fail();
    await settle("the sign-out", () => states.at(-1) === "signed-out");
    expect(onAuthExpired).toHaveBeenCalledTimes(1);
    const sockets = FakeSocket.instances.length;
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(FakeSocket.instances).toHaveLength(sockets);
    client.stop();
  });

  test("a probe that finds the login fine keeps reconnecting", async () => {
    const { client, states, onAuthExpired, latest } = setup("ok", FAST);
    latest().fail();
    await settle("the retry socket", () => FakeSocket.instances.length >= 2);
    latest().fail();
    await settle(
      "the probe verdict",
      () => onAuthExpired.mock.calls.length > 0 || states.at(-1) === "reconnecting",
    );
    expect(onAuthExpired).not.toHaveBeenCalled();
    expect(states.at(-1)).toBe("reconnecting");
    const sockets = FakeSocket.instances.length;
    await settle("the next reconnect socket", () => FakeSocket.instances.length > sockets);
    client.stop();
  });
});

describe("SessionClient request failures", () => {
  /** Open the fake socket and start one request, returning its promise and the id it went out under. */
  function ask(client: SessionClient, socket: FakeSocket, type = "input") {
    socket.readyState = FakeSocket.OPEN;
    const pending = client.request(type, { runtime: { agent_id: "a", conversation_id: "c" } });
    // The rejection is expected in these tests; asserting on it is the point, not an unhandled one.
    void pending.catch(() => {});
    const id = (JSON.parse(socket.sent.at(-1)!) as { request_id: string }).request_id;
    return { pending, id };
  }

  test("a refusal answering the request rejects with the delivery code the BFF sent", async () => {
    const { client, latest } = setup("ok");
    const socket = latest();
    const { pending, id } = ask(client, socket);
    socket.onmessage?.({
      data: JSON.stringify({
        type: "__bff_error",
        request_id: id,
        code: "delivery_uncertain",
        message: "The app-server connection dropped before it confirmed this.",
      }),
    });
    const error = await pending.catch((cause: unknown) => cause);
    expect(error).toBeInstanceOf(BffRequestError);
    expect((error as BffRequestError).code).toBe("delivery_uncertain");
    expect((error as Error).message).toContain("dropped before it confirmed");
    client.stop();
  });

  test("an ordinary refusal keeps the message and carries no code", async () => {
    // Deliberate: only an explicit answer marks a message. A refusal the BFF made for some other reason
    // (a rate limit, a path it would not read) must not read as an undelivered send.
    const { client, latest } = setup("ok");
    const socket = latest();
    const { pending, id } = ask(client, socket, "read_file");
    socket.onmessage?.({
      data: JSON.stringify({ type: "__bff_error", request_id: id, message: "Not allowed" }),
    });
    const error = await pending.catch((cause: unknown) => cause);
    expect((error as Error).message).toBe("Not allowed");
    expect((error as BffRequestError).code).toBeUndefined();
    client.stop();
  });

  test("an error for a request nobody has waits to the app's error surface", async () => {
    const errors: { message: string }[] = [];
    const events = {
      onFrame: noop,
      onStateChange: noop,
      onResyncRequired: noop,
      onHello: noop,
      onAppServerInfo: noop,
      onError: (error: { message: string }) => errors.push(error),
      onActivity: noop,
      onPiProgress: noop,
      onConversationDeleted: noop,
      onConversationArchived: noop,
      onAuthExpired: noop,
    } satisfies SessionClientEvents;
    const client = new SessionClient("ws://test/ws", events, async () => "ok" as AuthProbe);
    client.start();
    const socket = FakeSocket.instances.at(-1)!;
    socket.readyState = FakeSocket.OPEN;
    client.send({ type: "abort_message" });
    socket.onmessage?.({
      data: JSON.stringify({
        type: "__bff_error",
        code: "not_sent",
        message: "App-server is not connected",
      }),
    });
    expect(errors.map((e) => e.message)).toEqual(["App-server is not connected"]);
    client.stop();
  });
});

describe("SessionClient upstream-state frames", () => {
  test("an upstream-only transition reaches onStateChange even when the link does not move", async () => {
    // The recovery path of an outage where the BFF socket never dropped:
    // offline -> connecting -> connected. The middle frame moves only the
    // server state; swallowing it left the derived status stuck on the
    // previous server label through the reconnect.
    const seen: [LinkState, string][] = [];
    const events = {
      onFrame: noop,
      onStateChange: (link: LinkState, upstream: string) => seen.push([link, upstream]),
      onResyncRequired: noop,
      onHello: noop,
      onAppServerInfo: noop,
      onError: noop,
      onActivity: noop,
      onPiProgress: noop,
      onConversationDeleted: noop,
      onConversationArchived: noop,
      onAuthExpired: noop,
    } satisfies SessionClientEvents;
    const client = new SessionClient("ws://test/ws", events, async () => "ok" as AuthProbe);
    client.start();
    const socket = FakeSocket.instances.at(-1)!;
    socket.onopen?.();
    socket.onmessage?.({
      data: JSON.stringify({
        type: "__bff_resume_result",
        from_seq: null,
        latest_seq: 0,
        replayed: 0,
        resync_required: false,
      }),
    });
    for (const state of ["disconnected", "connecting", "connected"]) {
      socket.onmessage?.({ data: JSON.stringify({ type: "__bff_upstream_state", state }) });
    }
    expect(seen).toEqual([
      ["live", "connecting"],
      ["offline", "disconnected"],
      // link stays "offline" while the server reconnects — but the server
      // state moved, and the caller must see it.
      ["offline", "connecting"],
      ["live", "connected"],
    ]);
    client.stop();
  });
});

describe("the deletion nudge", () => {
  test("__bff_conversation_deleted reaches the consumer with its id", async () => {
    const deleted: string[] = [];
    const events = {
      onFrame: noop,
      onStateChange: noop,
      onResyncRequired: noop,
      onHello: noop,
      onAppServerInfo: noop,
      onError: noop,
      onActivity: noop,
      onPiProgress: noop,
      onConversationDeleted: (id: string) => deleted.push(id),
      onConversationArchived: noop,
      onAuthExpired: noop,
    } satisfies SessionClientEvents;
    const client = new SessionClient("ws://test/ws", events, async () => "ok" as AuthProbe);
    client.start();
    const socket = FakeSocket.instances.at(-1)!;
    socket.onopen?.();
    // A control frame, not a sequenced one: it carries no `__seq` and must not disturb the buffer.
    socket.onmessage?.({
      data: JSON.stringify({ type: "__bff_conversation_deleted", conversation_id: "local-conv-7" }),
    });
    await tick();
    expect(deleted).toEqual(["local-conv-7"]);
    socket.onmessage?.({ data: JSON.stringify({ type: "__bff_conversation_deleted" }) });
    await tick();
    // A frame without an id is not news about some other conversation.
    expect(deleted).toEqual(["local-conv-7"]);
    client.stop();
  });
});

describe("the archive nudge", () => {
  test("__bff_conversation_archived reaches the consumer with its id", async () => {
    const archived: string[] = [];
    const events = {
      onFrame: noop,
      onStateChange: noop,
      onResyncRequired: noop,
      onHello: noop,
      onAppServerInfo: noop,
      onError: noop,
      onActivity: noop,
      onPiProgress: noop,
      onConversationDeleted: noop,
      onConversationArchived: (id: string) => archived.push(id),
      onAuthExpired: noop,
    } satisfies SessionClientEvents;
    const client = new SessionClient("ws://test/ws", events, async () => "ok" as AuthProbe);
    client.start();
    const socket = FakeSocket.instances.at(-1)!;
    socket.onopen?.();
    // A control frame like the deletion's: no `__seq`, nothing to do with the buffer.
    socket.onmessage?.({
      data: JSON.stringify({
        type: "__bff_conversation_archived",
        conversation_id: "local-conv-9",
      }),
    });
    await tick();
    expect(archived).toEqual(["local-conv-9"]);
    socket.onmessage?.({ data: JSON.stringify({ type: "__bff_conversation_archived" }) });
    await tick();
    // A frame without an id is not news about some other conversation.
    expect(archived).toEqual(["local-conv-9"]);
    client.stop();
  });
});

/**
 * The transcript's own clock (LET-29). A cold first page of an old conversation is
 * the slowest reply the app asks for, and losing it at 30 s means a reconnect in
 * front of a page that would have arrived a second later.
 */
describe("the request timeout", () => {
  test("conversation_messages_list gets the history timeout and everything else keeps the default", () => {
    expect(requestTimeoutMsFor("conversation_messages_list")).toBe(120_000);
    for (const type of ["get_tree", "list_memory", "conversation_list", "search_files"]) {
      expect(requestTimeoutMsFor(type)).toBe(30_000);
    }
  });
});

/**
 * LET-42: a phone came back to a tab whose socket the tunnel had already dropped. `readyState` said
 * OPEN, the message went nowhere, and the app went on showing it as delivered until a reload erased it.
 * These are the two halves of the answer — the verdict a closed socket owes its own requests, and the
 * watchdog that finds such a socket before a message is lost to it.
 */
describe("SessionClient liveness", () => {
  /** Put one `input` on the fake socket so there is something waiting when the socket dies. */
  function sendOne(client: SessionClient, socket: FakeSocket) {
    socket.readyState = FakeSocket.OPEN;
    const pending = client.request("input", { runtime: { agent_id: "a", conversation_id: "c" } });
    void pending.catch(() => {});
    return pending;
  }

  test("a socket close answers a pending send with a delivery verdict", async () => {
    const { client, latest } = setup("ok");
    const socket = latest();
    const pending = sendOne(client, socket);
    socket.fail();
    await tick();
    const error = await pending.catch((cause) => cause as unknown);
    // Not a bare Error any more: the socket is gone, so no answer will ever arrive, and "unknown"
    // is what the message's row can say — see web/src/lib/delivery.ts.
    expect(error).toBeInstanceOf(BffRequestError);
    expect((error as BffRequestError).code).toBe("delivery_uncertain");
    expect((error as Error).message).toBe("Connection lost");
    client.stop();
  });

  test("a socket that answers nothing is closed and replaced once", async () => {
    const { client, latest } = setup("ok", { pingIntervalMs: 10, pongDeadlineMs: 30 });
    const socket = latest();
    socket.readyState = FakeSocket.OPEN;
    socket.onopen?.();
    // Opening probes at once: a socket that opened onto a stub must not get a whole interval to hide in.
    expect(socket.sent.some((line) => line.includes("__bff_ping"))).toBe(true);
    expect(client.getLinkState()).not.toBe("live");
    const sockets = FakeSocket.instances.length;
    await new Promise((resolve) => setTimeout(resolve, 90));
    expect(socket.closed).toBe(true); // closed by us, not waited for
    expect(FakeSocket.instances).toHaveLength(sockets + 1); // exactly one replacement
    // The pill's own truth: not live any more, and not silently still live either.
    expect(client.getLinkState()).toBe("connecting");
    client.stop();
  });

  test("a pong rearms the deadline, so a healthy link is never cut", async () => {
    const { client, latest } = setup("ok", { pingIntervalMs: 10, pongDeadlineMs: 40 });
    const socket = latest();
    socket.readyState = FakeSocket.OPEN;
    socket.onopen?.();
    const sockets = FakeSocket.instances.length;
    // Answer every ping for longer than the deadline would allow of silence.
    for (let i = 0; i < 6; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 10));
      socket.onmessage?.({ data: JSON.stringify({ type: "__bff_pong" }) });
    }
    expect(socket.closed).toBe(false);
    expect(FakeSocket.instances).toHaveLength(sockets);
    client.stop();
  });

  test("foregrounding the tab pings at once", async () => {
    // Why the visibility rule exists: a phone's wake must start the verdict now, so a link the tunnel
    // dropped while the tab slept answers its pending sends in seconds, not after another interval.
    const { client, latest } = setup("ok", { pingIntervalMs: 60_000, pongDeadlineMs: 60_000 });
    const socket = latest();
    socket.readyState = FakeSocket.OPEN;
    socket.onopen?.();
    showTab("hidden");
    socket.sent.length = 0;
    showTab("visible");
    await tick();
    expect(socket.sent.filter((line) => line.includes("__bff_ping"))).toHaveLength(1);
    client.stop();
  });

  test("a hidden tab runs no ping deadline", async () => {
    showTab("hidden");
    try {
      const { client, latest } = setup("ok", { pingIntervalMs: 10, pongDeadlineMs: 20 });
      const socket = latest();
      socket.readyState = FakeSocket.OPEN;
      socket.onopen?.();
      const sockets = FakeSocket.instances.length;
      await new Promise((resolve) => setTimeout(resolve, 80));
      // A background tab throttles timers to about a minute; a verdict made on one would drop a
      // working link, so nothing runs and nothing is written.
      expect(socket.sent.some((line) => line.includes("__bff_ping"))).toBe(false);
      expect(socket.closed).toBe(false);
      expect(FakeSocket.instances).toHaveLength(sockets);
      client.stop();
    } finally {
      showTab("visible");
    }
  });
});
