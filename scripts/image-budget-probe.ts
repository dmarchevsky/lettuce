/**
 * What a conversation of drawn pictures costs a phone, measured rather than asserted.
 *
 * LET-29 is a byte story, and the numbers are the deliverable: "the page got
 * smaller" is not reviewable, "8 MB of stored pictures went out as 320 KB and the
 * first transcript row painted 1.4 s after the request" is. Four ways to ask:
 *
 * ```text
 * bun scripts/image-budget-probe.ts --preview <file|dir>...
 * bun scripts/image-budget-probe.ts --history <path/to/messages.jsonl> [--page 100] [--repeat 2] [--json-out f]
 * bun scripts/image-budget-probe.ts --phase history --port 8091 [--json-out f]
 * bun scripts/image-budget-probe.ts --phase history-repeat --port 8091 [--json-out f]
 * bun scripts/image-budget-probe.ts --phase browser --port 8091 [--conversation <id>] [--json-out f]
 * ```
 *
 * `--preview` is the per-picture question: what one 1024² PNG costs to bound, and
 * what it is worth afterwards. `--history` is the per-conversation question
 * answered offline against a `messages.jsonl` copy — the same normalisation the BFF
 * runs, with no stack involved and nothing written anywhere.
 *
 * `--phase history` is the same proof on a live stack that has no old conversations
 * to measure yet, which is every review instance: it seeds one throwaway conversation
 * through the browser's own commands (`conversation_create` + `input`, with two
 * oversized inline PNGs and the sentence the image tool writes), then asks for its
 * history over the same socket and measures what the browser was handed.
 * `--phase history-repeat` reads that conversation again in a fresh process, so the
 * second number is what the BFF's preview cache buys. `--phase browser` opens the
 * seeded conversation the way a notification does and reports what the ticket's open
 * question asks: time to the first painted row, console noise, and whether the
 * socket is still standing at the end.
 *
 * The seeded conversation is left behind in the flow's own instance state and named
 * `LET-29 probe` so a human can delete it; nothing here touches a real install.
 */

import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Browser, chromium } from "playwright";
import { base64NeedsPreview, makePreview } from "../bff/src/images/preview.ts";
import { noisyPngBase64 } from "../bff/src/images/sample.ts";
import { normaliseHistoryResponse } from "../bff/src/session/history-images.ts";
import { chromiumExecutable, requireServedBuild, signInPage } from "./harness.ts";

const MB = 1024 * 1024;
/** What the seeded conversation is called, so `history-repeat` and `browser` can find it again. */
/**
 * The seed's name carries its shape on purpose: a conversation seeded with pictures too big for
 * the app-server to serve its history from poisons that name forever (measured above), and a
 * re-run must not inherit one. So changing the seed size changes the name and makes a new
 * conversation instead of re-reading a hung one.
 */
const SEED_SUMMARY = "LET-29 probe (6x320px)";

function mb(bytes: number): string {
  return `${(bytes / MB).toFixed(2)} MB`;
}

function parseArgs(argv: string[]): Record<string, string> & { flags: Set<string> } {
  const out: Record<string, string> & { flags: Set<string> } = Object.assign(Object.create(null), {
    flags: new Set<string>(),
  });
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i] ?? "";
    if (!arg.startsWith("--")) continue;
    const key = arg.slice(2);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith("--")) {
      out.flags.add(key);
    } else {
      out[key] = next;
      i += 1;
    }
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));
const origin = args.url ?? `http://127.0.0.1:${args.port ?? "8090"}`;

function emit(jsonOut: string | undefined, payload: Record<string, unknown>): void {
  if (!jsonOut) return;
  writeFileSync(jsonOut, `${JSON.stringify(payload, null, 2)}\n`);
  console.log(`wrote ${jsonOut}`);
}

function pictureFiles(names: string[]): string[] {
  const out: string[] = [];
  for (const name of names.filter(Boolean)) {
    if (!existsSync(name)) {
      console.error(`no such file or directory: ${name}`);
      continue;
    }
    if (statSync(name).isDirectory()) {
      for (const entry of readdirSync(name)) {
        if (/\.(png|jpe?g|webp)$/i.test(entry)) out.push(join(name, entry));
      }
    } else {
      out.push(name);
    }
  }
  return out;
}

/**
 * A noisy PNG of the shape the ticket quotes, built where `sharp` resolves: the
 * scripts program carries no dependencies of its own, so the generator lives in bff.
 */
