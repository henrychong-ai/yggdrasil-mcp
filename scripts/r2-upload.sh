#!/usr/bin/env bash
# Upload a built release to the R2 mirror (packages.henrychong.com/yggdrasil-mcp/).
#
# Usage: R2_ENDPOINT=<url> scripts/r2-upload.sh <version>      (from the repo root)
#
#   every release    the versioned .mcpb and .zip with their .sha256 sidecars
#   stable only      then the "latest" copies and sidecars, SHA256SUMS and install.html
#
# A pre-release therefore changes nothing that a public "latest" link serves. The versioned
# files go first, so a failed upload cannot leave "latest" ahead of them. Re-running is safe.
#
# Requires the AWS CLI with credentials for the bucket. CI runs this in `release-mcpb`.
set -euo pipefail

VERSION="${1:?usage: scripts/r2-upload.sh <version>}"
: "${R2_ENDPOINT:?R2_ENDPOINT is not set}"
CHANNEL="$(bash "$(dirname "${BASH_SOURCE[0]}")/release-channel.sh" "$VERSION")"

BASE_URL="https://packages.henrychong.com/yggdrasil-mcp"
IMMUTABLE="public, max-age=31536000, immutable"
SHORT="public, max-age=300"
MCPB="yggdrasil-mcp-${VERSION}.mcpb"
ZIP="yggdrasil-mcp-${VERSION}.zip"

# local path | name on R2 | content type | cache control
UPLOADS=(
  "dist-mcpb/${MCPB}|${MCPB}|application/zip|${IMMUTABLE}"
  "dist-mcpb/${MCPB}.sha256|${MCPB}.sha256|text/plain|${IMMUTABLE}"
  "dist-cowork/${ZIP}|${ZIP}|application/zip|${IMMUTABLE}"
  "dist-cowork/${ZIP}.sha256|${ZIP}.sha256|text/plain|${IMMUTABLE}"
)
if [ "$CHANNEL" = stable ]; then
  UPLOADS+=(
    "dist-mcpb/${MCPB}|yggdrasil-mcp-latest.mcpb|application/zip|${SHORT}"
    "dist-mcpb/yggdrasil-mcp-latest.mcpb.sha256|yggdrasil-mcp-latest.mcpb.sha256|text/plain|${SHORT}"
    "dist-cowork/${ZIP}|yggdrasil-mcp-latest.zip|application/zip|${SHORT}"
    "dist-cowork/yggdrasil-mcp-latest.zip.sha256|yggdrasil-mcp-latest.zip.sha256|text/plain|${SHORT}"
    "SHA256SUMS|SHA256SUMS|text/plain|${SHORT}"
    # The install page describes the current tools, so it ships with them.
    "mcpb/install.html|install.html|text/html; charset=utf-8|${SHORT}"
  )
fi

# Check every file before the first upload.
for upload in "${UPLOADS[@]}"; do
  file="${upload%%|*}"
  [ -f "$file" ] || { echo "r2-upload: missing $file; nothing uploaded" >&2; exit 1; }
done

echo "Uploading v${VERSION} (${CHANNEL}) to R2"
for upload in "${UPLOADS[@]}"; do
  IFS='|' read -r file name type cache <<<"$upload"
  aws s3 cp "$file" "s3://packages/yggdrasil-mcp/${name}" \
    --endpoint-url "$R2_ENDPOINT" --content-type "$type" --cache-control "$cache"
  echo "✅ ${BASE_URL}/${name}"
done
[ "$CHANNEL" = stable ] || echo "Pre-release: the latest downloads, SHA256SUMS and install.html were left alone."
