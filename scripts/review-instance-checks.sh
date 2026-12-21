# ── What a review instance may run, and where it may listen ─────────────────
# Sourced by `scripts/review-instance.sh`, split out for the same reason as
# `agent-app-pin.sh`: these checks fail silently in the expensive direction, and
# they must be testable offline (`tests/review-instance-checks.test.ts`).
#
# `instance_port_collisions <bff-port> <host-lo> <host-hi>` reads listening host
# ports (one per line) on stdin and prints one line per collision, returning 1.
# An instance that starts on a taken port does not fail: compose fails midway,
# a retry can boot the half-created containers without their bindings, and a
# healthy bff answers on no port anyone can reach — so the check runs BEFORE
# the build, and the script also tears down its own failed deploy.
#
# `channel_accounts_present <data-dir>` returns 0 when the instance's own
# channel store holds at least one account: that is the difference between a
# `telegram` profile that starts no poller and one that steals a live bot.

instance_port_collisions() {
  local bff=$1 lo=$2 hi=$3
  awk -v bff="$bff" -v lo="$lo" -v hi="$hi" '
    /^[0-9]+$/ {
      p = $1 + 0
      if (p == bff)      { print "  bff port " p " is already listening on this host"; bad = 1 }
      else if (p >= lo && p <= hi) { print "  agent-app host port " p " is already listening on this host"; bad = 1 }
    }
    END { exit bad ? 1 : 0 }
  '
}

channel_accounts_present() {
  local data=$1 channel file rc
  for channel in telegram slack whatsapp; do
    file="$data/letta-home/channels/$channel/accounts.json"
    [ -f "$file" ] || continue
    # The file is upstream's (`bff/src/channels/state.ts`): `{"accounts":[…]}`.
    # Anything other than a clean "no accounts" answer counts as present —
    # refusing is the safe side of a guess, for a corrupt file and for a missing
    # or failing bun (exit 127 and friends) alike.
    rc=0
    bun -e '
      let accounts;
      try {
        accounts = JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8"))?.accounts;
      } catch { process.exit(0); }
      process.exit(Array.isArray(accounts) && accounts.length > 0 ? 0 : 1);
    ' "$file" 2>/dev/null || rc=$?
    case $rc in
      0) echo "$file"; return 0 ;;
      1) ;;
      *)
        echo "$file (could not be read: bun exited $rc)"
        return 0
        ;;
    esac
  done
  return 1
}
