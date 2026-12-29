"""Issue #18: complete IX scenario acceptance on desktop and mobile."""

from copy import deepcopy

from playwright.sync_api import Page, expect

from test_network_globe import show_all_routes


def _entry(entry_id, forward_id, node_id, node_name, ip, port):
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


def _target(ip, port):
    return {
        "index": 0,
        "count": 1,
        "host": ip,
        "raw": f"{ip}:{port}",
        "ip": ip,
        "port": port,
        "kind": "ip",
        "nodeId": None,
        "managed": False,
        "externalNodeId": f"ext:{ip}",
        "countryCode": "",
    }


def _segment(seg_id, forward_id, name, entry, target, country, country_name):
    return {
        "id": seg_id,
        "forwardId": forward_id,
        "forwardName": name,
        "tunnelId": forward_id,
        "tunnelName": f"tunnel-{forward_id}",
        "userId": 1,
        "userName": "admin_user",
        "strategy": "round",
        "status": 1,
        "paused": False,
        "entry": entry,
        "target": {**target, "countryCode": country, "countryName": country_name},
        "linkState": "terminal",
        "resolvedCount": 1,
        "protocols": ["tcp", "udp"],
        "tcpSupported": True,
    }


def _forward(forward_id, name, in_ip, in_port, remote, tunnel_id):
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
        "remoteAddr": remote,
    }


