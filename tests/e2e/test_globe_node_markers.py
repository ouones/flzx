"""Globe flags distinguish managed servers from external nodes before selection."""

import re

from playwright.sync_api import Page, expect

from test_globe_flags import (
    ADMIN_SESSION,
    entry,
    forward_item,
    install_api,
    node,
    segment,
    target,
    tunnel_item,
)


EXPECTED_REGIONS = {
    "HK": {"server": 1, "external": 0},
    "TW": {"server": 1, "external": 1},
    "SG": {"server": 1, "external": 1},
    "KR": {"server": 1, "external": 0},
}


def external_target(ip: str, port: int, country: str, country_name: str):
    return {
        **target(ip, port, None),
        "managed": False,
        "countryCode": country,
        "countrySource": "auto",
        "countryName": country_name,
        "externalNodeId": f"ext:{ip}",
    }


def marker_scenario():
    nodes = [
        node(1, "HK-01", "192.0.2.1", "HK"),
        node(2, "SG-01", "203.0.113.20", "SG"),
        node(3, "TW-01", "192.0.2.2", "TW"),
        node(4, "KR-01", "198.51.100.9", "KR"),
    ]
    external_specs = [
        ("jp", 1, "JP", "日本", "198.51.100.12", 20001),
        ("tw", 2, "TW", "台湾", "198.51.100.13", 20002),
        ("sg", 3, "SG", "新加坡", "198.51.100.14", 20003),
    ]
    segments = []
    forwards = []
    tunnels = []
    results = {}
    external_nodes = []
    for index, (key, forward_id, country, name, ip, port) in enumerate(
        external_specs, start=1
    ):
        entry_id = f"f{forward_id}-n1-p{31000 + index}"
        seg_id = f"seg-{key}"
        segments.append(
            segment(
                seg_id,
                forward_id,
                f"HK -> {name}",
                entry(entry_id, forward_id, 1, "HK-01", "192.0.2.1", 31000 + index),
                external_target(ip, port, country, name),
                tunnel_id=forward_id,
            )
        )
        forwards.append(
            forward_item(
                forward_id,
                f"HK -> {name}",
                tunnel_id=forward_id,
                in_ip="192.0.2.1",
                in_port=31000 + index,
                remote_addr=f"{ip}:{port}",
            )
        )
        tunnels.append(tunnel_item(forward_id, f"tunnel-{forward_id}", 1))
        results[seg_id] = {"status": "ok", "latencyMs": 30 + index}
        external_nodes.append(
            {
                "id": f"ext:{ip}",
                "host": ip,
                "ip": ip,
                "ports": [port],
                "countryCode": country,
                "countrySource": "auto",
                "countryName": name,
            }
        )
    for key, target_id, ip, port in [
        ("local", 1, "192.0.2.1", 20004),
        ("managed-tw", 3, "192.0.2.2", 20005),
    ]:
        forward_id = len(forwards) + 1
        entry_port = 31000 + forward_id
        segments.append(
            segment(
                f"seg-{key}", forward_id, key,
                entry(f"f{forward_id}-n1-p{entry_port}", forward_id, 1,
                      "HK-01", "192.0.2.1", entry_port),
                target(ip, port, target_id), tunnel_id=forward_id,
            )
        )
        forwards.append(forward_item(
            forward_id, key, tunnel_id=forward_id, in_ip="192.0.2.1",
            in_port=entry_port, remote_addr=f"{ip}:{port}",
        ))
        tunnels.append(tunnel_item(forward_id, f"tunnel-{forward_id}", 1))
        results[f"seg-{key}"] = {"status": "ok", "latencyMs": 40}
    snapshot = {
        "revision": "markers-rev-1",
        "scope": "full",
        "generatedAt": 1,
        "nodes": nodes,
        "externalNodes": external_nodes,
        "segments": segments,
        "links": [],
        "results": results,
    }
    return {
        "session/current": ADMIN_SESSION,
        "network/snapshot": snapshot,
        "forward/list": forwards,
        "tunnel/list": tunnels,
        "node/list": nodes,
        "tunnel/user/tunnel": [],
        "flow/statistics": [],
    }


def parse_rgb(value: str):
    numbers = [float(part) for part in re.findall(r"[\d.]+", value)]
    assert len(numbers) >= 3, value

    return numbers[:3]


def contrast_ratio(fg, bg):
    def luminance(rgb):
        def channel(value):
            normalized = value / 255.0

            return (
                normalized / 12.92
                if normalized <= 0.03928
                else ((normalized + 0.055) / 1.055) ** 2.4
            )

        r, g, b = (channel(value) for value in rgb)

        return 0.2126 * r + 0.7152 * g + 0.0722 * b

    lighter, darker = sorted((luminance(fg), luminance(bg)), reverse=True)

    return (lighter + 0.05) / (darker + 0.05)


