"""Issue #28: mobile touch zoom/pan, page scrolling and narrow-screen map UX."""

from playwright.sync_api import Browser, Locator, Page, expect

from test_network_globe import common_data, forward_item, install_api, node, snapshot


def managed_region_data():
    nodes = [
        node(1, "HK-01", "192.0.2.1", "HK"),
        node(2, "TW-01", "192.0.2.2", "TW"),
        node(3, "JP-01", "198.51.100.8", "JP"),
        node(4, "KR-01", "198.51.100.9", "KR"),
        node(5, "US-01", "203.0.113.9", "US"),
    ]
    return common_data(snapshot(nodes, [], revision="pacific-map-touch-28"), nodes=nodes)


def mobile_context(browser: Browser, width: int = 390, height: int = 844):
    return browser.new_context(
        viewport={"width": width, "height": height},
        has_touch=True,
        is_mobile=True,
        locale="zh-CN",
    )


def touch_dispatch(cdp, event_type: str, points: list[tuple[float, float]]):
    cdp.send(
        "Input.dispatchTouchEvent",
        {
            "type": event_type,
            "touchPoints": [
                {
                    "x": round(x),
                    "y": round(y),
                    "id": index,
                    "radiusX": 5,
                    "radiusY": 5,
                    "force": 1,
                }
                for index, (x, y) in enumerate(points)
            ],
        },
    )


def pinch(page: Page, cdp, center: tuple[float, float], start_gap: float, end_gap: float):
    cx, cy = center
    touch_dispatch(cdp, "touchStart", [(cx - start_gap, cy), (cx + start_gap, cy)])
    for step in range(1, 6):
        gap = start_gap + (end_gap - start_gap) * step / 5
        touch_dispatch(cdp, "touchMove", [(cx - gap, cy), (cx + gap, cy)])
        page.wait_for_timeout(16)
    touch_dispatch(cdp, "touchEnd", [])


def drag(page: Page, cdp, start: tuple[float, float], end: tuple[float, float], steps: int = 8):
    sx, sy = start
    ex, ey = end
    touch_dispatch(cdp, "touchStart", [start])
    for step in range(1, steps + 1):
        x = sx + (ex - sx) * step / steps
        y = sy + (ey - sy) * step / steps
        touch_dispatch(cdp, "touchMove", [(x, y)])
        page.wait_for_timeout(16)
    touch_dispatch(cdp, "touchEnd", [])


def center_of(box: dict) -> tuple[float, float]:
    return (box["x"] + box["width"] / 2, box["y"] + box["height"] / 2)


def center_in_stage(sky: Locator, marker: Locator) -> tuple[float, float]:
    stage = sky.bounding_box()
    box = marker.bounding_box()
    assert stage and box
    return (
        box["x"] + box["width"] / 2 - stage["x"],
        box["y"] + box["height"] / 2 - stage["y"],
    )


def test_mobile_pinch_pan_reset_keeps_markers_aligned(frontend_url: str, browser: Browser):
    context = mobile_context(browser)
    try:
        page = context.new_page()
        errors: list[str] = []
        install_api(page, managed_region_data(), errors=errors)
        page.goto(f"{frontend_url}/dashboard")
        globe = page.get_by_test_id("network-globe")
        expect(globe).to_be_visible(timeout=10000)
        expand = globe.get_by_role("button", name="展开地图")
        if expand.count():
            expand.click()
        sky = globe.get_by_role("application")
        expect(sky).to_be_visible(timeout=10000)

        hk = sky.locator('[data-globe-region="HK"]')
        us = sky.locator('[data-globe-region="US"]')
        expect(hk).to_be_visible()
        expect(us).to_be_visible()
        hk_home = center_in_stage(sky, hk)
        us_home = center_in_stage(sky, us)
        home_distance = ((hk_home[0] - us_home[0]) ** 2 + (hk_home[1] - us_home[1]) ** 2) ** 0.5

        bounds = sky.bounding_box()
        assert bounds
        cx = bounds["x"] + bounds["width"] / 2
        cy = bounds["y"] + bounds["height"] / 2
        cdp = context.new_cdp_session(page)
        pinch(page, cdp, (cx, cy), 30, 45)
        page.wait_for_timeout(120)

        hk_zoomed = center_in_stage(sky, hk)
        us_zoomed = center_in_stage(sky, us)
        zoomed_distance = (
            (hk_zoomed[0] - us_zoomed[0]) ** 2 + (hk_zoomed[1] - us_zoomed[1]) ** 2
        ) ** 0.5
        assert zoomed_distance > home_distance * 1.25
        expect(globe.get_by_test_id("globe-filter-chip")).to_have_count(0)

        # One-finger drag pans the zoomed viewport in both axes.
        drag(page, cdp, (cx, cy), (cx - 30, cy + 15))
        page.wait_for_timeout(120)
        hk_panned = center_in_stage(sky, hk)
        assert abs((hk_panned[0] - hk_zoomed[0]) - (-30)) <= 3
        assert abs((hk_panned[1] - hk_zoomed[1]) - 15) <= 3

        # Marker hit target follows the shared transformed coordinate layer.
        us_panned = center_of(us.bounding_box())
        page.touchscreen.tap(*us_panned)
        expect(us).to_have_attribute("aria-pressed", "true")
        expect(globe.get_by_test_id("globe-region-details")).to_contain_text("美国")

        globe.get_by_role("button", name="复位视角").tap()
        page.wait_for_timeout(120)
        hk_reset = center_in_stage(sky, hk)
        us_reset = center_in_stage(sky, us)
        assert abs(hk_reset[0] - hk_home[0]) <= 2
        assert abs(hk_reset[1] - hk_home[1]) <= 2
        assert abs(us_reset[0] - us_home[0]) <= 2
        assert abs(us_reset[1] - us_home[1]) <= 2
        assert errors == []
    finally:
        context.close()