async function bigPngBase64(width = 1024, height = 1024, seed = 0x2545f491): Promise<string> {
  return noisyPngBase64(width, height, seed);
}

async function previewPhase(names: string[]): Promise<void> {
  const files = pictureFiles(names);
  if (files.length === 0) {
    console.error("--preview wants picture files or a directory of them");
    process.exit(2);
  }
  console.log("picture                       raw      preview   ratio   build");
  let raw = 0;
  let bounded = 0;
  let ms = 0;
  for (const file of files) {
    const bytes = readFileSync(file);
    const started = performance.now();
    const preview = await makePreview(bytes);
    const took = performance.now() - started;
    raw += bytes.length;
    bounded += preview?.bytes ?? bytes.length;
    ms += took;
    console.log(
      `${file.split("/").pop()?.padEnd(28) ?? "?"} ${mb(bytes.length).padStart(9)} ` +
        `${(preview ? mb(preview.bytes) : "pass-through").padStart(10)} ` +
        `${(preview ? (bounded / raw).toFixed(2) : "—").padStart(7)} ${`${took.toFixed(0)} ms`.padStart(8)}`,
    );
  }
  console.log(
    `\n${files.length} pictures: ${mb(raw)} became ${mb(bounded)} (${(bounded / raw).toFixed(2)} of it), ` +
      `${ms.toFixed(0)} ms of work, ${(ms / files.length).toFixed(0)} ms each.`,
  );
  emit(args["json-out"], {
    pictures: files.length,
    storedBytes: raw,
    servedBytes: bounded,
    elapsedMs: ms,
  });
}

/** The inline picture bytes one set of messages carries, decoded, and how much of it is oversized. */
function inlineBytes(messages: unknown[]): { pictures: number; bytes: number; oversized: number } {
  let pictures = 0;
  let bytes = 0;
  let oversized = 0;
  const walk = (value: unknown): void => {
    if (Array.isArray(value)) {
      for (const item of value) walk(item);
      return;
    }
    if (value && typeof value === "object") {
      const record = value as Record<string, unknown>;
      const source = record.source as Record<string, unknown> | undefined;
      const flat = typeof record.data === "string" && record.type === "image";
      if (record.type === "image" && source?.type === "base64" && typeof source.data === "string") {
        pictures += 1;
        const decoded = (source.data.length * 3) / 4;
        bytes += decoded;
        if (base64NeedsPreview(source.data)) oversized += decoded;
      } else if (flat) {
        pictures += 1;
        const decoded = (((record.data as string).length as number) * 3) / 4;
        bytes += decoded;
        if (base64NeedsPreview(record.data as string)) oversized += decoded;
      }
      for (const entry of Object.values(record)) walk(entry);
    }
  };
  walk(messages);
  return { pictures, bytes, oversized };
}

async function historyPhase(file: string, pageSize: number, repeat: number): Promise<void> {
  if (!existsSync(file)) {
    console.error(`no such file: ${file}`);
    process.exit(2);
  }
  const messages = readFileSync(file, "utf8")
    .split("\n")
    .filter((line) => line.trim().length > 0)
    .map((line) => JSON.parse(line) as unknown);

  console.log(
    `${messages.length} stored messages in ${file}, ${pageSize} to a page (what the web asks for today).`,
  );
  console.log(
    "Store-side measurement: this is a conversation's `messages.jsonl`. Upstream projects",
  );
  console.log(
    'those flat picture parts into `source:{type:"base64"}` on the way out, and the BFF bounds',
  );
  console.log("what the browser is handed — `--phase history` is the live half of that claim.");
  console.log("page      messages   pictures   oversized   bounded");

  let stored = 0;
  let served = 0;
  let pages = 0;
  const first = [];
  const started = performance.now();
  for (let start = 0; start < messages.length; start += pageSize) {
    const page = messages.slice(start, start + pageSize);
    const measured = inlineBytes(page);
    const { frame } = await normaliseHistoryResponse({ messages: page });
    const after = inlineBytes((frame as { messages: unknown[] }).messages);
    stored += measured.bytes;
    served += after.bytes;
    pages += 1;
    first.push({ page, measured, after });
    if (measured.pictures > 0 || pages <= 2) {
      console.log(
        `${String(start / pageSize + 1).padStart(4)}  ${String(page.length).padStart(9)} ` +
          `${String(measured.pictures).padStart(10)}   ${mb(measured.oversized).padStart(10)} ` +
          `  ${mb(after.bytes).padStart(9)}`,
      );
    }
  }
  const elapsedMs = performance.now() - started;
  console.log(
    `\n${pages} pages: ${mb(stored)} of inline picture bytes went out as ${mb(served)} ` +
      `(${stored > 0 ? (served / stored).toFixed(2) : "1.00"} of it) in ${elapsedMs.toFixed(0)} ms.`,
  );

  if (repeat > 1) {
    // The same normalisation again in this process: that is what a warm preview
    // cache is, and the second number is what a reload of an old conversation pays.
    const again = performance.now();
    let servedAgain = 0;
    for (const { page } of first) {
      const { frame } = await normaliseHistoryResponse({ messages: page });
      servedAgain += inlineBytes((frame as { messages: unknown[] }).messages).bytes;
    }
    const repeatMs = performance.now() - again;
    console.log(
      `second pass over the same pages: ${mb(servedAgain)} in ${repeatMs.toFixed(0)} ms ` +
        `(same bytes, ${((1 - repeatMs / elapsedMs) * 100).toFixed(0)}% less work).`,
    );
    emit(args["json-out"], {
      storedBytes: stored,
      servedBytes: served,
      elapsedMs,
      repeatElapsedMs: repeatMs,
      pages,
    });
    return;
  }
  emit(args["json-out"], { storedBytes: stored, servedBytes: served, elapsedMs, pages });
}

