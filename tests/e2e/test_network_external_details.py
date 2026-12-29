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
    expect(globe).to_contain_text("2 台服务器 · 2 个地区 · 2 个外部节点")
    expect(globe.locator('[data-globe-button="region"]')).to_have_count(2)
    choose = globe.get_by_role("combobox", name="选择地区或线路")
    expect(choose.locator('option[value="region:JP"]')).to_have_count(0)
    expect(choose.locator('option[value="region:US"]')).to_have_count(0)
    expect_ratio(page.get_by_test_id("overview-metric-servers"), 2, 2)
    expect(page.get_by_test_id("overview-metric-servers")).to_contain_text(
        "100% 在线"
    )

    # External-only region is reached through its line, never as a region option.
    choose.select_option("line:HK>JP")
    details = globe.get_by_test_id("globe-line-details")
    expect(details).to_contain_text("日本")
    member = details.get_by_test_id("globe-line-member")
    expect(member).to_have_count(1)
    expect(member).to_contain_text("外部节点")
    expect(member).to_contain_text("198.51.100.12")
    expect(member).to_contain_text("20001")
    expect(member).to_contain_text("31 ms")
    expect(details).not_to_contain_text("美国")
    expect(details).not_to_contain_text("198.51.100.33")
    expect(details).not_to_contain_text("40001")
    expect(details.locator("[data-globe-server]")).to_have_count(0)

    # Managed region still lists the managed server under its own heading.
    choose.select_option("region:HK")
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
    expect(globe).to_contain_text("2 台服务器 · 2 个地区 · 2 个外部节点")
    choose = globe.get_by_role("combobox", name="选择地区或线路")
    expect(choose.locator('option[value="region:JP"]')).to_have_count(0)
    expect(choose.locator('option[value="region:US"]')).to_have_count(0)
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

    globe.get_by_role("combobox", name="选择地区或线路").select_option("region:SG")
    expect_ratio(page.get_by_test_id("overview-metric-servers"), 1, 1)
    expect(page.get_by_test_id("overview-metric-tunnels")).to_contain_text("1")
    expect(page.get_by_test_id("overview-metric-forwards")).to_contain_text("1")
    expect(main).to_contain_text("150 -> 50")
    expect(main).not_to_contain_text("120 -> 160")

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
    globe.get_by_role("combobox", name="选择地区或线路").select_option("region:SG")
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
    globe.get_by_role("combobox", name="选择地区或线路").select_option("region:SG")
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
    globe.get_by_role("combobox", name="选择地区或线路").select_option("region:SG")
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
    globe.get_by_role("combobox", name="选择地区或线路").select_option("line:SG>US")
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
    expect(globe).to_contain_text("1 台服务器 · 1 个地区")
    expect(globe).to_contain_text("1 个外部节点")
    expect(globe).to_contain_text("可见路径")
    choose = globe.get_by_role("combobox", name="选择地区或线路")
    region_options = choose.locator('optgroup[label="地区"] option').all_inner_texts()
    assert any("香港" in text for text in region_options)
    assert not any("日本" in text for text in region_options)
    assert not any("美国" in text for text in region_options)
    expect(choose.locator('option[value="region:JP"]')).to_have_count(0)
    choose.select_option("line:HK>JP")
    details = globe.get_by_test_id("globe-line-details")
    expect(details).to_contain_text("日本")
    expect(details).to_contain_text("外部节点")
    expect(details).to_contain_text("198.51.100.12")
    expect(details).to_contain_text("20001")
    expect(details).to_contain_text("31 ms")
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
    expect(globe).to_contain_text("1 台服务器 · 1 个地区")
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


