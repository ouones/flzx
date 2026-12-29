"""Review regressions for #24/#31: map geometry, cards, keyboard, details and stale lists."""

import time

from playwright.sync_api import Page, expect

from test_map_markers_26 import dense_marker_data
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
from test_pacific_map_filtering_30 import admin_data
from test_pacific_map_selection_29 import install_selection_api


def assert_inside(inner, outer, label: str, tolerance: float = 1.5):
    assert inner, f"missing {label}"
    assert outer, f"missing outer box for {label}"
    assert inner["x"] >= outer["x"] - tolerance, f"{label} left clipped"
    assert inner["y"] >= outer["y"] - tolerance, f"{label} top clipped"
    assert (
        inner["x"] + inner["width"] <= outer["x"] + outer["width"] + tolerance
    ), f"{label} right clipped"
    assert (
        inner["y"] + inner["height"] <= outer["y"] + outer["height"] + tolerance
    ), f"{label} bottom clipped"


def scroll_card_to_bottom(page: Page, card):
    box = card.bounding_box()
    assert box
    page.mouse.move(box["x"] + box["width"] / 2, box["y"] + box["height"] / 2)
    page.mouse.wheel(0, 240)
    card.evaluate("(el) => el.scrollTo(0, el.scrollHeight)")
    page.wait_for_timeout(120)


def test_cards_clamp_to_stage_scroll_and_keep_selection(page: Page, frontend_url: str):
    page.set_viewport_size({"width": 1440, "height": 635})
    snap, nodes = dense_marker_data()
    errors: list[str] = []
    install_api(page, common_data(snap, nodes=nodes), errors=errors)
    page.goto(f"{frontend_url}/dashboard")
    globe = page.get_by_test_id("network-globe")
    expect(globe).to_be_visible(timeout=10000)
    sky = globe.get_by_role("application")
    stage_box = sky.bounding_box()
    assert stage_box

    us_dot = sky.locator('[data-globe-region="US"]')
    us_diamond = sky.locator('[data-globe-external-marker="US"]')
    us_dot.click()
    expect(globe.get_by_test_id("globe-filter-chip")).to_contain_text("美国")
    expect(us_dot).to_have_attribute("aria-pressed", "true")

    # Managed US card (3 servers): title, first and last stay visible in stage.
    us_dot.hover()
    managed_card = globe.get_by_test_id("globe-region-tooltip")
    expect(managed_card).to_be_visible()
    card_box = managed_card.bounding_box()
    assert_inside(card_box, stage_box, "managed card")
    expect(managed_card).to_contain_text("美国")
    first_server = managed_card.get_by_test_id("globe-card-server").first
    expect(first_server).to_be_visible()
    assert_inside(first_server.bounding_box(), card_box, "first managed row")
    scroll_card_to_bottom(page, managed_card)
    last_server = managed_card.get_by_test_id("globe-card-server").last
    expect(last_server).to_be_visible()
    assert_inside(last_server.bounding_box(), card_box, "last managed row")
    assert_inside(last_server.bounding_box(), stage_box, "last managed row stage")

    # Clicking and selecting text inside the card does not clear selection.
    first_server.click()
    text_box = first_server.bounding_box()
    assert text_box
    page.mouse.move(text_box["x"] + 2, text_box["y"] + text_box["height"] / 2)
    page.mouse.down()
    page.mouse.move(
        text_box["x"] + text_box["width"] - 2,
        text_box["y"] + text_box["height"] / 2,
        steps=6,
    )
    page.mouse.up()
    expect(globe.get_by_test_id("globe-filter-chip")).to_contain_text("美国")
    expect(us_dot).to_have_attribute("aria-pressed", "true")

    # External US card (20 hosts): title and first host visible immediately;
    # the last host becomes visible after a real wheel scroll inside the card.
    us_diamond.click()
    expect(us_diamond).to_have_attribute("aria-pressed", "true")
    us_diamond.hover()
    external_card = globe.get_by_test_id("globe-external-tooltip")
    expect(external_card).to_be_visible()
    ext_box = external_card.bounding_box()
    assert_inside(ext_box, stage_box, "external card")
    expect(external_card).to_contain_text("美国")
    hosts = external_card.get_by_test_id("globe-card-external-host")
    expect(hosts).to_have_count(20)
    expect(hosts.first).to_be_visible()
    assert_inside(hosts.first.bounding_box(), ext_box, "first external host")
    scroll_card_to_bottom(page, external_card)
    expect(external_card).to_be_visible()
    assert external_card.evaluate("(el) => el.scrollTop > 0")
    expect(hosts.last).to_be_visible()
    assert_inside(hosts.last.bounding_box(), ext_box, "last external host")
    assert_inside(hosts.last.bounding_box(), stage_box, "last external host stage")
    expect(us_diamond).to_have_attribute("aria-pressed", "true")
    expect(globe.get_by_test_id("globe-filter-chip")).to_contain_text("美国")
    assert errors == []


