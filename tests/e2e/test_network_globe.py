"""Issue #8: four-page globe linkage and probe-identity latency summaries."""

from playwright.sync_api import Page, expect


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


def node(node_id: int, name: str, ip: str, country: str, status: int = 1):
    return {
        "id": node_id,
        "name": name,
        "status": status,
        "serverIp": ip,
        "serverIpV4": ip,
        "serverIpV6": "",
        "countryCode": country,
        "countrySource": "auto",
    }


def entry(
    entry_id: str,
    forward_id: int,
    node_id: int,
    node_name: str,
    ip: str,
    port: int,
):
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


def target(ip: str, port: int, node_id=None):
    return {
        "index": 0,
        "count": 1,
        "host": ip,
        "raw": f"{ip}:{port}",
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
    *,
    tunnel_id: int = 1,
    tunnel_name: str = "tunnel-1",
    link_state: str = "terminal",
    paused: bool = False,
):
    return {
        "id": seg_id,
        "forwardId": forward_id,
        "forwardName": forward_name,
        "tunnelId": tunnel_id,
        "tunnelName": tunnel_name,
        "userId": 1,
        "userName": "admin_user",
        "strategy": "round",
        "status": 0 if paused else 1,
        "paused": paused,
        "entry": entry_data,
        "target": target_data,
        "linkState": link_state,
        "resolvedCount": 1,
        "protocols": ["tcp", "udp"],
        "tcpSupported": True,
    }


def snapshot(nodes, segments, results=None, *, scope="full", links=None, revision="rev-1"):
    return {
        "revision": revision,
        "scope": scope,
        "generatedAt": 1,
        "nodes": nodes,
        "segments": segments,
        "links": links or [],
        "results": results or {},
    }


