"""Forward target IX entry label: browser target operations and display."""

from urllib.parse import urlparse

from playwright.sync_api import Page, expect


NORMALIZED = {
    "198.51.100.12:20001": ("198.51.100.12", 20001),
    "203.0.113.9:443": ("203.0.113.9", 443),
    "edge.example:8443": ("edge.example", 8443),
}

ADMIN_SESSION = {
    "userId": 1,
    "role_id": 0,
    "name": "admin_user",
    "expiresAt": 4102444800000,
}

USER_SESSION = {
    "userId": 2,
    "role_id": 1,
    "name": "xiaoming",
    "expiresAt": 4102444800000,
}


def _target(index: int, count: int, host: str, raw: str, ip: str, port: int, **extra):
    return {
        "index": index,
        "count": count,
        "host": host,
        "raw": raw,
        "ip": ip,
        "port": port,
        "kind": "domain" if host != ip else "ip",
        "nodeId": extra.get("nodeId"),
        "managed": extra.get("managed", False),
        "countryCode": extra.get("countryCode", "US"),
        "countrySource": "auto",
        "countryName": extra.get("countryName", "美国"),
        **extra,
    }


def _snapshot(labels: set[tuple[int, str, int]]):
    entry = {
        "id": "f1-n1-p31001",
        "forwardId": 1,
        "nodeId": 1,
        "nodeName": "HK-01",
        "ip": "192.0.2.1",
        "addresses": ["192.0.2.1"],
        "port": 31001,
        "bindIp": "",
        "wildcard": True,
        "protocols": ["tcp", "udp"],
        "tcpSupported": True,
        "countryCode": "HK",
        "countrySource": "auto",
    }
    targets = [
        _target(0, 3, "198.51.100.12", "198.51.100.12:20001", "198.51.100.12", 20001, externalNodeId="ext:198.51.100.12"),
        _target(1, 3, "203.0.113.9", "203.0.113.9:443", "203.0.113.9", 443, managed=True, nodeId=2, countryCode="JP", countryName="日本"),
        _target(
            2,
            3,
            "edge.example",
            "edge.example:8443",
            "198.51.100.77",
            8443,
            externalNodeId="ext:edge.example@198.51.100.77",
        ),
    ]
    segments = []
    results = {}
    for target in targets:
        seg_id = f"f1-n1-p31001-t{target['index']}-ip:{target['ip']}:{target['port']}"
        target = {
            **target,
            "ixEntry": (1, target["host"], target["port"]) in labels,
        }
        if not target["ixEntry"]:
            target.pop("ixEntry")
        segments.append(
            {
                "id": seg_id,
                "forwardId": 1,
                "forwardName": "多目标规则",
                "tunnelId": 1,
                "tunnelName": "tunnel",
                "userId": 1,
                "userName": "admin_user",
                "strategy": "round",
                "status": 1,
                "paused": False,
                "entry": entry,
                "target": target,
                "linkState": "terminal",
                "resolvedCount": 1,
                "protocols": ["tcp", "udp"],
                "tcpSupported": True,
            }
        )
        results[seg_id] = {"status": "ok", "latencyMs": 20 + target["index"]}
    return {
        "revision": "ix-label-1",
        "scope": "full",
        "generatedAt": 1,
        "nodes": [
            {"id": 1, "name": "HK-01", "status": 1, "countryCode": "HK", "countrySource": "auto"},
            {"id": 2, "name": "JP-01", "status": 1, "countryCode": "JP", "countrySource": "auto"},
        ],
        "externalNodes": [
            {"id": "ext:198.51.100.12", "host": "198.51.100.12", "ip": "198.51.100.12", "ports": [20001], "countryCode": "US", "countrySource": "auto"},
            {"id": "ext:edge.example@198.51.100.77", "host": "edge.example", "ip": "198.51.100.77", "ports": [8443], "countryCode": "US", "countrySource": "auto"},
        ],
        "segments": segments,
        "links": [],
        "results": results,
    }


def _forward(user_id: int = 1, user_name: str = "admin_user"):
    return {
        "id": 1,
        "userId": user_id,
        "userName": user_name,
        "name": "多目标规则",
        "tunnelId": 1,
        "tunnelName": "tunnel",
        "strategy": "round",
        "status": 1,
        "inx": 1,
        "createdTime": 1,
        "updatedTime": 1,
        "inFlow": 0,
        "outFlow": 0,
        "rawInFlow": 0,
        "rawOutFlow": 0,
        "proxyProtocol": 0,
        "proxyProtocolReceive": 0,
        "proxyProtocolSend": 0,
        "tunnelTrafficRatio": 1,
        "listenIp": "",
        "inIp": "192.0.2.1:31001",
        "inPort": 31001,
        "remoteAddr": "198.51.100.12:20001,203.0.113.9:443,edge.example:8443",
    }


