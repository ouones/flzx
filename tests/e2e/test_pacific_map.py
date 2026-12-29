"""Issue #25: shared Pacific-centred 2D world map skeleton on all four pages."""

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


def map_status_data():
    nodes = [
        node(1, "HK-01", "192.0.2.1", "HK"),
        node(2, "HK-02", "192.0.2.2", "HK"),
        node(3, "US-01", "203.0.113.9", "US"),
        node(4, "US-02", "203.0.113.10", "US", status=0),
        node(5, "US-03", "203.0.113.11", "US"),
        node(6, "JP-01", "198.51.100.8", "JP", status=0),
    ]

    def external(ip: str, port: int, country: str):
        return {
            **target(ip, port, node_id=None),
            "managed": False,
            "countryCode": country,
            "countrySource": "auto",
            "externalNodeId": f"ext:{ip}",
        }

    segments = [
        segment(
            "seg-hk-us",
            101,
            "HK to US",
            entry("f101-n1-p31001", 101, 1, "HK-01", "192.0.2.1", 31001),
            target("203.0.113.9", 22001, node_id=3),
            tunnel_id=1,
            tunnel_name="hk-us",
        ),
        segment(
            "seg-hk-jp-a",
            102,
            "HK to JP external",
            entry("f102-n2-p31002", 102, 2, "HK-02", "192.0.2.2", 31002),
            external("198.51.100.12", 20001, "JP"),
            tunnel_id=2,
            tunnel_name="hk-jp",
        ),
        segment(
            "seg-hk-jp-b",
            103,
            "HK to JP external second port",
            entry("f103-n2-p31003", 103, 2, "HK-02", "192.0.2.2", 31003),
            external("198.51.100.12", 20002, "JP"),
            tunnel_id=2,
            tunnel_name="hk-jp",
        ),
        segment(
            "seg-jp-de",
            104,
            "JP to DE external",
            entry("f104-n6-p22001", 104, 6, "JP-01", "198.51.100.8", 22001),
            external("203.0.113.50", 443, "DE"),
            tunnel_id=3,
            tunnel_name="jp-de",
        ),
    ]
    results = {
        "seg-hk-us": {"status": "ok", "latencyMs": 82},
        "seg-hk-jp-a": {"status": "ok", "latencyMs": 42},
        "seg-hk-jp-b": {"status": "ok", "latencyMs": 45},
        "seg-jp-de": {"status": "timeout"},
    }
    snap = snapshot(nodes, segments, results, revision="pacific-map-25")
    snap["externalNodes"] = [
        {
            "id": "ext:198.51.100.12",
            "host": "198.51.100.12",
            "ip": "198.51.100.12",
            "ports": [20001, 20002],
            "countryCode": "JP",
            "countrySource": "auto",
            "countryName": "日本",
        },
        {
            "id": "ext:203.0.113.50",
            "host": "203.0.113.50",
            "ip": "203.0.113.50",
            "ports": [443],
            "countryCode": "DE",
            "countrySource": "auto",
            "countryName": "德国",
        },
    ]
    forwards = [
        forward_item(101, "HK to US", tunnel_id=1, in_ip="192.0.2.1", in_port=31001),
        forward_item(102, "HK to JP external", tunnel_id=2, in_ip="192.0.2.2", in_port=31002),
        forward_item(103, "HK to JP external second port", tunnel_id=2, in_ip="192.0.2.2", in_port=31003),
        forward_item(104, "JP to DE external", tunnel_id=3, in_ip="198.51.100.8", in_port=22001),
    ]
    tunnels = [
        tunnel_item(1, "hk-us", 1),
        tunnel_item(2, "hk-jp", 2),
        tunnel_item(3, "jp-de", 6),
    ]
    return snap, forwards, tunnels, nodes


def contrast_ratio(page: Page, foreground: str, background: str) -> float:
    return page.evaluate(
        """([fg, bg]) => {
          const parse = (value) => {
            const probe = document.createElement('span');
            probe.style.color = value;
            probe.style.display = 'none';
            document.body.appendChild(probe);
            const rgb = getComputedStyle(probe).color.match(/[\\d.]+/g).map(Number);
            probe.remove();
            return rgb.slice(0, 3).map((v) => {
              const c = v / 255;
              return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
            });
          };
          const lum = (rgb) => 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
          const a = lum(parse(fg));
          const b = lum(parse(bg));
          return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
        }""",
        [foreground, background],
    )


def marker_status(marker: Locator) -> str:
    return marker.get_attribute("data-globe-marker-status") or ""


