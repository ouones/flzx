#!/usr/bin/env bash
# Run the real installer's backup and rollback paths without root or a service manager.
set -eo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

# Load the installer through its exit option. Never inherit an install request.
set --
SERVER_ADDR= SECRET= FLZX_KEEP_CONFIG=0
AGENT_ETC_ROOT="$work/etc"
SERVICE_MANAGER=systemd
source "$root/install.sh" <<<3 >/dev/null
[[ $INSTALL_DIR == "$work/etc/flzx-agent" ]]
set -u

chown() { :; }
nft() { :; }
pkill() { :; }
sleep() { :; }
# Exercise the real account handling, using only a temporary passwd fixture.
stat() {
  case "$2" in
    '%u:%a') printf '0:'; command stat -c '%a' "$3" ;;
    '%u:%g:%a:%h') printf '0:0:'; command stat -c '%a:%h' "$3" ;;
    '%s') command stat "$@" ;;
    *) exit 1 ;;
  esac
}
id() {
  local name uid gid
  while IFS=: read -r name _ uid gid _; do
    [[ $name == "${!#}" ]] || continue
    case "$1" in
      -u) echo "$uid" ;;
      -g|-G) echo "$gid" ;;
      -gn) echo "$name" ;;
    esac
    return 0
  done < "$AGENT_ETC_ROOT/passwd"
  return 1
}
useradd() {
  local name=${!#} uid
  case "$name" in
    flzx-agent) uid=801 ;;
    flzx-meter) uid=802 ;;
    flzx-realm) uid=803 ;;
    *) exit 1 ;;
  esac
  echo "$name:x:$uid:$uid::/nonexistent:/sbin/nologin" >> "$AGENT_ETC_ROOT/passwd"
}
userdel() {
  [[ $# == 1 && $1 =~ ^flzx-(agent|meter|realm)$ ]] || exit 1
  echo "$1" >> "$AGENT_ETC_ROOT/deleted"
}
addgroup() { exit 1; }
adduser() { exit 1; }
deluser() { exit 1; }
ensure_download_url_initialized() { :; }
install_realm_binary() { :; }
stage_agent_binary() { printf '#!/bin/sh\necho candidate\n' > "$1"; }
systemctl() {
  case "$1" in
    is-active) test -f "$work/active" ;;
    stop) rm -f "$work/active" ;;
    daemon-reload|enable) : ;;
    start)
      if cmp -s "$work/original" "$INSTALL_DIR/flzx-agent"; then
        touch "$work/active"
        return
      fi
      # First boot migrates only absent directories, then fails to start.
      for state in realm-state meter-state; do
        if [[ ! -d "$INSTALL_DIR/$state" ]]; then
          mkdir "$INSTALL_DIR/$state"
          echo partial > "$INSTALL_DIR/$state/value"
        fi
      done
      return 1 ;;
    *) echo "unexpected systemctl $*" >&2; exit 1 ;;
  esac
}

mkdir -p "$INSTALL_DIR" "$(dirname "$AGENT_SYSTEMD_SERVICE_FILE")"
touch "$AGENT_ETC_ROOT/passwd"
echo old-agent > "$work/original"
cp "$work/original" "$INSTALL_DIR/flzx-agent"
echo identity > "$INSTALL_DIR/config.json"
echo original-unit > "$AGENT_SYSTEMD_SERVICE_FILE"
touch "$work/active"

check_rollback() {
  if FLZX_KEEP_CONFIG=1 install_agent; then
    echo "unexpected upgrade success" >&2
    exit 1
  fi
  test -f "$work/active"
  cmp "$work/original" "$INSTALL_DIR/flzx-agent"
  grep -qx identity "$INSTALL_DIR/config.json"
  grep -qx original-unit "$AGENT_SYSTEMD_SERVICE_FILE"
}

check_rollback
for state in realm-state meter-state; do
  test ! -e "$INSTALL_DIR/$state"
  grep -qx partial "$INSTALL_DIR"/.failed-migration.*/"$state/value"
done

# A subsequent upgrade must retain state which already existed.
mkdir "$INSTALL_DIR/meter-state"
echo original-epoch > "$INSTALL_DIR/meter-state/value"
check_rollback
test ! -e "$INSTALL_DIR/realm-state"
grep -qx original-epoch "$INSTALL_DIR/meter-state/value"
echo "Agent rollback checks passed"