def _install_api(page: Page, *, role: int = 0):
    labels: set[tuple[int, str, int]] = set()
    requests: list[tuple[str, dict]] = []
    session = ADMIN_SESSION if role == 0 else USER_SESSION
    user_id = 1 if role == 0 else 2
    user_name = "admin_user" if role == 0 else "xiaoming"

    data = {
        "session/current": session,
        "forward/list": [_forward(user_id, user_name)],
        "tunnel/user/tunnel": [
            {
                "id": 1,
                "name": "tunnel",
                "portRangeMin": 30000,
                "portRangeMax": 39999,
                "portRanges": [{"min": 30000, "max": 39999}],
                "type": 1,
            }
        ],
        "tunnel/list": [
            {
                "id": 1,
                "name": "tunnel",
                "type": 1,
                "status": 1,
                "inNodeId": [{"chainType": 1, "inx": 1, "nodeId": 1, "strategy": "round"}],
            }
        ],
        "node/list": [],
        "user/package": {
            "userInfo": {
                "id": 2,
                "name": "xiaoming",
                "user": "xiaoming",
                "roleId": 1,
                "status": 1,
                "expTime": 4102444800000,
                "flow": 100,
                "flowMiB": 102400,
                "flowLimitBytes": 100 * 1024**3,
                "inFlow": 0,
                "outFlow": 0,
                "flowResetTime": 1,
                "num": 10,
                "forwardCount": 1,
                "overQuota": False,
                "expired": False,
            },
            "tunnels": [],
        },
    }

    def handle(route):
        request = route.request
        path = urlparse(request.url).path.split("/api/v1/")[-1]
        body = {}
        if request.post_data:
            try:
                body = request.post_data_json or {}
            except Exception:
                body = {}
        if path == "network/snapshot":
            route.fulfill(json={"code": 0, "msg": "", "data": _snapshot(labels)})
            return
        if path == "forward/target-label/set":
            requests.append((path, body))
            configured = NORMALIZED.get(body.get("target", "").strip())
            if (
                body.get("forwardId") != 1
                or configured is None
                or not isinstance(body.get("ixEntry"), bool)
            ):
                route.fulfill(json={"code": -1, "msg": "当前目标不存在或已变更", "data": None})
                return
            key = (1, configured[0], configured[1])
            if body["ixEntry"]:
                labels.add(key)
            else:
                labels.discard(key)
            route.fulfill(
                json={
                    "code": 0,
                    "msg": "操作成功",
                    "data": {
                        "forwardId": 1,
                        "target": body["target"].strip(),
                        "host": configured[0],
                        "port": configured[1],
                        "ixEntry": body["ixEntry"],
                    },
                }
            )
            return
        if path in ("network/refresh", "flow/statistics"):
            route.fulfill(json={"code": 0, "msg": "", "data": []})
            return
        route.fulfill(json={"code": 0, "msg": "", "data": data.get(path, [])})

    page.route("**/api/v1/**", handle)
    return labels, requests


def _open_rule_sheet(page: Page):
    card = page.get_by_test_id("network-rule-card").filter(has_text="多目标规则")
    card.get_by_role("button", name="打开规则 多目标规则").click()
    dialog = page.get_by_role("dialog")
    expect(dialog).to_be_visible()
    return dialog


def _target_row(dialog, target: str):
    row = dialog.get_by_test_id("forward-target-row").filter(has_text=target)
    expect(row).to_have_count(1)
    return row


