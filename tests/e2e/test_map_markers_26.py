"""Issue #26: region markers, external nodes, previews and grouped details."""

import re

from playwright.sync_api import Page, expect

from test_network_globe import (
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
    country: str,
    *,
    host: str | None = None,
    external_id: str | None = None,
):
    host_name = host or ip
    return {
        **target(ip, port, node_id=None),
        "host": host_name,
        "managed": False,
        "countryCode": country,
        "countrySource": "auto",
        "externalNodeId": external_id
        or (f"ext:{host_name}" if host_name == ip else f"ext:{host_name}@{ip}"),
    }


def make_segment(
    seg_id: str,
    forward_id: int,
    name: str,
    source_node: dict,
    target_data: dict,
    *,
    tunnel_id: int = 1,
):
    source_id = source_node["id"]
    port = 31000 + forward_id
    return segment(
        seg_id,
        forward_id,
        name,
        entry(
            f"f{forward_id}-n{source_id}-p{port}",
            forward_id,
            source_id,
            source_node["name"],
            source_node["serverIp"],
            port,
        ),
        target_data,
        tunnel_id=tunnel_id,
        tunnel_name=f"tunnel-{tunnel_id}",
    )


def dense_marker_data():
    nodes = [
        node(1, "HK-01", "192.0.2.1", "HK"),
        node(2, "HK-02", "192.0.2.2", "HK"),
        node(3, "US-01", "203.0.113.9", "US"),
        node(4, "US-02", "203.0.113.10", "US", status=0),
        node(5, "US-03", "203.0.113.11", "US"),
        node(6, "TW-01", "198.51.100.20", "TW"),
        node(7, "JP-01", "198.51.100.21", "JP"),
        node(8, "KR-01", "198.51.100.22", "KR"),
    ]
    hk = nodes[0]
    segments = []
    results = {}
    external_hints = []
    forward_id = 100

    for index in range(1, 21):
        forward_id += 1
        ip = f"198.51.100.{index}"
        port = 20000 + index
        seg_id = f"seg-us-{index}"
        segments.append(
            make_segment(
                seg_id,
                forward_id,
                f"HK to US external {index}",
                hk,
                external_target(ip, port, "US"),
            )
        )
        results[seg_id] = {"status": "ok", "latencyMs": 40 + index}
        external_hints.append(
            {
                "id": f"ext:{ip}",
                "host": ip,
                "ip": ip,
                "ports": [port],
                "countryCode": "US",
                "countrySource": "auto",
                "countryName": "美国",
            }
        )

    # One host referenced twice with another port still counts once.
    forward_id += 1
    duplicate_id = "seg-us-duplicate"
    segments.append(
        make_segment(
            duplicate_id,
            forward_id,
            "HK to US external duplicate port",
            hk,
            external_target("198.51.100.1", 20999, "US"),
        )
    )
    results[duplicate_id] = {"status": "timeout"}
    external_hints[0]["ports"] = [20001, 20999]

    # Dense East Asia managed markers plus a dual JP marker.
    for forward_id, source, target_data, country, name in [
        (201, nodes[1], target("203.0.113.9", 443, node_id=3), "US", "HK to US server"),
        (202, nodes[0], external_target("198.51.100.70", 22001, "JP"), "JP", "HK to JP external"),
        (203, nodes[2], external_target("203.0.113.50", 443, "DE", host="de.example", external_id="ext:de.example@203.0.113.50"), "DE", "US to DE external"),
    ]:
        seg_id = f"seg-extra-{forward_id}"
        segments.append(
            make_segment(seg_id, forward_id, name, source, target_data)
        )
        results[seg_id] = {"status": "ok", "latencyMs": 60}
        if country == "JP":
            external_hints.append(
                {
                    "id": "ext:198.51.100.70",
                    "host": "198.51.100.70",
                    "ip": "198.51.100.70",
                    "ports": [22001],
                    "countryCode": "JP",
                    "countrySource": "auto",
                    "countryName": "日本",
                }
            )
        if country == "DE":
            external_hints.append(
                {
                    "id": "ext:de.example@203.0.113.50",
                    "host": "de.example",
                    "ip": "203.0.113.50",
                    "ports": [443],
                    "countryCode": "DE",
                    "countrySource": "auto",
                    "countryName": "德国",
                }
            )

    snap = snapshot(nodes, segments, results, revision="markers-26-dense")
    snap["externalNodes"] = external_hints
    return snap, nodes