/**
 * The in-page half of the live phases: a socket, an rpc over it, and the byte
 * accounting of what came back. Everything below runs in the browser, over the same
 * path a phone uses, with the page's own session cookie.
 */
async function withPage<T>(run: (page: import("playwright").Page) => Promise<T>): Promise<T> {
  const executable = chromiumExecutable();
  const browser: Browser = await chromium.launch({
    ...(executable ? { executablePath: executable } : {}),
  });
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    await signInPage(page, origin);
    return await run(page);
  } finally {
    await browser.close();
  }
}

/** Shared by the two live history phases; `seed` decides whether to write a conversation first. */
async function liveHistoryPhase(seed: boolean): Promise<void> {
  /**
   * Six 320×320 noise pictures, ~300 KB each (~2.5 MB of base64 between them). That size is a
   * measured ceiling, not a preference: asked directly on the app-server socket with the BFF out
   * of the path, a conversation holding four 788 KB inline pictures (3.1 MB) never answers
   * `conversation_messages_list` at all, while 1.85 MB of them answer in about a second
   * (letta-code 0.34.93, docs/upstream-notes.md#inline-picture-read-hang). So the live steps
   * prove the bound at the biggest size upstream will serve, and the much bigger payload the
   * ticket is about is proven offline against the real 7.32 MB conversation with
   * `--history <file>`.
   */
  const SEED_W = 320;
  const SEED_H = 320;
  const SEED_COUNT = 6;
  const seedPics: string[] = [];
  for (let i = 0; i < SEED_COUNT; i++) {
    seedPics.push(await bigPngBase64(SEED_W, SEED_H, 0x2545f491 + i * 7919));
  }
  const result = await withPage((page) =>
    page.evaluate(
      async (options) => {
        const url = `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws`;
        const socket = new WebSocket(url);
        const wait = new Promise<void>((resolve, reject) => {
          socket.onopen = () => resolve();
          socket.onerror = () => reject(new Error("websocket error"));
          setTimeout(() => reject(new Error("socket never opened")), 30_000);
        });
        await wait;

        let frames = 0;
        let bytes = 0;
        // A reply's size is the size of the frame that answers its own request id,
        // never a window of time: a turn in flight streams deltas into the same
        // second and a window would charge them to the history reply.
        const pending = new Map<
          string,
          (frame: Record<string, unknown>, replyBytes: number) => void
        >();
        let seq = 0;
        socket.onmessage = (event) => {
          const text = String(event.data);
          frames += 1;
          bytes += text.length;
          let frame: Record<string, unknown>;
          try {
            frame = JSON.parse(text) as Record<string, unknown>;
          } catch {
            return;
          }
          const id = frame.request_id;
          const done = typeof id === "string" ? pending.get(id) : undefined;
          if (done) {
            pending.delete(id as string);
            done(frame, text.length);
          }
        };
        const rpc = (type: string, body?: Record<string, unknown>) =>
          new Promise<{ frame: Record<string, unknown>; replyBytes: number }>((resolve, reject) => {
            seq += 1;
            const id = `probe-${seq}`;
            pending.set(id, (frame, replyBytes) => resolve({ frame, replyBytes }));
            socket.send(JSON.stringify({ type, request_id: id, ...(body ?? {}) }));
            setTimeout(() => {
              if (pending.delete(id)) reject(new Error(`${type} never answered`));
            }, 180_000);
          });
        /** Inline pictures in a page of messages: how many, how big, in which shape. */
        const pictureStats = (messages: unknown[]) => {
          let pictures = 0;
          let bytes = 0;
          let maxBytes = 0;
          const shapes: Record<string, number> = {};
          const walk = (value: unknown): void => {
            if (Array.isArray(value)) {
              for (const item of value) walk(item);
              return;
            }
            if (value && typeof value === "object") {
              const record = value as Record<string, unknown>;
              const source = record.source as Record<string, unknown> | undefined;
              let data = "";
              let shape = "";
              if (
                record.type === "image" &&
                source?.type === "base64" &&
                typeof source.data === "string"
              ) {
                data = source.data;
                shape = "source";
              } else if (record.type === "image" && typeof record.data === "string") {
                data = record.data;
                shape = "flat";
              }
              if (data) {
                pictures += 1;
                const decoded = (data.length * 3) / 4;
                bytes += decoded;
                maxBytes = Math.max(maxBytes, decoded);
                shapes[shape] = (shapes[shape] ?? 0) + 1;
              }
              for (const entry of Object.values(record)) walk(entry);
            }
          };
          walk(messages);
          return { pictures, bytes, maxBytes, shapes };
        };
        const firstArray = (frame: Record<string, unknown>, key: string) =>
          (Array.isArray(frame[key]) ? frame[key] : (frame.data ?? [])) as Record<
            string,
            unknown
          >[];

        let conversationId = options.conversationId ?? "";
        let agentId = options.agentId ?? "";
        if (!agentId) {
          const agents = firstArray((await rpc("agent_list", {})).frame, "agents");
          agentId = String(agents[0]?.id ?? "");
        }
        if (!agentId && options.seed) {
          // A review instance starts with nothing in it, and the app makes its first
          // agent the same way — a preset, not a hand-built agent.
          const made = (await rpc("create_agent", { personality: "blank" })).frame;
          agentId = String(made.agent_id ?? "");
          if (!agentId)
            throw new Error("create_agent gave no id: " + JSON.stringify(made).slice(0, 200));
        }
        if (!conversationId && options.seed) {
          const created = (await rpc("conversation_create", { body: { agent_id: agentId } })).frame;
          conversationId = String((created.conversation as { id?: string } | undefined)?.id ?? "");
          if (!conversationId) throw new Error("conversation_create gave no id");
          const paths = options.pics
            .map((_: string, i: number) => `generated/let29-probe-${i + 1}.png`)
            .join(", ");
          const sentence = `Drew ${options.pics.length} pictures at ${SEED_W}x${SEED_H}. Saved to ${paths}.`;
          await rpc("input", {
            runtime: { agent_id: agentId, conversation_id: conversationId },
            payload: {
              kind: "create_message",
              messages: [
                {
                  role: "user",
                  client_message_id: "probe-seed",
                  content: [
                    { type: "text", text: sentence },
                    ...options.pics.map((data: string) => ({
                      type: "image",
                      source: { type: "base64", media_type: "image/png", data },
                    })),
                  ],
                },
              ],
            },
          });
          await rpc("conversation_update", {
            conversation_id: conversationId,
            body: { summary: options.summary },
          });
        }
        if (!conversationId) {
          const listed = firstArray((await rpc("conversation_list", {})).frame, "conversations");
          const found = listed.find((c) => String(c.summary ?? "").startsWith(options.summary));
          conversationId = String(found?.id ?? "");
          agentId = String(found?.agent_id ?? agentId);
        }
        if (!conversationId) throw new Error(`no seeded conversation named ${options.summary}`);

        // The seed goes in with a turn running; wait for the pictures to be stored
        // rather than assuming, because the whole measurement is about the stored copy.
        let replyBytes = 0;
        let messages: Record<string, unknown>[] = [];
        let elapsedMs = 0;
        for (let attempt = 0; attempt < 60; attempt += 1) {
          const started = performance.now();
          const reply = await rpc("conversation_messages_list", {
            conversation_id: conversationId,
            query: { limit: 100 },
          });
          elapsedMs = performance.now() - started;
          replyBytes = reply.replyBytes;
          messages = firstArray(reply.frame, "messages");
          if (pictureStats(messages).pictures > 0) {
            // The seed went in through `input`, so a turn is running and its reply
            // will land in this conversation. Wait for it rather than measuring
            // mid-turn: otherwise the first read sees one message and the repeat
            // sees two, and the two numbers are not comparable for a reason that
            // says nothing about previews.
            for (let settle = 0; settle < 40; settle += 1) {
              await new Promise((resolve) => setTimeout(resolve, 500));
              const later = await rpc("conversation_messages_list", {
                conversation_id: conversationId,
                query: { limit: 100 },
              });
              const laterMessages = firstArray(later.frame, "messages");
              if (pictureStats(laterMessages).pictures > 0) {
                if (laterMessages.length === messages.length) {
                  replyBytes = later.replyBytes;
                  messages = laterMessages;
                  break;
                }
                messages = laterMessages;
                replyBytes = later.replyBytes;
              }
            }
            break;
          }
          await new Promise((resolve) => setTimeout(resolve, 500));
        }
        // What the browser was actually handed: how many pictures, how big the
        // biggest one is, and which shape they arrived in. `storedBytes` is what
        // was written in, so `maxPictureBytes` is the claim that the reply is a
        // preview and not the picture.
        const stats = pictureStats(messages);
        socket.close();
        return {
          conversationId,
          agentId,
          frames,
          bytes,
          replyBytes,
          elapsedMs,
          messages: messages.length,
          pictures: stats.pictures,
          maxPictureBytes: stats.maxBytes,
          pictureBytesServed: stats.bytes,
          shapes: stats.shapes,
        };
      },
      {
        seed,
        summary: SEED_SUMMARY,
        pics: seedPics,
        conversationId: args.conversation,
        agentId: args.agent,
      },
    ),
  );

  // What went in, by construction: the seed wrote exactly these bytes into the
  // conversation, so the comparison the gate makes is stored versus served and
  // `maxPictureBytes` is the proof the served ones are previews.
  const storedBytes = seed ? seedPics.reduce((n, b) => n + Math.round((b.length * 3) / 4), 0) : 0;
  console.log(
    `${seed ? "seeded" : "re-read"} conversation ${result.conversationId} (agent ${result.agentId})`,
  );
  console.log(
    `  ${result.messages} messages, ${result.pictures} inline picture part(s) ` +
      `(shapes ${JSON.stringify(result.shapes)}), biggest ${mb(result.maxPictureBytes)}`,
  );
  console.log(
    `  the reply frame was ${mb(result.replyBytes)} in ${result.elapsedMs.toFixed(0)} ms, carrying ` +
      `${mb(result.pictureBytesServed)} of pictures` +
      (seed ? ` of the ${mb(storedBytes)} that were written in` : ""),
  );
  console.log(
    `  (${result.frames} frames, ${mb(result.bytes)} since the socket opened; a copy named ` +
      `"${SEED_SUMMARY}" is left in this instance for a human to delete)`,
  );
  emit(args["json-out"], {
    storedBytes,
    servedBytes: result.replyBytes,
    pictureBytesServed: result.pictureBytesServed,
    maxPictureBytes: result.maxPictureBytes,
    elapsedMs: Math.round(result.elapsedMs),
    conversationId: result.conversationId,
    frames: result.frames,
    messages: result.messages,
    pictures: result.pictures,
    shapes: result.shapes,
  });
}