def test_four_pages_share_flat_pacific_map_without_globe_rotation(
    page: Page, frontend_url: str
):
    page.set_viewport_size({"width": 1280, "height": 900})
    snap, forwards, tunnels, nodes = map_status_data()
    errors: list[str] = []
    install_api(
        page,
        common_data(snap, forwards=forwards, tunnels=tunnels, nodes=nodes),
        errors=errors,
    )

    for route in ["dashboard", "node", "tunnel", "forward"]:
        page.goto(f"{frontend_url}/{route}")
        globe = page.get_by_test_id("network-globe")
        expect(globe).to_be_visible(timeout=10000)
        expect(globe.get_by_role("button", name="收起地图")).to_be_visible()
        sky = globe.get_by_role("application")
        expect(sky).to_be_visible()
        expect(sky).to_have_attribute("aria-label", "太平洋居中的世界地图")
        expect(globe).not_to_contain_text("地球")
        expect(globe.locator("canvas")).to_have_count(0)
        expect(sky).to_have_attribute("data-map-center", "160")
        expect(sky.locator('[data-map-base="world"]')).to_have_count(1)
        expect(sky.locator('[data-map-layer="land"] path').first).to_be_visible()
        assert sky.locator('[data-map-layer="land"] path').count() >= 100
        grid = sky.locator('[data-map-layer="grid"] line')
        assert grid.count() >= 6

        # East Asia is on the left and North America on the right.
        hk = sky.locator('[data-globe-region="HK"]').bounding_box()
        us = sky.locator('[data-globe-region="US"]').bounding_box()
        assert hk and us
        assert hk["x"] + hk["width"] / 2 < us["x"] + us["width"] / 2
        label_120e = sky.get_by_text("120°E", exact=True).bounding_box()
        label_180 = sky.get_by_text("180°", exact=True).bounding_box()
        label_120w = sky.get_by_text("120°W", exact=True).bounding_box()
        assert label_120e and label_180 and label_120w
        assert label_120e["x"] < label_180["x"] < label_120w["x"]

        before = {
            code: sky.locator(f'[data-globe-region="{code}"]').bounding_box()
            for code in ["HK", "US", "JP"]
        }
        globe.get_by_role("button", name="复位视角").click()
        for code, old in before.items():
            new = sky.locator(f'[data-globe-region="{code}"]').bounding_box()
            assert old and new
            assert abs(old["x"] - new["x"]) <= 1
            assert abs(old["y"] - new["y"]) <= 1

    assert errors == []


def test_map_markers_group_managed_servers_and_explain_statuses(
    page: Page, frontend_url: str
):
    page.set_viewport_size({"width": 1280, "height": 900})
    snap, forwards, tunnels, nodes = map_status_data()
    install_api(
        page,
        common_data(snap, forwards=forwards, tunnels=tunnels, nodes=nodes),
    )
    page.goto(f"{frontend_url}/dashboard")
    globe = page.get_by_test_id("network-globe")
    expect(globe).to_be_visible(timeout=10000)
    expect(globe).to_contain_text(
        "6 台服务器 · 3 个地区 · 2 个外部节点"
    )
    sky = globe.get_by_role("application")

    expect(sky.locator('[data-globe-region="HK"]')).to_have_count(1)
    expect(sky.locator('[data-globe-region="US"]')).to_have_count(1)
    expect(sky.locator('[data-globe-region="JP"]')).to_have_count(1)
    expect(sky.locator('[data-globe-region="DE"]')).to_have_count(0)
    expect(sky.locator("[data-globe-region]")).to_have_count(3)

    hk = sky.locator('[data-globe-region="HK"]')
    us = sky.locator('[data-globe-region="US"]')
    jp = sky.locator('[data-globe-region="JP"]')
    assert marker_status(hk) == "online"
    assert marker_status(us) == "partial"
    assert marker_status(jp) == "offline"
    expect(hk).to_have_attribute("aria-label", "选择地区 香港，2 台服务器，全部在线")
    expect(us).to_have_attribute("aria-label", "选择地区 美国，3 台服务器，部分离线")
    expect(jp).to_have_attribute("aria-label", "选择地区 日本，1 台服务器，全部离线")

    hk.hover()
    tooltip = globe.get_by_test_id("globe-region-tooltip")
    expect(tooltip).to_contain_text("香港")
    expect(tooltip).to_contain_text("全部在线")

    legend = globe.get_by_test_id("globe-legend")
    expect(legend).to_contain_text("服务器地区")
    expect(legend).to_contain_text("外部节点")
    expect(legend).to_contain_text("全部在线")
    expect(legend).to_contain_text("部分离线")
    expect(legend).to_contain_text("全部离线")
    expect(legend.get_by_test_id("globe-legend-online")).to_be_visible()
    expect(legend.get_by_test_id("globe-legend-partial")).to_be_visible()
    expect(legend.get_by_test_id("globe-legend-offline")).to_be_visible()

    choose = globe.get_by_role("combobox", name="选择地区或线路")
    expect(choose.locator('option[value="region:HK"]')).to_have_count(1)
    expect(choose.locator('option[value="region:DE"]')).to_have_count(0)

    hk.click()
    expect(hk).to_have_attribute("aria-pressed", "true")
    expect(globe.get_by_test_id("globe-region-details")).to_contain_text("香港")
    expect(globe.get_by_test_id("globe-region-details")).to_contain_text("2 台服务器")


