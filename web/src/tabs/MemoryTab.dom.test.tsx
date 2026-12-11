/**
 * A memory row says a size, or it says nothing.
 *
 * The listing used to hand whatever it was given to `formatChars`, so an entry that
 * arrived without a `size` rendered "NaNk chars". Upstream always sends one today
 * (`letta-code src/websocket/listener/commands/memory.ts` sets it from `statSync` or
 * `body.length`), so this is a guard on a frame the client reads untyped — and the
 * test is what keeps the guard honest: the row is rendered from a listing, and the
 * only shapes allowed are "a number" and "not there".
 */
import { expect, test } from "bun:test";
import type { SessionApi } from "../state/use-session.ts";
import { mount, settle } from "../test/harness.tsx";
import { MemoryTab } from "./MemoryTab.tsx";

function sessionWith(entries: Record<string, unknown>[]): SessionApi {
  return {
    ready: true,
    request: async () => ({ entries, success: true, memfs_enabled: true }),
    onFrame: () => () => {},
  } as unknown as SessionApi;
}

test("a row whose entry carries no size shows no size", async () => {
  const handle = await mount(
    <MemoryTab
      session={sessionWith([
        {
          relative_path: "notes.md",
          is_system: false,
          description: null,
          content: "x".repeat(343),
          size: 343,
        },
        { relative_path: "unlisted.md", is_system: false, description: null, content: "" },
      ])}
      agentId="agent-01"
    />,
  );
  await settle();

  const sizes = handle.all(".memory-size");
  expect(sizes.length).toBe(1);
  expect(sizes[0]?.textContent).toContain("343 chars");
  // The whole pane, because the old failure was a number-shaped nothing anywhere a
  // listing was rendered: tree, match list, or the row's own line.
  expect(handle.el.textContent).not.toContain("NaN");
});