def test_issue26_hong_kong_card_previews_only_managed_servers(
    page: Page, frontend_url: str
):
    page.set_viewport_size({"width": 1280, "height": 900})
    snap, nodes = dense_marker_data()
    errors: list[str] = []
    install_api(page, common_data(snap, nodes=nodes), errors=errors)
    page.goto(f"{frontend_url}/dashboard")
    globe = page.get_by_test_id("network-globe")
    expect(globe).to_be_visible(timeout=10000)
    expect(globe).to_contain_text("8 台服务器 · 5 个地区 · 22 个外部节点")
    sky = globe.get_by_role("application")

    hk = sky.locator('[data-globe-region="HK"]')
    expect(hk).to_be_visible()
    hk.hover()
    card = globe.get_by_test_id("globe-region-tooltip")
    expect(card).to_be_visible()
    expect(card).to_contain_text("香港")
    expect(card).to_contain_text("2 台服务器")
    expect(card).to_contain_text("全部在线")
    expect(card).to_contain_text("HK-01")
    expect(card).to_contain_text("HK-02")
    expect(card.get_by_test_id("globe-card-server")).to_have_count(2)
    expect(card).to_contain_text("在线")
    expect(card).not_to_contain_text("198.51.100.1")
    expect(card).not_to_contain_text("de.example")
    expect(globe.get_by_test_id("globe-external-tooltip")).to_have_count(0)

    page.mouse.move(5, 5)
    expect(card).to_have_count(0, timeout=1500)

    hk.focus()
    expect(card).to_be_visible()
    expect(card).to_contain_text("HK-02")
    globe.get_by_role("button", name="复位视角").focus()
    expect(card).to_have_count(0, timeout=1500)

    hk.click()
    expect(hk).to_have_attribute("aria-pressed", "true")
    expect(hk).to_have_attribute("data-globe-marker-type", "managed")
    expect(globe.get_by_test_id("globe-filter-chip")).to_contain_text("香港")
    expect(globe.get_by_test_id("globe-region-selection-type")).to_contain_text(
        "服务器标记"
    )
    assert errors == []