def test_map_theme_readability_and_reduced_motion(
    page: Page, frontend_url: str
):
    page.set_viewport_size({"width": 1280, "height": 900})
    snap, forwards, tunnels, nodes = map_status_data()
    install_api(
        page,
        common_data(snap, forwards=forwards, tunnels=tunnels, nodes=nodes),
    )
    page.goto(f"{frontend_url}/dashboard")
    globe = page.get_by_test_id("network-globe")
    expect(globe).to_be_visible(timeout=10000)
    sky = globe.get_by_role("application")

    def colors():
        return sky.evaluate(
            """(el) => {
              const read = (node, prop) => getComputedStyle(node)[prop];
              const sea = el.querySelector('[data-map-sea]');
              const land = el.querySelector('[data-map-layer="land"] path');
              const grid = el.querySelector('[data-map-layer="grid"] line');
              const label = el.querySelector('[data-map-layer="labels"] text');
              return {
                sea: read(sea, 'fill'),
                land: read(land, 'fill'),
                grid: read(grid, 'stroke'),
                label: read(label, 'fill'),
              };
            }"""
        )

    light = colors()
    assert light["land"] != light["sea"]
    assert light["grid"] != light["sea"]
    page.get_by_role("button", name="切换到深色模式").click()
    expect(page.locator("html")).to_have_class("dark")
    dark = colors()
    assert dark["land"] != dark["sea"]
    assert dark["grid"] != dark["sea"]
    assert dark["land"] != light["land"]
    assert dark["sea"] != light["sea"]
    assert contrast_ratio(page, dark["label"], dark["sea"]) >= 3
    assert contrast_ratio(page, light["label"], light["sea"]) >= 3

    # Legend text keeps readable contrast in both themes.
    legend = globe.get_by_test_id("globe-legend")
    legend_color = legend.evaluate("(el) => getComputedStyle(el).color")
    card_bg = globe.evaluate("(el) => getComputedStyle(el).backgroundColor")
    assert contrast_ratio(page, legend_color, card_bg) >= 4.5

    # Reduced motion stops the ripple animation.
    reduced = page.context.browser.new_context(
        viewport={"width": 1280, "height": 900}, reduced_motion="reduce"
    )
    try:
        reduced_page = reduced.new_page()
        install_api(
            reduced_page,
            common_data(snap, forwards=forwards, tunnels=tunnels, nodes=nodes),
        )
        reduced_page.goto(f"{frontend_url}/dashboard")
        reduced_globe = reduced_page.get_by_test_id("network-globe")
        expect(reduced_globe).to_be_visible(timeout=10000)
        halo = reduced_globe.locator(
            '[data-globe-region="HK"] [data-globe-marker-ring]'
        ).first
        expect(halo).to_be_visible()
        assert halo.evaluate(
            "(el) => getComputedStyle(el).animationName === 'none'"
        )
    finally:
        reduced.close()


def test_collapse_defaults_are_isolated_by_account_page_and_device(
    page: Page, frontend_url: str
):
    snap = snapshot([], [])
    install_api(page, common_data(snap, nodes=[]))
    page.set_viewport_size({"width": 1280, "height": 900})
    for route in ["dashboard", "node", "tunnel", "forward"]:
        page.goto(f"{frontend_url}/{route}")
        globe = page.get_by_test_id("network-globe")
        expect(globe).to_be_visible(timeout=10000)
        expect(globe).to_have_attribute("data-globe-collapsed", "false")
        expect(globe.get_by_role("button", name="收起地图")).to_be_visible()

    page.goto(f"{frontend_url}/forward")
    globe = page.get_by_test_id("network-globe")
    expect(globe).to_be_visible(timeout=10000)
    globe.get_by_role("button", name="收起地图").click()
    expect(globe).to_have_attribute("data-globe-collapsed", "true")
    assert (
        page.evaluate(
            "localStorage.getItem('flzx:globe:collapsed:1:forward:desktop')"
        )
        == "true"
    )
    # Same page on another account, another page, and mobile are independent.
    page.evaluate("localStorage.removeItem('flzx:globe:collapsed:1:forward:desktop')")
    page.goto(f"{frontend_url}/dashboard")
    expect(page.get_by_test_id("network-globe")).to_have_attribute(
        "data-globe-collapsed", "false"
    )

    mobile = page.context.browser.new_context(
        viewport={"width": 390, "height": 844}, has_touch=True, is_mobile=True
    )
    try:
        touch_page = mobile.new_page()
        install_api(touch_page, common_data(snap, nodes=[]))
        for route, expected in [
            ("dashboard", "false"),
            ("node", "true"),
            ("tunnel", "true"),
            ("forward", "true"),
        ]:
            touch_page.goto(f"{frontend_url}/{route}")
            touch_globe = touch_page.get_by_test_id("network-globe")
            expect(touch_globe).to_be_visible(timeout=10000)
            expect(touch_globe).to_have_attribute(
                "data-globe-collapsed", expected
            )
        touch_page.goto(f"{frontend_url}/forward")
        touch_globe = touch_page.get_by_test_id("network-globe")
        touch_globe.get_by_role("button", name="展开地图").click()
        expect(touch_globe).to_have_attribute("data-globe-collapsed", "false")
        touch_page.reload()
        expect(touch_globe).to_be_visible(timeout=10000)
        expect(touch_globe).to_have_attribute("data-globe-collapsed", "false")
        assert (
            touch_page.evaluate(
                "localStorage.getItem('flzx:globe:collapsed:1:forward:mobile')"
            )
            == "false"
        )
    finally:
        mobile.close()


