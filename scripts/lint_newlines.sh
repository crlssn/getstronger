#!/bin/bash
#
# Every tracked text file ends in a newline.
#
# POSIX terminates a line with one, so a file without it has a last line that
# tools are free not to read: Git marks it in every diff, and the next edit to
# that line arrives as a change to two.
#
# Git's own binary detection picks the files the rule applies to, so the check
# agrees with what a diff shows rather than with a list of extensions somebody
# has to keep. An empty file has no last line and is never listed.

set -uo pipefail

RED='\033[0;31m'
GREEN='\033[0;32m'
NO_COLOUR='\033[0m'

# Git resolves a pathspec against the current directory, so a run from a
# subdirectory would check that subtree and call the repository clean. The root
# is taken in its own step so that no repository at all fails here, rather than
# leaving 'git grep' to find nothing and the check to report a clean tree.
root=$(git rev-parse --show-toplevel) || exit 1
cd "$root" || exit 1

offenders=()
while IFS= read -r file; do
  # Command substitution strips trailing newlines and nothing else, so a file
  # already ending in one leaves this empty.
  [[ -n "$(tail -c 1 -- "$file")" ]] && offenders+=("$file")
done < <(git grep --files-with-matches -I '')

if ((${#offenders[@]} == 0)); then
  echo -e "✅  ${GREEN}Every tracked text file ends in a newline.${NO_COLOUR}"
  exit 0
fi

echo -e "⚠️ ${RED}No newline at end of file:${NO_COLOUR}"
printf '  %s\n' "${offenders[@]}"
echo "Append one to each with: printf '\\n' >> <file>"
exit 1
