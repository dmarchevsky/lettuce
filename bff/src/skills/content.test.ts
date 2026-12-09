/**
 * Reading one skill's `SKILL.md` — the guard, the cap, and what each scope's files are read through.
 *
 * The guard is proved against a virtual filesystem: paths are the app-server's absolute ones
 * (`/root/.letta/...`, `/work/...`), so a temp tree would put every resolved path outside the roots and the
 * guard would refuse its own test. The virtual fs resolves links the way the real one does — a prefix rewrite
 * — and records every read, so a refusal can be proved to have read *nothing*.
 *
 * The byte cap is proved against the real `hostSkillFs.readBounded` on a real file: that is the one part
 * whose behaviour is a filesystem's (a split multi-byte sequence at the boundary is not something a fake can
 * misrepresent honestly).
 */

import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  MAX_SKILL_FILE_BYTES,
  readSkillContent,
  type SkillContentDeps,
  SkillContentMissingError,
  type SkillContentQuery,
  SkillContentRefusedError,
} from "./content.ts";
import {
  BUNDLED_SKILLS_DIR,
  type DiscoveredSkill,
  type SkillFs,
  type SkillSource,
} from "./discovery.ts";
import { hostSkillFs } from "./fs.ts";

const base = mkdtempSync(join(tmpdir(), "skills-content-"));
afterAll(() => rmSync(base, { recursive: true, force: true }));

function entry(
  over: Partial<DiscoveredSkill> & { id: string; source: SkillSource },
): DiscoveredSkill {
  return {
    name: over.id,
    description: "d",
    path: `/root/.letta/skills/${over.id}/SKILL.md`,
    ...over,
  };
}

/** An in-memory skills filesystem: virtual paths, links as prefix rewrites, every read recorded. */
function virtualFs(
  files: Record<string, string>,
  opts: { links?: Record<string, string>; reads?: string[] } = {},
): SkillFs {
  const resolvePath = (path: string) => {
    for (const [from, to] of Object.entries(opts.links ?? {})) {
      if (path === from || path.startsWith(`${from}/`)) return `${to}${path.slice(from.length)}`;
    }
    return path;
  };
  const textAt = (path: string) => {
    opts.reads?.push(path);
    const text = files[path];
    if (text === undefined) throw new Error(`ENOENT: no such file, ${path}`);
    return text;
  };
  return {
    async list() {
      return null;
    },
    read: (path) => Promise.resolve(textAt(resolvePath(path))),
    realpath: (path) => {
      const real = resolvePath(path);
      if (!(real in files)) throw new Error(`ENOENT: no such file, ${real}`);
      return Promise.resolve(real);
    },
  };
}

const FILES = {
  "/root/.letta/skills/web-apps/SKILL.md":
    "---\nname: web-apps\ndescription: Serve apps\nlicense: MIT\n---\n# Serving\n\nRun it behind the tunnel.\n",
  "/work/shared-skills/linked/SKILL.md": "---\nname: linked\n---\nThe enabled one.\n",
  "/work/shared-skills/notes/notes.md": "Not a skill file.\n",
  "/root/.ssh/evil/SKILL.md": "---\nname: evil\n---\nSECRET BODY\n",
  [`${BUNDLED_SKILLS_DIR}/letta/acquiring/SKILL.md`]:
    "---\nname: acquiring\n---\n# Acquiring\n\nFind one.\n",
};

const LINKS = {
  // The ordinary shape: `skill_enable` linked a real directory under /work into the global root.
  "/root/.letta/skills/linked": "/work/shared-skills/linked",
  // The one that must not be read: a link planted out of every root the BFF may read.
  "/root/.letta/skills/evil": "/root/.ssh/evil",
};

const KNOWN = [
  entry({ id: "web-apps", source: "global", path: "/root/.letta/skills/web-apps/SKILL.md" }),
  entry({ id: "linked", source: "global", path: "/root/.letta/skills/linked/SKILL.md" }),
  entry({ id: "evil", source: "global", path: "/root/.letta/skills/evil/SKILL.md" }),
  entry({
    id: "acquiring",
    source: "bundled",
    path: `${BUNDLED_SKILLS_DIR}/letta/acquiring/SKILL.md`,
  }),
];

function depsWith(
  skills: DiscoveredSkill[],
  reads: string[],
  extraLinks: Record<string, string> = {},
): SkillContentDeps {
  const links = { ...LINKS, ...extraLinks };
  const upstream = virtualFs(FILES, { links, reads }); // no readBounded: like the protocol
  const host = hostBackedFs(FILES, links, reads);
  return {
    list: async () => ({ skills }),
    fsFor: (source) => (source === "bundled" ? upstream : host),
  };
}

/**
 * The host side, over the real `hostSkillFs` — the same file reads the container does — with identity
 * `realpath`, because the paths under test are the app-server's absolute ones and this tree is only where the
 * bytes live.
 */