def test_reduced_motion_keeps_small_dot_without_opaque_ripple(
    page: Page, frontend_url: str, browser
):
    snap, nodes = dense_marker_data()
    install_api(page, common_data(snap, nodes=nodes))
    reduced = browser.new_context(
        viewport={"width": 1280, "height": 900}, reduced_motion="reduce"
    )
    try:
        reduced_page = reduced.new_page()
        install_api(reduced_page, common_data(snap, nodes=nodes))
        reduced_page.goto(f"{frontend_url}/dashboard")
        globe = reduced_page.get_by_test_id("network-globe")
        expect(globe).to_be_visible(timeout=10000)
        marker = globe.locator('[data-globe-region="HK"]')
        ring = marker.locator("[data-globe-marker-ring]").first
        dot = marker.locator("[data-globe-marker-dot]")
        expect(ring).to_be_attached()
        expect(dot).to_be_visible()
        ring_state = ring.evaluate(
            "(el) => ({ opacity: getComputedStyle(el).opacity, animation: getComputedStyle(el).animationName })"
        )
        assert ring_state["animation"] == "none"
        assert float(ring_state["opacity"]) == 0
        dot_box = dot.bounding_box()
        assert dot_box and dot_box["width"] <= 13 and dot_box["height"] <= 13
        ring_box = ring.bounding_box()
        marker_box = marker.bounding_box()
        assert ring_box and marker_box
        assert ring_box["width"] <= marker_box["width"] + 1
    finally:
        reduced.close()