def _install_ix_mocks(page: Page):
    state = {
        "snapshot": {
            "revision": "ix-0",
            "scope": "full",
            "generatedAt": 1,
            "nodes": [
                {
                    "id": 120,
                    "name": "HK-120",
                    "status": 1,
                    "serverIp": "203.0.113.10",
                    "countryCode": "HK",
                    "countrySource": "auto",
                },
                {
                    "id": 150,
                    "name": "SG-150",
                    "status": 1,
                    "serverIp": "198.51.100.17",
                    "countryCode": "SG",
                    "countrySource": "auto",
                },
            ],
            "externalNodes": [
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
            ],
            "segments": [
                _segment(
                    "seg-120-160-t0-ip:198.51.100.12:20001",
                    1,
                    "120 -> 160",
                    _entry("f1-n120-p10001", 1, 120, "HK-120", "203.0.113.10", 10001),
                    _target("198.51.100.12", 20001),
                    "JP",
                    "日本",
                ),
                _segment(
                    "seg-150-50-t0-ip:198.51.100.33:40001",
                    2,
                    "150 -> 50",
                    _entry("f2-n150-p30001", 2, 150, "SG-150", "198.51.100.17", 30001),
                    _target("198.51.100.33", 40001),
                    "US",
                    "美国",
                ),
            ],
            "links": [],
            "results": {},
        },
        "nextMarker": 501,
        "creates": [],
        "deletes": [],
        "requests": [],
    }
    state["snapshot"]["results"] = {
        state["snapshot"]["segments"][0]["id"]: {"status": "ok", "latencyMs": 31},
        state["snapshot"]["segments"][1]["id"]: {"status": "ok", "latencyMs": 57},
    }
    forwards = [
        _forward(1, "120 -> 160", "203.0.113.10", 10001, "198.51.100.12:20001", 1),
        _forward(2, "150 -> 50", "198.51.100.17", 30001, "198.51.100.33:40001", 2),
    ]
    data = {
        "session/current": {
            "userId": 1,
            "role_id": 0,
            "name": "admin_user",
            "expiresAt": 4102444800000,
        },
        "forward/list": forwards,
        "tunnel/list": [
            {
                "id": 1,
                "name": "tunnel-1",
                "type": 1,
                "status": 1,
                "flow": 1,
                "trafficRatio": 1,
                "inIp": "",
                "inNodeId": [{"chainType": 1, "inx": 1, "nodeId": 120, "strategy": "round"}],
            },
            {
                "id": 2,
                "name": "tunnel-2",
                "type": 1,
                "status": 1,
                "flow": 1,
                "trafficRatio": 1,
                "inIp": "",
                "inNodeId": [{"chainType": 1, "inx": 1, "nodeId": 150, "strategy": "round"}],
            },
        ],
        "tunnel/user/tunnel": [
            {
                "id": 1,
                "name": "tunnel-1",
                "portRangeMin": 30000,
                "portRangeMax": 39999,
                "portRanges": [{"min": 30000, "max": 39999}],
                "type": 1,
            }
        ],
        "node/list": state["snapshot"]["nodes"],
    }

    def candidates_for(body):
        upstream_id = body.get("upstreamForwardId")
        upstream = next((f for f in forwards if f["id"] == upstream_id), None)
        if not upstream:
            return {"targets": [], "candidates": []}
        targets = []
        for index, raw in enumerate(upstream["remoteAddr"].split(",")):
            host, port = raw.rsplit(":", 1)
            targets.append(
                {"index": index, "raw": raw, "host": host, "port": int(port)}
            )
        candidate_entries = []
        seen = set()
        for seg in state["snapshot"]["segments"]:
            entry = seg["entry"]
            if seg["forwardId"] == upstream_id or entry["id"] in seen:
                continue
            seen.add(entry["id"])
            forward = next(f for f in forwards if f["id"] == seg["forwardId"])
            candidate_entries.append(
                {
                    "entryId": entry["id"],
                    "forwardId": seg["forwardId"],
                    "forwardName": seg["forwardName"],
                    "nodeId": entry["nodeId"],
                    "nodeName": entry["nodeName"],
                    "ip": entry["ip"],
                    "addresses": entry["addresses"],
                    "port": entry["port"],
                    "protocols": entry["protocols"],
                    "tcpSupported": entry["tcpSupported"],
                    "remoteAddr": forward["remoteAddr"],
                }
            )
        target_index = body.get("upstreamTargetIndex")
        if target_index is not None and any(
            link["upstreamForwardId"] == upstream_id
            and link["upstreamTargetIndex"] == target_index
            for link in state["snapshot"]["links"]
        ):
            return {"targets": targets, "candidates": []}
        return {"targets": targets, "candidates": candidate_entries}

    def handle(route):
        request = route.request
        path = request.url.split("/api/v1/")[1].split("?")[0]
        body = {}
        if request.post_data:
            try:
                body = request.post_data_json or {}
            except Exception:
                body = {}
        state["requests"].append(path)
        if path == "network/snapshot":
            route.fulfill(json={"code": 0, "msg": "", "data": deepcopy(state["snapshot"])})
            return
        if path == "network/port-link/candidates":
            route.fulfill(json={"code": 0, "msg": "", "data": candidates_for(body)})
            return
        if path == "network/port-link/create":
            state["creates"].append(body)
            marker_id = state["nextMarker"]
            state["nextMarker"] += 1
            upstream = next(
                seg
                for seg in state["snapshot"]["segments"]
                if seg["forwardId"] == body["upstreamForwardId"]
            )
            downstream = next(
                seg
                for seg in state["snapshot"]["segments"]
                if seg["entry"]["id"] == body["downstreamEntryId"]
            )
            state["snapshot"]["links"].append(
                {
                    "upstreamSegmentId": upstream["id"],
                    "entryId": downstream["entry"]["id"],
                    "forwardId": downstream["forwardId"],
                    "source": "manual",
                    "markerId": marker_id,
                    "upstreamForwardId": upstream["forwardId"],
                    "upstreamTargetIndex": body["upstreamTargetIndex"],
                    "upstreamTarget": upstream["target"]["raw"],
                }
            )
            state["snapshot"]["revision"] = f"ix-{marker_id}"
            route.fulfill(json={"code": 0, "msg": "", "data": {"id": marker_id}})
            return
        if path == "network/port-link/delete":
            state["deletes"].append(body)
            state["snapshot"]["links"] = [
                link
                for link in state["snapshot"]["links"]
                if link.get("markerId") != body.get("id")
            ]
            state["snapshot"]["revision"] = f"ix-{body.get('id')}-deleted"
            route.fulfill(json={"code": 0, "msg": "", "data": None})
            return
        route.fulfill(json={"code": 0, "msg": "", "data": data.get(path, [])})

    page.route("**/api/v1/**", handle)
    return state


def _open_mark_modal(page: Page, rule_name: str):
    card = page.get_by_test_id("network-rule-card").filter(has_text=rule_name)
    card.get_by_role("button", name=f"打开规则 {rule_name}").click()
    page.get_by_role("button", name="标记端口已互联", exact=True).click()
    modal = page.get_by_test_id("port-link-modal")
    expect(modal).to_be_visible()
    return card, modal


