import { expect, test } from "bun:test";
import { type KeepaliveSocket, startKeepalive } from "./keepalive.ts";

/**
 * A ws-style socket an under-load timing race cannot upset: the tests decide
 * what "no pong" and "pong" look like, and every window is generous.
 */
class FakeKeepaliveSocket implements KeepaliveSocket {
  pings = 0;
  pingThrows: Error | null = null;
  private readonly pongListeners: ((arg?: unknown) => void)[] = [];

  ping(): void {
    if (this.pingThrows) throw this.pingThrows;
    this.pings += 1;
  }
  on(event: string, listener: (arg?: unknown) => void): void {
    if (event === "pong") this.pongListeners.push(listener);
  }
  off(event: string, listener: (arg?: unknown) => void): void {
    if (event !== "pong") return;
    const i = this.pongListeners.indexOf(listener);
    if (i >= 0) this.pongListeners.splice(i, 1);
  }
  /** The far end answered with a protocol pong. */
  pong(): void {
    for (const listener of [...this.pongListeners]) listener();
  }
  listenerCount(): number {
    return this.pongListeners.length;
  }
}

async function wait(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(what: string, done: () => boolean, ms = 3000): Promise<void> {
  const started = Date.now();
  while (!done()) {
    if (Date.now() - started > ms) throw new Error(`timed out waiting for ${what}`);
    await wait(5);
  }
}

test("pongs keep a connection alive and a missing pong expires it at the deadline", async () => {
  const socket = new FakeKeepaliveSocket();
  const dead: string[] = [];
  const stop = startKeepalive(socket, {
    intervalMs: 20,
    pongTimeoutMs: 200,
    log: () => {},
    onDead: (reason) => dead.push(reason),
  });

  // Answer every ping for a while: nothing may die, and the watchdog must
  // really be pinging (the loose count only goes red if the interval bound
  // gets deleted, not if the machine hiccups).
  const answered = setInterval(() => socket.pong(), 40);
  await wait(600);
  expect(dead.length).toBe(0);
  expect(socket.pings).toBeGreaterThanOrEqual(10);
  clearInterval(answered);

  // Silence: the deadline expires, once, with a reason an operator can read.
  await waitFor("the deadline to expire", () => dead.length === 1);
  expect(dead[0]).toContain("no pong within 200 ms");
  await wait(150);
  expect(dead.length).toBe(1);

  // stop() detaches the listener; a later pong changes nothing.
  stop();
  expect(socket.listenerCount()).toBe(0);
  socket.pong();
  await wait(50);
  expect(dead.length).toBe(1);
});

test("a failing ping() is dead immediately and never throws out", async () => {
  const socket = new FakeKeepaliveSocket();
  socket.pingThrows = new Error("socket is a husk");
  const dead: string[] = [];
  startKeepalive(socket, {
    intervalMs: 20,
    pongTimeoutMs: 10_000,
    log: () => {},
    onDead: (reason) => dead.push(reason),
  });

  // No 10 s timeout to wait out: the write itself failed, so the verdict is now.
  await waitFor("the immediate dead verdict", () => dead.length === 1);
  expect(dead[0]).toContain("protocol ping failed");
  expect(dead[0]).toContain("socket is a husk");
  await wait(60);
  expect(dead.length).toBe(1);
});

test("an expiry handler that throws is caught and logged, not rethrown", async () => {
  const socket = new FakeKeepaliveSocket();
  const logs: string[] = [];
  startKeepalive(socket, {
    intervalMs: 5,
    pongTimeoutMs: 20,
    log: (message) => logs.push(message),
    onDead: () => {
      throw new Error("the expiry handler itself broke");
    },
  });

  // The exception happens on a timer with no catch above it — if the watchdog
  // did not swallow it, the uncaught handler takes the process under bun.
  await waitFor("the expiry to fire", () => logs.some((l) => l.includes("expiry handler failed")));
  expect(logs.join("\n")).toContain("the expiry handler itself broke");
});

test("a socket whose pong listener cannot attach arms no watchdog", async () => {
  const hostile: KeepaliveSocket = {
    ping: () => {},
    on: () => {
      throw new Error("pong listener refused");
    },
  };
  const dead: string[] = [];
  const logs: string[] = [];
  const stop = startKeepalive(hostile, {
    intervalMs: 5,
    pongTimeoutMs: 20,
    log: (message) => logs.push(message),
    onDead: (reason) => dead.push(reason),
  });
  // A watchdog that cannot hear pongs must refuse rather than expire: silence
  // would be indistinguishable from deafness.
  await wait(100);
  expect(dead.length).toBe(0);
  expect(logs.join("\n")).toContain("could not attach the pong listener");
  expect(() => stop()).not.toThrow();
});

test("a socket that registers the pong listener and then throws stays mute", async () => {
  // The meaner shape (review round 2, proven by probe): the listener is live
  // when the attach throws. A stray pong meeting a refused watchdog must not
  // arm a deadline that later declares a healthy connection dead.
  const listeners: ((arg?: unknown) => void)[] = [];
  const tricky: KeepaliveSocket = {
    ping: () => {},
    on: (_event, listener) => {
      listeners.push(listener);
      throw new Error("registered, then refused");
    },
    off: (_event, listener) => {
      const i = listeners.indexOf(listener);
      if (i >= 0) listeners.splice(i, 1);
    },
  };
  const dead: string[] = [];
  const stop = startKeepalive(tricky, {
    intervalMs: 5,
    pongTimeoutMs: 30,
    log: () => {},
    onDead: (reason) => dead.push(reason),
  });
  for (const listener of [...listeners]) listener(); // the stray pong
  await wait(150); // far past the 30 ms deadline a zombie would have armed
  expect(dead.length).toBe(0);
  expect(() => stop()).not.toThrow();
});

test("a socket without protocol ping/pong arms no watchdog and says so", async () => {
  const bare = {} as KeepaliveSocket;
  const dead: string[] = [];
  const logs: string[] = [];
  const stop = startKeepalive(bare, {
    intervalMs: 5,
    pongTimeoutMs: 20,
    log: (message) => logs.push(message),
    onDead: (reason) => dead.push(reason),
  });
  await wait(100);
  expect(dead.length).toBe(0);
  expect(logs.join("\n")).toContain("running no watchdog");
  expect(() => stop()).not.toThrow();
});
