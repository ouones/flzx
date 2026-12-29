"""Issue #24 closeout: selection switch restore and stale refresh guards."""

from playwright.sync_api import Page, expect

from test_network_globe import (
    ADMIN_SESSION,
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
from test_pacific_map_selection_29 import install_selection_api


def test_selection_clear_restores_pre_selection_route_switch(
    page: Page, frontend_url: str
):
    page.set_viewport_size({"width": 1280, "height": 900})
    install_selection_api(page)
    page.goto(f"{frontend_url}/dashboard")
    globe = page.get_by_test_id("network-globe")
    expect(globe).to_be_visible(timeout=10000)
    sky = globe.get_by_role("application")
    toggle = globe.get_by_test_id("globe-toggle-routes")
    hk = sky.locator('[data-globe-region="HK"]')
    box = sky.bounding_box()
    assert box

    def blank_click():
        page.mouse.click(box["x"] + 28, box["y"] + box["height"] - 28)

    # Started off: switching all routes on while a marker is selected must not
    # change what clearing the selection restores.
    expect(toggle).to_have_attribute("aria-pressed", "false")
    hk.click()
    expect(globe.get_by_test_id("globe-filter-chip")).to_be_visible()
    toggle.click()
    expect(toggle).to_have_attribute("aria-pressed", "true")
    expect(sky.locator('[data-globe-route="HK>US"]')).to_have_count(1)
    blank_click()
    expect(globe.get_by_test_id("globe-filter-chip")).to_have_count(0)
    expect(toggle).to_have_attribute("aria-pressed", "false")
    expect(sky.locator("[data-globe-route]")).to_have_count(0)

    # Chip clear and hierarchical back follow the same restore rule.
    hk.click()
    toggle.click()
    expect(toggle).to_have_attribute("aria-pressed", "true")
    page.get_by_role("button", name="清除地图筛选").click()
    expect(toggle).to_have_attribute("aria-pressed", "false")
    expect(sky.locator("[data-globe-route]")).to_have_count(0)

    hk.click()
    toggle.click()
    expect(toggle).to_have_attribute("aria-pressed", "true")
    globe.get_by_test_id("globe-region-back").click()
    expect(toggle).to_have_attribute("aria-pressed", "false")

    # Started on: switching off while selected still restores the original on.
    toggle.click()
    expect(toggle).to_have_attribute("aria-pressed", "true")
    hk.click()
    toggle.click()
    expect(toggle).to_have_attribute("aria-pressed", "false")
    blank_click()
    expect(toggle).to_have_attribute("aria-pressed", "true")
    expect(sky.locator("[data-globe-route]")).not_to_have_count(0)


def test_focus_refresh_stale_forward_list_does_not_overwrite_save(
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
        snapshot(nodes, [], revision="closeout-forward-save"),
        forwards=[old_forward],
        tunnels=[tunnel_item(1, "tunnel-1", 1)],
        nodes=nodes,
    )
    held: list = []
    hold_next = {"forward/list": False}

    def handle(route):
        path = route.request.url.split("/api/v1/")[1].split("?")[0]
        if path == "forward/list" and hold_next[path]:
            hold_next[path] = False
            held.append(route)
            return
        if path == "forward/update":
            data["forward/list"] = [new_forward]
            route.fulfill(json={"code": 0, "msg": "", "data": {}})
            return
        route.fulfill(
            json={"code": 0, "msg": "", "data": data.get(path, [])}
        )

    page.route("**/api/v1/**", handle)
    page.goto(f"{frontend_url}/forward")
    main = page.locator("main")
    expect(main.get_by_test_id("network-globe")).to_be_visible(timeout=10000)
    page.get_by_role("button", name="表格").click()
    expect(main).to_contain_text("Old rule", timeout=10000)

    # The focus poll starts before the save commits and returns old data.
    hold_next["forward/list"] = True
    page.evaluate("window.dispatchEvent(new Event('focus'))")
    page.wait_for_timeout(150)
    assert len(held) == 1

    main.get_by_role("button", name="Old rule").click()
    page.get_by_role("button", name="编辑", exact=True).click()
    page.get_by_role("dialog").get_by_role("textbox", name="规则名称").fill("New rule")
    page.get_by_role("button", name="保存修改").click()
    expect(main).to_contain_text("New rule", timeout=5000)
    expect(main).not_to_contain_text("Old rule")

    held[0].fulfill(
        json={"code": 0, "msg": "", "data": [old_forward]}
    )
    page.wait_for_timeout(250)
    expect(main).to_contain_text("New rule")
    expect(main).not_to_contain_text("Old rule")


def test_focus_refresh_stale_tunnel_list_does_not_overwrite_save(
    page: Page, frontend_url: str
):
    page.set_viewport_size({"width": 1280, "height": 900})
    nodes = [node(1, "HK-01", "192.0.2.1", "HK")]
    old_tunnel = {**tunnel_item(1, "Old tunnel", 1), "inx": 1}
    new_tunnel = {**old_tunnel, "name": "New tunnel"}
    data = common_data(
        snapshot(nodes, [], revision="closeout-tunnel-save"),
        tunnels=[old_tunnel],
        nodes=nodes,
    )
    held: list = []
    hold_next = {"tunnel/list": False}

    def handle(route):
        path = route.request.url.split("/api/v1/")[1].split("?")[0]
        if path == "tunnel/list" and hold_next[path]:
            hold_next[path] = False
            held.append(route)
            return
        if path == "tunnel/update":
            data["tunnel/list"] = [new_tunnel]
            route.fulfill(json={"code": 0, "msg": "", "data": {}})
            return
        route.fulfill(
            json={"code": 0, "msg": "", "data": data.get(path, [])}
        )

    page.route("**/api/v1/**", handle)
    page.goto(f"{frontend_url}/tunnel")
    main = page.locator("main")
    card = main.locator('[data-testid="tunnel-card"][data-tunnel-name="Old tunnel"]')
    expect(card).to_be_visible(timeout=10000)

    hold_next["tunnel/list"] = True
    page.evaluate("window.dispatchEvent(new Event('focus'))")
    page.wait_for_timeout(150)
    assert len(held) == 1

    card.click()
    page.get_by_role("button", name="编辑", exact=True).click()
    page.get_by_label("隧道名称").fill("New tunnel")
    page.get_by_role("button", name="更新", exact=True).click()
    expect(
        main.locator('[data-testid="tunnel-card"][data-tunnel-name="New tunnel"]')
    ).to_be_visible(timeout=5000)
    expect(
        main.locator('[data-testid="tunnel-card"][data-tunnel-name="Old tunnel"]')
    ).to_have_count(0)

    held[0].fulfill(
        json={"code": 0, "msg": "", "data": [old_tunnel]}
    )
    page.wait_for_timeout(250)
    expect(
        main.locator('[data-testid="tunnel-card"][data-tunnel-name="New tunnel"]')
    ).to_be_visible()
    expect(
        main.locator('[data-testid="tunnel-card"][data-tunnel-name="Old tunnel"]')
    ).to_have_count(0)


def drag_marker(page: Page, source, target):
    source_box = source.bounding_box()
    target_box = target.bounding_box()
    assert source_box and target_box
    sx = source_box["x"] + source_box["width"] / 2
    sy = source_box["y"] + source_box["height"] / 2
    tx = target_box["x"] + target_box["width"] / 2
    ty = target_box["y"] + target_box["height"] / 2
    page.mouse.move(sx, sy)
    page.mouse.down()
    page.mouse.move(tx, ty, steps=16)
    page.mouse.up()


def test_old_node_list_refresh_does_not_overwrite_saved_order(
    page: Page, frontend_url: str
):
    page.set_viewport_size({"width": 1280, "height": 900})
    old_nodes = [
        {**node(1, "HK-01", "192.0.2.1", "HK"), "inx": 1},
        {**node(2, "JP-01", "198.51.100.8", "JP"), "inx": 2},
    ]
    new_nodes = [
        {**old_nodes[0], "inx": 2},
        {**old_nodes[1], "inx": 1},
    ]
    data = common_data(
        snapshot(old_nodes, [], revision="closeout-node-order"),
        nodes=old_nodes,
    )
    held_order: list = []
    held_list: list = []
    hold_list = {"on": False}

    def handle(route):
        path = route.request.url.split("/api/v1/")[1].split("?")[0]
        if path == "node/update-order":
            held_order.append(route)
            data["node/list"] = new_nodes
            return
        if path == "node/list" and hold_list["on"]:
            hold_list["on"] = False
            held_list.append(route)
            return
        route.fulfill(
            json={"code": 0, "msg": "", "data": data.get(path, [])}
        )

    page.route("**/api/v1/**", handle)
    page.goto(f"{frontend_url}/node")
    cards = page.get_by_test_id("node-card")
    expect(cards).to_have_count(2, timeout=10000)
    expect(cards.nth(0)).to_have_attribute("data-node-id", "1")

    hold_list["on"] = True
    drag_marker(
        page,
        cards.nth(0).locator('[title="拖动排序"]'),
        cards.nth(1),
    )
    page.wait_for_timeout(200)
    assert len(held_order) == 1
    # A focus poll during the order save returns the old database ordering.
    page.evaluate("window.dispatchEvent(new Event('focus'))")
    page.wait_for_timeout(200)
    assert len(held_list) == 1

    held_order[0].fulfill(json={"code": 0, "msg": "", "data": {}})
    page.wait_for_timeout(200)
    expect(cards.nth(0)).to_have_attribute("data-node-id", "2")

    held_list[0].fulfill(
        json={"code": 0, "msg": "", "data": old_nodes}
    )
    page.wait_for_timeout(250)
    expect(cards.nth(0)).to_have_attribute("data-node-id", "2")
    expect(cards.nth(1)).to_have_attribute("data-node-id", "1")


def test_old_tunnel_list_refresh_does_not_overwrite_saved_order(
    page: Page, frontend_url: str
):
    page.set_viewport_size({"width": 1280, "height": 900})
    nodes = [node(1, "HK-01", "192.0.2.1", "HK")]
    old_tunnels = [
        {**tunnel_item(1, "Tunnel A", 1), "inx": 1},
        {**tunnel_item(2, "Tunnel B", 1), "inx": 2},
    ]
    new_tunnels = [
        {**old_tunnels[0], "inx": 2},
        {**old_tunnels[1], "inx": 1},
    ]
    data = common_data(
        snapshot(nodes, [], revision="closeout-tunnel-order"),
        tunnels=old_tunnels,
        nodes=nodes,
    )
    held_order: list = []
    held_list: list = []
    hold_list = {"on": False}

    def handle(route):
        path = route.request.url.split("/api/v1/")[1].split("?")[0]
        if path == "tunnel/update-order":
            held_order.append(route)
            data["tunnel/list"] = new_tunnels
            return
        if path == "tunnel/list" and hold_list["on"]:
            hold_list["on"] = False
            held_list.append(route)
            return
        route.fulfill(
            json={"code": 0, "msg": "", "data": data.get(path, [])}
        )

    page.route("**/api/v1/**", handle)
    page.goto(f"{frontend_url}/tunnel")
    cards = page.locator('[data-testid="tunnel-card"]')
    expect(cards).to_have_count(2, timeout=10000)
    expect(cards.nth(0)).to_have_attribute("data-tunnel-name", "Tunnel A")

    hold_list["on"] = True
    drag_marker(
        page,
        cards.nth(0).locator('[title="拖动排序"]'),
        cards.nth(1),
    )
    page.wait_for_timeout(200)
    assert len(held_order) == 1
    page.evaluate("window.dispatchEvent(new Event('focus'))")
    page.wait_for_timeout(200)
    assert len(held_list) == 1

    held_order[0].fulfill(json={"code": 0, "msg": "", "data": {}})
    page.wait_for_timeout(200)
    expect(cards.nth(0)).to_have_attribute("data-tunnel-name", "Tunnel B")

    held_list[0].fulfill(
        json={"code": 0, "msg": "", "data": old_tunnels}
    )
    page.wait_for_timeout(250)
    expect(cards.nth(0)).to_have_attribute("data-tunnel-name", "Tunnel B")
    expect(cards.nth(1)).to_have_attribute("data-tunnel-name", "Tunnel A")


def test_old_forward_list_refresh_does_not_overwrite_saved_order(
    page: Page, frontend_url: str
):
    page.set_viewport_size({"width": 1280, "height": 900})
    nodes = [node(1, "HK-01", "192.0.2.1", "HK")]
    old_forwards = [
        {**forward_item(401, "Rule A", in_ip="192.0.2.1", in_port=31001), "inx": 1},
        {**forward_item(402, "Rule B", in_ip="192.0.2.1", in_port=31002), "inx": 2},
    ]
    new_forwards = [
        {**old_forwards[0], "inx": 2},
        {**old_forwards[1], "inx": 1},
    ]
    data = common_data(
        snapshot(nodes, [], revision="closeout-forward-order"),
        forwards=old_forwards,
        nodes=nodes,
    )
    held_order: list = []
    held_list: list = []
    hold_list = {"on": False}

    def handle(route):
        path = route.request.url.split("/api/v1/")[1].split("?")[0]
        if path == "forward/update-order":
            held_order.append(route)
            data["forward/list"] = new_forwards
            return
        if path == "forward/list" and hold_list["on"]:
            hold_list["on"] = False
            held_list.append(route)
            return
        route.fulfill(
            json={"code": 0, "msg": "", "data": data.get(path, [])}
        )

    page.route("**/api/v1/**", handle)
    page.goto(f"{frontend_url}/forward")
    main = page.locator("main")
    expect(main.get_by_test_id("network-globe")).to_be_visible(timeout=10000)
    page.get_by_role("button", name="分组").click()
    rows = main.locator(".list-row")
    expect(rows).to_have_count(2, timeout=10000)
    expect(rows.nth(0)).to_contain_text("Rule A")

    hold_list["on"] = True
    drag_marker(
        page,
        rows.nth(0).locator('[title="拖动排序"]'),
        rows.nth(1),
    )
    page.wait_for_timeout(200)
    assert len(held_order) == 1
    page.evaluate("window.dispatchEvent(new Event('focus'))")
    page.wait_for_timeout(200)
    assert len(held_list) == 1

    held_order[0].fulfill(json={"code": 0, "msg": "", "data": {}})
    page.wait_for_timeout(200)
    expect(rows.nth(0)).to_contain_text("Rule B")

    held_list[0].fulfill(
        json={"code": 0, "msg": "", "data": old_forwards}
    )
    page.wait_for_timeout(250)
    expect(rows.nth(0)).to_contain_text("Rule B")
    expect(rows.nth(1)).to_contain_text("Rule A")
