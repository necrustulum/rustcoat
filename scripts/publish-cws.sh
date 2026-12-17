#!/usr/bin/env bash
# Optional Chrome Web Store publish via the v2 API
# (https://developer.chrome.com/docs/webstore/using-api):
#   1. exchange the OAuth refresh token for an access token
#      (scope https://www.googleapis.com/auth/chromewebstore)
#   2. POST the ZIP to /upload/v2/publishers/{publisherId}/items/{extensionId}:upload
#   3. if uploadState is IN_PROGRESS, poll fetchStatus until it finishes
#   4. if CWS_PUBLISH=true, POST ...:publish to submit the new version for review
#
# Required environment:
#   CWS_CLIENT_ID, CWS_CLIENT_SECRET, CWS_REFRESH_TOKEN,
#   CWS_PUBLISHER_ID, CWS_EXTENSION_ID, CWS_PACKAGE (path to the ZIP)
# Optional: CWS_PUBLISH=true (otherwise only uploads; publish manually in the dashboard)
set -euo pipefail

: "${CWS_CLIENT_ID:?CWS_CLIENT_ID is required}"
: "${CWS_CLIENT_SECRET:?CWS_CLIENT_SECRET is required}"
: "${CWS_REFRESH_TOKEN:?CWS_REFRESH_TOKEN is required}"
: "${CWS_PUBLISHER_ID:?CWS_PUBLISHER_ID is required}"
: "${CWS_EXTENSION_ID:?CWS_EXTENSION_ID is required}"
: "${CWS_PACKAGE:?CWS_PACKAGE is required (path to ZIP)}"
[ -f "$CWS_PACKAGE" ] || { echo "ERROR: package not found: $CWS_PACKAGE" >&2; exit 1; }

json_field() {
  python3 -c 'import json,sys; d=json.load(sys.stdin); print(d.get(sys.argv[1], ""))' "$1"
}

echo "== Chrome Web Store: refresh access token"
token_json="$(curl -sS -f -X POST https://oauth2.googleapis.com/token \
  --data-urlencode "client_id=$CWS_CLIENT_ID" \
  --data-urlencode "client_secret=$CWS_CLIENT_SECRET" \
  --data-urlencode "refresh_token=$CWS_REFRESH_TOKEN" \
  --data-urlencode "grant_type=refresh_token")"
ACCESS_TOKEN="$(printf '%s' "$token_json" | json_field access_token)"
[ -n "$ACCESS_TOKEN" ] || { echo "ERROR: no access_token in token response" >&2; exit 1; }

api="https://chromewebstore.googleapis.com"
item="publishers/$CWS_PUBLISHER_ID/items/$CWS_EXTENSION_ID"

echo "== Chrome Web Store: upload $CWS_PACKAGE"
upload_json="$(curl -sS -f -X POST \
  -H "Authorization: Bearer $ACCESS_TOKEN" \
  -H "Content-Type: application/zip" \
  -T "$CWS_PACKAGE" \
  "$api/upload/v2/$item:upload")"
echo "$upload_json"
state="$(printf '%s' "$upload_json" | json_field uploadState)"
case "$state" in
  *FAIL*|*ERROR*) echo "ERROR: upload failed (uploadState=$state)" >&2; exit 1 ;;
esac

tries=0
status_json=""
while [ "$state" = "IN_PROGRESS" ] && [ "$tries" -lt 24 ]; do
  tries=$((tries + 1))
  sleep 5
  status_json="$(curl -sS -f -H "Authorization: Bearer $ACCESS_TOKEN" "$api/v2/$item:fetchStatus")"
  state="$(printf '%s' "$status_json" | json_field uploadState)"
  echo "fetchStatus[$tries]: uploadState=$state"
done

if [ "$state" = "IN_PROGRESS" ]; then
  echo "ERROR: upload still IN_PROGRESS after polling" >&2
  exit 1
fi
if [ -n "$status_json" ]; then
  echo "$status_json"
  if printf '%s' "$status_json" | grep -q 'itemError'; then
    echo "ERROR: Chrome Web Store reported itemError" >&2
    exit 1
  fi
fi

if [ "${CWS_PUBLISH:-false}" = "true" ]; then
  echo "== Chrome Web Store: publish (submit for review)"
  curl -sS -f -X POST \
    -H "Authorization: Bearer $ACCESS_TOKEN" \
    -H "Content-Type: application/json" \
    -d '{}' \
    "$api/v2/$item:publish"
  echo
else
  echo "== Chrome Web Store: upload done; CWS_PUBLISH is not true, skipping publish"
fi
