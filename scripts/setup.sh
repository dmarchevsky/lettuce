#!/usr/bin/env bash
#
# Interactive initial setup for a lettuce host: a short wizard that asks a few
# questions in product words and writes `docker/.env` — the one file the stack
# reads for configuration. Bash, not a package.json script, because a deploy
# host has `git` and `docker` and nothing else.
#
#   scripts/setup.sh                 configure docker/.env (fresh install)
#   scripts/setup.sh --check         review an existing docker/.env; changes nothing
#   scripts/setup.sh --out <path>    write the generated env somewhere else
#   scripts/setup.sh -y              skip the confirmations (scripted runs)
#   scripts/setup.sh --non-interactive   take every default; never prompt (alias:
#                                    --defaults). Answers with no default (the
#                                    tunnel hostname) must come from a SETUP_*
#                                    preset, or the run refuses instead of guessing.
#
#   SETUP_TARGET=local|net|tunnel  SETUP_SIGNIN=…  SETUP_STATE_DIR=…  SETUP_TZ=…
#   SETUP_FEATURES=search,google   SETUP_IMAGES=pull|build  SETUP_YES=1
#   SETUP_CF_TUNNEL_TOKEN=… SETUP_CF_TEAM=… SETUP_CF_AUD=… SETUP_TUNNEL_HOST=…
#   SETUP_ALLOWED_USERS=… SETUP_GOOGLE_CLIENT_ID=… SETUP_GOOGLE_CLIENT_SECRET=…
#                                  answer specific questions from the environment,
#                                  so an unattended run (or a test) is deterministic
#
# What it does:
#   1. Finds the clone and reads the existing docker/.env, so re-running edits
#      your configuration instead of rebuilding it from scratch.
#   2. Asks where you will open the app, where your data lives, who has to sign
#      in, and what the instance should be able to do. Those four answers are
#      the whole decision surface of ACCESS / SIGNIN / BFF_BIND / COMPOSE_PROFILES.
#   3. Refuses the combinations the BFF itself refuses at boot — `SIGNIN=none`
#      on a wide bind, `cf-access` without Access, the tunnel token without the
#      profile — which is the entire point of a wizard over the example file.
#   4. Generates the session secret, writes the file 0600 behind a timestamped
#      backup, and validates it with `docker compose config` before handing off.
#
# Secret values are never echoed: they are read without echo, only ever shown
# masked, and never printed by --check.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
[ -f "$SCRIPT_DIR/lib/ui.sh" ] || { echo "missing $SCRIPT_DIR/lib/ui.sh" >&2; exit 1; }
# shellcheck source=lib/ui.sh
. "$SCRIPT_DIR/lib/ui.sh"

usage() { awk 'NR > 1 && !/^#/ { exit } NR > 1 { sub(/^# ?/, ""); print }' "${BASH_SOURCE[0]}"; }

# ── Arguments ────────────────────────────────────────────────────────────────
OUT_FILE=""
CHECK_ONLY=0
ASSUME_YES=0
NONINTER=0
while [ $# -gt 0 ]; do
  case "$1" in
    --out) [ $# -ge 2 ] || { echo "--out needs a path" >&2; exit 1; }; OUT_FILE=$2; shift 2 ;;
    --check) CHECK_ONLY=1; shift ;;
    -y|--yes) ASSUME_YES=1; shift ;;
    --non-interactive|--defaults) NONINTER=1; shift ;;
    --no-color) ui_no_color; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "unknown option: $1" >&2; exit 1 ;;
  esac
done
if [ "$NONINTER" = 1 ]; then
  ui_tty() { return 1; }
fi

# ── The clone and the file ───────────────────────────────────────────────────
ROOT="${LETTUCE_DIR:-$(git -C "$SCRIPT_DIR" rev-parse --show-toplevel 2>/dev/null || true)}"
[ -n "$ROOT" ] || ui_die "not inside a git clone of lettuce — run it from the clone, or set LETTUCE_DIR=<clone>"
ROOT="$(cd "$ROOT" && pwd)"
[ -f "$ROOT/docker/compose.yml" ] || ui_die "$ROOT has no docker/compose.yml — is it the lettuce clone?"
ENV_FILE=${OUT_FILE:-$ROOT/docker/.env}

command -v docker >/dev/null 2>&1 || ui_warn "docker is not on PATH — the generated file will be written, but nothing here can validate or run the stack."

# The current file, if any, in an associative array — every answer's default.
declare -A CUR=()
if [ -f "$ENV_FILE" ]; then
  while IFS='=' read -r __k __v; do CUR["$__k"]=$__v; done \
    < <(grep -E '^[A-Z][A-Z0-9_]*=' "$ENV_FILE" 2>/dev/null || true)
fi

# ── Small shared helpers ─────────────────────────────────────────────────────
gen_secret() {
  if command -v openssl >/dev/null 2>&1; then
    openssl rand -hex 32
  else
    head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n'
  fi
}

mask_value() {
  local v=$1
  if [ "${#v}" -le 6 ]; then printf '•••'; else printf '%s…%s (%d chars)' "${v:0:3}" "${v: -2}" "${#v}"; fi
}

detect_tz() {
  local t=""
  command -v timedatectl >/dev/null 2>&1 && t=$(timedatectl show -p timezone --value 2>/dev/null || true)
  { [ -z "$t" ] && [ -f /etc/timezone ]; } && t=$(cat /etc/timezone 2>/dev/null || true)
  [ -z "$t" ] && [ -n "${TZ:-}" ] && t=$TZ
  case "$t" in */*) printf '%s' "$t"; return ;; esac
  printf 'America/Los_Angeles'
}

detect_lan_ip() {
  local ip=""
  command -v ip >/dev/null 2>&1 && \
    ip=$(ip -4 route get 1.1.1.1 2>/dev/null | sed -nE 's/.* src ([0-9]{1,3}(\.[0-9]{1,3}){3}).*/\1/p' | head -n1)
  if [ -z "$ip" ] && command -v hostname >/dev/null 2>&1; then
    ip=$(hostname -I 2>/dev/null | awk '{print $1}')
  fi
  printf '%s' "$ip"
}

