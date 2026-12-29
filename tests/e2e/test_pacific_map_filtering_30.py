"""Issue #30: four-page filtering, permissions, sync and detail jumps."""

from playwright.sync_api import Page, expect

from test_network_globe import (
    ADMIN_SESSION,
    USER_SESSION,
    common_data,
    entry,
    forward_item,
    install_api,
    node,
    segment,
    snapshot,
    target,
    tunnel_item,
)


def external_target(
    ip: str,
    port: int,
    country: str | None,
    *,
    host: str | None = None,
    external_id: str | None = None,
):
    return {
        **target(ip, port, node_id=None),
        "managed": False,
        "countryCode": country,
        "countrySource": "auto" if country else "private",
        "externalNodeId": external_id or f"ext:{host or ip}",
    }


def data_30():
    nodes = [
        node(1, "HK-01", "192.0.2.1", "HK"),
        node(2, "HK-02", "192.0.2.2", "HK"),
        node(3, "JP-01", "198.51.100.8", "JP"),
        node(4, "US-01", "203.0.113.9", "US"),
    ]
    segments = [
        segment(
            "hk-us-managed",
            101,
            "香港到美国-受管",
            entry("f101", 101, 1, "HK-01", "192.0.2.1", 31001),
            target("203.0.113.9", 22001, node_id=4),
            tunnel_id=1,
            tunnel_name="tunnel-1",
        ),
        segment(
            "hk-us-external",
            102,
            "香港到美国-外部",
            entry("f102", 102, 2, "HK-02", "192.0.2.2", 31002),
            external_target(
                "198.51.100.20", 443, "US", host="us-external.example"
            ),
            tunnel_id=2,
            tunnel_name="tunnel-2",
        ),
        segment(
            "hk-jp-relay",
            103,
            "香港到日本中转",
            entry("f103", 103, 1, "HK-01", "192.0.2.1", 31003),
            target("198.51.100.8", 22010, node_id=3),
            tunnel_id=3,
            tunnel_name="tunnel-3",
            link_state="linked",
        ),
        segment(
            "jp-us-external",
            104,
            "日本到美国外部",
            entry("f104", 104, 3, "JP-01", "198.51.100.8", 22010),
            external_target(
                "198.51.100.33", 443, "US", host="jp-us-external.example"
            ),
            tunnel_id=4,
            tunnel_name="tunnel-4",
        ),
        segment(
            "hk-private",
            105,
            "香港到内网",
            entry("f105", 105, 1, "HK-01", "192.0.2.1", 31005),
            external_target("10.0.0.8", 80, None),
            tunnel_id=1,
            tunnel_name="tunnel-1",
        ),
    ]
    results = {
        "hk-us-managed": {"status": "ok", "latencyMs": 82},
        "hk-us-external": {"status": "timeout", "message": "连接超时"},
        "hk-jp-relay": {"status": "ok", "latencyMs": 42},
        "jp-us-external": {"status": "ok", "latencyMs": 57},
        "hk-private": {"status": "ok", "latencyMs": 9},
    }
    snap = snapshot(
        nodes,
        segments,
        results,
        links=[
            {
                "upstreamSegmentId": "hk-jp-relay",
                "entryId": "f104",
                "forwardId": 104,
            }
        ],
        revision="pacific-map-30-admin",
    )
    snap["externalNodes"] = [
        {
            "id": "ext:us-external.example@198.51.100.20",
            "host": "us-external.example",
            "ip": "198.51.100.20",
            "ports": [443],
            "countryCode": "US",
            "countrySource": "auto",
        },
        {
            "id": "ext:jp-us-external.example@198.51.100.33",
            "host": "jp-us-external.example",
            "ip": "198.51.100.33",
            "ports": [443],
            "countryCode": "US",
            "countrySource": "auto",
        },
        {
            "id": "ext:10.0.0.8",
            "host": "10.0.0.8",
            "ip": "10.0.0.8",
            "ports": [80],
            "countryCode": None,
            "countrySource": "private",
        },
    ]
    forwards = [
        forward_item(101, "香港到美国-受管", tunnel_id=1, in_ip="192.0.2.1", in_port=31001),
        forward_item(102, "香港到美国-外部", tunnel_id=2, in_ip="192.0.2.2", in_port=31002),
        forward_item(103, "香港到日本中转", tunnel_id=3, in_ip="192.0.2.1", in_port=31003, remote_addr="198.51.100.8:22010"),
        forward_item(104, "日本到美国外部", tunnel_id=4, in_ip="198.51.100.8", in_port=22010, remote_addr="198.51.100.33:443"),
        forward_item(105, "香港到内网", tunnel_id=1, in_ip="192.0.2.1", in_port=31005, remote_addr="10.0.0.8:80"),
    ]
    tunnels = [
        tunnel_item(1, "tunnel-1", 1),
        tunnel_item(2, "tunnel-2", 2),
        tunnel_item(3, "tunnel-3", 1),
        tunnel_item(4, "tunnel-4", 3),
    ]
    return snap, forwards, tunnels, nodes