def test_desktop_mark_unmark_targets_and_refresh_persistence(page: Page, frontend_url: str):
    page.set_viewport_size({"width": 1280, "height": 900})
    labels, requests = _install_api(page)
    page.goto(f"{frontend_url}/forward")
    view = page.get_by_test_id("network-path-view")
    expect(view).to_be_visible(timeout=10000)
    expect(view.get_by_test_id("network-branch")).to_have_count(3)
    expect(page.get_by_test_id("network-branch-target-ix")).to_have_count(0)

    dialog = _open_rule_sheet(page)
    rows = dialog.get_by_test_id("forward-target-row")
    expect(rows).to_have_count(3)
    for target in NORMALIZED:
        row = _target_row(dialog, target)
        expect(row.get_by_test_id("forward-target-ix-toggle")).to_have_text("标记 IX 入口")

    # Mark only the configured managed-server target.
    _target_row(dialog, "203.0.113.9:443").get_by_test_id(
        "forward-target-ix-toggle"
    ).click()
    expect(_target_row(dialog, "203.0.113.9:443").get_by_test_id("forward-target-ix-toggle")).to_have_text(
        "取消 IX 入口"
    )
    assert requests[-1][1]["forwardId"] == 1
    assert requests[-1][1]["target"] == "203.0.113.9:443"
    assert requests[-1][1]["ixEntry"] is True

    # The other targets stay independent.
    expect(_target_row(dialog, "198.51.100.12:20001").get_by_test_id("forward-target-ix-toggle")).to_have_text(
        "标记 IX 入口"
    )
    expect(_target_row(dialog, "edge.example:8443").get_by_test_id("forward-target-ix-toggle")).to_have_text(
        "标记 IX 入口"
    )
    page.keyboard.press("Escape")
    expect(dialog).to_be_hidden()

    branches = view.get_by_test_id("network-branch")
    managed = branches.filter(has_text="203.0.113.9:443")
    expect(managed.get_by_test_id("network-branch-target-type")).to_have_text("服务器")
    expect(managed.get_by_test_id("network-branch-target-ix")).to_have_text("IX 入口")
    expect(branches.filter(has_text="198.51.100.12:20001").get_by_test_id("network-branch-target-ix")).to_have_count(0)
    expect(branches.filter(has_text="edge.example:8443").get_by_test_id("network-branch-target-ix")).to_have_count(0)

    # Mark the domain target too; the label shows on its resolved branch next to 外部节点.
    dialog = _open_rule_sheet(page)
    _target_row(dialog, "edge.example:8443").get_by_test_id("forward-target-ix-toggle").click()
    expect(_target_row(dialog, "edge.example:8443").get_by_test_id("forward-target-ix-toggle")).to_have_text(
        "取消 IX 入口"
    )
    page.keyboard.press("Escape")
    domain_branch = branches.filter(has_text="198.51.100.77:8443")
    expect(domain_branch.get_by_test_id("network-branch-target-type")).to_have_text("外部节点")
    expect(domain_branch.get_by_test_id("network-branch-target-ix")).to_have_text("IX 入口")
    expect(managed.get_by_test_id("network-branch-target-ix")).to_have_text("IX 入口")

    # Refresh keeps labels via the API snapshot; unmarking one target leaves the other marked.
    page.reload()
    expect(view).to_be_visible(timeout=10000)
    branches = view.get_by_test_id("network-branch")
    expect(branches.filter(has_text="203.0.113.9:443").get_by_test_id("network-branch-target-ix")).to_have_text("IX 入口")
    expect(branches.filter(has_text="edge.example:8443").get_by_test_id("network-branch-target-ix")).to_have_text("IX 入口")

    dialog = _open_rule_sheet(page)
    expect(_target_row(dialog, "203.0.113.9:443").get_by_test_id("forward-target-ix-toggle")).to_have_text("取消 IX 入口")
    expect(_target_row(dialog, "edge.example:8443").get_by_test_id("forward-target-ix-toggle")).to_have_text("取消 IX 入口")
    _target_row(dialog, "203.0.113.9:443").get_by_test_id("forward-target-ix-toggle").click()
    expect(_target_row(dialog, "203.0.113.9:443").get_by_test_id("forward-target-ix-toggle")).to_have_text("标记 IX 入口")
    page.keyboard.press("Escape")
    expect(branches.filter(has_text="203.0.113.9:443").get_by_test_id("network-branch-target-ix")).to_have_count(0)
    expect(branches.filter(has_text="edge.example:8443").get_by_test_id("network-branch-target-ix")).to_have_text("IX 入口")
    assert ("198.51.100.12", 20001) not in {(h, p) for _, h, p in labels}


def test_mobile_mark_target_label_is_readable_without_overflow(page: Page, frontend_url: str):
    page.set_viewport_size({"width": 390, "height": 844})
    _install_api(page)
    page.goto(f"{frontend_url}/forward")
    view = page.get_by_test_id("network-path-view")
    expect(view).to_be_visible(timeout=10000)

    dialog = _open_rule_sheet(page)
    _target_row(dialog, "203.0.113.9:443").get_by_test_id("forward-target-ix-toggle").click()
    expect(_target_row(dialog, "203.0.113.9:443").get_by_test_id("forward-target-ix-toggle")).to_have_text(
        "取消 IX 入口"
    )
    page.keyboard.press("Escape")

    branch = view.get_by_test_id("network-branch").filter(has_text="203.0.113.9:443")
    ix_label = branch.get_by_test_id("network-branch-target-ix")
    type_label = branch.get_by_test_id("network-branch-target-type")
    expect(ix_label).to_be_visible()
    expect(ix_label).to_have_text("IX 入口")
    ix_box = ix_label.bounding_box()
    type_box = type_label.bounding_box()
    branch_box = branch.bounding_box()
    assert ix_box and type_box and branch_box
    assert type_box["x"] + type_box["width"] <= ix_box["x"] + 16
    assert ix_box["x"] + ix_box["width"] <= branch_box["x"] + branch_box["width"] + 1
    assert page.evaluate(
        "() => document.documentElement.scrollWidth <= window.innerWidth + 1"
    )


