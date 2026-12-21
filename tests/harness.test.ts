/**
 * The dev harness's own deciding logic, offline.
 *
 * Two pieces here failed in the wild and neither was visible from the script that
 * used it: a `--section` filter that mistook its own value for the origin would run
 * the whole suite anyway, and a cookie-jar line that merged name and value made
 * `curl -b` authenticate as nobody while the script that wrote it printed a cheerful
 * "signed in". Both are pure, so both are pinned here rather than discovered again
 * against a running stack.
 */
import { describe, expect, test } from "bun:test";
import { dirname, join, resolve } from "node:path";
import {
  cookieJarLine,
  headlessRenderArgs,
  judgeServedBuild,
  judgeServedVersion,
  mockupShell,
  mockupStylesHref,
  parseArgs,
} from "../scripts/harness.ts";

describe("judgeServedBuild", () => {
  const SHA = "a921f630";

  test("the same commit on a different tag is the same build", () => {
    // A worktree's VERSION carries whatever tag its branch started from, so the tag
    // is no fact about the code and only the sha is.
    expect(judgeServedBuild(`v9.9.9-letta_0.99.99+${SHA}`, SHA).ok).toBe(true);
  });

  test("a dirty stamp is the right commit and gets said out loud", () => {
    const verdict = judgeServedBuild(`v0.46.1-letta_0.34.63+${SHA}-dirty`, SHA);
    expect(verdict.ok).toBe(true);
    expect(verdict.dirty).toBe(true);
  });

  test("a different commit is refused with both sides named", () => {
    const verdict = judgeServedBuild("v0.46.1-letta_0.34.63+e75909d5", SHA);
    expect(verdict.ok).toBe(false);
    expect(verdict.why).toContain("e75909d5");
    expect(verdict.why).toContain(SHA);
  });

  test("an unstamped image cannot be held to a commit", () => {
    expect(judgeServedBuild("v0.46.1-letta_0.34.63+unknown", SHA).ok).toBe(false);
  });

  test("a truncated sha is not a match, however close", () => {
    // Eight hex or nothing: a seven-char prefix would otherwise pass as "a build
    // that names no commit" and get accepted by a sloppier comparison.
    expect(judgeServedBuild("v0.46.1-letta_0.34.63+a921f63", SHA).ok).toBe(false);
  });

  test("a dev build names no commit", () => {
    expect(judgeServedBuild("v0.46.1-letta_0.34.63+dev", SHA).ok).toBe(false);
  });

  test("the text of a failed request is not a version", () => {
    expect(judgeServedBuild("HTTP 500", SHA).ok).toBe(false);
    expect(judgeServedBuild("", SHA).ok).toBe(false);
  });

  test("a checkout that resolves no commit cannot prove anything", () => {
    expect(judgeServedBuild(`v0.46.1-letta_0.34.63+${SHA}`, null).ok).toBe(false);
  });
});

describe("judgeServedVersion", () => {
  // The release gate's question — tag AND commit — mirroring the seven cases above,
  // because the two judges must not drift into meaning "this build" differently.
  const TAG = "v0.48.0-letta_0.34.67";
  const EXPECTED = `${TAG}+a921f630`;

  test("the whole release string matches", () => {
    expect(judgeServedVersion(EXPECTED, EXPECTED)).toEqual({
      ok: true,
      unstamped: false,
      why: `both at ${EXPECTED}`,
    });
  });

  test("a different commit on the right tag is refused with both sides named", () => {
    const verdict = judgeServedVersion(`${TAG}+e75909d5`, EXPECTED);
    expect(verdict.ok).toBe(false);
    expect(verdict.why).toContain("e75909d5");
    expect(verdict.why).toContain(EXPECTED);
  });

  test("the right commit on the wrong tag is refused — this is the tag's gate", () => {
    // The dev judge deliberately ignores the tag; the release gate is the one place
    // a wrong tag must not read as a match.
    const verdict = judgeServedVersion("v9.9.9-letta_0.99.99+a921f630", EXPECTED);
    expect(verdict.ok).toBe(false);
    expect(verdict.why).toContain("v9.9.9");
  });

  test("+unknown is on the tag but is only believed when the caller allows it", () => {
    expect(judgeServedVersion(`${TAG}+unknown`, EXPECTED).ok).toBe(false);
    const allowed = judgeServedVersion(`${TAG}+unknown`, EXPECTED, true);
    expect(allowed.ok).toBe(true);
    expect(allowed.unstamped).toBe(true);
    expect(allowed.why).toContain(TAG);
  });

  test("a dirty tree on the right release still counts, unstamped too", () => {
    expect(judgeServedVersion(`${EXPECTED}-dirty`, EXPECTED).ok).toBe(true);
    expect(judgeServedVersion(`${TAG}+unknown-dirty`, EXPECTED, true).ok).toBe(true);
  });

  test("the text of a failed request is not a version", () => {
    expect(judgeServedVersion("HTTP 404", EXPECTED).ok).toBe(false);
    expect(judgeServedVersion("", EXPECTED).ok).toBe(false);
    expect(judgeServedVersion("HTTP 404", EXPECTED, true).ok).toBe(false);
  });
});

