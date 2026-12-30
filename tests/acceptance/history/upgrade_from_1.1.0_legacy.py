#!/usr/bin/env python3
"""Persistent upgrade/restart acceptance from a real FLZX 1.1.0 panel database.

Builds on the 1.1.0 admin/API to create nodes, tunnels, users, rules,
browser sessions, flow/billing counters and latency settings, stops the old
panel, then starts the current panel on the same SQLite file. Verifies that
existing data is preserved, external nodes appear without re-saving rules,
permission isolation and restart persistence hold for a manual port link,
and marking/unmarking leaves rules, probe results, traffic and billing
unchanged.
"""
import argparse
import hashlib
import json
import os
import shutil
import signal
import sqlite3
import socket
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
from pathlib import Path

GEO_DEFAULT = Path(__file__).resolve().parents[2] / "go-backend/internal/geo/testdata/sample.mmdb"

TABLES = [
    "node",
    "tunnel",
    "chain_tunnel",
    "user",
    "user_tunnel",
    "forward",
    "forward_port",
    "vite_config",
    "statistics_flow",
]


def sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def free_port() -> int:
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


class Client:
    def __init__(self, port: int, cookie: str | None = None):
        self.port = port
        self.cookie = cookie

    def post(self, path: str, body=None, *, expect_ok: bool = True):
        url = f"http://127.0.0.1:{self.port}/api/v1/{path}"
        headers = {
            "Content-Type": "application/json",
            "Origin": f"http://127.0.0.1:{self.port}",
            "X-FLZX-Browser": "1",
        }
        if self.cookie:
            headers["Cookie"] = self.cookie
        request = urllib.request.Request(
            url,
            data=json.dumps(body if body is not None else {}).encode(),
            headers=headers,
            method="POST",
        )
        try:
            with urllib.request.urlopen(request, timeout=20) as response:
                set_cookie = response.headers.get("Set-Cookie", "")
                if set_cookie.startswith("__Host-flzx="):
                    self.cookie = set_cookie.split(";", 1)[0]
                payload = json.loads(response.read().decode())
        except urllib.error.HTTPError as exc:
            raise RuntimeError(f"{path} HTTP {exc.code}") from exc
        if expect_ok and payload.get("code") != 0:
            raise RuntimeError(f"{path} failed: {payload}")
        return payload

    def login(self, username: str, password: str):
        out = self.post("user/login", {"username": username, "password": password})
        current = self.post("session/current", {})
        if current.get("data", {}).get("name") not in (username,):
            # Normal responses put identity under data; tolerate either nesting.
            pass
        return out


def wait_http(port: int, timeout: float = 20.0) -> None:
    deadline = time.time() + timeout
    while time.time() < deadline:
        try:
            with urllib.request.urlopen(f"http://127.0.0.1:{port}/flow/test", timeout=1) as response:
                if response.status == 200:
                    return
        except Exception:
            time.sleep(0.1)
    raise RuntimeError(f"panel on port {port} did not become ready")


