#!/usr/bin/env bash
# Print the release channel of a version: "stable" or "prerelease".
#
# Usage: scripts/release-channel.sh <version>
#
#   X.Y.Z        stable: may move what "latest" means on npm, GitHub and R2
#   X.Y.Z-<id>   prerelease: must leave every "latest" where it is
#
# Every release step asks this script, so the three places cannot disagree. Anything else,
# build metadata ("+...") included, is refused: a release never guesses its channel.
set -euo pipefail

VERSION="${1-}"
NUMBER='(0|[1-9][0-9]*)'
CORE="${NUMBER}\.${NUMBER}\.${NUMBER}"

if [[ "$VERSION" =~ ^${CORE}$ ]]; then
  echo stable
elif [[ "$VERSION" =~ ^${CORE}-[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*$ ]]; then
  echo prerelease
else
  echo "release-channel: not a release version: '${VERSION}'" >&2
  exit 1
fi
