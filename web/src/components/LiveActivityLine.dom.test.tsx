/**
 * The render claims behind the waiting faces: silence with nothing running
 * shows the neutral waiting face — dots, no warning triangle, no Stop — and
 * its timer counts the whole turn, never the silence; and the amber stall
 * renders as before, only a full five minutes of unconfirmed silence later.
 * Claims about what this component renders, so they live in a real DOM, not in
 * a source read.
 */
import { expect, test } from "bun:test";
import { mount } from "../test/harness.tsx";
import { LiveActivityLine } from "./LiveActivityLine.tsx";

const TURN = Date.now() - 400_000; // the turn has been running a long time
const SHORT_SILENCE = Date.now() - 90_000; // ... and silent for a minute and a half
const LONG_SILENCE = Date.now() - 330_000; // ... silent past the five-minute wait

function line(modelCallActive: boolean, lastActivityAt: number) {
  return mount(
    <LiveActivityLine
      entries={[]}
      queue={[]}
      cwd="/work/a"
      stopping={false}
      turnStartedAt={TURN}
      lastActivityAt={lastActivityAt}
      compactStartedAt={null}
      usage={null}
      modelCallActive={modelCallActive}
      liveSubagents={{}}
      onAbort={() => {}}
    />,
  );
}

test("a confirmed model call renders the neutral waiting face", async () => {
  const h = await line(true, SHORT_SILENCE);
  const root = h.find(".working-line");
  expect(root?.className).toContain("state-waiting-model");
  expect(root?.className).not.toContain("warn");
  expect(h.text(".working-line")).toContain("Waiting for model");
  // Dots, not the warning triangle; no Stop button on this face.
  expect(root?.querySelector(".working-dots")).not.toBeNull();
  expect(root?.querySelector(".wl-glyph")).toBeNull();
  expect(root?.querySelector(".wl-stop")).toBeNull();
  // The timer counts the whole turn (~6:40), not the 1:30 of silence — the
  // silence-clock was another half-sentence of "something may be wrong".
  expect(h.text(".working-line")).toMatch(/6:[34]/);
});

test("unconfirmed silence waits too, until the five minutes are up", async () => {
  const h = await line(false, SHORT_SILENCE);
  const root = h.find(".working-line");
  expect(root?.className).toContain("state-waiting-model");
  expect(root?.className).not.toContain("warn");
});

test("without the witness the amber stall renders after the full wait", async () => {
  const h = await line(false, LONG_SILENCE);
  const root = h.find(".working-line");
  expect(root?.className).toContain("state-stall");
  expect(root?.className).toContain("warn");
  expect(h.text(".working-line")).toContain("No activity");
  expect(root?.querySelector(".wl-stop")).not.toBeNull();
});