def admin_data():
    snap, forwards, tunnels, nodes = data_30()
    return common_data(snap, forwards=forwards, tunnels=tunnels, nodes=nodes)


def test_issue30_admin_four_pages_intersection_path_and_unlocated(
    page: Page, frontend_url: str
):
    page.set_viewport_size({"width": 1280, "height": 900})
    requests: list[str] = []
    errors: list[str] = []
    data = admin_data()
    install_api(page, data, requests=requests, errors=errors)

    page.goto(f"{frontend_url}/dashboard")
    globe = page.get_by_test_id("network-globe")
    expect(globe).to_be_visible(timeout=10000)
    expect(page.get_by_test_id("overview-metric-forwards")).to_contain_text("5")
    choose = globe.get_by_role("combobox", name="选择地区或线路")
    choose.select_option("line:HK>US")
    expect(page.get_by_test_id("overview-metric-servers")).to_contain_text("3")
    expect(page.get_by_test_id("overview-metric-tunnels")).to_contain_text("2")
    expect(page.get_by_test_id("overview-metric-forwards")).to_contain_text("2")
    main = page.locator("main")
    expect(main).to_contain_text("香港到美国-受管")
    expect(main).to_contain_text("香港到美国-外部")
    expect(main).not_to_contain_text("香港到日本中转")
    expect(main).not_to_contain_text("日本到美国外部")

    # Server page: only managed endpoints of the hit rules, intersected with search.
    page.goto(f"{frontend_url}/node")
    globe = page.get_by_test_id("network-globe")
    expect(globe).to_be_visible(timeout=10000)
    cards = page.get_by_test_id("node-card")
    expect(cards).to_have_count(4)
    globe.get_by_role("combobox", name="选择地区或线路").select_option(
        "line:JP>US"
    )
    expect(cards).to_have_count(1)
    expect(cards.first).to_contain_text("JP-01")
    expect(cards.first).not_to_contain_text("external")
    search = page.get_by_placeholder("搜索名称或 IP")
    search.fill("HK-02")
    globe.get_by_role("combobox", name="选择地区或线路").select_option(
        "region:JP"
    )
    expect(main).to_contain_text("没有匹配的服务器")
    page.get_by_role("button", name="清除地图条件").click()
    expect(search).to_have_value("HK-02")
    expect(cards).to_have_count(1)
    expect(cards.first).to_contain_text("HK-02")

    # Tunnel page: tunnels carrying matched rules, intersected with search.
    page.goto(f"{frontend_url}/tunnel")
    globe = page.get_by_test_id("network-globe")
    expect(globe).to_be_visible(timeout=10000)
    tunnel_1 = page.locator('[data-testid="tunnel-card"][data-tunnel-name="tunnel-1"]')
    tunnel_2 = page.locator('[data-testid="tunnel-card"][data-tunnel-name="tunnel-2"]')
    tunnel_3 = page.locator('[data-testid="tunnel-card"][data-tunnel-name="tunnel-3"]')
    tunnel_4 = page.locator('[data-testid="tunnel-card"][data-tunnel-name="tunnel-4"]')
    globe.get_by_role("combobox", name="选择地区或线路").select_option(
        "line:HK>US"
    )
    expect(tunnel_1).to_have_count(1)
    expect(tunnel_2).to_have_count(1)
    expect(tunnel_3).to_have_count(0)
    expect(tunnel_4).to_have_count(0)
    tunnel_search = page.get_by_placeholder("搜索隧道、入口服务器或 IP")
    tunnel_search.fill("tunnel-2")
    expect(tunnel_1).to_have_count(0)
    expect(tunnel_2).to_have_count(1)
    globe.get_by_role("combobox", name="选择地区或线路").select_option(
        "line:JP>US"
    )
    expect(page.locator("main")).to_contain_text("没有匹配的隧道")
    page.get_by_role("button", name="清除地图条件").click()
    expect(tunnel_search).to_have_value("tunnel-2")
    expect(tunnel_2).to_have_count(1)

    # Forward page: search intersection, complete path context and empty recovery.
    page.goto(f"{frontend_url}/forward")
    globe = page.get_by_test_id("network-globe")
    expect(globe).to_be_visible(timeout=10000)
    choose = globe.get_by_role("combobox", name="选择地区或线路")
    choose.select_option("line:JP>US")
    main = page.locator("main")
    expect(main).to_contain_text("香港到日本中转")
    expect(main).to_contain_text("日本到美国外部")
    expect(main.get_by_test_id("network-context-rule")).to_have_count(1)
    expect(main.get_by_test_id("network-rule-card")).to_have_count(1)

    forward_search = page.get_by_placeholder("搜索规则名称")
    forward_search.fill("外部")
    choose.select_option("line:HK>US")
    path_view = main.get_by_test_id("network-path-view")
    expect(path_view).to_contain_text("香港到美国-外部")
    expect(path_view).not_to_contain_text("香港到美国-受管")
    expect(path_view).not_to_contain_text("日本到美国外部")
    choose.select_option("line:HK>JP")
    expect(main).to_contain_text("没有匹配的规则")
    page.get_by_role("button", name="清除地图条件").click()
    expect(forward_search).to_have_value("外部")
    expect(main).to_contain_text("香港到美国-外部")
    expect(main).to_contain_text("日本到美国外部")

    # Unlocated target remains visible in map details and the original path.
    forward_search.fill("")
    choose.select_option("unlocated")
    unlocated_details = globe.get_by_test_id("globe-unlocated-details")
    expect(unlocated_details).to_contain_text("10.0.0.8")
    expect(unlocated_details).to_contain_text("80")
    expect(main).to_contain_text("香港到内网")
    expect(main).to_contain_text("10.0.0.8:80")
    assert requests.count("network/refresh") == 0
    assert errors == []


