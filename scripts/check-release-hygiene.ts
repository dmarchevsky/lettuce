/**
 * The release contract, as a gate instead of prose.
 *
 * `AGENTS.md` and the `lettuce-releasing` skill state three rules that nothing
 * used to enforce: a user-visible change carries a `CHANGELOG.md` `[Unreleased]`
 * entry in the same commit; the bump type follows from what that entry says; and
 * `VERSION` agrees with the changelog's newest released section. A fourth came with
 * published images: `docker/compose.yml`'s `LETTA_IMAGE_TAG` default — the release
 * whose images a deploy host pulls — names the same release as `VERSION`. That last one is what
 * makes a per-feature release safe — the release-prep commit bumps VERSION and renames
 * `[Unreleased]` together, and this gate is red if either half is missing. `deploy-check`
 * asserts the same pair, but only after the merge and only on a machine with a
 * running stack — so a PR could land with no changelog entry at all and the first
 * anyone heard was a red `deploy-check` weeks later. This runs the same rules
 * where they belong: on the change, in CI, and inside `bun run verify`.
 *
 * Two modes:
 *
 *   bun scripts/check-release-hygiene.ts                          # repo state only
 *   bun scripts/check-release-hygiene.ts --pr [--base <ref>] [--labels a,b] [--subject "..."]
 *
 * Repo-state mode checks `VERSION`/`CHANGELOG.md` as they stand in the checkout.
 * PR mode additionally checks the change: whether a PR that touches `bff/`,
 * `web/` or `docker/` actually added the changelog entry, and whether its declared
 * bump (a `bump:*` label, else the Conventional Commit subject, else the sections
 * it added under `[Unreleased]`) is self-consistent. Labels arrive as `--labels` or
 * the `PR_LABELS` environment variable, and the PR title (what a merge commit quotes) as
 * `--subject`, so this script needs no GitHub token — CI passes what `gh pr view` already
 * fetched. On a PR head the local HEAD is not the merge commit, so `--subject` beats
 * `git log` there.
 *
 * An unknown bump type is a warning, not a failure: the release command takes
 * `--minor`/`--patch` from a human, and a wrong label is worth printing rather
 * than worth blocking a green build for. A *missing changelog entry* is fatal.
 *
 * Usage: bun scripts/check-release-hygiene.ts
 */

const ROOT = new URL("..", import.meta.url).pathname;

/** Directories whose changes are user-visible by definition. */
export const APP_DIRS = ["bff/", "web/", "docker/"] as const;

export type Bump = "minor" | "patch" | "none";

export interface PrInput {
  /** Repo-root-relative paths changed by the PR. */
  changedFiles: string[];
  /** Label names on the PR. */
  labels?: string[];
  /** Squash-commit subject, used as the bump fallback. */
  commitSubject?: string;
  /** `### Added` / `### Changed` / `### Fixed` headings this PR added to the changelog. */
  changelogSections?: string[];
}

export interface Findings {
  errors: string[];
  warnings: string[];
  bump: Bump | "unknown";
  bumpWhy: string;
}

/** `v0.6.1-letta_0.34.1` — the exact shape of a release tag (see the `lettuce-releasing` skill). */
export const VERSION_RE = /^v\d+\.\d+\.\d+-letta_\d+\.\d+\.\d+$/;

function git(...args: string[]): string {
  const result = Bun.spawnSync(["git", ...args], { cwd: ROOT });
  return new TextDecoder().decode(result.stdout).trim();
}

/**
 * Tests and their fixtures live beside the code but change nothing a user can notice, so a
 * test-only PR owes no changelog entry (the `lettuce-releasing` skill excuses it). Without
 * this, a fork PR — whose author cannot set the `bump:none` label — could not go green.
 */
const TEST_ONLY_RE = /(\.test\.[cm]?[jt]sx?$|\/fixtures\/)/;

/** Which of the user-visible directories a set of paths touches. */
export function appDirsTouched(files: string[]): string[] {
  const hit = new Set<string>();
  for (const file of files) {
    if (TEST_ONLY_RE.test(file)) continue;
    for (const dir of APP_DIRS) if (file.startsWith(dir)) hit.add(dir.slice(0, -1));
  }
  return [...hit].sort();
}

/**
 * The bump, decided by label first (a PR's author knows what it changed), then by
 * the Conventional Commit subject, then by the changelog headings the PR added.
 * Labels win because a PR title is auto-filled from the first commit and routinely stale.
 */