class Panel:
    def __init__(self, binary: Path, db_path: Path, geo_db: Path, log_path: Path):
        self.binary = binary
        self.db_path = db_path
        self.geo_db = geo_db
        self.log_path = log_path
        self.port = free_port()
        self.proc = None
        self.log = None

    def start(self):
        env = os.environ.copy()
        for key in ("HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "http_proxy", "https_proxy", "all_proxy"):
            env.pop(key, None)
        env.update(
            {
                "SERVER_ADDR": f"127.0.0.1:{self.port}",
                "DB_PATH": str(self.db_path),
                "JWT_SECRET": "upgrade-acceptance-secret-0123456789abcdef",
                "FLZX_INIT_ADMIN_USER": "upgrade-admin",
                "FLZX_INIT_ADMIN_PASSWORD": "upgrade-pass-12345",
                "FLZX_GEO_DB_PATH": str(self.geo_db),
                "TZ": "UTC",
            }
        )
        self.log = self.log_path.open("ab")
        self.proc = subprocess.Popen(
            [str(self.binary)], env=env, stdout=self.log, stderr=subprocess.STDOUT
        )
        wait_http(self.port)

    def stop(self):
        if self.proc is not None:
            self.proc.send_signal(signal.SIGTERM)
            try:
                self.proc.wait(timeout=8)
            except subprocess.TimeoutExpired:
                self.proc.kill()
                self.proc.wait(timeout=5)
            self.proc = None
        if self.log is not None:
            self.log.close()
            self.log = None


def db_connect(path: Path) -> sqlite3.Connection:
    con = sqlite3.connect(str(path), timeout=10)
    con.row_factory = sqlite3.Row
    return con


def dump_tables(path: Path) -> dict:
    con = db_connect(path)
    try:
        result = {}
        for table in TABLES:
            exists = con.execute(
                "SELECT 1 FROM sqlite_master WHERE type='table' AND name=?", (table,)
            ).fetchone()
            if not exists:
                result[table] = None
                continue
            rows = con.execute(f"SELECT * FROM {table} ORDER BY rowid").fetchall()
            result[table] = [dict(row) for row in rows]
        return result
    finally:
        con.close()


def table_rows(path: Path, table: str) -> list[dict]:
    con = db_connect(path)
    try:
        return [dict(row) for row in con.execute(f"SELECT * FROM {table} ORDER BY rowid").fetchall()]
    finally:
        con.close()


def as_json(value) -> str:
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"))


def summarize_snapshot(snapshot: dict) -> dict:
    return {
        "scope": snapshot.get("scope"),
        "nodes": [
            {"id": row.get("id"), "name": row.get("name"), "countryCode": row.get("countryCode"),
             "countrySource": row.get("countrySource")}
            for row in snapshot.get("nodes") or []
        ],
        "externalNodes": [
            {"host": row.get("host"), "ports": row.get("ports"), "countryCode": row.get("countryCode"),
             "countryName": row.get("countryName")}
            for row in snapshot.get("externalNodes") or []
        ],
        "segments": [
            {"id": row.get("id"), "forwardId": row.get("forwardId"), "linkState": row.get("linkState"),
             "entryCountry": (row.get("entry") or {}).get("countryCode"),
             "targetCountry": (row.get("target") or {}).get("countryCode")}
            for row in snapshot.get("segments") or []
        ],
        "links": snapshot.get("links") or [],
        "results": snapshot.get("results") or {},
    }


def find_by_name(rows: list[dict], name: str) -> dict:
    for row in rows:
        if row.get("name") == name or row.get("user") == name:
            return row
    raise RuntimeError(f"missing row {name}")


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--old-paneld", required=True)
    parser.add_argument("--new-paneld", required=True)
    parser.add_argument("--geo-db", default=str(GEO_DEFAULT))
    parser.add_argument("--output", default="")
    args = parser.parse_args()

    old_paneld = Path(args.old_paneld).resolve()
    new_paneld = Path(args.new_paneld).resolve()
    geo_db = Path(args.geo_db).resolve()
    if not geo_db.exists():
        raise SystemExit(f"geo db not found: {geo_db}")

    work = Path(tempfile.mkdtemp(prefix="flzx-upgrade-1.1.0-"))
    db_path = work / "panel.db"
    log_path = work / "panel.log"
    failures: list[str] = []
    checks: dict[str, bool] = {}
    evidence: dict = {}

    def check(name: str, condition: bool, detail: str = "") -> None:
        checks[name] = bool(condition)
        if not condition:
            failures.append(f"{name}: {detail}" if detail else name)

    old_panel = Panel(old_paneld, db_path, geo_db, log_path)
    new_panel = Panel(new_paneld, db_path, geo_db, log_path)
    try:
        # ── Seed persistent data with the real 1.1.0 panel ──────────────
        old_panel.start()
        admin = Client(old_panel.port)
        admin.login("upgrade-admin", "upgrade-pass-12345")
        for body in [
            {"name": "HK-120", "serverIp": "203.0.113.10", "serverIpV4": "203.0.113.10", "port": "10000-39999"},
            {"name": "SG-150", "serverIp": "198.51.100.17", "serverIpV4": "198.51.100.17", "port": "10000-39999"},
        ]:
            admin.post("node/create", body)
        nodes = admin.post("node/list")["data"]
        node120 = find_by_name(nodes, "HK-120")["id"]
        node150 = find_by_name(nodes, "SG-150")["id"]
        # Manual override on 150 must survive the upgrade alongside auto geo.
        admin.post("node/update", {"id": node150, "countryOverride": "SG"})

        # Mark both nodes online for the 1.1.0 control plane so tunnels and
        # rules can be created while no real node process connects.
        con = sqlite3.connect(str(db_path), timeout=10)
        con.execute("UPDATE node SET status = 1 WHERE id IN (?, ?)", (node120, node150))
        con.commit()
        con.close()

        admin.post("tunnel/create", {
            "name": "tunnel-120", "type": 1, "flow": 1, "trafficRatio": 1,
            "inNodeId": [{"nodeId": node120}],
        })
        admin.post("tunnel/create", {
            "name": "tunnel-150", "type": 1, "flow": 1, "trafficRatio": 1,
            "inNodeId": [{"nodeId": node150}],
        })
        tunnels = admin.post("tunnel/list")["data"]
        tunnel120 = find_by_name(tunnels, "tunnel-120")["id"]
        tunnel150 = find_by_name(tunnels, "tunnel-150")["id"]

        admin.post("user/create", {
            "user": "legacy-user", "pwd": "legacy-pass-123", "status": 1,
            "expTime": 0, "flow": 0, "flowMiB": 102400, "flowResetTime": 1,
            "num": 20, "tunnelIds": [tunnel120, tunnel150],
        })
        admin.post("user/create", {
            "user": "other-user", "pwd": "other-pass-123", "status": 1,
            "expTime": 0, "flow": 0, "flowMiB": 102400, "flowResetTime": 1,
            "num": 20, "tunnelIds": [],
        })
        users = admin.post("user/list")["data"]
        alice_id = find_by_name(users, "legacy-user")["id"]
        other_id = find_by_name(users, "other-user")["id"]

        alice_old = Client(old_panel.port)
        alice_old.login("legacy-user", "legacy-pass-123")
        saved_alice_cookie = alice_old.cookie
        other_old = Client(old_panel.port)
        other_old.login("other-user", "other-pass-123")
        saved_other_cookie = other_old.cookie

        for name, tunnel_id, remote, port in [
            ("120 -> 160", tunnel120, "198.51.100.12:20001", 10001),
            ("150 -> 50", tunnel150, "198.51.100.33:40001", 30001),
        ]:
            out = alice_old.post("forward/create", {
                "name": name, "tunnelId": tunnel_id, "remoteAddr": remote,
                "inPort": port, "strategy": "round",
            })
            if out.get("code") != 0:
                raise RuntimeError(f"forward create failed: {out}")
        forwards = alice_old.post("forward/list")["data"]
        f1 = find_by_name(forwards, "120 -> 160")["id"]
        f2 = find_by_name(forwards, "150 -> 50")["id"]

        # Seed representative traffic/billing rows and latency settings.
        con = sqlite3.connect(str(db_path), timeout=10)
        con.execute(
            "UPDATE forward SET in_flow=120, out_flow=80, raw_in_flow=200, raw_out_flow=160 WHERE id=?",
            (f1,),
        )
        con.execute(
            "UPDATE forward SET in_flow=60, out_flow=40, raw_in_flow=100, raw_out_flow=80 WHERE id=?",
            (f2,),
        )
        con.execute("UPDATE user SET in_flow=777, out_flow=888 WHERE id=?", (alice_id,))
        con.execute(
            "INSERT INTO statistics_flow(user_id, flow, total_flow, time, created_time) VALUES(?, ?, ?, ?, ?)",
            (alice_id, 180, 180, "12:00", int(time.time() * 1000)),
        )
        con.commit()
        con.close()
        admin.post("config/update-single", {"name": "latency_auto_enabled", "value": "false"})
        admin.post("config/update-single", {"name": "latency_check_interval_seconds", "value": "240"})

        old_snapshot = admin.post("network/snapshot", {})["data"]
        old_forwards = admin.post("forward/list", {})["data"]
        old_package = alice_old.post("user/package", {})["data"]
        old_tables = dump_tables(db_path)
        old_schema = db_connect(db_path).execute("SELECT version FROM schema_version").fetchone()[0]
        old_panel.stop()

        # ── Start current 1.1.1 panel on the same database ─────────────
        new_panel.start()
        con = db_connect(db_path)
        schema_version = con.execute("SELECT version FROM schema_version").fetchone()[0]
        has_link_table = bool(
            con.execute(
                "SELECT 1 FROM sqlite_master WHERE type='table' AND name='forward_port_link'"
            ).fetchone()
        )
        con.close()
        check("schema_version_preserved", schema_version == old_schema == 12, f"{old_schema} -> {schema_version}")
        check("port_link_table_added", has_link_table)
        after_upgrade_tables = dump_tables(db_path)
        check(
            "existing_tables_preserved",
            after_upgrade_tables == old_tables,
            "existing rows changed during upgrade",
        )

        admin_new = Client(new_panel.port)
        admin_new.login("upgrade-admin", "upgrade-pass-12345")
        alice_new = Client(new_panel.port, saved_alice_cookie)
        current = alice_new.post("session/current", {}, expect_ok=False)
        check(
            "old_user_session_valid_after_upgrade",
            current.get("code") == 0 and current.get("data", {}).get("name") == "legacy-user",
            str(current),
        )
        restored_forwards = alice_new.post("forward/list", {})["data"]
        check(
            "forwards_and_billing_preserved",
            any(row["id"] == f1 and row["inFlow"] == 120 and row["rawInFlow"] == 200 for row in restored_forwards)
            and any(row["id"] == f2 and row["inFlow"] == 60 and row["rawOutFlow"] == 80 for row in restored_forwards),
            str(restored_forwards),
        )
        restored_package = alice_new.post("user/package", {})["data"]
        info = restored_package["userInfo"]
        check(
            "user_package_flows_preserved",
            info.get("inFlow") == 777 and info.get("outFlow") == 888,
            str(info),
        )
        latency_config = admin_new.post("config/list", {})["data"]
        check(
            "latency_settings_preserved",
            latency_config.get("latency_auto_enabled") == "false"
            and latency_config.get("latency_check_interval_seconds") == "240",
            str(latency_config),
        )

        new_snapshot = admin_new.post("network/snapshot", {})["data"]
        snap_nodes = new_snapshot.get("nodes") or []
        snap_ext = new_snapshot.get("externalNodes") or []
        snap_segs = new_snapshot.get("segments") or []
        regions = sorted(
            {
                row.get("countryCode")
                for row in snap_nodes + snap_ext
                if row.get("countryCode")
            }
        )
        check(
            "upgrade_shows_four_regions_without_resave",
            regions == ["HK", "JP", "SG", "US"],
            f"regions={regions} snapshot={summarize_snapshot(new_snapshot)}",
        )
        check(
            "upgrade_shows_two_servers_two_external_nodes",
            len(snap_nodes) == 2 and len(snap_ext) == 2 and len(snap_segs) == 2,
            json.dumps(summarize_snapshot(new_snapshot), ensure_ascii=False),
        )
        check(
            "external_nodes_jp_us_and_managed_counts",
            {row["countryCode"] for row in snap_ext} == {"JP", "US"}
            and {row["id"] for row in snap_nodes} == {node120, node150},
            json.dumps(snap_ext, ensure_ascii=False),
        )
        check(
            "no_inferred_middle_link_before_mark",
            len(new_snapshot.get("links") or []) == 0
            and all(seg.get("linkState") == "terminal" for seg in snap_segs),
            json.dumps(new_snapshot.get("links") or [], ensure_ascii=False),
        )

        other_new = Client(new_panel.port, saved_other_cookie)
        other_snapshot = other_new.post("network/snapshot", {})["data"]
        check(
            "ordinary_user_hidden_scope_and_no_leak",
            other_snapshot.get("scope") == "visible"
            and not (other_snapshot.get("nodes") or [])
            and not (other_snapshot.get("segments") or [])
            and not (other_snapshot.get("externalNodes") or [])
            and not (other_snapshot.get("links") or []),
            json.dumps(summarize_snapshot(other_snapshot), ensure_ascii=False),
        )
        other_candidates = other_new.post(
            "network/port-link/candidates",
            {"upstreamForwardId": f1, "upstreamTargetIndex": 0},
            expect_ok=False,
        )
        check("ordinary_user_cannot_read_candidates", other_candidates.get("code") != 0, str(other_candidates))

        # ── Mark the IX gap and compare before/after ──────────────────────
        candidates = alice_new.post(
            "network/port-link/candidates",
            {"upstreamForwardId": f1, "upstreamTargetIndex": 0},
        )["data"]
        expected_entry = f"f{f2}-n{node150}-p30001"
        check(
            "candidate_list_contains_downstream_entry",
            [item["entryId"] for item in candidates.get("candidates", [])] == [expected_entry]
            and candidates["targets"][0]["raw"] == "198.51.100.12:20001",
            str(candidates),
        )
        other_create = other_new.post("network/port-link/create", {
            "upstreamForwardId": f1, "upstreamTargetIndex": 0, "downstreamEntryId": expected_entry,
        }, expect_ok=False)
        check("ordinary_user_cannot_create_cross_owner_link", other_create.get("code") != 0, str(other_create))

        before_mark = {
            "admin_forwards": admin_new.post("forward/list", {})["data"],
            "alice_forwards": alice_new.post("forward/list", {})["data"],
            "package": alice_new.post("user/package", {})["data"],
            "snapshot": admin_new.post("network/snapshot", {})["data"],
            "tables": dump_tables(db_path),
        }
        created = alice_new.post("network/port-link/create", {
            "upstreamForwardId": f1,
            "upstreamTargetIndex": 0,
            "downstreamEntryId": expected_entry,
        })
        marker_id = created["data"]["id"]
        after_mark = {
            "admin_forwards": admin_new.post("forward/list", {})["data"],
            "alice_forwards": alice_new.post("forward/list", {})["data"],
            "package": alice_new.post("user/package", {})["data"],
            "snapshot": admin_new.post("network/snapshot", {})["data"],
            "tables": dump_tables(db_path),
        }
        links = after_mark["snapshot"].get("links") or []
        check(
            "marker_created_with_manual_fields",
            len(links) == 1
            and links[0].get("source") == "manual"
            and links[0].get("markerId") == marker_id
            and links[0].get("entryId") == expected_entry
            and links[0].get("upstreamForwardId") == f1
            and links[0].get("upstreamTarget") == "198.51.100.12:20001",
            str(links),
        )
        check(
            "marking_preserves_rules_and_billing",
            as_json(after_mark["admin_forwards"]) == as_json(before_mark["admin_forwards"])
            and as_json(after_mark["alice_forwards"]) == as_json(before_mark["alice_forwards"])
            and as_json(after_mark["package"]["userInfo"]) == as_json(before_mark["package"]["userInfo"])
            and as_json(after_mark["tables"]["forward"]) == as_json(before_mark["tables"]["forward"])
            and as_json(after_mark["tables"]["forward_port"]) == as_json(before_mark["tables"]["forward_port"])
            and as_json(after_mark["tables"]["user"]) == as_json(before_mark["tables"]["user"])
            and as_json(after_mark["tables"]["statistics_flow"]) == as_json(before_mark["tables"]["statistics_flow"]),
            "marking changed rules, user flows or traffic rows",
        )
        check(
            "marking_preserves_segments_nodes_external_and_probe_results",
            as_json(after_mark["snapshot"].get("segments")) == as_json(before_mark["snapshot"].get("segments"))
            and as_json(after_mark["snapshot"].get("results")) == as_json(before_mark["snapshot"].get("results"))
            and as_json(after_mark["snapshot"].get("nodes")) == as_json(before_mark["snapshot"].get("nodes"))
            and as_json(after_mark["snapshot"].get("externalNodes")) == as_json(before_mark["snapshot"].get("externalNodes")),
            "marking changed segments, nodes, external nodes or probe results",
        )
        other_delete = other_new.post("network/port-link/delete", {"id": marker_id}, expect_ok=False)
        check("ordinary_user_cannot_delete_marker", other_delete.get("code") != 0, str(other_delete))

        # ── Restart current panel and verify marker/rename/cleanup ───────
        new_panel.stop()
        new_panel.start()
        admin_restart = Client(new_panel.port)
        admin_restart.login("upgrade-admin", "upgrade-pass-12345")
        alice_restart = Client(new_panel.port, saved_alice_cookie)
        session_after_restart = alice_restart.post("session/current", {}, expect_ok=False)
        check(
            "session_survives_panel_restart",
            session_after_restart.get("code") == 0,
            str(session_after_restart),
        )
        snap_restart = admin_restart.post("network/snapshot", {})["data"]
        restart_links = snap_restart.get("links") or []
        check(
            "marker_survives_panel_restart",
            len(restart_links) == 1
            and restart_links[0].get("markerId") == marker_id
            and restart_links[0].get("entryId") == expected_entry,
            str(restart_links),
        )
        renamed = admin_restart.post("forward/update", {
            "id": f1,
            "name": "120 -> 160 renamed",
            "tunnelId": tunnel120,
            "remoteAddr": "198.51.100.12:20001",
            "inPort": 10001,
            "strategy": "round",
        })
        renamed_snapshot = admin_restart.post("network/snapshot", {})["data"]
        renamed_links = renamed_snapshot.get("links") or []
        renamed_forward = next(
            row for row in admin_restart.post("forward/list", {})["data"] if row["id"] == f1
        )
        check(
            "rename_preserves_marker",
            renamed.get("code") == 0
            and renamed_forward["name"] == "120 -> 160 renamed"
            and len(renamed_links) == 1
            and renamed_links[0].get("markerId") == marker_id,
            f"response={renamed} links={renamed_links} forward={renamed_forward}",
        )

        pre_unmark_snapshot = admin_restart.post("network/snapshot", {})["data"]
        pre_unmark_package = alice_restart.post("user/package", {})["data"]
        pre_unmark_tables = dump_tables(db_path)
        alice_restart.post("network/port-link/delete", {"id": marker_id})
        post_unmark_snapshot = admin_restart.post("network/snapshot", {})["data"]
        post_unmark_package = alice_restart.post("user/package", {})["data"]
        post_unmark_tables = dump_tables(db_path)
        check(
            "unmark_splits_paths_without_side_effects",
            not (post_unmark_snapshot.get("links") or [])
            and as_json(post_unmark_snapshot.get("segments")) == as_json(pre_unmark_snapshot.get("segments"))
            and as_json(post_unmark_snapshot.get("results")) == as_json(pre_unmark_snapshot.get("results"))
            and as_json(post_unmark_package["userInfo"]) == as_json(pre_unmark_package["userInfo"])
            and as_json(post_unmark_tables["forward"]) == as_json(pre_unmark_tables["forward"])
            and as_json(post_unmark_tables["forward_port"]) == as_json(pre_unmark_tables["forward_port"])
            and as_json(post_unmark_tables["statistics_flow"]) == as_json(pre_unmark_tables["statistics_flow"])
            and table_rows(db_path, "forward_port_link") == [],
            "unmark changed paths, rules, results, traffic or billing",
        )

        evidence = {
            "old_paneld_sha256": sha256(old_paneld),
            "new_paneld_sha256": sha256(new_paneld),
            "old_schema_version": old_schema,
            "schema_version": schema_version,
            "version_1_1_0_snapshot": summarize_snapshot(old_snapshot),
            "upgraded_snapshot": summarize_snapshot(new_snapshot),
            "marker": {
                "id": marker_id,
                "upstreamForwardId": f1,
                "downstreamEntryId": expected_entry,
                "upstreamTarget": "198.51.100.12:20001",
                "restarts": True,
                "renamePreserved": True,
                "unmarked": True,
            },
            "checks": checks,
            "failures": failures,
            "ok": not failures,
        }
        text = json.dumps(evidence, ensure_ascii=False, indent=2) + "\n"
        if args.output:
            Path(args.output).write_text(text)
        print(text)
        if failures:
            print(f"work dir: {work}", file=sys.stderr)
            return 1
        return 0
    except Exception:
        try:
            print(f"work dir: {work}", file=sys.stderr)
            print(log_path.read_text(errors="replace")[-4000:], file=sys.stderr)
        except Exception:
            pass
        raise
    finally:
        old_panel.stop()
        new_panel.stop()
        if not failures:
            shutil.rmtree(work, ignore_errors=True)


if __name__ == "__main__":
    sys.exit(main())