def _mark_120_to_150(page: Page):
    _, modal = _open_mark_modal(page, "120 -> 160")
    expect(modal).to_contain_text(
        "如果你已在 IX 或第三方转发服务商后台把当前目标端口转发到下一条规则的入口端口，可以在这里标记这两个端口，补全转发链路。"
    )
    expect(modal).to_contain_text("仅用于补全链路展示，不会修改实际转发配置。")
    expect(modal.get_by_test_id("port-link-current-target")).to_have_text(
        "198.51.100.12:20001"
    )
    search = modal.get_by_role("textbox", name="搜索入口端口")
    search.fill("198.51.100.17")
    candidate = modal.get_by_test_id("port-link-candidate")
    expect(candidate).to_have_count(1)
    expect(candidate).to_contain_text("150 -> 50")
    expect(candidate).to_contain_text("198.51.100.17:30001")
    candidate.click()
    modal.get_by_role("button", name="确认标记").click()
    expect(modal).to_be_hidden()
    expect(page.get_by_test_id("network-manual-link")).to_have_count(1)


def test_complete_ix_scenario_desktop_mark_unmark_and_globe_unchanged(
    page: Page, frontend_url: str
):
    page.set_viewport_size({"width": 1280, "height": 900})
    state = _install_ix_mocks(page)
    page.goto(f"{frontend_url}/forward")
    view = page.get_by_test_id("network-path-view")
    expect(view).to_be_visible(timeout=10000)
    globe = page.get_by_test_id("network-globe")
    expect(globe).to_contain_text("2 台服务器 · 2 个地区")
    expect(globe).to_contain_text("2 个外部节点")
    regions = globe.locator("[data-globe-region]")
    expect(regions).to_have_count(2)
    for code in ["HK", "SG"]:
        marker = globe.locator(f'[data-globe-region="{code}"]')
        expect(marker).to_be_visible()
        expect(marker).to_have_attribute("data-globe-marker-status", "online")
        expect(marker.locator("[data-globe-marker-dot]")).to_be_visible()
    expect(globe.locator('[data-globe-region="JP"]')).to_have_count(0)
    expect(globe.locator('[data-globe-region="US"]')).to_have_count(0)
    choose = globe.get_by_role("combobox", name="选择地区或线路")
    expect(choose.locator('option[value="region:JP"]')).to_have_count(0)
    expect(choose.locator('option[value="region:US"]')).to_have_count(0)
    show_all_routes(globe)
    line_hk_jp = globe.locator('[data-globe-line="HK>JP"]')
    line_sg_us = globe.locator('[data-globe-line="SG>US"]')
    expect(line_hk_jp).to_contain_text("31 ms")
    expect(line_sg_us).to_contain_text("57 ms")
    expect(globe.locator('[data-globe-line="JP>SG"]')).to_have_count(0)
    expect(globe.locator('[data-globe-line="JP>US"]')).to_have_count(0)
    expect(view.get_by_test_id("network-rule-card")).to_have_count(2)
    expect(view.get_by_test_id("network-path-stage")).to_have_text(
        ["入口 → 落地", "入口 → 落地"]
    )
    expect(view).to_contain_text("31 ms")
    expect(view).to_contain_text("57 ms")

    # Cancel leaves both paths and every rule untouched.
    _, modal = _open_mark_modal(page, "120 -> 160")
    modal.get_by_role("button", name="取消").click()
    expect(modal).to_be_hidden()
    assert state["creates"] == []
    expect(page.get_by_test_id("network-manual-link")).to_have_count(0)
    expect(view.get_by_test_id("network-path-stage")).to_have_text(
        ["入口 → 落地", "入口 → 落地"]
    )

    _mark_120_to_150(page)
    assert state["creates"] == [
        {
            "upstreamForwardId": 1,
            "upstreamTargetIndex": 0,
            "downstreamEntryId": "f2-n150-p30001",
            "upstreamTarget": "198.51.100.12:20001",
            "downstreamEntryAddress": "198.51.100.17:30001",
        }
    ]
    expect(view.get_by_test_id("network-rule-card")).to_have_count(2)
    expect(view.get_by_test_id("network-path-stage")).to_have_text(["入口", "落地"])
    expect(view).to_contain_text("31 ms")
    expect(view).to_contain_text("57 ms")
    connector = page.get_by_test_id("network-manual-link")
    connector.click()
    detail = page.get_by_test_id("network-manual-link-detail")
    expect(detail).to_contain_text("端口已互联")
    expect(detail).to_contain_text("198.51.100.12:20001 → 198.51.100.17:30001")
    expect(detail).to_contain_text("此段转发由外部服务提供，已手动标记。")

    # The globe must keep showing the two real lines only; the manual segment
    # between external 160 and managed 150 never appears on the globe.
    expect(globe).to_contain_text("2 台服务器 · 2 个地区")
    expect(globe).to_contain_text("2 个外部节点")
    expect(globe.locator("[data-globe-region]")).to_have_count(2)
    expect(globe.locator('[data-globe-line="HK>JP"]')).to_contain_text("31 ms")
    expect(globe.locator('[data-globe-line="SG>US"]')).to_contain_text("57 ms")
    expect(globe.locator('[data-globe-button="line"]')).to_have_count(2)

    # Grouped view and search continue to work with the saved marker.
    page.get_by_role("button", name="分组").click()
    rows = page.locator("main .list-row")
    expect(rows).to_have_count(2)
    search = page.get_by_placeholder("搜索规则名称")
    search.fill("120")
    expect(rows).to_have_count(1)
    expect(rows.first).to_contain_text("120 -> 160")
    search.fill("")
    page.get_by_role("button", name="表格").click()
    expect(page.locator("main table tbody tr")).to_have_count(2)
    page.get_by_role("button", name="完整路径").click()
    expect(view).to_be_visible()

    # Cancel keeps the marker; confirm splits the two paths again.
    connector = page.get_by_test_id("network-manual-link")
    connector.click()
    page.get_by_test_id("network-manual-link-detail").get_by_role(
        "button", name="解除标记"
    ).click()
    confirm = page.get_by_role("dialog")
    expect(confirm).to_contain_text(
        "解除端口互联标记？解除后，完整路径将分开展示，不会影响实际转发。"
    )
    confirm.get_by_role("button", name="取消").click()
    expect(page.get_by_test_id("network-manual-link")).to_have_count(1)
    page.get_by_test_id("network-manual-link").click()
    page.get_by_test_id("network-manual-link-detail").get_by_role(
        "button", name="解除标记"
    ).click()
    page.get_by_role("dialog").get_by_role("button", name="解除标记").click()
    expect(page.get_by_test_id("network-manual-link")).to_have_count(0)
    assert state["deletes"] == [{"id": 501}]
    expect(view.get_by_test_id("network-path-stage")).to_have_text(
        ["入口 → 落地", "入口 → 落地"]
    )
    expect(view).to_contain_text("31 ms")
    expect(view).to_contain_text("57 ms")
    expect(globe).to_contain_text("2 台服务器 · 2 个地区")
    expect(globe.locator('[data-globe-button="line"]')).to_have_count(2)