def test_issue30_detail_jumps_respect_role_and_external_boundary(
    page: Page, frontend_url: str
):
    page.set_viewport_size({"width": 1280, "height": 900})
    errors: list[str] = []
    install_api(page, admin_data(), errors=errors)

    # Server details jump to the original server page with the node selected.
    page.goto(f"{frontend_url}/dashboard")
    globe = page.get_by_test_id("network-globe")
    expect(globe).to_be_visible(timeout=10000)
    globe.get_by_role("combobox", name="选择地区或线路").select_option("region:HK")
    details = globe.get_by_test_id("globe-region-details")
    details.locator('[data-globe-server-row="1"]').get_by_role(
        "button", name="打开服务器 HK-01"
    ).click()
    expect(page).to_have_url(f"{frontend_url}/node")
    dialog = page.get_by_role("dialog")
    expect(dialog).to_be_visible(timeout=10000)
    expect(dialog).to_contain_text("编辑服务器")
    expect(dialog.get_by_role("textbox", name="名称")).to_have_value("HK-01")

    # Line detail opens the exact original rule sheet.
    page.goto(f"{frontend_url}/dashboard")
    globe = page.get_by_test_id("network-globe")
    expect(globe).to_be_visible(timeout=10000)
    globe.get_by_role("combobox", name="选择地区或线路").select_option("line:HK>US")
    line_details = globe.get_by_test_id("globe-line-details")
    member = line_details.get_by_test_id("globe-line-member").filter(
        has_text="香港到美国-外部"
    )
    member.get_by_role("button", name="打开规则 香港到美国-外部").click()
    expect(page).to_have_url(f"{frontend_url}/forward")
    dialog = page.get_by_role("dialog")
    expect(dialog).to_be_visible(timeout=10000)
    expect(dialog).to_contain_text("香港到美国-外部")

    # External-only details have no managed-server management entry.
    page.goto(f"{frontend_url}/dashboard")
    globe = page.get_by_test_id("network-globe")
    expect(globe).to_be_visible(timeout=10000)
    sky = globe.get_by_role("application")
    sky.locator('[data-globe-external-marker="US"]').click()
    details = globe.get_by_test_id("globe-region-details")
    external_nodes = details.get_by_test_id("globe-external-node")
    expect(external_nodes).to_have_count(2)
    expect(external_nodes.get_by_role("button")).to_have_count(0)
    expect(external_nodes.locator("[data-globe-open-server]")).to_have_count(0)

    # Normal users can open visible rules but get no server management jump.
    user_node = node(1, "HK-01", "192.0.2.1", "HK")
    user_seg = segment(
        "user-seg",
        201,
        "User HK -> JP",
        entry("f201", 201, 1, "HK-01", "192.0.2.1", 32001),
        external_target(
            "198.51.100.12", 20001, "JP", host="allowed.example"
        ),
        tunnel_id=1,
        tunnel_name="allowed",
    )
    user_seg["userId"] = 2
    user_seg["userName"] = "xiaoming"
    user_snap = snapshot(
        [user_node],
        [user_seg],
        {"user-seg": {"status": "ok", "latencyMs": 31}},
        scope="visible",
        revision="pacific-map-30-user-jump",
    )
    user_snap["externalNodes"] = [
        {
            "id": "ext:allowed.example@198.51.100.12",
            "host": "allowed.example",
            "ip": "198.51.100.12",
            "ports": [20001],
            "countryCode": "JP",
            "countrySource": "auto",
        }
    ]
    user_forward = {
        **forward_item(
            201,
            "User HK -> JP",
            tunnel_id=1,
            in_ip="192.0.2.1",
            in_port=32001,
            remote_addr="198.51.100.12:20001",
            user_id=2,
            user_name="xiaoming",
        ),
        "tunnelName": "allowed",
    }
    user_data = common_data(
        user_snap,
        session=USER_SESSION,
        forwards=[user_forward],
        tunnels=[],
        nodes=[user_node],
    )
    user_data["tunnel/user/tunnel"] = [
        {
            "id": 1,
            "name": "allowed",
            "type": 1,
            "status": 1,
            "inIp": "",
            "inNodeId": [],
        }
    ]
    user_data["user/package"] = {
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
        "tunnelPermissions": [],
        "statisticsFlows": [],
    }
    page.unroute("**/api/v1/**")
    install_api(page, user_data, errors=errors)
    page.goto(f"{frontend_url}/dashboard")
    globe = page.get_by_test_id("network-globe")
    expect(globe).to_be_visible(timeout=10000)
    globe.get_by_role("combobox", name="选择地区或线路").select_option("line:HK>JP")
    details = globe.get_by_test_id("globe-line-details")
    expect(details.locator("[data-globe-open-server]")).to_have_count(0)
    details.get_by_role("button", name="打开规则 User HK -> JP").click()
    expect(page).to_have_url(f"{frontend_url}/forward")
    dialog = page.get_by_role("dialog")
    expect(dialog).to_be_visible(timeout=10000)
    expect(dialog).to_contain_text("User HK -> JP")
    assert errors == []


