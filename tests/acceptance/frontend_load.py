#!/usr/bin/env python3
"""Measure the forward-network UI with 100/1,000/10,000 synthetic segments.

Starts the Vite dev server when --url is not provided, mocks the panel API in
the browser, and records render time, DOM size, JS heap, globe drag frame gap,
list drag frame gap, view switching, search latency and bounded degradation.

Example:
  /tmp/e2e-venv/bin/python tests/acceptance/frontend_load.py \
    --output tests/acceptance/results/frontend-load.json
"""
import argparse
import json
import os
import socket
import subprocess
import sys
import time
from pathlib import Path
from playwright.sync_api import sync_playwright

REGIONS = ["HK", "JP", "SG", "US", "DE", "GB", "TW", "KR", "AU", "CA", "FR", "NL", "IN", "BR", "ZA", "AE", "TH", "VN", "MY", "ID"]


def free_port():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def fixture(n, mode):
    nodes = [{
        "id": i + 1, "name": f"N{i + 1:02d}", "status": 1,
        "serverIp": f"198.51.{100 + i // 250}.{10 + i % 250}",
        "serverIpV4": f"198.51.{100 + i // 250}.{10 + i % 250}",
        "serverIpV6": "", "countryCode": REGIONS[i % len(REGIONS)], "countrySource": "auto",
    } for i in range(80)]
    segments, results, forwards = [], {}, []
    for idx in range(n):
        fwd = idx + 1
        src = 0 if mode == "concentrated" else (idx * 13) % 80
        dst = (idx * 37) % 80 if mode == "concentrated" else (idx * 29 + 7) % 80
        if src == dst:
            dst = (dst + 1) % 80
        port = 20000 + idx
        entry_id = f"f{fwd}-n{src + 1}-p{port}"
        target_ip = f"198.51.{100 + dst // 250}.{10 + dst % 250}"
        seg_id = f"{entry_id}-t0-ip:{target_ip}:443"
        segments.append({
            "id": seg_id, "forwardId": fwd, "forwardName": f"Rule {fwd}",
            "tunnelId": fwd, "tunnelName": f"t{fwd}", "userId": 1, "userName": "admin_user",
            "strategy": "round", "status": 1, "paused": False,
            "entry": {
                "id": entry_id, "forwardId": fwd, "nodeId": src + 1, "nodeName": f"N{src + 1:02d}",
                "ip": f"198.51.{100 + src // 250}.{10 + src % 250}",
                "addresses": [f"198.51.{100 + src // 250}.{10 + src % 250}"],
                "port": port, "bindIp": "", "wildcard": True,
                "protocols": ["tcp", "udp"], "tcpSupported": True,
                "countryCode": REGIONS[src % len(REGIONS)], "countrySource": "auto",
            },
            "target": {
                "index": 0, "count": 1, "host": target_ip, "raw": f"{target_ip}:443", "ip": target_ip,
                "port": 443, "kind": "ip", "nodeId": dst + 1, "resolutionSource": "panel",
                "countryCode": REGIONS[dst % len(REGIONS)], "countrySource": "auto",
            },
            "linkState": "terminal", "resolvedCount": 1,
            "protocols": ["tcp", "udp"], "tcpSupported": True,
        })
        results[seg_id] = {"status": "ok", "latencyMs": 20.0 + (idx % 100)}
        forwards.append({
            "id": fwd, "userId": 1, "userName": "admin_user", "name": f"Rule {fwd}",
            "tunnelId": fwd, "tunnelName": f"t{fwd}", "strategy": "round", "status": 1,
            "inx": idx, "createdTime": 1, "updatedTime": 1, "inFlow": 0, "outFlow": 0,
            "rawInFlow": 0, "rawOutFlow": 0, "proxyProtocol": 0, "proxyProtocolReceive": 0,
            "proxyProtocolSend": 0, "tunnelTrafficRatio": 1, "listenIp": "",
            "inIp": f"198.51.{100 + src // 250}.{10 + src % 250}:{port}", "inPort": port,
            "remoteAddr": f"{target_ip}:443",
        })
    snapshot = {
        "revision": f"load-{n}-{mode}", "scope": "full", "generatedAt": 1,
        "nodes": nodes, "segments": segments, "links": [], "results": results,
    }
    return {
        "session/current": {"userId": 1, "role_id": 0, "name": "admin_user", "expiresAt": 4102444800000},
        "network/snapshot": snapshot,
        "forward/list": forwards,
        "tunnel/user/tunnel": [{
            "id": 1, "name": "t1", "portRangeMin": 1000, "portRangeMax": 65000,
            "portRanges": [{"min": 1000, "max": 65000}], "type": 1,
        }],
        "tunnel/list": [],
        "node/list": nodes,
    }


def percentile(values, p):
    values = sorted(values)
    if not values:
        return 0
    return round(values[min(len(values) - 1, int(len(values) * p))], 2)