def test_issue26_dense_us_dual_markers_long_scroll_and_groups(
    page: Page, frontend_url: str
):
    page.set_viewport_size({"width": 1280, "height": 900})
    snap, nodes = dense_marker_data()
    errors: list[str] = []
    install_api(page, common_data(snap, nodes=nodes), errors=errors)
    page.goto(f"{frontend_url}/dashboard")
    globe = page.get_by_test_id("network-globe")
    expect(globe).to_be_visible(timeout=10000)
    sky = globe.get_by_role("application")

    us_dot = sky.locator('[data-globe-region="US"]')
    us_diamond = sky.locator('[data-globe-external-marker="US"]')
    expect(us_dot).to_have_count(1)
    expect(us_diamond).to_have_count(1)
    expect(us_dot).to_be_visible()
    expect(us_diamond).to_be_visible()
    expect(us_diamond.locator("[data-globe-external-diamond]")).to_be_visible()
    dot_box = us_dot.bounding_box()
    diamond_box = us_diamond.bounding_box()
    assert dot_box and diamond_box
    assert (dot_box["x"], dot_box["y"]) != (diamond_box["x"], diamond_box["y"])

    # Every dense East-Asia managed marker remains directly clickable.
    for code, name in [
        ("HK", "香港"),
        ("TW", "台湾"),
        ("JP", "日本"),
        ("KR", "韩国"),
    ]:
        marker = sky.locator(f'[data-globe-region="{code}"]')
        expect(marker).to_be_visible()
        marker.click()
        expect(marker).to_have_attribute("aria-pressed", "true")
        expect(globe.get_by_test_id("globe-filter-chip")).to_contain_text(name)

    us_dot.hover()
    managed_card = globe.get_by_test_id("globe-region-tooltip")
    expect(managed_card).to_be_visible()
    expect(managed_card).to_contain_text("3 台服务器")
    expect(managed_card).to_contain_text("部分离线")
    expect(managed_card).to_contain_text("US-01")
    expect(managed_card).to_contain_text("US-02")
    expect(managed_card).to_contain_text("US-03")
    expect(managed_card.get_by_test_id("globe-card-server")).to_have_count(3)
    expect(managed_card).to_contain_text("离线")
    expect(managed_card).not_to_contain_text("198.51.100.1")
    expect(globe.get_by_test_id("globe-external-tooltip")).to_have_count(0)

    us_diamond.hover()
    external_card = globe.get_by_test_id("globe-external-tooltip")
    expect(external_card).to_be_visible()
    expect(external_card).to_contain_text("美国")
    expect(external_card).to_contain_text("20 个主机")
    expect(external_card).not_to_contain_text("US-01")
    expect(external_card).not_to_contain_text("在线")
    expect(external_card.get_by_test_id("globe-card-external-host")).to_have_count(
        20
    )
    expect(
        external_card.get_by_test_id("globe-card-external-host").first
    ).to_have_text("198.51.100.1")
    expect(
        external_card.get_by_test_id("globe-card-external-host").last
    ).to_have_text("198.51.100.20")
    assert external_card.evaluate(
        "(el) => el.scrollHeight > el.clientHeight"
    )

    # Move into the card, keep it open, scroll to the last host and leave.
    external_card.hover()
    page.wait_for_timeout(300)
    expect(external_card).to_be_visible()
    external_card.evaluate("(el) => { el.scrollTop = el.scrollHeight; }")
    assert external_card.evaluate("(el) => el.scrollTop > 0")
    card_rect = external_card.bounding_box()
    last_rect = external_card.get_by_test_id(
        "globe-card-external-host"
    ).last.bounding_box()
    assert card_rect and last_rect
    assert last_rect["y"] + last_rect["height"] <= card_rect["y"] + card_rect["height"] + 1
    assert last_rect["y"] >= card_rect["y"] - 1
    page.mouse.move(5, 5)
    expect(external_card).to_have_count(0, timeout=1500)

    # Two independently collapsible groups: online/total vs dedup host count.
    managed_group = globe.get_by_test_id("globe-region-group-managed")
    external_group = globe.get_by_test_id("globe-region-group-external")
    expect(managed_group).to_be_visible()
    expect(external_group).to_be_visible()
    us_server_item = managed_group.locator(
        '[data-globe-group-region="US"]'
    )
    expect(us_server_item).to_contain_text("美国")
    expect(us_server_item).to_contain_text(re.compile(r"2\s*/\s*3"))
    expect(us_server_item).to_have_attribute(
        "data-globe-region-online-count", "2"
    )
    expect(us_server_item).to_have_attribute(
        "data-globe-region-total-count", "3"
    )
    us_external_item = external_group.locator(
        '[data-globe-group-region="US"]'
    )
    expect(us_external_item).to_contain_text("美国")
    expect(us_external_item).to_contain_text("20 个主机")
    expect(us_external_item).to_have_attribute(
        "data-globe-external-host-count", "20"
    )
    expect(us_external_item).not_to_contain_text("在线")
    de_external_item = external_group.locator(
        '[data-globe-group-region="DE"]'
    )
    expect(de_external_item).to_contain_text("德国")
    expect(de_external_item).to_contain_text("1 个主机")
    expect(
        managed_group.locator('[data-globe-group-region="DE"]')
    ).to_have_count(0)

    globe.get_by_test_id("globe-region-group-toggle-external").click()
    expect(
        globe.get_by_test_id("globe-region-group-toggle-external")
    ).to_have_attribute("aria-expanded", "false")
    expect(us_external_item).to_have_count(0)
    expect(us_server_item).to_be_visible()
    globe.get_by_test_id("globe-region-group-toggle-external").click()
    expect(us_external_item).to_be_visible()

    us_external_item.click()
    expect(globe.get_by_test_id("globe-filter-chip")).to_contain_text("美国")
    expect(globe.get_by_test_id("globe-region-selection-type")).to_contain_text(
        "全部关联"
    )
    us_server_item.click()
    expect(globe.get_by_test_id("globe-region-selection-type")).to_contain_text(
        "全部关联"
    )

    us_dot.click()
    expect(us_dot).to_have_attribute("aria-pressed", "true")
    expect(us_diamond).to_have_attribute("aria-pressed", "false")
    expect(globe.get_by_test_id("globe-region-selection-type")).to_contain_text(
        "服务器标记"
    )
    us_diamond.click()
    expect(us_diamond).to_have_attribute("aria-pressed", "true")
    expect(us_dot).to_have_attribute("aria-pressed", "false")
    expect(globe.get_by_test_id("globe-region-selection-type")).to_contain_text(
        "外部节点标记"
    )
    assert errors == []