def issue20_route_scenario():
    """HK/JP managed servers, JP forwards to a US external target."""
    nodes = [
        node(1, "HK-01", "192.0.2.1", "HK", status=0),
        node(2, "JP-01", "198.51.100.8", "JP"),
    ]
    seg = segment(
        "seg-jp-us",
        1,
        "JP -> US external",
        entry("f1-n2-p31001", 1, 2, "JP-01", "198.51.100.8", 31001),
        external_target("198.51.100.33", 40001, "US", "美国"),
        tunnel_id=1,
        tunnel_name="tunnel-1",
    )
    snap = snapshot(nodes, [seg], {"seg-jp-us": {"status": "ok", "latencyMs": 57}})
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
            "JP -> US external",
            tunnel_id=1,
            in_ip="198.51.100.8",
            in_port=31001,
            remote_addr="198.51.100.33:40001",
        )
    ]
    tunnels = [tunnel_item(1, "tunnel-1", 2)]
    return snap, forwards, tunnels, nodes


def test_issue20_desktop_flags_lines_and_four_page_filters(
    page: Page, frontend_url: str
):
    page.set_viewport_size({"width": 1280, "height": 900})
    snap, forwards, tunnels, nodes = issue20_route_scenario()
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
    expect(globe).to_contain_text("2 台服务器 · 2 个地区 · 1 个外部节点")
    expect(globe.locator('[data-globe-region="HK"]')).to_be_visible()
    expect(globe.locator('[data-globe-region="JP"]')).to_be_visible()
    expect(globe.locator('[data-globe-region="US"]')).to_have_count(0)
    choose = globe.get_by_role("combobox", name="选择地区或线路")
    expect(choose.locator('option[value="region:US"]')).to_have_count(0)
    region_options = choose.locator('optgroup[label="地区"] option').all_inner_texts()
    assert not any("美国" in text for text in region_options)
    expect(globe.locator('[data-globe-line="JP>US"]')).to_be_visible()
    expect(globe.locator('[data-globe-line="JP>US"]')).to_contain_text("57 ms")

    # Select via the spherical line and inspect destination, address, port and latency.
    globe.locator('[data-globe-line="JP>US"]').click()
    expect(globe.get_by_test_id("globe-filter-chip")).to_contain_text("日本 → 美国")
    details = globe.get_by_test_id("globe-line-details")
    expect(details).to_contain_text("日本")
    expect(details).to_contain_text("美国")
    member = details.get_by_test_id("globe-line-member")
    expect(member).to_have_count(1)
    expect(member).to_contain_text("外部节点")
    expect(member).to_contain_text("198.51.100.33")
    expect(member).to_contain_text("40001")
    expect(member).to_contain_text("57 ms")
    expect_ratio(page.get_by_test_id("overview-metric-servers"), 1, 1)
    expect(page.locator("main")).to_contain_text("JP -> US external")

    # Dropdown selection works as the alternate entry point.
    page.get_by_role("button", name="清除地图筛选").click()
    choose.select_option("line:JP>US")
    expect(details).to_contain_text("外部节点")
    expect(details).to_contain_text("198.51.100.33")

    # Server page filters down to the managed endpoint, never the external node.
    install_common(page, snap, forwards, tunnels, nodes)
    page.goto(f"{frontend_url}/node")
    globe = page.get_by_test_id("network-globe")
    expect(globe).to_be_visible(timeout=10000)
    cards = page.get_by_test_id("node-card")
    expect(cards).to_have_count(2)
    globe.get_by_role("combobox", name="选择地区或线路").select_option("line:JP>US")
    expect(cards).to_have_count(1)
    expect(cards.first).to_contain_text("JP-01")
    expect(cards.first).not_to_contain_text("198.51.100.33")

    # Tunnel and forward pages accept the same line filter.
    install_common(page, snap, forwards, tunnels, nodes)
    page.goto(f"{frontend_url}/tunnel")
    globe = page.get_by_test_id("network-globe")
    expect(globe).to_be_visible(timeout=10000)
    expect(page.locator("main")).to_contain_text("tunnel-1")
    globe.get_by_role("combobox", name="选择地区或线路").select_option("line:JP>US")
    expect(globe.get_by_test_id("globe-filter-chip")).to_contain_text("日本 → 美国")
    expect(page.locator("main")).to_contain_text("tunnel-1")

    install_common(page, snap, forwards, tunnels, nodes)
    page.goto(f"{frontend_url}/forward")
    globe = page.get_by_test_id("network-globe")
    expect(globe).to_be_visible(timeout=10000)
    globe.get_by_role("combobox", name="选择地区或线路").select_option("line:JP>US")
    expect(globe.get_by_test_id("globe-filter-chip")).to_contain_text("日本 → 美国")
    expect(page.locator("main")).to_contain_text("JP -> US external")
    assert requests.count("network/refresh") == 0
    assert errors == []