FORWARD_BASE = {
    "userId": 1,
    "userName": "admin_user",
    "tunnelId": 1,
    "tunnelName": "tunnel-1",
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


def forward_item(
    forward_id: int,
    name: str,
    *,
    tunnel_id: int = 1,
    in_ip: str = "192.0.2.1",
    in_port: int = 31000,
    remote_addr: str = "198.51.100.8:22001",
    user_id: int = 1,
    user_name: str = "admin_user",
    status: int = 1,
    in_flow: int = 0,
    out_flow: int = 0,
):
    return {
        **FORWARD_BASE,
        "id": forward_id,
        "name": name,
        "tunnelId": tunnel_id,
        "tunnelName": f"tunnel-{tunnel_id}",
        "inIp": f"{in_ip}:{in_port}",
        "inPort": in_port,
        "remoteAddr": remote_addr,
        "userId": user_id,
        "userName": user_name,
        "status": status,
        "inFlow": in_flow,
        "outFlow": out_flow,
    }


def tunnel_item(tunnel_id: int, name: str, node_id: int = 1):
    return {
        "id": tunnel_id,
        "name": name,
        "type": 1,
        "status": 1,
        "flow": 1,
        "trafficRatio": 1,
        "inIp": "",
        "intNodeId": [],
        "inNodeId": [
            {"chainType": 1, "inx": 1, "nodeId": node_id, "strategy": "round"}
        ],
    }


def install_api(page: Page, data: dict, requests: list[str] | None = None, errors=None):
    def handle(route):
        path = route.request.url.split("/api/v1/")[1].split("?")[0]
        if requests is not None:
            requests.append(path)
        payload = data.get(path, [])
        route.fulfill(json={"code": 0, "msg": "", "data": payload})

    page.route("**/api/v1/**", handle)
    if errors is not None:
        page.on("pageerror", lambda err: errors.append(str(err)))



def show_all_routes(globe):
    toggle = globe.get_by_test_id("globe-toggle-routes")
    if toggle.get_attribute("aria-pressed") != "true":
        toggle.click()
        expect(toggle).to_have_attribute("aria-pressed", "true")

def common_data(snapshot_data: dict, *, session=None, forwards=None, tunnels=None, nodes=None):
    return {
        "session/current": session or ADMIN_SESSION,
        "network/snapshot": snapshot_data,
        "forward/list": forwards if forwards is not None else [],
        "tunnel/list": tunnels if tunnels is not None else [],
        "node/list": nodes if nodes is not None else [],
        "tunnel/user/tunnel": [],
        "flow/statistics": [],
    }


def shared_and_equal_snapshot():
    nodes = [
        node(1, "HK-01", "192.0.2.1", "HK"),
        node(2, "HK-02", "192.0.2.2", "HK"),
        node(3, "JP-01", "198.51.100.8", "JP"),
    ]
    segments = []
    results = {}
    forwards = []
    for index in range(30):
        forward_id = 100 + index
        entry_id = f"f{forward_id}-n1-p{31000 + index}"
        seg_id = f"{entry_id}-t0-ip:198.51.100.8:22001"
        segments.append(
            segment(
                seg_id,
                forward_id,
                f"Shared HK rule {index + 1}",
                entry(entry_id, forward_id, 1, "HK-01", "192.0.2.1", 31000 + index),
                target("198.51.100.8", 22001, node_id=3),
            )
        )
        results[seg_id] = {"status": "ok", "latencyMs": 42}
        forwards.append(
            forward_item(
                forward_id,
                f"Shared HK rule {index + 1}",
                in_ip="192.0.2.1",
                in_port=31000 + index,
            )
        )
    independent_id = 200
    independent_entry = "f200-n2-p32000"
    independent_seg = f"{independent_entry}-t0-ip:198.51.100.8:22001"
    segments.append(
        segment(
            independent_seg,
            independent_id,
            "Independent HK-02 rule",
            entry(independent_entry, independent_id, 2, "HK-02", "192.0.2.2", 32000),
            target("198.51.100.8", 22001, node_id=3),
        )
    )
    results[independent_seg] = {"status": "ok", "latencyMs": 42}
    forwards.append(
        forward_item(
            independent_id,
            "Independent HK-02 rule",
            in_ip="192.0.2.2",
            in_port=32000,
        )
    )
    return snapshot(nodes, segments, results), forwards, nodes


def test_forward_globe_dedupes_probe_identity_and_never_averages(page: Page, frontend_url: str):
    page.set_viewport_size({"width": 1280, "height": 900})
    snap, forwards, nodes = shared_and_equal_snapshot()
    requests: list[str] = []
    errors: list[str] = []
    install_api(
        page,
        common_data(snap, forwards=forwards, nodes=nodes),
        requests=requests,
        errors=errors,
    )
    page.goto(f"{frontend_url}/forward")
    globe = page.get_by_test_id("network-globe")
    expect(globe).to_be_visible(timeout=10000)
    expect(globe).to_have_attribute("data-globe-size", "compact")
    show_all_routes(globe)
    line = globe.locator('[data-globe-line="HK>JP"]')
    expect(line).to_be_visible()
    expect(line).to_contain_text("2 个结果")
    expect(line).to_contain_text("31 条规则")
    expect(line).to_have_attribute("data-globe-line-results", "2")
    expect(line).to_have_attribute("data-globe-line-rules", "31")

    line.click()
    expect(globe.get_by_test_id("globe-filter-chip")).to_be_visible()
    details = globe.get_by_test_id("globe-line-details")
    expect(details.get_by_test_id("globe-line-latency-summary")).to_contain_text(
        "2 条线路"
    )
    expect(details.get_by_test_id("globe-line-latency-summary")).to_contain_text(
        "2 个独立结果 · 31 条规则"
    )
    results = details.get_by_test_id("globe-line-result")
    expect(results).to_have_count(2)
    expect(results.nth(0)).to_contain_text("30 条规则")
    expect(results.nth(1)).to_contain_text("1 条规则")
    expect(details.get_by_test_id("globe-line-member")).to_have_count(31)

    before_selection_requests = list(requests)
    # Picking one source server re-aggregates the shared 30-rule probe only.
    details.get_by_role(
        "button", name="选择服务器 HK-01 重新聚合"
    ).first.click()
    expect(
        globe.get_by_test_id("globe-server-details")
    ).to_contain_text("HK-01")
    expect(line).to_contain_text("42 ms")
    expect(line).to_have_attribute("data-globe-line-results", "1")

    # Selecting another server shows its own independent value, never the mean.
    globe.get_by_role("combobox", name="选择地区或线路").select_option("server:2")
    expect(line).to_contain_text("42 ms")
    expect(line).to_have_attribute("data-globe-line-results", "1")
    assert "network/refresh" not in requests
    assert requests.count("network/snapshot") == before_selection_requests.count(
        "network/snapshot"
    )
    assert errors == []


def test_globe_shows_untested_and_failed_states(page: Page, frontend_url: str):
    page.set_viewport_size({"width": 1280, "height": 900})
    nodes = [
        node(1, "HK-01", "192.0.2.1", "HK"),
        node(3, "JP-01", "198.51.100.8", "JP"),
        node(4, "SG-01", "203.0.113.20", "SG"),
    ]
    untested_entry = "f301-n1-p31001"
    untested_seg = f"{untested_entry}-t0-ip:198.51.100.8:22001"
    failed_entry = "f302-n4-p31002"
    failed_seg = f"{failed_entry}-t0-ip:198.51.100.8:22002"
    snap = snapshot(
        nodes,
        [
            segment(
                untested_seg,
                301,
                "Untested rule",
                entry(untested_entry, 301, 1, "HK-01", "192.0.2.1", 31001),
                target("198.51.100.8", 22001, node_id=3),
            ),
            segment(
                failed_seg,
                302,
                "Failed rule",
                entry(failed_entry, 302, 4, "SG-01", "203.0.113.20", 31002),
                target("198.51.100.8", 22002, node_id=3),
            ),
        ],
        {
            untested_seg: {"status": "untested", "latencyMs": None},
            failed_seg: {"status": "failed", "latencyMs": None, "message": "拒绝"},
        },
    )
    install_api(
        page,
        common_data(
            snap,
            forwards=[
                forward_item(301, "Untested rule", in_ip="192.0.2.1", in_port=31001),
                forward_item(
                    302,
                    "Failed rule",
                    in_ip="203.0.113.20",
                    in_port=31002,
                    remote_addr="198.51.100.8:22002",
                ),
            ],
            nodes=nodes,
        ),
    )
    page.goto(f"{frontend_url}/forward")
    globe = page.get_by_test_id("network-globe")
    expect(globe).to_be_visible(timeout=10000)
    show_all_routes(globe)
    hk_line = globe.locator('[data-globe-line="HK>JP"]')
    sg_line = globe.locator('[data-globe-line="SG>JP"]')
    expect(hk_line).to_be_visible()
    expect(hk_line).to_contain_text("—")
    expect(hk_line).to_have_attribute("data-globe-line-results", "1")
    expect(sg_line).to_contain_text("检测失败")


def test_overview_globe_filters_stats_rules_tunnels_and_respects_user_scope(
    page: Page, frontend_url: str
):
    page.set_viewport_size({"width": 1280, "height": 900})
    nodes = [
        node(1, "HK-01", "192.0.2.1", "HK"),
        node(2, "HK-02", "192.0.2.2", "HK"),
        node(3, "JP-01", "198.51.100.8", "JP"),
        node(4, "US-01", "203.0.113.9", "US"),
    ]
    a_entry = entry("f101-n1-p31001", 101, 1, "HK-01", "192.0.2.1", 31001)
    b_entry = entry("f102-n2-p31002", 102, 2, "HK-02", "192.0.2.2", 31002)
    c_entry = entry("f103-n3-p22001", 103, 3, "JP-01", "198.51.100.8", 22001)
    shared_entry = entry("f104-n3-p22002", 104, 3, "JP-01", "198.51.100.8", 22002)
    a_seg = segment(
        "seg-a",
        101,
        "HK A -> JP",
        a_entry,
        target("198.51.100.8", 22001, node_id=3),
        tunnel_id=1,
        tunnel_name="hk-alpha",
    )
    b_seg = segment(
        "seg-b",
        102,
        "HK B -> JP",
        b_entry,
        target("198.51.100.8", 22001, node_id=3),
        tunnel_id=2,
        tunnel_name="hk-beta",
    )
    shared_seg = segment(
        "seg-c",
        103,
        "JP -> US shared",
        c_entry,
        target("203.0.113.9", 443, node_id=4),
        tunnel_id=3,
        tunnel_name="jp-us",
    )
    hidden_seg = segment(
        "seg-hidden",
        104,
        "JP hidden -> US",
        shared_entry,
        target("203.0.113.9", 443, node_id=4),
        tunnel_id=4,
        tunnel_name="hidden",
    )
    snap = snapshot(
        nodes,
        [a_seg, b_seg, shared_seg, hidden_seg],
        {
            "seg-a": {"status": "ok", "latencyMs": 42},
            "seg-b": {"status": "ok", "latencyMs": 48},
            "seg-c": {"status": "ok", "latencyMs": 82},
            "seg-hidden": {"status": "ok", "latencyMs": 99},
        },
        links=[
            {"upstreamSegmentId": "seg-a", "entryId": c_entry["id"], "forwardId": 103},
            {"upstreamSegmentId": "seg-b", "entryId": c_entry["id"], "forwardId": 103},
        ],
    )
    forwards = [
        forward_item(
            101,
            "HK A -> JP",
            tunnel_id=1,
            in_ip="192.0.2.1",
            in_port=31001,
            in_flow=10,
        ),
        forward_item(
            102,
            "HK B -> JP",
            tunnel_id=2,
            in_ip="192.0.2.2",
            in_port=31002,
            in_flow=20,
        ),
        forward_item(
            103,
            "JP -> US shared",
            tunnel_id=3,
            in_ip="198.51.100.8",
            in_port=22001,
            remote_addr="203.0.113.9:443",
            in_flow=30,
        ),
        forward_item(
            104,
            "JP hidden -> US",
            tunnel_id=4,
            in_ip="198.51.100.8",
            in_port=22002,
            remote_addr="203.0.113.9:443",
        ),
    ]
    tunnels = [
        tunnel_item(1, "hk-alpha", 1),
        tunnel_item(2, "hk-beta", 2),
        tunnel_item(3, "jp-us", 3),
        tunnel_item(4, "hidden", 3),
    ]
    install_api(
        page,
        common_data(snap, forwards=forwards, tunnels=tunnels, nodes=nodes),
    )
    page.goto(f"{frontend_url}/dashboard")
    globe = page.get_by_test_id("network-globe")
    expect(globe).to_be_visible(timeout=10000)
    expect(globe).to_have_attribute("data-globe-size", "large")
    expect(page.get_by_test_id("overview-metric-servers")).to_contain_text("4")
    expect(page.get_by_test_id("overview-metric-tunnels")).to_contain_text("4")
    expect(page.get_by_test_id("overview-metric-forwards")).to_contain_text("4")
    show_all_routes(globe)

    globe.locator('[data-globe-line="HK>JP"]').click()
    expect(page.get_by_test_id("globe-filter-chip")).to_be_visible()
    expect(page.get_by_test_id("overview-metric-servers")).to_contain_text("3")
    expect(page.get_by_test_id("overview-metric-tunnels")).to_contain_text("2")
    expect(page.get_by_test_id("overview-metric-forwards")).to_contain_text("2")
    main = page.locator("main")
    expect(main).to_contain_text("HK A -> JP")
    expect(main).to_contain_text("HK B -> JP")
    expect(main).not_to_contain_text("JP -> US shared")
    expect(main).not_to_contain_text("JP hidden -> US")

    # Normal users see visible scope only and no admin-only page entry.
    user_nodes = [node(1, "HK-01", "192.0.2.1", "HK")]
    user_seg = segment(
        "user-seg",
        201,
        "User HK rule",
        entry("f201-n1-p31001", 201, 1, "HK-01", "192.0.2.1", 31001),
        target("198.51.100.8", 22001),
        tunnel_id=1,
        tunnel_name="allowed",
    )
    user_seg["userId"] = 2
    user_seg["userName"] = "xiaoming"
    user_snap = snapshot(
        user_nodes,
        [user_seg],
        {"user-seg": {"status": "ok", "latencyMs": 42}},
        scope="visible",
        revision="visible-rev",
    )
    user_forward = forward_item(
        201,
        "User HK rule",
        tunnel_id=1,
        in_ip="192.0.2.1",
        in_port=31001,
        user_id=2,
        user_name="xiaoming",
    )
    data = common_data(
        user_snap,
        session=USER_SESSION,
        forwards=[user_forward],
        tunnels=[],
        nodes=user_nodes,
    )
    data["user/package"] = {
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
        "tunnels": [
            {
                "id": 1,
                "tunnelId": 1,
                "name": "allowed",
                "tunnelName": "allowed",
                "type": 1,
                "status": 1,
                "flow": 1,
                "trafficRatio": 1,
                "inIp": "",
                "inNodeId": [],
            }
        ],
        "tunnelPermissions": [
            {
                "id": 1,
                "userId": 2,
                "tunnelId": 1,
                "tunnelName": "allowed",
                "status": 1,
                "num": 10,
                "flow": 1,
                "flowMiB": 102400,
                "inFlow": 0,
                "outFlow": 0,
                "expTime": 4102444800000,
                "flowResetTime": 1,
                "forwardCount": 1,
            }
        ],
        "statisticsFlows": [],
    }
    page.unroute("**/api/v1/**")
    install_api(page, data)
    page.goto(f"{frontend_url}/dashboard")
    expect(page.get_by_test_id("network-globe")).to_be_visible(timeout=10000)
    expect(page.get_by_test_id("network-globe")).to_contain_text("可见路径")
    expect(page.locator("main")).to_contain_text("User HK rule")
    expect(page.locator("main")).not_to_contain_text("JP -> US shared")
    expect(page.locator("main")).not_to_contain_text("JP hidden -> US")
    nav_labels = page.locator("nav button").all_inner_texts()
    assert any("概览" in label for label in nav_labels)
    assert not any("服务器" in label or "隧道" in label for label in nav_labels)
    # Direct navigation to an admin-only page stays on the dashboard.
    page.goto(f"{frontend_url}/node")
    expect(page).to_have_url(f"{frontend_url}/dashboard")


def test_tunnel_page_globe_filters_and_preserves_search(page: Page, frontend_url: str):
    page.set_viewport_size({"width": 1280, "height": 900})
    nodes = [
        node(1, "HK-01", "192.0.2.1", "HK"),
        node(2, "HK-02", "192.0.2.2", "HK"),
        node(3, "JP-01", "198.51.100.8", "JP"),
        node(4, "US-01", "203.0.113.9", "US"),
    ]
    a = segment(
        "seg-a",
        101,
        "alpha rule",
        entry("f101-n1-p31001", 101, 1, "HK-01", "192.0.2.1", 31001),
        target("198.51.100.8", 22001, node_id=3),
        tunnel_id=1,
        tunnel_name="alpha",
    )
    b = segment(
        "seg-b",
        102,
        "beta rule",
        entry("f102-n2-p31002", 102, 2, "HK-02", "192.0.2.2", 31002),
        target("198.51.100.8", 22001, node_id=3),
        tunnel_id=2,
        tunnel_name="beta",
    )
    c = segment(
        "seg-c",
        103,
        "gamma rule",
        entry("f103-n3-p22001", 103, 3, "JP-01", "198.51.100.8", 22001),
        target("203.0.113.9", 443, node_id=4),
        tunnel_id=3,
        tunnel_name="gamma",
    )
    snap = snapshot(nodes, [a, b, c])
    tunnels = [
        tunnel_item(1, "alpha", 1),
        tunnel_item(2, "beta", 2),
        tunnel_item(3, "gamma", 3),
    ]
    install_api(
        page,
        common_data(snap, tunnels=tunnels, nodes=nodes),
    )
    page.goto(f"{frontend_url}/tunnel")
    globe = page.get_by_test_id("network-globe")
    expect(globe).to_be_visible(timeout=10000)
    expect(globe).to_have_attribute("data-globe-size", "compact")
    main = page.locator("main")
    alpha_card = main.locator(
        '[data-testid="tunnel-card"][data-tunnel-name="alpha"]'
    )
    beta_card = main.locator(
        '[data-testid="tunnel-card"][data-tunnel-name="beta"]'
    )
    gamma_card = main.locator(
        '[data-testid="tunnel-card"][data-tunnel-name="gamma"]'
    )
    expect(alpha_card).to_have_count(1)
    expect(beta_card).to_have_count(1)
    expect(gamma_card).to_have_count(1)
    show_all_routes(globe)

    globe.locator('[data-globe-line="HK>JP"]').click()
    expect(page.get_by_test_id("globe-filter-chip")).to_be_visible()
    expect(alpha_card).to_have_count(1)
    expect(beta_card).to_have_count(1)
    expect(gamma_card).to_have_count(0)

    search = page.get_by_placeholder("搜索隧道、入口服务器或 IP")
    search.fill("alpha")
    expect(alpha_card).to_have_count(1)
    expect(beta_card).to_have_count(0)
    expect(gamma_card).to_have_count(0)

    globe.get_by_role("combobox", name="选择地区或线路").select_option(
        "line:JP>US"
    )
    expect(main).to_contain_text("没有匹配的隧道")
    page.get_by_role("button", name="清除地图筛选").click()
    expect(search).to_have_value("alpha")
    expect(alpha_card).to_have_count(1)
    expect(beta_card).to_have_count(0)
    expect(gamma_card).to_have_count(0)


def test_mobile_globe_defaults_collapse_and_remember_preferences(
    page: Page, frontend_url: str
):
    page.set_viewport_size({"width": 390, "height": 844})
    snap, forwards, nodes = shared_and_equal_snapshot()
    install_api(page, common_data(snap, forwards=forwards, nodes=nodes), requests=[])
    for route, expected in [
        ("dashboard", "false"),
        ("tunnel", "true"),
        ("node", "true"),
        ("forward", "true"),
    ]:
        page.goto(f"{frontend_url}/{route}")
        globe = page.get_by_test_id("network-globe")
        expect(globe).to_be_visible(timeout=10000)
        expect(globe).to_have_attribute("data-globe-collapsed", expected)

    page.goto(f"{frontend_url}/forward")
    globe = page.get_by_test_id("network-globe")
    expect(globe).to_be_visible(timeout=10000)
    page.get_by_role("button", name="展开地图").click()
    expect(globe).to_have_attribute("data-globe-collapsed", "false")
    page.reload()
    expect(globe).to_be_visible(timeout=10000)
    expect(globe).to_have_attribute("data-globe-collapsed", "false")
    assert (
        page.evaluate(
            "localStorage.getItem('flzx:globe:collapsed:1:forward:mobile')"
        )
        == "false"
    )

    # Desktop has its own preference and expands all pages by default.
    page.set_viewport_size({"width": 1280, "height": 900})
    page.goto(f"{frontend_url}/forward")
    expect(globe).to_be_visible(timeout=10000)
    expect(globe).to_have_attribute("data-globe-collapsed", "false")
    page.get_by_role("button", name="收起地图").click()
    expect(globe).to_have_attribute("data-globe-collapsed", "true")
    assert (
        page.evaluate(
            "localStorage.getItem('flzx:globe:collapsed:1:forward:desktop')"
        )
        == "true"
    )
    page.set_viewport_size({"width": 390, "height": 844})
    expect(globe).to_have_attribute("data-globe-collapsed", "false")


def test_map_drag_keeps_pacific_markers_visible_and_reset_restores_view(
    page: Page, frontend_url: str
):
    page.set_viewport_size({"width": 1280, "height": 900})
    snap, forwards, nodes = shared_and_equal_snapshot()
    install_api(page, common_data(snap, forwards=forwards, nodes=nodes))
    page.goto(f"{frontend_url}/forward")
    globe = page.get_by_test_id("network-globe")
    sky = globe.get_by_role("application")
    hk = sky.locator('[data-globe-region="HK"]')
    expect(hk).to_be_visible()
    expect(sky.locator('[data-globe-region="JP"]')).to_be_visible()
    sky.scroll_into_view_if_needed()
    before = hk.bounding_box()
    jp_before = sky.locator('[data-globe-region="JP"]').bounding_box()
    assert before and jp_before
    assert before["x"] < jp_before["x"]

    bounds = sky.bounding_box()
    assert bounds
    x = bounds["x"] + bounds["width"] * 0.65
    y = bounds["y"] + bounds["height"] / 2
    page.mouse.move(x, y)
    page.mouse.down()
    page.mouse.move(x - 185, y, steps=12)
    expect(hk).to_be_visible()
    expect(sky.locator('[data-globe-region="JP"]')).to_be_visible()
    page.mouse.move(x, y, steps=12)
    page.mouse.up()
    expect(globe.get_by_test_id("globe-filter-chip")).to_have_count(0)

    globe.get_by_role("button", name="复位视角").click()
    after = hk.bounding_box()
    assert after
    assert abs(after["x"] - before["x"]) <= 1.5
    assert abs(after["y"] - before["y"]) <= 1.5


def test_mobile_globe_prioritizes_touching_nodes(page: Page, frontend_url: str):
    mobile = page.context.browser.new_context(
        viewport={"width": 390, "height": 844}, has_touch=True, is_mobile=True
    )
    try:
        touch_page = mobile.new_page()
        snap, forwards, nodes = shared_and_equal_snapshot()
        install_api(touch_page, common_data(snap, forwards=forwards, nodes=nodes))
        touch_page.goto(f"{frontend_url}/forward")
        globe = touch_page.get_by_test_id("network-globe")
        globe.get_by_role("button", name="展开地图").click()
        sky = globe.get_by_role("application")
        hk = sky.locator('[data-globe-region="HK"]')
        expect(hk).to_be_visible()
        expect(sky.locator('[data-globe-line="HK>JP"]')).to_be_hidden(timeout=2500)
        expect(sky.locator('[data-globe-region="HK"]')).to_be_visible()
        expect(sky.locator('[data-globe-region="JP"]')).to_be_visible()
        globe.get_by_role("combobox", name="选择地区或线路").select_option(
            "region:HK"
        )
        expect(globe.get_by_test_id("globe-region-details")).to_contain_text("香港")
        globe.get_by_role("combobox", name="选择地区或线路").select_option("line:HK>JP")
        expect(globe.get_by_test_id("globe-line-latency-summary")).to_contain_text(
            "2 条线路"
        )
    finally:
        mobile.close()


def test_keyboard_globe_selection_escape_and_theme_switch(
    page: Page, frontend_url: str
):
    page.set_viewport_size({"width": 1280, "height": 900})
    snap, forwards, nodes = shared_and_equal_snapshot()
    errors: list[str] = []
    install_api(page, common_data(snap, forwards=forwards, nodes=nodes), errors=errors)
    page.goto(f"{frontend_url}/forward")
    globe = page.get_by_test_id("network-globe")
    expect(globe).to_be_visible(timeout=10000)
    show_all_routes(globe)
    line = globe.locator('[data-globe-line="HK>JP"]')
    expect(line).to_be_visible()
    line.focus()
    page.keyboard.press("Enter")
    expect(globe.get_by_test_id("globe-filter-chip")).to_be_visible()
    sky = globe.get_by_role("application")
    sky.focus()
    page.keyboard.press("ArrowRight")
    page.keyboard.press("Escape")
    expect(globe.get_by_test_id("globe-filter-chip")).to_have_count(0)

    # Home performs a full reset, including closing the all-routes switch.
    show_all_routes(globe)
    line.focus()
    page.keyboard.press("Enter")
    expect(globe.get_by_test_id("globe-filter-chip")).to_be_visible()
    sky.focus()
    page.keyboard.press("Home")
    expect(globe.get_by_test_id("globe-filter-chip")).to_have_count(0)
    expect(globe.get_by_test_id("globe-toggle-routes")).to_have_attribute(
        "aria-pressed", "false"
    )

    # Dark theme keeps the globe visible and selected states operable.
    page.get_by_role("button", name="切换到深色模式").click()
    expect(page.locator("html")).to_have_class("dark")
    show_all_routes(globe)
    line.focus()
    page.keyboard.press("Enter")
    expect(globe.get_by_test_id("globe-filter-chip")).to_be_visible()
    page.get_by_role("button", name="切换到浅色模式").click()
    expect(page.locator("html")).not_to_have_class("dark")
    assert errors == []


def test_server_page_globe_locates_endpoints_and_intersects_search(
    page: Page, frontend_url: str
):
    page.set_viewport_size({"width": 1280, "height": 900})
    nodes = [
        node(1, "HK-01", "192.0.2.1", "HK"),
        node(2, "HK-02", "192.0.2.2", "HK"),
        node(3, "JP-01", "198.51.100.8", "JP"),
        node(4, "US-01", "203.0.113.9", "US"),
    ]
    segments = [
        segment(
            "seg-a",
            101,
            "HK A -> JP",
            entry("f101-n1-p31001", 101, 1, "HK-01", "192.0.2.1", 31001),
            target("198.51.100.8", 22001, node_id=3),
            tunnel_id=1,
        ),
        segment(
            "seg-b",
            102,
            "HK B -> JP",
            entry("f102-n2-p31002", 102, 2, "HK-02", "192.0.2.2", 31002),
            target("198.51.100.8", 22001, node_id=3),
            tunnel_id=2,
        ),
        segment(
            "seg-c",
            103,
            "JP -> US",
            entry("f103-n3-p22001", 103, 3, "JP-01", "198.51.100.8", 22001),
            target("203.0.113.9", 443, node_id=4),
            tunnel_id=3,
        ),
    ]
    snap = snapshot(nodes, segments)
    install_api(
        page,
        common_data(snap, nodes=nodes, tunnels=[tunnel_item(1, "alpha", 1)]),
    )
    page.goto(f"{frontend_url}/node")
    globe = page.get_by_test_id("network-globe")
    expect(globe).to_be_visible(timeout=10000)
    expect(globe).to_have_attribute("data-globe-size", "compact")
    cards = page.get_by_test_id("node-card")
    expect(cards).to_have_count(4)
    show_all_routes(globe)

    globe.locator('[data-globe-line="HK>JP"]').click()
    expect(page.get_by_test_id("globe-filter-chip")).to_be_visible()
    expect(cards).to_have_count(3)
    expect(page.locator("main")).to_contain_text("HK-01")
    expect(page.locator("main")).to_contain_text("HK-02")
    expect(page.locator("main")).to_contain_text("JP-01")

    search = page.get_by_placeholder("搜索名称或 IP")
    search.fill("HK-01")
    expect(cards).to_have_count(1)
    expect(cards.first).to_contain_text("HK-01")

    globe.get_by_role("combobox", name="选择地区或线路").select_option(
        "region:JP"
    )
    expect(page.locator("main")).to_contain_text("没有匹配的服务器")
    page.get_by_role("button", name="清除地图筛选").click()
    expect(search).to_have_value("HK-01")
    expect(cards).to_have_count(1)
    expect(cards.first).to_contain_text("HK-01")

    globe.get_by_role("combobox", name="选择地区或线路").select_option(
        "server:2"
    )
    search.fill("")
    expect(cards).to_have_count(1)
    expect(cards.first).to_contain_text("HK-02")


def test_cross_page_refresh_updates_globe_without_extra_probe(
    page: Page, frontend_url: str
):
    page.set_viewport_size({"width": 1280, "height": 900})
    nodes = [
        node(1, "HK-01", "192.0.2.1", "HK"),
        node(3, "JP-01", "198.51.100.8", "JP"),
    ]
    entry_data = entry("f401-n1-p31001", 401, 1, "HK-01", "192.0.2.1", 31001)
    seg_id = "f401-n1-p31001-t0-ip:198.51.100.8:22001"
    seg = segment(
        seg_id,
        401,
        "Refreshing rule",
        entry_data,
        target("198.51.100.8", 22001, node_id=3),
        tunnel_id=1,
        tunnel_name="tunnel-1",
    )
    snap = snapshot(
        nodes,
        [seg],
        {seg_id: {"status": "untested", "latencyMs": None}},
        revision="refresh-rev",
    )
    data = common_data(
        snap,
        forwards=[
            forward_item(
                401,
                "Refreshing rule",
                in_ip="192.0.2.1",
                in_port=31001,
            )
        ],
        tunnels=[tunnel_item(1, "tunnel-1", 1)],
        nodes=nodes,
    )
    requests: list[str] = []
    install_api(page, data, requests=requests)

    def handle_refresh(route):
        requests.append("network/refresh")
        body = route.request.post_data_json or {}
        result = {"status": "ok", "latencyMs": 33}
        snap["results"][body["segmentId"]] = result
        route.fulfill(
            json={
                "code": 0,
                "msg": "",
                "data": {
                    "revision": snap["revision"],
                    "segmentId": body["segmentId"],
                    "result": result,
                },
            }
        )

    page.route("**/api/v1/network/refresh", handle_refresh)
    page.goto(f"{frontend_url}/forward")
    globe = page.get_by_test_id("network-globe")
    expect(globe).to_be_visible(timeout=10000)
    show_all_routes(globe)
    line = globe.locator('[data-globe-line="HK>JP"]')
    expect(line).to_contain_text("—")
    page.get_by_test_id("segment-latency-refresh").first.click()
    expect(line).to_contain_text("33 ms")
    assert requests.count("network/refresh") == 1

    page.locator("nav button").filter(has_text="概览").click()
    overview_globe = page.get_by_test_id("network-globe")
    expect(overview_globe).to_be_visible(timeout=10000)
    expect(page.locator("main")).to_contain_text("Refreshing rule")
    show_all_routes(overview_globe)
    expect(
        overview_globe.locator('[data-globe-line="HK>JP"]')
    ).to_contain_text("33 ms")
    assert requests.count("network/refresh") == 1


def test_external_nodes_and_real_lines_render_without_inferred_middle_link(
    page: Page, frontend_url: str
):
    """Issue #13: 120 -> 160 and 150 -> 50 show four regions and two lines."""
    page.set_viewport_size({"width": 1280, "height": 900})
    nodes = [
        node(120, "HK-120", "203.0.113.10", "HK"),
        node(150, "SG-150", "198.51.100.17", "SG"),
    ]
    entry_120 = entry("f1-n120-p10001", 1, 120, "HK-120", "203.0.113.10", 10001)
    entry_150 = entry("f2-n150-p30001", 2, 150, "SG-150", "198.51.100.17", 30001)
    seg_120_160 = segment(
        "seg-120-160",
        1,
        "120 -> 160",
        entry_120,
        {
            **target("198.51.100.12", 20001, node_id=None),
            "countryCode": "JP",
            "countrySource": "auto",
            "countryName": "日本",
            "externalNodeId": "ext:198.51.100.12",
        },
        tunnel_id=1,
    )
    seg_150_50 = segment(
        "seg-150-50",
        2,
        "150 -> 50",
        entry_150,
        {
            **target("198.51.100.33", 40001, node_id=None),
            "countryCode": "US",
            "countrySource": "auto",
            "countryName": "美国",
            "externalNodeId": "ext:198.51.100.33",
        },
        tunnel_id=2,
    )
    snap = snapshot(
        nodes,
        [seg_120_160, seg_150_50],
        {
            "seg-120-160": {"status": "ok", "latencyMs": 31},
            "seg-150-50": {"status": "ok", "latencyMs": 57},
        },
    )
    snap["externalNodes"] = [
        {
            "id": "ext:198.51.100.12",
            "host": "198.51.100.12",
            "ip": "198.51.100.12",
            "ports": [20001],
            "countryCode": "JP",
            "countrySource": "auto",
            "countryName": "日本",
        },
        {
            "id": "ext:198.51.100.33",
            "host": "198.51.100.33",
            "ip": "198.51.100.33",
            "ports": [40001],
            "countryCode": "US",
            "countrySource": "auto",
            "countryName": "美国",
        },
    ]
    forwards = [
        forward_item(
            1,
            "120 -> 160",
            tunnel_id=1,
            in_ip="203.0.113.10",
            in_port=10001,
            remote_addr="198.51.100.12:20001",
        ),
        forward_item(
            2,
            "150 -> 50",
            tunnel_id=2,
            in_ip="198.51.100.17",
            in_port=30001,
            remote_addr="198.51.100.33:40001",
        ),
    ]
    install_api(
        page,
        common_data(
            snap,
            forwards=forwards,
            tunnels=[
                tunnel_item(1, "tunnel-120", 120),
                tunnel_item(2, "tunnel-150", 150),
            ],
            nodes=nodes,
        ),
    )
    page.goto(f"{frontend_url}/forward")
    globe = page.get_by_test_id("network-globe")
    expect(globe).to_be_visible(timeout=10000)
    expect(globe).to_contain_text("2 台服务器 · 2 个地区 · 2 个外部节点")
    expect(globe.locator('[data-globe-button="region"]')).to_have_count(2)
    expect(globe.locator('[data-globe-region="JP"]')).to_have_count(0)
    expect(globe.locator('[data-globe-region="US"]')).to_have_count(0)
    choose = globe.get_by_role("combobox", name="选择地区或线路")
    expect(choose.locator('option[value="region:JP"]')).to_have_count(0)
    expect(choose.locator('option[value="region:US"]')).to_have_count(0)
    show_all_routes(globe)
    expect(globe.locator('[data-globe-line="HK>JP"]')).to_contain_text("31 ms")
    expect(globe.locator('[data-globe-line="SG>US"]')).to_contain_text("57 ms")
    expect(globe.locator('[data-globe-line="JP>SG"]')).to_have_count(0)
    expect(globe.locator('[data-globe-line="JP>US"]')).to_have_count(0)

    globe.locator('[data-globe-line="HK>JP"]').click()
    expect(globe.get_by_test_id("globe-filter-chip")).to_be_visible()
    main = page.locator("main")
    expect(main).to_contain_text("120 -> 160")
    expect(main).not_to_contain_text("150 -> 50")
