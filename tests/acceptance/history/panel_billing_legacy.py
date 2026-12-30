#!/usr/bin/env python3
"""Historical pre-personal-version Realm + panel billing acceptance.

This script only covers the retired multi-user/billing API. It is archived and
does not validate the current FLZX personal version. Run through
tests/acceptance/history/run_panel_billing_legacy.sh (it creates an outer rootless
user+network namespace, builds the panel and the overlay agent helper, and
passes the paths). The script creates two nested network namespaces so each
simulated node has its own nftables table, connects them to the panel through a
Linux bridge, and drives real TCP traffic through real Realm listeners.

Covered scenarios:
  ordinary ratio 1, zero ratio, unidirectional x2, bidirectional, shared
  downstream through two upstream rules, PROXY v1 header, closed downstream
  chain (upstream ok + downstream failed), quota exhaustion + paused latency,
  and manual refresh rate limiting.
"""
import argparse
import json
import os
import re
import shutil
import socket
import sqlite3
import subprocess
import sys
import tempfile
import threading
import time
import urllib.request
from pathlib import Path

ENTRY_A = "198.51.100.10"
ENTRY_B = "198.51.100.11"
TARGET = "198.51.100.12"
BRIDGE_IP = "10.200.0.1"
NODE_IPS = {"node-a": ("10.200.0.11", ENTRY_A), "node-b": ("10.200.0.12", ENTRY_B)}
PANEL_PORT = 16365
QUOTA_PAYLOAD = 600 * 1024


def run(cmd, **kwargs):
    return subprocess.run(cmd, shell=isinstance(cmd, str), check=True, text=True, **kwargs)


def wait_port(port, timeout=20):
    end = time.time() + timeout
    while time.time() < end:
        try:
            with socket.create_connection(("127.0.0.1", port), timeout=0.5):
                return True
        except OSError:
            time.sleep(0.1)
    return False


class Client:
    def __init__(self, port):
        self.port = port
        self.cookie = None

    def post(self, path, body=None):
        url = f"http://127.0.0.1:{self.port}/api/v1/{path}"
        headers = {
            "Content-Type": "application/json",
            "Origin": f"http://127.0.0.1:{self.port}",
            "X-FLZX-Browser": "1",
        }
        if self.cookie:
            headers["Cookie"] = self.cookie
        req = urllib.request.Request(
            url,
            data=json.dumps(body if body is not None else {}).encode(),
            headers=headers,
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=30) as resp:
            if resp.headers.get("Set-Cookie", "").startswith("__Host-flzx="):
                self.cookie = resp.headers["Set-Cookie"].split(";", 1)[0]
            return json.loads(resp.read().decode())

    def ok(self, path, body=None):
        out = self.post(path, body)
        if out.get("code") != 0:
            raise RuntimeError(f"{path} failed: {out}")
        return out

    def login(self, user, password):
        return self.ok("user/login", {"username": user, "password": password})


