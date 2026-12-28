#!/bin/sh
# Download and verify the pinned DB-IP Country Lite MMDB used by the panel image.
set -eu

version=2026-12
archive_sha256=377db6bea7629904eace4bfc84291d1bf9008bc05c71a1b24af2ffa37b10c521
mmdb_sha256=83d74f5ddede7aa8a842e4025318f5428e06db969593a9210b92c80b17c09c1d
out_dir=${1:?output directory required}

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

url="https://download.db-ip.com/free/dbip-country-lite-${version}.mmdb.gz"
curl --proto '=https' --proto-redir '=https' --retry 3 --retry-delay 2 -fsSL "$url" -o "$work/country.mmdb.gz"
printf '%s  %s\n' "$archive_sha256" "$work/country.mmdb.gz" | sha256sum -c -
gzip -dc "$work/country.mmdb.gz" > "$work/country.mmdb"
printf '%s  %s\n' "$mmdb_sha256" "$work/country.mmdb" | sha256sum -c -
mkdir -p "$out_dir"
cp "$work/country.mmdb" "$out_dir/country.mmdb"
chmod 0644 "$out_dir/country.mmdb"