is_loopback_bind() {
  # The exact spellings isLoopbackBind in bff/src/config.ts accepts — 127.0.0.2 is
  # routable and boot refuses it, [::1] is loopback and boot takes it.
  case "$1" in
    127.0.0.1 | localhost | "::1" | "[::1]") return 0 ;;
    *) return 1 ;;
  esac
}

# A preset answer (SETUP_<KEY>) wins over the prompt, so scripted runs and the
# test suite drive the same code path without feeding stdin in a fragile order.
match_choice() {
  local tok=$1 s val
  shift
  local i=1
  for s in "$@"; do
    val=${s#*|}
    [ "$val" = "$s" ] && val=$i
    if [ "$tok" = "$val" ] || [ "$tok" = "${s%%|*}" ] || [ "$tok" = "$i" ]; then
      printf '%s' "$val"
      return 0
    fi
    i=$((i + 1))
  done
  return 1
}

ask_p() { # ask_p <var> <SETUP_key> <label> [default]
  local __v=$1 __k=$2 __env="SETUP_$2" __p
  shift 2
  __p="${!__env-}"
  if [ -n "$__p" ]; then eval "$__v=\$__p"; ui_hint "? $1 → $__p (preset)"; return; fi
  ui_ask "$__v" "$@"
}

secret_p() { # secret_p <var> <SETUP_key> <label> [existing-to-mask]
  local __v=$1 __k=$2 __env="SETUP_$2" __p
  shift 2
  __p="${!__env-}"
  if [ -n "$__p" ]; then eval "$__v=\$__p"; ui_hint "? $1 → (preset)"; return; fi
  local __label=$1 __existing=${2:-} __mask=""
  [ -n "$__existing" ] && __mask=$(mask_value "$__existing")
  ui_secret "$__v" "$__label" "$__mask"
  # Enter on an empty line keeps the value that was masked on screen.
  [ -z "${!__v}" ] && eval "$__v=\$__existing"
  return 0
}

choose_p() { # choose_p <var> <SETUP_key> <label> <default-index> <choice>...
  local __v=$1 __k=$2 __env="SETUP_$2" __p __m
  shift 2
  local __label=$1 __def=$2
  shift 2
  __p="${!__env-}"
  if [ -n "$__p" ]; then
    __m=$(match_choice "$__p" "$@") || ui_die "SETUP_$__k='$__p' is not one of: $*"
    eval "$__v=\$__m"; ui_hint "? $__label → $__p (preset)"; return
  fi
  ui_choose "$__v" "$__label" "$__def" "$@"
}

multi_p() { # multi_p <var> <SETUP_key> <label> <default-csv> <choice>...
  local __v=$1 __k=$2 __env="SETUP_$2" __p
  shift 2
  local __label=$1 __def=$2
  shift 2
  local -a __vals=()
  local __s __val __i=1
  for __s in "$@"; do
    __val=${__s#*|}
    [ "$__val" = "$__s" ] && __val=$__i
    __vals[$__i]=$__val
    __i=$((__i + 1))
  done
  if [ -n "${!__env-}" ]; then
    __p=${!__env}
    local __out="" __tok __j __found
    for __tok in ${__p//,/ }; do
      __found=""
      for __j in "${!__vals[@]}"; do
        [ "$__tok" = "${__vals[$__j]}" ] || [ "$__tok" = "$__j" ] || continue
        __out="$__out ${__vals[$__j]}"; __found=1
      done
      [ -n "$__found" ] || ui_die "SETUP_$__k: unknown token '$__tok'"
    done
    eval "$__v=\${__out# }"; ui_hint "? $__label → ${__p:-none} (preset)"; return
  fi
  ui_multi "$__v" "$__label" "$__def" "$@"
}

confirm_or_yes() { # confirm_or_yes <label> [default] — with -y the DEFAULT is the answer
  if [ "$ASSUME_YES" = 1 ]; then
    case "${2:-n}" in [yY]*) return 0 ;; *) return 1 ;; esac
  fi
  ui_confirm "$@"
}

# A validation failure inside a re-ask loop: with a human there, warn and ask
# again; with a preset or a scripted run (nobody is there), die instead of
# spinning on the same rejected value forever. $1 is the SETUP_* variable name.
preset_or_warn() {
  if [ -n "${!1:-}" ] || [ "$NONINTER" = 1 ]; then ui_die "$1='$2' — $3"; else ui_warn "$3"; fi
}

# ── The values being decided ─────────────────────────────────────────────────
declare -A VAL=()
setv() { [ -n "${2:-}" ] && VAL[$1]=$2; return 0; }
getv() { printf '%s' "${VAL[$1]:-}"; }

# ── Validation: the same refusals bff/src/config.ts makes at boot ────────────
PROBLEMS=0
problem() { PROBLEMS=$((PROBLEMS + 1)); ui_fail "$*"; }
caution() { ui_warn "$*"; }

validate_config() { # reads the associative array named $1 (CUR or VAL)
  local -n __V=$1
  local access signin bind profiles
  profiles=${__V[COMPOSE_PROFILES]:-}
  # Derive exactly the way compose and the BFF derive an unset value.
  case " $profiles " in
    *" cloudflared "*) access=${__V[ACCESS]:-cloudflared} signin=${__V[SIGNIN]:-cf-access} ;;
    *) access=${__V[ACCESS]:-lan} signin=${__V[SIGNIN]:-password} ;;
  esac
  bind=${__V[BFF_BIND]:-127.0.0.1}

  # Enums: an unrecognised value is a typo, not a default — boot refuses it
  # (readEnvOneOf) and so does this check.
  local raw
  raw=${__V[ACCESS]:-}
  [ -z "$raw" ] || case " $raw " in *" lan "* | *" cloudflared "*) : ;; *) problem "ACCESS='$raw' is not one of: lan, cloudflared." ;; esac
  raw=${__V[SIGNIN]:-}
  [ -z "$raw" ] || case " $raw " in *" none "* | *" password "* | *" cf-access "* | *" google "*) : ;; *) problem "SIGNIN='$raw' is not one of: none, password, cf-access, google." ;; esac

  # Variables the split replaced; boot refuses them by name (assertNoRemovedAuthVariables).
  local __rv __rep
  for __rv in DEV_BYPASS_EMAIL DEV_BYPASS_ALLOW_REMOTE GOOGLE_ALLOW_DEV_BYPASS; do
    [ -z "${__V[$__rv]:-}" ] && continue
    case "$__rv" in
      DEV_BYPASS_EMAIL) __rep="SIGNIN=none (machine-local) or SIGNIN=password (anything on a network)" ;;
      DEV_BYPASS_ALLOW_REMOTE) __rep="BFF_BIND, which stays 127.0.0.1 unless you widen it" ;;
      GOOGLE_ALLOW_DEV_BYPASS) __rep="GOOGLE_ALLOW_INSECURE_SIGNIN" ;;
    esac
    problem "$__rv is a removed auth variable — boot refuses it. Replace it with $__rep."
  done

  [ -z "${__V[LETTA_CODE_VERSION]:-}" ] || \
    problem "LETTA_CODE_VERSION is set here; it outranks the pinned release and freezes the stack on an old one. Remove the line."
  [ -z "${__V[LETTA_IMAGE_TAG]:-}" ] || \
    problem "LETTA_IMAGE_TAG is set here; it outranks the checkout and pins the old release. Remove the line."

  local secret=${__V[SESSION_SECRET]:-}
  if [ "${#secret}" -lt 32 ]; then
    problem "SESSION_SECRET is missing or shorter than 32 characters (the server refuses to boot on it)."
  elif printf '%s' "$secret" | grep -qE '^(.)\1*$'; then
    problem "SESSION_SECRET is one character repeated, which carries no entropy. Generate one with: openssl rand -hex 32"
  else
    local __u __unit
    for __u in 1 2 3 4; do
      if [ $((${#secret} % __u)) -eq 0 ]; then
        __unit=${secret:0:$__u}
        if [ "$(printf '%*s' $((${#secret} / __u)) | tr ' ' "$__unit" 2>/dev/null || true)" = "$secret" ] && [ "$__u" -lt "${#secret}" ]; then
          problem "SESSION_SECRET is a $__u-character pattern repeated to fill the minimum length — almost no entropy. Generate one with: openssl rand -hex 32"
          break
        fi
      fi
    done
  fi

  [ -n "${__V[PUBLIC_ORIGIN]:-}" ] || problem "PUBLIC_ORIGIN is missing — the server requires it (cookie Secure flag, CSP and OAuth redirects derive from it)."

  local users=${__V[ALLOWED_USERS]:-}
  if [ -n "$users" ]; then
    local __e bad=""
    for __e in ${users//,/ }; do
      case "$__e" in *@*) : ;; *) bad="$bad $__e" ;; esac
    done
    [ -z "$bad" ] || problem "ALLOWED_USERS contains entries that are not email addresses:$bad"
  fi

  local sdir=${__V[LETTA_STATE_DIR]:-}
  if [ -n "$sdir" ] && [ "${sdir:0:1}" != "/" ]; then
    caution "LETTA_STATE_DIR is relative — compose resolves it next to compose.yml, which is a trap in a worktree. Set it absolutely."
  fi

  if [ "$access" = "cloudflared" ]; then
    case " $profiles " in *" cloudflared "*) : ;; *) problem "ACCESS=cloudflared without the cloudflared profile token: a route you think you have and do not." ;; esac
    [ -n "${__V[CLOUDFLARE_TUNNEL_TOKEN]:-}" ] || problem "ACCESS=cloudflared needs CLOUDFLARE_TUNNEL_TOKEN."
    is_loopback_bind "$bind" || problem "ACCESS=cloudflared with a wide BFF_BIND: the tunnel reaches the BFF over Docker's own network, so the published port is a second public door."
  else
    case " $profiles " in *" cloudflared "*) problem "the cloudflared profile token without ACCESS=cloudflared: a public door you did not mean to open." ;; esac
  fi

  case "$signin" in
    none)
      is_loopback_bind "$bind" || problem "SIGNIN=none with BFF_BIND=$bind: whoever reaches the port IS the owner, and that owner's agent has your shell. Use loopback, or pick a method."
      [ "$access" != "cloudflared" ] || problem "SIGNIN=none behind a tunnel: the whole internet would reach an unauthenticated app."
      ;;
    cf-access)
      [ "$access" = "cloudflared" ] || problem "SIGNIN=cf-access needs ACCESS=cloudflared — without a tunnel the Cf-Access-Jwt-Assertion header can never arrive."
      [ -n "${__V[CF_ACCESS_TEAM_DOMAIN]:-}" ] && [ -n "${__V[CF_ACCESS_AUD]:-}" ] || problem "SIGNIN=cf-access needs CF_ACCESS_TEAM_DOMAIN and CF_ACCESS_AUD from the Zero Trust dashboard."
      [ -n "${__V[ALLOWED_USERS]:-}" ] || problem "SIGNIN=cf-access requires ALLOWED_USERS — the env-only address list is the defense left standing when an Access policy is misconfigured."
      ;;
    google)
      [ -n "${__V[GOOGLE_CLIENT_ID]:-}" ] && [ -n "${__V[GOOGLE_CLIENT_SECRET]:-}" ] || \
        problem "SIGNIN=google needs GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET (sign-in happens before Settings can hold anything)."
      [ -n "${__V[ALLOWED_USERS]:-}" ] || problem "SIGNIN=google requires ALLOWED_USERS."
      ;;
  esac

  case "$signin" in
    password | none)
      [ -z "${__V[ALLOWED_USERS]:-}" ] || caution "ALLOWED_USERS is set but $signin never reads it (boot says so too) — it is for cf-access and google."
      ;;
  esac

  local origin=${__V[PUBLIC_ORIGIN]:-}
  if [ -n "$origin" ]; then
    case "$origin" in
      https://*) : ;;
      *) [ "$access" = "cloudflared" ] && caution "PUBLIC_ORIGIN is plain http while ACCESS=cloudflared — through the tunnel you open the app on https://…; the cookie's Secure flag follows the origin." ;;
    esac
    local host=${origin#*://}
    host=${host%%/*}
    host=${host%%:*}
    if [ -n "${__V[AGENT_APP_HOST]:-}" ] && [ "${__V[AGENT_APP_HOST]:-}" = "$host" ]; then
      caution "AGENT_APP_HOST equals the app's own host: browsers send your session cookie to every agent app on the published agent-app ports, which have no auth. Use a different hostname (or the bare IP) for one of the two."
    fi
  fi

  if [ -n "${__V[PUSH_VAPID_PUBLIC_KEY]:-}${__V[PUSH_VAPID_PRIVATE_KEY]:-}${__V[PUSH_VAPID_CONTACT_EMAIL]:-}" ]; then
    if [ -z "${__V[PUSH_VAPID_PUBLIC_KEY]:-}" ] || [ -z "${__V[PUSH_VAPID_PRIVATE_KEY]:-}" ] || [ -z "${__V[PUSH_VAPID_CONTACT_EMAIL]:-}" ]; then
      caution "push keys are partially set — push turns off silently without all three, so a typo looks like 'not configured'."
    fi
  fi

  local tz=${__V[TZ]:-}
  if [ -n "$tz" ] && [ -d /usr/share/zoneinfo ] && [ ! -e "/usr/share/zoneinfo/$tz" ]; then
    caution "TZ '$tz' is not in /usr/share/zoneinfo — the containers will fall back to a boring default."
  fi
  return 0
}

# ── --check: review what an existing file decides ────────────────────────────
if [ "$CHECK_ONLY" = 1 ]; then
  ui_banner "Lettuce setup — review" "$ENV_FILE"
  if [ ! -f "$ENV_FILE" ]; then
    ui_die "no docker/.env yet — run scripts/setup.sh to create one."
  fi
  ui_say "What your docker/.env decides"
  profiles=${CUR[COMPOSE_PROFILES]:-(none)}
  case " $profiles " in *" cloudflared "*) ac=${CUR[ACCESS]:-cloudflared} si=${CUR[SIGNIN]:-cf-access} ;; *) ac=${CUR[ACCESS]:-lan} si=${CUR[SIGNIN]:-password} ;; esac
  ui_kv "reachable as" "${CUR[PUBLIC_ORIGIN]:-(not set)}"
  ui_kv "access" "$ac"
  ui_kv "sign-in" "$si"
  ui_kv "host bind" "${CUR[BFF_BIND]:-127.0.0.1}"
  ui_kv "port" "${CUR[BFF_PORT]:-8090}"
  ui_kv "state dir" "${CUR[LETTA_STATE_DIR]:-<relative — the compose default, a trap in a worktree>}"
  ui_kv "profiles" "$profiles"
  ui_kv "session secret" "$(mask_value "${CUR[SESSION_SECRET]:-}")"
  [ -n "${CUR[CLOUDFLARE_TUNNEL_TOKEN]:-}" ] && ui_kv "tunnel token" "$(mask_value "${CUR[CLOUDFLARE_TUNNEL_TOKEN]}")"
  [ -n "${CUR[GOOGLE_CLIENT_ID]:-}" ] && ui_kv "google client" "${CUR[GOOGLE_CLIENT_ID]}"
  ui_say "Checks"
  validate_config CUR
  if [ "$PROBLEMS" = 0 ]; then
    ui_ok "no contradictions in this file"
  else
    printf '\n%s%d problem(s) above — fix them in docker/.env (or re-run scripts/setup.sh --yes).%s\n' "$UI_RED" "$PROBLEMS" "$UI_OFF" >&2
    exit 1
  fi
  exit 0
fi

# ── Fresh-configuration gate ─────────────────────────────────────────────────
ui_banner "Lettuce setup" "A few questions, then a correct docker/.env. Nothing is written until you confirm."
if [ -f "$ENV_FILE" ]; then
  if [ "$ASSUME_YES" != 1 ]; then
    ui_fail "docker/.env already exists — this wizard is for initial configuration."
    ui_hint "review it with   scripts/setup.sh --check"
    ui_hint "or keep it and write elsewhere with   scripts/setup.sh --out <path>"
    ui_hint "or re-run with --yes to re-answer every question (the file is backed up first)"
    exit 1
  fi
fi

ui_step "clone: $ROOT"
ui_step "writing: $ENV_FILE"

# ── 1/6 Where will you open this? ────────────────────────────────────────────
ui_section 1 6 "Where will you open it?"
choose_p TARGET TARGET "Where will you open Lettuce?" 1 \
  "On this machine only — the loopback, just me|local" \
  "Around my network — my phone and laptop on the LAN|net" \
  "From anywhere — behind a Cloudflare Tunnel|tunnel"

case "$TARGET" in
  local) BIND=127.0.0.1; ACCESS=lan; PORT=8090; DEFAULT_ORIGIN="http://localhost:8090"; SIGNIN_DEFAULT=1 ;;
  net)   BIND=0.0.0.0; ACCESS=lan; PORT=8090
         LAN_IP=$(detect_lan_ip)
         DEFAULT_ORIGIN="http://${LAN_IP:-localhost}:$PORT"; SIGNIN_DEFAULT=1 ;;
  tunnel) BIND=127.0.0.1; ACCESS=cloudflared; PORT=8090; DEFAULT_ORIGIN=""; SIGNIN_DEFAULT=1 ;;
  *) ui_die "unknown target '$TARGET'" ;;
esac

# ── 2/6 Where does the data live, on what address ────────────────────────────
ui_section 2 6 "Where does your data live?"
ui_hint "Everything durable — conversations, agent memory, workspaces, the tools agents"
ui_hint "install — goes under one directory you can back up with a copy. Absolute path."
STATE_DIR=""
STATE_DIR_CREATED=""
WRITTEN=0
# A wizard that was refused or aborted should not leave a half-committed state
# directory behind; a run that wrote the file obviously keeps it.
trap '[ -n "$STATE_DIR_CREATED" ] && [ "$WRITTEN" != 1 ] && rmdir --ignore-fail-on-non-empty "$STATE_DIR_CREATED" 2>/dev/null || true' EXIT
while :; do
  ask_p STATE_DIR STATE_DIR "Data directory" "${CUR[LETTA_STATE_DIR]:-$HOME/lettuce-state}"
  STATE_DIR=${STATE_DIR/#\~/$HOME}
  case "$STATE_DIR" in
    /*) : ;;
    *) preset_or_warn SETUP_STATE_DIR "$STATE_DIR" "absolute paths only (a relative one lands somewhere different for every working directory — the classic state-loss trap)"; continue ;;
  esac
  if [ -e "$STATE_DIR" ] && [ ! -d "$STATE_DIR" ]; then preset_or_warn SETUP_STATE_DIR "$STATE_DIR" "exists but is not a directory"; continue; fi
  if [ ! -d "$STATE_DIR" ]; then
    mkdir -p "$STATE_DIR" 2>/dev/null || { preset_or_warn SETUP_STATE_DIR "$STATE_DIR" "cannot be created"; continue; }
    STATE_DIR_CREATED=$STATE_DIR
  fi
  if ! touch "$STATE_DIR/.lettuce-write-test" 2>/dev/null; then preset_or_warn SETUP_STATE_DIR "$STATE_DIR" "is not writable"; continue; fi
  rm -f "$STATE_DIR/.lettuce-write-test"
  break
done

ask_p PORT PORT "Host port to publish the app on?" "${CUR[BFF_PORT]:-$PORT}"
case "$PORT" in (*[!0-9]* | "") ui_die "port must be a number";; esac

if [ "$TARGET" = tunnel ]; then
  while :; do
    ask_p TUNNEL_HOST TUNNEL_HOST "What hostname will people open through the tunnel?" "${CUR[PUBLIC_ORIGIN]:-}"
    # Accept a pasted URL too — strip scheme, path and port to the bare host.
    TUNNEL_HOST=${TUNNEL_HOST#*://}
    TUNNEL_HOST=${TUNNEL_HOST%%/*}
    TUNNEL_HOST=${TUNNEL_HOST%%:*}
    [ -n "$TUNNEL_HOST" ] && break
    preset_or_warn SETUP_TUNNEL_HOST "$TUNNEL_HOST" "the tunnel needs the hostname you will actually open (it decides the cookie and CSP rules)"
  done
  DEFAULT_ORIGIN="https://$TUNNEL_HOST"
fi
ask_p ORIGIN ORIGIN "The exact URL you will type in the browser" "${CUR[PUBLIC_ORIGIN]:-$DEFAULT_ORIGIN}"

# The bind is its own question because a re-run must not silently move it: an
# existing 0.0.0.0 stays 0.0.0.0 unless the operator changes it here.
ask_p BIND BIND "Host bind address (127.0.0.1 = this machine only; 0.0.0.0 = anyone on the network)" "${CUR[BFF_BIND]:-$BIND}"
[ -n "$BIND" ] || ui_die "BFF_BIND cannot be empty"

# ── 3/6 Who has to sign in? ──────────────────────────────────────────────────
ui_section 3 6 "Who has to sign in?"
case "$TARGET" in
  local)
    choose_p SIGNIN SIGNIN "How do you want to sign in?" "$SIGNIN_DEFAULT" \
      "A password I set in the browser on first run|password" \
      "Nobody — this machine is my machine|none"
    ;;
  net)
    choose_p SIGNIN SIGNIN "How do you want to sign in?" "$SIGNIN_DEFAULT" \
      "A password I set in the browser on first run|password" \
      "A Google account from an allowlist|google"
    ;;
  tunnel)
    choose_p SIGNIN SIGNIN "How do you want to sign in?" "$SIGNIN_DEFAULT" \
      "Cloudflare Access — the tunnel asks before a request arrives|cf-access" \
      "A Google account from an allowlist|google" \
      "A password on top of the tunnel|password"
    ;;
esac
[ "$SIGNIN" != none ] || ui_warn "SIGNIN=none means whoever reaches the port IS the owner — their agent has your shell, files and integrations."

# The tunnel token belongs to the route, not the sign-in method: a tunneled
# instance needs it whether Access, Google or a password sits in front.
CF_TOKEN=${CUR[CLOUDFLARE_TUNNEL_TOKEN]:-}
if [ "$TARGET" = tunnel ]; then
  secret_p CF_TOKEN CF_TUNNEL_TOKEN "Cloudflare Tunnel token (Zero Trust → Networks → Tunnels)" "${CUR[CLOUDFLARE_TUNNEL_TOKEN]:-}"
  [ -n "$CF_TOKEN" ] || ui_die "ACCESS=cloudflared needs CLOUDFLARE_TUNNEL_TOKEN — the tunnel container has nothing to authenticate with without it."
  setv CLOUDFLARE_TUNNEL_TOKEN "$CF_TOKEN"
fi

case "$SIGNIN" in
  cf-access)
    ask_p CF_TEAM CF_TEAM "Access team domain (the 'acme' in acme.cloudflareaccess.com)" "${CUR[CF_ACCESS_TEAM_DOMAIN]:-}"
    ask_p CF_AUD CF_AUD "Access application Audience (the big text tag on the app's Overview)" "${CUR[CF_ACCESS_AUD]:-}"
    ask_p USERS ALLOWED_USERS "Who is allowed in (comma-separated emails)" "${CUR[ALLOWED_USERS]:-}"
    [ -n "$CF_TEAM" ] && [ -n "$CF_AUD" ] || ui_die "cf-access needs the team domain and the Audience from the Zero Trust dashboard."
    [ -n "$USERS" ] || ui_die "cf-access requires ALLOWED_USERS."
    setv CF_ACCESS_TEAM_DOMAIN "$CF_TEAM"
    setv CF_ACCESS_AUD "$CF_AUD"
    setv ALLOWED_USERS "$USERS"
    ;;
  google)
    ask_p USERS ALLOWED_USERS "Which Google accounts (comma-separated)" "${CUR[ALLOWED_USERS]:-}"
    [ -n "$USERS" ] || ui_die "google sign-in needs the allowlist."
    ui_hint "One Google OAuth client serves both sign-in and Google Workspace. Register BOTH"
    ui_hint "redirect URIs for ${ORIGIN} in the Google console:"
    ui_hint "  ${ORIGIN}/auth/google/callback"
    ui_hint "  ${ORIGIN}/api/google/oauth/callback"
    ask_p GCLIENT GOOGLE_CLIENT_ID "Google OAuth client ID" "${CUR[GOOGLE_CLIENT_ID]:-}"
    secret_p GSECRET GOOGLE_CLIENT_SECRET "Google OAuth client secret" "${CUR[GOOGLE_CLIENT_SECRET]:-}"
    [ -n "$GCLIENT" ] && [ -n "$GSECRET" ] || ui_die "SIGNIN=google needs GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET."
    setv ALLOWED_USERS "$USERS"
    setv GOOGLE_CLIENT_ID "$GCLIENT"
    setv GOOGLE_CLIENT_SECRET "$GSECRET"
    ;;
  password)
    ui_hint "First run asks you to choose the password in the browser — set it before widening BFF_BIND."
    ;;
esac

# ── 4/6 What should it be able to do? ────────────────────────────────────────
ui_section 4 6 "What should it be able to do?"
ui_hint "Each adds a sidecar container or a Settings section. The last four are virtual"
ui_hint "tokens — nothing installs, the tools are already in the image; a token just turns"
ui_hint "the Settings switch on. You can flip these later; only google/search sidecars"
ui_hint "need a container restart."
case "$TARGET" in
  local) FEATURE_DEFAULT="" ;;
  *) FEATURE_DEFAULT="search" ;;
esac
multi_p FEATURES FEATURES "Turn on:" "${FEATURE_DEFAULT} ${CUR[COMPOSE_PROFILES]:-}" \
  "Web search — a SearXNG + DuckDuckGo sidecar and Settings → Web search|search" \
  "Google Workspace — Gmail/Calendar/Tasks sidecar + Settings|google" \
  "Telegram — the messaging channel gateway|telegram" \
  "Codex coding worker (Settings switch, no container)|codex" \
  "Claude Code worker (Settings switch, no container)|claude" \
  "Image generation (Settings switch, no container)|images" \
  "Remote Pi (Settings switch, no container)|pi"
PROFILES="$FEATURES"
[ "$TARGET" = tunnel ] && PROFILES="cloudflared${PROFILES:+ $PROFILES}"
setv COMPOSE_PROFILES "$PROFILES"

# ── 5/6 Timezone ──────────────────────────────────────────────────────────────
ui_section 5 6 "What time is it?"
ui_hint "Every container runs in this timezone: cron schedules, conversation and memory"
ui_hint "timestamps, container logs."
while :; do
  ask_p TZV TZ "Timezone (IANA name)" "${CUR[TZ]:-$(detect_tz)}"
  if [ -d /usr/share/zoneinfo ] && [ ! -e "/usr/share/zoneinfo/$TZV" ]; then
    preset_or_warn SETUP_TZ "$TZV" "not in /usr/share/zoneinfo"
    continue
  fi
  break
done
setv TZ "$TZV"

# ── 6/6 Extras ────────────────────────────────────────────────────────────────
ui_section 6 6 "A few optional extras"
# A re-run on a host that has been building from source stays building; a fresh
# host gets the published images it wants by default.
IMAGES_DEFAULT=1
if [ -f "$ENV_FILE" ] && [ -z "${CUR[LETTA_IMAGE_NS]:-}" ]; then IMAGES_DEFAULT=2; fi
choose_p IMAGES IMAGES "How should the Docker images arrive?" "$IMAGES_DEFAULT" \
  "Pull the published images (ghcr.io/dmarchevsky)|pull" \
  "Build them from this checkout (what a dev box wants)|build"
if [ "$IMAGES" = pull ]; then
  setv LETTA_IMAGE_NS "ghcr.io/dmarchevsky/"
else
  ui_hint "no LETTA_IMAGE_NS — Compose builds every image from this checkout, so 'up' will"
  ui_hint "compile app-server, bff and friends on first boot (slow, needs the source)."
fi

if confirm_or_yes "Set up browser push notifications now?" n; then
  PUSH_PUB=${CUR[PUSH_VAPID_PUBLIC_KEY]:-}
  PUSH_PRIV=${CUR[PUSH_VAPID_PRIVATE_KEY]:-}
  PUSH_MAIL=${CUR[PUSH_VAPID_CONTACT_EMAIL]:-}
  if [ -z "$PUSH_PUB" ] && command -v bun >/dev/null 2>&1 && confirm_or_yes "generate a VAPID keypair now with bunx web-push?" y; then
    ui_step "generating a VAPID keypair"
    KEYS=$(cd "$ROOT/bff" && bunx web-push generate-vapid-keys --json 2>/dev/null || true)
    PUSH_PUB=$(printf '%s' "$KEYS" | sed -nE 's/.*"publicKey"[^"]*"([^"]*)".*/\1/p')
    PUSH_PRIV=$(printf '%s' "$KEYS" | sed -nE 's/.*"privateKey"[^"]*"([^"]*)".*/\1/p')
    [ -n "$PUSH_PUB" ] || ui_warn "could not generate keys — paste them instead (or skip)"
  fi
  ask_p PUSH_PUB PUSH_PUBLIC "VAPID public key (empty to skip)" "$PUSH_PUB"
  secret_p PUSH_PRIV PUSH_PRIVATE "VAPID private key" "$PUSH_PRIV"
  ask_p PUSH_MAIL PUSH_CONTACT "contact email for push service (RFC 8259)" "${PUSH_MAIL:-${USERS:-}}"
  if [ -n "$PUSH_PUB" ] && [ -n "$PUSH_PRIV" ] && [ -n "$PUSH_MAIL" ]; then
    setv PUSH_VAPID_PUBLIC_KEY "$PUSH_PUB"
    setv PUSH_VAPID_PRIVATE_KEY "$PUSH_PRIV"
    setv PUSH_VAPID_CONTACT_EMAIL "$PUSH_MAIL"
  else
    ui_warn "push needs all three values — leaving push out of the file."
  fi
fi

ask_p APPHOST AGENT_APP_HOST "Hostname agents' web apps are opened on (they are published only with AGENT_APPS_PUBLISHED=on) — Enter to skip" "${CUR[AGENT_APP_HOST]:-}"
if [ -n "$APPHOST" ] && [ "$APPHOST" != "$(getv PUBLIC_ORIGIN)" ]; then
  setv AGENT_APP_HOST "$APPHOST"
fi

SECRET=${CUR[SESSION_SECRET]:-}
[ -n "$SECRET" ] || SECRET=$(gen_secret)
setv SESSION_SECRET "$SECRET"
setv PUBLIC_ORIGIN "$ORIGIN"
setv LETTA_STATE_DIR "$STATE_DIR"
setv ACCESS "$ACCESS"
setv SIGNIN "$SIGNIN"
setv BFF_BIND "$BIND"
setv BFF_PORT "$PORT"

# ── Review, confirm, write ───────────────────────────────────────────────────
# Anything the existing file sets that this wizard never asked about is carried
# over verbatim — a re-run edits configuration, it does not forget it. The few
# names that are actively harmful are dropped, and the review says so.
CARRY=()
DROPPED=()
for __k in "${!CUR[@]}"; do
  [ -n "${VAL[$__k]:-}" ] && continue
  case "$__k" in
    LETTA_IMAGE_TAG | LETTA_CODE_VERSION | LETTA_MODE | DEV_BYPASS_EMAIL | DEV_BYPASS_ALLOW_REMOTE | GOOGLE_ALLOW_DEV_BYPASS)
      DROPPED+=("$__k") ;;
    *) CARRY+=("$__k") ;;
  esac
