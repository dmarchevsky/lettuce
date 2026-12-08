#!/usr/bin/env bash
# A flow's own review instance: dev-flow's `dev`, `devFull`, `devDown` and
# `servedBuild` (playbook `devInstance = per-flow`). Never the machine's own
# stack — that is compose project `lettuce` on 8090, and this script refuses to
# run without the per-flow variables dev-flow exports:
#   DEV_FLOW_PORT    the instance's bff port (8091, 8092, …)
#   DEV_FLOW_SUFFIX  -<slug>, so the compose project is lettuce-<slug>
#   DEV_FLOW_DATA    throwaway LETTA_STATE_DIR, made by dev-flow, removed on down
#   DEV_FLOW_PROFILES  extra compose profiles from the plan's flow-verify block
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
if [ "$offset" -lt 1 ]; then
  echo "  port $DEV_FLOW_PORT is the machine's own stack's or below it — review instances start at 8091" >&2
  exit 1
fi

export COMPOSE_PROJECT_NAME="lettuce$DEV_FLOW_SUFFIX"
export BFF_PORT="$DEV_FLOW_PORT"
export LETTA_STATE_DIR="$DEV_FLOW_DATA"
export BFF_IMAGE_TAG="dev$DEV_FLOW_SUFFIX"
# agent web apps: the machine's block is 3000-3099 when it publishes at all, so instance N
# takes its own slice at 3000+N*100 … Published on purpose even though the stack's own
# default is `off`: an instance that cannot serve an agent app cannot review a change that
# touches the block either, and its own slice keeps it clear of the machine's stack beside
# it.
#
# The slice fixes where the host ports start, not how wide the block is. A flow reviewing
# the block itself may want a narrow one to click through, or the machine's own numbers, so
# it pins `AGENT_APP_PORTS` (and optionally `AGENT_APPS_HOST_PORTS`) in this checkout's
# gitignored `docker/.env`: unpinned, the host side is the slice's first `width` ports and
# matches the container side in length — nothing before the BFF would notice a mismatch,
# and a BFF that refuses to boot is an instance nobody can review on.
export AGENT_APPS_PUBLISHED=on
pin=$(sed -n 's/^[[:space:]]*AGENT_APP_PORTS=//p' docker/.env 2>/dev/null | tail -1)
hostpin=$(sed -n 's/^[[:space:]]*AGENT_APPS_HOST_PORTS=//p' docker/.env 2>/dev/null | tail -1)
: "${pin:=${AGENT_APP_PORTS:-3000-3099}}"
case "$pin" in
  *-*) width=$(( ${pin##*-} - ${pin%%-*} + 1 )) ;;
  *) width=1 ;;
esac
if [ "$width" -lt 1 ] || [ "$width" -gt 100 ]; then
  echo "  a review instance's agent-app block is 1 to 100 ports wide (docker/.env pins: $pin)" >&2
  exit 1
fi
base=$((3000 + offset * 100))
if [ -z "$hostpin" ]; then
  hostpin="$base-$((base + width - 1))"
fi
export AGENT_APP_PORTS="$pin"
export AGENT_APPS_HOST_PORTS="$hostpin"
# the machine's everyday profiles plus what the plan asked for — never `cloudflared`
# or `telegram`: a second tunnel or bot poller on the same credentials steals the
# machine's own traffic
profiles="search,pi,images${DEV_FLOW_PROFILES:+,$DEV_FLOW_PROFILES}"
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