def test_issue20_aggregates_managed_and_external_targets_with_labels(
    page: Page, frontend_url: str
):
    page.set_viewport_size({"width": 1280, "height": 900})
    nodes = [
        node(3, "JP-01", "198.51.100.8", "JP"),
        node(4, "US-01", "203.0.113.9", "US"),
    ]
    managed_seg = segment(
        "seg-jp-us-managed",
        1,
        "JP -> US server",
        entry("f1-n3-p31001", 1, 3, "JP-01", "198.51.100.8", 31001),
        target("203.0.113.9", 443, node_id=4),
        tunnel_id=1,
        tunnel_name="tunnel-jp",
    )
    external_seg = segment(
        "seg-jp-us-external",
        2,
        "JP -> US external",
        entry("f2-n3-p31002", 2, 3, "JP-01", "198.51.100.8", 31002),
        external_target("198.51.100.33", 40001, "US", "美国"),
        tunnel_id=2,
        tunnel_name="tunnel-jp-2",
    )
    snap = snapshot(
        nodes,
        [managed_seg, external_seg],
        {
            "seg-jp-us-managed": {"status": "ok", "latencyMs": 31},
            "seg-jp-us-external": {"status": "ok", "latencyMs": 57},
        },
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
            "JP -> US server",
            tunnel_id=1,
            in_ip="198.51.100.8",
            in_port=31001,
            remote_addr="203.0.113.9:443",
        ),
        forward_item(
            2,
            "JP -> US external",
            tunnel_id=2,
            in_ip="198.51.100.8",
            in_port=31002,
            remote_addr="198.51.100.33:40001",
        ),
    ]
    tunnels = [
        tunnel_item(1, "tunnel-jp", 3),
        tunnel_item(2, "tunnel-jp-2", 3),
    ]
    install_common(page, snap, forwards, tunnels, nodes)

    page.goto(f"{frontend_url}/forward")
    globe = page.get_by_test_id("network-globe")
    expect(globe).to_be_visible(timeout=10000)
    expect(globe).to_contain_text("2 台服务器 · 2 个地区 · 1 个外部节点")
    expect(globe.locator('[data-globe-region="US"]')).to_have_count(1)
    expect(globe.locator('[data-globe-region="JP"]')).to_have_count(1)
    line = globe.locator('[data-globe-line="JP>US"]')
    expect(line).to_have_count(1)
    expect(line).to_have_attribute("data-globe-line-rules", "2")
    line.click()

    details = globe.get_by_test_id("globe-line-details")
    expect(details).to_contain_text("日本")
    expect(details).to_contain_text("美国")
    members = details.get_by_test_id("globe-line-member")
    expect(members).to_have_count(2)
    managed = members.filter(has_text="JP -> US server")
    external = members.filter(has_text="JP -> US external")
    expect(managed).to_contain_text("受管服务器")
    expect(managed).to_contain_text("203.0.113.9")
    expect(managed).to_contain_text("443")
    expect(managed).to_contain_text("31 ms")
    expect(external).to_contain_text("外部节点")
    expect(external).to_contain_text("198.51.100.33")
    expect(external).to_contain_text("40001")
    expect(external).to_contain_text("57 ms")

    # One US flag; selecting it shows both the managed server and external node.
    globe.get_by_role("combobox", name="选择地区或线路").select_option("region:US")
    region_details = globe.get_by_test_id("globe-region-details")
    expect(region_details).to_contain_text("美国")
    expect(region_details.locator("[data-globe-server]")).to_have_count(1)
    expect(region_details.get_by_test_id("globe-external-node")).to_have_count(1)