def test_keyboard_escape_hierarchy_home_reset_and_native_controls(
    page: Page, frontend_url: str
):
    page.set_viewport_size({"width": 1280, "height": 900})
    install_selection_api(page)
    page.goto(f"{frontend_url}/dashboard")
    globe = page.get_by_test_id("network-globe")
    expect(globe).to_be_visible(timeout=10000)
    sky = globe.get_by_role("application")
    hk = sky.locator('[data-globe-region="HK"]')
    toggle = globe.get_by_test_id("globe-toggle-routes")

    hk.focus()
    page.keyboard.press("Enter")
    expect(globe.get_by_test_id("globe-filter-chip")).to_contain_text("香港")
    line_button = globe.locator('[data-globe-region-line="HK>US"]')
    line_button.focus()
    page.keyboard.press("Enter")
    expect(globe.get_by_test_id("globe-line-details")).to_be_visible()

    # Escape from a focused line returns to its parent region selection.
    badge = globe.locator('[data-globe-line="HK>US"]')
    if badge.count() == 0:
        toggle.click()
    badge.focus()
    page.keyboard.press("Escape")
    expect(globe.get_by_test_id("globe-line-details")).to_have_count(0)
    expect(globe.get_by_test_id("globe-region-details")).to_contain_text("香港")
    expect(globe.get_by_test_id("globe-filter-chip")).to_contain_text("香港")

    # Escape from the focused marker clears the selection.
    hk.focus()
    page.keyboard.press("Escape")
    expect(globe.get_by_test_id("globe-filter-chip")).to_have_count(0)

    # Home performs a complete reset from a marker (selection, routes, view).
    toggle.click()
    expect(toggle).to_have_attribute("aria-pressed", "true")
    hk.click()
    expect(globe.get_by_test_id("globe-filter-chip")).to_contain_text("香港")
    hk.focus()
    page.keyboard.press("Home")
    expect(globe.get_by_test_id("globe-filter-chip")).to_have_count(0)
    expect(toggle).to_have_attribute("aria-pressed", "false")
    expect(sky).to_have_attribute("data-map-zoom", "1")

    # 0 also resets fully from right-panel controls.
    toggle.click()
    hk.click()
    expect(globe.get_by_test_id("globe-filter-chip")).to_have_count(1)
    group_toggle = globe.get_by_test_id("globe-region-group-toggle-external")
    group_toggle.focus()
    page.keyboard.press("0")
    expect(globe.get_by_test_id("globe-filter-chip")).to_have_count(0)
    expect(toggle).to_have_attribute("aria-pressed", "false")
    expect(sky).to_have_attribute("data-map-zoom", "1")

    # Escape on the native select keeps native behavior and selection.
    hk.click()
    toggle.click()
    combobox = globe.get_by_role("combobox", name="选择地区或线路")
    combobox.focus()
    page.keyboard.press("Escape")
    expect(globe.get_by_test_id("globe-filter-chip")).to_have_count(1)
    expect(toggle).to_have_attribute("aria-pressed", "true")

    # Home in the page search input moves the caret, not the map viewport or
    # selection; Escape there also leaves map selection intact.
    page.goto(f"{frontend_url}/forward")
    globe = page.get_by_test_id("network-globe")
    expect(globe).to_be_visible(timeout=10000)
    sky = globe.get_by_role("application")
    toggle = globe.get_by_test_id("globe-toggle-routes")
    hk = sky.locator('[data-globe-region="HK"]')
    hk.click()
    toggle.click()
    search = page.get_by_placeholder("搜索规则名称")
    search.fill("abc")
    search.focus()
    page.keyboard.press("Home")
    expect(globe.get_by_test_id("globe-filter-chip")).to_have_count(1)
    expect(toggle).to_have_attribute("aria-pressed", "true")
    page.keyboard.press("Escape")
    expect(globe.get_by_test_id("globe-filter-chip")).to_have_count(1)


def test_details_marker_filter_external_ip_and_badges(page: Page, frontend_url: str):
    page.set_viewport_size({"width": 1280, "height": 900})
    errors: list[str] = []
    install_api(page, admin_data(), errors=errors)
    page.goto(f"{frontend_url}/dashboard")
    globe = page.get_by_test_id("network-globe")
    expect(globe).to_be_visible(timeout=10000)
    sky = globe.get_by_role("application")
    details = globe.get_by_test_id("globe-region-details")

    us_dot = sky.locator('[data-globe-region="US"]')
    us_diamond = sky.locator('[data-globe-external-marker="US"]')
    us_dot.click()
    expect(details.locator("[data-globe-server]")).to_have_count(1)
    expect(details.get_by_test_id("globe-external-node")).to_have_count(0)
    expect(globe.get_by_test_id("globe-region-group-managed")).to_contain_text("美国")
    expect(globe.get_by_test_id("globe-region-group-external")).to_contain_text("美国")

    us_diamond.click()
    expect(details.locator("[data-globe-server]")).to_have_count(0)
    external_nodes = details.get_by_test_id("globe-external-node")
    expect(external_nodes).to_have_count(2)
    detail_text = details.inner_text()
    assert "us-external.example" in detail_text
    assert "198.51.100.20" in detail_text
    assert "jp-us-external.example" in detail_text
    assert "198.51.100.33" in detail_text
    expect(globe.get_by_test_id("globe-region-group-managed")).to_contain_text("美国")
    expect(globe.get_by_test_id("globe-region-group-external")).to_contain_text("美国")

    us_diamond.hover()
    card = globe.get_by_test_id("globe-external-tooltip")
    expect(card).to_be_visible()
    expect(card).to_contain_text("us-external.example")
    expect(card).to_contain_text("198.51.100.20")
    expect(
        card.get_by_test_id("globe-card-external-ip").filter(
            has_text="198.51.100.20"
        )
    ).to_have_count(1)

    globe.get_by_role("button", name="清除地图筛选").click()
    toggle = globe.get_by_test_id("globe-toggle-routes")
    toggle.click()
    badge = globe.locator('[data-globe-line="HK>US"]')
    expect(badge).to_have_attribute("data-globe-line-rules", "2")
    expect(badge).to_have_attribute("data-globe-line-results", "2")
    expect(badge).to_have_attribute("data-globe-line-status", "mixed")
    expect(badge).to_contain_text("2 个结果")
    expect(badge).to_contain_text("2 条规则")
    expect(badge).not_to_contain_text("条线路")
    assert errors == []


