---
name: lettuce-releasing
description: 'lettuce release format and voice: the `v<MAJOR>.<MINOR>.<PATCH>-letta_<version>` tag and MINOR vs PATCH, why it is not semver and must not be "fixed", VERSION as the only machine-readable record (no package.json version), the compose image-tag default in the same prep commit, CHANGELOG sections and entry voice, and the README / docs/CONFIGURATION.md sync duty. Stage steps live in .dev-flow/project.md. Read when bumping VERSION, tagging, or writing a changelog entry.'
---

# Versioning, tags, changelog, docs sync

Every shipping feature cuts its own release: `pre-release` makes the prep commit on the branch, `release`
tags the merge. The steps, the bump-class rule and the changelog-heading table are `.dev-flow/project.md`;
this file is the format and the voice.

## Tags and `VERSION`

```
v<MAJOR>.<MINOR>.<PATCH>-letta_<LETTA_CODE_VERSION>     e.g. v0.1.0-letta_0.33.7
```

- Stay on `0.x` (MAJOR reserved). **MINOR** = new or changed user-facing functionality; **PATCH** =
  everything else that ships (fixes, a standalone `sync-upstream`, internal-only changes, a batch of fixes).
  Two MINOR features merged in a row are two MINOR releases.
- The `letta_<version>` suffix is read from the pin (`docker/compose.yml`, held by `check-version-pin`) at tag
  time, never from memory, and never resets the semver part.
- `-letta_…` is **not valid semver** (underscore) and strict tools sort it below a bare `v0.1.0` —
  deliberate (no npm package, no bare tags). Do not "fix" it. The string is also the image tag of the five
  published images.
- **`VERSION`** (repo root, one line, the full tag) is the only machine-readable record — no `version` in any
  `package.json`. The bff image `COPY`s it (no `.git`, no `git` in the image) and `/api/status` serves it
  (authenticated branch only) for Settings → About's "lettuce" row; the letta-code row there is the live
  handshake's version. `deploy-check` asserts `VERSION` equals the tag at `HEAD`.
- **The same prep commit moves `docker/compose.yml`'s image-tag default**
  (`${LETTA_IMAGE_NS:-}lettuce-<name>:${LETTA_IMAGE_TAG:-v…-letta_…}`); `check-release-hygiene` fails a
  disagreement. Forgotten, a prod deploy pulls the previous release's images.
- **The same prep commit regenerates `web/design-system/catalog.html`** (`bun run design-catalog`):
  its About specimen embeds `VERSION`, so a prep commit that forgets it leaves the catalog describing
  the previous release and nothing else about it looks wrong; `check-release-hygiene` (CI, `bun run
  verify`, the release tail) is red until it is regenerated.
- **`flow release` cuts the tag** on the PR's merge commit by sha (so a later parallel merge stays out),
  annotated, pushed by name — never `git push --follow-tags`, which skips annotated tags. The tag push runs
  `publish.yml`; `release.artifact` makes the gate wait for the registry. Never pass `--no-artifact-check` past
  a registry without the tag. Upstream's `v<x.y.z>` tags live in the letta-code clone — no collision.

## Changelog

`CHANGELOG.md`, Keep a Changelog adapted to the tag scheme:
- Sections `Added` / `Changed` / `Fixed` / `Removed`, empty ones omitted; newest first; `## [Unreleased]`
  always on top.
- **Voice**: one imperative line, ≤ ~140 chars, what a user notices — "Edit text files from the Files tab",
  not "wire `conversation_files_update` through the BFF".
- **Every flow files at least one `[Unreleased]` line**, internal-only and unversioned ones included (a
  harness-only change goes under `### Changed`) — it is the only record of what shipped untagged.
- **An unversioned flow labels its PR `bump:none` and files that line anyway** (under `### Changed`):
  the label and the `CHANGELOG.md` edit are one shape, not a contradiction, and the hygiene gate
  warns about neither.
- The prep commit renames `## [Unreleased]` to `## [v<tag>] - <YYYY-MM-DD>` (that commit's date) under a fresh
  empty `[Unreleased]`; `check-release-hygiene` requires the heading and `VERSION` = newest section.
- No links section: `flow release` publishes a GitHub Release per tag from the section
  (`release.releases = true`).

## Docs sync

`README.md` and `docs/CONFIGURATION.md` describe the shipped product.
- A change that adds or changes an env var, setting, port, sidecar, default or user-facing workflow carries
  its doc update in its own commit.
- Before Release?, reread what the branch changed against what the prose claims and fix it in the prep
  commit — nothing asserts prose correctness.