def test_issue26_pure_external_domain_addresses_and_last_reference(
    page: Page, frontend_url: str
):
    page.set_viewport_size({"width": 1280, "height": 900})
    hk = node(1, "HK-01", "192.0.2.1", "HK")
    relay_id_1 = "ext:relay.example@198.51.100.10"
    relay_id_2 = "ext:relay.example@198.51.100.11"
    de_id = "ext:de.example@203.0.113.50"
    segments = [
        make_segment(
            "seg-relay-1",
            1,
            "relay addr 1 port 1",
            hk,
            external_target(
                "198.51.100.10",
                20001,
                "JP",
                host="relay.example",
                external_id=relay_id_1,
            ),
        ),
        make_segment(
            "seg-relay-2",
            2,
            "relay addr 2",
            hk,
            external_target(
                "198.51.100.11",
                20002,
                "JP",
                host="relay.example",
                external_id=relay_id_2,
            ),
        ),
        make_segment(
            "seg-relay-3",
            3,
            "relay addr 1 port 2",
            hk,
            external_target(
                "198.51.100.10",
                20003,
                "JP",
                host="relay.example",
                external_id=relay_id_1,
            ),
        ),
        make_segment(
            "seg-de",
            4,
            "pure DE external",
            hk,
            external_target(
                "203.0.113.50",
                443,
                "DE",
                host="de.example",
                external_id=de_id,
            ),
        ),
    ]
    results = {
        "seg-relay-1": {"status": "ok", "latencyMs": 31},
        "seg-relay-2": {"status": "ok", "latencyMs": 32},
        "seg-relay-3": {"status": "ok", "latencyMs": 33},
        "seg-de": {"status": "ok", "latencyMs": 55},
    }

    def make_snap(active_segments, active_hints):
        snap = snapshot(
            [hk],
            active_segments,
            {s["id"]: results[s["id"]] for s in active_segments},
            revision=f"markers-26-{len(active_segments)}",
        )
        snap["externalNodes"] = active_hints
        return snap

    relay_hints = [
        {
            "id": relay_id_1,
            "host": "relay.example",
            "ip": "198.51.100.10",
            "ports": [20001, 20003],
            "countryCode": "JP",
            "countrySource": "auto",
            "countryName": "日本",
        },
        {
            "id": relay_id_2,
            "host": "relay.example",
            "ip": "198.51.100.11",
            "ports": [20002],
            "countryCode": "JP",
            "countrySource": "auto",
            "countryName": "日本",
        },
    ]
    de_hint = {
        "id": de_id,
        "host": "de.example",
        "ip": "203.0.113.50",
        "ports": [443],
        "countryCode": "DE",
        "countrySource": "auto",
        "countryName": "德国",
    }
    data = common_data(
        make_snap(segments, relay_hints + [de_hint]),
        nodes=[hk],
    )
    errors: list[str] = []
    install_api(page, data, errors=errors)
    page.goto(f"{frontend_url}/dashboard")
    globe = page.get_by_test_id("network-globe")
    expect(globe).to_be_visible(timeout=10000)
    expect(globe).to_contain_text("1 台服务器 · 1 个地区 · 2 个外部节点")
    sky = globe.get_by_role("application")

    expect(sky.locator("[data-globe-region]")).to_have_count(1)
    expect(sky.locator('[data-globe-region="HK"]')).to_be_visible()
    expect(sky.locator("[data-globe-external-marker]")).to_have_count(2)
    jp_marker = sky.locator('[data-globe-external-marker="JP"]')
    de_marker = sky.locator('[data-globe-external-marker="DE"]')
    expect(jp_marker).to_be_visible()
    expect(de_marker).to_be_visible()

    external_group = globe.get_by_test_id("globe-region-group-external")
    jp_group = external_group.locator('[data-globe-group-region="JP"]')
    de_group = external_group.locator('[data-globe-group-region="DE"]')
    expect(jp_group).to_contain_text("1 个主机")
    expect(jp_group).to_have_attribute("data-globe-external-host-count", "1")
    expect(de_group).to_contain_text("1 个主机")
    expect(de_group).to_have_attribute("data-globe-external-host-count", "1")

    jp_marker.hover()
    card = globe.get_by_test_id("globe-external-tooltip")
    expect(card).to_be_visible()
    expect(card).to_contain_text("日本")
    expect(card).to_contain_text("1 个主机")
    expect(card.get_by_test_id("globe-card-external-host")).to_have_count(1)
    expect(card.get_by_test_id("globe-card-external-host")).to_have_text(
        "relay.example"
    )
    expect(card).not_to_contain_text("de.example")
    expect(card).not_to_contain_text("在线")

    de_marker.click()
    expect(de_marker).to_have_attribute("aria-pressed", "true")
    details = globe.get_by_test_id("globe-region-details")
    expect(details).to_contain_text("德国")
    expect(details).to_contain_text("外部节点标记")
    expect(details).not_to_contain_text("在线")
    expect(details.locator("[data-globe-server]")).to_have_count(0)
    expect(details.get_by_test_id("globe-external-node")).to_contain_text(
        "de.example"
    )
    expect(details.get_by_test_id("globe-external-node")).to_contain_text("443")

    # Removing one reference keeps the host; removing the last reference removes it.
    remaining_relay = segments[:2]
    data["network/snapshot"] = make_snap(remaining_relay, relay_hints + [de_hint])
    page.evaluate("window.dispatchEvent(new Event('focus'))")
    expect(globe).to_be_visible(timeout=5000)
    expect(jp_marker).to_have_count(1)

    data["network/snapshot"] = make_snap([segments[3]], [de_hint])
    page.evaluate("window.dispatchEvent(new Event('focus'))")
    expect(jp_marker).to_have_count(0, timeout=5000)
    expect(jp_group).to_have_count(0)
    expect(de_marker).to_be_visible()
    expect(globe).to_contain_text("1 台服务器 · 1 个地区 · 1 个外部节点")

    data["network/snapshot"] = make_snap([], [])
    page.evaluate("window.dispatchEvent(new Event('focus'))")
    expect(de_marker).to_have_count(0, timeout=5000)
    expect(sky.locator("[data-globe-external-marker]")).to_have_count(0)
    expect(external_group.locator("[data-globe-group-region]")).to_have_count(0)
    expect(globe).to_contain_text("1 台服务器 · 1 个地区 · 0 个外部节点")
    assert errors == []


