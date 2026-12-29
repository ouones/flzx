"""Issue #16: external-node details, four-page linking and permission scope."""

import re

from playwright.sync_api import Locator, Page, expect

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


def external_target(ip: str, port: int, country: str, country_name: str):
    return {
        **target(ip, port, node_id=None),
        "managed": False,
        "countryCode": country,
        "countrySource": "auto",
        "countryName": country_name,
        "externalNodeId": f"ext:{ip}",
    }


def four_region_scenario():
    """120 -> 160 (JP external) and 150 -> 50 (US external)."""
    nodes = [
        node(120, "HK-120", "203.0.113.10", "HK"),
        node(150, "SG-150", "198.51.100.17", "SG"),
    ]
    seg_120_160 = segment(
        "seg-120-160",
        1,
        "120 -> 160",
        entry("f1-n120-p10001", 1, 120, "HK-120", "203.0.113.10", 10001),
        external_target("198.51.100.12", 20001, "JP", "日本"),
        tunnel_id=1,
        tunnel_name="tunnel-120",
    )
    seg_150_50 = segment(
        "seg-150-50",
        2,
        "150 -> 50",
        entry("f2-n150-p30001", 2, 150, "SG-150", "198.51.100.17", 30001),
        external_target("198.51.100.33", 40001, "US", "美国"),
        tunnel_id=2,
        tunnel_name="tunnel-150",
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
        {
            **forward_item(
                1,
                "120 -> 160",
                tunnel_id=1,
                in_ip="203.0.113.10",
                in_port=10001,
                remote_addr="198.51.100.12:20001",
            ),
            "tunnelName": "tunnel-120",
        },
        {
            **forward_item(
                2,
                "150 -> 50",
                tunnel_id=2,
                in_ip="198.51.100.17",
                in_port=30001,
                remote_addr="198.51.100.33:40001",
            ),
            "tunnelName": "tunnel-150",
        },
    ]
    tunnels = [
        tunnel_item(1, "tunnel-120", 120),
        tunnel_item(2, "tunnel-150", 150),
    ]
    return snap, forwards, tunnels, nodes


def expect_ratio(locator: Locator, online: int, total: int):
    expect(locator).to_contain_text(
        re.compile(rf"{online}\s*/\s*{total}")
    )


def install_common(
    page: Page, snap, forwards, tunnels, nodes, *, requests=None, errors=None
):
    install_api(
        page,
        common_data(snap, forwards=forwards, tunnels=tunnels, nodes=nodes),
        requests=requests,
        errors=errors,
    )


def test_external_details_distinguish_servers_and_keep_server_stats(
    page: Page, frontend_url: str
):
    page.set_viewport_size({"width": 1280, "height": 900})
    snap, forwards, tunnels, nodes = four_region_scenario()
    install_common(page, snap, forwards, tunnels, nodes)
    page.goto(f"{frontend_url}/dashboard")
    globe = page.get_by_test_id("network-globe")
    expect(globe).to_be_visible(timeout=10000)
    expect(globe).to_contain_text("2 台服务器 · 4 个地区")
    expect(globe).to_contain_text("2 个外部节点")
    expect_ratio(page.get_by_test_id("overview-metric-servers"), 2, 2)
    expect(page.get_by_test_id("overview-metric-servers")).to_contain_text(
        "100% 在线"
    )

    # External-only region: details list an external node, never a server.
    globe.get_by_role("combobox", name="选择地区或线路").select_option("region:JP")
    details = globe.get_by_test_id("globe-region-details")
    expect(details).to_contain_text("日本")
    expect(details).to_contain_text("外部节点")
    expect(details).to_contain_text("1 个外部节点")
    expect(details).not_to_contain_text("台服务器")
    external = details.get_by_test_id("globe-external-node")
    expect(external).to_have_count(1)
    expect(external).to_contain_text("198.51.100.12")
    expect(external).to_contain_text("20001")
    expect(external).not_to_contain_text("离线")
    expect(external).not_to_contain_text("在线")
    expect(external.get_by_role("button")).to_have_count(0)
    expect(external.get_by_role("link")).to_have_count(0)
    expect(details.locator("[data-globe-server]")).to_have_count(0)

    # Managed region still lists the managed server under its own heading.
    globe.get_by_role("combobox", name="选择地区或线路").select_option("region:HK")
    details = globe.get_by_test_id("globe-region-details")
    expect(details).to_contain_text("服务器")
    expect(details).to_contain_text("1 台服务器")
    expect(details).not_to_contain_text("外部节点")
    expect(details.locator("[data-globe-server]")).to_have_count(1)
    expect(details).to_contain_text("HK-120")
    expect(globe.get_by_test_id("globe-filter-chip")).to_contain_text("香港")