def dense_route_data():
    nodes = [
        node(1, "HK-01", "192.0.2.1", "HK"),
        node(2, "TW-01", "192.0.2.2", "TW"),
        node(3, "JP-01", "198.51.100.8", "JP"),
        node(4, "KR-01", "198.51.100.9", "KR"),
        node(5, "MO-01", "198.51.100.10", "MO"),
        node(6, "US-01", "203.0.113.9", "US"),
    ]
    segments = []
    results = {}
    forwards = []
    forward_id = 500
    pairs = []
    for source in nodes[:5]:
        for target_node in [nodes[5]]:
            pairs.append((source, target_node))
    for source in nodes[:5]:
        for target_node in nodes[:5]:
            if source["id"] != target_node["id"]:
                pairs.append((source, target_node))

    for index, (source, target_node) in enumerate(pairs):
        forward_id += 1
        port = 33000 + index
        entry_id = f"f{forward_id}-n{source['id']}-p{port}"
        seg_id = f"dense-{forward_id}"
        segments.append(
            segment(
                seg_id,
                forward_id,
                f"dense rule {forward_id}",
                entry(
                    entry_id,
                    forward_id,
                    source["id"],
                    source["name"],
                    source["serverIp"],
                    port,
                ),
                target(target_node["serverIp"], 443, node_id=target_node["id"]),
            )
        )
        results[seg_id] = {"status": "ok", "latencyMs": 30 + index}
        forwards.append(
            forward_item(
                forward_id,
                f"dense rule {forward_id}",
                in_ip=source["serverIp"],
                in_port=port,
                remote_addr=f"{target_node['serverIp']}:443",
            )
        )
    snap = snapshot(nodes, segments, results, revision="dense-badges")
    return common_data(snap, forwards=forwards, nodes=nodes)