def assert_region_markers(button, server_count: int, external_count: int):
    expect(button).to_be_visible()
    assert button.inner_text().strip() == ""
    server_markers = button.locator('[data-globe-node-kind="server"]')
    external_markers = button.locator('[data-globe-node-kind="external"]')
    expect(server_markers).to_have_count(server_count)
    expect(external_markers).to_have_count(external_count)
    for marker in [*server_markers.all(), *external_markers.all()]:
        expect(marker).to_be_visible()
        expect(marker.locator("svg")).to_have_count(1)

    data = button.evaluate(
        """(btn) => {
          const img = btn.querySelector('img');
          const ib = img.getBoundingClientRect();
          const markers = [...btn.querySelectorAll('[data-globe-node-kind]')].map((el) => {
            const r = el.getBoundingClientRect();
            const svg = el.querySelector('svg');
            return {
              kind: el.dataset.globeNodeKind,
              x: r.x,
              y: r.y,
              w: r.width,
              h: r.height,
              bg: getComputedStyle(el).backgroundColor,
              fg: getComputedStyle(svg).color,
              shape: svg.innerHTML,
            };
          });
          return {
            img: { x: ib.x, y: ib.y, w: ib.width, h: ib.height },
            markers,
          };
        }"""
    )
    img = data["img"]
    covered = 0.0
    for marker in data["markers"]:
        assert marker["x"] >= img["x"] - 0.5
        assert marker["y"] >= img["y"] - 0.5
        assert marker["x"] + marker["w"] <= img["x"] + img["w"] + 0.5
        assert marker["y"] + marker["h"] <= img["y"] + img["h"] + 0.5
        assert contrast_ratio(
            parse_rgb(marker["fg"]), parse_rgb(marker["bg"])
        ) >= 4.5
        covered += marker["w"] * marker["h"]
    assert covered <= img["w"] * img["h"] * 0.45
    if server_count and external_count:
        shapes = {marker["kind"]: marker["shape"] for marker in data["markers"]}
        assert shapes["server"] != shapes["external"]

    return data


def test_desktop_globe_flags_distinguish_servers_and_external_nodes(
    page: Page, frontend_url: str
):
    page.set_viewport_size({"width": 1280, "height": 900})
    errors: list[str] = []
    install_api(page, marker_scenario(), errors=errors)
    page.goto(f"{frontend_url}/forward")
    globe = page.get_by_test_id("network-globe")
    expect(globe).to_be_visible(timeout=10000)
    sky = globe.get_by_role("application")
    expect(sky).to_be_visible()

    legend = globe.get_by_test_id("globe-legend")
    expect(legend).to_be_visible()
    server_legend = legend.locator('[data-globe-legend-kind="server"]')
    external_legend = legend.locator('[data-globe-legend-kind="external"]')
    expect(server_legend).to_contain_text("服务器")
    expect(external_legend).to_contain_text("外部节点")
    expect(server_legend.locator("svg")).to_have_count(1)
    expect(external_legend.locator("svg")).to_have_count(1)
    server_legend_shape = server_legend.locator("svg").evaluate(
        "(el) => el.innerHTML"
    )
    external_legend_shape = external_legend.locator("svg").evaluate(
        "(el) => el.innerHTML"
    )
    assert server_legend_shape != external_legend_shape

    for code, counts in EXPECTED_REGIONS.items():
        data = assert_region_markers(
            sky.locator(f'[data-globe-region="{code}"]'),
            counts["server"],
            counts["external"],
        )
        shapes = {marker["kind"]: marker["shape"] for marker in data["markers"]}
        if counts["server"]:
            assert shapes["server"] == server_legend_shape
        if counts["external"]:
            assert shapes["external"] == external_legend_shape

    hk_label = sky.locator('[data-globe-region="HK"]').get_attribute("aria-label") or ""
    assert "香港" in hk_label and "1 台服务器" in hk_label
    assert "外部节点" not in hk_label
    expect(sky.locator('[data-globe-region="JP"]')).to_have_count(0)
    tw_label = sky.locator('[data-globe-region="TW"]').get_attribute("aria-label") or ""
    assert "台湾" in tw_label
    assert "1 台服务器" in tw_label and "1 个外部节点" in tw_label

    sky.focus()
    page.keyboard.press("Tab")
    expect(sky.locator('[data-globe-region="HK"]')).to_be_focused()
    tw = sky.locator('[data-globe-region="TW"]')
    tw.focus()
    page.keyboard.press("Enter")
    details = globe.get_by_test_id("globe-region-details")
    expect(details).to_contain_text("台湾")
    expect(details).to_contain_text("1 台服务器")
    expect(details).to_contain_text("1 个外部节点")
    expect(tw).to_have_attribute("aria-pressed", "true")
    sky.focus()
    page.keyboard.press("Escape")
    expect(globe.get_by_test_id("globe-filter-chip")).to_have_count(0)

    expect(sky.locator('[data-globe-line="HK>HK"]')).to_have_count(0)
    sky.locator('[data-globe-region="HK"]').click()
    details.locator('[data-globe-region-line="HK>HK"]').click()
    line_details = globe.get_by_test_id("globe-line-details")
    expect(line_details).to_contain_text("同地区")
    expect(line_details).to_contain_text("192.0.2.1:20004")
    expect(line_details).to_contain_text("40 ms")

    choose = globe.get_by_role("combobox", name="选择地区或线路")
    expect(choose.locator('option[value="line:HK>TW"]')).to_have_count(1)
    choose.select_option("line:HK>TW")
    members = line_details.get_by_test_id("globe-line-member")
    expect(members).to_have_count(2)
    expect(members.filter(has_text="192.0.2.2:20005")).to_contain_text("受管服务器")
    expect(members.filter(has_text="198.51.100.13:20002")).to_contain_text("外部节点")

    page.get_by_role("button", name="切换到深色模式").click()
    expect(page.locator("html")).to_have_class("dark")
    for code, counts in EXPECTED_REGIONS.items():
        assert_region_markers(
            sky.locator(f'[data-globe-region="{code}"]'),
            counts["server"],
            counts["external"],
        )
    page.get_by_role("button", name="切换到浅色模式").click()
    expect(page.locator("html")).not_to_have_class("dark")
    assert errors == []