done
if [ "${#CARRY[@]}" -gt 0 ]; then mapfile -t CARRY < <(printf '%s\n' "${CARRY[@]}" | sort); fi
if [ "${#DROPPED[@]}" -gt 0 ]; then mapfile -t DROPPED < <(printf '%s\n' "${DROPPED[@]}" | sort); fi

ui_say "Review"
ui_kv "open at" "$(getv PUBLIC_ORIGIN)"
ui_kv "access" "$(getv ACCESS)"
ui_kv "sign-in" "$(getv SIGNIN)"
ui_kv "host bind" "$(getv BFF_BIND)"
ui_kv "port" "$(getv BFF_PORT)"
ui_kv "state dir" "$(getv LETTA_STATE_DIR)"
ui_kv "profiles" "$(getv COMPOSE_PROFILES)"
ui_kv "timezone" "$(getv TZ)"
if [ -n "$(getv LETTA_IMAGE_NS)" ]; then
  ui_kv "images" "published  $(getv LETTA_IMAGE_NS)"
else
  ui_kv "images" "build from this checkout"
fi
[ -n "$(getv ALLOWED_USERS)" ] && ui_kv "allowed users" "$(getv ALLOWED_USERS)"
[ -n "$(getv CLOUDFLARE_TUNNEL_TOKEN)" ] && ui_kv "tunnel token" "$(mask_value "$(getv CLOUDFLARE_TUNNEL_TOKEN)")"
[ -n "$(getv GOOGLE_CLIENT_ID)" ] && ui_kv "google client" "$(getv GOOGLE_CLIENT_ID)"
[ -n "$(getv GOOGLE_CLIENT_SECRET)" ] && ui_kv "google secret" "$(mask_value "$(getv GOOGLE_CLIENT_SECRET)")"
[ -n "$(getv AGENT_APP_HOST)" ] && ui_kv "agent apps at" "$(getv AGENT_APP_HOST)"
ui_kv "session secret" "$(mask_value "$(getv SESSION_SECRET)")"
if [ "${#CARRY[@]}" -gt 0 ]; then
  ui_hint "carried over unchanged from the existing file: ${CARRY[*]}"