export function decideBump(input: PrInput): { bump: Bump | "unknown"; why: string } {
  const labels = input.labels ?? [];
  const declared = labels.filter((l) => l.startsWith("bump:")).map((l) => l.slice(5));
  const bad = declared.filter((d) => d !== "minor" && d !== "patch" && d !== "none");
  if (bad.length) return { bump: "unknown", why: `unknown bump label(s): ${bad.join(", ")}` };
  if (declared.length > 1)
    return { bump: "unknown", why: `conflicting labels: ${declared.join(", ")}` };
  if (declared.length === 1) {
    const bump = declared[0] as Bump;
    const sections = input.changelogSections ?? [];
    const wantsMinor = sections.some((s) => /^(added|changed)$/i.test(s));
    if (wantsMinor && bump === "patch")
      return {
        bump: "unknown",
        why: `bump:patch but the changelog adds an "${sections.find((s) => /^(added|changed)$/i.test(s))}" section — that is a MINOR`,
      };
    return { bump, why: `label bump:${bump}` };
  }

  const subject = (input.commitSubject ?? "").trim();
  const match = subject.match(/^(feat|fix|chore|docs|refactor|perf|test|build|ci|style|revert)\b/i);
  if (match) {
    const kind = (match[1] ?? "").toLowerCase();
    if (kind === "feat") return { bump: "minor", why: `commit subject "${kind}"` };
    if (kind === "docs") return { bump: "none", why: `commit subject "${kind}"` };
    return { bump: "patch", why: `commit subject "${kind}"` };
  }

  const sections = input.changelogSections ?? [];
  if (sections.some((s) => /^(added|changed)$/i.test(s)))
    return { bump: "minor", why: "changelog adds Added/Changed" };
  if (sections.some((s) => /^fixed$/i.test(s)))
    return { bump: "patch", why: "changelog adds Fixed" };

  return {
    bump: "unknown",
    why: `no bump: label and no Conventional Commit subject ("${subject}")`,
  };
}

/**
 * Everything the release contract says about one change.
 */
export function reviewPr(input: PrInput): Findings {
  const errors: string[] = [];
  const warnings: string[] = [];
  const touched = appDirsTouched(input.changedFiles);
  const labels = input.labels ?? [];
  const changelogEdited = input.changedFiles.includes("CHANGELOG.md");
  const declaredNone = labels.includes("bump:none");

  if (touched.length > 0 && !changelogEdited && !declaredNone) {
    errors.push(
      `touches ${touched.join(", ")} but CHANGELOG.md is untouched. Add an ` +
        "`## [Unreleased]` entry in this PR, or label it bump:none if users " +
        "cannot notice it (see the playbook's `## pre-release`).",
    );
  }
  // A bump:none flow that still edits CHANGELOG.md is not a contradiction — it is
  // the sanctioned shape of an unversioned flow: the playbook makes every flow owe
  // one `## [Unreleased]` line, an unversioned one included, and `bump:none` is
  // the label that flow wears. Warning about the pairing pushed flows to skip the
  // entry they owed, which is the only record of what shipped untagged.
  const { bump, why } = decideBump(input);
  if (touched.length === 0 && !declaredNone && !changelogEdited && bump !== "none")
    warnings.push("touches no user-visible directory; consider labeling it bump:none");
  if (bump === "unknown") warnings.push(`cannot derive the bump: ${why}`);
  return { errors, warnings, bump, bumpWhy: why };
}

/** `VERSION` against `CHANGELOG.md`, exactly as `deploy-check` asserts them at release. */
export function reviewReleaseState(versionText: string, changelogText: string): string[] {
  const errors: string[] = [];
  const version = versionText.trim();
  if (!VERSION_RE.test(version))
    errors.push(`VERSION is not a well-formed release tag: "${version || "(missing)"}"`);
  if (!changelogText.includes("## [Unreleased]"))
    errors.push("CHANGELOG.md has no `## [Unreleased]` section");
  const newest = changelogText.match(/^## \[(v[^\]]+)\]/m)?.[1];
  if (version && newest !== version)
    errors.push(`newest CHANGELOG section is ${newest ?? "none"}, VERSION is ${version}`);
  return errors;
}

/**
 * The design-system catalog embeds the release tag: its About specimen prints
 * `VERSION`, and nothing else about a stale copy looks wrong. `flow release`
 * bumps `VERSION` in the prep commit, and every release that forgot to regenerate
 * the catalog failed CI's `test` job after the push — fourteen times. This is the
 * fast check that fires in the same places `VERSION`/`CHANGELOG` do (CI, `bun run
 * verify`, the release tail) and names the one command that fixes it.
 */
export function reviewCatalog(versionText: string, catalogText: string): string[] {
  const version = versionText.trim();
  // A malformed VERSION is already an error above; do not pile on.
  if (!VERSION_RE.test(version)) return [];
  if (!catalogText)
    return [
      "web/design-system/catalog.html is missing — if it moved, update this check and the docs that name it; if it went by mistake, restore it and regenerate: bun run design-catalog",
    ];
  if (catalogText.includes(version)) return [];
  return [
    `web/design-system/catalog.html does not print VERSION ${version} — its About specimen shows the release it was last generated against. Regenerate it in the release-prep commit: bun run design-catalog`,
  ];
}

/**
 * The release tag every published image carries, as `docker/compose.yml` defaults it.
 *
 * Each built service names its image `${LETTA_IMAGE_NS:-}lettuce-<name>:
 * ${LETTA_IMAGE_TAG:-<release>}`, and that default is the only place in the tree
 * besides `VERSION` that states which release's images a deploy host pulls. It is
 * therefore the same commit's decision as `VERSION`: bump one without the other and
 * prod either pulls images built for another release or pulls nothing. A dev
 * checkout leaves the namespace unset, so it names un-pullable local images and
 * always builds (see the note at the top of the compose file).
 */
export function reviewImageTags(versionText: string, composeText: string): string[] {
  const version = versionText.trim();
  // A malformed VERSION is already an error above; do not pile on.
  if (!VERSION_RE.test(version)) return [];
  const tags = [...composeText.matchAll(/\$\{LETTA_IMAGE_TAG:-([^}]*)\}/g)].map((m) => m[1]);
  if (tags.length === 0)
    return [
      "docker/compose.yml has no ${LETTA_IMAGE_TAG:-…} default — every image we build must name the release it was published under",
    ];
  const stale = [...new Set(tags.filter((t) => t !== version))];
  // One default per built service: a service whose `image:` line went missing (or
  // lost its tag default) would otherwise build something nobody publishes.
  const built = (composeText.match(/^ {4}build:$/gm) ?? []).length;
  if (tags.length !== built)
    return [
      `docker/compose.yml has ${built} services with a build: section but ${tags.length} image tags — every built service needs an image: line carrying the tag default`,
    ];
  if (stale.length === 0) return [];
  return [
    `docker/compose.yml image tag default(s) ${stale.join(", ")} do not name VERSION ${version} — the release-prep commit bumps both (see the playbook's pre-release stage)`,
  ];
}

