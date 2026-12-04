# shellcheck shell=bash
#
# The look and feel shared by the host-side wizards (`setup.sh`, `update.sh`), sourced,
# never executed. Keeping it in one file is what makes the two tools feel like one
# product: the same banner, the same numbered sections, the same prompts.
#
# Contract with the caller: plain bash (no `set -u` requirement beyond the caller's own
# `set -euo pipefail`). Every message and prompt writes to STDERR, so a tool that
# only ever writes its artifact to a file keeps stdout completely empty — a pipe
# or a log capture never mixes prose with product. The prompt helpers read stdin
# directly (never stdout), so a pipe stays a clean answer stream and the whole
# wizard is drivable from a test.
#
# When stdout is not a TTY, colours drop out and the arrow-key menu degrades to plain
# numbered entry; EOF on stdin means "take the default", which is what makes an
# all-defaults run as simple as closing stdin.

# ── Colour ───────────────────────────────────────────────────────────────────
if [ -t 1 ] && [ -z "${NO_COLOR:-}" ] && [ "${TERM:-dumb}" != "dumb" ]; then
  UI_BOLD=$'\033[1m' UI_DIM=$'\033[2m' UI_CYAN=$'\033[36m' UI_YELLOW=$'\033[33m'
  UI_RED=$'\033[31m' UI_GREEN=$'\033[32m' UI_OFF=$'\033[0m'
else
  UI_BOLD="" UI_DIM="" UI_CYAN="" UI_YELLOW="" UI_RED="" UI_GREEN="" UI_OFF=""
fi

ui_no_color() {
  UI_BOLD="" UI_DIM="" UI_CYAN="" UI_YELLOW="" UI_RED="" UI_GREEN="" UI_OFF=""
}

# True when a human is on the other end (the arrow-key menu is on).
ui_tty() { [ -t 0 ] && [ -t 2 ]; }

# ── Voice ────────────────────────────────────────────────────────────────────
ui_banner() {
  local __t=${1:0:46}
  {
    printf '\n\n┏%s┓\n' "$(printf '━%.0s' $(seq 1 48))"
    printf '┃ %s%-46s ┃%s\n' "$UI_BOLD" "$__t" "$UI_OFF"
    printf '┗%s┛\n' "$(printf '━%.0s' $(seq 1 48))"
    if [ $# -gt 1 ] && [ -n "$2" ]; then
      printf '%s%s%s\n' "$UI_DIM" "$2" "$UI_OFF"
    fi
  } >&2
}

# `ui_section <n> <of> <title>` — the one step header both tools use.
ui_section() {
  printf '\n%s━ %s/%s  %s%s%s %s━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n%s' \
    "$UI_CYAN" "$1" "$2" "$UI_BOLD" "$3" "$UI_CYAN" "$(printf '━%.0s' $(seq 1 40))" "$UI_OFF" >&2
}

ui_say()  { printf '\n%s%s%s\n' "$UI_BOLD" "$*" "$UI_OFF" >&2; }
ui_hint() { printf '%s%s%s\n' "$UI_DIM" "$*" "$UI_OFF" >&2; }
ui_warn() { printf '%s!%s %s\n' "$UI_YELLOW" "$UI_OFF" "$*" >&2; }
ui_ok()   { printf '%s✓%s %s\n' "$UI_GREEN" "$UI_OFF" "$*" >&2; }
ui_step() { printf '  %s›%s %s\n' "$UI_CYAN" "$UI_OFF" "$*" >&2; }
ui_fail() { printf '%s✗%s %s\n' "$UI_RED" "$UI_OFF" "$*" >&2; }
# `die` is the fatal one.
ui_die()  { printf '\n%s✗ %s%s\n' "$UI_RED" "$*" "$UI_OFF" >&2; exit 1; }

# A labelled line for summaries: `ui_kv KEY VALUE`.
ui_kv() { printf '  %s%-18s%s %s\n' "$UI_DIM" "$1" "$UI_OFF" "$2" >&2; }

# ── Prompts ──────────────────────────────────────────────────────────────────
# Each prompt takes the NAME of the variable to fill, so the caller never
# juggles what $REPLY currently holds.

ui_ask() { # ui_ask <name> <label> [default] [secret-mask]
  local __name=$1 __label=$2 __def=${3:-} __mask=${4:-} __in
  local __suffix=""
  if [ -n "$__def" ]; then
    __suffix=" ${UI_DIM}[${__mask:-$__def}]${UI_OFF}"
  elif [ -n "$__mask" ]; then
    __suffix=" ${UI_DIM}[${__mask}]${UI_OFF}"
  fi
  printf '%s?%s %s%s ' "$UI_CYAN" "$UI_OFF" "$__label" "$__suffix" >&2
  IFS= read -r __in || __in=""
  eval "$__name=\${__in:-\$__def}"
}

# A secret: no echo, and the existing value only ever shown masked.
ui_secret() { # ui_secret <name> <label> [masked-hint]
  local __name=$1 __label=$2 __mask=${3:-} __in
  local __suffix=""
  [ -n "$__mask" ] && __suffix=" ${UI_DIM}[${__mask} — Enter keeps]${UI_OFF}"
  printf '%s?%s %s%s ' "$UI_CYAN" "$UI_OFF" "$__label" "$__suffix" >&2
  if ui_tty; then
    IFS= read -rs __in || __in=""
    printf '\n' >&2
  else
    IFS= read -r __in || __in=""
  fi
  # Empty input means "keep what I already had" — restoring it is the caller's
  # job, because only the caller holds the real value behind the mask.
  eval "$__name=\$__in"
}

# ui_confirm <label> [default y|n] — returns 0 for yes.
ui_confirm() {
  local __label=$1 __def=${2:-n} __hint __in
  case "$__def" in
    [yY]*) __hint="Y/n" ;;
    *)     __hint="y/N" ;;
  esac
  while :; do
    printf '%s?%s %s %s[%s]%s ' "$UI_CYAN" "$UI_OFF" "$__label" "$UI_DIM" "$__hint" "$UI_OFF" >&2
    IFS= read -r __in || __in=""
    __in=${__in:-$__def}
    case "$__in" in
      [yY]*) return 0 ;;
      [nN]*) return 1 ;;
      *) ui_hint "answer y or n" ;;
    esac
  done
}

