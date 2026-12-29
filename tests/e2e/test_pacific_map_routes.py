"""Issue #27: route toggle, Pacific/Bidirectional arcs and probe status."""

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


def external_target(ip: str, port: int, country: str | None):
    return {
        **target(ip, port, node_id=None),
        "managed": False,
        "countryCode": country,
        "countrySource": "auto" if country else "private",
        "externalNodeId": f"ext:{ip}",
    }


def route_data():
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
    ]
    results = {
        "hk-us-managed": {"status": "ok", "latencyMs": 82},
        "hk-us-external": {"status": "timeout"},
        "us-hk": {"status": "ok", "latencyMs": 61},
        "hk-jp": {"status": "ok", "latencyMs": 42},
        "jp-us": {"status": "timeout"},
        "jp-sg": {"status": "ok", "latencyMs": 35, "expiresAt": 1},
        "sg-jp-paused": {"status": "ok", "latencyMs": 33},
        "hk-hk-loop": {"status": "ok", "latencyMs": 12},
        "hk-private": {"status": "ok", "latencyMs": 9},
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
        revision="pacific-map-27",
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
    ]
    tunnels = [
        tunnel_item(1, "tunnel-1", 1),
        tunnel_item(2, "tunnel-2", 3),
        tunnel_item(3, "tunnel-3", 4),
        tunnel_item(4, "tunnel-4", 5),
    ]
    return snap, forwards, tunnels, nodes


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


def route_style(page: Page, globe, key: str):
    return globe.locator(f'[data-globe-route-path="{key}"]').evaluate(
        """(el) => {
          const style = getComputedStyle(el);
          return {
            stroke: style.stroke,
            width: parseFloat(style.strokeWidth),
            dash: style.strokeDasharray,
            status: el.getAttribute('data-globe-route-status'),
          };
        }"""
    )


def test_route_toggle_defaults_refresh_and_preserves_search_and_selection(
    page: Page, frontend_url: str
):
    page.set_viewport_size({"width": 1280, "height": 900})
    snap, forwards, tunnels, nodes = route_data()
    requests: list[str] = []
    errors: list[str] = []
    install_api(
        page,
        common_data(snap, forwards=forwards, tunnels=tunnels, nodes=nodes),
        requests=requests,
        errors=errors,
    )
    page.goto(f"{frontend_url}/forward?view=table")
    globe = page.get_by_test_id("network-globe")
    expect(globe).to_be_visible(timeout=10000)
    sky = globe.get_by_role("application")
    toggle = globe.get_by_test_id("globe-toggle-routes")
    expect(toggle).to_have_attribute("aria-pressed", "false")
    expect(toggle).to_contain_text("显示全部线路")
    expect(sky.locator("[data-globe-route]")).to_have_count(0)
    expect(globe.locator('[data-globe-line="HK>US"]')).to_have_count(0)

    search = page.get_by_placeholder("搜索规则名称")
    search.fill("香港到美国")
    before_snapshot_requests = requests.count("network/snapshot")
    toggle.click()
    expect(toggle).to_have_attribute("aria-pressed", "true")
    expect(sky.locator("[data-globe-route]")).to_have_count(6)
    expect(search).to_have_value("香港到美国")
    assert "view=table" in page.url
    toggle.click()
    expect(toggle).to_have_attribute("aria-pressed", "false")
    expect(sky.locator("[data-globe-route]")).to_have_count(0)
    expect(search).to_have_value("香港到美国")

    # Existing selection entry still reveals the selected range's arcs.
    globe.get_by_role("combobox", name="选择地区或线路").select_option(
        "line:HK>US"
    )
    expect(sky.locator('[data-globe-route="HK>US"]')).to_have_count(1)
    expect(sky.locator("[data-globe-route]")).to_have_count(1)
    expect(globe.locator('[data-globe-line="HK>US"]')).to_be_visible()
    page.get_by_role("button", name="清除地图筛选").click()
    expect(sky.locator("[data-globe-route]")).to_have_count(0)

    sky.locator('[data-globe-region="HK"]').click()
    expect(sky.locator('[data-globe-route="HK>US"]')).to_have_count(1)
    expect(sky.locator('[data-globe-route="JP>SG"]')).to_have_count(0)
    page.get_by_role("button", name="清除地图筛选").click()

    # Refresh closes the switch again and drawing never triggers new probes.
    toggle.click()
    expect(sky.locator("[data-globe-route]")).to_have_count(6)
    page.reload()
    globe = page.get_by_test_id("network-globe")
    expect(globe).to_be_visible(timeout=10000)
    toggle = globe.get_by_test_id("globe-toggle-routes")
    expect(toggle).to_have_attribute("aria-pressed", "false")
    expect(globe.get_by_role("application").locator("[data-globe-route]")).to_have_count(0)
    assert "network/refresh" not in requests
    assert requests.count("network/snapshot") <= before_snapshot_requests + 2
    assert errors == []