async function browserPhase(): Promise<void> {
  const noise: string[] = [];
  const result = await withPage(async (page) => {
    page.on("console", (message) => {
      if (message.type() === "error" || message.type() === "warning") {
        noise.push(`${message.type()}: ${message.text()}`);
      }
    });
    page.on("pageerror", (error) => noise.push(`pageerror: ${error.message}`));

    let agentId = args.agent ?? "";
    let conversationId = args.conversation ?? "";
    if (!conversationId) {
      // The seeded conversation, found the way the sidebar finds it.
      const found = await page.evaluate(async (summary) => {
        const socket = new WebSocket(
          `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws`,
        );
        await new Promise<void>((resolve, reject) => {
          socket.onopen = () => resolve();
          socket.onerror = () => reject(new Error("websocket error"));
        });
        const pending = new Map<string, (f: Record<string, unknown>) => void>();
        let seq = 0;
        socket.onmessage = (event) => {
          let frame: Record<string, unknown>;
          try {
            frame = JSON.parse(String(event.data)) as Record<string, unknown>;
          } catch {
            return;
          }
          const id = frame.request_id;
          const done = typeof id === "string" ? pending.get(id) : undefined;
          if (done) {
            pending.delete(id as string);
            done(frame);
          }
        };
        const rpc = (type: string, body?: Record<string, unknown>) =>
          new Promise<Record<string, unknown>>((resolve) => {
            seq += 1;
            const id = `probe-${seq}`;
            pending.set(id, resolve);
            socket.send(JSON.stringify({ type, request_id: id, ...(body ?? {}) }));
          });
        const listed = ((await rpc("conversation_list", {})).conversations ?? []) as Record<
          string,
          unknown
        >[];
        const hit = listed.find((c) => String(c.summary ?? "").startsWith(summary));
        socket.close();
        return { id: String(hit?.id ?? ""), agentId: String(hit?.agent_id ?? "") };
      }, SEED_SUMMARY);
      conversationId = found.id;
      agentId = found.agentId || agentId;
    }
    if (!conversationId)
      throw new Error("nothing to open: no conversation, and none seeded to find");

    const started = performance.now();
    await page.goto(
      `${origin}/?agent=${encodeURIComponent(agentId)}&conversation=${encodeURIComponent(conversationId)}`,
      {
        waitUntil: "domcontentloaded",
      },
    );
    let firstRowMs = -1;
    try {
      await page.waitForSelector(".messages .entry", { timeout: Number(args.wait ?? 120_000) });
      firstRowMs = performance.now() - started;
    } catch {
      // No rows in the window is the finding, not a crash: it is the failure the
      // ticket describes, and the report says so rather than averaging it away.
    }
    await page.waitForTimeout(2_000);
    const seen = await page.evaluate(() => ({
      rows: document.querySelectorAll(".messages .entry").length,
      pictures: document.querySelectorAll(".msg-image-thumb").length,
      linkPill: document.querySelector(".pill")?.textContent?.trim() ?? "(no status)",
    }));
    // The app's own socket is not visible from outside it; a second socket on the
    // same path says whether the path itself is still standing.
    const socketOpen = await page.evaluate(async () => {
      const socket = new WebSocket(
        `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws`,
      );
      const open = await new Promise<boolean>((resolve) => {
        socket.onopen = () => resolve(true);
        socket.onerror = () => resolve(false);
        setTimeout(() => resolve(false), 15_000);
      });
      socket.close();
      return open;
    });
    return { conversationId, firstRowMs, ...seen, socketOpen };
  });

  console.log(`opened ${result.conversationId} through its deep link, phone viewport`);
  console.log(
    `  first transcript row    ${result.firstRowMs < 0 ? "never arrived" : `${result.firstRowMs.toFixed(0)} ms`}`,
  );
  console.log(`  rows / pictures painted ${result.rows} / ${result.pictures}`);
  console.log(`  connection at the end   ${result.linkPill}`);
  console.log(`  socket still open       ${result.socketOpen}`);
  console.log(`  console noise           ${noise.length} line(s)`);
  for (const line of noise.slice(0, 10)) console.log(`    ${line}`);
  emit(args["json-out"], {
    // `null`, never a sentinel: a step that asserts a bound on the time must fail
    // when the row never painted, and -1 would satisfy `< 8000` while meaning the
    // opposite of a fast load.
    firstRowMs: result.firstRowMs < 0 ? null : Math.round(result.firstRowMs),
    painted: result.firstRowMs >= 0,
    rows: result.rows,
    pictures: result.pictures,
    socketOpen: result.socketOpen,
    linkPill: result.linkPill,
    console: noise,
  });
}

if (args.preview !== undefined || args.flags.has("preview")) {
  await previewPhase((args.preview ?? "").split(",").filter(Boolean));
} else if (args.history) {
  await historyPhase(args.history, Number(args.page ?? 100), Number(args.repeat ?? 1));
} else if (args.phase === "history") {
  await requireServedBuild(origin);
  await liveHistoryPhase(true);
} else if (args.phase === "history-repeat") {
  await requireServedBuild(origin);
  await liveHistoryPhase(false);
} else if (args.phase === "browser") {
  await requireServedBuild(origin);
  await browserPhase();
} else {
  console.log(
    "usage: --preview <files> | --history <messages.jsonl> | --phase history|history-repeat|browser --port <n> [--json-out <file>]",
  );
  process.exit(2);
}
