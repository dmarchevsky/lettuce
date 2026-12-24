/**
 * The two render claims the last three flows could only prove by reading `MessageList.tsx`: a picture the agent
 * attached renders as a picture on its own row (not dropped by a row type that ignores `entry.images`), and a
 * delivery state says what actually happened — the round-3 review's headline was an ack the UI showed as
 * "Not sent" when the app-server had answered *no*, which is the opposite event.
 *
 * Both are pure claims about the rendered tree, and both were, until now, the kind of claim a review could only
 * make and a driver could only re-read.
 */
import { expect, test } from "bun:test";
import type { TranscriptEntry } from "../lib/messages.ts";
import type { SessionApi } from "../state/use-session.ts";
import { click, mount } from "../test/harness.tsx";
import { MessageList } from "./MessageList.tsx";

const session = {
  ready: true,
  request: async () => ({}),
  send: () => {},
  onFrame: () => () => {},
  onResync: () => () => {},
} as unknown as SessionApi;

function entry(over: Partial<TranscriptEntry>): TranscriptEntry {
  return {
    id: "e1",
    kind: "user",
    date: "2026-11-24T10:00:00Z",
    seenAt: 1,
    text: "hello",
    ...over,
  } as TranscriptEntry;
}

function list(entries: TranscriptEntry[]) {
  return mount(
    <MessageList
      entries={entries}
      processing={false}
      session={session}
      cwd={null}
      onOpenFile={() => {}}
      onOpenPiRun={() => {}}
      showTimestamps={false}
      compactSteps
      stopping={false}
      turnStartedAt={null}
      lastActivityAt={null}
      usage={null}
      modelCallActive={false}
      queue={[]}
      onAbort={() => {}}
      onEditMessage={() => {}}
      onResendMessage={() => {}}
      onAnswerQuestion={() => {}}
      agentId="a1"
      agentTint={undefined}
    />,
  );
}

test("a refused message says it was refused, not that it never arrived", async () => {
  const handle = await list([entry({ id: "u1", delivery: "refused" })]);
  const note = handle.find(".delivery-note");

  expect(note).not.toBeNull();
  const said = note?.textContent ?? "";
  expect(said).toContain("Not accepted");
  // The bug this stands guard against: the ack rendered as the other failure's words.
  expect(said).not.toContain("Not sent");
  handle.unmount();
});

test("a message that never reached the app-server says exactly that", async () => {
  const handle = await list([entry({ id: "u2", delivery: "unsent" })]);
  const said = handle.find(".delivery-note")?.textContent ?? "";
  expect(said).toContain("Not sent");
  expect(said).toContain("Send again");
  handle.unmount();
});

test("a delivered message carries no delivery note at all", async () => {
  const handle = await list([entry({ id: "u3", text: "hello" })]);
  // Anchored on the row actually rendering: an empty list would also have no note.
  expect(handle.find("[data-entry='u3']")).not.toBeNull();
  expect(handle.text(".bubble")).toBe("hello");
  expect(handle.find(".delivery-note")).toBeNull();
  expect(handle.byText("Send again")).toBeNull();
  handle.unmount();
});

test("a message that carries a picture renders the picture beside its text", async () => {
  const png =
    "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8AAAwAB/wD/1wAAAAAASUVORK5CYII=";
  const handle = await list([
    entry({
      id: "u4",
      text: "look at this",
      images: [{ mediaType: "image/png", dataUrl: png }],
    }),
  ]);

  // The claim r18's third flow could only make by reading the row: a picture attached to a message reaches an
  // <img>, and the row that carries it still shows the text.
  const img = handle.find("img");
  expect(img).not.toBeNull();
  expect(img?.getAttribute("src") ?? "").toContain("data:image/png");
  expect(handle.text(".bubble")).toBe("look at this");
  handle.unmount();
});

test("a CodeMode step shows its own line, not the raw script arguments", async () => {
  const handle = await list([
    entry({
      id: "t1",
      kind: "tool_call",
      toolName: "CodeMode",
      toolCallId: "toolu_1",
      toolArgs: JSON.stringify({ code: "// draft replies for today's inbox\nconst x = 1;" }),
    }),
  ]);

  // Steps ride collapsed, so expand the run the way a person does.
  const head = handle.find(".steps-head");
  expect(head).not.toBeNull();
  await click(head!);

  // The row reads as a line about the script; its JSON shows only inside the disclosure.
  expect(handle.text(".tool-head code")).toBe("CodeMode");
  expect(handle.text(".summary")).toBe("draft replies for today's inbox");
  // Prose, not code: a row that prints the sentence in mono is the mockup's other row.
  expect(handle.find(".summary")?.classList.contains("mono")).toBe(false);
  expect(handle.find(".tool-head")?.textContent ?? "").not.toContain('"code"');
  handle.unmount();
});

