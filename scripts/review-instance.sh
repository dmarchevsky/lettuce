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
#            sidecars on the release images, built once if missing); a failed
#            deploy tears the half-created instance down again
#   full     rebuild every image under the instance's own tag, then up
#   down     remove the instance, its volumes, its data and its own images —
#            quickly: the prod stop_grace_period is the BFF's turn drain, and a
#            throwaway instance has no turn to protect, so `down` passes `-t 5`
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
. "$(dirname "${BASH_SOURCE[0]}")/review-instance-checks.sh"
# Profiles are assembled and refused for `up`/`full` ONLY. `down` must always be able
# to bring the instance down — dev-flow hands devDown the plan's DEV_FLOW_PROFILES
# too, and pairing a channel mid-flow writes an account into the instance's own
# state: an instance whose sanctioned `down` then refuses is worse than no gate.
# Stopping is profile-independent, and `compose exec` needs no profiles at all.
set_profiles() {
  # the machine's everyday profiles (or REVIEW_PROFILES in their place) plus what
  # the plan asked for. Compose trims whitespace inside COMPOSE_PROFILES, so the
  # guards match that reading — a " cloudflared" that slips them takes the tunnel.
  local profiles
  profiles="${REVIEW_PROFILES:-search,pi,images}${DEV_FLOW_PROFILES:+,$DEV_FLOW_PROFILES}"
  profiles="${profiles//[[:space:]]/}"
  profiles="${profiles#,}"
  # never `cloudflared`: a second tunnel steals the machine's own traffic.
  case ",$profiles," in
    *,cloudflared,*)
      echo "  a review instance never runs cloudflared (it would take over the machine's tunnel) — drop it from the plan's profiles" >&2
      exit 1
      ;;
  esac
  # `telegram` is allowed when nothing can be stolen: a poller needs an account, and
  # accounts live in the channel store under the instance's OWN throwaway state
  # (`$DEV_FLOW_DATA/letta-home/channels/<channel>/accounts.json`), never in env —
  # a fresh instance starts the gateway with no poller, which is what a channels
  # flow needs to review. Once that store holds an account, the second poller
  # would steal that bot, so the refusal stands.
  if [[ ",$profiles," == *,telegram,* ]]; then
    local stolen
    if stolen=$(channel_accounts_present "$DEV_FLOW_DATA"); then
      echo "  a review instance never runs telegram while a channel account is configured ($stolen) — a second gateway poller would steal that bot" >&2
      exit 1
    fi
  fi
  export COMPOSE_PROFILES="$profiles"
}
compose=(docker compose -f docker/compose.yml)

# A half-created instance is worse than a failed deploy: compose can fail on one
# pinned port after starting siblings, and a retry then boots the leftovers with
# no host binding — a bff "Up (healthy)" nobody can reach. So the host ports the
# instance is about to publish are checked BEFORE anything is built, and a failed
# deploy tears its own leftovers down. An already-running instance is the one
# thing allowed to hold its own ports (a re-deploy converges), so the check
# stands down then.
precheck_ports() {
  if [ -n "$(docker ps -q --filter "label=com.docker.compose.project=lettuce$DEV_FLOW_SUFFIX" --filter status=running 2>/dev/null)" ]; then
    return 0
  fi
  if ! command -v ss >/dev/null 2>&1; then
    echo "  review-instance: no ss on this host — the host-port pre-check could not run" >&2
    return 0
  fi
  local listening
  listening=$(ss -ltnH 2>/dev/null | awk '{split($4, a, ":"); print a[length(a)]}')
  if [ -z "$listening" ]; then
    echo "  review-instance: could not read listening ports — the host-port pre-check is inconclusive" >&2
    return 0
  fi
  local hosts=${block##* }
  if ! printf '%s\n' "$listening" | instance_port_collisions "$DEV_FLOW_PORT" "${hosts%%-*}" "${hosts##*-}"; then
    echo "  instance $DEV_FLOW_SUFFIX takes bff port $DEV_FLOW_PORT and the agent-app host block $hosts — free them, or take another port" >&2
    exit 1
  fi
}

case "${1:-}" in
  up)
    mkdir -p "$DEV_FLOW_DATA"
    set_profiles
    precheck_ports
    bun run build:bff
    if ! "${compose[@]}" up -d; then
      echo "  review-instance: the deploy failed — bringing the half-started instance down so the retry starts clean" >&2
      "${compose[@]}" down -t 5 -v --remove-orphans >/dev/null 2>&1 || true
      exit 1
    fi
    ;;
  full)
    mkdir -p "$DEV_FLOW_DATA"
    set_profiles
    precheck_ports
    export STACK_IMAGE_TAG="dev$DEV_FLOW_SUFFIX"
    bun run build:bff
    sha=$(git rev-parse HEAD)
    git diff --quiet HEAD || sha="$sha-dirty"
    if ! GIT_SHA="$sha" "${compose[@]}" up -d --build; then
      echo "  review-instance: the deploy failed — bringing the half-started instance down so the retry starts clean" >&2
      "${compose[@]}" down -t 5 -v --remove-orphans >/dev/null 2>&1 || true
      exit 1
    fi
    ;;
  down)
    # the instance writes its data as root: clear it from inside a container
    # (the bff image is this instance's own) before the image goes
    if [ -d "$DEV_FLOW_DATA" ] && docker image inspect "lettuce-bff:$BFF_IMAGE_TAG" >/dev/null 2>&1; then
      docker run --rm -v "$DEV_FLOW_DATA:/d" --entrypoint sh "lettuce-bff:$BFF_IMAGE_TAG" -c 'rm -rf /d/* /d/.[!.]* 2>/dev/null; true'
    fi
    # A container started under a profile the current env does not enable — a
    # channels flow's `telegram` gateway — is invisible to `compose down`: not an
    # orphan, merely disabled, and it survives the teardown (`flow verify`'s
    # bring-down would leave it polling). Remove the project's whole container set
    # by its own label first; the non-empty `DEV_FLOW_SUFFIX` enforced above is what
    # keeps this scoped to the instance and never the machine's `lettuce` project.
    docker ps -aq --filter "label=com.docker.compose.project=lettuce$DEV_FLOW_SUFFIX" \
      | xargs -r docker rm -f >/dev/null 2>&1 || true
    # -t 5: compose.yml gives bff a 10-minute stop_grace_period for the prod turn
    # drain; a review instance has no turn to protect, and waiting it left this
    # instance Up (unhealthy) with the only sanctioned recovery a full redeploy.
    "${compose[@]}" down -t 5 -v --remove-orphans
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
