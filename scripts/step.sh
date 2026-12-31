#!/bin/sh
# Runs one step of `make verify`. Steps run at the same time, so the output of each goes to a file:
# one line when it passes, all of it when it fails.
set -u
name=$1
shift
mkdir -p build/verify
log=build/verify/$name.log
start=$(date +%s)
if "$@" >"$log" 2>&1; then
  echo "ok    $name ($(($(date +%s) - start))s)"
else
  code=$?
  echo "FAIL  $name, exit $code"
  sed "s/^/  $name | /" "$log"
  exit "$code"
fi