def parse_nft(raw):
    counters = {}
    cur = None
    for line in raw.splitlines():
        m = re.match(r"\s*counter (in|out)_(\d+)_(tcp|udp)", line)
        if m:
            cur = (m.group(1), int(m.group(2)), m.group(3))
            counters.setdefault(cur, 0)
            continue
        m = re.search(r"bytes (\d+)", line)
        if m and cur:
            counters[cur] = int(m.group(1))
    by_forward = {}
    for (direction, inbound_id, _proto), byte_count in counters.items():
        forward_id = inbound_id - (1 << 40)
        item = by_forward.setdefault(forward_id, {"in": 0, "out": 0})
        item["in" if direction == "in" else "out"] += byte_count
    return by_forward


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--paneld", required=True)
    parser.add_argument("--node-bin", required=True)
    parser.add_argument("--realm", required=True)
    parser.add_argument("--geo-db", default="")
    parser.add_argument("--output", default="")
    args = parser.parse_args()
    if os.environ.get("FLZX_ACCEPTANCE_NS") != "1":
        raise SystemExit("run through tests/acceptance/history/run_panel_billing_legacy.sh (rootless network namespace)")

    work = Path(tempfile.mkdtemp(prefix="flzx-accept-"))
    parent_log = open(work / "panel.log", "w")
    holders = {}
    procs = []
    log_files = []
    stop_sinks = False
    failures = []

    def sh(cmd):
        return run(cmd)

    def db_one(sql, params=()):
        con = sqlite3.connect(str(work / "panel.db"), timeout=5)
        try:
            return con.execute(sql, params).fetchone()
        finally:
            con.close()

    def node_nft(holder_pid):
        out = subprocess.run(
            ["nsenter", "-t", str(holder_pid), "-n", "nft", "list", "counters", "table", "inet", "flzx_kernel"],
            capture_output=True, text=True,
        )
        return parse_nft(out.stdout)

    env = os.environ.copy()
    for key in ("HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "http_proxy", "https_proxy", "all_proxy"):
        env.pop(key, None)
    env.update({
        "SERVER_ADDR": f"0.0.0.0:{PANEL_PORT}",
        "DB_PATH": str(work / "panel.db"),
        "JWT_SECRET": "acceptance-secret-0123456789abcdef",
        "FLZX_INIT_ADMIN_USER": "acceptance-admin",
        "FLZX_INIT_ADMIN_PASSWORD": "acceptance-pass-123",
        "FLZX_GEO_DB_PATH": args.geo_db,
        "TZ": "UTC",
    })

    try:
        # Outer network namespace: panel + sinks + bridge.
        sh("ip link set lo up")
        sh(f"ip addr add {TARGET}/32 dev lo")
        sh("ip link add br0 type bridge")
        sh(f"ip addr add {BRIDGE_IP}/24 dev br0")
        sh("ip link set br0 up")
        for idx, (name, (veth_ip, pub_ip)) in enumerate(NODE_IPS.items()):
            holder = subprocess.Popen(["unshare", "--net", "sleep", "600"])
            holders[name] = holder
            time.sleep(0.25)
            peer, host_end = f"veth{idx}", f"vethp{idx}"
            sh(f"ip link add {host_end} type veth peer name {peer}")
            sh(f"ip link set {host_end} master br0")
            sh(f"ip link set {host_end} up")
            sh(f"ip link set {peer} netns {holder.pid}")
            other_name = "node-b" if name == "node-a" else "node-a"
            other_veth, other_pub = NODE_IPS[other_name]
            sh(
                f"nsenter -t {holder.pid} -n sh -ec 'ip link set lo up; ip link set {peer} up; "
                f"ip addr add {veth_ip}/24 dev {peer}; ip addr add {pub_ip}/32 dev lo; "
                f"ip route add default via {BRIDGE_IP}; ip route add {other_pub}/32 via {other_veth}'"
            )
            sh(f"ip route add {pub_ip}/32 via {veth_ip}")

        panel = subprocess.Popen([args.paneld], env=env, stdout=parent_log, stderr=subprocess.STDOUT)
        procs.append(panel)
        if not wait_port(PANEL_PORT):
            raise RuntimeError("panel did not start")

        admin = Client(PANEL_PORT)
        admin.login("acceptance-admin", "acceptance-pass-123")

        for name, (_, ip) in NODE_IPS.items():
            admin.ok("node/create", {
                "name": name,
                "serverIp": ip,
                "serverIpV4": ip,
                "port": "1000-65535",
                "tcpListenAddr": ip,
                "udpListenAddr": ip,
            })
        con = sqlite3.connect(str(work / "panel.db"), timeout=5)
        node_rows = con.execute("select id,name,secret from node order by id").fetchall()
        con.close()
        node_ids = {name: nid for nid, name, _ in node_rows}

        for nid, name, secret in node_rows:
            kdir = work / f"kernel-{nid}"
            bdir = kdir / "realm" / "bin" / "2.9.6"
            bdir.mkdir(parents=True)
            shutil.copy2(args.realm, bdir / "realm")
            os.chmod(bdir / "realm", 0o755)
            nenv = env.copy()
            nenv.update({
                "FLZX_PANEL_ADDR": f"https://{BRIDGE_IP}:{PANEL_PORT}",
                "FLZX_NODE_SECRET": secret,
                "FLZX_KERNEL_DIR": str(kdir),
                "FLZX_AGENT_CONTAINER": "1",
                "PATH": "/usr/sbin:/usr/bin:/sbin:/bin",
            })
            log = open(work / f"{name}.log", "w")
            log_files.append(log)
            cmd = ["nsenter", "-t", str(holders[name].pid), "-n", "--", args.node_bin, "-test.run", "^TestAcceptanceNode$", "-test.v"]
            procs.append(subprocess.Popen(cmd, env=nenv, stdout=log, stderr=subprocess.STDOUT))

        deadline = time.time() + 20
        while time.time() < deadline:
            rows = admin.ok("node/list")["data"]
            if len(rows) == 2 and all(r["status"] == 1 for r in rows):
                break
            time.sleep(0.2)
        else:
            raise RuntimeError("nodes did not come online")

        sink_stats = {}

        def echo_sink(port, tag):
            sock = socket.socket()
            sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            sock.bind((TARGET, port))
            sock.listen()
            sock.settimeout(0.2)
            stats = {"connections": 0, "bytes": 0}
            sink_stats[tag] = stats

            def handle(conn):
                try:
                    stats["connections"] += 1
                    while True:
                        data = conn.recv(65536)
                        if not data:
                            break
                        stats["bytes"] += len(data)
                        conn.sendall(data)
                finally:
                    conn.close()

            while not stop_sinks:
                try:
                    conn, _ = sock.accept()
                except socket.timeout:
                    continue
                except OSError:
                    break
                threading.Thread(target=handle, args=(conn,), daemon=True).start()
            sock.close()

        def proxy_sink(port):
            sock = socket.socket()
            sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            sock.bind((TARGET, port))
            sock.listen()
            sock.settimeout(0.2)
            stats = {"connections": 0, "bytes": 0, "header": ""}
            sink_stats["proxy"] = stats

            def handle(conn):
                try:
                    stats["connections"] += 1
                    conn.settimeout(2)
                    # PROXY header and payload may arrive in separate reads.
                    data = b""
                    while len(data) < 2039:
                        try:
                            chunk = conn.recv(65536)
                        except socket.timeout:
                            break
                        if not chunk:
                            break
                        data += chunk
                    stats["bytes"] += len(data)
                    if not stats["header"]:
                        stats["header"] = data.split(b"\r\n", 1)[0].decode("latin1")
                    conn.sendall(b"ok")
                except Exception as exc:
                    stats["error"] = str(exc)
                finally:
                    conn.close()

            while not stop_sinks:
                try:
                    conn, _ = sock.accept()
                except socket.timeout:
                    continue
                except OSError:
                    break
                threading.Thread(target=handle, args=(conn,), daemon=True).start()
            sock.close()

        sink_ports = [
            (22001, "ordinary"), (22002, "zero"), (22003, "uni"), (22004, "bi"),
            (22005, "shared"), (22006, "proxy"), (22009, "quota"),
        ]
        for port, tag in sink_ports:
            if tag == "proxy":
                threading.Thread(target=proxy_sink, args=(port,), daemon=True).start()
            else:
                threading.Thread(target=echo_sink, args=(port, tag), daemon=True).start()
        time.sleep(0.3)

        def tunnel(name, node, flow, ratio):
            admin.ok("tunnel/create", {
                "name": name, "type": 1, "flow": flow, "trafficRatio": ratio,
                "inNodeId": [{"nodeId": node}],
            })
            return db_one("select id from tunnel where name=?", (name,))[0]

        t_ord = tunnel("ordinary", node_ids["node-a"], 1, 1)
        t_zero = tunnel("zero", node_ids["node-a"], 1, 0)
        t_uni = tunnel("unidirectional", node_ids["node-a"], 1, 2)
        t_bi = tunnel("bidirectional", node_ids["node-a"], 2, 1)
        t_sh_up = tunnel("shared-up", node_ids["node-a"], 1, 1)
        t_sh_down = tunnel("shared-down", node_ids["node-b"], 1, 1)
        t_proxy = tunnel("proxy", node_ids["node-a"], 1, 1)
        t_cl_up = tunnel("closed-up", node_ids["node-a"], 1, 1)
        t_cl_down = tunnel("closed-down", node_ids["node-b"], 1, 1)
        t_quota = tunnel("quota", node_ids["node-a"], 1, 1)

        all_alice = [t_ord, t_zero, t_uni, t_bi, t_sh_up, t_sh_down, t_proxy, t_cl_up, t_cl_down]
        admin.ok("user/create", {
            "user": "alice", "pwd": "alicepass123", "status": 1, "expTime": 0,
            "flow": 0, "flowMiB": 100, "flowResetTime": 1, "num": 50, "tunnelIds": all_alice,
        })
        admin.ok("user/create", {
            "user": "bob", "pwd": "bobpass1234", "status": 1, "expTime": 0,
            "flow": 0, "flowMiB": 1, "flowResetTime": 1, "num": 5, "tunnelIds": [t_quota],
        })
        alice = Client(PANEL_PORT)
        alice.login("alice", "alicepass123")
        bob = Client(PANEL_PORT)
        bob.login("bob", "bobpass1234")

        def forward(client, name, tunnel_id, remote, port, **extra):
            body = {
                "name": name, "tunnelId": tunnel_id, "remoteAddr": remote,
                "inPort": port, "strategy": "round", **extra,
            }
            out = client.ok("forward/create", body)
            if out.get("data", {}).get("warnings"):
                failures.append(f"forward {name} warnings: {out['data']['warnings']}")
            return db_one("select id from forward where name=?", (name,))[0]

        r_ord = forward(alice, "ordinary", t_ord, f"{TARGET}:22001", 31001)
        r_zero = forward(alice, "zero-ratio", t_zero, f"{TARGET}:22002", 31002)
        r_uni = forward(alice, "unidirectional", t_uni, f"{TARGET}:22003", 31003)
        r_bi = forward(alice, "bidirectional", t_bi, f"{TARGET}:22004", 31004)
        r_sh1 = forward(alice, "shared-up-1", t_sh_up, f"{ENTRY_B}:32001", 31005)
        r_sh2 = forward(alice, "shared-up-2", t_sh_up, f"{ENTRY_B}:32001", 31006)
        r_shd = forward(admin, "shared-down", t_sh_down, f"{TARGET}:22005", 32001)
        r_proxy = forward(alice, "proxy-rule", t_proxy, f"{TARGET}:22006", 31007, proxyProtocolSend=1)
        r_clu = forward(alice, "closed-up", t_cl_up, f"{ENTRY_B}:32002", 31008)
        r_cld = forward(admin, "closed-down", t_cl_down, f"{TARGET}:22007", 32002)
        r_quota = forward(bob, "quota-rule", t_quota, f"{TARGET}:22009", 31009)

        def send(port, size=1000):
            conn = socket.create_connection((ENTRY_A, port), timeout=5)
            conn.settimeout(5)
            conn.sendall(b"z" * size)
            got = 0
            while got < size:
                chunk = conn.recv(65536)
                if not chunk:
                    break
                got += len(chunk)
            conn.close()
            return got

        send(31001, 1000)
        send(31002, 1000)
        send(31003, 1000)
        send(31004, 1000)
        send(31005, 500)
        send(31006, 700)
        send(31007, 2000)
        try:
            conn = socket.create_connection((ENTRY_A, 31008), timeout=5)
            conn.settimeout(1)
            conn.sendall(b"q" * 100)
            try:
                conn.recv(1000)
            except Exception:
                pass
            conn.close()
        except Exception as exc:
            failures.append(f"closed chain client: {exc}")
        send(31009, QUOTA_PAYLOAD)

        # Wait for the panel's 15s kernel poll, capturing quota counters before
        # quota exhaustion removes the rule and resets its nft table.
        specs = {
            r_ord: ("ordinary", 1, 1.0, "alice"),
            r_zero: ("zero", 1, 0.0, "alice"),
            r_uni: ("uni", 1, 2.0, "alice"),
            r_bi: ("bi", 2, 1.0, "alice"),
            r_sh1: ("shared-up-1", 1, 1.0, "alice"),
            r_sh2: ("shared-up-2", 1, 1.0, "alice"),
            r_shd: ("shared-down", 1, 1.0, "admin"),
            r_proxy: ("proxy", 1, 1.0, "alice"),
            r_clu: ("closed-up", 1, 1.0, "alice"),
            r_cld: ("closed-down", 1, 1.0, "admin"),
            r_quota: ("quota", 1, 1.0, "bob"),
        }
        quota_nft_before_pause = {"in": 0, "out": 0}
        final_nft = {}
        forward_rows = []
        deadline = time.time() + 27
        while time.time() < deadline:
            time.sleep(0.5)
            merged = {"in": 0, "out": 0}
            per_node = {}
            for name, holder in holders.items():
                per_node[name] = node_nft(holder.pid)
            for data in per_node.values():
                for fid, counts in data.items():
                    item = merged.setdefault(fid, {"in": 0, "out": 0})
                    item["in"] += counts["in"]
                    item["out"] += counts["out"]
            q = merged.get(r_quota)
            if q and (q["in"] or q["out"]):
                quota_nft_before_pause = dict(q)
            final_nft = merged
            forward_rows = admin.ok("forward/list")["data"]
            by_id = {f["id"]: f for f in forward_rows}
            all_billed = all(by_id.get(fid, {}).get("rawInFlow", 0) + by_id.get(fid, {}).get("rawOutFlow", 0) > 0 for fid in specs)
            if all_billed and by_id.get(r_quota, {}).get("status") == 0:
                break
        # Give enforcement's realm sync a moment to finish.
        time.sleep(1.5)
        forward_rows = admin.ok("forward/list")["data"]
        by_id = {f["id"]: f for f in forward_rows}
        final_nft = {}
        for name, holder in holders.items():
            data = node_nft(holder.pid)
            for fid, counts in data.items():
                item = final_nft.setdefault(fid, {"in": 0, "out": 0})
                item["in"] += counts["in"]
                item["out"] += counts["out"]

        forward_result = {}
        alice_billed_total = 0
        for fid, (tag, flow, ratio, owner) in specs.items():
            f = by_id[fid]
            raw = final_nft.get(fid, {"in": 0, "out": 0})
            if fid == r_quota and raw["in"] == 0 and raw["out"] == 0:
                raw = quota_nft_before_pause
            mult = 2 if flow == 2 else 1
            expect_in = int(raw["in"] * ratio) * mult if ratio > 0 else 0
            expect_out = int(raw["out"] * ratio) * mult if ratio > 0 else 0
            # Real traffic ignores settlement ratio and direction multiplier.
            ok = (
                f["rawInFlow"] == raw["in"]
                and f["rawOutFlow"] == raw["out"]
                and f["inFlow"] == raw["in"]
                and f["outFlow"] == raw["out"]
            )
            if owner == "alice":
                alice_billed_total += expect_in + expect_out
            forward_result[tag] = {
                "id": fid, "status": f["status"],
                "inFlow": f["inFlow"], "outFlow": f["outFlow"],
                "rawInFlow": f["rawInFlow"], "rawOutFlow": f["rawOutFlow"],
                "nftIn": raw["in"], "nftOut": raw["out"],
                "expectIn": raw["in"], "expectOut": raw["out"],
                "billedIn": expect_in, "billedOut": expect_out,
                "ok": ok,
            }
            if not ok:
                failures.append(f"real flow mismatch {tag}: {forward_result[tag]}")

        if forward_result["quota"]["status"] != 0:
            failures.append("quota rule was not paused")
        if forward_result["zero"]["inFlow"] <= 0 or forward_result["zero"]["billedIn"] != 0:
            failures.append("zero ratio changed real traffic or billing identity")
        if forward_result["shared-up-1"]["rawInFlow"] <= 0 or forward_result["shared-up-2"]["rawInFlow"] <= 0:
            failures.append("shared upstream traffic missing")
        if forward_result["shared-down"]["rawInFlow"] <= forward_result["shared-up-1"]["rawInFlow"] or forward_result["shared-down"]["rawInFlow"] <= forward_result["shared-up-2"]["rawInFlow"]:
            failures.append("shared downstream did not carry both upstream flows")

        # Verify per-server and per-tunnel cumulative real bytes plus the
        # scoped 24h history series, then a scoped manual reset.
        node_rows = admin.ok("node/list")["data"]
        tunnel_rows = admin.ok("tunnel/list")["data"]
        node_by_id = {row["id"]: row for row in node_rows}
        tunnel_by_id = {row["id"]: row for row in tunnel_rows}
        for fid, (tag, flow, ratio, owner) in specs.items():
            f = by_id[fid]
            if f["tunnelId"] not in tunnel_by_id:
                failures.append(f"missing tunnel for forward {fid}")
        for tunnel_id, row in tunnel_by_id.items():
            matching = [by_id[fid] for fid in specs if by_id[fid]["tunnelId"] == tunnel_id]
            want_in = sum(item["rawInFlow"] for item in matching)
            want_out = sum(item["rawOutFlow"] for item in matching)
            if row.get("inFlow") != want_in or row.get("outFlow") != want_out:
                failures.append(f"tunnel {tunnel_id} real traffic {row.get('inFlow')}/{row.get('outFlow')} != {want_in}/{want_out}")
        if sum(row.get("inFlow", 0) for row in node_rows) != sum(item["rawInFlow"] for item in by_id.values()):
            failures.append("node cumulative real upload differs from forward total")
        if sum(row.get("outFlow", 0) for row in node_rows) != sum(item["rawOutFlow"] for item in by_id.values()):
            failures.append("node cumulative real download differs from forward total")

        def series_total(scope, object_id=None):
            body = {} if scope == "global" else {"scope": scope, "id": object_id}
            series = admin.ok("flow/statistics", body)["data"]
            if len(series) != 24:
                failures.append(f"history {scope}/{object_id} length {len(series)}")
            return sum(int(point.get("inFlow", 0)) for point in series), sum(int(point.get("outFlow", 0)) for point in series)

        ord_f = forward_result["ordinary"]
        if series_total("forward", ord_f["id"]) != (ord_f["rawInFlow"], ord_f["rawOutFlow"]):
            failures.append(f"forward history mismatch: {series_total('forward', ord_f['id'])}")
        if series_total("tunnel", by_id[ord_f["id"]]["tunnelId"])[0] <= 0:
            failures.append("tunnel history missing")
        if series_total("global")[0] <= 0:
            failures.append("global history missing")
        status_before_reset = by_id[ord_f["id"]]["status"]
        before_reset_history = series_total("forward", ord_f["id"])
        admin.ok("forward/reset-flow", {"id": ord_f["id"]})
        after_reset = {row["id"]: row for row in admin.ok("forward/list")["data"]}
        reset_row = after_reset[ord_f["id"]]
        sibling_before = forward_result["shared-up-1"]
        sibling_after = after_reset[sibling_before["id"]]
        if reset_row["inFlow"] != 0 or reset_row["outFlow"] != 0 or reset_row["status"] != status_before_reset:
            failures.append(f"manual reset did not only clear counters: {reset_row}")
        if sibling_after["inFlow"] != sibling_before["rawInFlow"] or sibling_after["outFlow"] != sibling_before["rawOutFlow"]:
            failures.append("manual reset changed unrelated forward")
        if series_total("forward", ord_f["id"]) != before_reset_history:
            failures.append("manual reset erased history trend")
        tunnel_after = {row["id"]: row for row in admin.ok("tunnel/list")["data"]}
        if tunnel_after[by_id[ord_f["id"]]["tunnelId"]]["inFlow"] != tunnel_by_id[by_id[ord_f["id"]]["tunnelId"]]["inFlow"]:
            failures.append("manual forward reset changed tunnel total")

        alice_pkg = alice.ok("user/package")["data"]["userInfo"]
        bob_pkg = bob.ok("user/package")["data"]["userInfo"]
        if alice_pkg["inFlow"] + alice_pkg["outFlow"] != alice_billed_total:
            failures.append("alice package total differs from summed billed flows")
        if bob_pkg["inFlow"] + bob_pkg["outFlow"] != forward_result["quota"]["billedIn"] + forward_result["quota"]["billedOut"]:
            failures.append("bob package total differs from quota rule billed flow")
        if not bob_pkg.get("overQuota"):
            failures.append("bob package did not report overQuota")

        if sink_stats.get("shared", {}).get("connections") != 2 or sink_stats.get("shared", {}).get("bytes") != 1200:
            failures.append(f"shared downstream sink mismatch: {sink_stats.get('shared')}")
        proxy = sink_stats.get("proxy", {})
        if not proxy.get("header", "").startswith("PROXY TCP4 ") or proxy.get("bytes", 0) < 2000:
            failures.append(f"PROXY header mismatch: {proxy}")

        admin_snap = admin.ok("network/snapshot", {})["data"]

        def find_segment(snapshot, forward_id):
            for seg in snapshot["segments"]:
                if seg["forwardId"] == forward_id:
                    return seg
            raise KeyError(forward_id)

        seg_up = find_segment(admin_snap, r_clu)
        seg_down = find_segment(admin_snap, r_cld)
        up_res = admin.ok("network/refresh", {
            "forwardId": r_clu, "segmentId": seg_up["id"], "revision": admin_snap["revision"],
        })["data"]["result"]
        down_res = admin.ok("network/refresh", {
            "forwardId": r_cld, "segmentId": seg_down["id"], "revision": admin_snap["revision"],
        })["data"]["result"]
        after_snap = admin.ok("network/snapshot", {})["data"]
        snapshot_up = after_snap["results"].get(seg_up["id"])
        snapshot_down = after_snap["results"].get(seg_down["id"])
        if up_res.get("status") != "ok" or down_res.get("status") != "failed":
            failures.append(f"closed chain latency mismatch: up={up_res} down={down_res}")
        if not snapshot_up or snapshot_up.get("status") != "ok" or not snapshot_down or snapshot_down.get("status") != "failed":
            failures.append(f"closed chain snapshot mismatch: up={snapshot_up} down={snapshot_down}")

        quota_snap = admin.ok("network/snapshot", {})["data"]
        qseg = find_segment(quota_snap, r_quota)
        quota_result = quota_snap["results"][qseg["id"]]
        quota_refresh = admin.ok("network/refresh", {
            "forwardId": r_quota, "segmentId": qseg["id"], "revision": quota_snap["revision"],
        })["data"]["result"]
        if quota_result.get("status") != "paused" or quota_refresh.get("status") != "paused":
            failures.append(f"quota latency status mismatch: {quota_result} / {quota_refresh}")

        alice_snap = alice.ok("network/snapshot", {})["data"]
        aseg = find_segment(alice_snap, r_ord)
        codes = []
        refresh_ms = []
        for _ in range(31):
            started = time.perf_counter()
            out = alice.post("network/refresh", {
                "forwardId": r_ord, "segmentId": aseg["id"], "revision": alice_snap["revision"],
            })
            refresh_ms.append(round((time.perf_counter() - started) * 1000, 2))
            codes.append(out["code"])
        if codes[:30] != [0] * 30 or codes[-1] != 429:
            failures.append(f"manual rate limit mismatch: {codes}")
        sorted_refresh = sorted(refresh_ms[:30])

        # Port-link markers are display-only: compare rules, probes, nft traffic,
        # sinks and user billing before/after creating and removing one marker.
        def merged_nft():
            merged = {}
            for name, holder in holders.items():
                for fid, counts in node_nft(holder.pid).items():
                    item = merged.setdefault(fid, {"in": 0, "out": 0})
                    item["in"] += counts["in"]
                    item["out"] += counts["out"]
            return merged

        def stable_package(client):
            data = client.ok("user/package", {})["data"]
            return {"userInfo": data.get("userInfo"), "tunnelPermissions": data.get("tunnelPermissions")}

        def stable_sinks():
            return {
                tag: {key: value for key, value in stats.items() if key != "header"}
                for tag, stats in sink_stats.items()
            }

        def stable_results(snapshot):
            return snapshot.get("results")

        time.sleep(0.6)
        link_snap = admin.ok("network/snapshot", {})["data"]
        zero_seg = find_segment(link_snap, r_zero)
        down_entry = zero_seg["entry"]["id"]
        candidates = alice.ok("network/port-link/candidates", {
            "upstreamForwardId": r_ord, "upstreamTargetIndex": 0,
        })["data"]
        candidate_entries = [item["entryId"] for item in candidates.get("candidates", [])]
        before_link = {
            "forwards": admin.ok("forward/list", {})["data"],
            "package": stable_package(alice),
            "results": stable_results(link_snap),
            "segments": link_snap.get("segments"),
            "nodes": link_snap.get("nodes"),
            "externalNodes": link_snap.get("externalNodes"),
            "nft": merged_nft(),
            "sinks": stable_sinks(),
        }
        created_link = alice.ok("network/port-link/create", {
            "upstreamForwardId": r_ord,
            "upstreamTargetIndex": 0,
            "downstreamEntryId": down_entry,
        })
        marker_id = created_link["data"]["id"]
        time.sleep(0.8)
        after_link_snap = admin.ok("network/snapshot", {})["data"]
        after_link = {
            "forwards": admin.ok("forward/list", {})["data"],
            "package": stable_package(alice),
            "results": stable_results(after_link_snap),
            "segments": after_link_snap.get("segments"),
            "nodes": after_link_snap.get("nodes"),
            "externalNodes": after_link_snap.get("externalNodes"),
            "nft": merged_nft(),
            "sinks": stable_sinks(),
        }
        manual_links = [link for link in (after_link_snap.get("links") or []) if link.get("source") == "manual"]
        link_ok = (
            down_entry in candidate_entries
            and len(manual_links) == 1
            and manual_links[0].get("markerId") == marker_id
            and manual_links[0].get("entryId") == down_entry
            and manual_links[0].get("upstreamForwardId") == r_ord
            and manual_links[0].get("upstreamTarget") == f"{TARGET}:22001"
            and all(after_link[key] == before_link[key] for key in ("forwards", "package", "results", "segments", "nodes", "externalNodes", "nft", "sinks"))
        )
        if not link_ok:
            failures.append(f"port link changed live state: {json.dumps({'candidate': down_entry in candidate_entries, 'links': manual_links}, ensure_ascii=False)}")
        alice.ok("network/port-link/delete", {"id": marker_id})
        time.sleep(0.4)
        restored_snap = admin.ok("network/snapshot", {})["data"]
        restored = {
            "forwards": admin.ok("forward/list", {})["data"],
            "package": stable_package(alice),
            "results": stable_results(restored_snap),
            "segments": restored_snap.get("segments"),
            "nodes": restored_snap.get("nodes"),
            "externalNodes": restored_snap.get("externalNodes"),
            "nft": merged_nft(),
            "sinks": stable_sinks(),
        }
        unlink_ok = (
            not any(link.get("source") == "manual" for link in (restored_snap.get("links") or []))
            and all(restored[key] == before_link[key] for key in ("forwards", "package", "results", "segments", "nodes", "externalNodes", "nft", "sinks"))
        )
        if not unlink_ok:
            failures.append("removing port link changed live state")

        summary = {
            "forwards": forward_result,
            "alice_package": {k: alice_pkg.get(k) for k in ("flowMiB", "inFlow", "outFlow", "overQuota")},
            "bob_package": {k: bob_pkg.get(k) for k in ("flowMiB", "inFlow", "outFlow", "overQuota")},
            "sink_stats": sink_stats,
            "closed_chain": {"upstream": up_res, "downstream": down_res, "snapshot_up": snapshot_up, "snapshot_down": snapshot_down},
            "quota": {
                "status": forward_result["quota"]["status"],
                "snapshot": quota_result,
                "refresh": quota_refresh,
                "nft_before_pause": quota_nft_before_pause,
                "nft_after_pause": final_nft.get(r_quota, {"in": 0, "out": 0}),
            },
            "rate_limit_codes": codes,
            "manual_refresh_ms": {
                "samples": refresh_ms[:30],
                "p50": sorted_refresh[len(sorted_refresh) // 2],
                "p95": sorted_refresh[min(len(sorted_refresh) - 1, int(len(sorted_refresh) * 0.95))],
            },
            "port_link": {
                "ok": link_ok and unlink_ok,
                "marker_id": marker_id,
                "downstream_entry": down_entry,
                "upstream_target": f"{TARGET}:22001",
                "candidates_ok": down_entry in candidate_entries,
                "manual_link": manual_links[0] if manual_links else None,
                "rules_probes_traffic_billing_unchanged": link_ok,
                "unmark_unchanged": unlink_ok,
            },
            "failures": failures,
            "ok": not failures,
        }
        text = json.dumps(summary, ensure_ascii=False, indent=2)
        if args.output:
            Path(args.output).write_text(text + "\n")
        print(text)
        if failures:
            raise SystemExit(1)
    finally:
        stop_sinks = True
        for proc in procs:
            try:
                proc.terminate()
            except Exception:
                pass
        for proc in procs:
            try:
                proc.wait(timeout=4)
            except Exception:
                try:
                    proc.kill()
                except Exception:
                    pass
        for holder in holders.values():
            try:
                holder.terminate()
            except Exception:
                pass
        for log in log_files:
            try:
                log.close()
            except Exception:
                pass
        parent_log.close()


if __name__ == "__main__":
    main()
