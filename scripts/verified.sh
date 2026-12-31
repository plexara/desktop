#!/bin/sh
# Runs the gate, given as a command, and records which files it passed on. The record is the id of
# a git tree of the working folder, new files included. A hook that guards commits compares it.
set -eu

record=.claude/.last-verify-passed

tree() {
  directory=$(mktemp -d)
  git read-tree --index-output="$directory/index" HEAD
  GIT_INDEX_FILE="$directory/index" git add -A
  GIT_INDEX_FILE="$directory/index" git write-tree | cut -c1-16
  rm -rf "$directory"
}

rm -f "$record"
before=$(tree)
"$@"
if [ "$(tree)" != "$before" ]; then
  echo "The files changed while the gate ran, so it says nothing about them. Run it again." >&2
  exit 1
fi
mkdir -p .claude
echo "$before" > "$record"
