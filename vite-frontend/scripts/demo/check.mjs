// Checks the built online demo the way a visitor sees it: serves the build
// under /flzx/demo/, opens every admin page in headless Chrome,
// and fails on page errors, pages that bounce to the login
// screen, and API calls the recording doesn't answer ("[demo] not
// recorded", see README.md). No dependencies: Chrome DevTools Protocol over
// Node's built-in WebSocket.
//
//   node scripts/demo/check.mjs <demo build dir>
//   CHROME=/path/to/chrome to pick the browser.
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

const dir = path.resolve(process.argv[2] || "dist-demo");
const BASE = "/flzx/demo/";
const ADMIN_PAGES = ["dashboard", "node", "forward", "tunnel", "config", "profile"];
const SETTLE_MS = 2500;

const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon", ".json": "application/json", ".woff2": "font/woff2" };
const server = http.createServer((req, res) => {
  const url = decodeURIComponent(req.url.split("?")[0]);
  if (!url.startsWith(BASE)) return res.writeHead(404).end();
  let file = path.join(dir, url.slice(BASE.length));
  if (!file.startsWith(dir)) return res.writeHead(403).end();
  if (fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, "index.html");
  if (!fs.existsSync(file)) return res.writeHead(404).end();
  res.writeHead(200, { "Content-Type": TYPES[path.extname(file)] || "application/octet-stream" });
  fs.createReadStream(file).pipe(res);
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const origin = `http://127.0.0.1:${server.address().port}`;

const onPath = (bin) => (process.env.PATH || "").split(path.delimiter).some((d) => fs.existsSync(path.join(d, bin)));
const chromeBin = process.env.CHROME || ["google-chrome", "chromium", "chromium-browser"].find(onPath) || "google-chrome";
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "demo-check-"));
const chrome = spawn(chromeBin, ["--headless=new", "--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage",
  "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--window-size=1366,900", "about:blank"]);
const wsURL = await new Promise((resolve, reject) => {
  let err = "";
  chrome.stderr.on("data", (d) => {
    err += d;
    const m = err.match(/DevTools listening on (ws:\/\/\S+)/);
    if (m) resolve(m[1]);
  });
  chrome.on("exit", (code) => reject(new Error(`chrome exited (${code}): ${err}`)));
  setTimeout(() => reject(new Error("chrome did not start")), 30000);
});

const ws = new WebSocket(wsURL);
await new Promise((r) => ws.addEventListener("open", r, { once: true }));
let nextId = 0;
const pending = new Map();
const listeners = [];
ws.addEventListener("message", (ev) => {
  const msg = JSON.parse(ev.data);
  if (msg.id && pending.has(msg.id)) {
    const { resolve, reject } = pending.get(msg.id);
    pending.delete(msg.id);
    msg.error ? reject(new Error(msg.error.message)) : resolve(msg.result);
  } else if (msg.method) {
    for (const l of listeners) l(msg);
  }
});
const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
  const id = ++nextId;
  pending.set(id, { resolve, reject });
  ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const { targetId } = await send("Target.createTarget", { url: "about:blank" });
const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
const page = (method, params) => send(method, params, sessionId);
await page("Page.enable");
await page("Runtime.enable");

