/**
 * Prove that a conversation the app-server cannot answer in one page is still readable (LET-29).
 *
 * The app-server goes silent on a history reply carrying more than about 3.2 MB of attached picture
 * data — permanently (`docs/upstream-notes.md#inline-picture-read-hang`). This writes a conversation
 * deliberately over that line, with every single message legal (each under the bound the BFF refuses
 * past), and then asks for its history the way the app does. It must come back, and every picture in
 * it must arrive bounded. Exit non-zero with what it saw if it does not.
 *
 *   bun scripts/attachment-cliff-check.ts --port 8091 [--messages 5]
 *
 * A reply that arrives fast is a failure too: it would mean the seed stopped being heavy enough to
 * need the rescue, and the step would be proving nothing.
 */
import { noisyPngBase64 } from "../bff/src/images/sample.ts";

const argv = process.argv.slice(2);
const arg = (name: string, fallback: string) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? (argv[i + 1] ?? fallback) : fallback;
};
const port = Number(arg("port", "8091"));
const messages = Number(arg("messages", "5"));
const origin = `http://127.0.0.1:${port}`;
const password = process.env.LETTUCE_TEST_PASSWORD ?? process.env.PW ?? "";

const login = await fetch(`${origin}/auth/login`, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ password }),
});
if (!login.ok) {
  console.error(
    `sign-in failed (${login.status}) — is LETTUCE_TEST_PASSWORD right for this instance?`,
  );
  process.exit(1);
}
const cookie = login.headers.get("set-cookie") ?? "";
// Bun's WebSocket takes request headers as its second argument; the DOM lib this script
// typechecks against does not know that.
const socket = new WebSocket(`${origin.replace("http", "ws")}/ws`, {
  headers: { Cookie: cookie },
} as never);
const waiting = new Map<string, (frame: Record<string, unknown>) => void>();
socket.onmessage = (event) => {
  let frame: Record<string, unknown>;
  try {
    frame = JSON.parse(String(event.data)) as Record<string, unknown>;
  } catch {
    return;
  }
  const resolve = waiting.get(String(frame.request_id ?? ""));
  if (resolve) {
    waiting.delete(String(frame.request_id));
    resolve(frame);
  }
};
await new Promise<void>((resolve) => {
  socket.onopen = () => resolve();
});

let counter = 0;
const rpc = (body: Record<string, unknown>, ms = 30_000) =>
  new Promise<Record<string, unknown>>((resolve) => {
    counter += 1;
    const id = `cliff-${counter}`;
    waiting.set(id, resolve);
    socket.send(JSON.stringify({ ...body, request_id: id }));
    setTimeout(() => {
      if (waiting.delete(id)) resolve({ __timeout: true });
    }, ms);
  });

const agents = (await rpc({ type: "agent_list" })).agents as { id: string }[];
const agentId =
  agents?.[0]?.id ??
  String((await rpc({ type: "create_agent", personality: "blank" })).agent_id ?? "");
const created = await rpc({ type: "conversation_create", body: { agent_id: agentId } });
const conversationId = String((created.conversation as { id?: string } | undefined)?.id ?? "");
if (!conversationId) {
  console.error("no conversation to write into");
  process.exit(1);
}

// ~790 KB of base64 each: legal on its own, over the cliff together. The BFF refuses a single
// message past 2.5 MB, so five legal messages are what a user with a photo roll actually sends.
const picture = await noisyPngBase64(512, 512, 0x5eed);
for (let i = 0; i < messages; i += 1) {
  await rpc(
    {
      type: "input",
      runtime: { agent_id: agentId, conversation_id: conversationId },
      payload: {
        kind: "create_message",
        messages: [
          {
            role: "user",
            client_message_id: `cliff-${i}`,
            content: [
              {
                type: "text",
                text: `Photo ${i + 1} of ${messages}. Saved to generated/cliff-${i + 1}.png.`,
              },
              { type: "image", source: { type: "base64", media_type: "image/png", data: picture } },
            ],
          },
        ],
      },
    },
    15_000,
  );
}