def test_issue30_line_parent_selection_invalidates_after_member_removal(
    page: Page, frontend_url: str
):
    page.set_viewport_size({"width": 1280, "height": 900})
    errors: list[str] = []
    data = admin_data()
    requests: list[str] = []
    install_api(page, data, requests=requests, errors=errors)

    page.goto(f"{frontend_url}/dashboard")
    globe = page.get_by_test_id("network-globe")
    expect(globe).to_be_visible(timeout=10000)
    sky = globe.get_by_role("application")
    sky.locator('[data-globe-external-marker="US"]').click()
    region_details = globe.get_by_test_id("globe-region-details")
    region_details.locator('[data-globe-region-line="HK>US"]').click()
    line_details = globe.get_by_test_id("globe-line-details")
    expect(line_details).to_have_attribute("data-globe-line-visible-rules", "1")
    expect(line_details).to_contain_text("香港到美国-外部")
    expect(globe.get_by_test_id("globe-filter-chip")).to_be_visible()

    # Rule 102 disappears while HK>US still has rule 101, and another US
    # external rule keeps the external-region parent itself valid.
    snap = data["network/snapshot"]
    snap["segments"] = [
        seg for seg in snap["segments"] if seg["id"] != "hk-us-external"
    ]
    snap["revision"] = "pacific-map-30-after-removal"
    data["forward/list"] = [
        fwd for fwd in data["forward/list"] if fwd["id"] != 102
    ]
    page.evaluate("window.dispatchEvent(new Event('focus'))")

    expect(globe.get_by_test_id("globe-filter-chip")).to_have_count(0, timeout=5000)
    expect(globe.get_by_test_id("globe-line-details")).to_have_count(0)
    expect(globe.get_by_test_id("globe-region-details")).to_have_count(0)
    main = page.locator("main")
    expect(main).not_to_contain_text("香港到美国-外部")
    expect(main).to_contain_text("香港到美国-受管")
    expect(page.get_by_test_id("overview-metric-forwards")).to_contain_text("4")

    # The original forward list also syncs on focus without stale rows.
    page.goto(f"{frontend_url}/forward?view=table")
    globe = page.get_by_test_id("network-globe")
    expect(globe).to_be_visible(timeout=10000)
    main = page.locator("main")
    expect(main).not_to_contain_text("香港到美国-外部")
    expect(main).to_contain_text("香港到美国-受管")

    # Same parent-intersection invalidation on the original list page.
    sky = globe.get_by_role("application")
    sky.locator('[data-globe-external-marker="US"]').click()
    globe.get_by_test_id("globe-region-details").locator(
        '[data-globe-region-line="JP>US"]'
    ).click()
    line_details = globe.get_by_test_id("globe-line-details")
    expect(line_details).to_have_attribute("data-globe-line-visible-rules", "1")
    expect(line_details).to_contain_text("日本到美国外部")
    snap["segments"] = [
        seg for seg in snap["segments"] if seg["id"] != "jp-us-external"
    ]
    snap["revision"] = "pacific-map-30-after-second-removal"
    data["forward/list"] = [
        fwd for fwd in data["forward/list"] if fwd["id"] != 104
    ]
    page.evaluate("window.dispatchEvent(new Event('focus'))")
    expect(globe.get_by_test_id("globe-filter-chip")).to_have_count(0, timeout=5000)
    expect(globe.get_by_test_id("globe-line-details")).to_have_count(0)
    expect(main).not_to_contain_text("日本到美国外部")
    assert errors == []


