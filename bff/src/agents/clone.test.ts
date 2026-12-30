import { beforeEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Hono } from "hono";
import type { RouteEnv } from "../route-env.ts";
import { AgentAutoArchiveStore } from "./auto-archive.ts";
import { type CloneDeps, registerAgentCloneRoutes } from "./clone.ts";
import { AgentStepLimitStore } from "./step-limit.ts";
import { AgentToolAccessStore, DEFAULT_TOOL_ACCESS } from "./tool-access.ts";

const SOURCE = "agent-source";
const CLONE = "agent-clone";
const RESTRICTED = { codex: false, claude: true, google: "read", pi: true } as const;
const REFLECTION = { trigger: "off", step_count: 25, merge: "auto", merge_instructions: "" };
const COMPLETE = { id: CLONE, notCopied: [], notExecutable: [], sameReflection: true };
const hash = (text: string) => `sha256:${createHash("sha256").update(text).digest("base64url")}`;

type Sent = Record<string, unknown> & { type: string };

let root: string;
let sent: Sent[];
let source: Record<string, unknown>;
let deps: CloneDeps;
let copies: ReturnType<typeof registerAgentCloneRoutes>;
let applied: number;
/** Return an answer to override the fake app-server's own. */
let intercept: (command: Sent) => Record<string, unknown> | undefined;

const repo = (id: string) => join(root, "memfs", id, "memory");
function put(id: string, path: string, content: string | Uint8Array): void {
  const file = join(repo(id), path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, content);
}
function tree(id: string): string[] {
  return (readdirSync(repo(id), { recursive: true, withFileTypes: true }) as never[])
    .filter((entry: { isFile(): boolean }) => entry.isFile())
    .map((entry: { parentPath: string; name: string }) =>
      join(entry.parentPath, entry.name).slice(repo(id).length + 1),
    )
    .sort();
}
/** Commit the whole working tree, as every memory write does. `-f`: a test may track an ignored file. */
function commit(id: string, ...addFlags: string[]): void {
  const git = (...args: string[]) => {
    const result = Bun.spawnSync({
      cmd: ["git", "-c", "user.name=t", "-c", "user.email=t@example.com", ...args],
      cwd: repo(id),
      env: { PATH: process.env.PATH ?? "", HOME: root, GIT_CONFIG_NOSYSTEM: "1" },
    });
    if (result.exitCode !== 0) throw new Error(result.stderr.toString());
  };
  if (!existsSync(join(repo(id), ".git"))) git("init", "-q");
  git("add", "-A", ...addFlags);
  git("commit", "-qm", "memory", "--allow-empty");
}
function trackPrompt(entry: Record<string, unknown>): void {
  writeFileSync(
    join(root, "settings.json"),
    JSON.stringify({ agents: [{ agentId: SOURCE, baseUrl: "local:x", ...entry }] }),
  );
}