// Let every write land before reading: a read that races the store sees fewer messages and looks
// fine for the wrong reason.
await new Promise((resolve) => setTimeout(resolve, 5_000));

const started = Date.now();
const page = await rpc(
  { type: "conversation_messages_list", conversation_id: conversationId, query: { limit: 100 } },
  110_000,
);
const elapsed = Date.now() - started;
if (page.__timeout) {
  console.error(
    `FAILED: the conversation is unreadable — no history page came back in 110 s (${conversationId})`,
  );
  process.exit(1);
}
const list = Array.isArray(page.messages) ? (page.messages as unknown[]) : [];
const wire = JSON.stringify(page);
const pictures = (wire.match(/"type":"image"/g) ?? []).length;
const biggest = Math.max(
  0,
  ...Array.from(wire.matchAll(/"data":"([^"]+)"/g), (m) => m[1]?.length ?? 0),
);
const summary = {
  conversationId,
  messagesAskedFor: 100,
  messages: list.length,
  pictures,
  biggestPictureBase64: biggest,
  replyBytes: wire.length,
  elapsedMs: elapsed,
};
// One stitched answer is one bounded reply: what does not fit is reached with the cursor, the way a
// person's "Load older" reaches it. So the claim is not "all five at once" but "all five, and every
// hop on the way small enough to be a reply".
let seen = list.length;
let hopsPictures = pictures;
let cursor = typeof page.next_before === "string" ? page.next_before : null;
let more = page.has_more === true;
let hops = 0;
let biggestHop = biggest;
while (more && seen < messages && hops < 10) {
  hops += 1;
  const hop = await rpc(
    {
      type: "conversation_messages_list",
      conversation_id: conversationId,
      query: { limit: 100, before: cursor },
    },
    110_000,
  );
  if (hop.__timeout) {
    console.error(
      `FAILED: page ${hops + 1} of the same conversation never came back (${conversationId})`,
    );
    process.exit(1);
  }
  const hopWire = JSON.stringify(hop);
  const hopList = Array.isArray(hop.messages) ? (hop.messages as unknown[]) : [];
  if (hopList.length === 0) {
    console.error(
      `FAILED: the cursor named more, and the next page was empty — ${seen} of ${messages} messages are reachable`,
    );
    process.exit(1);
  }
  seen += hopList.length;
  hopsPictures += (hopWire.match(/"type":"image"/g) ?? []).length;
  biggestHop = Math.max(
    biggestHop,
    ...Array.from(hopWire.matchAll(/"data":"([^"]+)"/g), (m) => m[1]?.length ?? 0),
  );
  cursor = typeof hop.next_before === "string" ? hop.next_before : null;
  more = hop.has_more === true;
}
if (seen < messages) {
  console.error(`FAILED: ${seen} of ${messages} messages reachable before the cursor ran out`);
  process.exit(1);
}
// The BFF gives a history page eight seconds before it switches to reading in pages, so a reply
// this slow can only have come from pages: the one-page read did not arrive. If this ever goes red
// because the answer came back fast, the seed stopped being heavy enough, not the fix breaking.
if (elapsed < 5_000) {
  console.error(
    `FAILED: the whole page arrived in ${elapsed} ms, so nothing was over the cliff to be rescued`,
  );
  process.exit(1);
}
console.log(JSON.stringify({ ...summary, pages: hops + 1, biggestHop, reachable: seen }));
if (hopsPictures < messages) {
  console.error(`FAILED: ${hopsPictures} pictures across the pages, expected at least ${messages}`);
  process.exit(1);
}
if (biggestHop > 65_536) {
  console.error(`FAILED: a picture arrived unbounded on some page (${biggestHop} base64 chars)`);
  process.exit(1);
}
socket.close();
console.log(
  `ok: ${messages} pictures over the one-page cliff arrived in ${hops + 1} bounded page(s), ` +
    `${elapsed} ms to the first, largest ${biggestHop} base64 chars`,
);
