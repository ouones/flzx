"""Regressions for snapshot polling/expiry projection and DB-IP attribution."""

import time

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
)


def same_key_segments():
    nodes = [
        node(1, "HK-01", "192.0.2.1", "HK"),
        node(3, "JP-01", "198.51.100.8", "JP"),
    ]
    segments = []
    results = {}
    forwards = []
    for index, (seg_id, forward_id, status) in enumerate(
        [
            ("seg-a", 101, {"status": "untested", "latencyMs": None}),
            ("seg-b", 102, {"status": "paused", "latencyMs": None, "message": "已暂停"}),
            ("seg-d", 103, {"status": "untested", "latencyMs": None}),
        ]
    ):
        entry_id = f"f{forward_id}-n1-p{31000 + index}"
        segments.append(
            segment(
                seg_id,
                forward_id,
                f"Shared key {forward_id}",
                entry(
                    entry_id,
                    forward_id,
                    1,
                    "HK-01",
                    "192.0.2.1",
                    31000 + index,
                ),
                target("198.51.100.8", 22001, node_id=3),
            )
        )
        results[seg_id] = status
        forwards.append(
            forward_item(
                forward_id,
                f"Shared key {forward_id}",
                in_ip="192.0.2.1",
                in_port=31000 + index,
            )
        )
    return snapshot(nodes, segments, results), forwards, nodes


def test_refresh_uses_authorized_snapshot_projection_in_both_directions(
    page: Page, frontend_url: str
):
    page.set_viewport_size({"width": 1280, "height": 900})
    snap, forwards, nodes = same_key_segments()

    def handle(route):
        path = route.request.url.split("/api/v1/")[1].split("?")[0]
        if path == "network/refresh":
            body = route.request.post_data_json
            segment_id = body["segmentId"]
            if segment_id == "seg-a":
                updated = {
                    "status": "ok",
                    "latencyMs": 42,
                    "checkedAt": int(time.time() * 1000),
                    "expiresAt": int(time.time() * 1000) + 60000,
                }
                snap["results"]["seg-a"] = updated
                result = updated
            else:
                result = {"status": "paused", "latencyMs": None, "message": "已暂停"}
            route.fulfill(
                json={
                    "code": 0,
                    "msg": "",
                    "data": {
                        "revision": snap["revision"],
                        "segmentId": segment_id,
                        "result": result,
                    },
                }
            )
            return
        payload = common_data(snap, forwards=forwards, nodes=nodes).get(path, [])
        route.fulfill(json={"code": 0, "msg": "", "data": payload})

    page.route("**/api/v1/**", handle)
    page.goto(f"{frontend_url}/forward")
    branch = lambda seg_id: page.locator(
        f'[data-testid="network-branch"][data-segment-id="{seg_id}"]'
    )
    expect(branch("seg-a")).to_be_visible(timeout=10000)
    expect(branch("seg-a").get_by_test_id("segment-latency-status")).to_have_text("—")
    expect(branch("seg-b").get_by_test_id("segment-latency-status")).to_have_text("暂停")
    expect(branch("seg-d").get_by_test_id("segment-latency-status")).to_have_text("—")

    branch("seg-a").get_by_test_id("segment-latency-refresh").click()
    expect(branch("seg-a").get_by_test_id("segment-latency-status")).to_have_text("42 ms")
    expect(branch("seg-b").get_by_test_id("segment-latency-status")).to_have_text("暂停")
    expect(branch("seg-d").get_by_test_id("segment-latency-status")).to_have_text("—")

    branch("seg-b").get_by_test_id("segment-latency-refresh").click()
    expect(branch("seg-a").get_by_test_id("segment-latency-status")).to_have_text("42 ms")
    expect(branch("seg-b").get_by_test_id("segment-latency-status")).to_have_text("暂停")
    expect(branch("seg-d").get_by_test_id("segment-latency-status")).to_have_text("—")