/** An app-server that keeps memory on disk the way the real one does. */
async function appServer(command: Sent): Promise<Record<string, unknown>> {
  sent.push(command);
  const custom = intercept(command);
  if (custom) return custom;
  const path = String(command.path ?? "");
  switch (command.type) {
    case "agent_retrieve":
      return command.agent_id === SOURCE
        ? { success: true, agent: source }
        : { success: false, agent: null };
    case "create_agent":
      put(CLONE, "MEMORY.md", "# Blank\n");
      put(CLONE, "persona.md", "---\nname: Persona\ndescription: blank\n---\nblank\n");
      put(CLONE, "human.md", "---\nname: Human\ndescription: blank\n---\nblank\n");
      commit(CLONE);
      return { success: true, agent_id: CLONE, name: "Blank" };
    case "write_memory_file":
      put(String(command.agent_id), path, Buffer.from(String(command.content), "base64"));
      return { success: true, committed: true };
    case "delete_memory_file":
      rmSync(join(repo(String(command.agent_id)), path));
      return { success: true, committed: true };
    case "get_reflection_settings": {
      const { agent_id, conversation_id } = command.runtime as Record<string, string>;
      // The real one never answers without a conversation.
      if (!conversation_id) throw new Error("Timed out");
      return { success: true, reflection_settings: { ...REFLECTION, agent_id } };
    }
    default:
      return { success: true };
  }
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "clone-"));
  sent = [];
  applied = 0;
  intercept = () => undefined;
  source = {
    id: SOURCE,
    name: "Marvin",
    description: "The gloomy one",
    model: "llama/gemma",
    system: "managed prompt",
    compaction_settings: { mode: "all", clip_chars: 5 },
    model_settings: { context_window_limit: 32_000, reasoning_effort: "low" },
  };
  put(SOURCE, "MEMORY.md", "# Index\n");
  put(SOURCE, "persona.md", "---\nname: persona\ndescription: who I am\n---\n\nI am Marvin.\n");
  put(SOURCE, "reference/MEMORY.md", "# Reference\n");
  put(SOURCE, "reference/trips.md", "---\nname: trips\ndescription: trips\n---\nLisbon\n");
  put(SOURCE, "skills/pdf/SKILL.md", "---\nname: pdf\ndescription: pdf\n---\nRun it.\n");
  put(SOURCE, "skills/pdf/run.sh", "#!/bin/sh\necho hi\n");
  put(SOURCE, "profile.png", Uint8Array.from([0x89, 0x50, 0x00, 0xff]));
  put(SOURCE, ".memfs.config.json", '{"version":1}');
  commit(SOURCE);
  trackPrompt({ systemPromptPreset: "default", systemPromptHash: hash("managed prompt") });
  const fail = (error: unknown) => {
    throw error;
  };
  deps = {
    request: (command) => appServer(command),
    isReady: () => true,
    memfsRoot: join(root, "memfs"),
    settingsFile: join(root, "settings.json"),
    toolAccess: new AgentToolAccessStore(join(root, "access.json"), fail),
    stepLimits: new AgentStepLimitStore(join(root, "steps.json"), fail),
    autoArchive: new AgentAutoArchiveStore(join(root, "archive.json"), fail),
    applyToolAccess: async () => {
      applied += 1;
    },
    log: () => {},
  };
});

function post(body: unknown, env?: Record<string, unknown>): Promise<Response> {
  const app = new Hono<RouteEnv>();
  copies = registerAgentCloneRoutes(app, deps);
  return Promise.resolve(
    app.request(
      "/api/agents/clone",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      },
      env,
    ),
  );
}
const clone = (extra: Record<string, unknown> = {}) =>
  post({ source: SOURCE, name: " Marvin 2 ", ...extra });
const types = () => sent.map((command) => command.type);
const update = () => sent.find((command) => command.type === "agent_update")?.body as Sent;

