#!/bin/bash
# The forced command of the dev host's restricted SSH key on the production host (docs/deployment-oracle.md, "Exporting a
# sanitized copy for dev"). It runs as an unprivileged account and prints exactly one file, the artifact the key's command= names.
# It reads nothing from the caller (not SSH_ORIGINAL_COMMAND), reads no other file and logs nothing. It is installed root-owned and
# is not part of the bundle digest: the deploy never runs it, and it changes only with a reviewed commit.
set -euo pipefail
umask 077
exec 0</dev/null

path="${1:-}"
if [[ $# -ne 1 || ! "$path" =~ ^/[A-Za-z0-9._/-]+/latest\.tar$ || "$path" == */./* || "$path" == */../* ]]; then
  echo refused >&2
  exit 64
fi
if [[ -L "$path" || ! -f "$path" ]]; then
  echo "no artifact" >&2
  exit 66
fi
# Every directory from the artifact's own up to / must belong to root, be neither group- nor other-writable and not be a
# symlink: otherwise whoever could write one of them could swap the artifact for another file after these checks. The artifact
# itself gets the same ownership and mode test.
# The one uid whose ownership is trusted: root. The tests run a copy of this script with the next line rewritten; there is no
# variable, flag or file that changes it on a real host.
TRUSTED_UIDS="0"
owner_mode() {
  stat -c '%u %a' -- "$1" 2>/dev/null || stat -f '%u %Lp' -- "$1" 2>/dev/null
}
check_trusted() {
  local info owner mode uid ok=0
  info="$(owner_mode "$1")" || return 1
  owner="${info%% *}"
  mode="${info##* }"
  for uid in $TRUSTED_UIDS; do
    if [[ "$owner" == "$uid" ]]; then ok=1; fi
  done
  (( ok )) || return 1
  (( (8#$mode & 8#022) == 0 )) || return 1
}
check_trusted "$path" || { echo refused >&2; exit 65; }
dir="${path%/*}"
while [[ -n "$dir" ]]; do
  if [[ -L "$dir" ]] || ! check_trusted "$dir"; then
    echo refused >&2
    exit 65
  fi
  dir="${dir%/*}"
done
if [[ -L / ]] || ! check_trusted /; then
  echo refused >&2
  exit 65
fi
size="$(wc -c < "$path")" || { echo "no artifact" >&2; exit 66; }
if (( size > 2147483648 )); then
  echo refused >&2
  exit 65
fi
# Only root writes the artifact and every directory above it (checked above), so these checks and this open cannot be raced.
exec cat -- "$path"
