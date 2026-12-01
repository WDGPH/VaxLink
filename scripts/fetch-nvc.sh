#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
OUT_FILE="${1:-$ROOT_DIR/apps/extension/nvc_bundle.json}"
URL="https://nvc-cnv.canada.ca/fhir/v2/Bundle/NVC"

mkdir -p "$(dirname "$OUT_FILE")"
TEMP_FILE=$(mktemp "${OUT_FILE}.XXXXXX")
trap 'rm -f -- "$TEMP_FILE"' EXIT

echo "Downloading NVC bundle..."
STATUS=$(curl --fail --silent --show-error --connect-timeout 15 --max-time 120 \
  --header "Accept: application/json+fhir" \
  --header "Cache-Control: no-cache" \
  --header "x-app-desc: PHAC NVC Client" \
  "$URL" \
  --output "$TEMP_FILE" --write-out '%{http_code}')
if [[ "$STATUS" != 200 ]]; then
  echo "NVC server returned HTTP $STATUS" >&2
  exit 1
fi
mv -- "$TEMP_FILE" "$OUT_FILE"

echo "Saved bundle to: $OUT_FILE"

