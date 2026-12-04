#!/usr/bin/env bash
#
# Update this host to the newest release tag, then drop the images it no
# longer needs. Runs ON the host, in its clone of this repo, with only git and
# docker — no Bun, which is why this is bash and not a package.json script.
#
#   scripts/update.sh              fetch, show the newest tag, ask, deploy
#   scripts/update.sh <tag>        deploy that tag instead (rollback included)
#   scripts/update.sh -y [<tag>]   skip the confirmation
#   scripts/update.sh --dry-run    fetch, choose, show what would change — stop
#
# What it does, in order:
#   1. `git fetch --tags`, pick the highest `v*-letta_*` tag, and refuse a tag
#      that is not on origin/main (releases tag the merge commit there).
#   2. Show what changes (merges since the running tag) and ask.
#   3. Check out the tag detached — the checkout decides the release, because
#      compose.yml's LETTA_IMAGE_TAG default IS the tag — and `compose pull`.
#      Then hold the pulled bff image's recorded commit to the tag's commit,
#      since a registry tag can move after the git tag was cut. A failed pull
#      or a mismatch puts the old checkout back before anything restarts.
#   4. `compose up -d --wait`, unscoped: app-server is never recreated alone,
#      since its network namespace holds bff and channel-gateway.
#   5. Remove old tags of the images this stack uses, keeping the ones it runs
#      now and the ones it ran before (the rollback set). Never `image prune`:
#      dangling images are host-wide and other stacks own theirs.
#
# An app-server recreate (new LETTA_CODE_VERSION or compose config) kills every
# in-flight turn with no drain, including cron and Telegram turns the UI never
# shows. bff alone drains — up to SHUTDOWN_DRAIN_TIMEOUT_SECONDS — so `up` can
# sit for minutes while a turn finishes. That is the drain working.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
[ -f "$SCRIPT_DIR/lib/ui.sh" ] || { echo "missing $SCRIPT_DIR/lib/ui.sh" >&2; exit 1; }
# shellcheck source=lib/ui.sh
. "$SCRIPT_DIR/lib/ui.sh"
# The body keeps its original words; the look comes from the library the setup
# wizard shares, so the two host tools read and behave as one product.
say()  { ui_say "$*"; }
warn() { ui_warn "$*"; }
fail() { ui_die "$*"; }

# The clone this deploys: LETTUCE_DIR if given, else the git work tree the
# script sits in — wherever in it that is (scripts/, or copied to the root).
# Never "the parent of the script's directory": a copy outside scripts/ then
# points one level up, at no repo at all.
ROOT="${LETTUCE_DIR:-$(git -C "$SCRIPT_DIR" rev-parse --show-toplevel 2>/dev/null || true)}"
[ -n "$ROOT" ] || fail "$SCRIPT_DIR is not inside a git clone of lettuce — run it from the clone, or set LETTUCE_DIR=<clone>"
ROOT="$(cd "$ROOT" && pwd)"
[ -f "$ROOT/docker/compose.yml" ] || fail "$ROOT has no docker/compose.yml — is it the lettuce clone?"
git -C "$ROOT" rev-parse --is-inside-work-tree >/dev/null 2>&1 || fail "$ROOT is not a git work tree"
ENV_FILE="$ROOT/docker/.env"
COMPOSE=(docker compose -f "$ROOT/docker/compose.yml")

env_value(){ [ -f "$ENV_FILE" ] && sed -nE "s/^$1=(.*)$/\1/p" "$ENV_FILE" | tail -1; }

YES=0
DRY=0
TAG=""
for arg in "$@"; do
  case "$arg" in
    -y|--yes) YES=1 ;;
    --dry-run) DRY=1 ;;
    -h|--help) awk 'NR > 1 && !/^#/ { exit } NR > 1 { sub(/^# ?/, ""); print }' "${BASH_SOURCE[0]}"; exit 0 ;;
    -*) fail "unknown option: $arg" ;;
    *) TAG="$arg" ;;
  esac
done

ui_banner "Lettuce update" "fetch the newest release tag, verify the images, deploy — and keep the rollback set"
cd "$ROOT"