fi
if [ "${#DROPPED[@]}" -gt 0 ]; then
  ui_warn "dropped from the existing file (boot refuses or ignores these): ${DROPPED[*]}"
fi
[ -f "$ENV_FILE" ] && ui_hint "the existing file is kept as a timestamped backup first"

ui_say "Consistency checks"
validate_config VAL
if [ "$PROBLEMS" != 0 ]; then
  ui_die "$PROBLEMS problem(s) above — the BFF would refuse to boot on these, so they are not written."
fi

if ! confirm_or_yes "Write $ENV_FILE?" y; then
  ui_say "nothing written."
  exit 1
fi

umask 077
mkdir -p "$(dirname "$ENV_FILE")"
TMPF=$(mktemp "${ENV_FILE}.XXXXXX")
{
  echo "# Generated by scripts/setup.sh on $(date -u +%Y-%m-%d)"
  echo "# The full reference for every variable is docs/CONFIGURATION.md;"
  echo "# 'scripts/setup.sh --check' reviews this file at any time."
  echo
  echo "# ── Required ────────────────────────────────────────────────────────────────"
  echo "# The origin people open the app on: the cookie's Secure flag, the CSP and the"
  echo "# Google redirect URIs all derive from it. Must match the browser bar."
  echo "PUBLIC_ORIGIN=$(getv PUBLIC_ORIGIN)"
  echo "# Signs the session cookie (generated, 256 bits)."
  echo "SESSION_SECRET=$(getv SESSION_SECRET)"
  echo "# Absolute, because a relative path resolves against wherever compose was run."
  echo "LETTA_STATE_DIR=$(getv LETTA_STATE_DIR)"
  echo
  echo "# ── Access and sign-in ─────────────────────────────────────────────────────"
  echo "# ACCESS is the route, SIGNIN the method; they must agree, and boot refuses"
  echo "# the combinations that do not. Docs: Access and sign-in in README.md."
  echo "ACCESS=$(getv ACCESS)"
  echo "SIGNIN=$(getv SIGNIN)"
  echo "BFF_BIND=$(getv BFF_BIND)"
  echo "BFF_PORT=$(getv BFF_PORT)"
  [ -n "$(getv ALLOWED_USERS)" ] && { echo "# The only place an address list comes from; enforced by cf-access/google."; echo "ALLOWED_USERS=$(getv ALLOWED_USERS)"; }
  echo
  echo "# Do NOT add LETTA_CODE_VERSION or LETTA_IMAGE_TAG here — either one outranks"
  echo "# the pinned release and silently freezes this host on an old one."
  echo
  if [ -n "$(getv CLOUDFLARE_TUNNEL_TOKEN)" ] || [ "$TARGET" = tunnel ]; then
    echo "# ── Cloudflare ───────────────────────────────────────────────────────────────"
    echo "CLOUDFLARE_TUNNEL_TOKEN=$(getv CLOUDFLARE_TUNNEL_TOKEN)"
    [ -n "$(getv CF_ACCESS_TEAM_DOMAIN)" ] && echo "CF_ACCESS_TEAM_DOMAIN=$(getv CF_ACCESS_TEAM_DOMAIN)"
    [ -n "$(getv CF_ACCESS_AUD)" ] && echo "CF_ACCESS_AUD=$(getv CF_ACCESS_AUD)"
    echo
  fi
  if [ -n "$(getv GOOGLE_CLIENT_ID)" ]; then
    echo "# ── Google sign-in (one client, shared with Google Workspace) ──────────────"
    echo "# Register both redirect URIs in the Google console:"
    echo "#   $(getv PUBLIC_ORIGIN)/auth/google/callback"
    echo "#   $(getv PUBLIC_ORIGIN)/api/google/oauth/callback"
    echo "GOOGLE_CLIENT_ID=$(getv GOOGLE_CLIENT_ID)"
    echo "GOOGLE_CLIENT_SECRET=$(getv GOOGLE_CLIENT_SECRET)"
    echo
  fi
  echo "# ── Profiles: which containers exist and which features are on ─────────────"
  echo "COMPOSE_PROFILES=$(getv COMPOSE_PROFILES | tr ' ' ',')"
  echo
  echo "# ── Timezone for every container ───────────────────────────────────────────"
  echo "TZ=$(getv TZ)"
  if [ -n "$(getv LETTA_IMAGE_NS)" ]; then
    echo
    echo "# Pull the images CI published instead of building them here."
    echo "LETTA_IMAGE_NS=$(getv LETTA_IMAGE_NS)"
  fi
  if [ -n "$(getv PUSH_VAPID_PUBLIC_KEY)" ]; then
    echo
    echo "# ── Push notifications (all three or none) ────────────────────────────────"
    echo "PUSH_VAPID_PUBLIC_KEY=$(getv PUSH_VAPID_PUBLIC_KEY)"
    echo "PUSH_VAPID_PRIVATE_KEY=$(getv PUSH_VAPID_PRIVATE_KEY)"
    echo "PUSH_VAPID_CONTACT_EMAIL=$(getv PUSH_VAPID_CONTACT_EMAIL)"
  fi
  if [ -n "$(getv AGENT_APP_HOST)" ]; then
    echo
    echo "# Where agent-served web apps are opened (they are published only with AGENT_APPS_PUBLISHED=on)."
    echo "AGENT_APP_HOST=$(getv AGENT_APP_HOST)"
  fi
  if [ "${#CARRY[@]}" -gt 0 ]; then
    echo
    echo "# ── Carried unchanged from the previous docker/.env ─────────────────────"
    for __k in "${CARRY[@]}"; do echo "$__k=${CUR[$__k]}"; done
  fi
  echo
  echo "# Skipped, and where they live when you want them later:"
  echo "#   tuning        SESSION_TTL_SECONDS, FRAME_BUFFER_SIZE, SHUTDOWN_DRAIN_TIMEOUT_SECONDS, RUNTIME_START_CACHE"
  echo "#   web search    SEARXNG_*, DDG_* (only when the search profile is on, and only to override)"
  echo "#   push          PUSH_VAPID_* (all three or none)"
  echo "#   agent apps    AGENT_APP_HOST, AGENT_APPS_PUBLISHED, AGENT_APP_PORTS, AGENT_APPS_BIND"
} > "$TMPF"