# ui_choose <name> <label> <default-index> <choice>...
# A choice is `Label` or `Label|value` (value defaults to the 1-based index).
# On a TTY: ↑/↓ + Enter, digits jump. Without a TTY: a number or the value.
ui_choose() {
  local __name=$1 __label=$2 __cur=$3
  shift 3
  local __i __n=$# __sel __val __in __out
  local -a __labels __vals
  __i=1
  for __sel in "$@"; do
    __labels[$__i]=${__sel%%|*}
    __vals[$__i]=${__sel#*|}
    [ "${__vals[$__i]}" = "$__sel" ] && __vals[$__i]=$__i
    __i=$((__i + 1))
  done
  ((__cur >= 1 && __cur <= __n)) || __cur=1

  if ui_tty; then
    printf '%s?%s %s\n' "$UI_CYAN" "$UI_OFF" "$__label" >&2
    while :; do
      for __i in $(seq 1 "$__n"); do
        if [ "$__i" = "$__cur" ]; then
          printf '  %s❯ %s%s%s\n' "$UI_CYAN" "${__labels[$__i]}$UI_OFF" "${UI_DIM}  (Enter to pick)${UI_OFF}" >&2
        else
          printf '  %s %s%s%s\n' "$UI_DIM" "${__labels[$__i]}" "$UI_OFF" >&2
        fi
      done
      local __k __rest=""
      IFS= read -rsn1 __k || { __cur=1; break; }
      case "$__k" in
        $'\033') IFS= read -rsn2 -t 1 __rest || __rest=""
                 case "$__rest" in
                   '[A') [ "$__cur" -gt 1 ] && __cur=$((__cur - 1)) ;;
                   '[B') [ "$__cur" -lt "$__n" ] && __cur=$((__cur + 1)) ;;
                 esac ;;
        '' | $'\r') break ;;
        [kK]) [ "$__cur" -gt 1 ] && __cur=$((__cur - 1)) ;;
        [jJ]) [ "$__cur" -lt "$__n" ] && __cur=$((__cur + 1)) ;;
        [1-9]) if [ "$__k" -le "$__n" ]; then
                 __cur=$__k
                 # The Enter that confirmed the digit is still in the buffer — eat it,
                 # or the NEXT prompt reads an empty line and the operator's real
                 # answer lands one question late.
                 IFS= read -rsn1 __drain || true
                 break
               fi ;;
      esac
      # Redraw over the list: cheap and good enough for a 4-line menu.
      printf '\033[%dA\033[J' "$__n" >&2
    done
  else
    printf '%s?%s %s\n' "$UI_CYAN" "$UI_OFF" "$__label" >&2
    for __i in $(seq 1 "$__n"); do
      printf '  %s%d)%s %s%s%s\n' "$UI_DIM" "$__i" "$UI_OFF" "${__labels[$__i]}" \
        "$([ "$__i" = "$__cur" ] && printf ' %s(default)%s' "$UI_DIM" "$UI_OFF")" >&2
    done
    printf '%schoose [%s]:%s ' "$UI_CYAN" "$__cur" "$UI_OFF" >&2
    IFS= read -r __in || __in=""
    __in=${__in:-$__cur}
    for __i in $(seq 1 "$__n"); do
      [ "$__in" = "$__i" ] || [ "$__in" = "${__vals[$__i]}" ] || [ "$__in" = "${__labels[$__i]}" ] || continue
      __cur=$__i
      break
    done
  fi
  __out=${__vals[$__cur]}
  eval "$__name=\$__out"
  ui_hint "→ ${__labels[$__cur]}"
}