def test_dense_route_badges_do_not_overlap_and_keep_selection_entry(
    page: Page, frontend_url: str
):
    page.set_viewport_size({"width": 1280, "height": 900})
    errors: list[str] = []
    install_api(page, dense_route_data(), errors=errors)
    page.goto(f"{frontend_url}/dashboard")
    globe = page.get_by_test_id("network-globe")
    expect(globe).to_be_visible(timeout=10000)
    toggle = globe.get_by_test_id("globe-toggle-routes")
    toggle.click()
    expect(toggle).to_have_attribute("aria-pressed", "true")
    badges = globe.locator("[data-globe-line]")
    count = badges.count()
    assert count >= 10
    expect(badges.first).to_be_visible()
    page.wait_for_timeout(250)
    stage_box = globe.get_by_role("application").bounding_box()
    assert stage_box
    boxes = []
    for index in range(count):
        badge = badges.nth(index)
        box = badge.bounding_box()
        assert box
        assert box["x"] >= stage_box["x"] - 1
        assert box["x"] + box["width"] <= stage_box["x"] + stage_box["width"] + 1
        assert box["y"] >= stage_box["y"] - 1
        assert box["y"] + box["height"] <= stage_box["y"] + stage_box["height"] + 1
        boxes.append((badge.get_attribute("data-globe-line"), box))
    for i in range(len(boxes)):
        for j in range(i + 1, len(boxes)):
            a = boxes[i][1]
            b = boxes[j][1]
            overlap_x = min(a["x"] + a["width"], b["x"] + b["width"]) - max(
                a["x"], b["x"]
            )
            overlap_y = min(a["y"] + a["height"], b["y"] + b["height"]) - max(
                a["y"], b["y"]
            )
            assert not (overlap_x > 0.5 and overlap_y > 0.5), (
                f"{boxes[i][0]} overlaps {boxes[j][0]}"
            )

    # Equivalent route selection entries remain available and functional.
    selector = globe.get_by_role("combobox", name="选择地区或线路")
    option_values = selector.locator("option").evaluate_all(
        "(els) => els.map(el => el.value)"
    )
    for key, _ in boxes:
        assert f"line:{key}" in option_values
    first_key = boxes[0][0]
    badges.first.focus()
    page.keyboard.press("Enter")
    details = globe.get_by_test_id("globe-line-details")
    expect(details).to_be_visible()
    expect(details).to_contain_text("条规则")
    assert first_key
    assert errors == []


def test_stale_forward_list_request_does_not_read_extra_snapshot(
    page: Page, frontend_url: str
):
    page.set_viewport_size({"width": 1280, "height": 900})
    nodes = [
        node(1, "HK-01", "192.0.2.1", "HK"),
        node(2, "JP-01", "198.51.100.8", "JP"),
    ]
    old_forward = forward_item(
        401,
        "Old rule",
        in_ip="192.0.2.1",
        in_port=31001,
        remote_addr="198.51.100.8:22001",
    )
    new_forward = {**old_forward, "name": "New rule"}
    data = common_data(
        snapshot(nodes, [], revision="review-stale-list"),
        forwards=[old_forward],
        tunnels=[tunnel_item(1, "tunnel-1", 1)],
        nodes=nodes,
    )
    requests: list[str] = []
    held: list = []
    hold_next = {"forward/list": False}

    def handle(route):
        path = route.request.url.split("/api/v1/")[1].split("?")[0]
        requests.append(path)
        if path == "forward/list" and hold_next["forward/list"]:
            hold_next["forward/list"] = False
            held.append(route)
            return
        if path == "forward/update":
            data["forward/list"] = [new_forward]
            route.fulfill(json={"code": 0, "msg": "", "data": {}})
            return
        route.fulfill(json={"code": 0, "msg": "", "data": data.get(path, [])})

    page.route("**/api/v1/**", handle)
    page.goto(f"{frontend_url}/forward")
    main = page.locator("main")
    expect(main.get_by_test_id("network-globe")).to_be_visible(timeout=10000)
    page.get_by_role("button", name="表格").click()
    expect(main).to_contain_text("Old rule", timeout=10000)

    # Save starts request A (syncNetwork=true) which is held.
    hold_next["forward/list"] = True
    main.get_by_role("button", name="Old rule").click()
    page.get_by_role("button", name="编辑", exact=True).click()
    page.get_by_role("dialog").get_by_role("textbox", name="规则名称").fill("New rule")
    page.get_by_role("button", name="保存修改").click()
    for _ in range(40):
        if held:
            break
        page.wait_for_timeout(50)
    assert len(held) == 1

    # Focus poll starts request B and reloads the snapshot once.
    page.evaluate("window.dispatchEvent(new Event('focus'))")
    page.wait_for_timeout(300)
    snapshots_after_focus = requests.count("network/snapshot")
    expect(main).to_contain_text("New rule", timeout=5000)

    # The late request A must neither overwrite the list nor reload again.
    held[0].fulfill(json={"code": 0, "msg": "", "data": [old_forward]})
    page.wait_for_timeout(350)
    assert requests.count("network/snapshot") == snapshots_after_focus
    assert requests.count("network/refresh") == 0
    expect(main).to_contain_text("New rule")
    expect(main).not_to_contain_text("Old rule")