def test_issue30_normal_user_revocation_and_path_context_sync(
    page: Page, frontend_url: str
):
    page.set_viewport_size({"width": 1280, "height": 900})
    errors: list[str] = []
    user_node = node(1, "HK-01", "192.0.2.1", "HK")
    allowed_seg = segment(
        "user-allowed",
        201,
        "Allowed HK to JP",
        entry("f201", 201, 1, "HK-01", "192.0.2.1", 32001),
        external_target(
            "198.51.100.77", 20001, "JP", host="allowed.example"
        ),
        tunnel_id=1,
        tunnel_name="allowed",
    )
    allowed_seg["userId"] = 2
    allowed_seg["userName"] = "xiaoming"
    snap = snapshot(
        [user_node],
        [allowed_seg],
        {"user-allowed": {"status": "ok", "latencyMs": 21}},
        scope="visible",
        revision="pacific-map-30-user-revoked",
    )
    hidden_hint = {
        "id": "ext:hidden.example@198.51.100.88",
        "host": "hidden.example",
        "ip": "198.51.100.88",
        "ports": [443],
        "countryCode": "US",
        "countrySource": "auto",
    }
    snap["externalNodes"] = [
        {
            "id": "ext:allowed.example@198.51.100.77",
            "host": "allowed.example",
            "ip": "198.51.100.77",
            "ports": [20001],
            "countryCode": "JP",
            "countrySource": "auto",
        },
        hidden_hint,
    ]
    user_forward = {
        **forward_item(
            201,
            "Allowed HK to JP",
            tunnel_id=1,
            in_ip="192.0.2.1",
            in_port=32001,
            remote_addr="198.51.100.77:20001",
            user_id=2,
            user_name="xiaoming",
        ),
        "tunnelName": "allowed",
    }
    data = common_data(
        snap,
        session=USER_SESSION,
        forwards=[user_forward],
        tunnels=[],
        nodes=[user_node],
    )
    data["tunnel/user/tunnel"] = [
        {
            "id": 1,
            "name": "allowed",
            "type": 1,
            "status": 1,
            "inIp": "",
            "inNodeId": [],
        }
    ]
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
        "tunnelPermissions": [],
        "statisticsFlows": [],
    }
    install_api(page, data, errors=errors)
    page.goto(f"{frontend_url}/dashboard")
    globe = page.get_by_test_id("network-globe")
    expect(globe).to_be_visible(timeout=10000)
    expect(globe).to_contain_text("可见路径")
    expect(globe).to_contain_text("1 台服务器 · 1 个地区 · 1 个外部节点")
    sky = globe.get_by_role("application")
    jp_marker = sky.locator('[data-globe-external-marker="JP"]')
    expect(jp_marker).to_be_visible()
    expect(sky.locator('[data-globe-external-marker="US"]')).to_have_count(0)

    globe.get_by_role("combobox", name="选择地区或线路").select_option("line:HK>JP")
    line_details = globe.get_by_test_id("globe-line-details")
    expect(line_details).to_contain_text("198.51.100.77")
    expect(line_details).to_contain_text("20001")
    expect(line_details).not_to_contain_text("hidden.example")
    main = page.locator("main")
    expect(main).to_contain_text("Allowed HK to JP")
    expect(main).not_to_contain_text("hidden.example")

    # Revoking the visible rule clears marker, chip, details, stats and list.
    snap["segments"] = []
    snap["revision"] = "pacific-map-30-user-revoked-empty"
    data["forward/list"] = []
    data["user/package"]["userInfo"]["forwardCount"] = 0
    page.evaluate("window.dispatchEvent(new Event('focus'))")
    expect(globe.get_by_test_id("globe-filter-chip")).to_have_count(0, timeout=5000)
    expect(globe.get_by_test_id("globe-line-details")).to_have_count(0)
    expect(jp_marker).to_have_count(0)
    expect(globe).to_contain_text("0 个外部节点")
    expect(globe).not_to_contain_text("hidden.example")
    expect(main).not_to_contain_text("Allowed HK to JP")
    assert errors == []