# ui_multi <name> <label> <default-spec> <choice>...
# A choice is `Label|value`; <default-spec> is a comma list of values ("search,google"),
# empty for none. On a TTY the operator toggles with the digit of an option, `a` flips
# all, and Enter takes the current set. Without a TTY: a comma/space list of numbers or
# values; empty means the default. The result is a space-separated list of values.
ui_multi() {
  local __name=$1 __label=$2 __defspec=$3
  shift 3
  local __i __n=$# __in __sel __val __out=""
  local -a __labels __vals __on
  declare -A __by_val=()
  __i=1
  for __sel in "$@"; do
    __labels[$__i]=${__sel%%|*}
    __vals[$__i]=${__sel#*|}
    [ "${__vals[$__i]}" = "$__sel" ] && __vals[$__i]=$__i
    __by_val["${__vals[$__i]}"]=$__i
    __on[$__i]=0
    __i=$((__i + 1))
  done
  # Defaults may be written with commas or spaces.
  __defspec=${__defspec//,/ }
  local __d
  for __d in ${__defspec:-}; do
    [ -n "${__by_val[$__d]:-}" ] && __on[${__by_val[$__d]}]=1
  done

  if ui_tty; then
    printf '%s?%s %s %s(1-%d toggles, a=all/none, Enter takes)%s\n' \
      "$UI_CYAN" "$UI_OFF" "$__label" "$UI_DIM" "$__n" "$UI_OFF" >&2
    local __first=1
    while :; do
      [ "$__first" = 1 ] || printf '\033[%dA\033[J' $((__n + 1)) >&2
      __first=0
      for __i in $(seq 1 "$__n"); do
        if [ "${__on[$__i]}" = 1 ]; then
          printf '  %s[x]%s %s\n' "$UI_GREEN" "$UI_OFF" "${__labels[$__i]}" >&2
        else
          printf '  %s[ ] %s%s%s\n' "$UI_DIM" "${__labels[$__i]}" "$UI_OFF" >&2
        fi
      done
      printf '%schoose:%s ' "$UI_CYAN" "$UI_OFF" >&2
      IFS= read -r __in || __in=""
      [ -z "$__in" ] && break
      case "$__in" in
        [aA]) for __i in $(seq 1 "$__n"); do __on[$__i]=1; done ;;
        [nN]) for __i in $(seq 1 "$__n"); do __on[$__i]=0; done ;;
        *) for __sel in $__in; do
             case "$__sel" in
               [1-9]*) [ "$__sel" -le "$__n" ] 2>/dev/null && { __o=${__on[$__sel]}; __on[$__sel]=$((1 - __o)); } ;;
               *)      [ -n "${__by_val[$__sel]:-}" ] && { __o=${__on[${__by_val[$__sel]}]}; __on[${__by_val[$__sel]}]=$((1 - __o)); } ;;
             esac
           done ;;
      esac
    done
  else
    printf '%s?%s %s %s(values separated by commas; Enter takes the default)%s\n' \
      "$UI_CYAN" "$UI_OFF" "$__label" "$UI_DIM" "$UI_OFF" >&2
    for __i in $(seq 1 "$__n"); do
      printf '  %s%d)%s %s%s%s\n' "$UI_DIM" "$__i" "$UI_OFF" "${__labels[$__i]}" \
        "$([ "${__on[$__i]}" = 1 ] && printf ' %s(default)%s' "$UI_DIM" "$UI_OFF")" >&2
    done
    printf '%schoose [%s]:%s ' "$UI_CYAN" "${__defspec:-none}" "$UI_OFF" >&2
    IFS= read -r __in || __in=""
    if [ -z "$__in" ]; then
      for __d in ${__defspec:-}; do
        [ -n "${__by_val[$__d]:-}" ] && __on[${__by_val[$__d]}]=1
      done
    else
      for __i in $(seq 1 "$__n"); do __on[$__i]=0; done
      for __sel in ${__in//,/ }; do
        case "$__sel" in
          [1-9]*) [ "$__sel" -le "$__n" ] 2>/dev/null && __on[$__sel]=1 ;;
          *)      [ -n "${__by_val[$__sel]:-}" ] && __on[${__by_val[$__sel]}]=1 ;;
        esac
      done
    fi
  fi
  for __i in $(seq 1 "$__n"); do
    [ "${__on[$__i]}" = 1 ] && __out="$__out ${__vals[$__i]}"
  done
  eval "$__name=\${__out# }"
  ui_hint "→ ${__out:-none}"
}