if [ -f "$ENV_FILE" ]; then
  BAK="${ENV_FILE}.bak.$(date -u +%Y%m%dT%H%M%SZ)"
  cp -p "$ENV_FILE" "$BAK"
  ui_hint "previous file kept at $(basename "$BAK")"
fi
mv "$TMPF" "$ENV_FILE"
chmod 600 "$ENV_FILE"
WRITTEN=1
ui_ok "wrote $ENV_FILE"

# ── Validate with compose and hand off ──────────────────────────────────────
# Compose reads the .env next to compose.yml, so a --out written elsewhere gets
# validated the same way: stage the compose file next to it in a scratch dir —
# what is checked is always the generated file, never the live one.
if command -v docker >/dev/null 2>&1; then
  ui_step "validating with docker compose config"
  VDIR=$(mktemp -d)
  cp "$ROOT/docker/compose.yml" "$VDIR/compose.yml"
  cp "$ENV_FILE" "$VDIR/.env"
  CERR=$(mktemp)
  if (cd "$VDIR" && docker compose -f compose.yml config -q > /dev/null 2> "$CERR"); then
    ui_ok "compose accepts the configuration"
  else
    ui_warn "docker compose config says:"
    sed 's/^/    /' "$CERR" >&2 || true
  fi
  rm -f "$CERR" && rm -rf "$VDIR"
fi

ui_say "Next steps"
printf '  1. cd %s && docker compose -f docker/compose.yml up -d\n' "$ROOT"
printf '  2. open %s\n' "$(getv PUBLIC_ORIGIN)"
[ "$SIGNIN" = password ] && printf '  3. first run asks you to choose the password — do it before widening BFF_BIND\n'
printf '\n  review this file any time with:  scripts/setup.sh --check\n'
printf '  the full reference lives in:     docs/CONFIGURATION.md\n\n'
