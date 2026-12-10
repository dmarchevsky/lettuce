/**
 * A name inside a tag keeps the spelling its owner gave it.
 *
 * `.tag::first-letter` capitalises, which is what a status word wants (`current`,
 * `connected`) and what a name does not: the history sheet used to read "Main" and
 * "Trip/itinerary" for branches git spells `main` and `trip/itinerary`. `.tag.type`
 * is the opt-out, so the claim this test holds is the class contract — every tag that
 * carries a name carries `type`, and the one that carries a status word does not.
 * A future refactor that drops `type` repaints the branch name, and this fails.
 */
import { afterEach, expect, test } from "bun:test";
import { mount, settle } from "../test/harness.tsx";
import { GitHistorySheet } from "./GitHistorySheet.tsx";

const LOG = {
  repo: true,
  root: "/work/agent-01",
  branch: "main",
  commits: [
    {
      sha: "a1a1a1a1",
      shortSha: "a1a1a1a",
      author: "Assistant",
      date: "2026-12-01T09:00:00+00:00",
      refs: ["main", "HEAD"],
      isCurrent: true,
      subject: "Add a market stop to each day",
    },
    {
      sha: "c3c3c3c3",
      shortSha: "c3c3c3c",
      author: "You",
      date: "2026-11-30T09:00:00+00:00",
      refs: ["trip/itinerary"],
      isCurrent: false,
      subject: "Start the trip notes",
    },
  ],
  hasMore: false,
  skip: 0,
  limit: 50,
};

const realFetch = globalThis.fetch;

function stubLog() {
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.startsWith("/api/git/log"))
      return { ok: true, status: 200, json: async () => LOG } as Response;
    return { ok: true, status: 200, json: async () => ({}) } as Response;
  }) as typeof fetch;
}

afterEach(() => {
  globalThis.fetch = realFetch;
});

test("a branch name in a tag keeps its own spelling", async () => {
  stubLog();
  const handle = await mount(<GitHistorySheet cwd="/work/agent-01" onClose={() => {}} />);
  await settle();

  // The repo line's branch, and every ref: a name, so each carries the opt-out.
  const repoTag = handle.find(".git-repo-line .tag");
  expect(repoTag?.textContent).toBe("main");
  expect(repoTag?.classList.contains("type")).toBe(true);

  const refs = handle.all(".git-commit .tag.type");
  expect(refs.map((el) => el.textContent?.trim())).toContain("trip/itinerary");
  expect(refs.map((el) => el.textContent?.trim())).toContain("main");

  // `current` is a status word, and it keeps the capitalisation the tag gives it.
  const status = handle.all(".git-commit .tag").find((el) => el.textContent === "current");
  expect(status).not.toBeNull();
  expect(status?.classList.contains("type")).toBe(false);
});