describe("copying an agent", () => {
  test("the copy's memory is the source's, byte for byte, and nothing else", async () => {
    const before = tree(SOURCE);
    const response = await clone();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(COMPLETE);

    const expected = before.filter((path) => !path.startsWith(".git/") && path[0] !== ".");
    expect(tree(CLONE).filter((path) => !path.startsWith(".git/"))).toEqual(expected);
    expect(expected).toContain("skills/pdf/run.sh");
    for (const path of expected) {
      expect(readFileSync(join(repo(CLONE), path))).toEqual(readFileSync(join(repo(SOURCE), path)));
    }
  });

  test("only the new agent is ever written to", async () => {
    await clone();
    const targets = sent
      .filter(
        (command) =>
          !["agent_retrieve", "create_agent", "get_reflection_settings"].includes(command.type),
      )
      .map((command) => command.agent_id);
    expect(targets.length).toBeGreaterThan(5);
    expect(new Set(targets)).toEqual(new Set([CLONE]));
  });

  test("each index is written before the files in its folder", async () => {
    await clone();
    const written = sent.filter((c) => c.type === "write_memory_file").map((c) => c.path);
    expect(written.slice(0, 2)).toEqual(["MEMORY.md", "reference/MEMORY.md"]);
  });

  test("a link is named, not followed", async () => {
    writeFileSync(join(root, "outside.md"), "somebody else's");
    symlinkSync(join(root, "outside.md"), join(repo(SOURCE), "linked.md"));
    commit(SOURCE);
    expect(await (await clone()).json()).toEqual({ ...COMPLETE, notCopied: ["linked.md"] });
    expect(existsSync(join(repo(CLONE), "linked.md"))).toBe(false);
  });

  test("what is copied is the last commit, not an edit nobody committed yet", async () => {
    put(SOURCE, "persona.md", "---\nname: persona\ndescription: half\n---\nhalf an ed");
    put(SOURCE, "draft.md", "not frontmatter yet");
    rmSync(join(repo(SOURCE), "reference/trips.md"));
    expect((await clone()).status).toBe(200);
    expect(readFileSync(join(repo(CLONE), "persona.md"), "utf8")).toContain("I am Marvin.");
    expect(tree(CLONE)).toContain("reference/trips.md");
    expect(tree(CLONE)).not.toContain("draft.md");
  });

  test("files git ignores are not memory, and one tracked anyway goes before the rule", async () => {
    put(SOURCE, "skills/pdf/kept.log", "tracked\n");
    commit(SOURCE);
    put(SOURCE, "skills/pdf/.gitignore", "__pycache__/\n*.log\n");
    put(SOURCE, "skills/pdf/__pycache__/x.pyc", "junk");
    commit(SOURCE);
    expect((await clone()).status).toBe(200);
    const written = sent.filter((c) => c.type === "write_memory_file").map((c) => c.path);
    expect(written).not.toContain("skills/pdf/__pycache__/x.pyc");
    expect(written).toContain("skills/pdf/kept.log");
    expect(written.at(-1)).toBe("skills/pdf/.gitignore");
  });

  test("a script that loses its executable bit is named", async () => {
    chmodSync(join(repo(SOURCE), "skills/pdf/run.sh"), 0o755);
    commit(SOURCE);
    expect(await (await clone()).json()).toEqual({
      ...COMPLETE,
      notExecutable: ["skills/pdf/run.sh"],
    });
  });

  test("the name, description, compaction and model carry over; a picked model wins", async () => {
    await clone();
    expect(sent[1]).toMatchObject({ personality: "blank", model: "llama/gemma" });
    expect(update()).toEqual({
      name: "Marvin 2",
      description: "The gloomy one",
      compaction_settings: { mode: "all", clip_chars: 5 },
      model_settings: { context_window_limit: 32_000, reasoning_effort: "low" },
    } as never);
    sent = [];
    await clone({ model: "llama/beta" });
    expect(sent[1]).toMatchObject({ model: "llama/beta" });
  });

  test("context window and thinking level belong to the model, so another model gets its own", async () => {
    await clone({ model: "llama/beta" });
    expect(update()).not.toHaveProperty("model_settings");
    sent = [];
    await clone({ model: "llama/gemma" });
    expect(update()).toHaveProperty("model_settings");
  });

  test("a running copy is reported, so a redeploy can wait for it", async () => {
    let during: unknown;
    intercept = (command) => {
      if (command.type === "agent_update") during = copies.active();
      return undefined;
    };
    await clone();
    expect(during).toEqual([{ agent_id: SOURCE, conversation_id: "copy" }]);
    expect(copies.active()).toEqual([]);
    await post({ source: "agent-gone", name: "x" });
    expect(copies.active()).toEqual([]);
  });

  test("the request is kept open, since one commit per file outlasts the idle limit", async () => {
    let kept = 0;
    const keepOpen = () => {
      kept += 1;
    };
    await post({ source: SOURCE, name: "x" }, { keepOpen });
    expect(kept).toBe(1);
  });
});