def measure_drag(page, locator, box, dx, dy, steps=24):
    cx, cy = box["x"] + box["width"] / 2, box["y"] + box["height"] / 2
    page.evaluate("""() => {
      window.__gaps = []; let last = performance.now(); let run = true;
      window.__stopGaps = () => { run = false; };
      const tick = () => { const t = performance.now(); window.__gaps.push(t - last); last = t; if (run) requestAnimationFrame(tick); };
      requestAnimationFrame(tick);
    }""")
    page.mouse.move(cx, cy)
    page.mouse.down()
    for i in range(steps):
        page.mouse.move(cx + dx * (i + 1) / steps, cy + dy * (i + 1) / steps)
    page.mouse.up()
    page.evaluate("window.__stopGaps()")
    gaps = page.evaluate("window.__gaps")[2:]
    return {
        "frames": len(gaps),
        "p50": percentile(gaps, 0.5),
        "p95": percentile(gaps, 0.95),
    }


def run_measurement(page, url, n, mode):
    data = fixture(n, mode)

    def handle(route):
        path = route.request.url.split("/api/v1/")[1].split("?")[0]
        route.fulfill(json={"code": 0, "msg": "", "data": data.get(path, [])})

    page.route("**/api/v1/**", handle)
    started = time.time()
    page.goto(f"{url}/forward")
    page.get_by_test_id("network-path-view").wait_for(state="visible", timeout=30000)
    render_s = round(time.time() - started, 3)
    page.wait_for_timeout(500)
    metrics = page.evaluate("""() => ({
      dom: document.querySelectorAll('*').length,
      cards: document.querySelectorAll('[data-testid="network-rule-card"]').length,
      components: document.querySelectorAll('[data-testid="network-path-component"]').length,
      heap: performance.memory ? performance.memory.usedJSHeapSize : null,
      limitNotice: !!document.querySelector('[data-testid="network-render-limit-notice"]'),
    })""")
    globe = page.get_by_test_id("network-globe")
    globe_drag = measure_drag(page, globe.get_by_role("application"), globe.get_by_role("application").bounding_box(), -80, 0)
    t_switch = time.time()
    page.get_by_role("button", name="表格").click()
    page.wait_for_selector("main table", timeout=30000)
    table_ms = round((time.time() - t_switch) * 1000, 1)
    t_search = time.time()
    page.get_by_placeholder("搜索规则名称").fill("Rule 1")
    page.wait_for_timeout(50)
    search_ms = round((time.time() - t_search) * 1000, 1)
    page.get_by_placeholder("搜索规则名称").fill("")
    # Bound the grouped view and measure the drag frame gaps on the list.
    page.get_by_role("button", name="分组").click()
    page.locator("main .list-row").first.wait_for(state="visible", timeout=30000)
    rows = page.locator("main .list-row").count()
    handle_loc = page.locator('[aria-label="拖动排序"]').first
    handle_box = handle_loc.bounding_box()
    list_drag = None
    if handle_box:
        list_drag = measure_drag(page, handle_loc, handle_box, 0, 120)
    metrics.update({
        "rows": rows,
        "table_ms": table_ms,
        "search_fill_ms": search_ms,
        "globe_drag": globe_drag,
        "list_drag": list_drag,
    })
    page.unroute("**/api/v1/**")
    return {"n": n, "mode": mode, "render_s": render_s, **metrics}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--url", default="")
    parser.add_argument("--output", default="")
    parser.add_argument("--sizes", default="100,1000,10000")
    args = parser.parse_args()
    sizes = [int(x) for x in args.sizes.split(",")]
    server = None
    url = args.url
    if not url:
        root = Path(__file__).resolve().parents[2]
        port = free_port()
        server = subprocess.Popen(
            ["corepack", "pnpm", "exec", "vite", "--host", "127.0.0.1", "--port", str(port), "--strictPort"],
            cwd=root / "vite-frontend",
            stdout=subprocess.DEVNULL,
            stderr=subprocess.STDOUT,
            start_new_session=True,
        )
        url = f"http://127.0.0.1:{port}"
        deadline = time.time() + 20
        while time.time() < deadline:
            try:
                with socket.create_connection(("127.0.0.1", port), timeout=0.5):
                    break
            except OSError:
                time.sleep(0.1)
    results = []
    try:
        with sync_playwright() as p:
            browser = p.chromium.launch(headless=True, args=["--disable-gpu", "--disable-dev-shm-usage"])
            for n in sizes:
                for mode in ("concentrated", "dispersed"):
                    page = browser.new_page(viewport={"width": 1280, "height": 900})
                    results.append(run_measurement(page, url, n, mode))
                    page.close()
            browser.close()
    finally:
        if server is not None:
            server.terminate()
            try:
                server.wait(timeout=5)
            except Exception:
                server.kill()
    text = json.dumps(results, ensure_ascii=False, indent=2)
    if args.output:
        Path(args.output).write_text(text + "\n")
    print(text)


if __name__ == "__main__":
    main()
