import { describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { conversationDirName } from "../bff/src/conversations/deletions.ts";

/**
 * `docker/codex/app-server-entrypoint.sh` is the one place in Lettuce that erases a transcript, and
 * nothing it takes can be brought back. Conversation ids are reused, so a marker that outlived its
 * own removal names somebody else's conversation (issue #268): what is asserted here is which side
 * of that line each directory falls on, and that the server is started whatever was found.
 */
const SCRIPT = join(import.meta.dir, "..", "docker", "codex", "app-server-entrypoint.sh");
const ID = "local-conv-12";
const NAME = conversationDirName(ID);

/**
 * One start of the container, with `ID` deleted at 10:00 and `record` as its conversation.json.
 * `broken` names a tool that fails when the script calls it.
 */
function start(record: string | null, broken?: { tool: string; exit: number }) {
  const root = mkdtempSync(join(tmpdir(), "app-server-entrypoint-"));
  const queue = join(root, "purge-queue");
  const conversations = join(root, "local-backend", "conversations");
  const bystander = join(conversations, conversationDirName("local-conv-1"));
  const target = join(conversations, NAME);
  for (const dir of [queue, bystander, target]) mkdirSync(dir, { recursive: true });
  if (record !== null) writeFileSync(join(target, "conversation.json"), record);
  const marker = join(queue, `${NAME}.req`);
  writeFileSync(marker, "");
  const asked = new Date("2026-12-29T10:00:00.000Z");
  utimesSync(marker, asked, asked);
  const bin = join(root, "bin");
  mkdirSync(bin);
  if (broken) {
    writeFileSync(join(bin, broken.tool), `#!/bin/sh\nexit ${broken.exit}\n`, { mode: 0o755 });
  }
  const proc = Bun.spawnSync({
    cmd: ["sh", SCRIPT, "echo", "server started"],
    env: {
      ...process.env,
      PATH: `${bin}:${process.env.PATH}`,
      LETTA_PURGE_QUEUE: queue,
      LETTA_LOCAL_BACKEND_DIR: join(root, "local-backend"),
    },
  });
  expect(proc.exitCode).toBe(0);
  expect(proc.stdout.toString()).toContain("server started");
  // Never anybody else's, whatever was decided about this one.
  expect(existsSync(bystander)).toBe(true);
  return { kept: existsSync(target), queued: readdirSync(queue), log: proc.stdout.toString() };
}

const createdAt = (value: unknown) => `${JSON.stringify({ id: ID, created_at: value }, null, 2)}\n`;

describe("the app-server's start-up removal", () => {
  test("removes a conversation that existed when its deletion was requested", () => {
    const run = start(createdAt("2026-12-29T09:00:00.000Z"));
    expect(run.kept).toBe(false);
    expect(run.queued).toEqual([]);
  });

  test("keeps a newer conversation that reused the id, and drains the stale marker", () => {
    const run = start(createdAt("2026-12-29T11:00:00.000Z"));
    expect(run.kept).toBe(true);
    // Left queued, it would be judged again at every start, for no reason.
    expect(run.queued).toEqual([]);
    expect(run.log).toContain("kept conversation");
  });

  test("erases nothing when it cannot run the check, and tries again at the next start", () => {
    // A full disk, or a tool gone from the base image. What is erased here cannot be brought back,
    // so not knowing has to mean not yet.
    for (const broken of [
      { tool: "jq", exit: 127 },
      { tool: "jq", exit: 137 },
      { tool: "mktemp", exit: 1 },
      { tool: "touch", exit: 1 },
    ]) {
      const run = start(createdAt("2026-12-29T11:00:00.000Z"), broken);
      expect(run.kept).toBe(true);
      expect(run.queued).toEqual([`${NAME}.req`]);
      expect(run.log).toContain("could not tell");
    }
  });

  test("a creation time it cannot read does not stop a requested removal", () => {
    for (const record of [
      null,
      "",
      "{ not json",
      "{}",
      createdAt(null),
      createdAt("yesterday-ish"),
    ]) {
      const run = start(record);
      expect(run.kept).toBe(false);
      expect(run.queued).toEqual([]);
    }
  });
});