describe("the copy's per-agent settings", () => {
  test("restricted tool access is stored and live before anything else is sent", async () => {
    deps.toolAccess.set(SOURCE, RESTRICTED);
    let sentWhenApplied: string[] = [];
    deps.applyToolAccess = async () => {
      expect(deps.toolAccess.get(CLONE)).toEqual(RESTRICTED);
      sentWhenApplied = types();
    };
    await clone();
    expect(sentWhenApplied).toEqual(["agent_retrieve", "create_agent"]);
    expect(deps.toolAccess.get(CLONE)).toEqual(RESTRICTED);
  });

  test("default access needs no mod reload", async () => {
    await clone();
    expect(applied).toBe(0);
  });

  test("the model call limit and auto-archive rule carry over", async () => {
    deps.stepLimits.set(SOURCE, 12);
    deps.autoArchive.set(SOURCE, { days: 10, keepOpen: null });
    await clone();
    expect(deps.stepLimits.get(CLONE)).toBe(12);
    expect(deps.autoArchive.get(CLONE)).toEqual({ days: 10 });
  });
});

describe("reflection settings", () => {
  test("ones that differ are reported and never written: a write moves every agent's default", async () => {
    intercept = (command) =>
      command.type === "get_reflection_settings" &&
      (command.runtime as { agent_id: string }).agent_id === CLONE
        ? { success: true, reflection_settings: { ...REFLECTION, trigger: "step-count" } }
        : undefined;
    expect(await (await clone()).json()).toEqual({ ...COMPLETE, sameReflection: false });
    expect(types()).not.toContain("set_reflection_settings");
  });

  test("ones that cannot be read do not undo a finished copy", async () => {
    intercept = (command) =>
      command.type === "get_reflection_settings" ? { success: false } : undefined;
    expect(await (await clone()).json()).toEqual({ ...COMPLETE, sameReflection: false });
    expect(types()).not.toContain("agent_delete");
  });
});

describe("the system prompt", () => {
  test("a managed one is left to letta-code", async () => {
    await clone();
    expect(update()).not.toHaveProperty("system");
  });

  test("one marked custom is copied", async () => {
    trackPrompt({ systemPromptPreset: "custom" });
    await clone();
    expect(update().system).toBe("managed prompt");
  });

  test("one edited since letta-code last wrote it is copied", async () => {
    source.system = "my own words";
    await clone();
    expect(update().system).toBe("my own words");
  });

  test("one recorded without a hash may have been edited, so it is copied", async () => {
    trackPrompt({ systemPromptPreset: "default" });
    await clone();
    expect(update().system).toBe("managed prompt");
  });
});