ui_section 1 5 "Preflight"
# ── Preconditions ────────────────────────────────────────────────────────────
# docker/.env and secrets are gitignored, so a dirty tracked tree means someone
# hand-edited the checkout — a checkout would carry or clobber that.
# Exit 1 is "differences"; anything else is git failing, and must not be
# reported as local changes.
dirty=0
git diff --quiet || { rc=$?; [ "$rc" = 1 ] || fail "git diff failed (exit $rc) in $ROOT"; dirty=1; }
git diff --cached --quiet || { rc=$?; [ "$rc" = 1 ] || fail "git diff --cached failed (exit $rc) in $ROOT"; dirty=1; }
[ "$dirty" = 0 ] || { git status --short --untracked-files=no >&2; fail "the checkout has local changes to tracked files — resolve them first"; }

IMAGE_NS="${LETTA_IMAGE_NS:-$(env_value LETTA_IMAGE_NS || true)}"
[ -n "$IMAGE_NS" ] \
  || warn "LETTA_IMAGE_NS is unset: nothing will be pulled and Compose builds every image from source."
[ -z "$(env_value LETTA_IMAGE_TAG)" ] \
  || fail "docker/.env sets LETTA_IMAGE_TAG — it outranks the checkout and pins the old release. Remove it."
[ -z "$(env_value LETTA_CODE_VERSION)" ] \
  || fail "docker/.env sets LETTA_CODE_VERSION — it outranks compose.yml's pin. Remove it."

ui_section 2 5 "Choose the release"
# ── 1. Fetch and pick the tag ────────────────────────────────────────────────
say "Fetching origin"
git fetch --quiet --tags origin

CURRENT="$(git describe --tags --exact-match HEAD 2>/dev/null || git rev-parse --short HEAD)"
PREV_REF="$(git rev-parse HEAD)"
LATEST="$(git tag -l 'v*-letta_*' --sort=-v:refname | sed -n 1p)"
TAG="${TAG:-$LATEST}"
[ -n "$TAG" ] || fail "no v*-letta_* release tag found"
git rev-parse -q --verify "refs/tags/$TAG" >/dev/null || fail "no such tag: $TAG"
git merge-base --is-ancestor "$TAG^{commit}" origin/main \
  || fail "$TAG is not on origin/main — a release tags a merge commit there"

printf '  running: %s\n  target:  %s%s\n' "$CURRENT" "$TAG" \
  "$([ "$TAG" = "$LATEST" ] || printf '   (newest is %s)' "$LATEST")"

if [ "$(git rev-parse "$TAG^{commit}")" = "$PREV_REF" ]; then
  say "Already at $TAG — nothing to deploy."
  exit 0
fi

ui_section 3 5 "What changes"
# ── 2. Show and confirm ──────────────────────────────────────────────────────
if git merge-base --is-ancestor HEAD "$TAG^{commit}"; then
  say "Merged since $CURRENT"
  # Commit subjects are anyone-with-push text shown right before a trust
  # decision: strip control characters so no escape sequence can redraw it.
  git --no-pager log --merges --max-count=30 --format='  %s' "HEAD..$TAG" \
    | tr -d '\000-\010\013-\037\177'
else
  warn "$TAG is not ahead of $CURRENT — this is a rollback."
fi
if ! git diff --quiet "HEAD" "$TAG" -- docker/compose.yml; then
  warn "docker/compose.yml changes: app-server may be recreated, killing in-flight turns (crons, Telegram included)."
fi

if [ "$DRY" = 1 ]; then
  say "Dry run — stopping here"
  ui_hint "nothing was checked out, pulled or restarted"
  ui_hint "target:    $TAG (from $CURRENT)"
  if [ -n "$IMAGE_NS" ]; then
    ui_hint "would run: ${COMPOSE[*]} pull"
  else
    ui_hint "would run: no LETTA_IMAGE_NS — ${COMPOSE[*]} up builds the images from the checkout"
  fi
  ui_hint "would run: ${COMPOSE[*]} up -d --wait --wait-timeout 900"
  exit 0
fi

if [ "$YES" != 1 ]; then
  ui_confirm "Deploy $TAG?" n || fail "aborted"
fi

# What runs now is the rollback set the cleanup keeps.
mapfile -t OLD_IMAGES < <("${COMPOSE[@]}" ps -a --format '{{.Image}}' 2>/dev/null | sort -u)

