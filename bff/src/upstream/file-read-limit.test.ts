import { describe, expect, test } from "bun:test";
import type {
  ListInDirectoryResponseMessage,
  ReadFileResponseMessage,
} from "@letta-ai/letta-code/app-server-protocol";
import {
  type FileResponse,
  fileCommand,
  MAX_UPSTREAM_READ_CONCURRENCY,
  ReadGate,
  type SentFileCommand,
  type UpstreamFileSend,
} from "./file-read-limit.ts";

/**
 * The fake app-server. Today's other fakes hand back whatever they are told and
 * have no cap, which is exactly why the suite stayed green through a regression
 * that broke Settings → Telegram on every load: nothing could express "a third
 * concurrent read is refused". This one refuses the way app-server does.
 */
interface FakeReply {
  content?: string;
  error?: string;
}

function fakeAppServer(replies: Record<string, FakeReply> = {}) {
  let active = 0;
  let peak = 0;
  const sent: SentFileCommand[] = [];
  const send: UpstreamFileSend = {
    request: <T extends FileResponse>(payload: SentFileCommand) => {
      sent.push(payload);
      if (payload.type === "read_file") {
        // app-server: `const admitted = activeReads < 2`, and the third is refused
        // outright rather than queued (file-commands.ts:675).
        if (active >= MAX_UPSTREAM_READ_CONCURRENCY) {
          return Promise.resolve({
            type: "read_file_response",
            request_id: payload.request_id,
            success: false,
            error: "File read capacity reached",
          } as unknown as T);
        }
        active++;
        peak = Math.max(peak, active);
      }
      // Resolved on a later tick, so concurrency is real rather than a formality.
      const reply = replies[payload.path as string] ?? {};
      return new Promise<T>((resolve) => {
        setTimeout(() => {
          if (payload.type === "read_file") active--;
          resolve({
            type: "read_file_response",
            request_id: payload.request_id,
            success: !reply.error,
            ...(reply.error ? { error: reply.error } : { content: reply.content ?? "" }),
          } as unknown as T);
        }, 1);
      });
    },
    newRequestId: () => `req-${sent.length}`,
  };
  return {
    send,
    get peak() {
      return peak;
    },
    get sent() {
      return sent;
    },
  };
}

const read = (path: string) => () => ({ type: "read_file", path, encoding: "utf8" });
const text = (response: ReadFileResponseMessage) =>
  typeof response.content === "string" ? response.content : null;

