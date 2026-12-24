#!/usr/bin/env bash
# Skips a gate that already passed on exactly this working tree.
#
#   scripts/tree-stamp.sh <name> <command> [args…]      the justfile: `tree-stamp.sh ci-frontend just _ci-frontend`
#
# It runs the command and, after a pass, leaves a stamp under tmp/stamps/. The next call with the
# same name, command and tree prints that it skips, and exits 0. The key is the path and the
# content of every file git tracks, and of every file it would track, as they are on disk. An
# edit, a new file, a changed lockfile or a rebase that changes a file gives a new key. A commit, a
# push or another branch name does not. A failed run leaves no stamp, and neither does a run
# during which the tree changed. A stamp is good for 7 days. `TREE_STAMP=off` runs the command
# always: the stamp of this tree goes first, and a pass leaves a new one. With `CI` set the command
# runs with no stamp at all: a check can be stricter there, and a stamp from a run without it must
# not speak for that.
#
# `TREE_STAMP=probe` asks only and runs nothing: exit 0 when the stamp is there, exit 3 when the
# command would run. `just gate` asks this way before it waits for the heavy lock.
#
# Not in the key: what git ignores (installed packages, build output, a local `.env`), the tools on
# the machine and the variables of the shell. After a change there with no tracked change, run the
# gate once with `TREE_STAMP=off`.
#
# Only for a gate whose answer comes from the tree alone: lint, types, build. Not for a test suite
# (a stamp would hide a flaky test), and not for a step that reads something else, such as the
# commits of the branch or an advisory database.
set -euo pipefail

name=${1:?usage: tree-stamp.sh <name> <command> [args…]}
shift
[ $# -gt 0 ] || { echo "tree-stamp: no command for $name" >&2; exit 2; }

# Stands in front of each place that runs the command. In a probe it says why the command would
# run now, and stops with exit 3.
would_run() {
  [ "${TREE_STAMP:-on}" = probe ] || return 0
  echo "tree-stamp: $name would run ($1) – a probe runs nothing"
  exit 3
}

if [ -n "${CI:-}" ]; then would_run 'CI is set'; exec "$@"; fi
# No key without a repository (an unpacked archive): the command runs.
root=$(git rev-parse --show-toplevel 2>/dev/null) || { would_run 'no repository'; exec "$@"; }
stamps=$root/tmp/stamps

# Prints the key for this name, command and tree. `ls-files` names every file git tracks and every
# file it would track (`--exclude-standard` leaves out what git ignores). They are sorted: git
# lists the two kinds apart, and a commit must not move a new file in the list. sha1sum reads each
# file as it is on disk, not as git would store it: git can hide an edit (a line-ending rule, a
# file marked assume-unchanged) that the command still reads. A file that is gone gives an error
# line, and that line is part of the key (xargs then exits 123). Any other failure gives no key.
key() {
  local files
  files=$(
    cd "$root" && git ls-files -z -co --exclude-standard | LC_ALL=C sort -zu | LC_ALL=C xargs -0 sha1sum -- 2>&1
    case "${PIPESTATUS[*]}" in '0 0 0' | '0 0 123') ;; *) exit 1 ;; esac
  ) || return
  printf '%s\0' "$files" "$name" "$@" | git hash-object --stdin
}

find "$stamps" -type f -mtime +6 -delete 2>/dev/null || true # 7 days and older
if ! before=$(key "$@"); then
  would_run 'the tree cannot be read'
  echo "tree-stamp: cannot read the tree – $name runs" >&2
  "$@"
  exit
fi
stamp=$stamps/$name-$before
if [ "${TREE_STAMP:-on}" = off ]; then
  # This run decides again: when it fails, the stamp of an earlier pass must not stay.
  rm -f "$stamp"
elif [ -f "$stamp" ]; then
  echo "tree-stamp: $name passed on this tree at $(cat "$stamp") – skipped (TREE_STAMP=off runs it)"
  exit 0
fi
would_run 'no stamp for this tree'

"$@"

# A stamp says that every step saw this tree. The gate passed with or without one.
if [ "$(key "$@")" != "$before" ]; then
  echo "tree-stamp: the tree changed while $name ran – no stamp"
elif ! { mkdir -p "$stamps" && date '+%Y-%m-%d %H:%M' > "$stamp"; } 2>/dev/null; then
  echo "tree-stamp: no stamp for $name – cannot write $stamp" >&2
fi