def flag_metrics(page: Page):
    return page.evaluate(
        """() => {
          const globe = document.querySelector('[data-testid="network-globe"]');
          const sky = globe.querySelector('[role="application"]');
          const sb = sky.getBoundingClientRect();
          const flags = [...globe.querySelectorAll('[data-globe-region]')]
            .filter((btn) => getComputedStyle(btn).visibility === 'visible')
            .map((btn) => {
              const img = btn.querySelector('img');
              const ib = img.getBoundingClientRect();
              const bb = btn.getBoundingClientRect();
              const markers = [...btn.querySelectorAll('[data-globe-node-kind]')].map((el) => {
                const r = el.getBoundingClientRect();
                const svg = el.querySelector('svg');
                return {
                  kind: el.dataset.globeNodeKind,
                  x: r.x,
                  y: r.y,
                  w: r.width,
                  h: r.height,
                  bg: getComputedStyle(el).backgroundColor,
                  fg: getComputedStyle(svg).color,
                  shape: svg.innerHTML,
                };
              });
              return {
                code: btn.dataset.globeRegion,
                aria: btn.getAttribute('aria-label'),
                img: [ib.x, ib.y, ib.width, ib.height],
                button: [bb.x, bb.y, bb.width, bb.height],
                center: [ib.x + ib.width / 2, ib.y + ib.height / 2],
                text: btn.innerText,
                markers,
              };
            });
          return { sky: [sb.x, sb.y, sb.width, sb.height], flags };
        }"""
    )