def test_issue26_visible_scope_and_revocation_hide_members(
    page: Page, frontend_url: str
):
    page.set_viewport_size({"width": 1280, "height": 900})
    user_node = node(1, "HK-01", "192.0.2.1", "HK")
    allowed_seg = make_segment(
        "user-allowed",
        201,
        "Allowed HK to JP",
        user_node,
        external_target(
            "198.51.100.77",
            20001,
            "JP",
            host="allowed.example",
        ),
        tunnel_id=1,
    )
    allowed_seg["userId"] = 2
    allowed_seg["userName"] = "xiaoming"
    allowed_hint = {
        "id": "ext:allowed.example@198.51.100.77",
        "host": "allowed.example",
        "ip": "198.51.100.77",
        "ports": [20001],
        "countryCode": "JP",
        "countrySource": "auto",
        "countryName": "日本",
    }
    hidden_hint = {
        "id": "ext:hidden.example@198.51.100.88",
        "host": "hidden.example",
        "ip": "198.51.100.88",
        "ports": [443],
        "countryCode": "US",
        "countrySource": "auto",
        "countryName": "美国",
    }

    def visible_snap(segments):
        snap = snapshot(
            [user_node],
            segments,
            {"user-allowed": {"status": "ok", "latencyMs": 21}},
            scope="visible",
            revision=f"markers-26-user-{len(segments)}",
        )
        # An unreferenced hint from another scope must not leak onto the map.
        snap["externalNodes"] = [allowed_hint, hidden_hint]
        return snap

    user_forward = forward_item(
        201,
        "Allowed HK to JP",
        tunnel_id=1,
        in_ip="192.0.2.1",
        in_port=31201,
        remote_addr="198.51.100.77:20001",
        user_id=2,
        user_name="xiaoming",
    )
    data = common_data(
        visible_snap([allowed_seg]),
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
    errors: list[str] = []
    install_api(page, data, errors=errors)
    page.goto(f"{frontend_url}/dashboard")
    globe = page.get_by_test_id("network-globe")
    expect(globe).to_be_visible(timeout=10000)
    expect(globe).to_contain_text("1 台服务器 · 1 个地区 · 1 个外部节点")
    expect(globe).to_contain_text("可见路径")
    sky = globe.get_by_role("application")
    expect(sky.locator('[data-globe-region="HK"]')).to_be_visible()
    expect(sky.locator('[data-globe-region="US"]')).to_have_count(0)
    jp_marker = sky.locator('[data-globe-external-marker="JP"]')
    expect(jp_marker).to_be_visible()
    expect(sky.locator('[data-globe-external-marker="US"]')).to_have_count(0)
    expect(page.locator("main")).not_to_contain_text("hidden.example")
    expect(globe.get_by_test_id("globe-region-groups")).not_to_contain_text(
        "hidden.example"
    )

    jp_marker.hover()
    card = globe.get_by_test_id("globe-external-tooltip")
    expect(card).to_contain_text("allowed.example")
    expect(card).not_to_contain_text("hidden.example")
    jp_marker.click()
    expect(globe.get_by_test_id("globe-region-selection-type")).to_contain_text(
        "外部节点标记"
    )
    expect(globe.get_by_test_id("globe-filter-chip")).to_contain_text("日本")

    # Revoking the visible rule clears its marker, group row and selection.
    data["network/snapshot"] = visible_snap([])
    page.evaluate("window.dispatchEvent(new Event('focus'))")
    expect(jp_marker).to_have_count(0, timeout=5000)
    expect(
        globe.get_by_test_id("globe-region-group-external").locator(
            '[data-globe-group-region="JP"]'
        )
    ).to_have_count(0)
    expect(globe.get_by_test_id("globe-filter-chip")).to_have_count(0)
    expect(globe).to_contain_text("1 台服务器 · 1 个地区 · 0 个外部节点")
    expect(page.locator("main")).not_to_contain_text("hidden.example")
    assert errors == []