function hostBackedFs(
  files: Record<string, string>,
  links: Record<string, string>,
  reads: string[],
): SkillFs {
  const dir = mkdtempSync(join(base, "host-"));
  const map = (path: string) => {
    for (const [from, to] of Object.entries(links)) {
      if (path === from || path.startsWith(`${from}/`)) return `${to}${path.slice(from.length)}`;
    }
    return path;
  };
  const disk = (virtual: string) => join(dir, virtual);
  for (const [virtual, content] of Object.entries(files)) {
    const file = disk(map(virtual));
    mkdirSync(join(file, ".."), { recursive: true });
    writeFileSync(file, content);
  }
  return {
    list: () => hostSkillFs.list(dir),
    read: (path) => {
      reads.push(path);
      return hostSkillFs.read(disk(path));
    },
    readBounded: (path, maxBytes) => {
      reads.push(path);
      return hostSkillFs.readBounded?.(disk(path), maxBytes) as Promise<{
        text: string;
        totalBytes: number;
      }>;
    },
    realpath: (path) => {
      const real = map(path);
      if (!(real in files)) throw new Error(`ENOENT: no such file, ${real}`);
      return Promise.resolve(real);
    },
  };
}

const query = (id: string, source: string) => ({ agentId: "agent-local-1", id, source });

test("the front matter arrives as ordered pairs and the body as the file's own text", async () => {
  const content = await readSkillContent(depsWith(KNOWN, []), query("web-apps", "global"));
  expect(content.frontmatter).toEqual([
    ["name", "web-apps"],
    ["description", "Serve apps"],
    ["license", "MIT"],
  ]);
  expect(content.body).toBe("# Serving\n\nRun it behind the tunnel.");
  expect(content.truncated).toBe(false);
  expect(content.totalBytes).toBe(
    Buffer.byteLength(FILES["/root/.letta/skills/web-apps/SKILL.md"], "utf8"),
  );
  expect(content.path).toBe("/root/.letta/skills/web-apps/SKILL.md");
});

test("an id discovery did not report is refused, and so are traversal and NUL spellings", async () => {
  const reads: string[] = [];
  const deps = depsWith(KNOWN, reads);

  // Not in the list at all, and an id whose source disagrees with the list's.
  await expect(readSkillContent(deps, query("nope", "global"))).rejects.toBeInstanceOf(
    SkillContentMissingError,
  );
  await expect(readSkillContent(deps, query("web-apps", "bundled"))).rejects.toBeInstanceOf(
    SkillContentMissingError,
  );
  // Spellings that try to become a path, and one that cannot even be a name — each named for what it is,
  // so removing the check that catches it changes the answer the test reads.
  const refusals: [string, string][] = [
    ["../../../etc/passwd", "cannot name a skill"],
    ["/etc/passwd", "cannot name a skill"],
    ["x/../../etc", "cannot name a skill"],
    ["web-apps\0", "null byte"],
    ["", "skill id is required"],
  ];
  for (const [bad, because] of refusals) {
    expect(await refusalMessage(deps, query(bad, "global"))).toContain(because);
  }
  // An agent id is guarded the same way: it is interpolated into a root, so a `../`-shaped one would widen
  // that root rather than narrow it.
  await expect(
    readSkillContent(deps, { agentId: "../../..", id: "web-apps", source: "global" }),
  ).rejects.toBeInstanceOf(SkillContentRefusedError);
  expect(await refusalMessage(deps, { agentId: "", id: "web-apps", source: "global" })).toContain(
    "agent id is required",
  );
  // A working directory is guarded the same way `SkillCatalog.list` guards it: it picks the project roots,
  // so a caller that came straight here must not get to widen them either.
  expect(
    await refusalMessage(deps, {
      agentId: "agent-local-1",
      id: "web-apps",
      source: "global",
      cwd: "/etc",
    }),
  ).toContain("inside /work");
  // A bogus source is refused before the list is even consulted.
  await expect(readSkillContent(deps, query("web-apps", "sideways"))).rejects.toBeInstanceOf(
    SkillContentRefusedError,
  );
  expect(reads).toEqual([]);
});

test("a path that is not a skill file in its own root is refused, whatever discovery reported", async () => {
  // The `id` is the client's, but the *path* comes out of discovery — and for the bundled and agent scopes
  // discovery is reading files this app did not write. So the lexical shape is checked on the answer, not
  // assumed from it, and each shape has its own reason to say.
  const bads: [string, string][] = [
    ["relative/x/SKILL.md", "not absolute"],
    ["/root/.letta/skills/a/../b/SKILL.md", "not in its normal form"],
    ["/root/.letta/skills/x/notes.md", "Only a SKILL.md"],
    ["/etc/x/SKILL.md", "is not inside the global skills root"],
    ["/root/.letta/skills/x/SKILL.MD\u0000", "null byte"],
  ];
  for (const [path, because] of bads) {
    const deps = depsWith([entry({ id: "doctored", source: "global", path })], []);
    expect(await refusalMessage(deps, query("doctored", "global"))).toContain(because);
  }
});

