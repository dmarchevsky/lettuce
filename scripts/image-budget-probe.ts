/**
 * What a conversation of drawn pictures costs a phone, measured rather than asserted.
 *
 * LET-29 is a byte story, and the numbers are the deliverable: "the first page got
 * smaller" is not reviewable, "6.5 MB in 4 frames became 380 KB in 4 frames, and the
 * browser sat silent for 2.1 s before rendering it" is. Three phases, each answering
 * one of the questions the fix turns on:
 *
 * ```text
 * bun scripts/image-budget-probe.ts --preview <file|dir>...
 * bun scripts/image-budget-probe.ts --history <path/to/messages.jsonl> [--page 100]
 * bun scripts/image-budget-probe.ts --browser --url http://host:8090 --agent <id> --conversation <id>
 * ```
 *
 * `--preview` is the per-picture question: what one 1024² PNG costs to bound, and
 * what it is worth afterwards. `--history` is the per-conversation question, answered
 * offline against the real stored file — the same normalisation the BFF runs, with no
 * stack involved and nothing written. `--browser` is the only one that answers what a
 * person actually waits through: how many frames arrive, when the history reply
 * lands, and how long the browser then spends parsing it and building the `<img>`
 * sources before anything is on screen.
 *
 * The browser phase talks to the running app over the same socket the app does
 * (a same-origin `/ws` from the page, so it is the tunnel's own path and the session
 * cookie's own auth), and asks for one page the way `lib/history.ts` does. It mutates
 * nothing: reading history is the whole request.
 */

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { type Browser, chromium } from "playwright";
import { base64NeedsPreview, makePreview } from "../bff/src/images/preview.ts";
import { normaliseHistoryResponse } from "../bff/src/session/history-images.ts";
import { chromiumExecutable, requireServedBuild, signInPage } from "./harness.ts";

const MB = 1024 * 1024;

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

/** Files named on the command line, with directories expanded one level. */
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
        `${(preview ? `${(bounded / raw).toFixed(2)}` : "—").padStart(7)} ` +
        `${`${took.toFixed(0)} ms`.padStart(8)}`,
    );
  }
  console.log(
    `\n${files.length} pictures: ${mb(raw)} became ${mb(bounded)} ` +
      `(${(bounded / raw).toFixed(2)} of it), ${ms.toFixed(0)} ms of work, ` +
      `${(ms / files.length).toFixed(0)} ms each.`,
  );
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
      if (record.type === "image" && source?.type === "base64" && typeof source.data === "string") {
        pictures += 1;
        const decoded = (source.data.length * 3) / 4;
        bytes += decoded;
        if (base64NeedsPreview(source.data)) oversized += decoded;
      }
      for (const entry of Object.values(record)) walk(entry);
    }
  };
  walk(messages);
  return { pictures, bytes, oversized };
}

async function historyPhase(file: string, pageSize: number): Promise<void> {
  if (!existsSync(file)) {
    console.error(`no such file: ${file}`);
    process.exit(2);
  }
  const messages = readFileSync(file, "utf8")
    .split("\n")
    .filter((line) => line.trim().length > 0)
    .map((line) => JSON.parse(line) as unknown);

  console.log(
    `${messages.length} stored messages in ${file}, ${pageSize} to a page ` +
      `(what the web asks for today).`,
  );
  console.log("page      messages   pictures   oversized   bounded");

  let totalBefore = 0;
  let totalAfter = 0;
  let pages = 0;
  for (let start = 0; start < messages.length; start += pageSize) {
    const page = messages.slice(start, start + pageSize);
    const measured = inlineBytes(page);
    const { frame } = await normaliseHistoryResponse({ messages: page });
    const after = inlineBytes((frame as { messages: unknown[] }).messages);
    totalBefore += measured.oversized;
    totalAfter += after.oversized;
    pages += 1;
    if (measured.pictures > 0 || pages <= 2) {
      console.log(
        `${String(start / pageSize + 1).padStart(4)}  ${String(page.length).padStart(9)} ` +
          `${String(measured.pictures).padStart(10)}   ${mb(measured.oversized).padStart(10)} ` +
          `  ${mb(after.bytes).padStart(9)}`,
      );
    }
  }
  console.log(
    `\n${pages} pages: ${mb(totalBefore)} of oversized picture bytes went out as ${mb(totalAfter)} ` +
      `(${totalBefore > 0 ? (totalAfter / totalBefore).toFixed(2) : "1.00"} of it).`,
  );
  console.log(
    "`oversized` is what a preview replaced; `bounded` is the whole page's inline picture bytes after.",
  );
}

