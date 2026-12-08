# ── What block a review instance publishes ──────────────────────────────────
# Sourced by `scripts/review-instance.sh`, and split out because it is the piece of
# that script testable offline (`tests/agent-app-pin.test.ts`) and the piece whose
# mistakes are silent: a pin read wrong does not fail, it publishes a wider
# unauthenticated block than anyone asked for.
#
# `agent_app_block <env-file> <offset>` prints "<container range> <host range>", or
# writes readable lines to stderr and returns 1.
#
# The reading has to agree with how Compose reads the same file — `export FOO=`,
# quotes, a trailing `# comment`, CRLF, last occurrence wins — because what this
# function misses is not ignored, it is *overridden*: the script exports what it
# decides, and the shell environment beats `docker/.env`. An unparsed spelling would
# therefore publish the default hundred instead of the ten that was asked for, and
# nothing would say so. So: parse what Compose parses, and refuse anything that is not
# a range instead of guessing at it. Nothing else here decides the block — a `docker/.env`
# line is the one source, so there is no second, invisible one from the caller's shell.
agent_app_block() {
  local file=$1 offset=$2 pin pinlo pinhi hostpin hostlo hosthi width base line

  read_pin() {
    [ -f "$file" ] || return 0
    sed -n "s/^[[:space:]]*\(export[[:space:]]\{1,\}\)\{0,1\}$1[[:space:]]*=[[:space:]]*//p" "$file" |
      tail -1 |
      tr -d '\r' |
      sed -e 's/[[:space:]]\+#.*$//' -e 's/^["'"'"']\(.*\)["'"'"']$/\1/'
  }

  # Prints "<lo> <hi>" for `N` or `N-M`, or complains: a value that is neither is not
  # guessed at, because a review instance whose block is not what the flow asked for is
  # worse than one that will not deploy.
  parse_span() {
    local value=$1 name=$2 lo hi
    # A span is `N` or `N-M`: counted, not patterned, because a typo with two dashes
    # (`3000-3009-3011`) reads as a span to a greedy pattern and would ship a block
    # nobody wrote down.
    dashes=${value//[^-]/}
    case "${#dashes}" in
      0) lo=$value hi=$value ;;
      1) lo=${value%%-*} hi=${value##*-} ;;
      *) lo="" hi="" ;;
    esac
    case "$lo$hi" in
      "" | *[!0-9]*)
        echo "$name is \"$value\" in $file, which is not a port or an ordered port range" >&2
        return 1
        ;;
    esac
    lo=$((10#$lo)) hi=$((10#$hi))
    if [ "$hi" -lt "$lo" ] || [ "$hi" -gt 65535 ]; then
      echo "$name is \"$value\" in $file, which is not an ordered range of valid ports" >&2
      return 1
    fi
    printf '%s %s\n' "$lo" "$hi"
  }

  pin=$(read_pin AGENT_APP_PORTS)
  if [ -z "$pin" ]; then
    pin=3000-3099
  fi
  line=$(parse_span "$pin" AGENT_APP_PORTS) || return 1
  pinlo=${line%% *}
  pinhi=${line##* }
  width=$((pinhi - pinlo + 1))
  if [ "$width" -gt 100 ]; then
    echo "AGENT_APP_PORTS is \"$pin\" in $file: a review instance's own slice is 100 ports" >&2
    echo "(instance N sits at 3000+N*100), so a block that wide has nowhere to go here —" >&2
    echo "narrow the pin, or drop it and take the default (AGENT_APP_PORTS=3000-3099)." >&2
    return 1
  fi

  hostpin=$(read_pin AGENT_APPS_HOST_PORTS)
  if [ -n "$hostpin" ]; then
    line=$(parse_span "$hostpin" AGENT_APPS_HOST_PORTS) || return 1
    hostlo=${line%% *}
    hosthi=${line##* }
    if [ $((hosthi - hostlo + 1)) -ne "$width" ]; then
      echo "AGENT_APPS_HOST_PORTS is \"$hostpin\" while AGENT_APP_PORTS is \"$pin\" in $file;" >&2
      echo "the two sides of one mapping are always the same length." >&2
      return 1
    fi
  else
    base=$((3000 + offset * 100))
    hostlo=$base
    hosthi=$((base + width - 1))
  fi

  printf '%s-%s %s-%s\n' "$pinlo" "$pinhi" "$hostlo" "$hosthi"
}