def test_issue20_mobile_selects_line_and_reads_destination_details(
    frontend_url: str, browser
):
    context = browser.new_context(
        viewport={"width": 390, "height": 844},
        has_touch=True,
        is_mobile=True,
        locale="zh-CN",
    )
    try:
        page = context.new_page()
        snap, forwards, tunnels, nodes = issue20_route_scenario()
        install_common(page, snap, forwards, tunnels, nodes)
        page.goto(f"{frontend_url}/forward")
        globe = page.get_by_test_id("network-globe")
        expect(globe).to_be_visible(timeout=10000)
        expand = globe.get_by_role("button", name="展开地球")
        if expand.count():
            expand.click()
        sky = globe.get_by_role("application")
        expect(sky).to_be_visible()
        expect(sky.locator('[data-globe-region="HK"]')).to_be_visible()
        expect(sky.locator('[data-globe-region="JP"]')).to_be_visible()
        expect(sky.locator('[data-globe-region="US"]')).to_have_count(0)
        choose = globe.get_by_role("combobox", name="选择地区或线路")
        expect(choose.locator('option[value="region:US"]')).to_have_count(0)
        region_options = choose.locator('optgroup[label="地区"] option').all_inner_texts()
        assert not any("美国" in text for text in region_options)
        choose.select_option("line:JP>US")
        expect(globe.get_by_test_id("globe-filter-chip")).to_contain_text("日本 → 美国")
        details = globe.get_by_test_id("globe-line-details")
        expect(details).to_contain_text("美国")
        member = details.get_by_test_id("globe-line-member")
        expect(member).to_have_count(1)
        expect(member).to_contain_text("外部节点")
        expect(member).to_contain_text("198.51.100.33")
        expect(member).to_contain_text("40001")
        expect(member).to_contain_text("57 ms")
    finally:
        context.close()


def test_issue20_line_member_target_format_handles_ipv6_and_host_fallback(
    page: Page, frontend_url: str
):
    page.set_viewport_size({"width": 1280, "height": 900})
    nodes = [
        node(1, "HK-01", "192.0.2.1", "HK"),
        node(2, "JP-01", "198.51.100.8", "JP"),
    ]
    targets = [
        (
            "IPv6 target",
            {
                **target(" 2001:db8::1 ", 443, node_id=2),
                "host": " 2001:db8::1 ",
            },
            "[2001:db8::1]:443",
        ),
        (
            "IPv6 no port",
            target("2001:db8::2", 0, node_id=2),
            "2001:db8::2",
        ),
        (
            "Host fallback",
            {
                **target("   ", 8080, node_id=2),
                "host": " target.example ",
            },
            "target.example:8080",
        ),
    ]
    segments = []
    forwards = []
    results = {}
    for index, (name, target_data, _) in enumerate(targets, start=1):
        seg_id = f"seg-target-{index}"
        segments.append(
            segment(
                seg_id,
                index,
                name,
                entry(
                    f"f{index}-n1-p3100{index}",
                    index,
                    1,
                    "HK-01",
                    "192.0.2.1",
                    31000 + index,
                ),
                target_data,
                tunnel_id=1,
                tunnel_name="tunnel-1",
            )
        )
        results[seg_id] = {"status": "ok", "latencyMs": 31}
        forwards.append(
            forward_item(
                index,
                name,
                in_ip="192.0.2.1",
                in_port=31000 + index,
            )
        )
    snap = snapshot(nodes, segments, results)
    install_common(page, snap, forwards, [tunnel_item(1, "tunnel-1", 1)], nodes)

    page.goto(f"{frontend_url}/forward")
    globe = page.get_by_test_id("network-globe")
    expect(globe).to_be_visible(timeout=10000)
    globe.get_by_role("combobox", name="选择地区或线路").select_option("line:HK>JP")
    details = globe.get_by_test_id("globe-line-details")
    members = details.get_by_test_id("globe-line-member")
    expect(members).to_have_count(3)
    for name, _, expected in targets:
        member = members.filter(has_text=name)
        expect(member).to_have_count(1)
        expect(member.get_by_test_id("globe-line-member-target")).to_have_text(
            expected
        )