def test_unlocated_external_nodes_stay_in_details_and_filter(
    page: Page, frontend_url: str
):
    page.set_viewport_size({"width": 1280, "height": 900})
    nodes = [node(120, "HK-120", "203.0.113.10", "HK")]
    private_seg = segment(
        "seg-private",
        1,
        "120 -> private",
        entry("f1-n120-p10001", 1, 120, "HK-120", "203.0.113.10", 10001),
        {
            **target("10.0.0.8", 443, node_id=None),
            "managed": False,
            "countrySource": "private",
            "countryName": "内网",
            "externalNodeId": "ext:10.0.0.8",
        },
        tunnel_id=1,
        tunnel_name="tunnel-120",
    )
    snap = snapshot(nodes, [private_seg], {"seg-private": {"status": "ok", "latencyMs": 9}})
    snap["externalNodes"] = [
        {
            "id": "ext:10.0.0.8",
            "host": "10.0.0.8",
            "ip": "10.0.0.8",
            "ports": [443],
            "countrySource": "private",
            "countryName": "内网",
        }
    ]
    install_api(
        page,
        common_data(
            snap,
            forwards=[
                forward_item(
                    1,
                    "120 -> private",
                    in_ip="203.0.113.10",
                    in_port=10001,
                    remote_addr="10.0.0.8:443",
                )
            ],
            tunnels=[tunnel_item(1, "tunnel-120", 120)],
            nodes=nodes,
        ),
    )
    page.goto(f"{frontend_url}/forward")
    globe = page.get_by_test_id("network-globe")
    expect(globe).to_be_visible(timeout=10000)
    unlocated = globe.get_by_test_id("globe-unlocated")
    expect(unlocated).to_be_visible()
    expect(unlocated).to_contain_text("1")
    unlocated.click()
    details = globe.get_by_test_id("globe-unlocated-details")
    expect(details).to_contain_text("外部节点")
    expect(details).to_contain_text("10.0.0.8")
    expect(details).to_contain_text("443")
    expect(details.get_by_test_id("globe-external-node")).to_have_count(1)
    expect(details).not_to_contain_text(" HK-120 ")
    main = page.locator("main")
    expect(main).to_contain_text("120 -> private")
    page.get_by_role("button", name="清除地图筛选").click()
    expect(globe.get_by_test_id("globe-filter-chip")).to_have_count(0)