def test_latency_number_expires_timely_without_waiting_for_poll(
    page: Page, frontend_url: str
):
    page.clock.install()
    page.set_viewport_size({"width": 1280, "height": 900})
    nodes = [node(1, "HK-01", "192.0.2.1", "HK"), node(3, "JP-01", "198.51.100.8", "JP")]
    seg = segment(
        "seg-expire",
        301,
        "Expiring rule",
        entry("f301-n1-p31001", 301, 1, "HK-01", "192.0.2.1", 31001),
        target("198.51.100.8", 22001, node_id=3),
    )
    expires = int(time.time() * 1000) + 5000
    snap = snapshot(
        nodes,
        [seg],
        {
            "seg-expire": {
                "status": "ok",
                "latencyMs": 42,
                "checkedAt": int(time.time() * 1000),
                "expiresAt": expires,
            }
        },
    )
    forwards = [forward_item(301, "Expiring rule", in_ip="192.0.2.1", in_port=31001)]
    install_api(page, common_data(snap, forwards=forwards, nodes=nodes))
    page.goto(f"{frontend_url}/forward")
    status = page.locator(
        '[data-testid="network-branch"][data-segment-id="seg-expire"] [data-testid="segment-latency-status"]'
    )
    expect(status).to_have_text("42 ms", timeout=10000)
    page.clock.fast_forward(6000)
    expect(status).to_have_text("已过期", timeout=10000)


def test_dbip_attribution_on_overview_tunnel_and_forward_without_duplicates(
    page: Page, frontend_url: str
):
    nodes = [node(1, "HK-01", "192.0.2.1", "HK")]
    snap = snapshot(nodes, [])
    data = common_data(snap, nodes=nodes)
    data["session/current"] = ADMIN_SESSION

    page.route(
        "**/api/v1/**",
        lambda route: route.fulfill(
            json={
                "code": 0,
                "msg": "",
                "data": data.get(
                    route.request.url.split("/api/v1/")[1].split("?")[0], []
                ),
            }
        ),
    )
    for route_name in ("dashboard", "tunnel", "forward"):
        page.goto(f"{frontend_url}/{route_name}")
        expect(page.get_by_test_id("network-globe")).to_be_visible(timeout=10000)
        expect(
            page.locator('[data-geo-attribution] a[href="https://db-ip.com"]')
        ).to_have_count(1)


def test_visible_page_polls_and_hidden_page_stays_quiet(page: Page, frontend_url: str):
    page.clock.install()
    nodes = [node(1, "HK-01", "192.0.2.1", "HK")]
    snap = snapshot(nodes, [])
    data = common_data(snap, nodes=nodes)
    requests: list[str] = []

    def handle(route):
        path = route.request.url.split("/api/v1/")[1].split("?")[0]
        if path == "network/snapshot":
            requests.append(path)
        route.fulfill(json={"code": 0, "msg": "", "data": data.get(path, [])})

    page.route("**/api/v1/**", handle)
    def wait_requests(count: int):
        deadline = time.time() + 5
        while requests.count("network/snapshot") != count:
            if time.time() > deadline:
                raise AssertionError(
                    f"expected {count} snapshot requests, got {requests.count('network/snapshot')}"
                )
            page.wait_for_timeout(50)

    page.goto(f"{frontend_url}/forward")
    expect(page.get_by_test_id("network-globe")).to_be_visible(timeout=10000)
    wait_requests(1)

    page.clock.fast_forward(10_500)
    wait_requests(2)

    page.evaluate(
        """() => {
            Object.defineProperty(document, "visibilityState", {
                configurable: true,
                get: () => "hidden",
            });
            document.dispatchEvent(new Event("visibilitychange"));
        }"""
    )
    before = requests.count("network/snapshot")
    page.clock.fast_forward(25_000)
    page.wait_for_timeout(150)
    assert requests.count("network/snapshot") == before

    page.evaluate(
        """() => {
            Object.defineProperty(document, "visibilityState", {
                configurable: true,
                get: () => "visible",
            });
            document.dispatchEvent(new Event("visibilitychange"));
        }"""
    )
    wait_requests(before + 1)
