#!/bin/sh
# Invoke as an ordinary user. Only the fresh network namespace needs privileges.
set -eu
test "$(id -u)" != 0
sudo -n unshare --net sh -es -- "$(id -u)" "$(id -g)" "$1" "$2" <<'NS'
ip link set lo up
nft -f - <<'RULES'
table inet flzx_kernel {
 chain input {
  type filter hook input priority -150; policy accept;
  tcp dport 21001 counter
  tcp dport 21002 counter
  tcp dport 21003 counter
 }
 chain output {
  type filter hook output priority -150; policy accept;
  tcp sport 21001 counter
  tcp sport 21002 counter
  tcp sport 21003 counter
 }
}
RULES
REALM="$4" setpriv --reuid="$1" --regid="$2" --clear-groups "$3" -test.run '^TestNetworkValidation$/^two$' -test.v
nft list table inet flzx_kernel
NS