def test_pacific_bidirectional_routes_arrows_endpoints_and_hover(
    page: Page, frontend_url: str
):
    page.set_viewport_size({"width": 1280, "height": 900})
    snap, forwards, tunnels, nodes = route_data()
    errors: list[str] = []
    install_api(
        page,
        common_data(snap, forwards=forwards, tunnels=tunnels, nodes=nodes),
        errors=errors,
    )
    page.goto(f"{frontend_url}/dashboard")
    globe = page.get_by_test_id("network-globe")
    expect(globe).to_be_visible(timeout=10000)
    sky = globe.get_by_role("application")
    globe.get_by_test_id("globe-toggle-routes").click()

    geometry = sky.evaluate(
        """(el) => {
          const svg = el.querySelector('[data-map-base="world"]');
          const rect = svg.getBoundingClientRect();
          const toClient = (p) => ({
            x: rect.left + (p.x / 1000) * rect.width,
            y: rect.top + (p.y / 480) * rect.height,
          });
          const sample = (key) => {
            const path = el.querySelector(`[data-globe-route-path="${key}"]`);
            const length = path.getTotalLength();
            const start = toClient(path.getPointAtLength(0));
            const end = toClient(path.getPointAtLength(length));
            const mid = toClient(path.getPointAtLength(length / 2));
            return { d: path.getAttribute('d'), start, end, mid };
          };
          const center = (selector) => {
            const box = el.querySelector(selector).getBoundingClientRect();
            return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
          };
          const hk = center('[data-globe-region="HK"]');
          const us = center('[data-globe-region="US"]');
          const forward = sample('HK>US');
          const reverse = sample('US>HK');
          const arrows = (key) =>
            [...el.querySelectorAll(`[data-globe-route-arrow="${key}"]`)].map(
              (arrow) => Number(arrow.getAttribute('data-globe-route-arrow-angle'))
            );
          const hit = el.querySelector('[data-globe-route-hit="HK>US"]');
          const hitLength = hit.getTotalLength();
          let hoverPoint = null;
          for (const fraction of [0.3, 0.7, 0.25, 0.75, 0.2, 0.8, 0.5, 0.4, 0.6]) {
            const client = toClient(hit.getPointAtLength(hitLength * fraction));
            const top = document.elementFromPoint(client.x, client.y);
            if (top && top.getAttribute('data-globe-route-hit') === 'HK>US') {
              hoverPoint = client;
              break;
            }
          }
          return { hk, us, forward, reverse, arrowsForward: arrows('HK>US'), arrowsReverse: arrows('US>HK'), hoverPoint };
        }"""
    )
    forward = geometry["forward"]
    reverse = geometry["reverse"]
    hk = geometry["hk"]
    us = geometry["us"]
    assert forward["d"].count("M") == 1
    assert reverse["d"].count("M") == 1
    for point, target in [
        (forward["start"], hk),
        (forward["end"], us),
        (reverse["start"], us),
        (reverse["end"], hk),
    ]:
        assert abs(point["x"] - target["x"]) <= 2
        assert abs(point["y"] - target["y"]) <= 2
    separation = (
        (forward["mid"]["x"] - reverse["mid"]["x"]) ** 2
        + (forward["mid"]["y"] - reverse["mid"]["y"]) ** 2
    ) ** 0.5
    assert separation > 8
    assert geometry["arrowsForward"]
    assert geometry["arrowsReverse"]
    assert abs(geometry["arrowsForward"][0] - geometry["arrowsReverse"][0]) > 90
    expect(globe.locator('[data-globe-line="HK>US"]')).to_be_visible()
    expect(globe.locator('[data-globe-route-path="HK>HK"]')).to_have_count(0)
    expect(globe.locator('[data-globe-route="HK>HK"]')).to_have_count(0)
    assert globe.locator('[data-globe-route="HK>US"]').count() == 1
    assert globe.locator("[data-globe-route]").count() == 6

    hover_point = geometry["hoverPoint"]
    assert hover_point, "expected a reachable point on the HK>US route"
    page.mouse.move(hover_point["x"], hover_point["y"])
    tooltip = globe.get_by_test_id("globe-route-tooltip")
    expect(tooltip).to_be_visible()
    expect(tooltip).to_contain_text("香港 → 美国")
    expect(tooltip).to_contain_text("混合")
    expect(tooltip).to_contain_text("香港到美国-受管")
    expect(tooltip).to_contain_text("香港到美国-外部")
    assert errors == []