ui_section 4 5 "Pull and deploy"
# ── 3. Check out and pull ────────────────────────────────────────────────────
say "Checking out $TAG"
git -c advice.detachedHead=false checkout --quiet --detach "$TAG"

say "Pulling images"
# Every lettuce service keeps `build:` as a fallback, so --ignore-buildable
# would skip exactly the images that matter. Without a namespace our names
# cannot be pulled at all; tolerate that and let `up` build them.
PULL=(pull)
[ -n "$IMAGE_NS" ] || PULL+=(--ignore-pull-failures)
restore() {
  warn "$1 — putting $CURRENT back; nothing was restarted"
  git -c advice.detachedHead=false checkout --quiet --detach "$PREV_REF"
  exit 1
}
"${COMPOSE[@]}" "${PULL[@]}" || restore "pull failed"

# A registry tag can be overwritten after the git tag was cut, so the git checks
# above say nothing about the bytes just pulled. The bff image records the
# commit CI built it from (/app/BUILD_INFO, `sha=<8 hex>`): hold it to the tag's
# commit. Read with create + cp so no pulled code runs before it is checked.
# Only bff records a commit; the other images ride on the same publish run.
if [ -n "$IMAGE_NS" ]; then
  BFF_IMAGE="$("${COMPOSE[@]}" config --images bff | grep -E '(^|/)lettuce-bff:' | head -n1 || true)"
  [ -n "$BFF_IMAGE" ] || restore "compose names no lettuce-bff image"
  probe="$(docker create "$BFF_IMAGE")" || restore "cannot create a probe from $BFF_IMAGE"
  built="$(docker cp "$probe:/app/BUILD_INFO" - 2>/dev/null | tar -xO 2>/dev/null \
    | sed -nE 's/^sha=([0-9a-f]*)$/\1/p' || true)"
  docker rm "$probe" >/dev/null
  want="$(git rev-parse "$TAG^{commit}" | cut -c1-8)"
  [ "$built" = "$want" ] \
    || restore "$BFF_IMAGE was built from '${built:-unknown}', not $TAG ($want) — the registry tag moved"
  printf '  %s built from %s ✓\n' "$BFF_IMAGE" "$want"
fi

# ── 4. Up ────────────────────────────────────────────────────────────────────
say "Starting the stack (bff drains in-flight turns first; this can take minutes)"
if ! "${COMPOSE[@]}" up -d --wait --wait-timeout 900; then
  "${COMPOSE[@]}" ps --format 'table {{.Service}}\t{{.Image}}\t{{.Status}}' || true
  warn "The stack did not come up healthy on $TAG; the checkout stays there. To go back:"
  if git rev-parse -q --verify "refs/tags/$CURRENT" >/dev/null; then
    printf '  %s %s\n' "$0" "$CURRENT" >&2
  else
    printf '  git -C %s checkout --detach %s && docker compose -f %s/docker/compose.yml up -d\n' \
      "$ROOT" "$PREV_REF" "$ROOT" >&2
  fi
  exit 1
fi
"${COMPOSE[@]}" ps --format 'table {{.Service}}\t{{.Image}}\t{{.Status}}'

ui_section 5 5 "Clean up"
# ── 5. Clean up ──────────────────────────────────────────────────────────────
say "Removing old images"
mapfile -t NEW_IMAGES < <("${COMPOSE[@]}" config --images | sort -u)
declare -A KEEP=() REPOS=()
for img in "${NEW_IMAGES[@]}" "${OLD_IMAGES[@]}"; do
  KEEP["$img"]=1
  REPOS["${img%:*}"]=1
done

removed=0
while read -r ref; do
  repo="${ref%:*}"
  [ -n "${REPOS[$repo]:-}" ] && [ -z "${KEEP[$ref]:-}" ] || continue
  # No -f: an image some container still uses stays, and that is correct.
  if docker image rm "$ref" >/dev/null 2>&1; then
    printf '  removed %s\n' "$ref"
    removed=$((removed + 1))
  fi
done < <(docker image ls --format '{{.Repository}}:{{.Tag}}' | grep -v ':<none>$')
# No `docker image prune`: dangling images are host-wide, and other stacks on
# this host own theirs. Removing a tag above already frees its unshared layers.
printf '  %d old image(s) removed\n' "$removed"

say "Deployed $TAG"
