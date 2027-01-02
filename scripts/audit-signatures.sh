#!/bin/sh
# Checks the registry signatures and attestations of the dependencies. Now and then the registry
# answers a request with text in the place of JSON, which says nothing about a package. Only then it
# asks again, twice at most. Every other failure, and a third one, fails the step. Each try has an
# empty cache, because npm keeps such an answer for a year.
set -u
directory=$(mktemp -d) || exit 1
trap 'rm -rf "$directory"' EXIT
log=$directory/log

for try in 1 2 3; do
  npm audit signatures --cache "$directory/$try" >"$log" 2>&1
  code=$?
  cat "$log"
  [ "$code" -ne 0 ] || exit 0
  grep -q '^npm error invalid json response body at https://registry\.npmjs\.org/' "$log" || break
  echo "The registry gave no answer that can be read (try $try of 3)."
  sleep "${PAUSE:-5}"
done
exit "$code"