def test_route_status_styles_legend_and_aggregation(
    page: Page, frontend_url: str
):
    page.set_viewport_size({"width": 1280, "height": 900})
    snap, forwards, tunnels, nodes = route_data()
    requests: list[str] = []
    errors: list[str] = []
    install_api(
        page,
        common_data(snap, forwards=forwards, tunnels=tunnels, nodes=nodes),
        requests=requests,
        errors=errors,
    )
    page.goto(f"{frontend_url}/dashboard")
    globe = page.get_by_test_id("network-globe")
    expect(globe).to_be_visible(timeout=10000)
    sky = globe.get_by_role("application")
    globe.get_by_test_id("globe-toggle-routes").click()

    success = resolve_color(page, "var(--success)")
    danger = resolve_color(page, "var(--danger)")
    warning = resolve_color(page, "var(--warning)")
    idle = resolve_color(page, "var(--map-route-idle)")

    mixed = route_style(page, globe, "HK>US")
    assert mixed["status"] == "mixed"
    assert mixed["stroke"] == warning
    assert mixed["dash"] == "none"
    assert route_style(page, globe, "US>HK")["status"] == "success"
    assert route_style(page, globe, "HK>JP")["stroke"] == success
    failed = route_style(page, globe, "JP>US")
    assert failed["status"] == "failure"
    assert failed["stroke"] == danger
    expired = route_style(page, globe, "JP>SG")
    assert expired["status"] == "idle"
    assert expired["stroke"] == idle
    paused = route_style(page, globe, "SG>JP")
    assert paused["status"] == "paused"
    assert paused["stroke"] == idle
    assert paused["dash"] != "none"

    legend = globe.get_by_test_id("globe-route-legend")
    for label in ["成功", "失败", "无有效结果", "暂停", "混合"]:
        expect(legend).to_contain_text(label)

    # Selected line stays thick with its status colour/status semantics.
    badge = globe.locator('[data-globe-line="HK>US"]')
    expect(badge).to_have_attribute("data-globe-line-status", "mixed")
    expect(badge).to_have_attribute("data-globe-line-rules", "2")
    badge.click()
    selected = route_style(page, globe, "HK>US")
    assert selected["stroke"] == warning
    assert selected["width"] > mixed["width"]
    assert selected["dash"] == "none"
    expect(globe.get_by_test_id("globe-line-details")).to_contain_text(
        "香港到美国-受管"
    )
    expect(globe.get_by_test_id("globe-line-details")).to_contain_text(
        "香港到美国-外部"
    )
    assert requests.count("network/refresh") == 0
    assert errors == []