def assert_mobile_flags(metrics):
    flags = metrics["flags"]
    assert {flag["code"] for flag in flags} == set(EXPECTED_REGIONS)
    sx, sy, sw, sh = metrics["sky"]
    for flag in flags:
        counts = EXPECTED_REGIONS[flag["code"]]
        assert flag["text"].strip() == ""
        ix, iy, iw, ih = flag["img"]
        bx, by, bw, bh = flag["button"]
        assert bw >= 44 and bh >= 44
        assert abs((bx + bw / 2) - flag["center"][0]) <= 1.5
        assert abs((by + bh / 2) - flag["center"][1]) <= 1.5
        assert ix >= sx - 1 and iy >= sy - 1
        assert ix + iw <= sx + sw + 1 and iy + ih <= sy + sh + 1
        markers = flag["markers"]
        assert sum(1 for m in markers if m["kind"] == "server") == counts["server"]
        assert sum(1 for m in markers if m["kind"] == "external") == counts["external"]
        covered = 0.0
        for marker in markers:
            assert marker["x"] >= ix - 0.5
            assert marker["y"] >= iy - 0.5
            assert marker["x"] + marker["w"] <= ix + iw + 0.5
            assert marker["y"] + marker["h"] <= iy + ih + 0.5
            assert contrast_ratio(
                parse_rgb(marker["fg"]), parse_rgb(marker["bg"])
            ) >= 4.5
            covered += marker["w"] * marker["h"]
        assert covered <= iw * ih * 0.45
        if len(markers) == 2:
            a, b = markers
            overlap_x = min(a["x"] + a["w"], b["x"] + b["w"]) - max(a["x"], b["x"])
            overlap_y = min(a["y"] + a["h"], b["y"] + b["h"]) - max(a["y"], b["y"])
            assert overlap_x <= 0.5 or overlap_y <= 0.5
        if counts["server"] and not counts["external"]:
            assert "服务器" in flag["aria"] and "外部节点" not in flag["aria"]
        if counts["external"] and not counts["server"]:
            assert "外部节点" in flag["aria"] and "服务器" not in flag["aria"]
        if counts["server"] and counts["external"]:
            assert "服务器" in flag["aria"] and "外部节点" in flag["aria"]
    for i in range(len(flags)):
        for j in range(i + 1, len(flags)):
            ax, ay, aw, ah = flags[i]["img"]
            bx, by, bw, bh = flags[j]["img"]
            overlap_x = min(ax + aw, bx + bw) - max(ax, bx)
            overlap_y = min(ay + ah, by + bh) - max(ay, by)
            assert overlap_x <= 0.5 or overlap_y <= 0.5, (
                f"{flags[i]['code']} overlaps {flags[j]['code']}"
            )


def test_mobile_globe_flags_show_markers_touch_and_dark_theme(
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
        page.set_default_timeout(10000)
        errors: list[str] = []
        install_api(page, marker_scenario(), errors=errors)
        page.goto(f"{frontend_url}/forward")
        globe = page.get_by_test_id("network-globe")
        expect(globe).to_be_visible(timeout=10000)
        expand = globe.get_by_role("button", name="展开地球")
        if expand.count():
            expand.click()
        sky = globe.get_by_role("application")
        expect(sky).to_be_visible(timeout=10000)
        expect(sky.locator('[data-globe-region="HK"]')).to_be_visible(timeout=10000)

        legend = globe.get_by_test_id("globe-legend")
        expect(legend).to_be_visible()
        expect(legend).to_contain_text("服务器")
        expect(legend).to_contain_text("外部节点")
        expect(legend.locator("svg")).to_have_count(2)

        assert_mobile_flags(flag_metrics(page))

        for code, name, has_server, has_external in [
            ("HK", "香港", True, False),
            ("TW", "台湾", True, True),
        ]:
            sky.locator(f'[data-globe-region="{code}"]').tap()
            details = globe.get_by_test_id("globe-region-details")
            expect(details).to_contain_text(name)
            if has_server:
                expect(details).to_contain_text("1 台服务器")
            else:
                expect(details).not_to_contain_text("台服务器")
            if has_external:
                expect(details).to_contain_text("1 个外部节点")
            else:
                expect(details).not_to_contain_text("外部节点")
            expect(sky.locator(f'[data-globe-region="{code}"]')).to_have_attribute(
                "aria-pressed", "true"
            )
        globe.get_by_role("button", name="清除地图筛选").click()
        expect(globe.get_by_test_id("globe-filter-chip")).to_have_count(0)

        tw = sky.locator('[data-globe-region="TW"]')
        tw.focus()
        page.keyboard.press("Enter")
        details = globe.get_by_test_id("globe-region-details")
        expect(details).to_contain_text("台湾")
        expect(details).to_contain_text("1 台服务器")
        expect(details).to_contain_text("1 个外部节点")
        expect(tw).to_have_attribute("aria-pressed", "true")

        page.evaluate("localStorage.setItem('flzx:theme', 'dark')")
        page.reload()
        expect(page.locator("html")).to_have_class("dark")
        globe = page.get_by_test_id("network-globe")
        expect(globe).to_be_visible(timeout=10000)
        expand = globe.get_by_role("button", name="展开地球")
        if expand.count():
            expand.click()
        sky = globe.get_by_role("application")
        expect(sky).to_be_visible(timeout=10000)
        expect(sky.locator('[data-globe-region="TW"]')).to_be_visible(timeout=10000)
        assert_mobile_flags(flag_metrics(page))
        sky.locator('[data-globe-region="TW"]').tap()
        expect(globe.get_by_test_id("globe-region-details")).to_contain_text("台湾")
        assert errors == []
    finally:
        context.close()
