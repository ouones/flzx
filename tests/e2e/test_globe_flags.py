"""Issue #14: flag nodes on the globe and mobile dense-region behavior."""

from playwright.sync_api import Page, expect

from test_network_external_details import external_dot_clusters


ADMIN_SESSION = {
    "userId": 1,
    "role_id": 0,
    "name": "admin_user",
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


def target(ip: str, port: int, node_id: int):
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
    tunnel_id: int = 1,
):
    return {
        "id": seg_id,
        "forwardId": forward_id,
        "forwardName": forward_name,
        "tunnelId": tunnel_id,
        "tunnelName": f"tunnel-{tunnel_id}",
        "userId": 1,
        "userName": "admin_user",
        "strategy": "round",
        "status": 1,
        "paused": False,
        "entry": entry_data,
        "target": target_data,
        "linkState": "terminal",
        "resolvedCount": 1,
        "protocols": ["tcp", "udp"],
        "tcpSupported": True,
    }


def forward_item(
    forward_id: int,
    name: str,
    *,
    tunnel_id: int,
    in_ip: str,
    in_port: int,
    remote_addr: str,
):
    return {
        "id": forward_id,
        "userId": 1,
        "userName": "admin_user",
        "name": name,
        "tunnelId": tunnel_id,
        "tunnelName": f"tunnel-{tunnel_id}",
        "strategy": "round",
        "status": 1,
        "inx": forward_id,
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
        "inIp": f"{in_ip}:{in_port}",
        "inPort": in_port,
        "remoteAddr": remote_addr,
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


def install_api(page: Page, data: dict, errors: list[str] | None = None):
    def handle(route):
        path = route.request.url.split("/api/v1/")[1].split("?")[0]
        route.fulfill(json={"code": 0, "msg": "", "data": data.get(path, [])})

    page.route("**/api/v1/**", handle)
    if errors is not None:
        page.on("pageerror", lambda err: errors.append(str(err)))


def build_globe_data(nodes: list[dict], edges: list[tuple[int, int]]):
    segments = []
    forwards = []
    results = {}
    for index, (source_id, target_id) in enumerate(edges, start=1):
        source = nodes[source_id - 1]
        destination = nodes[target_id - 1]
        forward_id = 100 + index
        entry_id = f"f{forward_id}-n{source_id}-p{31000 + index}"
        seg_id = f"{entry_id}-t0-ip:{destination['serverIp']}:22001"
        segments.append(
            segment(
                seg_id,
                forward_id,
                f"rule-{index}",
                entry(
                    entry_id,
                    forward_id,
                    source_id,
                    source["name"],
                    source["serverIp"],
                    31000 + index,
                ),
                target(destination["serverIp"], 22001, target_id),
                tunnel_id=index,
            )
        )
        forwards.append(
            forward_item(
                forward_id,
                f"rule-{index}",
                tunnel_id=index,
                in_ip=source["serverIp"],
                in_port=31000 + index,
                remote_addr=f"{destination['serverIp']}:22001",
            )
        )
        results[seg_id] = {"status": "ok", "latencyMs": 40 + index}
    snapshot = {
        "revision": "flags-rev-1",
        "scope": "full",
        "generatedAt": 1,
        "nodes": nodes,
        "segments": segments,
        "links": [],
        "results": results,
    }
    tunnels = [
        tunnel_item(index, f"tunnel-{index}")
        for index in range(1, len(edges) + 1)
    ]
    return {
        "session/current": ADMIN_SESSION,
        "network/snapshot": snapshot,
        "forward/list": forwards,
        "tunnel/list": tunnels,
        "node/list": nodes,
        "tunnel/user/tunnel": [],
        "flow/statistics": [],
    }


def test_desktop_globe_uses_flags_hover_selection_and_region_lines(
    page: Page, frontend_url: str
):
    page.set_viewport_size({"width": 1280, "height": 900})
    nodes = [
        node(1, "HK-01", "192.0.2.1", "HK"),
        node(2, "HK-02", "192.0.2.2", "HK"),
        node(3, "JP-01", "198.51.100.8", "JP"),
        node(4, "SG-01", "203.0.113.20", "SG"),
    ]
    errors: list[str] = []
    install_api(
        page,
        build_globe_data(nodes, [(1, 3), (2, 3), (4, 3)]),
        errors=errors,
    )
    page.goto(f"{frontend_url}/forward")
    globe = page.get_by_test_id("network-globe")
    expect(globe).to_be_visible(timeout=10000)
    sky = globe.get_by_role("application")
    expect(sky).to_be_visible()

    for code in ["HK", "JP", "SG"]:
        button = sky.locator(f'[data-globe-region="{code}"]')
        expect(button).to_be_visible()
        assert button.inner_text().strip() == ""
        image = button.locator(f'img[data-globe-flag-image="{code}"]')
        expect(image).to_be_visible()
        assert image.evaluate("(el) => el.complete && el.naturalWidth > 0")
        src = image.get_attribute("src") or ""
        assert src.startswith("data:image/svg+xml") or src.endswith(".svg")

    hk = sky.locator('[data-globe-region="HK"]')
    hk.hover()
    tooltip = globe.get_by_test_id("globe-region-tooltip")
    expect(tooltip).to_be_visible()
    expect(tooltip).to_have_text("香港")
    sky_box = sky.bounding_box()
    tip_box = tooltip.bounding_box()
    assert sky_box and tip_box
    assert tip_box["x"] >= sky_box["x"] - 1
    assert tip_box["y"] >= sky_box["y"] - 1
    assert tip_box["x"] + tip_box["width"] <= sky_box["x"] + sky_box["width"] + 1
    assert tip_box["y"] + tip_box["height"] <= sky_box["y"] + sky_box["height"] + 1

    hk.click()
    expect(hk).to_have_attribute("aria-pressed", "true")
    details = globe.get_by_test_id("globe-region-details")
    expect(details).to_contain_text("香港")
    expect(details).to_contain_text("2 台服务器")
    assert hk.locator("img").evaluate(
        "(el) => getComputedStyle(el.parentElement).boxShadow !== 'none'"
    )
    region_lines = globe.get_by_test_id("globe-region-lines")
    expect(region_lines).to_be_visible()
    expect(region_lines).to_contain_text("香港")
    expect(region_lines).to_contain_text("日本")
    region_lines.locator('[data-globe-region-line="HK>JP"]').click()
    line_details = globe.get_by_test_id("globe-line-details")
    expect(line_details).to_contain_text("香港")
    expect(line_details).to_contain_text("日本")
    expect(globe.locator('[data-globe-line="HK>JP"]')).to_have_attribute(
        "aria-pressed", "true"
    )

    hk.focus()
    page.keyboard.press("Enter")
    expect(globe.get_by_test_id("globe-region-details")).to_contain_text("香港")
    sky.focus()
    page.keyboard.press("Escape")
    expect(globe.get_by_test_id("globe-filter-chip")).to_have_count(0)

    page.get_by_role("button", name="切换到深色模式").click()
    expect(page.locator("html")).to_have_class("dark")
    expect(hk.locator("img")).to_be_visible()
    hk.click()
    expect(globe.get_by_test_id("globe-region-details")).to_contain_text("香港")
    assert hk.locator("img").evaluate(
        "(el) => getComputedStyle(el.parentElement).boxShadow !== 'none'"
    )
    page.get_by_role("button", name="切换到浅色模式").click()
    expect(page.locator("html")).not_to_have_class("dark")
    assert errors == []


def test_mobile_dense_flags_avoid_overlap_keep_touch_and_line_endpoints(
    page: Page, frontend_url: str
):
    mobile = page.context.browser.new_context(
        viewport={"width": 390, "height": 844},
        has_touch=True,
        is_mobile=True,
        locale="zh-CN",
    )
    try:
        touch_page = mobile.new_page()
        errors: list[str] = []
        nodes = [
            node(1, "HK-01", "192.0.2.1", "HK"),
            node(2, "TW-01", "192.0.2.2", "TW"),
            node(3, "JP-01", "198.51.100.8", "JP"),
            node(4, "KR-01", "198.51.100.9", "KR"),
            node(5, "SG-01", "203.0.113.20", "SG"),
        ]
        install_api(
            touch_page,
            build_globe_data(nodes, [(1, 3), (2, 4), (5, 3)]),
            errors=errors,
        )
        touch_page.goto(f"{frontend_url}/forward")
        globe = touch_page.get_by_test_id("network-globe")
        expect(globe).to_be_visible(timeout=10000)
        expand = globe.get_by_role("button", name="展开地球")
        if expand.count():
            expand.click()
        sky = globe.get_by_role("application")
        expect(sky).to_be_visible(timeout=10000)
        expect(sky.locator('[data-globe-region="HK"]')).to_be_visible(timeout=10000)

        metrics = touch_page.evaluate(
            """() => {
              const globe = document.querySelector('[data-testid="network-globe"]');
              const sky = globe.querySelector('[role="application"]');
              const sb = sky.getBoundingClientRect();
              const flags = [...globe.querySelectorAll('[data-globe-region]')]
                .filter(btn => getComputedStyle(btn).visibility === 'visible')
                .map(btn => {
                  const img = btn.querySelector('img');
                  const ib = img.getBoundingClientRect();
                  const bb = btn.getBoundingClientRect();
                  return {
                    code: btn.dataset.globeRegion,
                    img: [ib.x, ib.y, ib.width, ib.height],
                    button: [bb.x, bb.y, bb.width, bb.height],
                    center: [ib.x + ib.width / 2, ib.y + ib.height / 2],
                    natural: img.naturalWidth,
                    src: img.currentSrc || img.src,
                    text: btn.innerText,
                  };
                });
              return { sky: [sb.x, sb.y, sb.width, sb.height], flags };
            }"""
        )
        flags = metrics["flags"]
        assert {flag["code"] for flag in flags} == {"HK", "TW", "JP", "KR", "SG"}
        sx, sy, sw, sh = metrics["sky"]
        for flag in flags:
            assert flag["natural"] > 0
            assert flag["src"].startswith("data:image/svg+xml") or flag["src"].endswith(
                ".svg"
            )
            assert flag["text"].strip() == ""
            ix, iy, iw, ih = flag["img"]
            bx, by, bw, bh = flag["button"]
            assert bw >= 44 and bh >= 44
            assert abs((bx + bw / 2) - flag["center"][0]) <= 1.5
            assert abs((by + bh / 2) - flag["center"][1]) <= 1.5
            assert ix >= sx - 1 and iy >= sy - 1
            assert ix + iw <= sx + sw + 1 and iy + ih <= sy + sh + 1
        for i in range(len(flags)):
            for j in range(i + 1, len(flags)):
                ax, ay, aw, ah = flags[i]["img"]
                bx, by, bw, bh = flags[j]["img"]
                overlap_x = min(ax + aw, bx + bw) - max(ax, bx)
                overlap_y = min(ay + ah, by + bh) - max(ay, by)
                assert overlap_x <= 0.5 or overlap_y <= 0.5, (
                    f"{flags[i]['code']} overlaps {flags[j]['code']}"
                )

        expected_names = {
            "HK": "香港",
            "TW": "台湾",
            "JP": "日本",
            "KR": "韩国",
            "SG": "新加坡",
        }
        for code, name in expected_names.items():
            sky.locator(f'[data-globe-region="{code}"]').tap()
            expect(globe.get_by_test_id("globe-region-details")).to_contain_text(name)
        globe.get_by_role("button", name="清除地图筛选").click()
        expect(globe.get_by_test_id("globe-filter-chip")).to_have_count(0)
        touch_page.wait_for_timeout(250)

        def endpoint_luminance():
            return touch_page.evaluate(
                """() => {
                  const globe = document.querySelector('[data-testid="network-globe"]');
                  const sky = globe.querySelector('[role="application"]');
                  const canvas = sky.querySelector('canvas');
                  const ctx = canvas.getContext('2d');
                  const rect = canvas.getBoundingClientRect();
                  const dpr = canvas.width / rect.width;
                  const out = {};
                  for (const code of ['HK', 'JP', 'TW', 'KR', 'SG']) {
                    const img = globe.querySelector(
                      `[data-globe-region="${code}"] img`
                    );
                    const r = img.getBoundingClientRect();
                    const cx = (r.x + r.width / 2 - rect.left) * dpr;
                    const cy = (r.y + r.height / 2 - rect.top) * dpr;
                    let min = 999;
                    for (let dx = -4; dx <= 4; dx += 1) {
                      for (let dy = -4; dy <= 4; dy += 1) {
                        const d = ctx.getImageData(
                          Math.round(cx + dx),
                          Math.round(cy + dy),
                          1,
                          1
                        ).data;
                        const lum = 0.299 * d[0] + 0.587 * d[1] + 0.114 * d[2];
                        if (lum < min) min = lum;
                      }
                    }
                    out[code] = min;
                  }
                  return out;
                }"""
            )

        before = endpoint_luminance()
        for code, value in before.items():
            assert value < 100, f"{code} line does not reach flag center: {value}"

        initial_centers = {
            flag["code"]: flag["center"] for flag in flags
        }
        sky_box = sky.bounding_box()
        assert sky_box
        x = sky_box["x"] + sky_box["width"] * 0.65
        y = sky_box["y"] + sky_box["height"] / 2
        touch_page.mouse.move(x, y)
        touch_page.mouse.down()
        touch_page.mouse.move(x - 30, y, steps=5)
        touch_page.mouse.up()
        touch_page.wait_for_timeout(300)
        after_centers = touch_page.evaluate(
            """() => Object.fromEntries(
              [...document.querySelectorAll('[data-testid="network-globe"] [data-globe-region]')]
                .filter(btn => getComputedStyle(btn).visibility === 'visible')
                .map(btn => {
                  const r = btn.querySelector('img').getBoundingClientRect();
                  return [btn.dataset.globeRegion, [r.x + r.width / 2, r.y + r.height / 2]];
                })
            )"""
        )
        assert any(
            abs(after_centers[code][0] - initial_centers[code][0]) > 1
            for code in initial_centers
        )
        after = endpoint_luminance()
        for code, value in after.items():
            assert value < 100, f"{code} line does not follow rotated flag: {value}"

        globe.get_by_role("button", name="复位视角").click()
        touch_page.wait_for_timeout(300)
        reset_centers = touch_page.evaluate(
            """() => Object.fromEntries(
              [...document.querySelectorAll('[data-testid="network-globe"] [data-globe-region]')]
                .filter(btn => getComputedStyle(btn).visibility === 'visible')
                .map(btn => {
                  const r = btn.querySelector('img').getBoundingClientRect();
                  return [btn.dataset.globeRegion, [r.x + r.width / 2, r.y + r.height / 2]];
                })
            )"""
        )
        for code, center in initial_centers.items():
            assert abs(reset_centers[code][0] - center[0]) <= 1.5
            assert abs(reset_centers[code][1] - center[1]) <= 1.5

        touch_page.evaluate("localStorage.setItem('flzx:theme', 'dark')")
        touch_page.reload()
        expect(touch_page.locator("html")).to_have_class("dark")
        globe = touch_page.get_by_test_id("network-globe")
        expect(globe).to_be_visible(timeout=10000)
        expand = globe.get_by_role("button", name="展开地球")
        if expand.count():
            expand.click()
        sky = globe.get_by_role("application")
        expect(sky).to_be_visible(timeout=10000)
        hk = sky.locator('[data-globe-region="HK"]')
        expect(hk).to_be_visible(timeout=10000)
        assert hk.locator("img").evaluate(
            "(el) => el.complete && el.naturalWidth > 0"
        )
        hk.tap()
        expect(globe.get_by_test_id("globe-region-details")).to_contain_text("香港")
        assert hk.locator("img").evaluate(
            "(el) => getComputedStyle(el.parentElement).boxShadow !== 'none'"
        )
        assert errors == []
    finally:
        mobile.close()


def build_external_same_region_data():
    nodes = [node(1, "HK-01", "192.0.2.1", "HK")]
    entry_data = entry("f101-n1-p31001", 101, 1, "HK-01", "192.0.2.1", 31001)
    seg_id = "f101-n1-p31001-t0-ip:198.51.100.12:22001"
    seg = segment(
        seg_id,
        101,
        "HK external rule",
        entry_data,
        {
            **target("198.51.100.12", 22001, None),
            "countryCode": "HK",
            "countrySource": "auto",
            "countryName": "香港",
            "externalNodeId": "ext:198.51.100.12",
        },
        tunnel_id=1,
    )
    snapshot = {
        "revision": "same-region-external-1",
        "scope": "full",
        "generatedAt": 1,
        "nodes": nodes,
        "segments": [seg],
        "links": [],
        "results": {seg_id: {"status": "ok", "latencyMs": 37}},
        "externalNodes": [
            {
                "id": "ext:198.51.100.12",
                "host": "198.51.100.12",
                "ip": "198.51.100.12",
                "ports": [22001],
                "countryCode": "HK",
                "countrySource": "auto",
                "countryName": "香港",
            }
        ],
    }
    return {
        "session/current": ADMIN_SESSION,
        "network/snapshot": snapshot,
        "forward/list": [
            forward_item(
                101,
                "HK external rule",
                tunnel_id=1,
                in_ip="192.0.2.1",
                in_port=31001,
                remote_addr="198.51.100.12:22001",
            )
        ],
        "tunnel/list": [tunnel_item(1, "tunnel-1", 1)],
        "node/list": nodes,
        "tunnel/user/tunnel": [],
        "flow/statistics": [],
    }


def test_same_region_globe_hides_loop_across_pages_and_keeps_rule_entries(
    page: Page, frontend_url: str
):
    page.set_viewport_size({"width": 1280, "height": 900})
    nodes = [
        node(1, "HK-01", "192.0.2.1", "HK"),
        node(2, "HK-02", "192.0.2.2", "HK"),
    ]
    errors: list[str] = []
    install_api(page, build_globe_data(nodes, [(1, 2)]), errors=errors)

    for route in ["dashboard", "node", "tunnel", "forward"]:
        page.goto(f"{frontend_url}/{route}")
        globe = page.get_by_test_id("network-globe")
        expect(globe).to_be_visible(timeout=10000)
        sky = globe.get_by_role("application")
        expect(sky).to_be_visible()
        expect(globe.locator('[data-globe-button="region"]')).to_have_count(1)
        expect(sky.locator('[data-globe-line]')).to_have_count(0)
        expect(globe.locator('[data-globe-line="HK>HK"]')).to_have_count(0)

        hk = sky.locator('[data-globe-region="HK"]')
        expect(hk).to_be_visible()
        hk.click()
        region_details = globe.get_by_test_id("globe-region-details")
        expect(region_details).to_contain_text("香港")
        region_lines = globe.get_by_test_id("globe-region-lines")
        expect(region_lines).to_contain_text("相关线路")
        region_line = region_lines.locator('[data-globe-region-line="HK>HK"]')
        expect(region_line).to_contain_text("香港")
        expect(region_line).to_contain_text("41 ms")
        region_line.click()
        line_details = globe.get_by_test_id("globe-line-details")
        expect(line_details).to_contain_text("同地区")
        expect(line_details).to_contain_text("1 条规则")
        expect(line_details).to_contain_text("rule-1")
        expect(line_details).to_contain_text("41 ms")
        expect(globe.get_by_test_id("globe-filter-chip")).to_contain_text(
            "香港 → 香港"
        )

        page.get_by_role("button", name="清除地图筛选").click()
        expect(globe.get_by_test_id("globe-filter-chip")).to_have_count(0)
        globe.get_by_role("combobox", name="选择地区或线路").select_option(
            "line:HK>HK"
        )
        line_details = globe.get_by_test_id("globe-line-details")
        expect(line_details).to_contain_text("rule-1")
        expect(line_details).to_contain_text("41 ms")
        expect(globe.get_by_test_id("globe-filter-chip")).to_contain_text(
            "香港 → 香港"
        )
        page.get_by_role("button", name="清除地图筛选").click()

    assert errors == []


def test_same_region_external_target_hides_loop_and_keeps_rule_entry(
    page: Page, frontend_url: str
):
    page.set_viewport_size({"width": 1280, "height": 900})
    errors: list[str] = []
    install_api(page, build_external_same_region_data(), errors=errors)
    page.goto(f"{frontend_url}/forward")
    globe = page.get_by_test_id("network-globe")
    expect(globe).to_be_visible(timeout=10000)
    sky = globe.get_by_role("application")
    expect(globe.locator('[data-globe-button="region"]')).to_have_count(1)
    expect(sky.locator('[data-globe-line]')).to_have_count(0)
    expect(globe.locator('[data-globe-region="HK"]')).to_be_visible()
    page.wait_for_timeout(150)
    assert external_dot_clusters(page) == []

    sky.locator('[data-globe-region="HK"]').click()
    region_details = globe.get_by_test_id("globe-region-details")
    expect(region_details).to_contain_text("香港")
    expect(region_details).to_contain_text("1 台服务器")
    expect(region_details).to_contain_text("1 个外部节点")
    external = region_details.locator(
        '[data-globe-external-node="ext:198.51.100.12"]'
    )
    expect(external).to_contain_text("198.51.100.12")
    expect(external).to_contain_text("端口 22001")
    region_line = globe.locator('[data-globe-region-line="HK>HK"]')
    expect(region_line).to_contain_text("37 ms")
    region_line.click()
    line_details = globe.get_by_test_id("globe-line-details")
    expect(line_details).to_contain_text("同地区")
    expect(line_details).to_contain_text("HK external rule")
    expect(line_details).to_contain_text("37 ms")

    page.get_by_role("button", name="清除地图筛选").click()
    globe.get_by_role("combobox", name="选择地区或线路").select_option(
        "line:HK>HK"
    )
    line_details = globe.get_by_test_id("globe-line-details")
    expect(line_details).to_contain_text("HK external rule")
    expect(line_details).to_contain_text("37 ms")
    assert errors == []


def test_same_region_and_cross_region_rule_lines_and_filters_work_together(
    page: Page, frontend_url: str
):
    page.set_viewport_size({"width": 1280, "height": 900})
    nodes = [
        node(1, "HK-01", "192.0.2.1", "HK"),
        node(2, "JP-01", "198.51.100.8", "JP"),
    ]
    errors: list[str] = []
    install_api(page, build_globe_data(nodes, [(1, 1), (1, 2)]), errors=errors)
    page.goto(f"{frontend_url}/forward")
    globe = page.get_by_test_id("network-globe")
    expect(globe).to_be_visible(timeout=10000)
    sky = globe.get_by_role("application")
    expect(globe.locator('[data-globe-button="region"]')).to_have_count(2)
    cross_line = sky.locator('[data-globe-line="HK>JP"]')
    expect(cross_line).to_be_visible()
    expect(cross_line).to_contain_text("42 ms")
    expect(sky.locator('[data-globe-line="HK>HK"]')).to_have_count(0)
    expect(sky.locator('[data-globe-line]')).to_have_count(1)

    main = page.locator("main")
    cross_line.click()
    expect(globe.get_by_test_id("globe-filter-chip")).to_contain_text(
        "香港 → 日本"
    )
    expect(globe.get_by_test_id("globe-line-details")).to_contain_text("rule-2")
    expect(globe.get_by_test_id("globe-line-details")).to_contain_text("42 ms")
    expect(main).to_contain_text("rule-2")
    expect(main).not_to_contain_text("rule-1")

    globe.get_by_role("combobox", name="选择地区或线路").select_option(
        "line:HK>HK"
    )
    expect(globe.get_by_test_id("globe-filter-chip")).to_contain_text(
        "香港 → 香港"
    )
    expect(globe.get_by_test_id("globe-line-details")).to_contain_text("rule-1")
    expect(globe.get_by_test_id("globe-line-details")).to_contain_text("41 ms")
    expect(cross_line).to_be_visible()
    expect(main).to_contain_text("rule-1")
    expect(main).not_to_contain_text("rule-2")

    page.get_by_role("button", name="清除地图筛选").click()
    expect(main).to_contain_text("rule-1")
    expect(main).to_contain_text("rule-2")
    sky.locator('[data-globe-region="HK"]').click()
    region_lines = globe.get_by_test_id("globe-region-lines")
    expect(
        region_lines.locator('[data-globe-region-line="HK>HK"]')
    ).to_be_visible()
    expect(
        region_lines.locator('[data-globe-region-line="HK>JP"]')
    ).to_be_visible()
    region_lines.locator('[data-globe-region-line="HK>HK"]').click()
    expect(globe.get_by_test_id("globe-line-details")).to_contain_text("rule-1")
    assert errors == []


def test_mobile_same_region_flag_touch_related_line_and_dropdown(
    page: Page, frontend_url: str
):
    mobile = page.context.browser.new_context(
        viewport={"width": 390, "height": 844},
        has_touch=True,
        is_mobile=True,
        locale="zh-CN",
    )
    try:
        touch_page = mobile.new_page()
        nodes = [
            node(1, "HK-01", "192.0.2.1", "HK"),
            node(2, "HK-02", "192.0.2.2", "HK"),
        ]
        errors: list[str] = []
        install_api(
            touch_page,
            build_globe_data(nodes, [(1, 2)]),
            errors=errors,
        )
        touch_page.goto(f"{frontend_url}/forward")
        globe = touch_page.get_by_test_id("network-globe")
        expect(globe).to_be_visible(timeout=10000)
        expand = globe.get_by_role("button", name="展开地球")
        if expand.count():
            expand.click()
        sky = globe.get_by_role("application")
        hk = sky.locator('[data-globe-region="HK"]')
        expect(hk).to_be_visible(timeout=10000)
        expect(sky.locator('[data-globe-line]')).to_have_count(0)
        expect(globe.locator('[data-globe-line="HK>HK"]')).to_have_count(0)

        # Tapping where the old loop used to sit must not open a line.
        box = hk.bounding_box()
        assert box
        flag_height = 28 * 0.75
        loop_radius = max(9, flag_height * 0.55)
        center_x = box["x"] + box["width"] / 2
        center_y = box["y"] + box["height"] / 2
        touch_page.touchscreen.tap(center_x, center_y - loop_radius * 2)
        expect(globe.get_by_test_id("globe-line-details")).to_have_count(0)
        chip = globe.get_by_test_id("globe-filter-chip")
        if chip.count():
            assert "→" not in chip.inner_text()
            globe.get_by_role("button", name="清除地图筛选").tap()
            expect(chip).to_have_count(0)

        hk.tap()
        region_details = globe.get_by_test_id("globe-region-details")
        expect(region_details).to_contain_text("香港")
        region_line = globe.locator('[data-globe-region-line="HK>HK"]')
        expect(region_line).to_contain_text("41 ms")
        region_line.tap()
        line_details = globe.get_by_test_id("globe-line-details")
        expect(line_details).to_contain_text("rule-1")
        expect(line_details).to_contain_text("41 ms")

        globe.get_by_role("button", name="清除地图筛选").tap()
        expect(globe.get_by_test_id("globe-filter-chip")).to_have_count(0)
        globe.get_by_role("combobox", name="选择地区或线路").select_option(
            "line:HK>HK"
        )
        expect(globe.get_by_test_id("globe-line-details")).to_contain_text("rule-1")
        expect(globe.get_by_test_id("globe-line-details")).to_contain_text("41 ms")
        assert errors == []
    finally:
        mobile.close()


def test_keyboard_same_region_region_flag_related_line_and_escape(
    page: Page, frontend_url: str
):
    page.set_viewport_size({"width": 1280, "height": 900})
    nodes = [
        node(1, "HK-01", "192.0.2.1", "HK"),
        node(2, "HK-02", "192.0.2.2", "HK"),
    ]
    errors: list[str] = []
    install_api(page, build_globe_data(nodes, [(1, 2)]), errors=errors)
    page.goto(f"{frontend_url}/forward")
    globe = page.get_by_test_id("network-globe")
    expect(globe).to_be_visible(timeout=10000)
    sky = globe.get_by_role("application")
    expect(sky.locator('[data-globe-line]')).to_have_count(0)

    hk = sky.locator('[data-globe-region="HK"]')
    hk.focus()
    page.keyboard.press("Enter")
    expect(globe.get_by_test_id("globe-region-details")).to_contain_text("香港")
    region_line = globe.locator('[data-globe-region-line="HK>HK"]')
    region_line.focus()
    page.keyboard.press("Enter")
    expect(globe.get_by_test_id("globe-line-details")).to_contain_text("rule-1")
    expect(globe.get_by_test_id("globe-line-details")).to_contain_text("41 ms")
    expect(globe.get_by_test_id("globe-filter-chip")).to_contain_text(
        "香港 → 香港"
    )
    sky.focus()
    page.keyboard.press("Escape")
    expect(globe.get_by_test_id("globe-filter-chip")).to_have_count(0)
    assert errors == []