describe("parseArgs", () => {
  test("the bare argument is the origin, as it always was", () => {
    const args = parseArgs(["http://127.0.0.1:9999"]);
    expect(args.origin).toBe("http://127.0.0.1:9999");
    expect(args.positional).toBe("http://127.0.0.1:9999");
  });

  test("nothing given falls back to the dev port", () => {
    expect(parseArgs([]).origin).toBe("http://127.0.0.1:8090");
  });

  test("a flag's value is never mistaken for the origin", () => {
    const args = parseArgs(["--section", "phone"]);
    expect(args.sections).toEqual(["phone"]);
    expect(args.origin).toBe("http://127.0.0.1:8090");
    expect(args.positional).toBe("");
  });

  test("--section takes a comma list, lowercased for whole-title matching", () => {
    const args = parseArgs(["--section", "Phone, Settings deep"]);
    expect(args.sections).toEqual(["phone", "settings deep"]);
  });

  test("an origin before the flags still wins", () => {
    const args = parseArgs(["http://localhost:8091", "--section", "memory"]);
    expect(args.origin).toBe("http://localhost:8091");
    expect(args.sections).toEqual(["memory"]);
  });

  test("the positional caller decides what it means (screenshots: an output dir)", () => {
    expect(parseArgs(["/tmp/shots", "--shot", "chat"], "").positional).toBe("/tmp/shots");
  });

  test("--fixture keeps its path verbatim and never becomes the positional", () => {
    // `--section` and `--shot` lowercase their value for whole-title matching; a path
    // is case-bearing, and a fixture that lands in `positional` becomes an output
    // directory (or a shot name) instead of data.
    const args = parseArgs(["--fixture", "/tmp/Fixtures/Memory Tree.json"]);
    expect(args.fixture).toBe("/tmp/Fixtures/Memory Tree.json");
    expect(args.positional).toBe("");
    expect(args.origin).toBe("http://127.0.0.1:8090");
  });

  test("--fixture rides alongside a real positional and an origin", () => {
    const args = parseArgs(["/tmp/shots", "--fixture", "/tmp/Big-Tree.json", "--shot", "memory"]);
    expect(args.positional).toBe("/tmp/shots");
    expect(args.fixture).toBe("/tmp/Big-Tree.json");
    expect(args.shots).toEqual(["memory"]);
  });

  test("--allow-stale-build is the escape hatch, and the env sets it too", () => {
    expect(parseArgs([]).staleBuild).toBe(false);
    expect(parseArgs(["--allow-stale-build"]).staleBuild).toBe(true);
  });

  // The DEV_FLOW_PORT refusal exits the process, so these run in a child.
  const harnessPath = join(import.meta.dir, "..", "scripts", "harness.ts");
  const spawnParse = (argv: string[], fallback: string | null, env: Record<string, string>) =>
    Bun.spawnSync({
      cmd: [
        "bun",
        "-e",
        `const { parseArgs } = await import(${JSON.stringify(`file://${harnessPath}`)});` +
          `const a = parseArgs(${JSON.stringify(argv)}${fallback === null ? "" : `, ${JSON.stringify(fallback)}`});` +
          `console.log("origin=" + a.origin);`,
      ],
      env: { ...process.env, ...env },
    });

  test("a per-flow run without an origin is refused by name, not quietly measured at 8090", () => {
    // The r95 shape: a plan run step (or a hand run) that forgets the instance URL
    // measures the operator's stack and takes its stale-build refusal.
    const r = spawnParse([], null, { DEV_FLOW_PORT: "8091" });
    expect(r.exitCode).toBe(1);
    const err = r.stderr.toString();
    expect(err).toContain("per-flow");
    expect(err).toContain("http://127.0.0.1:8091");
    expect(r.stdout.toString()).toBe("");
  });

  test("a per-flow run that names its own origin is not touched", () => {
    const r = spawnParse(["http://127.0.0.1:8092"], null, { DEV_FLOW_PORT: "8091" });
    expect(r.exitCode).toBe(0);
    expect(r.stdout.toString()).toContain("origin=http://127.0.0.1:8092");
  });

  test("the guard belongs to the default fallback — screenshots pass their own and stays free", () => {
    const r = spawnParse([], "", { DEV_FLOW_PORT: "8091" });
    expect(r.exitCode).toBe(0);
  });

  test("without DEV_FLOW_PORT the machine-stack fallback still works", () => {
    const r = spawnParse([], null, { DEV_FLOW_PORT: "" });
    expect(r.exitCode).toBe(0);
    expect(r.stdout.toString()).toContain("origin=http://127.0.0.1:8090");
  });
});

