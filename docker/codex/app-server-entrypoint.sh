#!/bin/sh
# The app-server container's own start-up step, prefixed onto compose's `command:` so the
# base image's entrypoint still runs first (its legacy-variable check, its system-cron
# install) and then execs this, which does its work and execs `letta server` — so this script
# leaves no process of its own behind, and PID 1 stays what the base image makes it (docker-init
# under `init: true`, reaping for the node server that follows).
#
# WHAT IT DOES: removes the conversation directories the app has been asked to delete.
#
# WHY IT RUNS HERE AND NOT IN THE BFF. The app-server protocol has no conversation delete
# and upstream has refused to add one (letta-code#5901; PRs #5906/#5942 closed unmerged),
# and its local backend cannot be made to forget a conversation from outside either: its
# store lists conversations from an in-memory cache filled by a one-shot scan of the
# directory (local-store.ts:651-652, :2613-2615) and its refresh pass walks the cached keys
# (:2637-2641), so a directory removed under the running server keeps being listed, and any
# write re-creates it. Upstream's own `deleteAgent` says the same from the inside: it removes
# the directories AND drops the cache entries, and only in-process code can do that. So the
# removal has to happen at a moment when nothing has the store open — before `letta server`
# starts reading the tree. That moment is here.
#
# WHAT IT MAY REMOVE, and nothing more: one directory per marker file in the queue, named
# exactly the store's own spelling (base64url of "conversation:<id>", computed by the BFF,
# never by a browser), and only a real directory that is a direct child of the conversations
# root. A marker whose name cannot be such a directory is left in place and logged: an
# unparsable name is a bug a person should see, not something to delete on trust. Nor may it
# remove a conversation created AFTER its marker was written: ids are reused, so that one is a
# different conversation wearing a deleted one's id (`created_after_marker` below).
# Agent memory — the memfs git repos under memfs/<agentId>/memory, the only record of what
# an agent learned — is not in this root and is never in scope.

set -eu

QUEUE_DIR="${LETTA_PURGE_QUEUE:-/var/lettuce/purge-queue}"
# Upstream's own default is $LETTA_HOME/lc-local-backend; compose sets this variable explicitly
# (docker/compose.yml) so the two agree. If it is ever unset while LETTA_HOME is not /data, this
# says "nothing to remove" for a queue that has work — the log line below names the root it looked
# in, which is what makes that drift visible instead of silent.
BACKEND_DIR="${LETTA_LOCAL_BACKEND_DIR:-/data/local-backend}"
CONV_ROOT="$BACKEND_DIR/conversations"
log() { printf '[lettuce-purge] %s\n' "$1"; }

[ -d "$QUEUE_DIR" ] || { log "no purge queue at $QUEUE_DIR — nothing to remove"; exec "$@"; }
[ -d "$CONV_ROOT" ] || { log "no conversations root at $CONV_ROOT — nothing to remove"; exec "$@"; }

# The store's own spelling: base64url of the whole key, so a valid name is one of these and
# contains no slash, no dot and no way out. The length cap is arithmetic, not taste: the key is
# "conversation:" + the id, so 171 bytes of base64url covers an id of about 115 characters, and
# the BFF refuses anything whose encoded name would not fit here — otherwise a marker would sit in
# the queue forever, hiding a conversation whose bytes nothing will remove.
name_ok() {
  printf '%s' "$1" | grep -Eq '^[A-Za-z0-9_-]{1,171}$'
}

# Whether the conversation in $1 was created after the marker $2 was written, in which case the
# marker is not about it. Lettuce up to v0.68.2 re-queued removals that had already been done, and
# the start that upgrades such an install comes through here before any BFF can tidy up.
#   0  it was
#   1  it was not, or its record holds no creation time: a request as made, and it is carried out
#   2  the check could not run (a full disk, a tool gone from the base image)
created_after_marker() {
  [ -e "$1/conversation.json" ] || return 1
  record="$(cat "$1/conversation.json" 2>/dev/null)" || return 2
  # jq's own complaints about the record are below 126; from there on jq did not run, or was killed.
  created="$(printf '%s' "$record" | jq -r '.created_at // empty' 2>/dev/null)" || {
    if [ "$?" -ge 126 ]; then return 2; else return 1; fi
  }
  case "$created" in
    [0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T*) ;;
    *) return 1 ;;
  esac
  stamp="$(mktemp 2>/dev/null)" || return 2
  verdict=2
  if touch -d "$created" "$stamp" 2>/dev/null; then
    verdict=1
    if [ "$stamp" -nt "$2" ]; then verdict=0; fi
  fi
  rm -f "$stamp"
  return "$verdict"
}

# Resolve the real conversations root once. A symlinked root would make every check below
# mean nothing, so refuse to follow one rather than guess.
if [ -L "$CONV_ROOT" ]; then
  log "REFUSING: $CONV_ROOT is a symlink — leaving the queue alone"
  exec "$@"
fi
conv_real="$(realpath "$CONV_ROOT")"
# Named because the commonest silent failure is this root not being the tree the server reads.
log "queue $QUEUE_DIR; conversations root $conv_real"

pending=0
for marker in "$QUEUE_DIR"/*.req; do
  [ -e "$marker" ] || continue
  name="$(basename "$marker" .req)"
  if ! name_ok "$name"; then
    log "REFUSING marker $(basename "$marker"): $(printf '%s' "$name" | cut -c1-64) is not a conversation directory name — left in place"
    continue
  fi
  target="$conv_real/$name"
  pending=$((pending + 1))
  if [ -L "$target" ]; then
    log "REFUSING $name: $target is a symlink — left in place"
    continue
  fi
  if [ ! -e "$target" ]; then
    log "conversation $name is already gone — marker drained"
    rm -f "$marker"
    continue
  fi
  real="$(realpath "$target")"
  # Must be a DIRECT child: strip the root and require what is left to hold no separator.
  # (A validated name cannot contain one, so this is the second lock, not the only one.)
  case "$real" in
    "$conv_real"/*) rest="${real#"$conv_real"/}" ;;
    *) rest="$real" ;;
  esac
  case "$rest" in
    */*|"")
      log "REFUSING $name: resolves to $real, which is not a conversation directory — left in place"
      continue
      ;;
  esac
  if [ ! -d "$real" ]; then
    log "REFUSING $name: $real is not a directory — left in place"
    continue
  fi
  newer=0
  created_after_marker "$real" "$marker" || newer=$?
  if [ "$newer" -eq 0 ]; then
    rm -f "$marker"
    log "kept conversation $name: it was created after this deletion was requested — stale marker drained"
    continue
  fi
  # What is removed here cannot be brought back, so not knowing means not yet.
  if [ "$newer" -ne 1 ]; then
    log "could not tell whether $name is newer than its deletion — left in place, will try again at the next start"
    continue
  fi
  # A removal that fails must not take the app-server down with it. `set -e` would end the
  # container right here and every start after it would fail the same way; an immutable
  # attribute, a read-only remount after an FS error, or a mount point inside the directory all
  # read like this. The marker stays queued and the next start tries again.
  if rm -rf "$real"; then
    rm -f "$marker"
    log "removed conversation $name"
  else
    log "could not remove $real — left in place, will try again at the next start"
  fi
done

if [ "$pending" -gt 0 ]; then
  log "$pending removal(s) processed; starting the app-server"
fi
exec "$@"