def test_admin_four_page_filters_external_scenario_without_extra_probe(
    page: Page, frontend_url: str
):
    page.set_viewport_size({"width": 1280, "height": 900})
    snap, forwards, tunnels, nodes = four_region_scenario()

    # Overview: line filter intersects stats, rules and tunnel counts.
    requests: list[str] = []
    errors: list[str] = []
    install_common(
        page,
        snap,
        forwards,
        tunnels,
        nodes,
        requests=requests,
        errors=errors,
    )
    page.goto(f"{frontend_url}/dashboard")
    globe = page.get_by_test_id("network-globe")
    expect(globe).to_be_visible(timeout=10000)
    expect_ratio(page.get_by_test_id("overview-metric-servers"), 2, 2)
    expect(page.get_by_test_id("overview-metric-tunnels")).to_contain_text("2")
    expect(page.get_by_test_id("overview-metric-forwards")).to_contain_text("2")

    snapshots_before = requests.count("network/snapshot")
    globe.locator('[data-globe-line="HK>JP"]').click()
    expect(page.get_by_test_id("globe-filter-chip")).to_be_visible()
    expect_ratio(page.get_by_test_id("overview-metric-servers"), 1, 1)
    expect(page.get_by_test_id("overview-metric-tunnels")).to_contain_text("1")
    expect(page.get_by_test_id("overview-metric-forwards")).to_contain_text("1")
    main = page.locator("main")
    expect(main).to_contain_text("120 -> 160")
    expect(main).not_to_contain_text("150 -> 50")

    globe.get_by_role("combobox", name="选择地区或线路").select_option("region:JP")
    expect(page.get_by_test_id("overview-metric-servers")).to_contain_text(
        "没有匹配的服务器"
    )
    expect(page.get_by_test_id("overview-metric-tunnels")).to_contain_text("1")
    expect(page.get_by_test_id("overview-metric-forwards")).to_contain_text("1")
    expect(main).to_contain_text("120 -> 160")
    expect(main).not_to_contain_text("150 -> 50")

    page.get_by_role("button", name="清除地图筛选").click()
    expect(page.get_by_test_id("globe-filter-chip")).to_have_count(0)
    expect_ratio(page.get_by_test_id("overview-metric-servers"), 2, 2)
    expect(page.get_by_test_id("overview-metric-tunnels")).to_contain_text("2")
    expect(page.get_by_test_id("overview-metric-forwards")).to_contain_text("2")
    assert requests.count("network/refresh") == 0
    assert requests.count("network/snapshot") == snapshots_before
    assert errors == []

    # Server page: only related managed servers, never external nodes.
    server_requests: list[str] = []
    install_common(
        page, snap, forwards, tunnels, nodes, requests=server_requests
    )
    page.goto(f"{frontend_url}/node")
    globe = page.get_by_test_id("network-globe")
    expect(globe).to_be_visible(timeout=10000)
    cards = page.get_by_test_id("node-card")
    expect(cards).to_have_count(2)
    expect(page.locator("main")).not_to_contain_text("198.51.100.12")

    before = server_requests.count("network/snapshot")
    globe.get_by_role("combobox", name="选择地区或线路").select_option("line:HK>JP")
    expect(cards).to_have_count(1)
    expect(cards.first).to_contain_text("HK-120")
    search = page.get_by_placeholder("搜索名称或 IP")
    search.fill("HK-120")
    expect(cards).to_have_count(1)
    globe.get_by_role("combobox", name="选择地区或线路").select_option("region:US")
    expect(page.locator("main")).to_contain_text("没有匹配的服务器")
    page.get_by_role("button", name="清除地图筛选").click()
    expect(search).to_have_value("HK-120")
    expect(cards).to_have_count(1)
    expect(cards.first).to_contain_text("HK-120")
    assert server_requests.count("network/refresh") == 0
    assert server_requests.count("network/snapshot") == before

    # Tunnel page: locate tunnels carrying matched rules and intersect search.
    tunnel_requests: list[str] = []
    install_common(
        page, snap, forwards, tunnels, nodes, requests=tunnel_requests
    )
    page.goto(f"{frontend_url}/tunnel")
    globe = page.get_by_test_id("network-globe")
    expect(globe).to_be_visible(timeout=10000)
    main = page.locator("main")
    tunnel_120 = main.locator(
        '[data-testid="tunnel-card"][data-tunnel-name="tunnel-120"]'
    )
    tunnel_150 = main.locator(
        '[data-testid="tunnel-card"][data-tunnel-name="tunnel-150"]'
    )
    expect(tunnel_120).to_have_count(1)
    expect(tunnel_150).to_have_count(1)

    before = tunnel_requests.count("network/snapshot")
    globe.get_by_role("combobox", name="选择地区或线路").select_option("line:HK>JP")
    expect(tunnel_120).to_have_count(1)
    expect(tunnel_150).to_have_count(0)
    tunnel_search = page.get_by_placeholder("搜索隧道、入口服务器或 IP")
    tunnel_search.fill("tunnel-120")
    expect(tunnel_120).to_have_count(1)
    globe.get_by_role("combobox", name="选择地区或线路").select_option("region:US")
    expect(main).to_contain_text("没有匹配的隧道")
    page.get_by_role("button", name="清除地图筛选").click()
    expect(tunnel_search).to_have_value("tunnel-120")
    expect(tunnel_120).to_have_count(1)
    expect(tunnel_150).to_have_count(0)
    assert tunnel_requests.count("network/refresh") == 0
    assert tunnel_requests.count("network/snapshot") == before

    # Forward page: filter intersects search and preserves path context.
    forward_requests: list[str] = []
    install_common(
        page, snap, forwards, tunnels, nodes, requests=forward_requests
    )
    page.goto(f"{frontend_url}/forward")
    globe = page.get_by_test_id("network-globe")
    expect(globe).to_be_visible(timeout=10000)
    main = page.locator("main")
    expect(main).to_contain_text("120 -> 160")
    expect(main).to_contain_text("150 -> 50")

    before = forward_requests.count("network/snapshot")
    globe.get_by_role("combobox", name="选择地区或线路").select_option("line:HK>JP")
    expect(main).to_contain_text("120 -> 160")
    expect(main).not_to_contain_text("150 -> 50")
    forward_search = page.get_by_placeholder("搜索规则名称")
    forward_search.fill("120")
    expect(main).to_contain_text("120 -> 160")
    globe.get_by_role("combobox", name="选择地区或线路").select_option("region:US")
    expect(main).to_contain_text("没有匹配的规则")
    page.get_by_role("button", name="清除地图筛选").click()
    expect(forward_search).to_have_value("120")
    expect(main).to_contain_text("120 -> 160")
    expect(main).not_to_contain_text("150 -> 50")
    assert forward_requests.count("network/refresh") == 0
    assert forward_requests.count("network/snapshot") == before