def test_complete_ix_scenario_mobile_flags_mark_and_vertical_path(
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
        _install_ix_mocks(page)
        page.goto(f"{frontend_url}/forward")
        globe = page.get_by_test_id("network-globe")
        expect(globe).to_be_visible(timeout=10000)
        expand = globe.get_by_role("button", name="展开地图")
        if expand.count():
            expand.click()
        sky = globe.get_by_role("application")
        expect(sky).to_be_visible()
        for code in ["HK", "SG"]:
            button = sky.locator(f'[data-globe-region="{code}"]')
            expect(button).to_be_visible()
            box = button.bounding_box()
            assert box and box["width"] >= 44 and box["height"] >= 44
            expect(button).to_have_attribute("data-globe-marker-status", "online")
            expect(button.locator("[data-globe-marker-dot]")).to_be_visible()
        expect(sky.locator('[data-globe-region="JP"]')).to_have_count(0)
        expect(sky.locator('[data-globe-region="US"]')).to_have_count(0)
        show_all_routes(globe)
        expect(globe.locator('[data-globe-line="HK>JP"]')).to_contain_text("31 ms")
        expect(globe.locator('[data-globe-line="SG>US"]')).to_contain_text("57 ms")
        expect(globe.locator('[data-globe-line="JP>SG"]')).to_have_count(0)

        _mark_120_to_150(page)
        view = page.get_by_test_id("network-path-view")
        cards = view.get_by_test_id("network-rule-card")
        up = cards.filter(has_text="120 -> 160").bounding_box()
        down = cards.filter(has_text="150 -> 50").bounding_box()
        assert up and down and down["y"] > up["y"] + 40
        expect(view.get_by_test_id("network-path-stage")).to_have_text(["入口", "落地"])
        expect(view).to_contain_text("31 ms")
        expect(view).to_contain_text("57 ms")
        expect(page.get_by_test_id("network-manual-link")).to_be_visible()
        expect(globe).to_contain_text("2 台服务器 · 2 个地区 · 2 个外部节点")
        expect(globe.locator('[data-globe-button="line"]')).to_have_count(2)
        overflow = page.evaluate(
            "() => document.documentElement.scrollWidth - document.documentElement.clientWidth"
        )
        assert overflow <= 1
    finally:
        context.close()