def test_mobile_map_scrolls_page_and_drag_end_does_not_select(
    frontend_url: str, browser: Browser
):
    context = mobile_context(browser, 390, 640)
    try:
        page = context.new_page()
        errors: list[str] = []
        data = managed_region_data()
        data["forward/list"] = [
            forward_item(120 + index, f"Scrolling rule {index}")
            for index in range(14)
        ]
        install_api(page, data, errors=errors)
        page.goto(f"{frontend_url}/forward")
        globe = page.get_by_test_id("network-globe")
        expect(globe).to_be_visible(timeout=10000)
        globe.get_by_role("button", name="展开地图").click()
        sky = globe.get_by_role("application")
        expect(sky).to_be_visible(timeout=10000)
        page.evaluate("document.body.scrollTop = 0")
        assert page.evaluate("document.body.scrollHeight > window.innerHeight + 100")

        hk = sky.locator('[data-globe-region="HK"]')
        expect(hk).to_be_visible()
        cdp = context.new_cdp_session(page)
        start = center_of(hk.bounding_box())
        touch_dispatch(cdp, "touchStart", [start])
        for step in range(1, 7):
            touch_dispatch(cdp, "touchMove", [(start[0], start[1] - step * 22)])
            page.wait_for_timeout(16)
        touch_dispatch(cdp, "touchEnd", [])
        page.wait_for_timeout(350)
        assert page.evaluate("document.body.scrollTop") > 40
        expect(globe.get_by_test_id("globe-filter-chip")).to_have_count(0)
        expect(hk).to_have_attribute("aria-pressed", "false")

        # Zoom in, then drag and release over the marker: no accidental selection.
        page.evaluate("document.body.scrollTop = 0")
        bounds = sky.bounding_box()
        assert bounds
        cx = bounds["x"] + bounds["width"] / 2
        cy = bounds["y"] + bounds["height"] / 2
        pinch(page, cdp, (cx, cy), 30, 45)
        page.wait_for_timeout(120)
        hk_center = center_of(hk.bounding_box())
        drag(
            page,
            cdp,
            (hk_center[0] + 28, hk_center[1] - 12),
            hk_center,
        )
        page.wait_for_timeout(120)
        expect(globe.get_by_test_id("globe-filter-chip")).to_have_count(0)
        expect(hk).to_have_attribute("aria-pressed", "false")
        assert errors == []
    finally:
        context.close()


def test_mobile_narrow_map_no_overflow_list_below_and_collapse_isolated(
    frontend_url: str, browser: Browser
):
    context = mobile_context(browser, 320, 640)
    try:
        page = context.new_page()
        errors: list[str] = []
        data = managed_region_data()
        data["forward/list"] = []
        install_api(page, data, errors=errors)
        expected_collapsed = {
            "dashboard": "false",
            "node": "true",
            "tunnel": "true",
            "forward": "true",
        }
        for route, expected in expected_collapsed.items():
            page.goto(f"{frontend_url}/{route}")
            globe = page.get_by_test_id("network-globe")
            expect(globe).to_be_visible(timeout=10000)
            expect(globe).to_have_attribute("data-globe-collapsed", expected)
            if expected == "true":
                globe.get_by_role("button", name="展开地图").click()
            expect(globe).to_have_attribute("data-globe-collapsed", "false")
            sky = globe.get_by_role("application")
            expect(sky).to_be_visible()
            assert page.evaluate(
                "document.documentElement.scrollWidth <= window.innerWidth + 1"
            )
            map_box = sky.bounding_box()
            details_box = globe.get_by_test_id("globe-details").bounding_box()
            assert map_box and details_box
            assert map_box["x"] >= -1
            assert map_box["x"] + map_box["width"] <= 321
            assert details_box["y"] >= map_box["y"] + map_box["height"] - 1

        globe = page.get_by_test_id("network-globe")
        sky = globe.get_by_role("application")
        bounds = sky.bounding_box()
        assert bounds
        cx = bounds["x"] + bounds["width"] / 2
        cy = bounds["y"] + bounds["height"] / 2
        cdp = context.new_cdp_session(page)
        pinch(page, cdp, (cx, cy), 30, 45)
        drag(page, cdp, (cx, cy), (cx - 25, cy + 10))
        page.wait_for_timeout(120)
        assert page.evaluate(
            "document.documentElement.scrollWidth <= window.innerWidth + 1"
        )

        globe.get_by_role("button", name="收起地图").click()
        expect(globe).to_have_attribute("data-globe-collapsed", "true")
        expect(globe.get_by_role("application")).to_have_count(0)
        search = page.get_by_placeholder("搜索规则名称")
        expect(search).to_be_visible()
        search.fill("可操作")
        expect(search).to_have_value("可操作")
        assert (
            page.evaluate(
                "localStorage.getItem('flzx:globe:collapsed:1:forward:mobile')"
            )
            == "true"
        )

        # Desktop keeps its own default and preference.
        page.set_viewport_size({"width": 1280, "height": 900})
        page.goto(f"{frontend_url}/forward")
        globe = page.get_by_test_id("network-globe")
        expect(globe).to_be_visible(timeout=10000)
        expect(globe).to_have_attribute("data-globe-collapsed", "false")
        globe.get_by_role("button", name="收起地图").click()
        expect(globe).to_have_attribute("data-globe-collapsed", "true")
        assert (
            page.evaluate(
                "localStorage.getItem('flzx:globe:collapsed:1:forward:desktop')"
            )
            == "true"
        )
        page.set_viewport_size({"width": 320, "height": 640})
        expect(globe).to_have_attribute("data-globe-collapsed", "true")
        assert errors == []
    finally:
        context.close()