let current = "";
const problems = [];
const notes = [];
listeners.push((msg) => {
  if (msg.sessionId !== sessionId) return;
  if (msg.method === "Runtime.exceptionThrown") {
    const d = msg.params.exceptionDetails;
    problems.push(`${current}: page error: ${d.exception?.description?.split("\n")[0] || d.text}`);
  }
  if (msg.method === "Runtime.consoleAPICalled") {
    const text = msg.params.args.map((a) => a.value ?? a.description ?? "").join(" ");
    if (text.startsWith("[demo] not recorded")) problems.push(`${current}: ${text}`);
    else if (msg.params.type === "error") notes.push(`${current}: console.error: ${text.slice(0, 200)}`);
  }
});
const evaluate = async (expression) => (await page("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true })).result.value;

async function visit(role, route) {
  current = `${role} #/${route}`;
  await page("Page.navigate", { url: `${origin}${BASE}#/${route}` });
  await sleep(SETTLE_MS);
  const state = await evaluate(`({ hash: location.hash, text: document.body.innerText.length })`);
  if (!state.hash.startsWith(`#/${route}`)) problems.push(`${current}: ended up at ${state.hash} (signed out?)`);
  else if (state.text < 40) problems.push(`${current}: blank page`);
}

current = "admin (first load)";
await page("Page.navigate", { url: `${origin}${BASE}` });
await sleep(SETTLE_MS);
for (const r of ADMIN_PAGES) {
  await visit("admin", r);
  await page("Emulation.setDeviceMetricsOverride", { width: 2048, height: 984, deviceScaleFactor: 1, mobile: false });
  const fits = await evaluate(`(async () => {
    await new Promise(requestAnimationFrame);
    const main = document.querySelector("main.admin-canvas");
    const title = main?.querySelector("h1");
    if (!title || main.scrollWidth > main.clientWidth + 1) return false;
    const inset = title.getBoundingClientRect().left - main.getBoundingClientRect().left;
    return inset > 0 && inset < main.clientWidth * 0.05;
  })()`);
  if (!fits) problems.push(`${current}: wide layout overflows or leaves excessive margins`);
  if (r === "dashboard") {
    const globeState = await evaluate(`(async () => {
      const globe = document.querySelector('[data-testid="network-globe"]');
      const map = globe?.querySelector('[data-testid="network-map"]');
      const markers = [...(map?.querySelectorAll('[data-globe-marker-type]') || [])]
        .filter(btn => getComputedStyle(btn).visibility === 'visible')
        .map(btn => ({
          code: btn.dataset.globeRegion || btn.dataset.globeExternalMarker,
          type: btn.dataset.globeMarkerType,
          status: btn.dataset.globeMarkerStatus,
          dot: !!btn.querySelector('[data-globe-marker-dot]'),
          halo: !!btn.querySelector('[data-globe-marker-halo]'),
          ripple: !!btn.querySelector('[data-globe-marker-ring]'),
          diamond: !!btn.querySelector('[data-globe-external-diamond]'),
        }));
      const externalMarkers = markers.filter(marker => marker.type === 'external');
      const dualMarkers = ['HK', 'US'].reduce((count, code) => count + markers.filter(marker => marker.code === code).length, 0);
      const mapCenter = map?.dataset.mapCenter;
      const hasCanvas = !!globe?.querySelector('canvas');
      const text = globe?.innerText || '';
      const legend = globe?.querySelector('[data-testid="globe-legend"]')?.innerText || '';
      const select = globe?.querySelector('select');
      let externalOk = false;
      if (select) {
        select.value = 'region:HK';
        select.dispatchEvent(new Event('change', { bubbles: true }));
        await new Promise(resolve => setTimeout(resolve, 300));
        const details = globe.querySelector('[data-testid="globe-region-details"]');
        const nodes = details?.querySelectorAll('[data-testid="globe-external-node"]') || [];
        externalOk = nodes.length === 1 && (details?.innerText || '').includes('203.0.113.50') &&
          (details?.innerText || '').includes('8080');
        globe.querySelector('button[aria-label="清除地图筛选"]')?.click();
        await new Promise(resolve => setTimeout(resolve, 150));
      }
      const landPaths = [...(map?.querySelectorAll('[data-map-layer="land"] path') || [])];
      const inLand = (x, y) => {
        const point = new DOMPoint(x, y);
        return landPaths.some(path => path.isPointInFill && path.isPointInFill(point));
      };
      const landOk = landPaths.length >= 100 && inLand(443.6, 162.9) &&
        inLand(727.1, 167.9) && !inLand(611.1, 270);
      const resetButton = globe?.querySelector('[data-testid="globe-map-reset"]');
      const resetBox = resetButton?.getBoundingClientRect();
      const resetVisible = !!resetBox && resetBox.width > 0 && resetBox.height > 0 &&
        !!map && resetBox.top >= map.getBoundingClientRect().top - 1 &&
        resetBox.bottom <= map.getBoundingClientRect().bottom + 1;
      const usMarker = map?.querySelector('[data-globe-region="US"]');
      let markerFilterOk = true;
      if (usMarker) {
        usMarker.click();
        await new Promise(resolve => setTimeout(resolve, 150));
        const details = globe.querySelector('[data-testid="globe-region-details"]');
        markerFilterOk = !!details && (details.innerText || '').includes('美国');
        globe.querySelector('button[aria-label="清除地图筛选"]')?.click();
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      const routeToggle = globe?.querySelector('[data-testid="globe-toggle-routes"]');
      const routeLegend = globe?.querySelector('[data-testid="globe-route-legend"]')?.innerText || '';
      const routesBefore = globe?.querySelectorAll('[data-globe-route]').length || 0;
      let routesShown = 0;
      let routesClosed = 0;
      let routeKeys = [];
      let pacificOk = false;
      let badgesSeparated = true;
      if (routeToggle) {
        routeToggle.click();
        await new Promise(resolve => setTimeout(resolve, 150));
        await new Promise(resolve => setTimeout(resolve, 400));
        const routes = [...globe.querySelectorAll('[data-globe-route]')];
        routesShown = routes.length;
        routeKeys = routes.map(el => el.dataset.globeRoute).sort();
        const path = globe.querySelector('[data-globe-route-path="CN>US"]')?.getAttribute('d') || '';
        const xs = (path.match(/-?[0-9]+(?:[.][0-9]+)?/g) || []).map(Number).filter((_, index) => index % 2 === 0);
        pacificOk = path.length > 50 && !path.includes('NaN') && xs.length > 10 &&
          xs.every(x => x >= 0 && x <= 1000) && Math.min(...xs) < 450 && Math.max(...xs) > 500;
        const badgeBoxes = [...globe.querySelectorAll('[data-globe-line]')]
          .map(el => el.getBoundingClientRect());
        for (let i = 0; i < badgeBoxes.length; i += 1) {
          for (let j = i + 1; j < badgeBoxes.length; j += 1) {
            const a = badgeBoxes[i];
            const b = badgeBoxes[j];
            const overlapX = Math.min(a.right, b.right) - Math.max(a.left, b.left);
            const overlapY = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
            if (overlapX > 0.5 && overlapY > 0.5) badgesSeparated = false;
          }
        }
        routeToggle.click();
        await new Promise(resolve => setTimeout(resolve, 150));
        routesClosed = globe.querySelectorAll('[data-globe-route]').length;
      }
      return { text, markers, externalMarkers, dualMarkers, mapCenter, hasCanvas, mapOk: !!map, externalOk, legend, routeLegend, routesBefore, routesShown, routesClosed, routeKeys, pacificOk, landOk, resetVisible, markerFilterOk, badgesSeparated };
    })()`);
    if (!globeState.text.includes("6 台服务器 · 5 个地区 · 2 个外部节点")) {
      problems.push(`${current}: expected 6 managed servers, 5 regions and 2 external nodes`);
    }
    if (!globeState.legend.includes("服务器地区") || !globeState.legend.includes("外部节点")) {
      problems.push(`${current}: map legend missing`);
    }
    if (!globeState.mapOk || globeState.mapCenter !== "160" || globeState.hasCanvas ||
        globeState.markers.length !== 5 ||
        !globeState.markers.every(marker => marker.type === "managed" && marker.dot && marker.halo && marker.status && !marker.ripple && !marker.diamond)) {
      problems.push(`${current}: static region markers missing or not rendered`);
    }
    if (globeState.externalMarkers.length !== 0 || globeState.dualMarkers !== 2) {
      problems.push(`${current}: expected one merged marker per region without separate external markers`);
    }
    if (!globeState.externalOk) problems.push(`${current}: external node details missing in region panel`);
    if (globeState.routesBefore !== 0 || globeState.routesShown !== 5 ||
        globeState.routesClosed !== 0 ||
        globeState.routeKeys.join(",") !== "CN>HK,CN>JP,CN>SG,CN>US,HK>US" ||
        !globeState.pacificOk) {
      problems.push(`${current}: route toggle or Pacific arc mismatch (${globeState.routesBefore}/${globeState.routesShown}/${globeState.routesClosed}; ${globeState.routeKeys.join(",")})`);
    }
    if (!globeState.landOk) problems.push(`${current}: projected land geometry land/sea mismatch`);
    if (!globeState.resetVisible) problems.push(`${current}: visible map reset entry missing`);
    if (!globeState.markerFilterOk) problems.push(`${current}: region marker selection mismatch`);
    if (!globeState.badgesSeparated) problems.push(`${current}: dense route badges overlap`);
    for (const label of ["成功", "失败", "无有效结果", "暂停", "混合"]) {
      if (!globeState.routeLegend.includes(label)) {
        problems.push(`${current}: route status legend missing ${label}`);
        break;
      }
    }
  }
  if (r === "forward") {
    const pathReady = await evaluate(`!!document.querySelector('[data-testid="network-path-view"]')`);
    if (!pathReady) problems.push(`${current}: complete path view did not render`);
    const pathLabels = await evaluate(`[...document.querySelectorAll('[data-testid="network-branch-target-type"]')].map(el => el.innerText.trim())`);
    if (!pathLabels.includes("服务器") || !pathLabels.includes("外部节点")) {
      problems.push(`${current}: complete path target type labels missing`);
    }
    const firstPhasePath = await evaluate(`(async () => {
      const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
      const path = [...document.querySelectorAll('[data-testid="network-linear-path"]')]
        .find(el => el.innerText.includes("杭州到 IX") && el.innerText.includes("香港到日本"));
      if (!path) return 'two-rule example missing';
      const addresses = [
        "192.0.2.10:10450",
        "198.51.100.20:10450",
        "198.51.100.30:32443",
        "203.0.113.40:32443",
      ];
      if (!addresses.every(address => path.innerText.includes(address))) return 'path address missing';
      const manual = [...path.querySelectorAll('[data-testid="network-manual-link"]')]
        .find(el => el.getAttribute("aria-label") === "端口已互联 198.51.100.20:10450 → 198.51.100.30:32443");
      if (!manual) return 'manual connector endpoints mismatch';
      const first = path.querySelector('[data-testid="network-path-segment"][data-forward-id="7"]');
      const second = path.querySelector('[data-testid="network-path-segment"][data-forward-id="8"]');
      if (first?.querySelector('[data-testid="segment-latency-status"]')?.innerText.trim() !== "35 ms") return 'first segment latency mismatch';
      if (second?.querySelector('[data-testid="segment-latency-status"]')?.innerText.trim() !== "48 ms") return 'second segment latency mismatch';
      if (path.innerText.includes("83 ms")) return 'combined latency shown for separate segments';
      for (const name of ["杭州到 IX", "香港到日本"]) {
        const open = path.querySelector('button[aria-label="打开规则 ' + name + '"]');
        if (!open) return 'rule action missing: ' + name;
        open.click();
        await sleep(250);
        if (!document.querySelector('[role="dialog"]')?.innerText.includes(name)) return 'rule did not open: ' + name;
        document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
        await sleep(250);
      }
      return 'ok';
    })()`);
    if (firstPhasePath !== "ok") problems.push(`${current}: first-phase path example failed: ${firstPhasePath}`);
    const grouped = await evaluate(`(() => {
      const button = [...document.querySelectorAll("button")].find(el => el.getAttribute("aria-label") === "分组");
      button?.click();
      return !!button;
    })()`);
    if (!grouped) problems.push(`${current}: grouped view switch missing`);
    await sleep(350);
    const firstPhaseGrouped = await evaluate(`(async () => {
      const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
      const findSummary = () => document.querySelector('main .list-row [data-testid="forward-latency-summary"][data-forward-id="9"]');
      const summary = findSummary();
      const row = summary?.closest(".list-row");
      if (!summary || !row?.innerText.includes("日本到西雅图")) return 'grouped rule example missing';
      const count = (text, value) => text.split(value).length - 1;
      const text = summary.innerText;
      const source = "192.0.2.50:22443";
      const target = "[2001:db8::17e]:22443";
      const segments = summary.querySelectorAll('[data-testid="forward-latency-segment"]');
      const statuses = summary.querySelectorAll('[data-testid="segment-latency-status"]');
      const refresh = summary.querySelectorAll('[data-testid="segment-latency-refresh"]');
      if (segments.length !== 1 || count(text, source) !== 1 || count(text, target) !== 1) return 'endpoint pair is duplicated or missing';
      if (statuses.length !== 1 || statuses[0].innerText.trim() !== "83 ms" || refresh.length !== 1) return 'independent latency or refresh missing';
      if (refresh[0].tagName !== "BUTTON" || !refresh[0].contains(statuses[0]) || !refresh[0].getAttribute("aria-label")?.includes("刷新延迟") || refresh[0].hasAttribute("title")) return 'latency status is not the accessible refresh button';
      refresh[0].click();
      for (let i = 0; i < 25 && findSummary()?.querySelector('[data-testid="segment-latency-refresh"]')?.getAttribute("aria-busy") === "true"; i++) await sleep(100);
      const after = findSummary();
      if (!after?.isConnected || document.querySelector('[role="dialog"]')) return 'refresh opened rule details or removed the row';
      if (after.querySelectorAll('[data-testid="forward-latency-segment"]').length !== 1 ||
          after.querySelectorAll('[data-testid="segment-latency-status"]')[0]?.innerText.trim() !== "83 ms") return 'latency changed after refresh';
      return 'ok';
    })()`);
    if (firstPhaseGrouped !== "ok") problems.push(`${current}: first-phase grouped example failed: ${firstPhaseGrouped}`);
    const centered = await evaluate(`(() => {
      const rows = [...document.querySelectorAll("main .list-row")];
      if (!rows.length) return false;
      for (const row of rows) {
        const content = row.querySelector('[data-testid="forward-latency-summary"], [data-testid="forward-latency-endpoint"]');
        if (!content) return false;
        const bounds = row.getBoundingClientRect();
        const box = content.getBoundingClientRect();
        if (Math.abs(box.left + box.right - bounds.left - bounds.right) > 2) return false;
        for (const segment of content.querySelectorAll('[data-testid="forward-latency-segment"][data-segment-id]')) {
          const copies = [...segment.querySelectorAll('button[aria-label^="复制地址 "]')];
          const latency = segment.querySelector('[data-testid="segment-latency"]');
          const refresh = latency?.querySelector('[data-testid="segment-latency-refresh"]');
          const arrow = segment.querySelector('[data-testid="forward-latency-arrow"]');
          if (copies.length !== 2 || !latency || !refresh || !arrow || !arrow.contains(latency)) return false;
          const [source, target] = copies;
          if (!(source.compareDocumentPosition(arrow) & Node.DOCUMENT_POSITION_FOLLOWING) ||
              !(arrow.compareDocumentPosition(target) & Node.DOCUMENT_POSITION_FOLLOWING)) return false;
          const boxes = [source, latency, target].map(element => element.getBoundingClientRect());
          if (boxes.some(box => box.width <= 0 || box.height <= 0)) return false;
          for (let index = 0; index < boxes.length; index++) {
            for (const next of boxes.slice(index + 1)) {
              const box = boxes[index];
              if (box.left < next.right - 0.5 && next.left < box.right - 0.5 &&
                  box.top < next.bottom - 0.5 && next.top < box.bottom - 0.5) return false;
            }
          }
          const arrowBox = arrow.getBoundingClientRect();
          if (arrowBox.width <= 0 || arrowBox.height <= 0 ||
              arrowBox.left < boxes[0].right - 0.5 || arrowBox.right > boxes[2].left + 0.5) return false;
        }
      }
      return true;
    })()`);
    if (!centered) problems.push(`${current}: endpoints should stay together at the center of the row`);
    const controlsSeparated = await evaluate(`(() => {
      for (const row of document.querySelectorAll("main .list-row")) {
        const traffic = row.querySelector('button[aria-label^="查看"]');
        const toggle = row.querySelector('[role="switch"]');
        if (!traffic || !toggle) continue;
        const a = traffic.getBoundingClientRect();
        const b = toggle.getBoundingClientRect();
        if (a.left < b.right - 0.5 && b.left < a.right - 0.5 &&
            a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5) return false;
      }
      return true;
    })()`);
    if (!controlsSeparated) problems.push(`${current}: traffic overlaps the rule switch`);
  }
  await page("Emulation.clearDeviceMetricsOverride");
}

// 1.1.1 demo scenario: mark and unmark a manual port link from the forward page.
await page("Emulation.setDeviceMetricsOverride", { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
await visit("admin", "forward");
const portLinkFlow = await evaluate(`(async () => {
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  const buttons = () => [...document.querySelectorAll('button')];
  buttons().find(b => b.getAttribute('aria-label') === '完整路径')?.click();
  await sleep(400);
  const existingLabels = [...document.querySelectorAll('[data-testid="network-manual-link"]')]
    .map(el => el.getAttribute('aria-label'));
  if (existingLabels.length !== 3) return 'expected 3 existing manual links, found ' + existingLabels.length;
  const open = document.querySelector('button[aria-label="打开规则 小明 · 家里 NAS"]');
  if (!open) return 'missing rule action';
  open.click();
  await sleep(400);
  const mark = buttons().find(b => b.innerText.trim() === '标记端口已互联');
  if (!mark) return 'missing mark action';
  mark.click();
  await sleep(500);
  const modal = document.querySelector('[data-testid="port-link-modal"]');
  if (!modal) return 'missing port-link modal';
  const target = modal.querySelector('[data-testid="port-link-current-target"]')?.innerText || '';
  if (!target.includes('203.0.113.50:8080')) return 'unexpected target ' + target;
  const candidate = [...modal.querySelectorAll('[data-testid="port-link-candidate"]')]
    .find(el => el.innerText.includes('上海移动 → 香港'));
  if (!candidate) return 'candidate missing';
  const candidateAddress = candidate.innerText.split('\\n').at(-1).trim();
  if (candidateAddress !== '192.0.2.21:31001') return 'unexpected candidate address ' + candidateAddress;
  candidate.click();
  await sleep(100);
  const confirm = buttons().find(b => b.innerText.trim() === '确认标记');
  if (!confirm || confirm.disabled) return 'confirm unavailable';
  confirm.click();
  const addedLabel = '端口已互联 203.0.113.50:8080 → ' + candidateAddress;
  const findAdded = () => [...document.querySelectorAll('[data-testid="network-manual-link"]')]
    .find(el => el.getAttribute('aria-label') === addedLabel);
  for (let i = 0; i < 25 && !findAdded(); i++) await sleep(100);
  const links = [...document.querySelectorAll('[data-testid="network-manual-link"]')];
  if (links.length !== existingLabels.length + 1) return 'manual link count after add ' + links.length;
  if (!existingLabels.every(label => links.some(el => el.getAttribute('aria-label') === label))) return 'existing manual links changed after add';
  const added = findAdded();
  if (!added || links.filter(el => el.getAttribute('aria-label') === addedLabel).length !== 1) return 'new manual link target missing or duplicated';
  added.click();
  await sleep(250);
  const detail = document.querySelector('[data-testid="network-manual-link-detail"]');
  if (!detail || !detail.innerText.includes('端口已互联') || !detail.innerText.includes('203.0.113.50:8080') || !detail.innerText.includes(candidateAddress)) return 'connector detail target mismatch';
  const unmark = buttons().find(b => b.innerText.trim() === '解除标记');
  if (!unmark) return 'unmark action missing';
  unmark.click();
  await sleep(300);
  const confirmUnmark = [...document.querySelectorAll('[role="dialog"] button')]
    .find(b => b.innerText.trim() === '解除标记');
  if (!confirmUnmark) return 'unmark confirmation missing';
  if (!document.querySelector('[role="dialog"]')?.innerText.includes('203.0.113.50:8080') ||
      !document.querySelector('[role="dialog"]')?.innerText.includes(candidateAddress)) return 'unmark confirmation target mismatch';
  confirmUnmark.click();
  for (let i = 0; i < 25 && findAdded(); i++) await sleep(100);
  const remaining = [...document.querySelectorAll('[data-testid="network-manual-link"]')];
  if (findAdded()) return 'new manual link remained after unmark';
  if (remaining.length !== existingLabels.length) return 'manual link count after unmark ' + remaining.length;
  return existingLabels.every(label => remaining.some(el => el.getAttribute('aria-label') === label)) ? 'ok' : 'existing manual links changed after unmark';
})()`);
if (portLinkFlow !== "ok") problems.push(`admin #/forward: demo port-link flow failed: ${portLinkFlow}`);

// Forward target IX entry label: mark/unmark from the existing rule detail and
// show the descriptive label beside the snapshot target type in complete path.
const targetLabelFlow = await evaluate(`(async () => {
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  const buttons = () => [...document.querySelectorAll('button')];
  const ixTargets = () => [...document.querySelectorAll('[data-testid="network-branch-target-ix"]')]
    .map(el => {
      const holder = el.closest('[data-testid="network-branch"], [data-testid="network-path-node"]');
      const target = holder?.querySelector('[data-testid="network-branch-target"]') ||
        holder?.querySelector('button[aria-label^="复制地址 "]');
      return target?.innerText.trim() || '';
    })
    .sort();
  const existingIxTargets = ixTargets();
  const openButton = () => document.querySelector('button[aria-label="打开规则 小明 · 家里 NAS"]');
  const findTargetView = () => [...document.querySelectorAll('[data-testid="network-branch"], [data-testid="network-path-node"]')]
    .find(el => {
      const target = el.querySelector('[data-testid="network-branch-target"]') ||
        el.querySelector('button[aria-label^="复制地址 "]');
      return target?.innerText.includes('203.0.113.50:8080');
    });
  const escape = async () => {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await sleep(350);
  };
  if (!openButton()) {
    buttons().find(b => b.getAttribute('aria-label') === '完整路径')?.click();
    await sleep(400);
  }
  if (!openButton()) return 'missing rule action';
  openButton().click();
  await sleep(400);
  const findRow = () => [...document.querySelectorAll('[data-testid="forward-target-row"]')]
    .find(el => el.innerText.includes('203.0.113.50:8080'));
  const row = findRow();
  if (!row) return 'missing target row';
  const toggle = row.querySelector('[data-testid="forward-target-ix-toggle"]');
  if (!toggle || toggle.innerText.trim() !== '标记 IX 入口') return 'unexpected initial toggle';
  toggle.click();
  for (let i = 0; i < 25 && !findTargetView()?.querySelector('[data-testid="network-branch-target-ix"]'); i++) await sleep(100);
  const targetView = findTargetView();
  const mark = targetView?.querySelector('[data-testid="network-branch-target-ix"]');
  if (!mark || mark.innerText.trim() !== 'IX 入口') return 'target IX label missing';
  if (ixTargets().length !== existingIxTargets.length + 1) return 'unexpected total IX label count ' + ixTargets().length;
  await escape();
  const savedTargetView = findTargetView();
  if (!savedTargetView) return 'missing target path node';
  const type = savedTargetView.querySelector('[data-testid="network-branch-target-type"]')?.innerText.trim();
  if (type !== '外部节点') return 'unexpected target type ' + type;
  if (!savedTargetView.querySelector('[data-testid="network-branch-target-ix"]')) return 'ix label not beside target';
  openButton().click();
  await sleep(400);
  const toggleAgain = findRow()?.querySelector('[data-testid="forward-target-ix-toggle"]');
  if (!toggleAgain || toggleAgain.innerText.trim() !== '取消 IX 入口') return 'toggle did not reflect saved label';
  toggleAgain.click();
  for (let i = 0; i < 25 && findTargetView()?.querySelector('[data-testid="network-branch-target-ix"]'); i++) await sleep(100);
  await escape();
  const remainingTargetView = findTargetView();
  const remainingIxTargets = ixTargets();
  if (remainingTargetView?.querySelector('[data-testid="network-branch-target-ix"]')) return 'target IX label remained';
  return JSON.stringify(remainingIxTargets) === JSON.stringify(existingIxTargets) ? 'ok' : 'existing IX labels changed';
})()`);
if (targetLabelFlow !== "ok") problems.push(`admin #/forward: demo target label flow failed: ${targetLabelFlow}`);
await page("Emulation.clearDeviceMetricsOverride");

// A toolbar can fit the viewport while its actual text field shrinks to zero.
// Check it with the clear button present, then verify the wide table can scroll.
await page("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
await visit("mobile", "dashboard");
// The demo has two upcoming renewals and an earlier, dismissed reminder.
const remindersUsable = await evaluate(`(async () => {
  const trigger = document.querySelector('button[title="到期提醒"]');
  if (!trigger || trigger.innerText.trim() !== "2") return false;
  const wait = () => new Promise(resolve => setTimeout(resolve, 350));
  const key = key => document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
  trigger.focus();
  key("ArrowDown");
  await wait();
  const menu = document.querySelector('[role="menu"][aria-label="到期提醒"]');
  const items = menu?.querySelectorAll('[role="menuitem"]');
  const rect = menu?.getBoundingClientRect();
  const ok = items?.length === 2 && items[0].innerText.includes("日本 东京") &&
    items[1].innerText.includes("香港 HKT") && rect.left >= 0 && rect.right <= innerWidth;
  key("Escape");
  await wait();
  return ok && !menu.isConnected && document.activeElement === trigger;
})()`);
if (!remindersUsable) problems.push("mobile dashboard: reminder count, order, bounds or focus restoration failed");
const chartUsable = await evaluate(`(async () => {
  const chart = document.querySelector('[role="group"][aria-label="近 24 小时流量"]');
  const preview = [...document.querySelectorAll("main button")].find(b => b.innerText.includes("近 24 小时流量"));
  if (!chart || !preview?.offsetWidth) return false;
  preview.click();
  if (!document.activeElement.contains(chart) || document.activeElement === document.body) return false;
  const bars = [...chart.querySelectorAll("button")];
  const entry = bars.filter(b => b.tabIndex === 0);
  if (bars.length !== 24 || entry.length !== 1) return false;
  entry[0].focus();
  for (const [key, index] of [["Home", 0], ["ArrowRight", 1], ["End", 23], ["ArrowLeft", 22]]) {
    document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
    await new Promise(requestAnimationFrame);
    if (document.activeElement !== bars[index]) return false;
  }
  return true;
})()`);
if (!chartUsable) problems.push("mobile dashboard: hourly chart shortcut or keyboard navigation failed");

// Open the actual edit dialog via a renewal reminder, then exercise the
// responsive layout and each independent switch without saving the draft.
async function openFilterDialog() {
  return evaluate(`(async () => {
    const trigger = document.querySelector('button[title="到期提醒"]');
    if (!trigger) return false;
    trigger.focus();
    trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    await new Promise(resolve => setTimeout(resolve, 350));
    const item = document.querySelector('[aria-label="到期提醒"][role="menu"] [role="menuitem"]');
    if (!item) return false;
    item.click();
    return true;
  })()`);
}
for (const width of [390, 1366]) {
  await page("Emulation.setDeviceMetricsOverride", { width, height: 844, deviceScaleFactor: 1, mobile: width < 640 });
  if (width >= 640) await visit("desktop", "dashboard");
  const filterOpened = await openFilterDialog();
  await sleep(SETTLE_MS);
  const result = await evaluate(`(async () => {
    const frame = () => new Promise(requestAnimationFrame);
    await frame();
    const switches = ["HTTP", "TLS", "SOCKS"].map(name =>
      document.querySelector('[role="dialog"] [role="switch"][aria-label="屏蔽 ' + name + '"]'));
    if (!switches.every(el => el?.offsetWidth && !el.disabled)) return "switch missing or disabled";
    const boxes = switches.map(el => el.closest("label").getBoundingClientRect());
    if (boxes.some(b => b.left < 0 || b.right > innerWidth)) return "horizontal overflow";
    if ((boxes[0].top === boxes[1].top) !== (innerWidth >= 640)) return "wrong column count";
    const selected = () => switches.filter(el => el.getAttribute("aria-checked") === "true");
    for (const el of switches) {
      el.closest("label").click();
      await frame();
      if (selected().length !== 1 || selected()[0] !== el) return "independent selection";
      if (el.id.endsWith("Tls") && !document.body.innerText.includes("HTTPS")) return "TLS warning";
      el.click();
      await frame();
      if (selected().length) return "reset";
    }
    return "ok";
  })()`);
  if (!filterOpened || result !== "ok") problems.push(`node protocol switches at ${width}px: ${result}`);
  if (width === 390 && result === "ok") {
    await evaluate(`document.querySelector("#node-blockTls").click()`);
    await sleep(100);
    await page("Emulation.setDeviceMetricsOverride", { width: 1366, height: 844, deviceScaleFactor: 1, mobile: false });
    await sleep(350);
    const kept = await evaluate(`document.querySelector("#node-blockTls")?.getAttribute("aria-checked") === "true"`);
    if (!kept) problems.push("node: changing viewport lost an unsaved TLS selection");
  }
  await evaluate(`[...document.querySelectorAll('[role="dialog"] button')].find(b => b.innerText.trim() === '取消')?.click()`);
  await sleep(350);
}
await page("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
await visit("mobile", "node");
const focused = await evaluate(`(() => {
  const input = document.querySelector(".page-search input");
  input?.focus();
  return !!input && document.activeElement === input;
})()`);
if (!focused) problems.push("mobile node: search field missing");
else {
  await page("Input.insertText", { text: "203.0.113.11" });
  const fits = await evaluate(`(() => {
    const input = document.querySelector(".page-search input");
    return input?.value === "203.0.113.11" && input.clientWidth > 0 && input.scrollWidth <= input.clientWidth + 1;
  })()`);
  if (!fits) problems.push("mobile node: search query clipped");
  const cleared = await evaluate(`(async () => {
    const button = document.querySelector(".page-search button");
    button?.focus();
    button?.click();
    await new Promise(requestAnimationFrame);
    const input = document.querySelector(".page-search input");
    return input?.value === "" && document.activeElement === input;
  })()`);
  if (!cleared) problems.push("mobile node: clear did not return focus to search");
}
await visit("mobile", "forward");
await evaluate(`[...document.querySelectorAll("button")].find(el => el.getAttribute("aria-label") === "完整路径")?.click()`);
await sleep(350);
const mobilePath = await evaluate(`!!document.querySelector('[data-testid="network-path-view"]')`);
if (!mobilePath) problems.push("mobile forward: complete path view did not render");
await evaluate(`[...document.querySelectorAll("button")].find(el => el.getAttribute("aria-label") === "分组")?.click()`);
await sleep(350);
const rowsFit = await evaluate(`(() => {
  const rows = document.querySelectorAll(".list-row");
  return rows.length > 0 && [...rows].every(row =>
    row.getBoundingClientRect().right <= innerWidth &&
    [...row.querySelectorAll("span, div, button")].every(el => !el.clientWidth || el.scrollWidth <= el.clientWidth + 1));
})()`);
if (!rowsFit) problems.push("mobile forward: missing or clipped rule data");
const restored = await evaluate(`(async () => {
  const row = document.querySelector(".list-row");
  if (!row) return false;
  row.focus();
  row.click();
  await new Promise(resolve => setTimeout(resolve, 350));
  if (!document.querySelector('[role="dialog"]')?.contains(document.activeElement)) return false;
  document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  await new Promise(resolve => setTimeout(resolve, 350));
  return !document.querySelector('[role="dialog"]') && document.activeElement === row;
})()`);
if (!restored) problems.push("mobile forward: rule details did not restore focus");
await evaluate('document.querySelector(\'button[aria-label="表格"]\')?.click()');
await sleep(350);
const tableFits = await evaluate(`(() => {
  const container = document.querySelector("main table")?.parentElement;
  if (!container) return false;
  if (container.scrollWidth <= container.clientWidth) return true;
  container.scrollLeft = 80;
  return container.scrollLeft > 0 && ["auto", "scroll"].includes(getComputedStyle(container).overflowX);
})()`);
if (!tableFits) problems.push("mobile forward: table cannot scroll");

await visit("mobile", "config?section=notifications");
const alertsReadOnly = await evaluate(`(() => {
  const labels = ["服务器离线", "服务器恢复", "流量统计异常", "Realm 运行异常"];
  return labels.every(name => {
    const el = document.querySelector('#config-notifications [role="switch"][aria-label="' + name + '"]');
    return el?.offsetWidth && el.disabled && el.getAttribute("aria-checked") === "false";
  });
})()`);
if (!alertsReadOnly) problems.push("mobile notifications: operations alerts should be visible, off and read-only");

await visit("mobile", "config?section=appearance");
for (const mode of ["dark", "light", "system"]) {
  const applied = await evaluate(`(async () => {
    const choice = document.querySelector('input[name="appearance-mode"][value="${mode}"]');
    choice?.click();
    await new Promise(requestAnimationFrame);
    const dark = "${mode}" === "system" ? matchMedia("(prefers-color-scheme: dark)").matches : "${mode}" === "dark";
    return choice?.checked && document.documentElement.classList.contains("dark") === dark;
  })()`);
  if (!applied) problems.push(`mobile appearance: failed to apply ${mode}`);
}
await page("Emulation.clearDeviceMetricsOverride");

for (const n of notes) console.log(`note  ${n}`);
for (const p of problems) console.log(`FAIL  ${p}`);
console.log(problems.length
  ? `\n${problems.length} problem(s). Recording missing for new pages? See scripts/demo/README.md.`
  : `demo ok: ${ADMIN_PAGES.length} admin pages`);

// Chrome keeps writing its profile until it has exited; clean up after
// that, and never let cleanup decide the result.
ws.close();
server.close();
await new Promise((r) => {
  chrome.once("exit", r);
  chrome.kill();
  setTimeout(r, 5000);
});
try {
  fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
} catch {
  // a leftover temp directory is harmless
}
process.exit(problems.length ? 1 : 0);
