/**
 * The release-contract rules must fire on the things `AGENTS.md` says they fire
 * on, and stay quiet on the things it excuses. Run under `bun test`.
 */
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  appDirsTouched,
  decideBump,
  reviewCatalog,
  reviewImageTags,
  reviewPr,
  reviewReleaseState,
} from "../scripts/check-release-hygiene.ts";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

const errors = (input: Parameters<typeof reviewPr>[0]) => reviewPr(input).errors;

test("a change to a user-visible directory owes a changelog entry", () => {
  expect(errors({ changedFiles: ["bff/src/index.ts"] })).toHaveLength(1);
  expect(errors({ changedFiles: ["web/src/App.tsx", "docker/compose.yml"] })).toHaveLength(1);
  expect(errors({ changedFiles: ["bff/src/index.ts"] })[0]).toContain("CHANGELOG.md is untouched");
});

test("editing the changelog, or labeling bump:none, discharges the duty", () => {
  expect(errors({ changedFiles: ["bff/src/index.ts", "CHANGELOG.md"] })).toHaveLength(0);
  expect(
    errors({
      changedFiles: ["bff/src/index.ts"],
      labels: ["bump:none"],
      commitSubject: "chore: x",
    }),
  ).toHaveLength(0);
});

test("docs-only changes owe nothing", () => {
  expect(errors({ changedFiles: ["AGENTS.md", "docs/x.md"] })).toHaveLength(0);
});

test("the bump comes from the label, else the commit subject, else the changelog", () => {
  expect(decideBump({ changedFiles: [], labels: ["bump:minor"] })).toEqual({
    bump: "minor",
    why: "label bump:minor",
  });
  expect(decideBump({ changedFiles: [], commitSubject: "feat(web): add pinning" }).bump).toBe(
    "minor",
  );
  expect(decideBump({ changedFiles: [], commitSubject: "fix(bff): stop crash" }).bump).toBe(
    "patch",
  );
  expect(decideBump({ changedFiles: [], commitSubject: "docs: reword" }).bump).toBe("none");
  expect(
    decideBump({ changedFiles: [], commitSubject: "merge stuff", changelogSections: ["Added"] })
      .bump,
  ).toBe("minor");
  expect(decideBump({ changedFiles: [], commitSubject: "merge stuff" }).bump).toBe("unknown");
});

test("labels that contradict each other or the changelog are reported, not guessed", () => {
  expect(
    decideBump({ changedFiles: [], labels: ["bump:minor", "bump:patch"], commitSubject: "feat: x" })
      .bump,
  ).toBe("unknown");
  expect(
    decideBump({
      changedFiles: [],
      labels: ["bump:patch"],
      commitSubject: "feat: x",
      changelogSections: ["Added"],
    }).bump,
  ).toBe("unknown");
  expect(
    decideBump({ changedFiles: [], labels: ["bump:weekly"], commitSubject: "feat: x" }).bump,
  ).toBe("unknown");
});

test("bump:none with a changelog edit is the unversioned shape, not a warning", () => {
  // The playbook makes every flow owe one `## [Unreleased]` line, unversioned
  // flows included; `bump:none` is the label an unversioned flow wears. The two
  // arriving together is the sanctioned shape (r102), not a contradiction.
  const findings = reviewPr({
    changedFiles: ["bff/src/index.ts", "CHANGELOG.md"],
    labels: ["bump:none"],
  });
  expect(findings.errors).toHaveLength(0);
  expect(findings.warnings).toHaveLength(0);
  expect(findings.bump).toBe("none");
});

test("appDirsTouched names only the user-visible roots", () => {
  expect(appDirsTouched(["bff/src/a.ts", "web/x.ts", "docs/y.md", "scripts/z.ts"])).toEqual([
    "bff",
    "web",
  ]);
  expect(appDirsTouched(["README.md"])).toEqual([]);
});

