import { expect, test } from "bun:test";
import {
  HistoryAbortedError,
  HistoryUnreadableError,
  RESCUE_PAGE_LIMIT,
  stitchHistoryPages,
} from "./history-pages.ts";

/**
 * A scripted upstream: `pages` are handed out in order, and a `null` entry stands for the page that
 * is never answered — which is what a page over the app-server's reply limit looks like from here.
 */
function scripted(pages: (Record<string, unknown> | null)[]) {
  const asked: { limit: number; before?: string }[] = [];
  let i = 0;
  const fetch = async (query: { limit: number; before?: string }) => {
    asked.push(query);
    // Past the script, every page is one that never comes: a conversation that stops answering
    // does not start again just because the BFF asked smaller.
    const page = i < pages.length ? pages[i++] : null;
    if (page === null) throw new Error("never answered");
    return page as { messages?: unknown[]; has_more?: boolean; next_before?: string | null };
  };
  return { fetch, asked };
}

/** Newest-first, the way the endpoint answers: `m{from}` down to `m{to+1}`. */
const msgs = (from: number, to: number) =>
  Array.from({ length: Math.max(0, from - to) }, (_, i) => ({ id: `m${from - i}` }));

test("a window that needs three pages arrives as one, in the order upstream answers", async () => {
  const { fetch, asked } = scripted([
    { messages: msgs(9, 5), has_more: true, next_before: "m5" },
    { messages: msgs(5, 1), has_more: true, next_before: "m1" },
    { messages: msgs(1, 0), has_more: false, next_before: null },
  ]);
  const out = await stitchHistoryPages("conv-1", fetch, 8);
  expect(out.messages.map((m) => (m as { id: string }).id)).toEqual([
    "m9",
    "m8",
    "m7",
    "m6",
    "m5",
    "m4",
    "m3",
    "m2",
  ]);
  expect(out.has_more).toBe(true);
  expect(out.next_before).toBe("m1");
  expect(out.pages).toBe(2);
  // Each page picks up where the last one's cursor said to.
  expect(asked.map((q) => q.before)).toEqual([undefined, "m5"]);
});

test("a page that is never answered is retried half as big, from the same place", async () => {
  const { fetch, asked } = scripted([
    null, // and two at a time is too much too
    { messages: msgs(3, 1), has_more: false, next_before: null },
  ]);
  // The first ask is at the rescue's own page size; the retry is half of it, from the same place.
  const out = await stitchHistoryPages("conv-1", fetch, 8, undefined);
  expect(asked.map((q) => q.limit)).toEqual([RESCUE_PAGE_LIMIT, 2]);
  expect(asked[1]?.before).toBeUndefined();
  expect(out.messages).toHaveLength(2);
  expect(out.finalLimit).toBe(2);
  expect(out.pages).toBe(1); // the page that never came is not charged to the conversation
});

test("one message that will not come alone means the conversation cannot be read at all", async () => {
  const { fetch } = scripted([null, null, null, null, null]);
  await expect(stitchHistoryPages("conv-9", fetch, 10)).rejects.toBeInstanceOf(
    HistoryUnreadableError,
  );
});

test("a window half read is worth answering, and says there is more", async () => {
  const { fetch } = scripted([
    { messages: msgs(6, 4), has_more: true, next_before: "m4" },
    null, // even halved it stays too big, and one message on its own will not come
  ]);
  const out = await stitchHistoryPages("conv-1", fetch, 20);
  expect(out.messages).toHaveLength(2);
  expect(out.has_more).toBe(true);
  expect(out.next_before).toBe("m4");
});

test("it stops where the window is filled, and never at a page boundary it would cut", async () => {
  const { fetch, asked } = scripted([
    { messages: msgs(10, 5), has_more: true, next_before: "m5" },
    { messages: msgs(5, 0), has_more: true, next_before: "m0" },
  ]);
  // Wanted 6; the first page gave 5, so the second arrives whole rather than being cut in half.
  const out = await stitchHistoryPages("conv-1", fetch, 6);
  expect(out.messages).toHaveLength(10);
  expect(asked).toHaveLength(2);
  expect(out.has_more).toBe(true);
  expect(out.next_before).toBe("m0");
});

test("`before` starts the window where the browser left off", async () => {
  const { fetch, asked } = scripted([{ messages: msgs(4, 2), has_more: false, next_before: null }]);
  await stitchHistoryPages("conv-1", fetch, 5, "m4");
  expect(asked[0]).toEqual({ limit: 5, before: "m4" });
});

