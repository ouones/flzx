#!/bin/sh
# Historical pre-personal-version Realm + billing acceptance; not valid for
# the current single-admin, real-traffic API.
# Requires: Linux user+network namespaces, ip, nftables, go, python3, and a
# verified Realm 2.9.6 binary (REALM=/path/to/realm, SHA256
# 6a1733bfc51e3d19743757ca08f4c81f36afe7972eab0607bef264fc99064208).
set -eu
root=$(CDPATH= cd -- "$(dirname -- "$0")/../../.." && pwd)
go_bin=${GO:-go}
: "${REALM:?set REALM to the verified realm 2.9.6 executable}"
out=${1:-}
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

(cd "$root/go-backend" && "$go_bin" build -o "$work/paneld" ./cmd/paneld)
printf '{"Replace":{"%s/go-agent/internal/agent/acceptance_node_test.go":"%s/tests/acceptance/node_helper_test.go"}}\n' \
  "$root" "$root" > "$work/overlay.json"
(cd "$root/go-agent" && "$go_bin" test -c -overlay="$work/overlay.json" ./internal/agent -o "$work/node.test")

geodb=${GEO_DB:-}
unshare --user --net --map-root-user --fork env FLZX_ACCEPTANCE_NS=1 python3 "$root/tests/acceptance/history/panel_billing_legacy.py" \
  --paneld "$work/paneld" --node-bin "$work/node.test" --realm "$REALM" --geo-db "$geodb" --output "$out"
