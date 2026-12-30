"""Forward page complete-path view: shared downstream, cycles, ports, mobile."""

from playwright.sync_api import Page, expect


def entry(entry_id: str, forward_id: int, node_id: int, node_name: str, ip: str, port: int):
    return {
        "id": entry_id,
        "forwardId": forward_id,
        "nodeId": node_id,
        "nodeName": node_name,
        "ip": ip,
        "addresses": [ip],
        "port": port,
        "bindIp": "",
        "wildcard": True,
        "protocols": ["tcp", "udp"],
        "tcpSupported": True,
    }


def target(ip: str, port: int, raw: str, count: int = 1, index: int = 0, node_id=None):
    return {
        "index": index,
        "count": count,
        "host": ip,
        "raw": raw,
        "ip": ip,
        "port": port,
        "kind": "ip",
        "nodeId": node_id,
    }


def segment(
    seg_id: str,
    forward_id: int,
    forward_name: str,
    entry_data: dict,
    target_data: dict,
    link_state: str,
    paused: bool = False,
    strategy: str = "round",
):
    return {
        "id": seg_id,
        "forwardId": forward_id,
        "forwardName": forward_name,
        "tunnelId": 1,
        "tunnelName": "tunnel",
        "userId": 1,
        "userName": "admin_user",
        "strategy": strategy,
        "status": 0 if paused else 1,
        "paused": paused,
        "entry": entry_data,
        "target": target_data,
        "linkState": link_state,
        "resolvedCount": 1,
        "protocols": ["tcp", "udp"],
        "tcpSupported": True,
    }


def merged_snapshot(scope: str = "full"):
    a_entry = entry("f101-n1-p31001", 101, 1, "HK-01", "192.0.2.1", 31001)
    b_entry = entry("f102-n2-p31002", 102, 2, "HK-02", "192.0.2.2", 31002)
    shared_entry = entry("f103-n3-p22001", 103, 3, "JP-01", "198.51.100.8", 22001)
    a = segment(
        "f101-n1-p31001-t0-ip:198.51.100.8:22001",
        101,
        "HK A -> JP",
        a_entry,
        target("198.51.100.8", 22001, "198.51.100.8:22001", node_id=3),
        "linked",
    )
    b = segment(
        "f102-n2-p31002-t0-ip:198.51.100.8:22001",
        102,
        "HK B -> JP",
        b_entry,
        target("198.51.100.8", 22001, "198.51.100.8:22001", node_id=3),
        "linked",
    )
    shared = segment(
        "f103-n3-p22001-t0-ip:203.0.113.9:443",
        103,
        "JP -> US shared",
        shared_entry,
        target("203.0.113.9", 443, "203.0.113.9:443", node_id=4),
        "terminal",
    )
    if scope == "visible":
        b = {**b, "forwardName": "HK B -> JP", "userId": 2, "userName": "xiaoming"}
        return {
            "revision": "visible-1",
            "scope": "visible",
            "generatedAt": 1,
            "nodes": [{"id": 1, "name": "HK-01", "status": 1}],
            "segments": [a],
            "links": [],
            "results": {"f101-n1-p31001-t0-ip:198.51.100.8:22001": {"status": "ok", "latencyMs": 42}},
        }
    return {
        "revision": "full-1",
        "scope": "full",
        "generatedAt": 1,
        "nodes": [
            {"id": 1, "name": "HK-01", "status": 1},
            {"id": 2, "name": "HK-02", "status": 1},
            {"id": 3, "name": "JP-01", "status": 1},
            {"id": 4, "name": "US-01", "status": 1},
        ],
        "segments": [a, b, shared],
        "links": [
            {"upstreamSegmentId": a["id"], "entryId": shared_entry["id"], "forwardId": 103},
            {"upstreamSegmentId": b["id"], "entryId": shared_entry["id"], "forwardId": 103},
        ],
        "results": {
            a["id"]: {"status": "ok", "latencyMs": 42},
            b["id"]: {"status": "ok", "latencyMs": 48},
            shared["id"]: {"status": "ok", "latencyMs": 82},
        },
    }


def multi_entry_snapshot():
    first = entry("f201-n1-p31001", 201, 1, "HK-01", "192.0.2.41", 31001)
    second = entry("f201-n2-p31002", 201, 2, "HK-02", "192.0.2.42", 31002)
    up_entry = entry("f202-n3-p31002", 202, 2, "HK-02", "192.0.2.42", 31002)
    down_a = segment(
        "f201-n1-p31001-t0-ip:203.0.113.50:443",
        201,
        "two entries",
        first,
        target("203.0.113.50", 443, "203.0.113.50:443"),
        "terminal",
    )
    down_b = segment(
        "f201-n2-p31002-t0-ip:203.0.113.50:443",
        201,
        "two entries",
        second,
        target("203.0.113.50", 443, "203.0.113.50:443"),
        "terminal",
    )
    up = segment(
        "f202-n3-p31002-t0-ip:192.0.2.42:31002",
        202,
        "upstream only second",
        up_entry,
        target("192.0.2.42", 31002, "192.0.2.42:31002"),
        "linked",
    )
    return {
        "revision": "multi-1",
        "scope": "full",
        "generatedAt": 1,
        "nodes": [
            {"id": 1, "name": "HK-01", "status": 1},
            {"id": 2, "name": "HK-02", "status": 1},
        ],
        "segments": [down_a, down_b, up],
        "links": [
            {"upstreamSegmentId": up["id"], "entryId": "f201-n2-p31002", "forwardId": 201},
        ],
        "results": {},
    }


def forward_list():
    base = {
        "userId": 1,
        "userName": "admin_user",
        "tunnelId": 1,
        "tunnelName": "tunnel",
        "strategy": "round",
        "status": 1,
        "inx": 0,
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
    }
    return [
        {**base, "id": 101, "name": "HK A -> JP", "inIp": "192.0.2.1:31001", "inPort": 31001, "remoteAddr": "198.51.100.8:22001"},
        {**base, "id": 102, "name": "HK B -> JP", "inIp": "192.0.2.2:31002", "inPort": 31002, "remoteAddr": "198.51.100.8:22001"},
        {**base, "id": 103, "name": "JP -> US shared", "inIp": "198.51.100.8:22001", "inPort": 22001, "remoteAddr": "203.0.113.9:443"},
        {**base, "id": 201, "name": "two entries", "inIp": "192.0.2.41:31001", "inPort": 31001, "remoteAddr": "203.0.113.50:443"},
        {**base, "id": 202, "name": "upstream only second", "inIp": "192.0.2.42:31002", "inPort": 31002, "remoteAddr": "192.0.2.42:31002"},
    ]