def test_route_endpoints_follow_actual_managed_and_external_markers(
    page: Page, frontend_url: str
):
    page.set_viewport_size({"width": 1280, "height": 900})
    nodes = [
        node(1, "HK-01", "192.0.2.1", "HK"),
        node(2, "MO-01", "192.0.2.2", "MO"),
        node(3, "JP-01", "198.51.100.8", "JP"),
        node(4, "US-01", "203.0.113.9", "US"),
        node(5, "SG-01", "203.0.113.20", "SG"),
    ]

    def ext(ip: str, port: int, country: str):
        return {
            **target(ip, port, node_id=None),
            "managed": False,
            "countryCode": country,
            "countrySource": "auto",
            "externalNodeId": f"ext:{ip}",
        }

    segments = [
        segment(
            "hk-us-managed",
            201,
            "HK to US managed",
            entry("f201", 201, 1, "HK-01", "192.0.2.1", 31101),
            target("203.0.113.9", 22101, node_id=4),
        ),
        segment(
            "hk-us-external",
            202,
            "HK to US external",
            entry("f202", 202, 1, "HK-01", "192.0.2.1", 31102),
            ext("198.51.100.20", 443, "US"),
        ),
        segment(
            "us-hk-managed",
            203,
            "US to HK managed",
            entry("f203", 203, 4, "US-01", "203.0.113.9", 31103),
            target("192.0.2.1", 22102, node_id=1),
        ),
        segment(
            "hk-jp-external",
            204,
            "HK to JP external",
            entry("f204", 204, 1, "HK-01", "192.0.2.1", 31104),
            ext("198.51.100.30", 443, "JP"),
        ),
        segment(
            "hk-sg-managed",
            205,
            "HK to SG managed",
            entry("f205", 205, 1, "HK-01", "192.0.2.1", 31105),
            target("203.0.113.20", 22103, node_id=5),
        ),
        segment(
            "hk-sg-external",
            206,
            "HK to SG external",
            entry("f206", 206, 1, "HK-01", "192.0.2.1", 31106),
            ext("198.51.100.40", 443, "SG"),
        ),
        segment(
            "mo-us-external",
            207,
            "MO to US external",
            entry("f207", 207, 2, "MO-01", "192.0.2.2", 31107),
            ext("198.51.100.21", 443, "US"),
        ),
        segment(
            "hk-mo-managed",
            208,
            "HK to MO managed",
            entry("f208", 208, 1, "HK-01", "192.0.2.1", 31108),
            target("192.0.2.2", 22104, node_id=2),
        ),
    ]
    results = {item["id"]: {"status": "ok", "latencyMs": 20} for item in segments}
    snap = snapshot(nodes, segments, results, revision="pacific-map-27-markers")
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
            "id": "ext:198.51.100.21",
            "host": "198.51.100.21",
            "ip": "198.51.100.21",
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
        forward_item(seg["forwardId"], seg["forwardName"], in_ip="192.0.2.1", in_port=31000 + seg["forwardId"])
        for seg in segments
    ]
    tunnels = [
        tunnel_item(1, "tunnel-1", 1),
        tunnel_item(2, "tunnel-2", 2),
    ]
    errors: list[str] = []
    install_api(
        page,
        common_data(snap, forwards=forwards, tunnels=tunnels, nodes=nodes),
        errors=errors,
    )
    page.goto(f"{frontend_url}/dashboard")
    globe = page.get_by_test_id("network-globe")
    expect(globe).to_be_visible(timeout=10000)
    sky = globe.get_by_role("application")
    globe.get_by_test_id("globe-toggle-routes").click()
    expect(sky.locator('[data-globe-route="HK>US"]')).to_have_count(1)

    geometry = sky.evaluate(
        """(el) => {
          const point = (key) => {
            const wrapper = el.querySelector(`[data-map-marker-key="${key}"]`);
            if (!wrapper) return null;
            const [x, y] = wrapper
              .getAttribute('data-map-marker-point')
              .split(',')
              .map(Number);
            return { x, y };
          };
          const endpoints = (key) => {
            const path = el.querySelector(`[data-globe-route-path="${key}"]`);
            if (!path) return null;
            const length = path.getTotalLength();
            const start = path.getPointAtLength(0);
            const end = path.getPointAtLength(length);
            return {
              start: { x: start.x, y: start.y },
              end: { x: end.x, y: end.y },
            };
          };
          return {
            markers: {
              'managed:HK': point('managed:HK'),
              'managed:MO': point('managed:MO'),
              'managed:US': point('managed:US'),
              'external:US': point('external:US'),
              'managed:JP': point('managed:JP'),
              'external:JP': point('external:JP'),
              'managed:SG': point('managed:SG'),
              'external:SG': point('external:SG'),
            },
            routes: {
              'HK>US': endpoints('HK>US'),
              'US>HK': endpoints('US>HK'),
              'HK>JP': endpoints('HK>JP'),
              'HK>SG': endpoints('HK>SG'),
              'MO>US': endpoints('MO>US'),
              'HK>MO': endpoints('HK>MO'),
            },
          };
        }"""
    )
    markers = geometry["markers"]
    routes = geometry["routes"]

    for key, value in markers.items():
        assert value, f"missing marker {key}"
    assert markers["managed:HK"] != markers["managed:MO"]
    assert markers["managed:US"] != markers["external:US"]
    assert markers["managed:JP"] != markers["external:JP"]
    assert markers["managed:SG"] != markers["external:SG"]

    def assert_point(actual, expected, label):
        assert abs(actual["x"] - expected["x"]) <= 0.2, label
        assert abs(actual["y"] - expected["y"]) <= 0.2, label

    assert_point(routes["HK>US"]["start"], markers["managed:HK"], "HK>US start")
    assert_point(routes["HK>US"]["end"], markers["managed:US"], "mixed target anchor")
    assert_point(routes["US>HK"]["start"], markers["managed:US"], "US>HK start")
    assert_point(routes["US>HK"]["end"], markers["managed:HK"], "US>HK end")
    assert_point(routes["HK>JP"]["end"], markers["external:JP"], "external target anchor")
    assert_point(routes["HK>SG"]["end"], markers["managed:SG"], "SG mixed target anchor")
    assert_point(routes["MO>US"]["start"], markers["managed:MO"], "dense marker start")
    assert_point(routes["MO>US"]["end"], markers["external:US"], "pure external US anchor")
    assert_point(routes["HK>MO"]["end"], markers["managed:MO"], "dense managed target")

    # Selecting the external marker narrows the merged line to its visible
    # member and moves the route endpoint onto the external diamond.
    sky.locator(
        '[data-globe-marker-type="external"][data-globe-external-marker="US"]'
    ).click()
    switched = sky.evaluate(
        """(el) => {
          const wrapper = el.querySelector('[data-map-marker-key="external:US"]');
          const [mx, my] = wrapper
            .getAttribute('data-map-marker-point')
            .split(',')
            .map(Number);
          const path = el.querySelector('[data-globe-route-path="HK>US"]');
          const end = path.getPointAtLength(path.getTotalLength());
          return { marker: { x: mx, y: my }, end: { x: end.x, y: end.y } };
        }"""
    )
    assert_point(switched["end"], switched["marker"], "filtered external anchor")
    assert errors == []
