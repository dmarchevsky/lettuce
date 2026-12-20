/**
 * The vanished-platform-dep preflight (r125) must see a real install complete
 * and a missing dep missing. The plant-and-restore proof of the full heal loop
 * (hide bff/node_modules/sharp → the stage force-installs it back) was run by
 * hand at implementation; this pins the detector's verdicts.
 */
import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findMissingDeps } from "../scripts/check-deps.ts";

const ROOT = new URL("..", import.meta.url).pathname;

test("the real workspace tree reports no missing dependencies", () => {
  expect(findMissingDeps(ROOT)).toEqual([]);
});

test("a declared dependency that is not installed is reported", () => {
  const dir = mkdtempSync(join(tmpdir(), "deps-"));
  mkdirSync(join(dir, "bff"), { recursive: true });
  writeFileSync(
    join(dir, "bff", "package.json"),
    JSON.stringify({ name: "bff", dependencies: { "nope-not-here-xyz": "^1.0.0" } }),
  );
  expect(findMissingDeps(dir)).toEqual([{ pkg: "bff", dep: "nope-not-here-xyz" }]);
});

test("a checkout without the workspaces is checked vacuously-clean, not crashed", () => {
  const dir = mkdtempSync(join(tmpdir(), "deps-"));
  expect(findMissingDeps(dir)).toEqual([]);
});