def install_mocks(page: Page, snapshot_data: dict, forwards=None):
    data = {
        "session/current": {
            "userId": 1,
            "role_id": 0,
            "name": "admin_user",
            "expiresAt": 4102444800000,
        },
        "network/snapshot": snapshot_data,
        "forward/list": forward_list() if forwards is None else forwards,
        "tunnel/user/tunnel": [
            {"id": 1, "name": "tunnel", "portRangeMin": 30000, "portRangeMax": 39999, "portRanges": [{"min": 30000, "max": 39999}], "type": 1}
        ],
        "tunnel/list": [
            {"id": 1, "name": "tunnel", "type": 1, "status": 1, "inNodeId": [{"chainType": 1, "inx": 1, "nodeId": 1, "strategy": "round"}]}
        ],
        "node/list": [
            {"id": 1, "name": "HK-01", "status": 1, "serverIp": "192.0.2.1", "serverIpV4": "192.0.2.1", "serverIpV6": ""},
            {"id": 2, "name": "HK-02", "status": 1, "serverIp": "192.0.2.2", "serverIpV4": "192.0.2.2", "serverIpV6": ""},
            {"id": 3, "name": "JP-01", "status": 1, "serverIp": "198.51.100.8", "serverIpV4": "198.51.100.8", "serverIpV6": ""},
            {"id": 4, "name": "US-01", "status": 1, "serverIp": "203.0.113.9", "serverIpV4": "203.0.113.9", "serverIpV6": ""},
        ],
    }

    def handle(route):
        path = route.request.url.split("/api/v1/")[1].split("?")[0]
        payload = data.get(path, [])
        route.fulfill(json={"code": 0, "msg": "", "data": payload})

    page.route("**/api/v1/**", handle)


def open_forward(page: Page, frontend_url: str, snapshot_data: dict):
    install_mocks(page, snapshot_data)
    page.goto(f"{frontend_url}/forward")
    expect(page.get_by_test_id("network-path-view")).to_be_visible(timeout=10000)


def test_desktop_full_path_shared_rule_impact_and_actions(page: Page, frontend_url: str):
    page.set_viewport_size({"width": 1280, "height": 900})
    open_forward(page, frontend_url, merged_snapshot())
    view = page.get_by_test_id("network-path-view")
    expect(view).to_contain_text("完整路径")
    expect(view).to_contain_text("3 条规则")
    merged = view.get_by_test_id("network-merged-path")
    expect(merged).to_be_visible()
    expect(merged.get_by_test_id("network-merge-source")).to_have_count(2)
    expect(merged.get_by_test_id("network-path-node")).to_have_count(4)
    expect(view).to_contain_text("42 ms")
    expect(view).to_contain_text("48 ms")
    expect(view).to_contain_text("82 ms")
    expect(merged.get_by_role("button", name="打开规则 JP -> US shared")).to_have_count(1)
    # Desktop lays out the shared downstream to the right of the two sources.
    hk_box = merged.get_by_test_id("network-path-node").filter(has_text="HK-01").bounding_box()
    shared_box = merged.get_by_test_id("network-path-node").filter(has_text="JP-01").bounding_box()
    assert hk_box and shared_box and shared_box["x"] > hk_box["x"] + 40

    shared_node = merged.get_by_test_id("network-path-node").filter(has_text="JP-01")
    shared_node.get_by_role("button", name="追踪路径 JP-01 198.51.100.8:22001").click()
    impact = merged.get_by_test_id("network-impact-panel")
    expect(impact).to_be_visible()
    expect(impact).to_contain_text("2 条上游入口")
    expect(impact).to_contain_text("HK-01")
    expect(impact).to_contain_text("HK-02")

    # Open the original rule detail/action sheet from the tree.
    merged.get_by_role("button", name="打开规则 JP -> US shared").click()
    expect(page.get_by_text("诊断", exact=True)).to_be_visible()
    expect(page.get_by_text("编辑", exact=True)).to_be_visible()
    page.keyboard.press("Escape")


def test_mobile_full_path_stacks_vertical_and_stays_readable(page: Page, frontend_url: str):
    page.set_viewport_size({"width": 390, "height": 844})
    open_forward(page, frontend_url, merged_snapshot())
    view = page.get_by_test_id("network-path-view")
    merged = view.get_by_test_id("network-merged-path")
    expect(merged).to_be_visible()
    expect(merged.get_by_test_id("network-merge-source")).to_have_count(2)
    expect(view).to_contain_text("42 ms")
    expect(view).to_contain_text("82 ms")
    hk_box = merged.get_by_test_id("network-path-node").filter(has_text="HK-01").bounding_box()
    shared_box = merged.get_by_test_id("network-path-node").filter(has_text="JP-01").bounding_box()
    assert hk_box and shared_box and shared_box["y"] > hk_box["y"] + 40
    overflow = page.evaluate(
        "() => document.documentElement.scrollWidth - document.documentElement.clientWidth"
    )
    assert overflow <= 1