interface BrowserProbe {
  frames: number;
  bytes: number;
  firstFrameMs: number;
  replyMs: number;
  replyBytes: number;
  parseMs: number;
  dataUrlMs: number;
  images: number;
  imageBytes: number;
  error?: string;
}

async function browserPhase(
  origin: string,
  agentId: string,
  conversationId: string,
  limit: number,
): Promise<void> {
  const executable = chromiumExecutable();
  const browser: Browser = await chromium.launch({
    ...(executable ? { executablePath: executable } : {}),
  });
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    await signInPage(page, origin);
    const probe = (await page.evaluate(
      async (options) => {
        const url = `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws`;
        const socket = new WebSocket(url);
        const started = performance.now();
        let firstFrame = 0;
        let frames = 0;
        let bytes = 0;
        const reply = await new Promise<string>((resolve, reject) => {
          socket.onmessage = (event) => {
            const text = String(event.data);
            frames += 1;
            bytes += text.length;
            if (firstFrame === 0) firstFrame = performance.now() - started;
            if (text.includes('"probe-1"')) resolve(text);
          };
          socket.onerror = () => reject(new Error("websocket error"));
          socket.onopen = () => {
            socket.send(
              JSON.stringify({
                type: "conversation_messages_list",
                request_id: "probe-1",
                conversation_id: options.conversationId,
                query: { limit: options.limit },
                runtime: { agent_id: options.agentId, conversation_id: options.conversationId },
              }),
            );
          };
          setTimeout(() => reject(new Error("no reply in 180 s")), 180_000);
        });
        const replyMs = performance.now() - started;
        socket.close();

        const parseStart = performance.now();
        const parsed = JSON.parse(reply) as { messages?: unknown[] };
        const parseMs = performance.now() - parseStart;

        let images = 0;
        let imageBytes = 0;
        const dataStart = performance.now();
        const walk = (value: unknown): void => {
          if (Array.isArray(value)) {
            for (const item of value) walk(item);
            return;
          }
          if (value && typeof value === "object") {
            const record = value as Record<string, unknown>;
            const source = record.source as Record<string, unknown> | undefined;
            if (
              record.type === "image" &&
              source?.type === "base64" &&
              typeof source.data === "string"
            ) {
              images += 1;
              imageBytes += source.data.length;
              // What the transcript does with every one of them (`lib/messages.ts`).
              const dataUrl = `data:${String(source.media_type ?? "image/png")};base64,${source.data}`;
              if (!dataUrl.startsWith("data:")) throw new Error("impossible");
            }
            for (const entry of Object.values(record)) walk(entry);
          }
        };
        walk(parsed.messages ?? []);
        const dataUrlMs = performance.now() - dataStart;

        return {
          frames,
          bytes,
          firstFrameMs: firstFrame,
          replyMs,
          replyBytes: reply.length,
          parseMs,
          dataUrlMs,
          images,
          imageBytes,
        };
      },
      { agentId, conversationId, limit },
    )) as BrowserProbe;

    if (probe.error) {
      console.log(`the probe failed: ${probe.error}`);
      return;
    }
    console.log(`history of ${conversationId} over ${origin} (phone viewport, real tunnel path)`);
    console.log(`  frames before the reply   ${probe.frames} totalling ${mb(probe.bytes)}`);
    console.log(`  first frame               ${probe.firstFrameMs.toFixed(0)} ms`);
    console.log(
      `  reply arrived             ${probe.replyMs.toFixed(0)} ms, ${mb(probe.replyBytes)}`,
    );
    console.log(`  JSON.parse                ${probe.parseMs.toFixed(0)} ms`);
    console.log(
      `  building ${String(probe.images).padStart(3)} data URL(s)  ${probe.dataUrlMs.toFixed(0)} ms ` +
        `(${mb(probe.imageBytes * 0.75)} of pictures)`,
    );
    console.log(
      `  total before the first paint    ${(probe.replyMs + probe.parseMs + probe.dataUrlMs).toFixed(0)} ms`,
    );
  } finally {
    await browser.close();
  }
}

