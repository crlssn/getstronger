#!/bin/bash
#
# Audit the JavaScript lockfile in the current directory.
#
# A high or critical advisory in a production dependency ships to athletes, so
# it fails the run. An advisory anywhere else sits in dev or build tooling: it
# is reported, as an Actions annotation in CI, and the run passes.

set -uo pipefail

bun audit --prod --audit-level=high || exit 1

if ! bun audit; then
  message="Dev dependencies in $(basename "$PWD") carry advisories; 'bun audit' there lists them."
  if [[ "${GITHUB_ACTIONS:-}" == "true" ]]; then
    echo "::warning::$message"
  else
    echo "⚠️  $message"
  fi
fi

exit 0