describe("a copy that cannot be finished", () => {
  test("a failed write removes the new agent, clears its settings and says why", async () => {
    deps.toolAccess.set(SOURCE, RESTRICTED);
    deps.stepLimits.set(SOURCE, 12);
    const before = tree(SOURCE);
    intercept = (command) =>
      command.path === "persona.md" ? { success: false, error: "hook\n  said no" } : undefined;
    const response = await clone();
    expect(response.status).toBe(502);
    expect(await response.text()).toBe(
      "Could not copy Marvin: writing persona.md failed: hook said no. " +
        `The unfinished agent was removed; memory already copied stays on disk (${CLONE}).`,
    );
    expect(sent.at(-1)).toMatchObject({ type: "agent_delete", agent_id: CLONE });
    expect(deps.toolAccess.get(CLONE)).toEqual(DEFAULT_TOOL_ACCESS);
    expect(deps.stepLimits.get(CLONE)).toBeNull();
    expect(deps.toolAccess.get(SOURCE)).toEqual(RESTRICTED);
    expect(tree(SOURCE)).toEqual(before);
  });

  test("tool access that could not be made live stops the copy", async () => {
    deps.toolAccess.set(SOURCE, RESTRICTED);
    deps.applyToolAccess = async () => {
      throw new Error("mods not written");
    };
    expect(await (await clone()).text()).toContain("mods not written");
    expect(types()).toEqual(["agent_retrieve", "create_agent", "agent_delete"]);
  });

  test("a leftover is named, and keeps the source's restrictions", async () => {
    deps.toolAccess.set(SOURCE, RESTRICTED);
    intercept = (command) =>
      ["write_memory_file", "agent_delete"].includes(command.type)
        ? { success: false, error: "disk full" }
        : undefined;
    expect(await (await clone()).text()).toContain(`left behind (${CLONE})`);
    expect(deps.toolAccess.get(CLONE)).toEqual(RESTRICTED);
  });

  test("an id equal to the source's is refused with nothing written or deleted", async () => {
    intercept = (command) =>
      command.type === "create_agent" ? { success: true, agent_id: SOURCE } : undefined;
    expect((await clone()).status).toBe(502);
    expect(types()).toEqual(["agent_retrieve", "create_agent"]);
  });

  test("nothing written yet means nothing left on disk to mention", async () => {
    intercept = (command) =>
      command.type === "agent_update" ? { success: false, error: "no" } : undefined;
    expect(await (await clone()).text()).toEndWith("The unfinished agent was removed.");
  });

  test("a create that is never answered says an empty agent may still turn up", async () => {
    deps.request = async (command) => {
      if (command.type === "create_agent") throw new Error("Timed out");
      return appServer(command);
    };
    const response = await clone();
    expect(response.status).toBe(502);
    expect(await response.text()).toBe(
      "Could not copy Marvin: Timed out. An empty agent may still appear; delete it if it does.",
    );
  });

  test("a file or a memory too large for the shared connection is refused by name", async () => {
    const megabytes = (n: number) => new Uint8Array(n * 1024 * 1024);
    put(SOURCE, "skills/pdf/model.bin", megabytes(26));
    commit(SOURCE);
    const one = await clone();
    expect(one.status).toBe(409);
    expect(await one.text()).toContain("skills/pdf/model.bin is 26 MB");
    for (const name of ["model.bin", "b.bin", "c.bin"]) {
      put(SOURCE, `skills/pdf/${name}`, megabytes(17));
    }
    commit(SOURCE);
    expect(await (await clone()).text()).toContain("52 MB");
    expect(types()).not.toContain("create_agent");
  });

  test("memory a new agent could not hold is refused by name, with nothing created", async () => {
    const refusal = async () => {
      const response = await clone();
      expect(response.status).toBe(409);
      return response.text();
    };
    const rewrite = (path: string, content: string) => {
      put(SOURCE, path, content);
      commit(SOURCE);
    };
    rewrite("big.md", `---\nname: big\ndescription: big\n---\n${"x".repeat(20_001)}`);
    expect(await refusal()).toContain("big.md: 20036 characters exceeds 20000");
    rewrite("big.md", "no frontmatter");
    expect(await refusal()).toContain("big.md: missing frontmatter");
    rmSync(join(repo(SOURCE), "big.md"));
    rewrite("loose/note.md", "---\nname: n\ndescription: n\n---\n");
    expect(await refusal()).toContain("missing required index loose/MEMORY.md");
    expect(types()).not.toContain("create_agent");
  });

  test("an agent on the older system/ layout is refused, with nothing created", async () => {
    rmSync(repo(SOURCE), { recursive: true });
    put(SOURCE, "system/persona.md", "---\ndescription: me\n---\nMarvin, old style\n");
    commit(SOURCE);
    const response = await clone();
    expect(response.status).toBe(409);
    expect(await response.text()).toContain("older memory layout");
    expect(types()).toEqual(["agent_retrieve"]);
  });

  test("no such agent, no memory, a bad body and no app-server are told apart", async () => {
    expect((await post({ source: "agent-gone", name: "x" })).status).toBe(404);
    expect((await post({ source: SOURCE, name: "  " })).status).toBe(400);
    expect((await post({ source: "../x", name: "x" })).status).toBe(400);
    rmSync(repo(SOURCE), { recursive: true });
    expect((await clone()).status).toBe(409);
    deps.isReady = () => false;
    expect((await clone()).status).toBe(503);
    expect(types()).not.toContain("create_agent");
  });
});