// ── CLI ──────────────────────────────────────────────────────────────────────

function arg(flag: string): string | null {
  const argv = process.argv.slice(2);
  const i = argv.indexOf(flag);
  return i === -1 ? null : (argv[i + 1] ?? "");
}

if (import.meta.main) {
  const versionText = await Bun.file(`${ROOT}VERSION`)
    .text()
    .catch(() => "");
  const changelogText = await Bun.file(`${ROOT}CHANGELOG.md`)
    .text()
    .catch(() => "");

  let failures = 0;

  // A merge whose markers were committed. `git add -A` after resolving only one of several
  // conflicted paths commits the rest with the markers in them — and a changelog with markers
  // in it passed typecheck, tests, CI hygiene and the release preflight, and only then did
  // anything notice, because nothing else reads the text. The pattern is git's own line start.
  const markers = git("grep", "-I", "--name-only", "-E", "^<<<<<<< ", "--", ".");
  if (markers) {
    console.error(
      `  FAIL  committed merge conflict markers in:\n        ${markers.split("\n").join("\n        ")}`,
    );
    failures += 1;
  } else {
    console.log("  PASS  no committed merge conflict markers");
  }

  for (const error of reviewReleaseState(versionText, changelogText)) {
    console.error(`  FAIL  ${error}`);
    failures += 1;
  }
  if (failures === 0)
    console.log(`  PASS  VERSION ${versionText.trim()} matches CHANGELOG's newest section`);

  const composeText = await Bun.file(`${ROOT}docker/compose.yml`)
    .text()
    .catch(() => "");
  const tagErrors = reviewImageTags(versionText, composeText);
  for (const error of tagErrors) {
    console.error(`  FAIL  ${error}`);
    failures += 1;
  }
  if (tagErrors.length === 0)
    console.log(`  PASS  docker/compose.yml images name ${versionText.trim()}`);

  const catalogText = await Bun.file(`${ROOT}web/design-system/catalog.html`)
    .text()
    .catch(() => "");
  const catalogErrors = reviewCatalog(versionText, catalogText);
  for (const error of catalogErrors) {
    console.error(`  FAIL  ${error}`);
    failures += 1;
  }
  // With a malformed VERSION nothing here is trustworthy; reviewReleaseState says so.
  if (catalogErrors.length === 0 && VERSION_RE.test(versionText.trim()))
    console.log(`  PASS  web/design-system/catalog.html prints ${versionText.trim()}`);

  if (process.argv.includes("--pr")) {
    const base = arg("--base") || process.env.PR_BASE || "origin/main";
    const changed = git("diff", "--name-only", `${base}...HEAD`).split("\n").filter(Boolean);
    if (changed.length === 0) {
      console.log(`  PR mode: no changes against ${base} — nothing to check`);
    } else {
      // The headings this PR added under [Unreleased], read straight out of the diff.
      const sections = git("diff", "--unified=0", `${base}...HEAD`, "--", "CHANGELOG.md")
        .split("\n")
        .map((line) => line.match(/^\+### (\w+)/)?.[1])
        .filter((s): s is string => Boolean(s));
      const labels = (arg("--labels") || process.env.PR_LABELS || "")
        .split(",")
        .map((l) => l.trim())
        .filter(Boolean);
      const findings = reviewPr({
        changedFiles: changed,
        labels,
        commitSubject: arg("--subject") || git("log", "-1", "--format=%s"),
        changelogSections: sections,
      });
      for (const error of findings.errors) {
        console.error(`  FAIL  ${error}`);
        failures += 1;
      }
      for (const warning of findings.warnings) console.warn(`  WARN  ${warning}`);
      if (failures === 0)
        console.log(
          `  PASS  PR hygiene: ${changed.length} file(s), bump ${findings.bump} (${findings.bumpWhy})`,
        );
    }
  }

  process.exit(failures === 0 ? 0 : 1);
}