describe("mockupShell", () => {
  const parts = {
    markup: '<div class="pane"><h2>Memory</h2></div>',
    stylesHref: "../../web/src/styles.css",
    source: "http://127.0.0.1:8090/",
    width: 1280,
    height: 800,
  };

  test("the shell says where the markup came from and keeps it verbatim", () => {
    const doc = mockupShell({
      ...parts,
      htmlClass: "theme-dark",
      bodyClass: "pane-open",
      title: "mem",
    });
    expect(doc.startsWith("<!doctype html>")).toBe(true);
    expect(doc).toContain("captured from http://127.0.0.1:8090/ at 1280x800");
    expect(doc).toContain('<html lang="en" class="theme-dark">');
    expect(doc).toContain('<body class="pane-open">');
    expect(doc).toContain("<title>mem</title>");
    expect(doc).toContain(parts.markup);
  });

  test("no class means no empty attribute, and a title default exists", () => {
    const doc = mockupShell(parts);
    expect(doc).toContain('<html lang="en">');
    expect(doc).toContain("<body>");
    expect(doc).toContain("<title>captured surface</title>");
  });

  test("a class attribute cannot escape its quotes and start a tag", () => {
    // The live page's own class list is app-built text interpolated into an
    // attribute; a `"` in it used to close the attribute and open whatever came
    // next. The markup is left alone — it is already markup.
    const doc = mockupShell({
      ...parts,
      htmlClass: 'x" onmouseover="alert(1)',
      bodyClass: '"><script>alert(2)</script>',
    });
    expect(doc).not.toContain('onmouseover="');
    expect(doc).not.toContain("<script>");
    expect(doc).toContain('class="x&quot; onmouseover=&quot;alert(1)');
  });

  test("a title cannot end its own element", () => {
    const doc = mockupShell({ ...parts, title: "</title><body onload=x>" });
    expect(doc).toContain("<title>&lt;/title&gt;&lt;body onload=x&gt;</title>");
  });

  test("the stylesheet link is quoted like any other attribute", () => {
    expect(mockupShell({ ...parts, stylesHref: '", "onclick="x' })).not.toContain('onclick="');
  });
});

describe("mockupStylesHref", () => {
  const ROOT = "/repo";
  const styles = join(ROOT, "web", "src", "styles.css");

  test("a mock written deep in the tree links the stylesheet and still finds it", () => {
    const outPath = join(ROOT, ".dev-flow", "x", "worktree", "plan", "mockups", "m.html");
    const href = mockupStylesHref(outPath, ROOT);
    expect(href.endsWith("web/src/styles.css")).toBe(true);
    // The property that matters, not the exact number of `..`:
    expect(resolve(dirname(outPath), href)).toBe(styles);
  });

  test("a deeper mock needs more `..`, never fewer", () => {
    const shallow = mockupStylesHref(join(ROOT, "m.html"), ROOT);
    const deep = mockupStylesHref(join(ROOT, "a", "b", "c", "m.html"), ROOT);
    expect(deep.split("../").length).toBeGreaterThan(shallow.split("../").length);
  });
});

describe("cookieJarLine", () => {
  const line = cookieJarLine("http://127.0.0.1:8090", "letta_session=abc.123");

  test("curl's format is seven tab-separated fields", () => {
    expect(line.split("\t")).toHaveLength(7);
  });

  test("name and value are separate columns, or curl sends a garbage cookie", () => {
    const fields = line.split("\t");
    expect(fields[5]).toBe("letta_session");
    expect(fields[6]).toBe("abc.123");
  });

  test("the host carries the HttpOnly marker and no port", () => {
    expect(line.split("\t")[0]).toBe("#HttpOnly_127.0.0.1");
  });

  test("an expiry of zero means a session cookie", () => {
    expect(line.split("\t")[4]).toBe("0");
  });

  test("an origin without a scheme is refused by name, not silently", () => {
    expect(() => cookieJarLine("127.0.0.1:8090", "a=b")).toThrow("127.0.0.1:8090");
  });
});

describe("headlessRenderArgs", () => {
  const blink = (args: string[]) => args.find((a) => a.startsWith("--blink-settings=")) ?? "";

  test("a render is a mouse-and-hover desktop unless asked otherwise", () => {
    // Headless shell reports `pointer: none` on its own, so the fine pair has to be
    // explicit or every (pointer: fine) / (hover: hover) rule silently drops.
    expect(blink(headlessRenderArgs("file:///x.html", "/x.png", 1280, 900))).toBe(
      "--blink-settings=primaryPointerType=4,availablePointerTypes=4,primaryHoverType=2,availableHoverTypes=2",
    );
  });

  test("touch renders the phone people hold: coarse pointer, no hover", () => {
    // Without it a 390 render is the phone layout at desktop density, with the
    // (pointer: coarse) fingertip floor switched off.
    const args = headlessRenderArgs("file:///x.html", "/x.png", 390, 844, true);
    expect(blink(args)).toBe(
      "--blink-settings=primaryPointerType=2,availablePointerTypes=2,primaryHoverType=1,availableHoverTypes=1",
    );
    expect(args).toContain("--window-size=390,844");
  });
});