def test_mobile_adjacent_regions_zoom_pan_and_list_selection(
    frontend_url: str, browser: Browser
):
    context = mobile_context(browser)
    try:
        page = context.new_page()
        errors: list[str] = []
        install_api(page, managed_region_data(), errors=errors)
        page.goto(f"{frontend_url}/dashboard")
        globe = page.get_by_test_id("network-globe")
        expect(globe).to_be_visible(timeout=10000)
        sky = globe.get_by_role("application")
        expect(sky).to_be_visible(timeout=10000)

        # Every dense East-Asia marker exposes a 44px touch target and its own
        # centre selects that region even while adjacent hit areas overlap.
        names = {"HK": "香港", "TW": "台湾", "JP": "日本", "KR": "韩国"}
        for code, name in names.items():
            marker = sky.locator(f'[data-globe-region="{code}"]')
            box = marker.bounding_box()
            assert box and box["width"] >= 44 and box["height"] >= 44
            page.touchscreen.tap(*center_of(box))
            expect(marker).to_have_attribute("aria-pressed", "true")
            expect(globe.get_by_test_id("globe-region-details")).to_contain_text(
                name
            )

        globe.get_by_role("button", name="清除地图筛选").tap()
        expect(globe.get_by_test_id("globe-filter-chip")).to_have_count(0)

        # Pinch around East Asia, then pan: markers keep their geographic
        # centres, keep a 44px hit target and stay independently tappable.
        hk_box = sky.locator('[data-globe-region="HK"]').bounding_box()
        jp_box = sky.locator('[data-globe-region="JP"]').bounding_box()
        assert hk_box and jp_box
        pinch_center = (
            center_of(hk_box)[0],
            (center_of(hk_box)[1] + center_of(jp_box)[1]) / 2,
        )
        cdp = context.new_cdp_session(page)
        pinch(page, cdp, pinch_center, 20, 70)
        page.wait_for_timeout(120)
        assert float(sky.get_attribute("data-map-zoom") or 1) > 3

        before_pan = {
            code: center_in_stage(sky, sky.locator(f'[data-globe-region="{code}"]'))
            for code in names
        }
        bounds = sky.bounding_box()
        assert bounds
        drag(
            page,
            cdp,
            (bounds["x"] + bounds["width"] / 2, bounds["y"] + bounds["height"] / 2),
            (
                bounds["x"] + bounds["width"] / 2 - 24,
                bounds["y"] + bounds["height"] / 2 + 12,
            ),
        )
        page.wait_for_timeout(120)
        expect(globe.get_by_test_id("globe-filter-chip")).to_have_count(0)

        for code, name in names.items():
            marker = sky.locator(f'[data-globe-region="{code}"]')
            box = marker.bounding_box()
            assert box and box["width"] >= 44 and box["height"] >= 44
            moved = center_in_stage(sky, marker)
            assert abs((moved[0] - before_pan[code][0]) - (-24)) <= 3
            assert abs((moved[1] - before_pan[code][1]) - 12) <= 3
            page.touchscreen.tap(*center_of(box))
            expect(marker).to_have_attribute("aria-pressed", "true")
            expect(globe.get_by_test_id("globe-region-details")).to_contain_text(
                name
            )

        # The list below the map completes the same region selection.
        map_box = sky.bounding_box()
        details_box = globe.get_by_test_id("globe-details").bounding_box()
        assert map_box and details_box
        assert details_box["y"] >= map_box["y"] + map_box["height"] - 1
        globe.get_by_role("combobox", name="选择地区或线路").select_option(
            "region:US"
        )
        expect(globe.get_by_test_id("globe-region-details")).to_contain_text("美国")
        assert errors == []
    finally:
        context.close()