# Both service managers are simulated, including the independent updater.
# Do not query the host's service list, manipulate accounts or access a network.
fake_service() {
  local name=$1 action=$2
  [[ $name == flzx-agent || $name == flzx-updater ]] || exit 1
  case "$action" in
    enable) touch "$work/$name.enabled" ;;
    disable) rm -f "$work/$name.enabled" ;;
    status) test -e "$work/$name.active" ;;
    stop) rm -f "$work/$name.active" ;;
    start)
      if [[ $name == flzx-updater && -e "$work/fail-updater" ]]; then
        rm "$work/fail-updater"
        return 1
      fi
      touch "$work/$name.active" ;;
    *) exit 1 ;;
  esac
}
systemctl() {
  case "$1" in
    list-units|daemon-reload) : ;;
    is-active) fake_service "${!#}" status ;;
    *) fake_service "$2" "$1" ;;
  esac
}
rc-service() { fake_service "$1" "$2"; }
rc-update() {
  case "$1" in
    add) fake_service "$2" enable ;;
    del) fake_service "$2" disable ;;
    *) exit 1 ;;
  esac
}
for SERVICE_MANAGER in systemd openrc; do
  AGENT_ETC_ROOT="$work/$SERVICE_MANAGER/etc"
  resolve_agent_installation
  [[ $INSTALL_DIR == "$work/$SERVICE_MANAGER/etc/flzx-agent" ]]
  agent_file=$(agent_service_file_path)
  updater_file=$(updater_service_file_path)

  # This user predates installation. Its name alone must not confer ownership.
  mkdir -p "$AGENT_ETC_ROOT"
  useradd flzx-meter
  SERVER_ADDR=https://example.invalid SECRET=sample install_agent
  accounts="$INSTALL_DIR/.managed-accounts"
  grep -Fxq flzx-agent:801:801 "$accounts"
  grep -Fxq flzx-realm:803:803 "$accounts"
  test "$(wc -l < "$accounts")" -eq 2
  cp "$accounts" "$work/saved-accounts"
  for name in flzx-agent flzx-updater; do
    test -e "$work/$name.active"
    test -e "$work/$name.enabled"
  done
  if [[ $SERVICE_MANAGER == systemd ]]; then
    grep -Fxq "ExecStart=$INSTALL_DIR/flzx-agent -updater" "$updater_file"
    grep -Fxq 'NoNewPrivileges=yes' "$updater_file"
    if grep -Eq 'CAP_NET_ADMIN|^PartOf=' "$updater_file"; then
      echo "updater must not manage the network or stop with the agent" >&2
      exit 1
    fi
  else
    test -x "$updater_file"
    grep -Fxq 'command_args="-updater"' "$updater_file"
    grep -Fxq 'pidfile="/run/${RC_SVCNAME}.pid"' "$updater_file"
  fi
  echo old-updater > "$updater_file"
  echo old-agent > "$agent_file"
  echo old-version > "$INSTALL_DIR/flzx-agent"
  echo prior > "$INSTALL_DIR/.agent-previous"
  echo status > "$INSTALL_DIR/.update.json"

  # Manual upgrade/uninstall must leave both running services undisturbed
  # while an online transaction holds the same inode lock.
  (
    exec 8>>"$INSTALL_DIR/.update.lock"
    flock -n 8
    if FLZX_KEEP_CONFIG=1 install_agent || uninstall_agent <<<y; then
      echo "manual operation ignored the running update" >&2
      exit 1
    fi
    test -e "$work/flzx-updater.active"
    test -e "$work/flzx-agent.active"
    grep -Fxq old-version "$INSTALL_DIR/flzx-agent"
  )

  # A failed updater start restores the Agent, both units and the rollback
  # target. On a successful retry, the superseded rollback point is removed.
  touch "$work/fail-updater"
  if FLZX_KEEP_CONFIG=1 install_agent; then
    echo "unexpected success with a broken updater" >&2
    exit 1
  fi
  test ! -e "$work/fail-updater"
  test -e "$work/flzx-updater.active"
  test -e "$work/flzx-agent.active"
  grep -Fxq old-version "$INSTALL_DIR/flzx-agent"
  grep -Fxq old-updater "$updater_file"
  grep -Fxq old-agent "$agent_file"
  grep -Fxq prior "$INSTALL_DIR/.agent-previous"
  grep -Fxq status "$INSTALL_DIR/.update.json"

  # An existing Agent may have been installed before the updater existed.
  # If bootstrap fails, leave no newly enabled root service or partial unit.
  rm "$updater_file" "$work/flzx-updater.active" "$work/flzx-updater.enabled"
  touch "$work/fail-updater"
  if FLZX_KEEP_CONFIG=1 install_agent; then
    echo "unexpected success during first updater installation" >&2
    exit 1
  fi
  test ! -e "$work/fail-updater"
  test ! -e "$updater_file"
  test ! -e "$work/flzx-updater.enabled"
  test -e "$work/flzx-agent.active"
  grep -Fxq old-version "$INSTALL_DIR/flzx-agent"
  FLZX_KEEP_CONFIG=1 install_agent
  test ! -e "$INSTALL_DIR/.update.json"
  test ! -e "$INSTALL_DIR/.agent-previous"
  grep -Fq sample "$INSTALL_DIR/config.json"
  cmp "$accounts" "$work/saved-accounts"
  # Neither a second hard link nor duplicate identities are trusted.
  ln "$accounts" "$work/linked"
  remove_service_accounts
  test ! -e "$AGENT_ETC_ROOT/deleted"
  rm "$work/linked"
  echo flzx-agent:801:801 >> "$accounts"
  if [[ $SERVICE_MANAGER == systemd ]]; then
    sed -i 's/:803:803:/:903:903:/' "$AGENT_ETC_ROOT/passwd"
  else
    sed -i '/flzx-realm/s|/sbin/nologin|/bin/sh|' "$AGENT_ETC_ROOT/passwd"
  fi
  remove_service_accounts
  test ! -e "$AGENT_ETC_ROOT/deleted"
  cp "$work/saved-accounts" "$accounts"
  uninstall_agent <<<y
  test "$(cat "$AGENT_ETC_ROOT/deleted")" = flzx-agent
  test ! -e "$INSTALL_DIR"
  test ! -e "$updater_file"
  test ! -e "$agent_file"
  for name in flzx-agent flzx-updater; do
    test ! -e "$work/$name.active"
    test ! -e "$work/$name.enabled"
  done
  echo "$SERVICE_MANAGER updater lifecycle passed"
done

# Never claim success if removing the data directory fails.
mkdir -p "$INSTALL_DIR"
(
  rm() { [[ $1 == -rf && $2 == "$INSTALL_DIR" ]] && return 1; command rm "$@"; }
  if uninstall_agent <<<y > "$work/uninstall-error" 2>&1; then
    echo "uninstall reported success without deleting the data directory" >&2
    exit 1
  fi
  grep -q '未能删除安装目录' "$work/uninstall-error"
)