test("a message that carried files shows pills, not the path block", async () => {
  const file = { name: "q4-report.csv", path: "/work/a/attachments/x.csv", bytes: 84012 };
  const handle = await list([entry({ id: "u1", text: "Fix the totals.", files: [file] })]);
  const pills = handle.all(".msg-files .file-pill");
  expect(pills.length).toBe(1);
  expect(pills[0]?.textContent).toContain("q4-report.csv");
  expect(pills[0]?.textContent).toContain("82 KB");
  expect(pills[0]?.getAttribute("title")).toContain("/work/a/attachments/x.csv");
  // The machine block is the transcript's business, never the person's prose.
  expect(handle.text(".bubble")).toBe("Fix the totals.");
  expect(handle.byText("lettuce-attachments")).toBeNull();
});

test("a files-only message has no empty bubble beside its pills", async () => {
  const handle = await list([
    entry({
      id: "u2",
      text: "",
      files: [{ name: "scan.pdf", path: "/work/a/attachments/scan.pdf", bytes: 2048 }],
    }),
  ]);
  expect(handle.all(".msg-files .file-pill").length).toBe(1);
  expect(handle.find(".bubble")).toBeNull();
});

test("editing a file-bearing message prefills the text that was typed", async () => {
  let prefilled = "";
  const handle = await mount(
    <MessageList
      entries={[
        entry({
          id: "u3",
          text: "Fix the totals.",
          files: [{ name: "a.csv", path: "/work/a/attachments/a.csv", bytes: 10 }],
        }),
      ]}
      processing={false}
      session={session}
      cwd={null}
      onOpenFile={() => {}}
      onOpenPiRun={() => {}}
      showTimestamps={false}
      compactSteps
      stopping={false}
      turnStartedAt={null}
      lastActivityAt={null}
      usage={null}
      modelCallActive={false}
      queue={[]}
      onAbort={() => {}}
      onEditMessage={(text) => (prefilled = text)}
      onResendMessage={() => {}}
      onAnswerQuestion={() => {}}
      agentId="a1"
      agentTint={undefined}
    />,
  );
  const edit = handle
    .all(".msg-action")
    .find((node) => node.getAttribute("aria-label") === "Edit and send again");
  expect(edit).not.toBeNull();
  await click(edit as HTMLElement);
  expect(prefilled).toBe("Fix the totals.");
});

/** Mount a live turn: processing, a run of steps after the last user message. */
function live(
  entries: TranscriptEntry[],
  extra: {
    compactSteps?: boolean;
    processing?: boolean;
    stale?: boolean;
    onAbort?: () => void;
  } = {},
) {
  const clock = extra.stale ? Date.now() - 310_000 : Date.now();
  return mount(
    <MessageList
      entries={entries}
      processing={extra.processing ?? true}
      session={session}
      cwd={null}
      onOpenFile={() => {}}
      onOpenPiRun={() => {}}
      showTimestamps={false}
      compactSteps={extra.compactSteps ?? true}
      stopping={false}
      turnStartedAt={clock}
      lastActivityAt={clock}
      usage={null}
      modelCallActive={false}
      queue={[]}
      onAbort={extra.onAbort ?? (() => {})}
      onEditMessage={() => {}}
      onResendMessage={() => {}}
      onAnswerQuestion={() => {}}
      agentId="a1"
      agentTint={undefined}
    />,
  );
}

const LIVE_RUN: TranscriptEntry[] = [
  entry({ id: "u1", kind: "user", text: "go" }),
  entry({
    id: "t1",
    kind: "tool_call",
    toolName: "Bash",
    toolCallId: "toolu_1",
    toolArgs: JSON.stringify({ command: "bun test" }),
  }),
  entry({
    id: "t2",
    kind: "tool_call",
    toolName: "Read",
    toolCallId: "toolu_2",
    toolArgs: JSON.stringify({ path: "src/a.ts" }),
  }),
];

test("a compact live run shows one activity line and no step rows", async () => {
  const handle = await live(LIVE_RUN);
  // The fold carries the live line as its head and stays closed: no step rows.
  const fold = handle.find(".steps.live");
  expect(fold).not.toBeNull();
  expect(fold?.querySelector(".working-line")).not.toBeNull();
  expect(fold?.querySelector(".entry.tool")).toBeNull();
  // Exactly one activity line, on the fold's head — not a second standalone row.
  expect(handle.all(".working-line")).toHaveLength(1);
  handle.unmount();
});