test("test-only changes under an app directory owe nothing", () => {
  expect(appDirsTouched(["bff/src/pi/pi.test.ts", "web/src/lib/working.test.ts"])).toEqual([]);
  expect(appDirsTouched(["bff/src/auth/fixtures/google-token-response.json"])).toEqual([]);
  expect(errors({ changedFiles: ["bff/src/pi/pi.test.ts"] })).toHaveLength(0);
  expect(errors({ changedFiles: ["bff/src/pi/pi.test.ts", "bff/src/pi/runner.ts"] })).toHaveLength(
    1,
  );
});

test("this checkout satisfies its own release contract", () => {
  const version = readFileSync(`${ROOT}VERSION`, "utf8");
  const changelog = readFileSync(`${ROOT}CHANGELOG.md`, "utf8");
  expect(reviewReleaseState(version, changelog)).toEqual([]);
});

test("the catalog must print the release VERSION names", () => {
  const tag = "v1.2.3-letta_0.34.1";
  expect(reviewCatalog(tag, `<p>lettuce</p><td>${tag}</td>`)).toEqual([]);
  expect(reviewCatalog(tag, "<p>lettuce v1.2.2-letta_0.34.1</p>").join(" ")).toContain(
    "bun run design-catalog",
  );
  // A missing catalog is a different fault than a stale one, and says so.
  expect(reviewCatalog(tag, "").join(" ")).toContain("is missing");
  // A malformed VERSION is reported once, by reviewReleaseState.
  expect(reviewCatalog("0.6.1", "anything")).toEqual([]);
});

test("this checkout's catalog prints its VERSION", () => {
  const version = readFileSync(`${ROOT}VERSION`, "utf8");
  const catalog = readFileSync(`${ROOT}web/design-system/catalog.html`, "utf8");
  expect(reviewCatalog(version, catalog)).toEqual([]);
});

const imageLine = (tag: string) =>
  `    build:\n      context: ..\n    image: \${LETTA_IMAGE_NS:-}lettuce-bff:\${LETTA_IMAGE_TAG:-${tag}}\n`;

test("the compose image tag default must name the release VERSION names", () => {
  expect(reviewImageTags("v1.2.3-letta_0.34.1", imageLine("v1.2.3-letta_0.34.1"))).toEqual([]);
  expect(
    reviewImageTags("v1.2.3-letta_0.34.1", imageLine("v1.2.2-letta_0.34.1")).join(" "),
  ).toContain("do not name VERSION");
  // A built service that lost its `image:` line is the same class of mistake: the
  // published tag would exist while the deploy built something nameless.
  expect(
    reviewImageTags("v1.2.3-letta_0.34.1", "    build:\n      context: ..\n").join(" "),
  ).toContain("has no ${LETTA_IMAGE_TAG");
  // A malformed VERSION is reported once, by reviewReleaseState.
  expect(reviewImageTags("0.6.1", imageLine("anything"))).toEqual([]);
  // A built service that lost its tag default is caught by the count, not the value.
  expect(
    reviewImageTags(
      "v1.2.3-letta_0.34.1",
      imageLine("v1.2.3-letta_0.34.1") + imageLine("v1.2.3-letta_0.34.1") + "    build:\n",
    ).join(" "),
  ).toContain("but 2 image tags");
});

test("this checkout's published image tags name its VERSION", () => {
  const version = readFileSync(`${ROOT}VERSION`, "utf8");
  const compose = readFileSync(`${ROOT}docker/compose.yml`, "utf8");
  expect(reviewImageTags(version, compose)).toEqual([]);
});

test("reviewReleaseState catches a bump that forgot the changelog, and vice versa", () => {
  const good = {
    version: "v1.2.3-letta_0.34.1",
    changelog: "## [Unreleased]\n\n## [v1.2.3-letta_0.34.1] - 2026-01-01\n",
  };
  expect(reviewReleaseState(good.version, good.changelog)).toEqual([]);
  expect(reviewReleaseState("0.6.1", good.changelog).length).toBeGreaterThan(1);
  expect(reviewReleaseState("v9.9.9-letta_0.34.1", good.changelog).join(" ")).toContain(
    "newest CHANGELOG section",
  );
  expect(
    reviewReleaseState("v1.2.3-letta_0.34.1", "## [v1.2.3-letta_0.34.1]\n").join(" "),
  ).toContain("[Unreleased]");
});