interface UiProbe {
  rows: number;
  pictures: number;
  linkPill: string;
}

/**
 * The same history the person sees, opened the way a notification opens it, and
 * timed in the browser rather than on the wire.
 *
 * The wire probe above answers how many bytes arrive; this answers what the ticket
 * actually asks — how long a phone sits before anything is on screen, and whether
 * the socket is still standing at the end. Both are measured on the deep link
 * (`?agent=&conversation=`, the same URL a push notification uses), so the app does
 * its own loading: no injected script, no mocked socket.
 */
async function uiPhase(
  origin: string,
  agentId: string,
  conversationId: string,
  waitMs: number,
): Promise<void> {
  const executable = chromiumExecutable();
  const browser: Browser = await chromium.launch({
    ...(executable ? { executablePath: executable } : {}),
  });
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    const noise: string[] = [];
    page.on("console", (message) => {
      if (message.type() === "error" || message.type() === "warning") {
        noise.push(`${message.type()}: ${message.text()}`);
      }
    });
    page.on("pageerror", (error) => noise.push(`pageerror: ${error.message}`));
    await signInPage(page, origin);

    const url = `${origin}/?agent=${encodeURIComponent(agentId)}&conversation=${encodeURIComponent(conversationId)}`;
    const started = performance.now();
    await page.goto(url, { waitUntil: "domcontentloaded" });
    let firstRowMs = -1;
    try {
      await page.waitForSelector(".messages .entry", { timeout: waitMs });
      firstRowMs = performance.now() - started;
    } catch {
      // No rows in the window is the finding, not a crash here: it is the failure
      // the ticket describes, and the report says so.
    }
    // Give the app its settle the way a person does: a transcript that paints its
    // first row and then replaces the page is still loading pictures.
    await page.waitForTimeout(2_000);
    const probe = (await page.evaluate(() => ({
      rows: document.querySelectorAll(".messages .entry").length,
      pictures: document.querySelectorAll(".msg-image-thumb").length,
      linkPill: document.querySelector(".pill")?.textContent?.trim() ?? "(no status)",
      loading: document.body.textContent?.includes("still loading") ?? false,
    }))) as UiProbe & { loading: boolean };

    console.log(`opened ${conversationId} through its deep link, phone viewport`);
    console.log(
      `  first transcript row    ${firstRowMs < 0 ? "never arrived" : `${firstRowMs.toFixed(0)} ms`}`,
    );
    console.log(`  rows / pictures painted ${probe.rows} / ${probe.pictures}`);
    console.log(
      `  connection at the end   ${probe.linkPill}${probe.loading ? " (still loading)" : ""}`,
    );
    console.log(`  console noise           ${noise.length} line(s)`);
    for (const line of noise.slice(0, 10)) console.log(`    ${line}`);
  } finally {
    await browser.close();
  }
}

const origin = args.url ?? "http://127.0.0.1:8090";
if (args.preview !== undefined || args.flags.has("preview")) {
  await previewPhase((args.preview ?? "").split(",").filter(Boolean));
} else if (args.history) {
  await historyPhase(args.history, Number(args.page ?? 100));
} else if (args.flags.has("browser")) {
  if (!args.agent || !args.conversation) {
    console.error("--browser wants --agent <id> and --conversation <id>");
    process.exit(2);
  }
  await requireServedBuild(origin);
  await browserPhase(origin, args.agent, args.conversation, Number(args.limit ?? 100));
  console.log();
  await uiPhase(origin, args.agent, args.conversation, Number(args.wait ?? 180_000));
} else {
  console.log(
    "usage: bun scripts/image-budget-probe.ts --preview <files> | --history <messages.jsonl> | --browser --url <origin> --agent <id> --conversation <id>",
  );
  process.exit(2);
}