describe("the shared file command", () => {
  test("three parallel reads through the real command all answer, never more than two at once", async () => {
    const server = fakeAppServer({
      a: { content: "A" },
      b: { content: "B" },
      c: { content: "C" },
    });
    const run = (path: string) =>
      fileCommand<ReadFileResponseMessage, string>(server.send, read(path), text, `read ${path}`);

    const results = await Promise.all([run("a"), run("b"), run("c")]);

    expect(results).toEqual(["A", "B", "C"]);
    expect(server.peak).toBeLessThanOrEqual(MAX_UPSTREAM_READ_CONCURRENCY);
    expect(server.peak).toBe(MAX_UPSTREAM_READ_CONCURRENCY);
    // Three files, three commands: the third waited for a slot, it was not refused.
    expect(server.sent.filter((c) => c.path === "c")).toHaveLength(1);
  });

  test("a read refused for capacity is retried with a fresh request id and succeeds", async () => {
    let calls = 0;
    const ids: string[] = [];
    const send: UpstreamFileSend = {
      request: <T extends FileResponse>(payload: SentFileCommand) => {
        calls++;
        ids.push(payload.request_id);
        if (calls <= 2) {
          return Promise.resolve({
            success: false,
            error: "File read capacity reached",
          } as unknown as T);
        }
        return Promise.resolve({ success: true, content: "ok" } as unknown as T);
      },
      newRequestId: () => `id-${ids.length}`,
    };
    const waits: number[] = [];

    const got = await fileCommand<ReadFileResponseMessage, string>(
      send,
      read("x"),
      text,
      "read x",
      { sleep: async (ms) => void waits.push(ms) },
    );

    expect(got).toBe("ok");
    expect(calls).toBe(3);
    // Responses are matched by id, so a retry that reused one could be answered by
    // the attempt it replaced.
    expect(new Set(ids).size).toBe(3);
    expect(waits).toEqual([50, 100]);
  });

  test("a capacity error that never clears gives up and names the upstream error", async () => {
    let attempts = 0;
    const send: UpstreamFileSend = {
      request: <T extends FileResponse>(payload: SentFileCommand) => {
        attempts++;
        ids.push(payload.request_id);
        return Promise.resolve({
          success: false,
          error: "File read capacity reached",
        } as unknown as T);
      },
      newRequestId: () => `id-${attempts}`,
    };
    const ids: string[] = [];
    const waits: number[] = [];

    await expect(
      fileCommand<ReadFileResponseMessage, string>(send, read("x"), text, "read x", {
        sleep: async (ms) => void waits.push(ms),
      }),
    ).rejects.toThrow("File read capacity reached");

    // Four asks, three backs (50 → 100 → 200 ms), then the upstream error is the
    // caller's — bounded, so a busy socket slows a call and never hangs one.
    expect(attempts).toBe(4);
    expect(waits).toEqual([50, 100, 200]);
    expect(new Set(ids).size).toBe(4);
  });

  test("any other error is raised on the first answer and an absent path still reads as absent", async () => {
    const server = fakeAppServer({
      gone: { error: "ENOENT: no such file or directory, open 'gone'" },
    });
    const absent = await fileCommand<ReadFileResponseMessage, string>(
      server.send,
      read("gone"),
      text,
      "read gone",
    );
    expect(absent).toBeNull();
    expect(server.sent.filter((c) => c.path === "gone")).toHaveLength(1);

    const send: UpstreamFileSend = {
      request: <T extends FileResponse>() =>
        Promise.resolve({ success: false, error: "permission denied" } as unknown as T),
      newRequestId: () => "id",
    };
    let calls = 0;
    const counting: UpstreamFileSend = {
      request: <T extends FileResponse>(p: SentFileCommand) => {
        calls++;
        return send.request<T>(p);
      },
      newRequestId: send.newRequestId,
    };
    await expect(
      fileCommand<ReadFileResponseMessage, string>(counting, read("x"), text, "read x"),
    ).rejects.toThrow("permission denied");
    expect(calls).toBe(1);
  });

  test("a listing answers through the same rule and its absent path reads as empty", async () => {
    const server = fakeAppServer();
    const listed = await fileCommand<ListInDirectoryResponseMessage, string[]>(
      server.send,
      () => ({ type: "list_in_directory", path: "d", include_files: true }),
      (response) => response.files ?? [],
      "list d",
    );
    expect(listed).toEqual([]);
    expect(server.sent.some((c) => c.type === "list_in_directory")).toBe(true);
  });
});

describe("the read gate", () => {
  test("a slot is released when a read throws, so the gate cannot wedge the file channel", async () => {
    const gate = new ReadGate();
    const boom: UpstreamFileSend = {
      request: <T extends FileResponse>(_payload: SentFileCommand): Promise<T> =>
        Promise.reject(new Error("socket died")),
      newRequestId: () => "id",
    };
    await expect(
      fileCommand<ReadFileResponseMessage, string>(boom, read("x"), text, "read x", { gate }),
    ).rejects.toThrow("socket died");
    expect(gate.inFlight).toBe(0);

    // And a slot released by a throw is usable: the next read answers rather than
    // waiting forever on one nobody holds.
    const server = fakeAppServer({ y: { content: "Y" } });
    const got = await fileCommand<ReadFileResponseMessage, string>(
      { ...server.send, request: server.send.request },
      read("y"),
      text,
      "read y",
      { gate },
    );
    expect(got).toBe("Y");
    expect(gate.inFlight).toBe(0);
  });

  test("a slot goes to the reader that is waiting, not to whoever asks next", async () => {
    const gate = new ReadGate();
    const first = await gate.acquire();
    const second = await gate.acquire();
    expect(gate.inFlight).toBe(MAX_UPSTREAM_READ_CONCURRENCY);
    const order: string[] = [];
    const queued = gate.acquire().then((r) => {
      order.push("queued");
      return r;
    });
    second();
    (await queued)();
    expect(order).toEqual(["queued"]);
    expect(gate.inFlight).toBe(1);
    first();
    expect(gate.inFlight).toBe(0);
    // A double release is inert: it cannot hand a slot to someone who never took one.
    const extra = await gate.acquire();
    extra();
    extra();
    expect(gate.inFlight).toBe(0);
  });

  test("three readers queue so only two hold a slot at a time", async () => {
    const gate = new ReadGate();
    let peak = 0;
    const claim = async () => {
      const release = await gate.acquire();
      peak = Math.max(peak, gate.inFlight);
      await new Promise((resolve) => setTimeout(resolve, 2));
      release();
    };
    await Promise.all([claim(), claim(), claim(), claim()]);
    expect(peak).toBe(MAX_UPSTREAM_READ_CONCURRENCY);
    expect(gate.inFlight).toBe(0);
  });
});