test("a SKILL.md that resolves to some other file is refused, not read through", async () => {
  // Inside a root is necessary but not sufficient: a link can point at anything, and what gets shown has to
  // be a skill file, not whatever the link happened to reach.
  const deps = depsWith(
    [entry({ id: "notes", source: "global", path: "/root/.letta/skills/notes/SKILL.md" })],
    [],
    { "/root/.letta/skills/notes/SKILL.md": "/work/shared-skills/notes/notes.md" },
  );
  expect(await refusalMessage(deps, query("notes", "global"))).toContain("is not a SKILL.md");
});

async function refusalMessage(deps: SkillContentDeps, q: SkillContentQuery): Promise<string> {
  try {
    await readSkillContent(deps, q);
  } catch (error) {
    if (!(error instanceof SkillContentRefusedError)) throw error;
    return error.message;
  }
  throw new Error("expected a refusal");
}

test("a link that leaves the skills roots is refused unread, and one that stays inside is read", async () => {
  const reads: string[] = [];
  const deps = depsWith(KNOWN, reads);

  await expect(readSkillContent(deps, query("evil", "global"))).rejects.toBeInstanceOf(
    SkillContentRefusedError,
  );
  // Refused without being read: the sentence names the escape, and the body never travelled.
  let message = "";
  try {
    await readSkillContent(deps, query("evil", "global"));
  } catch (error) {
    message = error instanceof Error ? error.message : "";
  }
  expect(message).toContain("resolves to /root/.ssh/evil");
  expect(message).not.toContain("SECRET BODY");
  expect(reads.some((path) => path.includes("evil"))).toBe(false);

  // The shape every `skill_enable`d skill is: a link into /work, which is a root the BFF may read.
  const linked = await readSkillContent(depsWith(KNOWN, reads), query("linked", "global"));
  expect(linked.body).toBe("The enabled one.");
});

test("a bundled body is read through the upstream fs, a host body through the host fs", async () => {
  const reads: string[] = [];
  const deps = depsWith(KNOWN, reads);

  const bundled = await readSkillContent(deps, query("acquiring", "bundled"));
  expect(bundled.body).toBe("# Acquiring\n\nFind one.");
  expect(bundled.source).toBe("bundled");

  const host = await readSkillContent(deps, query("web-apps", "global"));
  expect(host.body).toContain("Run it behind the tunnel.");
  // The host side went through the bounded read, the upstream side through the plain one.
  expect(reads).toEqual([
    `${BUNDLED_SKILLS_DIR}/letta/acquiring/SKILL.md`,
    "/root/.letta/skills/web-apps/SKILL.md",
  ]);
});

test("a body past 64 KiB is cut at a character boundary and reports what it showed", async () => {
  const dir = mkdtempSync(join(base, "big-"));
  const file = join(dir, "SKILL.md");

  writeFileSync(file, `---\nname: big\n---\n${"a".repeat(300_000)}`);
  const bounded = await hostSkillFs.readBounded?.(file, MAX_SKILL_FILE_BYTES);
  expect(bounded?.totalBytes).toBe(
    Buffer.byteLength(`---\nname: big\n---\n${"a".repeat(300_000)}`),
  );
  expect(Buffer.byteLength(bounded?.text ?? "", "utf8")).toBe(MAX_SKILL_FILE_BYTES);

  // A multi-byte sequence straddling the boundary is cut at the last whole character.
  const head = "x".repeat(MAX_SKILL_FILE_BYTES - 2);
  writeFileSync(file, `${head}${"é".repeat(50)}`);
  const split = await hostSkillFs.readBounded?.(file, MAX_SKILL_FILE_BYTES);
  expect(split?.text.endsWith("\uFFFD")).toBe(false);
  expect(split?.text.startsWith(head)).toBe(true);
  expect(split?.totalBytes).toBe(Buffer.byteLength(`${head}${"é".repeat(50)}`));

  // And through the reader: the whole file arrives uncut under the cap, cut above it.
  const files: Record<string, string> = {
    "/root/.letta/skills/big/SKILL.md": `---\nname: big\n---\n${"a".repeat(300_000)}`,
  };
  const deps: SkillContentDeps = {
    list: async () => ({
      skills: [entry({ id: "big", source: "global", path: "/root/.letta/skills/big/SKILL.md" })],
    }),
    fsFor: () => hostBackedFs(files, {}, []),
  };
  const content = await readSkillContent(deps, query("big", "global"));
  expect(content.truncated).toBe(true);
  expect(content.shownBytes).toBe(MAX_SKILL_FILE_BYTES);
  expect(content.totalBytes).toBeGreaterThan(300_000);
  expect(content.body.length).toBeLessThan(MAX_SKILL_FILE_BYTES);
});

test("a skill whose file is gone fails in words naming the path", async () => {
  const deps = depsWith(
    [entry({ id: "ghost", source: "global", path: "/root/.letta/skills/ghost/SKILL.md" })],
    [],
  );
  let message = "";
  try {
    await readSkillContent(deps, query("ghost", "global"));
    expect.unreachable("a file that is not there must not read");
  } catch (error) {
    expect(error).toBeInstanceOf(SkillContentMissingError);
    message = error instanceof Error ? error.message : "";
  }
  expect(message).toContain("/root/.letta/skills/ghost/SKILL.md");
  expect(message.toLowerCase()).toContain("could not read");
});