def test_single_forward_mutation_reloads_snapshot_only_on_success(
    page: Page, frontend_url: str
):
    page.set_viewport_size({"width": 1280, "height": 900})
    nodes = [
        node(1, "HK-01", "192.0.2.1", "HK"),
        node(2, "JP-01", "198.51.100.8", "JP"),
    ]
    rule = forward_item(
        401,
        "Single rule",
        in_ip="192.0.2.1",
        in_port=31001,
        remote_addr="198.51.100.8:22001",
    )
    data = common_data(
        snapshot(nodes, [], revision="mutation-sync"),
        forwards=[rule],
        tunnels=[tunnel_item(1, "tunnel-1", 1)],
        nodes=nodes,
    )
    requests: list[str] = []
    state = {"fail_toggle": False}

    def handle(route):
        path = route.request.url.split("/api/v1/")[1].split("?")[0]
        requests.append(path)
        if path == "forward/pause":
            route.fulfill(json={"code": 0, "msg": "", "data": {}})
            return
        if path == "forward/resume":
            if state["fail_toggle"]:
                route.fulfill(
                    json={"code": 1, "msg": "服务启动失败", "data": {}}
                )
            else:
                route.fulfill(json={"code": 0, "msg": "", "data": {}})
            return
        if path == "forward/delete":
            data["forward/list"] = []
            route.fulfill(json={"code": 0, "msg": "", "data": {}})
            return
        route.fulfill(json={"code": 0, "msg": "", "data": data.get(path, [])})

    def wait_snapshot_count(count: int):
        deadline = time.time() + 5
        while requests.count("network/snapshot") != count:
            if time.time() > deadline:
                raise AssertionError(
                    "expected snapshot requests "
                    f"{count}, got {requests.count('network/snapshot')}"
                )
            page.wait_for_timeout(50)

    page.route("**/api/v1/**", handle)
    page.goto(f"{frontend_url}/forward")
    main = page.locator("main")
    expect(main.get_by_test_id("network-globe")).to_contain_text(
        "2 台服务器", timeout=10000
    )
    page.get_by_role("button", name="表格").click()
    expect(main).to_contain_text("Single rule", timeout=10000)

    # Successful pause reloads the snapshot once.
    before = requests.count("network/snapshot")
    page.get_by_role("switch", name="启用Single rule").click()
    wait_snapshot_count(before + 1)

    # Failed resume is rolled back without requesting a snapshot.
    state["fail_toggle"] = True
    before = requests.count("network/snapshot")
    page.get_by_role("switch", name="启用Single rule").click()
    page.wait_for_timeout(300)
    assert requests.count("forward/resume") >= 1
    assert requests.count("network/snapshot") == before

    # Cancelling delete performs no request or snapshot reload.
    main.get_by_role("button", name="Single rule").click()
    page.get_by_role("button", name="删除", exact=True).click()
    confirm = page.get_by_role("dialog").filter(has_text="确认删除")
    expect(confirm).to_be_visible()
    before = requests.count("network/snapshot")
    confirm.get_by_role("button", name="取消").click()
    expect(confirm).to_be_hidden()
    page.wait_for_timeout(200)
    assert requests.count("forward/delete") == 0
    assert requests.count("network/snapshot") == before

    # Confirmed delete reloads the snapshot once.
    main.get_by_role("button", name="Single rule").click()
    page.get_by_role("button", name="删除", exact=True).click()
    confirm = page.get_by_role("dialog").filter(has_text="确认删除")
    expect(confirm).to_be_visible()
    confirm.get_by_role("button", name="删除", exact=True).click()
    wait_snapshot_count(before + 1)
    assert requests.count("forward/delete") == 1