test("more to come with no cursor is upstream done, not a loop waiting to happen", async () => {
  const { fetch, asked } = scripted([{ messages: msgs(3, 1), has_more: true, next_before: null }]);
  const out = await stitchHistoryPages("conv-1", fetch, 50);
  expect(asked).toHaveLength(1);
  expect(out.has_more).toBe(false);
});

test("a stitched answer stops at the reply bound and hands the cursor back", async () => {
  const big = "x".repeat(1_000_000);
  const { fetch, asked } = scripted([
    {
      messages: [
        { id: "m5", data: big },
        { id: "m4", data: big },
      ],
      has_more: true,
      next_before: "m4",
    },
    {
      messages: [
        { id: "m3", data: big },
        { id: "m2", data: big },
      ],
      has_more: true,
      next_before: "m2",
    },
    { messages: [{ id: "m1", data: big }], has_more: true, next_before: "m1" },
  ]);
  const out = await stitchHistoryPages("conv-1", fetch, 100);
  // The reply is cut where it crosses the bound, so the second page is never read: one page of
  // heavy messages is already the most one answer should be.
  expect(asked).toHaveLength(1);
  expect(out.capped).toBe(true);
  expect(out.has_more).toBe(true);
  // The cursor of a cut page is the oldest message kept — one 1 MB message fits, the second would
  // cross the bound, so the reply is `m5` and the next page starts before it.
  expect(out.messages).toHaveLength(1);
  expect(out.next_before).toBe("m5");
  expect(out.bytes).toBeLessThan(2_000_000 + 1_000_001);
});

test("a page that says more to come with no cursor is done, not stranded", async () => {
  const big = "x".repeat(1_000_000);
  const { fetch } = scripted([
    { messages: [{ id: "m9", data: big }], has_more: true, next_before: null },
  ]);
  const out = await stitchHistoryPages("conv-1", fetch, 100);
  // `has_more: true` with no cursor would leave the browser claiming more with nowhere to go.
  expect(out.has_more).toBe(false);
  expect(out.next_before).toBeNull();
});

test("a cancelled rescue stops at once instead of halving and trying again", async () => {
  const { fetch, asked } = scripted([null, null, null]);
  let cancelled = false;
  await expect(
    stitchHistoryPages(
      "conv-1",
      async (query) => {
        if (cancelled) throw new HistoryAbortedError("the browser went away");
        cancelled = true;
        return fetch(query);
      },
      20,
    ),
  ).rejects.toBeInstanceOf(HistoryAbortedError);
  // The abort is not a page being too big, so nothing was retried at half the size.
  expect(asked).toHaveLength(1);
});

test("a page dropped whole hands back the cursor of what was served, not of what was thrown away", async () => {
  const big = "x".repeat(900_000);
  const { fetch } = scripted([
    // Two pages of two: the first fits, the second's first message no longer does, so the whole
    // second page is dropped — and its own cursor would point below messages nobody received.
    {
      messages: [
        { id: "m9", data: big },
        { id: "m8", data: big },
      ],
      has_more: true,
      next_before: "m8",
    },
    {
      messages: [
        { id: "m7", data: big },
        { id: "m6", data: big },
      ],
      has_more: true,
      next_before: "m6",
    },
    { messages: [{ id: "m5", data: big }], has_more: true, next_before: "m5" },
  ]);
  const out = await stitchHistoryPages("conv-1", fetch, 100);
  expect(out.messages.map((m) => (m as { id: string }).id)).toEqual(["m9", "m8"]);
  expect(out.capped).toBe(true);
  // "m6" would strand m7 and m6 forever; the cursor is the oldest message actually served.
  expect(out.next_before).toBe("m8");
  expect(out.has_more).toBe(true);
});

test("running out of rescue time is not returned as an empty promise", async () => {
  // The deadline is checked between pages, so a budget already spent stops the read before a page.
  const { fetch } = scripted([{ messages: [{ id: "m9" }], has_more: true, next_before: null }]);
  const out = await stitchHistoryPages("conv-1", fetch, 100, null, Date.now() - 1);
  // More was claimed, but there is no cursor to continue from — the pair the web reads as a
  // complete transcript. The invariant belongs at the return, not in one branch.
  expect(out.messages).toHaveLength(0);
  expect(out.has_more).toBe(false);
  expect(out.next_before).toBeNull();
});