test("live text between two step runs keeps the activity line on the newest fold", async () => {
  const handle = await live([
    entry({ id: "u1", kind: "user", text: "go" }),
    entry({
      id: "t1",
      kind: "tool_call",
      toolName: "Bash",
      toolCallId: "toolu_1",
      toolArgs: JSON.stringify({ command: "bun test" }),
    }),
    entry({ id: "a1", kind: "assistant", text: "First pass done. Checking again:" }),
    entry({
      id: "t2",
      kind: "tool_call",
      toolName: "Read",
      toolCallId: "toolu_2",
      toolArgs: JSON.stringify({ path: "src/a.ts" }),
    }),
  ]);
  // Only steps fold: two closed step runs with the agent's line between them,
  // and the one live line rides the NEWEST run — not the first of the turn.
  const folds = handle.all(".steps");
  expect(folds).toHaveLength(2);
  expect(handle.all(".steps.live")).toHaveLength(1);
  expect(handle.all(".working-line")).toHaveLength(1);
  expect(folds[0]?.querySelector(".working-line")).toBeNull();
  expect(folds[1]?.classList.contains("live")).toBe(true);
  expect(folds[1]?.querySelector(".working-line")).not.toBeNull();
  expect(handle.text(".messages")).toContain("First pass done");
  handle.unmount();
});

test("tapping the live line expands the steps", async () => {
  const handle = await live(LIVE_RUN);
  // The row's click reaches the stretched toggle behind the line.
  const fold = handle.find(".steps.live .steps-fold");
  expect(fold).not.toBeNull();
  expect((fold as HTMLElement).getAttribute("aria-expanded")).toBe("false");
  await click(fold as HTMLElement);
  // The step rows stream in under the line, which stays the head.
  expect(handle.all(".steps.live .entry.tool").length).toBeGreaterThan(0);
  expect(handle.find(".steps.live .working-line")).not.toBeNull();
  handle.unmount();
});

test("a stalled live fold keeps its Stop outside the toggle", async () => {
  // The amber face rides the fold head with a Stop of its own — a button may
  // not nest a button, and a tap on Stop must not also expand the fold. The
  // mount itself is half the claim: the harness fails a React DOM-nesting
  // warning, so a nested-button tree could not even render here.
  let stopped = 0;
  // The stall shape: a finished step (so a fold exists) and nothing running —
  // then silence past the full unconfirmed wait, with no witness.
  const handle = await live(
    [
      entry({ id: "u1", kind: "user", text: "go" }),
      entry({
        id: "t1",
        kind: "tool_call",
        toolName: "Bash",
        toolCallId: "toolu_1",
        toolArgs: JSON.stringify({ command: "bun test" }),
      }),
      entry({ id: "t1r", kind: "tool_return", toolCallId: "toolu_1", text: "ok" }),
    ],
    { stale: true, onAbort: () => stopped++ },
  );
  const line = handle.find(".steps.live .working-line");
  expect(line?.className).toContain("state-stall");
  const stop = handle.find(".steps.live .wl-stop");
  expect(stop).not.toBeNull();
  await click(stop as HTMLElement);
  expect(stopped).toBe(1);
  // Stop stopped; the fold stayed closed.
  expect(
    (handle.find(".steps.live .steps-fold") as HTMLElement).getAttribute("aria-expanded"),
  ).toBe("false");
  expect(handle.find(".steps.live .entry")).toBeNull();
  handle.unmount();
});

test("the streaming answer renders below the line", async () => {
  const handle = await live([
    entry({ id: "u1", kind: "user", text: "go" }),
    entry({
      id: "t1",
      kind: "tool_call",
      toolName: "Bash",
      toolCallId: "toolu_1",
      toolArgs: JSON.stringify({ command: "ls" }),
    }),
    entry({ id: "t1r", kind: "tool_return", toolCallId: "toolu_1", text: "a\nb" }),
    entry({ id: "a1", kind: "assistant", streaming: true, text: "Here is the out" }),
  ]);
  // The answer is not folded: it sits outside the steps fold, below the line.
  const fold = handle.find(".steps.live");
  expect(fold?.textContent ?? "").not.toContain("Here is the out");
  expect(handle.text(".messages")).toContain("Here is the out");
  handle.unmount();
});

test("compacting shows the line at the end with no turn in flight", async () => {
  // A `/compact` holds a streaming marker and `processing` stays false — the
  // one thing busy with no turn, so the line is a standalone tail row.
  const handle = await live(
    [
      entry({ id: "u1", kind: "user", text: "too long" }),
      entry({
        id: "notice:compact-pending",
        kind: "event",
        streaming: true,
        text: "",
        // The marker expires on age; the shared fixture date would read as stale.
        date: new Date().toISOString(),
      }),
    ],
    { processing: false },
  );
  const solo = handle.find(".steps.live.solo");
  expect(solo).not.toBeNull();
  expect(handle.text(".steps.live.solo")).toContain("Compacting");
  handle.unmount();
});

test("extended mode streams live steps one per row", async () => {
  const handle = await live(LIVE_RUN, { compactSteps: false });
  // Not folded into one line: the step rows show, and no standalone activity
  // row stands beside them.
  expect(handle.all(".steps .entry.tool").length).toBeGreaterThan(0);
  expect(handle.find(".steps.live.solo")).toBeNull();
  handle.unmount();
});
