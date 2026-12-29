"""Issue #29: region/node filtering, line details and hierarchical return."""

from playwright.sync_api import Page, expect

from test_network_globe import (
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


def external_target(ip: str, port: int, country: str | None, external_id: str | None = None):
    return {
        **target(ip, port, node_id=None),
        "managed": False,
        "countryCode": country,
        "countrySource": "auto" if country else "private",
        "externalNodeId": external_id or f"ext:{ip}",
    }


def selection_data():
    nodes = [
        node(1, "HK-01", "192.0.2.1", "HK"),
        node(2, "HK-02", "192.0.2.2", "HK"),
        node(3, "JP-01", "198.51.100.8", "JP"),
        node(4, "US-01", "203.0.113.9", "US"),
        node(5, "SG-01", "203.0.113.20", "SG"),
    ]
    segments = [
        segment(
            "hk-us-managed",
            101,
            "香港到美国-受管",
            entry("f101", 101, 1, "HK-01", "192.0.2.1", 31001),
            target("203.0.113.9", 22001, node_id=4),
        ),
        segment(
            "hk-us-external",
            102,
            "香港到美国-外部",
            entry("f102", 102, 2, "HK-02", "192.0.2.2", 31002),
            external_target("198.51.100.20", 443, "US"),
        ),
        segment(
            "us-hk",
            103,
            "美国回香港",
            entry("f103", 103, 4, "US-01", "203.0.113.9", 31003),
            target("192.0.2.1", 22002, node_id=1),
        ),
        segment(
            "hk-jp",
            104,
            "香港到日本",
            entry("f104", 104, 1, "HK-01", "192.0.2.1", 31004),
            external_target("198.51.100.30", 443, "JP"),
        ),
        segment(
            "jp-us",
            105,
            "日本到美国超时",
            entry("f105", 105, 3, "JP-01", "198.51.100.8", 31005),
            target("203.0.113.9", 22003, node_id=4),
        ),
        segment(
            "jp-sg",
            106,
            "日本到新加坡过期",
            entry("f106", 106, 3, "JP-01", "198.51.100.8", 31006),
            external_target("198.51.100.40", 443, "SG"),
        ),
        segment(
            "sg-jp-paused",
            107,
            "新加坡到日本暂停",
            entry("f107", 107, 5, "SG-01", "203.0.113.20", 31007),
            target("198.51.100.8", 22004, node_id=3),
            paused=True,
        ),
        segment(
            "hk-hk-loop",
            108,
            "香港同地区",
            entry("f108", 108, 1, "HK-01", "192.0.2.1", 31008),
            target("192.0.2.2", 22005, node_id=2),
        ),
        segment(
            "hk-private",
            109,
            "香港到内网",
            entry("f109", 109, 1, "HK-01", "192.0.2.1", 31009),
            external_target("10.0.0.8", 80, None),
        ),
        segment(
            "hk-sg-shared-a",
            110,
            "香港到新加坡共享A",
            entry("f110", 110, 1, "HK-01", "192.0.2.1", 31010),
            target("203.0.113.20", 22009, node_id=5),
        ),
        segment(
            "hk-sg-shared-b",
            111,
            "香港到新加坡共享B",
            entry("f111", 111, 1, "HK-01", "192.0.2.1", 31011),
            target("203.0.113.20", 22009, node_id=5),
        ),
        segment(
            "hk-sg-independent",
            112,
            "香港到新加坡独立",
            entry("f112", 112, 2, "HK-02", "192.0.2.2", 31012),
            target("203.0.113.20", 22009, node_id=5),
        ),
    ]
    results = {
        "hk-us-managed": {"status": "ok", "latencyMs": 82},
        "hk-us-external": {"status": "timeout", "message": "连接超时"},
        "us-hk": {"status": "ok", "latencyMs": 61},
        "hk-jp": {"status": "ok", "latencyMs": 42},
        "jp-us": {"status": "timeout"},
        "jp-sg": {"status": "ok", "latencyMs": 35, "expiresAt": 1},
        "sg-jp-paused": {"status": "ok", "latencyMs": 33},
        "hk-hk-loop": {"status": "ok", "latencyMs": 12},
        "hk-private": {"status": "ok", "latencyMs": 9},
        "hk-sg-shared-a": {"status": "ok", "latencyMs": 42},
        "hk-sg-shared-b": {"status": "ok", "latencyMs": 42},
        "hk-sg-independent": {"status": "ok", "latencyMs": 42},
    }
    snap = snapshot(
        nodes,
        segments,
        results,
        links=[
            {
                "id": "port-link-hk-us",
                "fromSegmentId": "hk-us-managed",
                "toSegmentId": "hk-us-external",
            }
        ],
        revision="pacific-map-29",
    )
    snap["externalNodes"] = [
        {
            "id": "ext:198.51.100.20",
            "host": "198.51.100.20",
            "ip": "198.51.100.20",
            "ports": [443],
            "countryCode": "US",
            "countrySource": "auto",
        },
        {
            "id": "ext:198.51.100.30",
            "host": "198.51.100.30",
            "ip": "198.51.100.30",
            "ports": [443],
            "countryCode": "JP",
            "countrySource": "auto",
        },
        {
            "id": "ext:198.51.100.40",
            "host": "198.51.100.40",
            "ip": "198.51.100.40",
            "ports": [443],
            "countryCode": "SG",
            "countrySource": "auto",
        },
    ]
    forwards = [
        forward_item(101, "香港到美国-受管", in_ip="192.0.2.1", in_port=31001),
        forward_item(102, "香港到美国-外部", in_ip="192.0.2.2", in_port=31002),
        forward_item(103, "美国回香港", in_ip="203.0.113.9", in_port=31003),
        forward_item(104, "香港到日本", in_ip="192.0.2.1", in_port=31004),
        forward_item(105, "日本到美国超时", in_ip="198.51.100.8", in_port=31005),
        forward_item(106, "日本到新加坡过期", in_ip="198.51.100.8", in_port=31006),
        forward_item(107, "新加坡到日本暂停", in_ip="203.0.113.20", in_port=31007),
        forward_item(108, "香港同地区", in_ip="192.0.2.1", in_port=31008),
        forward_item(109, "香港到内网", in_ip="192.0.2.1", in_port=31009),
        forward_item(110, "香港到新加坡共享A", in_ip="192.0.2.1", in_port=31010),
        forward_item(111, "香港到新加坡共享B", in_ip="192.0.2.1", in_port=31011),
        forward_item(112, "香港到新加坡独立", in_ip="192.0.2.2", in_port=31012),
    ]
    tunnels = [
        tunnel_item(1, "tunnel-1", 1),
        tunnel_item(2, "tunnel-2", 3),
        tunnel_item(3, "tunnel-3", 4),
        tunnel_item(4, "tunnel-4", 5),
    ]
    return snap, forwards, tunnels, nodes


def install_selection_api(page: Page, errors=None, requests=None):
    snap, forwards, tunnels, nodes = selection_data()
    install_api(
        page,
        common_data(snap, forwards=forwards, tunnels=tunnels, nodes=nodes),
        requests=requests,
        errors=errors,
    )


def resolve_color(page: Page, value: str) -> str:
    return page.evaluate(
        """(value) => {
          const probe = document.createElement('span');
          probe.style.color = value;
          document.body.appendChild(probe);
          const color = getComputedStyle(probe).color;
          probe.remove();
          return color;
        }""",
        value,
    )


def route_status(page: Page, globe, key: str) -> str:
    return globe.locator(f'[data-globe-route-path="{key}"]').get_attribute(
        "data-globe-route-status"
    )


def test_issue29_filter_first_aggregation_marker_colors_and_details(
    page: Page, frontend_url: str
):
    page.set_viewport_size({"width": 1280, "height": 900})
    errors: list[str] = []
    requests: list[str] = []
    install_selection_api(page, errors=errors, requests=requests)
    page.goto(f"{frontend_url}/dashboard")
    globe = page.get_by_test_id("network-globe")
    expect(globe).to_be_visible(timeout=10000)
    sky = globe.get_by_role("application")
    success = resolve_color(page, "var(--success)")
    danger = resolve_color(page, "var(--danger)")
    warning = resolve_color(page, "var(--warning)")

    toggle = globe.get_by_test_id("globe-toggle-routes")
    toggle.click()
    expect(toggle).to_have_attribute("aria-pressed", "true")
    hk_us = sky.locator('[data-globe-route="HK>US"]')
    expect(hk_us).to_have_count(1)
    assert route_status(page, globe, "HK>US") == "mixed"
    assert hk_us.locator("[data-globe-route-path]").evaluate(
        "(el) => getComputedStyle(el).stroke"
    ) == warning
    badge = globe.locator('[data-globe-line="HK>US"]')
    expect(badge).to_have_attribute("data-globe-line-rules", "2")
    expect(badge).to_have_attribute("data-globe-line-results", "2")

    # Both group names select all related segments of that region.
    managed_group = globe.get_by_test_id("globe-region-group-managed")
    managed_group.locator('[data-globe-group-region="US"]').click()
    details = globe.get_by_test_id("globe-region-details")
    expect(details.get_by_test_id("globe-region-selection-type")).to_contain_text(
        "全部关联"
    )
    region_line = details.locator('[data-globe-region-line="HK>US"]')
    expect(region_line).to_have_attribute("data-globe-region-line-rules", "2")
    expect(region_line).to_have_attribute("data-globe-region-line-results", "2")
    expect(region_line).to_have_attribute("data-globe-region-line-status", "mixed")
    assert route_status(page, globe, "HK>US") == "mixed"

    # US managed dot shows only the managed member (green).
    us_dot = sky.locator('[data-globe-region="US"]')
    us_diamond = sky.locator('[data-globe-external-marker="US"]')
    us_dot.click()
    expect(us_dot).to_have_attribute("aria-pressed", "true")
    expect(
        globe.get_by_test_id("globe-region-selection-type")
    ).to_contain_text("服务器标记")
    expect(globe.get_by_test_id("globe-region-status")).to_be_visible()
    expect(details.locator('[data-globe-server]')).to_have_count(1)
    expect(details.get_by_test_id("globe-server-status")).to_contain_text("在线")
    expect(us_dot).to_have_attribute("data-globe-marker-dimmed", "false")
    expect(us_diamond).to_have_attribute("data-globe-marker-dimmed", "true")
    expect(
        sky.locator('[data-globe-region="SG"]')
    ).to_have_attribute("data-globe-marker-dimmed", "true")
    expect(
        sky.locator('[data-globe-external-marker="JP"]')
    ).to_have_attribute("data-globe-marker-dimmed", "true")
    assert float(us_diamond.evaluate("(el) => getComputedStyle(el).opacity")) < 1
    region_line = details.locator('[data-globe-region-line="HK>US"]')
    expect(region_line).to_have_attribute("data-globe-region-line-rules", "1")
    expect(region_line).to_have_attribute("data-globe-region-line-status", "success")
    badge = globe.locator('[data-globe-line="HK>US"]')
    expect(badge).to_have_attribute("data-globe-line-rules", "1")
    expect(badge).to_have_attribute("data-globe-line-status", "success")
    assert route_status(page, globe, "HK>US") == "success"
    assert sky.locator('[data-globe-route-path="HK>US"]').evaluate(
        "(el) => getComputedStyle(el).stroke"
    ) == success

    # US diamond shows only the external target member (red).
    us_diamond.click()
    expect(us_diamond).to_have_attribute("aria-pressed", "true")
    expect(
        globe.get_by_test_id("globe-region-selection-type")
    ).to_contain_text("外部节点标记")
    expect(us_diamond).to_have_attribute("data-globe-marker-dimmed", "false")
    expect(us_dot).to_have_attribute("data-globe-marker-dimmed", "true")
    region_line = details.locator('[data-globe-region-line="HK>US"]')
    expect(region_line).to_have_attribute("data-globe-region-line-rules", "1")
    expect(region_line).to_have_attribute("data-globe-region-line-status", "failure")
    badge = globe.locator('[data-globe-line="HK>US"]')
    expect(badge).to_have_attribute("data-globe-line-rules", "1")
    expect(badge).to_have_attribute("data-globe-line-status", "failure")
    assert route_status(page, globe, "HK>US") == "failure"
    assert sky.locator('[data-globe-route-path="HK>US"]').evaluate(
        "(el) => getComputedStyle(el).stroke"
    ) == danger

    # Hong Kong dot keeps both HK->US members (mixed orange) and full details.
    sky.locator('[data-globe-region="HK"]').click()
    expect(
        globe.get_by_test_id("globe-region-selection-type")
    ).to_contain_text("服务器标记")
    expect(details).to_contain_text("香港")
    expect(details.locator('[data-globe-server]')).to_have_count(2)
    region_line = details.locator('[data-globe-region-line="HK>US"]')
    expect(region_line).to_have_attribute("data-globe-region-line-rules", "2")
    expect(region_line).to_have_attribute("data-globe-region-line-status", "mixed")
    region_line.click()
    line_details = globe.get_by_test_id("globe-line-details")
    expect(line_details).to_contain_text("香港到美国-受管")
    expect(line_details).to_contain_text("香港到美国-外部")
    members = line_details.get_by_test_id("globe-line-member")
    expect(members).to_have_count(2)
    managed = members.filter(has_text="香港到美国-受管")
    external = members.filter(has_text="香港到美国-外部")
    expect(managed.get_by_test_id("globe-line-member-entry")).to_contain_text(
        "HK-01"
    )
    expect(managed.get_by_test_id("globe-line-member-entry")).to_contain_text(
        "192.0.2.1:31001"
    )
    expect(managed.get_by_test_id("globe-line-member-type")).to_contain_text(
        "受管服务器"
    )
    expect(managed.get_by_test_id("globe-line-member-target")).to_have_text(
        "203.0.113.9:22001"
    )
    expect(managed.get_by_test_id("globe-line-member-port")).to_contain_text(
        "22001"
    )
    expect(managed.get_by_test_id("globe-line-member-latency")).to_contain_text(
        "82 ms"
    )
    expect(managed.get_by_test_id("globe-line-member-reason")).to_contain_text(
        "探测成功"
    )
    expect(external.get_by_test_id("globe-line-member-type")).to_contain_text(
        "外部节点"
    )
    expect(external.get_by_test_id("globe-line-member-target")).to_have_text(
        "198.51.100.20:443"
    )
    expect(external.get_by_test_id("globe-line-member-reason")).to_contain_text(
        "连接超时"
    )
    expect(line_details).to_contain_text("2 个独立结果 · 2 条规则")
    assert requests.count("network/refresh") == 0
    assert errors == []


def test_issue29_selection_priority_blank_reset_back_same_region_and_search(
    page: Page, frontend_url: str
):
    page.set_viewport_size({"width": 1280, "height": 900})
    errors: list[str] = []
    install_selection_api(page, errors=errors)
    page.goto(f"{frontend_url}/forward?view=table")
    globe = page.get_by_test_id("network-globe")
    expect(globe).to_be_visible(timeout=10000)
    sky = globe.get_by_role("application")
    search = page.get_by_placeholder("搜索规则名称")
    search.fill("香港到美国")
    toggle = globe.get_by_test_id("globe-toggle-routes")
    toggle.click()
    expect(toggle).to_have_attribute("aria-pressed", "true")
    expect(sky.locator('[data-globe-route="JP>US"]')).to_have_count(1)

    # Selection wins over the all-routes switch and hides unrelated routes.
    sky.locator('[data-globe-region="HK"]').click()
    expect(toggle).to_have_attribute("aria-pressed", "true")
    expect(sky.locator('[data-globe-route="HK>US"]')).to_have_count(1)
    expect(sky.locator('[data-globe-route="JP>US"]')).to_have_count(0)
    expect(sky.locator('[data-globe-route="JP>SG"]')).to_have_count(0)
    expect(search).to_have_value("香港到美国")

    # Level-by-level return: line -> region -> default list.
    details = globe.get_by_test_id("globe-region-details")
    details.locator('[data-globe-region-line="HK>US"]').click()
    line_details = globe.get_by_test_id("globe-line-details")
    expect(line_details.get_by_test_id("globe-line-parent-filter")).to_contain_text(
        "香港"
    )
    back = line_details.get_by_test_id("globe-line-back")
    expect(back).to_contain_text("返回香港")
    back.click()
    expect(globe.get_by_test_id("globe-filter-chip")).to_contain_text("香港")
    expect(globe.get_by_test_id("globe-region-details")).to_contain_text("香港")
    expect(line_details).to_have_count(0)
    globe.get_by_test_id("globe-region-back").click()
    expect(globe.get_by_test_id("globe-filter-chip")).to_have_count(0)
    # Clearing selection by back restores the pre-selection all-routes switch.
    expect(toggle).to_have_attribute("aria-pressed", "true")
    expect(sky.locator('[data-globe-route="JP>US"]')).to_have_count(1)
    expect(search).to_have_value("香港到美国")

    # Clicking blank map returns to the default list and restores the toggle.
    sky.locator('[data-globe-region="HK"]').click()
    expect(globe.get_by_test_id("globe-filter-chip")).to_have_count(1)
    stage_box = sky.bounding_box()
    assert stage_box
    page.mouse.click(stage_box["x"] + 28, stage_box["y"] + stage_box["height"] - 28)
    expect(globe.get_by_test_id("globe-filter-chip")).to_have_count(0)
    expect(globe.get_by_test_id("globe-region-details")).to_have_count(0)
    expect(toggle).to_have_attribute("aria-pressed", "true")
    expect(sky.locator('[data-globe-route="JP>US"]')).to_have_count(1)
    expect(search).to_have_value("香港到美国")

    # Reset clears selection, closes the switch, restores the home viewport.
    sky.locator('[data-globe-region="HK"]').click()
    expect(globe.get_by_test_id("globe-filter-chip")).to_have_count(1)
    globe.get_by_role("button", name="复位视角").click()
    expect(globe.get_by_test_id("globe-filter-chip")).to_have_count(0)
    expect(toggle).to_have_attribute("aria-pressed", "false")
    expect(sky.locator("[data-globe-route]")).to_have_count(0)
    expect(sky).to_have_attribute("data-map-zoom", "1")
    expect(search).to_have_value("香港到美国")

    # Entering from all routes returns to the all-routes view.
    toggle.click()
    expect(toggle).to_have_attribute("aria-pressed", "true")
    globe.locator('[data-globe-line="HK>US"]').click()
    line_details = globe.get_by_test_id("globe-line-details")
    back = line_details.get_by_test_id("globe-line-back")
    expect(back).to_contain_text("返回全部线路")
    back.click()
    expect(globe.get_by_test_id("globe-filter-chip")).to_have_count(0)
    expect(toggle).to_have_attribute("aria-pressed", "true")
    expect(sky.locator('[data-globe-route="JP>US"]')).to_have_count(1)

    # Same-region rule has no drawn loop but is reachable from related lines
    # and the line selector, with hierarchical return intact.
    toggle.click()
    expect(sky.locator("[data-globe-route]")).to_have_count(0)
    sky.locator('[data-globe-region="HK"]').click()
    region_line = globe.locator('[data-globe-region-line="HK>HK"]')
    expect(region_line).to_contain_text("同地区")
    expect(region_line).to_contain_text("12 ms")
    expect(sky.locator('[data-globe-route="HK>HK"]')).to_have_count(0)
    region_line.click()
    line_details = globe.get_by_test_id("globe-line-details")
    expect(line_details).to_contain_text("同地区")
    expect(line_details).to_contain_text("香港同地区")
    expect(line_details.get_by_test_id("globe-line-back")).to_contain_text(
        "返回香港"
    )
    line_details.get_by_test_id("globe-line-back").click()
    expect(globe.get_by_test_id("globe-region-details")).to_contain_text("香港")
    globe.get_by_test_id("globe-region-back").click()
    expect(globe.get_by_test_id("globe-filter-chip")).to_have_count(0)
    globe.get_by_role("combobox", name="选择地区或线路").select_option(
        "line:HK>HK"
    )
    expect(globe.get_by_test_id("globe-line-details")).to_contain_text(
        "香港同地区"
    )
    expect(search).to_have_value("香港到美国")
    assert errors == []


def test_issue29_keyboard_equivalence_probe_identity_and_parent_members(
    page: Page, frontend_url: str
):
    page.set_viewport_size({"width": 1280, "height": 900})
    errors: list[str] = []
    install_selection_api(page, errors=errors)
    page.goto(f"{frontend_url}/forward")
    globe = page.get_by_test_id("network-globe")
    expect(globe).to_be_visible(timeout=10000)
    sky = globe.get_by_role("application")

    hk = sky.locator('[data-globe-region="HK"]')
    hk.focus()
    page.keyboard.press("Enter")
    expect(globe.get_by_test_id("globe-region-details")).to_contain_text("香港")
    expect(hk).to_have_attribute("aria-pressed", "true")

    related = globe.locator('[data-globe-region-line="HK>US"]')
    related.focus()
    page.keyboard.press("Enter")
    expect(globe.get_by_test_id("globe-line-details")).to_be_visible()
    back = globe.get_by_test_id("globe-line-back")
    back.focus()
    page.keyboard.press("Enter")
    expect(globe.get_by_test_id("globe-region-details")).to_contain_text("香港")
    region_back = globe.get_by_test_id("globe-region-back")
    region_back.focus()
    page.keyboard.press("Enter")
    expect(globe.get_by_test_id("globe-filter-chip")).to_have_count(0)

    hk.focus()
    page.keyboard.press("Enter")
    sky.focus()
    page.keyboard.press("Escape")
    expect(globe.get_by_test_id("globe-filter-chip")).to_have_count(0)

    # Probe identity: shared probe keeps one reading, independent equal values
    # keep both results and a count instead of averaging.
    globe.get_by_role("combobox", name="选择地区或线路").select_option(
        "line:HK>SG"
    )
    details = globe.get_by_test_id("globe-line-details")
    summary = details.get_by_test_id("globe-line-latency-summary")
    expect(summary).to_contain_text("2 条线路")
    expect(summary).to_contain_text("2 个独立结果 · 3 条规则")
    expect(summary).not_to_contain_text("42 ms")
    results = details.get_by_test_id("globe-line-result")
    expect(results).to_have_count(2)
    expect(results.nth(0)).to_have_attribute("data-globe-result-count", "2")
    expect(results.nth(0)).to_have_attribute("data-globe-group-latency", "42")
    expect(results.nth(0)).to_contain_text("42 ms")
    expect(results.nth(0)).to_contain_text("2 条规则")
    expect(results.nth(1)).to_have_attribute("data-globe-result-count", "1")
    expect(results.nth(1)).to_have_attribute("data-globe-group-latency", "42")
    expect(results.nth(1)).to_contain_text("42 ms")
    expect(results.nth(1)).to_contain_text("1 条规则")
    assert results.nth(0).get_by_text("42 ms").count() == 1
    assert results.nth(1).get_by_text("42 ms").count() == 1
    expect(details.get_by_test_id("globe-line-member")).to_have_count(3)
    expect(details.get_by_test_id("globe-line-member-rule")).to_have_count(3)

    # A line opened from a marker detail keeps only that parent's members.
    globe.get_by_role("combobox", name="选择地区或线路").select_option(
        "region:US"
    )
    sky.locator('[data-globe-region="US"]').click()
    details = globe.get_by_test_id("globe-region-details")
    details.locator('[data-globe-region-line="HK>US"]').click()
    line_details = globe.get_by_test_id("globe-line-details")
    expect(line_details).to_have_attribute("data-globe-line-visible-rules", "1")
    members = line_details.get_by_test_id("globe-line-member")
    expect(members).to_have_count(1)
    expect(line_details).to_contain_text("香港到美国-受管")
    expect(line_details).not_to_contain_text("香港到美国-外部")
    expect(line_details).not_to_contain_text("198.51.100.20")
    line_details.get_by_test_id("globe-line-back").click()
    expect(globe.get_by_test_id("globe-region-details")).to_contain_text("美国")
    expect(globe.get_by_test_id("globe-region-selection-type")).to_contain_text(
        "服务器标记"
    )
    assert errors == []