def _install_stale_snapshot_api(page: Page):
    snapshot = _snapshot({(1, "198.51.100.12", 20001)})
    forward = _forward()
    state = {
        "remoteAddr": "203.0.113.9:443,edge.example:8443,198.51.100.12:20001"
    }
    data = {
        "session/current": ADMIN_SESSION,
        "tunnel/user/tunnel": [
            {
                "id": 1,
                "name": "tunnel",
                "portRangeMin": 30000,
                "portRangeMax": 39999,
                "portRanges": [{"min": 30000, "max": 39999}],
                "type": 1,
            }
        ],
        "tunnel/list": [
            {
                "id": 1,
                "name": "tunnel",
                "type": 1,
                "status": 1,
                "inNodeId": [
                    {"chainType": 1, "inx": 1, "nodeId": 1, "strategy": "round"}
                ],
            }
        ],
        "node/list": [],
    }

    def handle(route):
        request = route.request
        path = urlparse(request.url).path.split("/api/v1/")[-1]
        if path == "network/snapshot":
            route.fulfill(json={"code": 0, "msg": "", "data": snapshot})
            return
        if path == "forward/list":
            route.fulfill(
                json={
                    "code": 0,
                    "msg": "",
                    "data": [{**forward, "remoteAddr": state["remoteAddr"]}],
                }
            )
            return
        route.fulfill(json={"code": 0, "msg": "", "data": data.get(path, [])})

    page.route("**/api/v1/**", handle)
    return state


def test_action_sheet_matches_stale_snapshot_labels_by_target_identity(
    page: Page, frontend_url: str
):
    page.set_viewport_size({"width": 1280, "height": 900})
    state = _install_stale_snapshot_api(page)
    page.goto(f"{frontend_url}/forward")
    expect(page.get_by_test_id("network-path-view")).to_be_visible(timeout=10000)

    # The snapshot still has A (marked) first while the refreshed rule order lists B, C, A.
    dialog = _open_rule_sheet(page)
    expect(
        _target_row(dialog, "198.51.100.12:20001").get_by_test_id(
            "forward-target-ix-toggle"
        )
    ).to_have_text("取消 IX 入口")
    for target in ("203.0.113.9:443", "edge.example:8443"):
        expect(
            _target_row(dialog, target).get_by_test_id("forward-target-ix-toggle")
        ).to_have_text("标记 IX 入口")
    page.keyboard.press("Escape")
    expect(dialog).to_be_hidden()

    # A replaced target arriving with the old snapshot must not inherit the old target's label.
    state["remoteAddr"] = (
        "203.0.113.9:443,198.51.100.12:20002,edge.example:8443"
    )
    page.reload()
    expect(page.get_by_test_id("network-path-view")).to_be_visible(timeout=10000)
    dialog = _open_rule_sheet(page)
    for target in (
        "203.0.113.9:443",
        "198.51.100.12:20002",
        "edge.example:8443",
    ):
        expect(
            _target_row(dialog, target).get_by_test_id("forward-target-ix-toggle")
        ).to_have_text("标记 IX 入口")


def test_normal_user_can_toggle_label_on_own_visible_rule(page: Page, frontend_url: str):
    page.set_viewport_size({"width": 1280, "height": 900})
    _, requests = _install_api(page, role=1)
    page.goto(f"{frontend_url}/forward")
    expect(page.get_by_test_id("network-path-view")).to_be_visible(timeout=10000)
    dialog = _open_rule_sheet(page)
    _target_row(dialog, "198.51.100.12:20001").get_by_test_id("forward-target-ix-toggle").click()
    expect(_target_row(dialog, "198.51.100.12:20001").get_by_test_id("forward-target-ix-toggle")).to_have_text(
        "取消 IX 入口"
    )
    assert requests[-1][1] == {
        "forwardId": 1,
        "target": "198.51.100.12:20001",
        "ixEntry": True,
    }
