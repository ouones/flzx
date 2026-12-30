#!/bin/sh
# Historical 1.1.0 database upgrade acceptance. Current personal-version code
# intentionally refuses unsupported old databases; this script is not current.
# No network namespaces or real nodes are required.
set -eu
root=$(CDPATH= cd -- "$(dirname -- "$0")/../../.." && pwd)
go_bin=${GO:-go}
out=${1:-}
geodb=${GEO_DB:-$root/go-backend/internal/geo/testdata/sample.mmdb}
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

mkdir -p "$work/old"
git -C "$root" archive 1.1.0 | tar -x -C "$work/old"
(cd "$work/old/go-backend" && "$go_bin" build -o "$work/paneld-1.1.0" ./cmd/paneld)
(cd "$root/go-backend" && "$go_bin" build -o "$work/paneld-current" ./cmd/paneld)
python3 "$root/tests/acceptance/history/upgrade_from_1.1.0_legacy.py" \
  --old-paneld "$work/paneld-1.1.0" --new-paneld "$work/paneld-current" \
  --geo-db "$geodb" --output "$out"