def test_forward_filter_preserves_complete_path_context(page: Page, frontend_url: str):
    page.set_viewport_size({"width": 1280, "height": 900})
    nodes = [
        node(120, "HK-120", "203.0.113.10", "HK"),
        node(150, "SG-150", "198.51.100.17", "SG"),
    ]
    entry_120 = entry("f1-n120-p10001", 1, 120, "HK-120", "203.0.113.10", 10001)
    entry_150 = entry("f2-n150-p30001", 2, 150, "SG-150", "198.51.100.17", 30001)
    first = segment(
        "seg-120-150",
        1,
        "120 -> 150",
        entry_120,
        {
            **target("198.51.100.17", 30001, node_id=150),
            "managed": True,
        },
        tunnel_id=1,
        tunnel_name="tunnel-120",
        link_state="linked",
    )
    second = segment(
        "seg-150-50",
        2,
        "150 -> 50",
        entry_150,
        external_target("198.51.100.33", 40001, "US", "美国"),
        tunnel_id=2,
        tunnel_name="tunnel-150",
    )
    snap = snapshot(
        nodes,
        [first, second],
        {
            "seg-120-150": {"status": "ok", "latencyMs": 10},
            "seg-150-50": {"status": "ok", "latencyMs": 57},
        },
        links=[
            {
                "upstreamSegmentId": "seg-120-150",
                "entryId": entry_150["id"],
                "forwardId": 2,
            }
        ],
    )
    snap["externalNodes"] = [
        {
            "id": "ext:198.51.100.33",
            "host": "198.51.100.33",
            "ip": "198.51.100.33",
            "ports": [40001],
            "countryCode": "US",
            "countrySource": "auto",
            "countryName": "美国",
        }
    ]
    forwards = [
        forward_item(
            1,
            "120 -> 150",
            tunnel_id=1,
            in_ip="203.0.113.10",
            in_port=10001,
            remote_addr="198.51.100.17:30001",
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
    # Filter matches only the downstream rule, but the complete path stays visible.
    globe.get_by_role("combobox", name="选择地区或线路").select_option("region:US")
    main = page.locator("main")
    expect(main).to_contain_text("120 -> 150")
    expect(main).to_contain_text("150 -> 50")
    expect(main).to_contain_text("10 ms")
    expect(main).to_contain_text("57 ms")


def test_normal_user_external_details_and_filters_hide_hidden_config(
    page: Page, frontend_url: str
):
    page.set_viewport_size({"width": 1280, "height": 900})
    user_nodes = [node(120, "HK-120", "203.0.113.10", "HK")]
    own_entry = entry("f201-n120-p10001", 201, 120, "HK-120", "203.0.113.10", 10001)
    own_seg = segment(
        "user-seg",
        201,
        "User HK -> JP",
        own_entry,
        external_target("198.51.100.12", 20001, "JP", "日本"),
        tunnel_id=1,
        tunnel_name="allowed",
    )
    own_seg["userId"] = 2
    own_seg["userName"] = "xiaoming"
    user_snap = snapshot(
        user_nodes,
        [own_seg],
        {"user-seg": {"status": "ok", "latencyMs": 31}},
        scope="visible",
        revision="visible-ext",
    )
    user_snap["externalNodes"] = [
        {
            "id": "ext:198.51.100.12",
            "host": "198.51.100.12",
            "ip": "198.51.100.12",
            "ports": [20001],
            "countryCode": "JP",
            "countrySource": "auto",
            "countryName": "日本",
        }
    ]
    user_forward = {
        **forward_item(
            201,
            "User HK -> JP",
            tunnel_id=1,
            in_ip="203.0.113.10",
            in_port=10001,
            remote_addr="198.51.100.12:20001",
            user_id=2,
            user_name="xiaoming",
        ),
        "tunnelName": "allowed",
    }
    data = common_data(
        user_snap,
        session=USER_SESSION,
        forwards=[user_forward],
        tunnels=[],
        nodes=user_nodes,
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
    requests: list[str] = []
    install_api(page, data, requests=requests)

    page.goto(f"{frontend_url}/dashboard")
    globe = page.get_by_test_id("network-globe")
    expect(globe).to_be_visible(timeout=10000)
    expect(globe).to_contain_text("1 台服务器 · 2 个地区")
    expect(globe).to_contain_text("1 个外部节点")
    expect(globe).to_contain_text("可见路径")
    choose = globe.get_by_role("combobox", name="选择地区或线路")
    options = choose.locator("option").all_inner_texts()
    assert any("香港" in text for text in options)
    assert any("日本" in text for text in options)
    assert not any("美国" in text for text in options)
    choose.select_option("region:JP")
    details = globe.get_by_test_id("globe-region-details")
    expect(details).to_contain_text("外部节点")
    expect(details).to_contain_text("198.51.100.12")
    expect(details).to_contain_text("20001")
    expect(details).not_to_contain_text("198.51.100.33")
    expect(details).not_to_contain_text("40001")
    expect(details).not_to_contain_text("台服务器")
    main = page.locator("main")
    expect(main).to_contain_text("User HK -> JP")
    expect(main).to_contain_text("allowed")
    expect(main).not_to_contain_text("120 -> 160")
    expect(main).not_to_contain_text("150 -> 50")
    expect(main).not_to_contain_text("198.51.100.33")

    page.goto(f"{frontend_url}/forward")
    globe = page.get_by_test_id("network-globe")
    expect(globe).to_be_visible(timeout=10000)
    expect(globe).to_contain_text("1 台服务器 · 2 个地区")
    expect(globe).to_contain_text("1 个外部节点")
    globe.get_by_role("combobox", name="选择地区或线路").select_option("line:HK>JP")
    main = page.locator("main")
    expect(main).to_contain_text("User HK -> JP")
    expect(main).not_to_contain_text("120 -> 160")
    expect(main).not_to_contain_text("150 -> 50")
    search = page.get_by_placeholder("搜索规则名称")
    search.fill("hidden admin rule")
    expect(main).to_contain_text("没有匹配的规则")
    page.get_by_role("button", name="清除地图筛选").click()
    expect(search).to_have_value("hidden admin rule")
    expect(main).to_contain_text("没有匹配的规则")
    search.fill("User")
    expect(main).to_contain_text("User HK -> JP")

    # Ordinary users still cannot enter admin-only pages.
    page.goto(f"{frontend_url}/node")
    expect(page).to_have_url(f"{frontend_url}/dashboard")
    page.goto(f"{frontend_url}/tunnel")
    expect(page).to_have_url(f"{frontend_url}/dashboard")