def test_map_remains_usable_without_locatable_nodes(
    page: Page, frontend_url: str
):
    page.set_viewport_size({"width": 1280, "height": 900})
    private_node = {
        **node(1, "PRIVATE-01", "10.0.0.8", ""),
        "countrySource": "private",
    }
    errors: list[str] = []
    install_api(
        page,
        common_data(
            snapshot([private_node], [], revision="private-only"),
            nodes=[private_node],
        ),
        errors=errors,
    )
    page.goto(f"{frontend_url}/forward")
    globe = page.get_by_test_id("network-globe")
    expect(globe).to_be_visible(timeout=10000)
    expect(globe).to_contain_text("1 台服务器 · 0 个地区 · 0 个外部节点")
    sky = globe.get_by_role("application")
    expect(sky.locator("[data-globe-region]")).to_have_count(0)
    expect(sky.locator('[data-map-base="world"]')).to_be_visible()
    expect(globe.get_by_test_id("globe-empty-state")).to_be_visible()
    expect(globe.get_by_test_id("globe-empty-state")).to_contain_text(
        "暂无可定位节点"
    )
    expect(globe.get_by_test_id("globe-unlocated")).to_be_visible()
    expect(page.locator("main")).to_contain_text("还没有转发规则")
    assert errors == []


def test_map_counts_respect_visible_permissions_on_four_pages(
    page: Page, frontend_url: str
):
    page.set_viewport_size({"width": 1280, "height": 900})
    snap, forwards, tunnels, nodes = map_status_data()
    install_api(
        page,
        common_data(snap, forwards=forwards, tunnels=tunnels, nodes=nodes),
    )
    for route in ["dashboard", "node", "tunnel", "forward"]:
        page.goto(f"{frontend_url}/{route}")
        globe = page.get_by_test_id("network-globe")
        expect(globe).to_be_visible(timeout=10000)
        expect(globe).to_contain_text(
            "6 台服务器 · 3 个地区 · 2 个外部节点"
        )

    # Normal user sees only the visible-scope snapshot.
    user_nodes = [node(1, "HK-01", "192.0.2.1", "HK")]
    user_seg = segment(
        "user-seg",
        201,
        "User HK rule",
        entry("f201-n1-p31001", 201, 1, "HK-01", "192.0.2.1", 31001),
        {
            **target("198.51.100.12", 20001, node_id=None),
            "managed": False,
            "countryCode": "JP",
            "countrySource": "auto",
            "externalNodeId": "ext:198.51.100.12",
        },
        tunnel_id=1,
        tunnel_name="allowed",
    )
    user_snap = snapshot(
        user_nodes,
        [user_seg],
        {"user-seg": {"status": "ok", "latencyMs": 31}},
        scope="visible",
        revision="visible-25",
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
            "User HK rule",
            tunnel_id=1,
            in_ip="192.0.2.1",
            in_port=31001,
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
    for route in ["dashboard", "forward"]:
        page.goto(f"{frontend_url}/{route}")
        install_api(page, data)
        page.reload()
        globe = page.get_by_test_id("network-globe")
        expect(globe).to_be_visible(timeout=10000)
        expect(globe).to_contain_text(
            "1 台服务器 · 1 个地区 · 1 个外部节点"
        )
        sky = globe.get_by_role("application")
        expect(sky.locator("[data-globe-region]")).to_have_count(1)
        expect(sky.locator('[data-globe-region="HK"]')).to_be_visible()
        expect(sky.locator('[data-globe-region="US"]')).to_have_count(0)
        expect(page.locator("main")).not_to_contain_text("HK to US")