def test_normal_user_sees_visible_path_label(page: Page, frontend_url: str):
    snapshot_data = merged_snapshot(scope="visible")
    user_forward = {
        **forward_list()[0],
        "id": 101,
        "userId": 2,
        "userName": "xiaoming",
    }
    install_mocks(page, snapshot_data, forwards=[user_forward])
    page.route(
        "**/api/v1/session/current",
        lambda route: route.fulfill(
            json={
                "code": 0,
                "msg": "",
                "data": {"userId": 2, "role_id": 1, "name": "xiaoming", "expiresAt": 4102444800000},
            }
        ),
    )
    page.route(
        "**/api/v1/user/package",
        lambda route: route.fulfill(
            json={
                "code": 0,
                "msg": "",
                "data": {
                    "userInfo": {
                        "id": 2,
                        "name": "xiaoming",
                        "user": "xiaoming",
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
        ),
    )
    page.goto(f"{frontend_url}/forward")
    view = page.get_by_test_id("network-path-view")
    expect(view).to_contain_text("可见路径")
    expect(view).not_to_contain_text("JP -> US shared")


def test_multi_entry_rule_only_second_port_is_linked(page: Page, frontend_url: str):
    page.set_viewport_size({"width": 1280, "height": 900})
    open_forward(page, frontend_url, multi_entry_snapshot())
    cards = page.get_by_test_id("network-rule-card")
    expect(cards.filter(has_text="two entries")).to_have_count(2)
    expect(cards.filter(has_text="192.0.2.41:31001")).to_have_count(1)
    second = cards.filter(has_text="192.0.2.42:31002").filter(has_text="two entries")
    expect(second).to_have_count(1)
    second.get_by_role("button", name="追踪入口 HK-02 192.0.2.42:31002").click()
    expect(second.get_by_test_id("network-impact-panel")).to_contain_text("1 条上游入口")
    first = cards.filter(has_text="192.0.2.41:31001")
    first.get_by_role("button", name="追踪入口 HK-01 192.0.2.41:31001").click()
    expect(first.get_by_test_id("network-impact-panel")).to_contain_text("无可见上游")


def states_snapshot():
    nodes = [
        {"id": 1, "name": "E", "status": 1},
        {"id": 2, "name": "A", "status": 1},
        {"id": 3, "name": "B", "status": 1},
        {"id": 4, "name": "AMB", "status": 1},
        {"id": 5, "name": "PAUSED", "status": 1},
        {"id": 6, "name": "OFFLINE", "status": 0},
    ]
    e_entry = entry("f301-n1-p3000", 301, 1, "E", "192.0.2.1", 3000)
    branches = []
    results = {}
    for idx, (ip, port, status, latency) in enumerate(
        [
            ("198.51.100.1", 80, "ok", 11),
            ("198.51.100.2", 80, "timeout", None),
            ("198.51.100.3", 80, "untested", None),
        ]
    ):
        seg_id = f"f301-n1-p3000-t{idx}-ip:{ip}:{port}"
        branches.append(
            segment(
                seg_id,
                301,
                "three-target rule",
                e_entry,
                target(ip, port, f"{ip}:{port}", count=3, index=idx, node_id=None),
                "terminal",
                strategy="hash",
            )
        )
        results[seg_id] = {"status": status, "latencyMs": latency}
    a_entry = entry("f302-n2-p1000", 302, 2, "A", "192.0.2.10", 1000)
    b_entry = entry("f303-n3-p2000", 303, 3, "B", "192.0.2.11", 2000)
    a = segment(
        "f302-n2-p1000-t0-ip:192.0.2.11:2000",
        302,
        "cycle A->B",
        a_entry,
        target("192.0.2.11", 2000, "192.0.2.11:2000", node_id=3),
        "linked",
    )
    b = segment(
        "f303-n3-p2000-t0-ip:192.0.2.10:1000",
        303,
        "cycle B->A",
        b_entry,
        target("192.0.2.10", 1000, "192.0.2.10:1000", node_id=2),
        "linked",
    )
    amb = segment(
        "f304-n4-p4000-t0-ip:192.0.2.30:80",
        304,
        "ambiguous rule",
        entry("f304-n4-p4000", 304, 4, "AMB", "192.0.2.20", 4000),
        target("192.0.2.30", 80, "192.0.2.30:80", node_id=None),
        "ambiguous",
    )
    paused = segment(
        "f305-n5-p4001-t0-ip:192.0.2.31:81",
        305,
        "paused rule",
        entry("f305-n5-p4001", 305, 5, "PAUSED", "192.0.2.21", 4001),
        target("192.0.2.31", 81, "192.0.2.31:81", node_id=None),
        "terminal",
        paused=True,
    )
    offline = segment(
        "f306-n6-p4002-t0-ip:192.0.2.32:82",
        306,
        "offline rule",
        entry("f306-n6-p4002", 306, 6, "OFFLINE", "192.0.2.22", 4002),
        target("192.0.2.32", 82, "192.0.2.32:82", node_id=None),
        "terminal",
    )
    udp_only = segment(
        "f307-n2-p4003-t0-ip:192.0.2.33:83",
        307,
        "udp only rule",
        entry("f307-n2-p4003", 307, 2, "A", "192.0.2.23", 4003),
        target("192.0.2.33", 83, "192.0.2.33:83", node_id=None),
        "terminal",
    )
    udp_only["protocols"] = ["udp"]
    udp_only["tcpSupported"] = False
    return {
        "revision": "states-1",
        "scope": "full",
        "generatedAt": 1,
        "nodes": nodes,
        "segments": branches + [a, b, amb, paused, offline, udp_only],
        "links": [
            {"upstreamSegmentId": a["id"], "entryId": b_entry["id"], "forwardId": 303},
            {"upstreamSegmentId": b["id"], "entryId": a_entry["id"], "forwardId": 302},
        ],
        "results": results,
    }


def states_forward_list():
    base = forward_list()[0]
    return [
        {**base, "id": 301, "name": "three-target rule", "remoteAddr": "198.51.100.1:80,198.51.100.2:80,198.51.100.3:80", "strategy": "hash"},
        {**base, "id": 302, "name": "cycle A->B", "remoteAddr": "192.0.2.11:2000"},
        {**base, "id": 303, "name": "cycle B->A", "remoteAddr": "192.0.2.10:1000"},
        {**base, "id": 304, "name": "ambiguous rule", "remoteAddr": "192.0.2.30:80"},
        {**base, "id": 305, "name": "paused rule", "remoteAddr": "192.0.2.31:81", "status": 0},
        {**base, "id": 306, "name": "offline rule", "remoteAddr": "192.0.2.32:82"},
        {**base, "id": 307, "name": "udp only rule", "remoteAddr": "192.0.2.33:83"},
    ]


def test_browser_states_branches_cycle_ambiguity_paused_offline(page: Page, frontend_url: str):
    page.set_viewport_size({"width": 1280, "height": 900})
    install_mocks(page, states_snapshot(), forwards=states_forward_list())
    page.goto(f"{frontend_url}/forward")
    view = page.get_by_test_id("network-path-view")
    expect(view).to_be_visible(timeout=10000)

    # Three target branches keep one rule and show strategy/candidates.
    multi_card = page.get_by_test_id("network-rule-card").filter(has_text="three-target rule")
    expect(multi_card).to_have_count(1)
    expect(multi_card).to_contain_text("IP 哈希")
    expect(multi_card).to_contain_text("3 个候选去向")
    expect(multi_card.get_by_test_id("network-branch")).to_have_count(3)
    expect(multi_card).to_contain_text("11 ms")
    expect(multi_card).to_contain_text("超时")

    # Pure cycle is folded into one warning group and remains operable.
    cycle = page.get_by_test_id("network-cycle-group")
    expect(cycle).to_have_count(1)
    expect(cycle).to_contain_text("检测到循环")
    expect(cycle.get_by_test_id("network-rule-card")).to_have_count(2)
    cycle.get_by_role("button", name="打开规则 cycle A->B").click()
    expect(page.get_by_text("诊断", exact=True)).to_be_visible()
    page.keyboard.press("Escape")

    # Ambiguous / paused / offline / UDP-only states are distinguishable.
    expect(view).to_contain_text("待确认")
    expect(page.get_by_test_id("network-rule-card").filter(has_text="paused rule")).to_contain_text("暂停")
    expect(page.get_by_test_id("network-rule-card").filter(has_text="offline rule")).to_contain_text("离线")
    udp_card = page.get_by_test_id("network-rule-card").filter(has_text="udp only rule")
    expect(udp_card).to_contain_text("仅 UDP")
    expect(udp_card).to_contain_text("不支持 TCP 检测")


def large_concentrated_snapshot(count: int = 10000):
    entry_one = {
        "id": "f1-n1-p30000",
        "forwardId": 1,
        "nodeId": 1,
        "nodeName": "HK-01",
        "ip": "192.0.2.1",
        "addresses": ["192.0.2.1"],
        "port": 30000,
        "bindIp": "",
        "wildcard": True,
        "protocols": ["tcp", "udp"],
        "tcpSupported": True,
        "countryCode": "HK",
        "countrySource": "auto",
    }
    nodes = [
        {"id": 1, "name": "HK-01", "status": 1, "countryCode": "HK", "countrySource": "auto"},
        {"id": 2, "name": "JP-01", "status": 1, "countryCode": "JP", "countrySource": "auto"},
    ]
    segments = []
    results = {}
    forwards = []
    for index in range(count):
        forward_id = index + 1
        port = 30000 + index
        entry_id = f"f{forward_id}-n1-p{port}"
        seg_id = f"{entry_id}-t0-ip:198.51.100.8:443"
        segments.append(
            {
                **segment(
                    seg_id,
                    forward_id,
                    f"Rule {forward_id}",
                    {
                        **entry_one,
                        "id": entry_id,
                        "forwardId": forward_id,
                        "port": port,
                    },
                    target("198.51.100.8", 443, "198.51.100.8:443", node_id=2),
                    "terminal",
                ),
                "entry": {
                    **entry_one,
                    "id": entry_id,
                    "forwardId": forward_id,
                    "port": port,
                },
            }
        )
        results[seg_id] = {"status": "ok", "latencyMs": 42}
        forwards.append(
            {
                **forward_list()[0],
                "id": forward_id,
                "name": f"Rule {forward_id}",
                "inIp": f"192.0.2.1:{port}",
                "inPort": port,
                "remoteAddr": "198.51.100.8:443",
            }
        )
    return {
        "revision": f"large-{count}",
        "scope": "full",
        "generatedAt": 1,
        "nodes": nodes,
        "segments": segments,
        "links": [],
        "results": results,
    }, forwards, nodes


def test_large_snapshot_renders_bounded_and_remains_operable(page: Page, frontend_url: str):
    page.set_viewport_size({"width": 1280, "height": 900})
    snapshot_data, forwards, nodes = large_concentrated_snapshot()
    data = {
        "session/current": {
            "userId": 1,
            "role_id": 0,
            "name": "admin_user",
            "expiresAt": 4102444800000,
        },
        "network/snapshot": snapshot_data,
        "forward/list": forwards,
        "tunnel/user/tunnel": [
            {
                "id": 1,
                "name": "tunnel",
                "portRangeMin": 30000,
                "portRangeMax": 65000,
                "portRanges": [{"min": 30000, "max": 65000}],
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
        "node/list": nodes,
    }

    def handle(route):
        path = route.request.url.split("/api/v1/")[1].split("?")[0]
        route.fulfill(json={"code": 0, "msg": "", "data": data.get(path, [])})

    page.route("**/api/v1/**", handle)
    page.goto(f"{frontend_url}/forward")
    view = page.get_by_test_id("network-path-view")
    expect(view).to_be_visible(timeout=30000)
    expect(page.get_by_test_id("network-render-limit-notice")).to_contain_text("10000")
    cards = page.get_by_test_id("network-rule-card")
    expect(cards).to_have_count(200)
    expect(page.get_by_test_id("network-path-component")).to_have_count(200)

    # Selecting a dense line bounds detail rows while keeping the count.
    globe = page.get_by_test_id("network-globe")
    toggle = globe.get_by_test_id("globe-toggle-routes")
    toggle.click()
    expect(toggle).to_have_attribute("aria-pressed", "true")
    line = globe.locator('[data-globe-line="HK>JP"]')
    expect(line).to_have_attribute("data-globe-line-rules", "10000")
    line.click()
    details = globe.get_by_test_id("globe-line-details")
    expect(details).to_contain_text("10000 条规则")
    expect(globe.get_by_test_id("globe-line-member")).to_have_count(200)
    expect(globe.get_by_test_id("globe-detail-limit-notice")).to_contain_text("10000")

    # List and table views are bounded and search can still reach a late rule.
    page.get_by_role("button", name="表格").click()
    expect(page.get_by_test_id("forward-render-limit-notice")).to_contain_text("10000")
    expect(page.locator("main table tbody tr")).to_have_count(200)
    search = page.get_by_placeholder("搜索规则名称")
    search.fill("Rule 9999")
    expect(page.locator("main table tbody tr")).to_have_count(1)
    expect(page.locator("main table tbody tr")).to_contain_text("Rule 9999")

    # Filters also reach the full data set, and a narrowed rule is operable.
    search.fill("")
    page.get_by_role("button", name="筛选", exact=True).click()
    dialog = page.get_by_role("dialog")
    expect(dialog).to_be_visible()
    dialog.get_by_placeholder("请输入具体端口号").fill("39998")
    page.keyboard.press("Escape")
    expect(dialog).to_be_hidden()
    expect(page.locator("main table tbody tr")).to_have_count(1)
    expect(page.locator("main table tbody tr")).to_contain_text("Rule 9999")
    expect(page.get_by_test_id("forward-render-limit-notice")).to_have_count(0)
    page.locator("main table tbody tr").get_by_role("button", name="Rule 9999").click()
    expect(page.get_by_text("诊断", exact=True)).to_be_visible()
    page.keyboard.press("Escape")
    page.get_by_role("button", name="筛选 · 1", exact=True).click()
    dialog = page.get_by_role("dialog")
    dialog.get_by_role("button", name="重置", exact=True).click()
    page.keyboard.press("Escape")
    expect(dialog).to_be_hidden()
    expect(page.get_by_test_id("forward-render-limit-notice")).to_contain_text("10000")
    expect(page.locator("main table tbody tr")).to_have_count(200)

    page.get_by_role("button", name="分组").click()
    search.fill("")
    expect(page.get_by_test_id("forward-render-limit-notice")).to_contain_text("10000")
    expect(page.locator("main .list-row")).to_have_count(200)
    search.fill("Rule 9999")
    rows = page.locator("main .list-row")
    expect(rows).to_have_count(1)
    expect(rows.first).to_contain_text("Rule 9999")


def markable_snapshot():
    up_entry = entry("f101-n1-p31001", 101, 1, "HK-01", "192.0.2.120", 10001)
    down_entry = entry("f102-n2-p30001", 102, 2, "JP-01", "192.0.2.150", 30001)
    up = segment(
        "f101-n1-p31001-t0-ip:198.51.100.160:20001",
        101,
        "120 -> 160",
        up_entry,
        target("198.51.100.160", 20001, "198.51.100.160:20001"),
        "terminal",
    )
    down = segment(
        "f102-n2-p30001-t0-ip:198.51.100.50:40001",
        102,
        "150 -> 50",
        down_entry,
        target("198.51.100.50", 40001, "198.51.100.50:40001"),
        "terminal",
    )
    return {
        "revision": "mark-0",
        "scope": "full",
        "generatedAt": 1,
        "nodes": [
            {"id": 1, "name": "HK-01", "status": 1},
            {"id": 2, "name": "JP-01", "status": 1},
        ],
        "segments": [up, down],
        "links": [],
        "results": {
            up["id"]: {"status": "ok", "latencyMs": 42},
            down["id"]: {"status": "ok", "latencyMs": 82},
        },
    }


def markable_forward_list():
    base = forward_list()[0]
    return [
        {
            **base,
            "id": 101,
            "name": "120 -> 160",
            "inIp": "192.0.2.120:10001",
            "inPort": 10001,
            "remoteAddr": "198.51.100.160:20001",
        },
        {
            **base,
            "id": 102,
            "name": "150 -> 50",
            "inIp": "192.0.2.150:30001",
            "inPort": 30001,
            "remoteAddr": "198.51.100.50:40001",
        },
    ]


def install_markable_mocks(page: Page):
    state = {"snapshot": markable_snapshot(), "nextMarker": 77}

    def candidates_for(body):
        return {
            "targets": [
                {
                    "index": 0,
                    "raw": "198.51.100.160:20001",
                    "host": "198.51.100.160",
                    "port": 20001,
                }
            ],
            "candidates": [
                {
                    "entryId": "f102-n2-p30001",
                    "forwardId": 102,
                    "forwardName": "150 -> 50",
                    "nodeId": 2,
                    "nodeName": "JP-01",
                    "ip": "192.0.2.150",
                    "addresses": ["192.0.2.150"],
                    "port": 30001,
                    "protocols": ["tcp", "udp"],
                    "tcpSupported": True,
                    "remoteAddr": "198.51.100.50:40001",
                }
            ],
        }

    data = {
        "session/current": {
            "userId": 1,
            "role_id": 0,
            "name": "admin_user",
            "expiresAt": 4102444800000,
        },
        "forward/list": markable_forward_list(),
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
        "node/list": [
            {
                "id": 1,
                "name": "HK-01",
                "status": 1,
                "serverIp": "192.0.2.120",
                "serverIpV4": "192.0.2.120",
                "serverIpV6": "",
            },
            {
                "id": 2,
                "name": "JP-01",
                "status": 1,
                "serverIp": "192.0.2.150",
                "serverIpV4": "192.0.2.150",
                "serverIpV6": "",
            },
        ],
    }

    def handle(route):
        request = route.request
        path = request.url.split("/api/v1/")[1].split("?")[0]
        body = {}
        if request.post_data:
            try:
                body = request.post_data_json or {}
            except Exception:
                body = {}
        if path == "network/snapshot":
            route.fulfill(
                json={"code": 0, "msg": "", "data": state["snapshot"]}
            )
            return
        if path == "network/port-link/candidates":
            route.fulfill(
                json={"code": 0, "msg": "", "data": candidates_for(body)}
            )
            return
        if path == "network/port-link/create":
            marker_id = state["nextMarker"]
            state["nextMarker"] += 1
            assert body["upstreamForwardId"] == 101
            assert body["upstreamTargetIndex"] == 0
            assert body["downstreamEntryId"] == "f102-n2-p30001"
            assert body["upstreamTarget"] == "198.51.100.160:20001"
            assert body["downstreamEntryAddress"] == "192.0.2.150:30001"
            up = state["snapshot"]["segments"][0]
            down = state["snapshot"]["segments"][1]
            state["snapshot"]["links"] = [
                {
                    "upstreamSegmentId": up["id"],
                    "entryId": down["entry"]["id"],
                    "forwardId": down["forwardId"],
                    "source": "manual",
                    "markerId": marker_id,
                    "upstreamForwardId": up["forwardId"],
                    "upstreamTargetIndex": 0,
                    "upstreamTarget": "198.51.100.160:20001",
                }
            ]
            state["snapshot"]["revision"] = f"mark-{marker_id}"
            route.fulfill(
                json={
                    "code": 0,
                    "msg": "",
                    "data": {"id": marker_id},
                }
            )
            return
        if path == "network/port-link/delete":
            assert body["id"] == 77
            state["snapshot"]["links"] = []
            state["snapshot"]["revision"] = "mark-deleted"
            route.fulfill(json={"code": 0, "msg": "", "data": None})
            return
        payload = data.get(path, [])
        route.fulfill(json={"code": 0, "msg": "", "data": payload})

    page.route("**/api/v1/**", handle)
    return state


def perform_mark(page: Page, frontend_url: str):
    install_markable_mocks(page)
    page.goto(f"{frontend_url}/forward")
    expect(page.get_by_test_id("network-path-view")).to_be_visible(timeout=10000)
    expect(page.get_by_test_id("network-manual-link")).to_have_count(0)
    card = page.get_by_test_id("network-rule-card").filter(has_text="120 -> 160")
    card.get_by_role("button", name="打开规则 120 -> 160").click()
    page.get_by_role("button", name="标记端口已互联", exact=True).click()
    modal = page.get_by_test_id("port-link-modal")
    expect(modal).to_be_visible()
    expect(modal).to_contain_text(
        "如果你已在 IX 或第三方转发服务商后台把当前目标端口转发到下一条规则的入口端口，可以在这里标记这两个端口，补全转发链路。"
    )
    expect(modal).to_contain_text("仅用于补全链路展示，不会修改实际转发配置。")
    expect(modal).to_contain_text("198.51.100.160:20001")
    search = modal.get_by_role("textbox", name="搜索入口端口")
    search.fill("30001")
    candidate = modal.get_by_test_id("port-link-candidate")
    expect(candidate).to_have_count(1)
    expect(candidate).to_contain_text("150 -> 50")
    expect(candidate).to_contain_text("192.0.2.150:30001")
    candidate.click()
    modal.get_by_role("button", name="确认标记").click()
    expect(modal).to_be_hidden()
    expect(page.get_by_test_id("network-manual-link")).to_be_visible()


def test_mark_port_link_flow_reload_cancel_and_unmark(page: Page, frontend_url: str):
    page.set_viewport_size({"width": 1280, "height": 900})
    perform_mark(page, frontend_url)
    view = page.get_by_test_id("network-path-view")
    expect(view).to_contain_text("42 ms")
    expect(view).to_contain_text("82 ms")
    expect(page.get_by_test_id("network-rule-card")).to_have_count(2)
    expect(page.get_by_test_id("network-path-stage")).to_have_text(["入口", "落地"])
    cards = page.get_by_test_id("network-rule-card")
    up_box = cards.filter(has_text="120 -> 160").bounding_box()
    down_box = cards.filter(has_text="150 -> 50").bounding_box()
    assert up_box and down_box and down_box["x"] > up_box["x"] + 40

    # Manual connector shows endpoints, direction, source and note on click.
    connector = page.get_by_test_id("network-manual-link")
    connector.click()
    detail = page.get_by_test_id("network-manual-link-detail")
    expect(detail).to_be_visible()
    expect(detail).to_contain_text("端口已互联")
    expect(detail).to_contain_text("198.51.100.160:20001 → 192.0.2.150:30001")
    expect(detail).to_contain_text("此段转发由外部服务提供，已手动标记。")

    # Refresh keeps the saved marker.
    page.reload()
    expect(page.get_by_test_id("network-path-view")).to_be_visible(timeout=10000)
    expect(page.get_by_test_id("network-manual-link")).to_be_visible()

    # Action sheet lists the marker and can start unmarking.
    page.get_by_test_id("network-rule-card").filter(has_text="120 -> 160").get_by_role(
        "button", name="打开规则 120 -> 160"
    ).click()
    expect(page.get_by_role("dialog")).to_contain_text("端口已互联")
    page.keyboard.press("Escape")

    # Cancel keeps the marker; confirm removes it and restores two paths.
    page.get_by_test_id("network-manual-link").click()
    page.get_by_role("button", name="解除标记").click()
    confirm = page.get_by_role("dialog")
    expect(confirm).to_contain_text(
        "解除端口互联标记？解除后，完整路径将分开展示，不会影响实际转发。"
    )
    confirm.get_by_role("button", name="取消").click()
    expect(page.get_by_test_id("network-manual-link")).to_be_visible()
    page.get_by_test_id("network-manual-link").click()
    page.get_by_role("button", name="解除标记").click()
    page.get_by_role("dialog").get_by_role("button", name="解除标记").click()
    expect(page.get_by_test_id("network-manual-link")).to_have_count(0)
    expect(page.get_by_test_id("network-path-stage")).to_have_text(
        ["入口 → 落地", "入口 → 落地"]
    )


def test_mobile_mark_port_link_search_confirm_and_vertical_layout(
    page: Page, frontend_url: str
):
    page.set_viewport_size({"width": 390, "height": 844})
    perform_mark(page, frontend_url)
    view = page.get_by_test_id("network-path-view")
    expect(view.get_by_test_id("network-path-stage")).to_have_text(["入口", "落地"])
    cards = page.get_by_test_id("network-rule-card")
    up_box = cards.filter(has_text="120 -> 160").bounding_box()
    down_box = cards.filter(has_text="150 -> 50").bounding_box()
    assert up_box and down_box and down_box["y"] > up_box["y"] + 40
    expect(page.get_by_test_id("network-manual-link")).to_be_visible()
    overflow = page.evaluate(
        "() => document.documentElement.scrollWidth - document.documentElement.clientWidth"
    )
    assert overflow <= 1


def multi_port_link_snapshot():
    hk = entry("f101-n1-p10001", 101, 1, "HK-01", "192.0.2.120", 10001)
    sg = entry("f102-n2-p10002", 102, 2, "SG-01", "192.0.2.130", 10002)
    jp = entry("f103-n3-p30001", 103, 3, "JP-01", "192.0.2.150", 30001)
    us = entry("f103-n4-p30002", 103, 4, "US-01", "192.0.2.151", 30002)
    up_t0 = segment(
        "f101-n1-p10001-t0-ip:198.51.100.160:20001",
        101,
        "120 -> 160",
        hk,
        target("198.51.100.160", 20001, "198.51.100.160:20001", count=2, index=0),
        "terminal",
        strategy="hash",
    )
    up_t1 = segment(
        "f101-n1-p10001-t1-ip:198.51.100.161:20002",
        101,
        "120 -> 160",
        hk,
        target("198.51.100.161", 20002, "198.51.100.161:20002", count=2, index=1),
        "terminal",
        strategy="hash",
    )
    up2 = segment(
        "f102-n2-p10002-t0-ip:198.51.100.170:20001",
        102,
        "130 -> 170",
        sg,
        target("198.51.100.170", 20001, "198.51.100.170:20001"),
        "terminal",
    )
    down_jp = segment(
        "f103-n3-p30001-t0-ip:198.51.100.50:40001",
        103,
        "150 -> 50",
        jp,
        target("198.51.100.50", 40001, "198.51.100.50:40001"),
        "terminal",
    )
    down_us = segment(
        "f103-n4-p30002-t0-ip:198.51.100.50:40001",
        103,
        "150 -> 50",
        us,
        target("198.51.100.50", 40001, "198.51.100.50:40001"),
        "terminal",
    )
    return {
        "revision": "multi-mark-0",
        "scope": "full",
        "generatedAt": 1,
        "nodes": [
            {"id": 1, "name": "HK-01", "status": 1},
            {"id": 2, "name": "SG-01", "status": 1},
            {"id": 3, "name": "JP-01", "status": 1},
            {"id": 4, "name": "US-01", "status": 1},
        ],
        "segments": [up_t0, up_t1, up2, down_jp, down_us],
        "links": [],
        "results": {
            up_t0["id"]: {"status": "ok", "latencyMs": 42},
            up_t1["id"]: {"status": "ok", "latencyMs": 43},
            up2["id"]: {"status": "ok", "latencyMs": 48},
            down_jp["id"]: {"status": "ok", "latencyMs": 80},
            down_us["id"]: {"status": "ok", "latencyMs": 82},
        },
    }


def multi_port_link_forward_list():
    base = forward_list()[0]
    return [
        {
            **base,
            "id": 101,
            "name": "120 -> 160",
            "inIp": "192.0.2.120:10001",
            "inPort": 10001,
            "remoteAddr": "198.51.100.160:20001,198.51.100.161:20002",
        },
        {
            **base,
            "id": 102,
            "name": "130 -> 170",
            "inIp": "192.0.2.130:10002",
            "inPort": 10002,
            "remoteAddr": "198.51.100.170:20001",
        },
        {
            **base,
            "id": 103,
            "name": "150 -> 50",
            "inIp": "192.0.2.150:30001",
            "inPort": 30001,
            "remoteAddr": "198.51.100.50:40001",
        },
    ]


def install_multi_port_link_mocks(page: Page):
    forwards = multi_port_link_forward_list()
    state = {"snapshot": multi_port_link_snapshot(), "nextMarker": 77}
    nodes = [
        {"id": 1, "name": "HK-01", "status": 1, "serverIp": "192.0.2.120", "serverIpV4": "192.0.2.120", "serverIpV6": ""},
        {"id": 2, "name": "SG-01", "status": 1, "serverIp": "192.0.2.130", "serverIpV4": "192.0.2.130", "serverIpV6": ""},
        {"id": 3, "name": "JP-01", "status": 1, "serverIp": "192.0.2.150", "serverIpV4": "192.0.2.150", "serverIpV6": ""},
        {"id": 4, "name": "US-01", "status": 1, "serverIp": "192.0.2.151", "serverIpV4": "192.0.2.151", "serverIpV6": ""},
    ]

    def candidates_for(body):
        upstream_id = body.get("upstreamForwardId")
        upstream = next((f for f in forwards if f["id"] == upstream_id), None)
        targets = []
        for index, raw in enumerate((upstream or {}).get("remoteAddr", "").split(",")):
            raw = raw.strip()
            if not raw:
                continue
            host, port = raw.rsplit(":", 1)
            targets.append({"index": index, "raw": raw, "host": host, "port": int(port)})
        seen = set()
        candidates = []
        for seg in state["snapshot"]["segments"]:
            item = seg["entry"]
            if item["id"] in seen or seg["forwardId"] == upstream_id:
                continue
            seen.add(item["id"])
            downstream = next((f for f in forwards if f["id"] == seg["forwardId"]), None)
            candidates.append(
                {
                    "entryId": item["id"],
                    "forwardId": seg["forwardId"],
                    "forwardName": seg["forwardName"],
                    "nodeId": item["nodeId"],
                    "nodeName": item["nodeName"],
                    "ip": item["ip"],
                    "addresses": item["addresses"],
                    "port": item["port"],
                    "protocols": item["protocols"],
                    "tcpSupported": item["tcpSupported"],
                    "remoteAddr": downstream["remoteAddr"] if downstream else "",
                }
            )
        return {"targets": targets, "candidates": candidates}

    data = {
        "session/current": {
            "userId": 1,
            "role_id": 0,
            "name": "admin_user",
            "expiresAt": 4102444800000,
        },
        "forward/list": forwards,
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
        "node/list": nodes,
    }

    def handle(route):
        request = route.request
        path = request.url.split("/api/v1/")[1].split("?")[0]
        body = {}
        if request.post_data:
            try:
                body = request.post_data_json or {}
            except Exception:
                body = {}
        if path == "network/snapshot":
            route.fulfill(json={"code": 0, "msg": "", "data": state["snapshot"]})
            return
        if path == "network/port-link/candidates":
            route.fulfill(json={"code": 0, "msg": "", "data": candidates_for(body)})
            return
        if path == "network/port-link/create":
            marker_id = state["nextMarker"]
            state["nextMarker"] += 1
            upstream_id = body["upstreamForwardId"]
            target_index = body["upstreamTargetIndex"]
            entry_id = body["downstreamEntryId"]
            up_seg = next(
                seg
                for seg in state["snapshot"]["segments"]
                if seg["forwardId"] == upstream_id and seg["target"]["index"] == target_index
            )
            down_seg = next(
                seg
                for seg in state["snapshot"]["segments"]
                if seg["entry"]["id"] == entry_id
            )
            state["snapshot"]["links"].append(
                {
                    "upstreamSegmentId": up_seg["id"],
                    "entryId": entry_id,
                    "forwardId": down_seg["forwardId"],
                    "source": "manual",
                    "markerId": marker_id,
                    "upstreamForwardId": upstream_id,
                    "upstreamTargetIndex": target_index,
                    "upstreamTarget": up_seg["target"]["raw"],
                }
            )
            state["snapshot"]["revision"] = f"multi-mark-{marker_id}"
            route.fulfill(
                json={"code": 0, "msg": "", "data": {"id": marker_id}}
            )
            return
        if path == "network/port-link/delete":
            marker_id = body.get("id")
            state["snapshot"]["links"] = [
                link
                for link in state["snapshot"]["links"]
                if link.get("markerId") != marker_id
            ]
            state["snapshot"]["revision"] = f"multi-delete-{marker_id}"
            route.fulfill(json={"code": 0, "msg": "", "data": None})
            return
        route.fulfill(json={"code": 0, "msg": "", "data": data.get(path, [])})

    page.route("**/api/v1/**", handle)
    return state


def test_multi_target_multi_entry_shared_downstream_trace_and_single_unmark(
    page: Page, frontend_url: str
):
    page.set_viewport_size({"width": 1280, "height": 900})
    install_multi_port_link_mocks(page)
    page.goto(f"{frontend_url}/forward")
    view = page.get_by_test_id("network-path-view")
    expect(view).to_be_visible(timeout=10000)
    cards = page.get_by_test_id("network-rule-card")
    expect(cards).to_have_count(4)
    card101 = cards.filter(has_text="120 -> 160")
    expect(card101.get_by_test_id("network-branch")).to_have_count(2)

    # Multi-target rule: choose only the first branch and a concrete entry of
    # the multi-entry downstream rule.
    card101.get_by_role("button", name="打开规则 120 -> 160").click()
    page.get_by_role("button", name="标记端口已互联", exact=True).click()
    modal = page.get_by_test_id("port-link-modal")
    expect(modal).to_be_visible()
    targets = modal.get_by_test_id("port-link-target")
    expect(targets).to_have_count(2)
    targets.filter(has_text="198.51.100.160:20001").click()
    expect(modal.get_by_test_id("port-link-candidate")).to_have_count(3)
    search = modal.get_by_role("textbox", name="搜索入口端口")
    search.fill("30002")
    candidate = modal.get_by_test_id("port-link-candidate")
    expect(candidate).to_have_count(1)
    expect(candidate).to_contain_text("150 -> 50")
    expect(candidate).to_contain_text("192.0.2.151:30002")
    candidate.click()
    modal.get_by_role("button", name="确认标记").click()
    expect(modal).to_be_hidden()
    expect(page.get_by_test_id("network-manual-link")).to_have_count(1)
    card101 = cards.filter(has_text="120 -> 160")
    branch_t0 = card101.get_by_test_id("network-branch").filter(
        has_text="198.51.100.160:20001"
    )
    branch_t1 = card101.get_by_test_id("network-branch").filter(
        has_text="198.51.100.161:20002"
    )
    expect(branch_t0.get_by_test_id("network-manual-link")).to_have_count(1)
    expect(branch_t1.get_by_test_id("network-manual-link")).to_have_count(0)

    # Second upstream shares the same downstream concrete entry.
    card102 = cards.filter(has_text="130 -> 170")
    card102.get_by_role("button", name="打开规则 130 -> 170").click()
    page.get_by_role("button", name="标记端口已互联", exact=True).click()
    modal = page.get_by_test_id("port-link-modal")
    expect(modal).to_be_visible()
    expect(modal.get_by_test_id("port-link-current-target")).to_contain_text(
        "198.51.100.170:20001"
    )
    expect(modal.get_by_test_id("port-link-candidate")).to_have_count(3)
    modal.get_by_role("textbox", name="搜索入口端口").fill("30002")
    candidate = modal.get_by_test_id("port-link-candidate")
    expect(candidate).to_have_count(1)
    candidate.click()
    modal.get_by_role("button", name="确认标记").click()
    expect(modal).to_be_hidden()
    expect(page.get_by_test_id("network-manual-link")).to_have_count(2)

    # The shared downstream entry renders once and traces both visible upstreams.
    shared_card = cards.filter(has_text="150 -> 50").filter(
        has_text="192.0.2.151:30002"
    )
    expect(shared_card).to_have_count(1)
    expect(shared_card).to_contain_text("共享规则")
    shared_card.get_by_role(
        "button", name="追踪入口 US-01 192.0.2.151:30002"
    ).click()
    impact = shared_card.get_by_test_id("network-impact-panel")
    expect(impact).to_be_visible()
    expect(impact).to_contain_text("2 条上游入口")
    expect(impact).to_contain_text("120 -> 160")
    expect(impact).to_contain_text("130 -> 170")

    # Unmarking one shared marker leaves the other path intact.
    card101 = cards.filter(has_text="120 -> 160")
    connector = card101.get_by_test_id("network-manual-link")
    expect(connector).to_have_count(1)
    connector.click()
    detail = page.get_by_test_id("network-manual-link-detail")
    expect(detail).to_be_visible()
    expect(detail).to_contain_text("198.51.100.160:20001 → 192.0.2.151:30002")
    detail.get_by_role("button", name="解除标记").click()
    confirm = page.get_by_role("dialog")
    expect(confirm).to_contain_text(
        "解除端口互联标记？解除后，完整路径将分开展示，不会影响实际转发。"
    )
    confirm.get_by_role("button", name="解除标记").click()
    expect(page.get_by_test_id("network-manual-link")).to_have_count(1)
    expect(card101.get_by_test_id("network-manual-link")).to_have_count(0)
    expect(
        cards.filter(has_text="130 -> 170").get_by_test_id("network-manual-link")
    ).to_have_count(1)
    shared_card = cards.filter(has_text="150 -> 50").filter(
        has_text="192.0.2.151:30002"
    )
    expect(shared_card.get_by_test_id("network-impact-panel")).to_contain_text(
        "1 条上游入口"
    )
    expect(shared_card.get_by_test_id("network-impact-panel")).to_contain_text(
        "130 -> 170"
    )


def test_port_link_stale_target_prompts_reselect_and_refreshes(page: Page, frontend_url: str):
    page.set_viewport_size({"width": 1280, "height": 900})
    state = install_markable_mocks(page)
    current = {
        "index": 0,
        "raw": "198.51.100.160:20001",
        "host": "198.51.100.160",
        "port": 20001,
    }
    creates = []

    def candidates_override(route):
        body = route.request.post_data_json or {}
        if body.get("upstreamTargetIndex") is None:
            targets = [dict(current)]
            candidates = []
        else:
            targets = []
            candidates = [
                {
                    "entryId": "f102-n2-p30001",
                    "forwardId": 102,
                    "forwardName": "150 -> 50",
                    "nodeId": 2,
                    "nodeName": "JP-01",
                    "ip": "192.0.2.150",
                    "addresses": ["192.0.2.150"],
                    "port": 30001,
                    "protocols": ["tcp", "udp"],
                    "tcpSupported": True,
                    "remoteAddr": "198.51.100.50:40001",
                }
            ]
        route.fulfill(json={"code": 0, "msg": "", "data": {"targets": targets, "candidates": candidates}})

    def create_override(route):
        body = route.request.post_data_json or {}
        creates.append(body)
        if body.get("upstreamTarget") != current["raw"]:
            route.fulfill(json={"code": -1, "msg": "当前目标端口已变化，请重新选择目标", "data": None})
            return
        marker_id = state["nextMarker"]
        state["nextMarker"] += 1
        up = state["snapshot"]["segments"][0]
        down = state["snapshot"]["segments"][1]
        state["snapshot"]["links"] = [
            {
                "upstreamSegmentId": up["id"],
                "entryId": down["entry"]["id"],
                "forwardId": down["forwardId"],
                "source": "manual",
                "markerId": marker_id,
                "upstreamForwardId": up["forwardId"],
                "upstreamTargetIndex": 0,
                "upstreamTarget": body["upstreamTarget"],
            }
        ]
        route.fulfill(json={"code": 0, "msg": "", "data": {"id": marker_id}})

    page.route("**/api/v1/network/port-link/candidates", candidates_override)
    page.route("**/api/v1/network/port-link/create", create_override)
    page.goto(f"{frontend_url}/forward")
    expect(page.get_by_test_id("network-path-view")).to_be_visible(timeout=10000)
    card = page.get_by_test_id("network-rule-card").filter(has_text="120 -> 160")
    card.get_by_role("button", name="打开规则 120 -> 160").click()
    page.get_by_role("button", name="标记端口已互联", exact=True).click()
    modal = page.get_by_test_id("port-link-modal")
    expect(modal).to_be_visible()
    expect(modal.get_by_test_id("port-link-current-target")).to_have_text(
        "198.51.100.160:20001"
    )
    modal.get_by_test_id("port-link-candidate").click()

    # The rule's target changes at the same index while the modal is open.
    current.update(
        {
            "raw": "198.51.100.161:20002",
            "host": "198.51.100.161",
            "port": 20002,
        }
    )
    modal.get_by_role("button", name="确认标记").click()
    expect(modal.get_by_role("alert")).to_contain_text("请重新选择")
    expect(modal).to_be_visible()
    expect(modal.get_by_test_id("port-link-current-target")).to_have_text(
        "198.51.100.161:20002"
    )
    expect(page.get_by_test_id("network-manual-link")).to_have_count(0)
    assert creates[0]["upstreamTarget"] == "198.51.100.160:20001"
    assert creates[0]["downstreamEntryAddress"] == "192.0.2.150:30001"

    # Reselecting with the refreshed identity succeeds.
    modal.get_by_test_id("port-link-candidate").click()
    modal.get_by_role("button", name="确认标记").click()
    expect(modal).to_be_hidden()
    expect(page.get_by_test_id("network-manual-link")).to_have_count(1)
    assert creates[-1]["upstreamTarget"] == "198.51.100.161:20002"


def test_port_link_stale_deleted_target_and_missing_entry_prompt_reselect(
    page: Page, frontend_url: str
):
    page.set_viewport_size({"width": 1280, "height": 900})
    state = install_markable_mocks(page)
    targets = [
        {
            "index": 0,
            "raw": "198.51.100.160:20001",
            "host": "198.51.100.160",
            "port": 20001,
        },
        {
            "index": 1,
            "raw": "198.51.100.161:20002",
            "host": "198.51.100.161",
            "port": 20002,
        },
    ]
    old_entry = {
        "entryId": "f102-n2-p30001",
        "forwardId": 102,
        "forwardName": "150 -> 50",
        "nodeId": 2,
        "nodeName": "JP-01",
        "ip": "192.0.2.150",
        "addresses": ["192.0.2.150"],
        "port": 30001,
        "protocols": ["tcp", "udp"],
        "tcpSupported": True,
        "remoteAddr": "198.51.100.50:40001",
    }
    new_entry = {
        **old_entry,
        "entryId": "f102-n2-p30002",
        "ip": "192.0.2.151",
        "addresses": ["192.0.2.151"],
        "port": 30002,
    }
    entries = [old_entry]
    creates = []

    def candidates_override(route):
        body = route.request.post_data_json or {}
        if body.get("upstreamTargetIndex") is None:
            route.fulfill(
                json={
                    "code": 0,
                    "msg": "",
                    "data": {"targets": [dict(item) for item in targets], "candidates": []},
                }
            )
            return
        route.fulfill(
            json={
                "code": 0,
                "msg": "",
                "data": {"targets": [], "candidates": [dict(item) for item in entries]},
            }
        )

    def create_override(route):
        body = route.request.post_data_json or {}
        creates.append(body)
        index = body.get("upstreamTargetIndex")
        if (
            index is None
            or index < 0
            or index >= len(targets)
            or body.get("upstreamTarget") != targets[index]["raw"]
        ):
            route.fulfill(
                json={
                    "code": -1,
                    "msg": "当前目标端口已变化，请重新选择目标",
                    "data": None,
                }
            )
            return
        entry = next(
            (item for item in entries if item["entryId"] == body.get("downstreamEntryId")),
            None,
        )
        if entry is None:
            route.fulfill(
                json={
                    "code": -1,
                    "msg": "下游入口端口已变化，请重新选择入口",
                    "data": None,
                }
            )
            return
        marker_id = state["nextMarker"]
        state["nextMarker"] += 1
        down_segment = next(
            seg
            for seg in state["snapshot"]["segments"]
            if seg["entry"]["id"] == entry["entryId"]
        )
        up_segment = next(
            seg
            for seg in state["snapshot"]["segments"]
            if seg["forwardId"] == 101 and seg["target"]["index"] == index
        )
        state["snapshot"]["links"] = [
            {
                "upstreamSegmentId": up_segment["id"],
                "entryId": entry["entryId"],
                "forwardId": down_segment["forwardId"],
                "source": "manual",
                "markerId": marker_id,
                "upstreamForwardId": 101,
                "upstreamTargetIndex": index,
                "upstreamTarget": targets[index]["raw"],
            }
        ]
        route.fulfill(json={"code": 0, "msg": "", "data": {"id": marker_id}})

    page.route("**/api/v1/network/port-link/candidates", candidates_override)
    page.route("**/api/v1/network/port-link/create", create_override)
    page.goto(f"{frontend_url}/forward")
    expect(page.get_by_test_id("network-path-view")).to_be_visible(timeout=10000)
    card = page.get_by_test_id("network-rule-card").filter(has_text="120 -> 160")
    card.get_by_role("button", name="打开规则 120 -> 160").click()
    page.get_by_role("button", name="标记端口已互联", exact=True).click()
    modal = page.get_by_test_id("port-link-modal")
    expect(modal).to_be_visible()
    modal.get_by_test_id("port-link-target").filter(
        has_text="198.51.100.161:20002"
    ).click()
    expect(modal.get_by_test_id("port-link-candidate")).to_have_count(1)
    modal.get_by_test_id("port-link-candidate").click()

    # The selected target branch is removed while the modal stays open.
    targets.pop()
    modal.get_by_role("button", name="确认标记").click()
    expect(modal.get_by_role("alert")).to_contain_text("请重新选择")
    expect(modal.get_by_test_id("port-link-current-target")).to_have_text(
        "198.51.100.160:20001"
    )
    expect(modal.get_by_test_id("port-link-candidate")).to_contain_text(
        "192.0.2.150:30001"
    )
    modal.get_by_test_id("port-link-candidate").click()

    # The selected downstream entry port is replaced before confirmation.
    entries[:] = [new_entry]
    modal.get_by_role("button", name="确认标记").click()
    expect(modal.get_by_role("alert")).to_contain_text("请重新选择")
    expect(modal.get_by_test_id("port-link-candidate")).to_have_count(1)
    expect(modal.get_by_test_id("port-link-candidate")).to_contain_text(
        "192.0.2.151:30002"
    )
    expect(page.get_by_test_id("network-manual-link")).to_have_count(0)

    state["snapshot"]["segments"][1]["entry"].update(
        {
            "id": new_entry["entryId"],
            "ip": new_entry["ip"],
            "addresses": new_entry["addresses"],
            "port": new_entry["port"],
        }
    )
    modal.get_by_test_id("port-link-candidate").click()
    modal.get_by_role("button", name="确认标记").click()
    expect(modal).to_be_hidden()
    expect(page.get_by_test_id("network-manual-link")).to_have_count(1)
    assert creates[0]["upstreamTarget"] == "198.51.100.161:20002"
    assert creates[-1]["downstreamEntryId"] == "f102-n2-p30002"
    assert creates[-1]["downstreamEntryAddress"] == "192.0.2.151:30002"