def test_stale_snapshot_reload_keeps_latest_result(page: Page, frontend_url: str):
    page.set_viewport_size({"width": 1280, "height": 900})
    old_nodes = [
        node(1, "HK-01", "192.0.2.1", "HK"),
        node(2, "US-01", "203.0.113.9", "US"),
    ]
    new_nodes = [
        node(1, "HK-01", "192.0.2.1", "HK"),
        node(3, "JP-01", "198.51.100.8", "JP"),
    ]
    old_snap = snapshot(old_nodes, [], revision="reload-old")
    new_snap = snapshot(new_nodes, [], revision="reload-new")
    data = common_data(old_snap, nodes=old_nodes)
    requests: list[str] = []
    held: list = []
    hold_next = {"network/snapshot": False}

    def handle(route):
        path = route.request.url.split("/api/v1/")[1].split("?")[0]
        requests.append(path)
        if path == "network/snapshot" and hold_next[path]:
            hold_next[path] = False
            held.append(route)
            return
        route.fulfill(json={"code": 0, "msg": "", "data": data.get(path, [])})

    page.route("**/api/v1/**", handle)
    page.goto(f"{frontend_url}/forward")
    globe = page.get_by_test_id("network-globe")
    expect(globe).to_be_visible(timeout=10000)
    managed_group = globe.get_by_test_id("globe-region-group-managed")
    expect(managed_group).to_contain_text("美国")

    # First focus reload is held with the old snapshot; a second reload returns
    # the new snapshot. Releasing the old response must not roll the UI back.
    data["network/snapshot"] = new_snap
    hold_next["network/snapshot"] = True
    page.evaluate("window.dispatchEvent(new Event('focus'))")
    page.wait_for_timeout(200)
    assert len(held) == 1
    page.evaluate("window.dispatchEvent(new Event('focus'))")
    expect(managed_group).to_contain_text("日本", timeout=5000)
    held[0].fulfill(json={"code": 0, "msg": "", "data": old_snap})
    page.wait_for_timeout(300)
    expect(managed_group).to_contain_text("日本")
    expect(managed_group).not_to_contain_text("美国")
    assert requests.count("network/refresh") == 0


def test_zoomed_mobile_card_stays_readable_inside_stage(frontend_url: str, browser):
    from test_pacific_map_touch import mobile_context, pinch

    context = mobile_context(browser, width=390, height=844)
    try:
        page = context.new_page()
        snap, nodes = dense_marker_data()
        install_api(page, common_data(snap, nodes=nodes))
        page.goto(f"{frontend_url}/dashboard")
        globe = page.get_by_test_id("network-globe")
        expect(globe).to_be_visible(timeout=10000)
        sky = globe.get_by_role("application")
        stage_box = sky.bounding_box()
        assert stage_box
        hk = sky.locator('[data-globe-region="HK"]')
        hk.focus()
        card = globe.get_by_test_id("globe-region-tooltip")
        expect(card).to_be_visible()
        before_box = card.bounding_box()
        assert before_box
        assert_inside(before_box, stage_box, "mobile card at home")

        cdp = context.new_cdp_session(page)
        center = (stage_box["x"] + stage_box["width"] / 2, stage_box["y"] + stage_box["height"] / 2)
        pinch(page, cdp, center, 25, 70)
        page.wait_for_timeout(800)
        assert float(sky.get_attribute("data-map-zoom") or 1) > 2
        hk.evaluate("(el) => el.blur()")
        hk.focus()
        expect(card).to_be_visible()
        zoomed_box = card.bounding_box()
        assert zoomed_box
        assert abs(zoomed_box["width"] - before_box["width"]) <= 1.5
        assert_inside(zoomed_box, stage_box, "mobile card after zoom")
        expect(hk).to_be_visible()
    finally:
        context.close()
