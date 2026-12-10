#!/usr/bin/env bash
# A test instance: dev-flow's `dev`, `devFull`, `devDown` and `servedBuild`
# (playbook `devInstance = per-flow`), or one an agent starts by hand in any stage
# (playbook ## implement, "Test instances outside verify"). Never the machine's own
# stack — that is compose project `lettuce` — and this script refuses to run
# without the per-flow variables dev-flow exports (set them yourself by hand):
#   DEV_FLOW_PORT    the instance's bff port (8090, 8091, 8092)
#   DEV_FLOW_SUFFIX  -<name>, so the compose project is lettuce-<name>
#   DEV_FLOW_DATA    throwaway LETTA_STATE_DIR, removed on down
#   DEV_FLOW_PROFILES  extra compose profiles (from the plan's flow-verify block)
#   REVIEW_PROFILES  optional: replaces the base profiles `search,pi,images`
#
#   up       build bff from this checkout, then up the instance (app-server and
#            sidecars on the release images, built once if missing)
#   full     rebuild every image under the instance's own tag, then up
#   down     remove the instance, its volumes, its data and its own images
#   compose  any other compose call against the instance (servedBuild)
set -euo pipefail

: "${DEV_FLOW_PORT:?run by dev-flow: DEV_FLOW_PORT is not set}"
: "${DEV_FLOW_SUFFIX:?run by dev-flow with devInstance = per-flow: DEV_FLOW_SUFFIX is empty, which would name the machine own stack (project lettuce)}"
: "${DEV_FLOW_DATA:?run by dev-flow with devInstance = per-flow: DEV_FLOW_DATA is not set}"

cd "$(git rev-parse --show-toplevel)"
offset=$((DEV_FLOW_PORT - 8090))
if [ "$offset" -lt 0 ]; then
  echo "  port $DEV_FLOW_PORT is below the test-instance range — test instances use 8090 and up" >&2
  exit 1
fi
# a test instance with no LETTA_STATE_DIR of its own would be the operator's data
case "$(realpath -m "$DEV_FLOW_DATA")" in
  "$(realpath -m "$(git rev-parse --show-toplevel)")"/.dev-flow/*/* | "$(realpath -m "$(git rev-parse --git-common-dir)/..")"/.dev-flow/*/*) ;;
  *)
    echo "  DEV_FLOW_DATA ($DEV_FLOW_DATA) must sit under a checkout's .dev-flow/<name>/ — a test instance never runs on the operator's state" >&2
    exit 1
    ;;
esac

export COMPOSE_PROJECT_NAME="lettuce$DEV_FLOW_SUFFIX"
export BFF_PORT="$DEV_FLOW_PORT"
export LETTA_STATE_DIR="$DEV_FLOW_DATA"
export BFF_IMAGE_TAG="dev$DEV_FLOW_SUFFIX"
# agent web apps: the machine's block is 3000-3099 when it publishes at all, so instance N
# takes its own slice at 3000+N*100 … Published on purpose even though the stack's own
# default is `off`: an instance that cannot serve an agent app cannot review a change that
# touches the block either, and its own slice keeps it clear of the machine's stack beside
# it. The slice fixes where the host ports start, not how wide the block is — a flow
# reviewing the block itself may want a narrow one to click through, so it pins
# `AGENT_APP_PORTS` (and optionally `AGENT_APPS_HOST_PORTS`) in this checkout's gitignored
# `docker/.env`, and `scripts/agent-app-pin.sh` is the reader that decides, because getting
# that wrong silently publishes more than was asked for.
export AGENT_APPS_PUBLISHED=on
. "$(dirname "${BASH_SOURCE[0]}")/agent-app-pin.sh"
if ! block=$(agent_app_block docker/.env "$offset"); then
  echo "  scripts/review-instance.sh: could not read the agent-app block" >&2
  exit 1
fi
export AGENT_APP_PORTS=${block%% *}
export AGENT_APPS_HOST_PORTS=${block##* }
# the machine's everyday profiles (or REVIEW_PROFILES in their place) plus what the
# plan asked for — never `cloudflared` or `telegram`: a second tunnel or bot poller
# on the same credentials steals the machine's own traffic
profiles="${REVIEW_PROFILES:-search,pi,images}${DEV_FLOW_PROFILES:+,$DEV_FLOW_PROFILES}"
profiles="${profiles#,}"
case ",$profiles," in
  *,cloudflared,* | *,telegram,*)
    echo "  a review instance never runs cloudflared or telegram (they would take over the machine's tunnel / bot) — drop it from the plan's profiles" >&2
    exit 1
    ;;
esac
export COMPOSE_PROFILES="$profiles"
compose=(docker compose -f docker/compose.yml)

case "${1:-}" in
  up)
    mkdir -p "$DEV_FLOW_DATA"
    bun run build:bff
    "${compose[@]}" up -d
    ;;
  full)
    mkdir -p "$DEV_FLOW_DATA"
    export STACK_IMAGE_TAG="dev$DEV_FLOW_SUFFIX"
    bun run build:bff
    sha=$(git rev-parse HEAD)
    git diff --quiet HEAD || sha="$sha-dirty"
    GIT_SHA="$sha" "${compose[@]}" up -d --build
    ;;
  down)
    # the instance writes its data as root: clear it from inside a container
    # (the bff image is this instance's own) before the image goes
    if [ -d "$DEV_FLOW_DATA" ] && docker image inspect "lettuce-bff:$BFF_IMAGE_TAG" >/dev/null 2>&1; then
      docker run --rm -v "$DEV_FLOW_DATA:/d" --entrypoint sh "lettuce-bff:$BFF_IMAGE_TAG" -c 'rm -rf /d/* /d/.[!.]* 2>/dev/null; true'
    fi
    "${compose[@]}" down -v --remove-orphans
    for image in lettuce-bff lettuce-app-server lettuce-searxng lettuce-ddg-mcp lettuce-google-mcp; do
      docker image rm -f "$image:dev$DEV_FLOW_SUFFIX" >/dev/null 2>&1 || true
    done
    ;;
  compose)
    shift
    "${compose[@]}" "$@"
    ;;
  *)
    echo "usage: scripts/review-instance.sh up|full|down|compose <args>" >&2
    exit 2
    ;;
esac
