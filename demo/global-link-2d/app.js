(() => {
  'use strict';

  const SVG_NS = 'http://www.w3.org/2000/svg';
  const W = 1000;
  const H = 480;
  const LAT_MIN = -70;
  const LAT_MAX = 90;
  // Pacific-centered map: left edge is 20°W, center is 160°E (near the date line).
  const MAP_WEST = -20;

  const normalizeMapLon = (lon) => {
    let offset = (lon - MAP_WEST) % 360;
    if (offset < 0) offset += 360;
    return MAP_WEST + offset;
  };

  const project = (lon, lat) => {
    const mapLon = normalizeMapLon(lon);
    return [
      ((mapLon - MAP_WEST) / 360) * W,
      ((LAT_MAX - lat) / (LAT_MAX - LAT_MIN)) * H,
    ];
  };

  const escapeHtml = (value) => String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

  /* ------------------------------------------------------------------ *
   * Mock data
   * ------------------------------------------------------------------ */

  const FLAGS = {
    hk: 'flags/hk.svg',
    jp: 'flags/jp.svg',
    sg: 'flags/sg.svg',
    us: 'flags/us.svg',
    de: 'flags/de.svg',
    au: 'flags/au.svg',
  };

  const REGIONS = [
    { id: 'hk', code: 'HK', name: '香港', flag: FLAGS.hk, lon: 114.17, lat: 22.32, serverIds: ['hk-bgp', 'hk-cmi'] },
    { id: 'jp', code: 'JP', name: '东京', flag: FLAGS.jp, lon: 139.69, lat: 35.68, serverIds: ['jp-01'] },
    { id: 'sg', code: 'SG', name: '新加坡', flag: FLAGS.sg, lon: 103.82, lat: 1.35, serverIds: ['sg-01'] },
    { id: 'us', code: 'US', name: '洛杉矶', flag: FLAGS.us, lon: -118.24, lat: 34.05, serverIds: ['us-01'] },
    { id: 'de', code: 'DE', name: '法兰克福', flag: FLAGS.de, lon: 8.68, lat: 50.11, serverIds: ['de-01'] },
    { id: 'au', code: 'AU', name: '悉尼', flag: FLAGS.au, lon: 151.21, lat: -33.87, serverIds: ['au-01'] },
  ];

  const SERVERS = {
    'hk-bgp': { id: 'hk-bgp', regionId: 'hk', name: '香港 · BGP', code: 'HK-BGP-01', ip: '203.0.113.21' },
    'hk-cmi': { id: 'hk-cmi', regionId: 'hk', name: '香港 · CMI', code: 'HK-CMI-01', ip: '203.0.113.22' },
    'jp-01': { id: 'jp-01', regionId: 'jp', name: '东京 · JP-01', code: 'JP-01', ip: '198.51.100.12' },
    'sg-01': { id: 'sg-01', regionId: 'sg', name: '新加坡 · SG-01', code: 'SG-01', ip: '198.51.100.31' },
    'us-01': { id: 'us-01', regionId: 'us', name: '洛杉矶 · US-01', code: 'US-01', ip: '192.0.2.41' },
    'de-01': { id: 'de-01', regionId: 'de', name: '法兰克福 · DE-01', code: 'DE-01', ip: '192.0.2.52' },
    'au-01': { id: 'au-01', regionId: 'au', name: '悉尼 · AU-01', code: 'AU-01', ip: '198.51.100.44' },
  };

  const EXTERNALS = [
    {
      id: 'ext-usw',
      kind: 'external',
      name: '美西外部节点',
      fullName: '美西第三方落地',
      shortName: '美西外部',
      code: 'EXT-USW',
      ip: '203.0.113.90',
      port: 443,
      lon: -130.8,
      lat: 45.6,
      note: '第三方 IDC · 未纳管',
    },
  ];

  const LINE_DEFS = [
    { id: 'l-hk-jp', name: '香港 BGP → 东京', fromId: 'hk-bgp', fromPort: 32001, toId: 'jp-01', toPort: 22001, note: '跨境中转' },
    { id: 'l-hk-us', name: '香港 BGP → 洛杉矶', fromId: 'hk-bgp', fromPort: 32002, toId: 'us-01', toPort: 443, note: '跨太平洋' },
    { id: 'l-hk-sg', name: '香港 CMI → 新加坡', fromId: 'hk-cmi', fromPort: 31001, toId: 'sg-01', toPort: 22001, note: '东南亚' },
    { id: 'l-hk-ext', name: '香港 CMI → 美西外部', fromId: 'hk-cmi', fromPort: 31002, toId: 'ext-usw', toPort: 443, note: '跨太平洋 · 外部落地' },
    { id: 'l-jp-us', name: '东京 → 洛杉矶', fromId: 'jp-01', fromPort: 22002, toId: 'us-01', toPort: 8443, note: '跨太平洋' },
    { id: 'l-jp-ext', name: '东京 → 美西外部', fromId: 'jp-01', fromPort: 22003, toId: 'ext-usw', toPort: 8443, note: '跨太平洋 · 外部落地' },
    { id: 'l-sg-au', name: '新加坡 → 悉尼', fromId: 'sg-01', fromPort: 22002, toId: 'au-01', toPort: 443, note: '大洋洲' },
    { id: 'l-sg-de', name: '新加坡 → 法兰克福', fromId: 'sg-01', fromPort: 22003, toId: 'de-01', toPort: 443, note: '亚欧跨区' },
    { id: 'l-au-us', name: '悉尼 → 洛杉矶', fromId: 'au-01', fromPort: 32001, toId: 'us-01', toPort: 9443, note: '跨太平洋' },
    { id: 'l-jp-au', name: '东京 → 悉尼', fromId: 'jp-01', fromPort: 22004, toId: 'au-01', toPort: 8443, note: '南北向' },
  ];

  const REGION_NODES = REGIONS.map((region) => {
    const [x, y] = project(region.lon, region.lat);
    return { ...region, kind: 'region', x, y };
  });
  const EXTERNAL_NODES = EXTERNALS.map((external) => {
    const [x, y] = project(external.lon, external.lat);
    return { ...external, x, y };
  });
  const NODES = [...REGION_NODES, ...EXTERNAL_NODES];
  const NODE_MAP = Object.fromEntries(NODES.map((node) => [node.id, node]));

  const resolveEndpoint = (id, port) => {
    if (SERVERS[id]) return { kind: 'server', id, port, nodeId: SERVERS[id].regionId };
    const external = EXTERNALS.find((item) => item.id === id);
    return { kind: 'external', id, port, nodeId: external.id };
  };

  /* ------------------------------------------------------------------ *
   * Great-circle paths under the unified Pacific-centered projection
   * ------------------------------------------------------------------ */

  function buildGreatCircle(lon1, lat1, lon2, lat2) {
    const rad = Math.PI / 180;
    const deg = 180 / Math.PI;
    const p1 = lat1 * rad;
    const l1 = lon1 * rad;
    const p2 = lat2 * rad;
    const l2 = lon2 * rad;
    const d = 2 * Math.asin(Math.min(1, Math.sqrt(
      Math.sin((p2 - p1) / 2) ** 2
      + Math.cos(p1) * Math.cos(p2) * Math.sin((l2 - l1) / 2) ** 2
    )));

    if (!(d > 1e-8)) {
      const [x, y] = project(lon1, lat1);
      return { segments: [], anchor: { x, y } };
    }

    const steps = Math.max(24, Math.ceil((d * deg) / 2));
    const sinD = Math.sin(d);
    const samples = [];
    for (let i = 0; i <= steps; i += 1) {
      const f = i / steps;
      const a = Math.sin((1 - f) * d) / sinD;
      const b = Math.sin(f * d) / sinD;
      const x = a * Math.cos(p1) * Math.cos(l1) + b * Math.cos(p2) * Math.cos(l2);
      const y = a * Math.cos(p1) * Math.sin(l1) + b * Math.cos(p2) * Math.sin(l2);
      const z = a * Math.sin(p1) + b * Math.sin(p2);
      const lat = Math.atan2(z, Math.hypot(x, y)) * deg;
      let lon = Math.atan2(y, x) * deg;
      if (i > 0) {
        const previous = samples[i - 1].lon;
        while (lon - previous > 180) lon -= 360;
        while (lon - previous < -180) lon += 360;
      }
      samples.push({ lon, lat });
    }

    // Shift every sample by the same multiple of 360° so the first point sits
    // in this map's longitude window. Longitudes stay continuous from there.
    const shift = normalizeMapLon(lon1) - lon1;
    for (const sample of samples) sample.lon += shift;

    const yOfLat = (lat) => ((LAT_MAX - lat) / (LAT_MAX - LAT_MIN)) * H;
    const copyOf = (lon) => Math.floor((lon - MAP_WEST) / 360);
    const xInCopy = (lon) => {
      const copy = copyOf(lon);
      return (((lon - MAP_WEST) - 360 * copy) / 360) * W;
    };
    const pushXY = (points, x, y) => {
      const last = points[points.length - 1];
      if (last && Math.abs(last.x - x) < 0.01 && Math.abs(last.y - y) < 0.01) return;
      points.push({ x, y });
    };

    const rawSegments = [];
    let current = [];
    let previous = null;

    for (const sample of samples) {
      const copy = copyOf(sample.lon);
      if (!previous) {
        pushXY(current, xInCopy(sample.lon), yOfLat(sample.lat));
        previous = { lon: sample.lon, lat: sample.lat, copy };
        continue;
      }

      if (copy === previous.copy) {
        pushXY(current, xInCopy(sample.lon), yOfLat(sample.lat));
      } else {
        // Generic seam handling (not hit by the mock trans-Pacific routes).
        let startLon = previous.lon;
        let startLat = previous.lat;
        let startCopy = previous.copy;
        while (startCopy !== copy) {
          const direction = copy > startCopy ? 1 : -1;
          const seamRaw = direction > 0
            ? MAP_WEST + 360 * (startCopy + 1)
            : MAP_WEST + 360 * startCopy;
          const denominator = sample.lon - startLon;
          const t = denominator === 0 ? 0 : (seamRaw - startLon) / denominator;
          const seamLat = startLat + (sample.lat - startLat) * t;

          pushXY(current, direction > 0 ? W : 0, yOfLat(seamLat));
          if (current.length >= 2) rawSegments.push(current);
          current = [];

          startCopy += direction;
          startLon = seamRaw;
          startLat = seamLat;
          pushXY(current, direction > 0 ? 0 : W, yOfLat(seamLat));
        }
        pushXY(current, xInCopy(sample.lon), yOfLat(sample.lat));
      }
      previous = { lon: sample.lon, lat: sample.lat, copy };
    }

    if (current.length >= 2) rawSegments.push(current);

    const segments = rawSegments
      .filter((points) => points.length >= 2)
      .map((points) => ({
        points,
        d: `M${points.map((p) => `${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(' L')}`,
      }));

    let longest = null;
    let longestCumulative = null;
    for (const segment of segments) {
      const cumulative = [0];
      for (let i = 1; i < segment.points.length; i += 1) {
        const a = segment.points[i - 1];
        const b = segment.points[i];
        cumulative.push(cumulative[i - 1] + Math.hypot(b.x - a.x, b.y - a.y));
      }
      if (!longest || cumulative[cumulative.length - 1] > longestCumulative[longestCumulative.length - 1]) {
        longest = segment;
        longestCumulative = cumulative;
      }
    }

    let anchor = { x: W / 2, y: H / 2 };
    if (longest) {
      const half = longestCumulative[longestCumulative.length - 1] / 2;
      let index = 1;
      while (index < longestCumulative.length - 1 && longestCumulative[index] < half) index += 1;
      const before = longestCumulative[index - 1];
      const span = longestCumulative[index] - before;
      const t = span === 0 ? 0 : (half - before) / span;
      const a = longest.points[index - 1];
      const b = longest.points[index];
      anchor = { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
    }

    return { segments, anchor };
  }


  const LINES = LINE_DEFS.map((definition) => {
    const line = {
      ...definition,
      from: resolveEndpoint(definition.fromId, definition.fromPort),
      to: resolveEndpoint(definition.toId, definition.toPort),
    };
    const fromNode = NODE_MAP[line.from.nodeId];
    const toNode = NODE_MAP[line.to.nodeId];
    line.geometry = buildGreatCircle(fromNode.lon, fromNode.lat, toNode.lon, toNode.lat);
    line.segments = line.geometry.segments;
    line.anchor = line.geometry.anchor;
    return line;
  });
  const LINE_MAP = Object.fromEntries(LINES.map((line) => [line.id, line]));

  const SCENARIOS = {
    online: { label: '全部在线', offline: new Set() },
    partial: { label: '部分离线', offline: new Set(['hk-cmi', 'de-01']) },
    offline: { label: '全部离线', offline: new Set(Object.keys(SERVERS)) },
  };

  const state = {
    scenario: 'online',
    allLines: false,
    selected: null,
    selectedLineId: null,
    collapsed: false,
    hoverNodeId: null,
    hoverLineId: null,
    focusedNodeId: null,
    focusedLineId: null,
    pointer: { x: 0, y: 0 },
  };

  let inputModality = 'pointer';
  let currentVisibleLineIds = new Set();
  let pointerDown = null;
  const nodeEls = new Map();
  const lineEls = new Map();
  const $ = (id) => document.getElementById(id);
  const els = {};

  /* ------------------------------------------------------------------ *
   * Status helpers
   * ------------------------------------------------------------------ */

  function isServerOnline(serverId) {
    return !SCENARIOS[state.scenario].offline.has(serverId);
  }

  function getRegionStatus(region) {
    const total = region.serverIds.length;
    const online = region.serverIds.filter(isServerOnline).length;
    return {
      total,
      online,
      state: online === total ? 'online' : online === 0 ? 'offline' : 'partial',
    };
  }

  function endpointDetails(endpoint) {
    if (endpoint.kind === 'server') {
      const server = SERVERS[endpoint.id];
      const region = REGIONS.find((item) => item.id === server.regionId);
      const online = isServerOnline(server.id);
      return {
        kind: 'server',
        id: server.id,
        nodeId: server.regionId,
        name: server.name,
        code: server.code,
        address: `${server.ip}:${endpoint.port}`,
        place: region.name,
        online,
        statusKey: online ? 'online' : 'offline',
        statusLabel: online ? '在线' : '离线',
      };
    }
    const external = EXTERNALS.find((item) => item.id === endpoint.id);
    return {
      kind: 'external',
      id: external.id,
      nodeId: external.id,
      name: external.fullName,
      code: external.code,
      address: `${external.ip}:${endpoint.port}`,
      place: external.shortName,
      online: null,
      statusKey: 'external',
      statusLabel: '未纳管',
      note: external.note,
    };
  }

  function getLineView(line) {
    const from = endpointDetails(line.from);
    const to = endpointDetails(line.to);
    const fromOffline = from.statusKey === 'offline';
    const toOffline = to.statusKey === 'offline';
    let tone = 'ok';
    let label = '正常';
    if (fromOffline || toOffline) {
      tone = 'warn';
      label = fromOffline && toOffline ? '两端离线' : fromOffline ? '入口离线' : '出口离线';
    }
    return { from, to, tone, label, down: fromOffline || toOffline };
  }

  function endpointMatchesSelection(endpoint, selection) {
    if (selection.type === 'region') {
      return endpoint.kind === 'server' && SERVERS[endpoint.id].regionId === selection.id;
    }
    return endpoint.kind === 'external' && endpoint.id === selection.id;
  }

  function getVisibleLines() {
    if (!state.selected) return state.allLines ? LINES.slice() : [];
    return LINES.filter((line) => (
      endpointMatchesSelection(line.from, state.selected)
      || endpointMatchesSelection(line.to, state.selected)
    ));
  }

  function getRelatedNodes(visibleLines) {
    if (!state.selected) return null;
    const related = new Set([state.selected.id]);
    for (const line of visibleLines) {
      for (const endpoint of [line.from, line.to]) {
        related.add(endpoint.kind === 'server' ? endpoint.nodeId : endpoint.id);
      }
    }
    return related;
  }

  /* ------------------------------------------------------------------ *
   * Map construction
   * ------------------------------------------------------------------ */

  function svgEl(tag, attrs = {}) {
    const element = document.createElementNS(SVG_NS, tag);
    for (const [key, value] of Object.entries(attrs)) element.setAttribute(key, value);
    return element;
  }

  function buildMapSkeleton() {
    els.mapSvg.textContent = '';

    els.mapSvg.appendChild(svgEl('rect', { x: '0', y: '0', width: W, height: H, class: 'ocean' }));

    const landLayer = svgEl('g', { class: 'land-layer', 'aria-hidden': 'true' });
    const countryPaths = Array.isArray(window.WORLD_MAP) ? window.WORLD_MAP : [];
    for (const d of countryPaths) {
      landLayer.appendChild(svgEl('path', { d, class: 'country', 'fill-rule': 'evenodd' }));
    }
    els.mapSvg.appendChild(landLayer);

    const gridLayer = svgEl('g', { class: 'grid-layer', 'aria-hidden': 'true' });
    for (let lon = 0; lon <= 330; lon += 30) {
      const [x] = project(lon, 0);
      gridLayer.appendChild(svgEl('line', {
        x1: x.toFixed(1), y1: '0', x2: x.toFixed(1), y2: H,
        class: lon === 0 ? 'grid-line zero-meridian' : 'grid-line',
      }));
    }
    for (let lat = -60; lat <= 60; lat += 30) {
      const [, y] = project(0, lat);
      gridLayer.appendChild(svgEl('line', {
        x1: '0', y1: y.toFixed(1), x2: W, y2: y.toFixed(1),
        class: lat === 0 ? 'grid-line equator' : 'grid-line',
      }));
    }
    els.mapSvg.appendChild(gridLayer);

    els.linksLayer = svgEl('g', { class: 'links-layer' });
    els.mapSvg.appendChild(els.linksLayer);

    els.nodesLayer = svgEl('g', { class: 'nodes-layer' });
    els.mapSvg.appendChild(els.nodesLayer);
  }

  function buildLines() {
    for (const line of LINES) {
      const group = svgEl('g', {
        class: 'link is-hidden',
        'data-line': line.id,
        'data-segments': String(line.segments.length),
        role: 'button',
        tabindex: '-1',
        'aria-pressed': 'false',
      });

      for (const segment of line.segments) {
        group.appendChild(svgEl('path', { d: segment.d, class: 'line-halo' }));
      }
      for (const segment of line.segments) {
        group.appendChild(svgEl('path', { d: segment.d, class: 'line-path' }));
      }
      for (const segment of line.segments) {
        group.appendChild(svgEl('path', { d: segment.d, class: 'line-hit' }));
      }

      group.addEventListener('focus', () => {
        if (inputModality !== 'keyboard') return;
        state.focusedLineId = line.id;
        state.focusedNodeId = null;
        state.hoverNodeId = null;
        state.hoverLineId = null;
        renderTransient();
      });
      group.addEventListener('blur', () => {
        if (state.focusedLineId === line.id) {
          state.focusedLineId = null;
          renderTransient();
        }
      });
      group.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          selectLine(line.id);
        }
      });

      els.linksLayer.appendChild(group);
      lineEls.set(line.id, group);
    }
  }

  function buildNodes() {
    NODES.forEach((node, index) => {
      const group = svgEl('g', {
        class: node.kind === 'external' ? 'node node-external' : 'node node-region',
        'data-node': node.id,
        role: 'button',
        tabindex: '0',
        'aria-pressed': 'false',
      });
      const visual = svgEl('g', { class: 'node-visual' });

      if (node.kind === 'region') {
        for (let wave = 0; wave < 2; wave += 1) {
          const ripple = svgEl('circle', { r: '15', class: 'n-ripple' });
          const begin = `-${((index * 0.43 + wave * 1.4) % 2.8).toFixed(2)}s`;
          ripple.appendChild(svgEl('animate', {
            attributeName: 'r', values: '15;28', dur: '2.8s', begin, repeatCount: 'indefinite',
          }));
          ripple.appendChild(svgEl('animate', {
            attributeName: 'opacity', values: wave === 0 ? '.3;0' : '.2;0', dur: '2.8s', begin, repeatCount: 'indefinite',
          }));
          visual.appendChild(ripple);
        }
        visual.appendChild(svgEl('circle', { r: '15.8', class: 'n-halo' }));
        visual.appendChild(svgEl('circle', { r: '8.6', class: 'n-core' }));
        visual.appendChild(svgEl('circle', { r: '9.8', class: 'n-core-ring' }));
        visual.appendChild(svgEl('circle', { r: '2.4', class: 'n-dot' }));
        visual.appendChild(svgEl('circle', { cx: '10', cy: '-10', r: '3.4', class: 'n-badge' }));
        visual.appendChild(svgEl('circle', { r: '19', class: 'n-select-ring' }));
        visual.appendChild(svgEl('circle', { r: '23', class: 'n-focus-ring' }));
      } else {
        visual.appendChild(svgEl('circle', { r: '15.8', class: 'ext-halo' }));
        visual.appendChild(svgEl('rect', {
          x: '-7.2', y: '-7.2', width: '14.4', height: '14.4', rx: '1.2',
          class: 'ext-diamond', transform: 'rotate(45)',
        }));
        visual.appendChild(svgEl('circle', { r: '19', class: 'n-select-ring' }));
        visual.appendChild(svgEl('circle', { r: '23', class: 'n-focus-ring' }));
      }

      group.appendChild(visual);

      group.addEventListener('focus', () => {
        if (inputModality !== 'keyboard') return;
        state.focusedNodeId = node.id;
        state.focusedLineId = null;
        state.hoverNodeId = null;
        state.hoverLineId = null;
        renderTransient();
      });
      group.addEventListener('blur', () => {
        if (state.focusedNodeId === node.id) {
          state.focusedNodeId = null;
          renderTransient();
        }
      });
      group.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          activateNode(node.id, 'keyboard');
        }
      });

      els.nodesLayer.appendChild(group);
      nodeEls.set(node.id, group);
    });
  }

  function buildRegionList() {
    els.regionList.innerHTML = REGIONS.map((region) => `
      <button type="button" class="region-row" data-region="${region.id}" aria-pressed="false">
        <img class="flag" src="${region.flag}" alt="">
        <span class="region-name">${escapeHtml(region.name)}</span>
        <span class="count">0/0</span>
      </button>`).join('');

    els.regionList.addEventListener('click', (event) => {
      const button = event.target.closest('.region-row');
      if (!button) return;
      activateNode(button.dataset.region, 'list');
    });

    els.externalFilter.addEventListener('click', (event) => {
      if (!event.target.closest('#clearExternalFilter')) return;
      clearSelection();
      const firstRow = els.regionList.querySelector('.region-row');
      if (firstRow) firstRow.focus({ preventScroll: true });
    });
  }

  function cacheElements() {
    els.mapStage = $('mapStage');
    els.mapSvg = $('mapSvg');
    els.nodePopover = $('nodePopover');
    els.lineTooltip = $('lineTooltip');
    els.regionPanel = $('regionPanel');
    els.regionList = $('regionList');
    els.externalFilter = $('externalFilter');
    els.panelHint = $('panelHint');
    els.linePanel = $('linePanel');
    els.regionCount = $('regionCount');
    els.summaryText = $('summaryText');
    els.allLinesToggle = $('allLinesToggle');
    els.resetBtn = $('resetBtn');
    els.collapseBtn = $('collapseBtn');
    els.collapseLabel = $('collapseLabel');
    els.cardBody = $('cardBody');
    els.scenarioControl = $('scenarioControl');
    els.liveRegion = $('liveRegion');
  }

  /* ------------------------------------------------------------------ *
   * Scale / positioning
   * ------------------------------------------------------------------ */

  function updateScaleDeps() {
    if (state.collapsed) return;
    const width = els.mapStage.clientWidth;
    if (!width) return;
    const scale = width / W;
    const nodeScale = Math.min(2, Math.max(1, 0.84 / scale));

    for (const node of NODES) {
      const group = nodeEls.get(node.id);
      if (group) {
        group.setAttribute(
          'transform',
          `translate(${node.x.toFixed(1)} ${node.y.toFixed(1)}) scale(${nodeScale.toFixed(3)})`
        );
      }
    }

    const hitWidth = Math.min(52, Math.max(16, 18 / scale));
    for (const line of LINES) {
      const group = lineEls.get(line.id);
      if (!group) continue;
      for (const hit of group.querySelectorAll('.line-hit')) {
        hit.setAttribute('stroke-width', hitWidth.toFixed(1));
      }
    }

    repositionOverlays();
  }

  function repositionOverlays() {
    if (!els.nodePopover.hidden && els.nodePopover.dataset.node) {
      positionNodePopover(els.nodePopover.dataset.node);
    }
    if (!els.lineTooltip.hidden) positionLineTooltip();
  }

  function positionNodePopover(nodeId) {
    const popover = els.nodePopover;
    const node = NODE_MAP[nodeId];
    const rect = els.mapStage.getBoundingClientRect();
    const width = rect.width;
    const height = rect.height;
    if (!node || !width || !height) return;

    const x = (node.x / W) * width;
    const y = (node.y / H) * height;

    if (width < 600) {
      popover.classList.add('is-docked');
      popover.classList.remove('side-left', 'side-right');
      popover.style.left = '';
      popover.style.top = '';
      return;
    }

    popover.classList.remove('is-docked');
    popover.style.bottom = '';
    const popWidth = popover.offsetWidth || 248;
    const popHeight = popover.offsetHeight || 110;
    const gap = 20;
    const spaceLeft = x;
    const spaceRight = width - x;
    let side = spaceRight >= spaceLeft ? 'right' : 'left';
    if (side === 'right' && spaceRight < popWidth + gap + 8 && spaceLeft > spaceRight) side = 'left';
    if (side === 'left' && spaceLeft < popWidth + gap + 8 && spaceRight > spaceLeft) side = 'right';

    let left = side === 'right' ? x + gap : x - gap - popWidth;
    left = Math.max(8, Math.min(width - popWidth - 8, left));
    let top = y - popHeight / 2;
    top = Math.max(8, Math.min(height - popHeight - 8, top));

    popover.style.left = `${Math.round(left)}px`;
    popover.style.top = `${Math.round(top)}px`;
    popover.classList.toggle('side-left', side === 'left');
    popover.classList.toggle('side-right', side === 'right');
    const arrowY = Math.max(18, Math.min(popHeight - 18, y - top));
    popover.style.setProperty('--arrow-y', `${Math.round(arrowY)}px`);
  }

  function positionLineTooltip() {
    const tooltip = els.lineTooltip;
    if (tooltip.hidden) return;
    const rect = els.mapStage.getBoundingClientRect();
    const width = rect.width;
    const height = rect.height;
    if (!width || !height) return;

    if (width < 600) {
      tooltip.classList.add('is-docked');
      tooltip.style.left = '';
      tooltip.style.top = '';
      return;
    }

    tooltip.classList.remove('is-docked');
    tooltip.style.bottom = '';
    const tipWidth = tooltip.offsetWidth || 272;
    const tipHeight = tooltip.offsetHeight || 132;
    let x;
    let y;

    if (state.hoverLineId) {
      const pointerX = state.pointer.x - rect.left;
      const pointerY = state.pointer.y - rect.top;
      x = pointerX + 14;
      y = pointerY + 14;
      if (x + tipWidth > width - 8) x = pointerX - tipWidth - 14;
      if (y + tipHeight > height - 8) y = pointerY - tipHeight - 14;
    } else {
      const line = LINE_MAP[state.focusedLineId];
      const anchor = line ? line.anchor : { x: W / 2, y: H / 2 };
      const anchorX = (anchor.x / W) * width;
      const anchorY = (anchor.y / H) * height;
      x = anchorX - tipWidth / 2;
      y = anchorY - tipHeight - 14;
      if (y < 8) y = anchorY + 16;
    }

    x = Math.max(8, Math.min(width - tipWidth - 8, x));
    y = Math.max(8, Math.min(height - tipHeight - 8, y));
    tooltip.style.left = `${Math.round(x)}px`;
    tooltip.style.top = `${Math.round(y)}px`;
  }

  /* ------------------------------------------------------------------ *
   * Render
   * ------------------------------------------------------------------ */

  function updateSummary() {
    const serverCount = Object.keys(SERVERS).length;
    els.summaryText.textContent = `${serverCount} 台服务器 · ${REGIONS.length} 个地区 · ${EXTERNALS.length} 个外部节点`;
    els.regionCount.textContent = String(REGIONS.length);
  }

  function updateLineEl(line, visible) {
    const group = lineEls.get(line.id);
    if (!group) return;
    const view = getLineView(line);
    group.classList.toggle('is-hidden', !visible);
    group.classList.toggle('is-down', view.down);
    group.classList.toggle('is-selected', state.selectedLineId === line.id);
    group.classList.toggle('is-hovered', state.hoverLineId === line.id);
    group.setAttribute('tabindex', visible ? '0' : '-1');
    group.setAttribute('aria-pressed', String(state.selectedLineId === line.id));
    group.setAttribute(
      'aria-label',
      `${line.name}，转发线路，${view.label}。入口 ${view.from.name} ${view.from.address}；出口 ${view.to.name} ${view.to.address}`
    );
  }

  function updateNodeEl(node, relatedNodes) {
    const group = nodeEls.get(node.id);
    if (!group) return;
    const selected = !!(state.selected && state.selected.id === node.id);
    let partial = false;
    let offline = false;
    let statusText = '';

    if (node.kind === 'region') {
      const status = getRegionStatus(node);
      partial = status.state === 'partial';
      offline = status.state === 'offline';
      statusText = offline
        ? '全部离线'
        : partial
          ? `${status.online} 台在线，${status.total - status.online} 台离线`
          : '全部在线';
      group.setAttribute(
        'aria-label',
        `${node.name}，${status.total} 台服务器，${statusText}。${selected ? '已筛选，按回车取消' : '按回车筛选相关线路'}`
      );
    } else {
      group.setAttribute(
        'aria-label',
        `${node.name}，外部节点，未纳管，不统计在线状态。${selected ? '已筛选，按回车取消' : '按回车筛选相关线路'}`
      );
    }

    group.classList.toggle('is-partial', partial);
    group.classList.toggle('is-offline', offline);
    group.classList.toggle('is-selected', selected);
    group.classList.toggle('dim', !!(relatedNodes && !relatedNodes.has(node.id)));
    group.classList.toggle('is-hovered', state.hoverNodeId === node.id);
    group.setAttribute('aria-pressed', String(selected));
  }

  function updateRegionList() {
    for (const region of REGIONS) {
      const button = els.regionList.querySelector(`[data-region="${region.id}"]`);
      if (!button) continue;
      const status = getRegionStatus(region);
      const count = button.querySelector('.count');
      count.textContent = `${status.online}/${status.total}`;
      count.className = `count${status.state === 'partial' ? ' partial' : status.state === 'offline' ? ' offline' : ''}`;
      const selected = !!(state.selected && state.selected.type === 'region' && state.selected.id === region.id);
      button.setAttribute('aria-pressed', String(selected));
      button.setAttribute(
        'aria-label',
        `${region.name}，${status.total} 台服务器，${status.online} 台在线${selected ? '，已筛选' : ''}`
      );
    }
  }

  function updateExternalFilter() {
    if (state.selected && state.selected.type === 'external') {
      const node = NODE_MAP[state.selected.id];
      els.externalFilter.innerHTML = `
        <span class="chip-main"><span class="chip-diamond" aria-hidden="true"></span><span class="chip-name">外部节点 · ${escapeHtml(node.name)}</span></span>
        <button type="button" id="clearExternalFilter">清除</button>`;
      els.externalFilter.hidden = false;
    } else {
      els.externalFilter.hidden = true;
      els.externalFilter.innerHTML = '';
    }
  }

  function updatePanelHint(visibleLines) {
    let text = '悬停查看服务器 · 点击查看线路';
    if (state.selected) {
      const node = NODE_MAP[state.selected.id];
      const name = state.selected.type === 'external' ? node.name : node.name;
      text = `已筛选${name} · ${visibleLines.length} 条线路 · 点击空白恢复`;
    } else if (state.allLines) {
      text = `显示全部线路 · ${visibleLines.length} 条 · 悬停查看入口出口`;
    }
    els.panelHint.textContent = text;
  }

  function updateHeader() {
    els.allLinesToggle.setAttribute('aria-checked', String(state.allLines));
    els.resetBtn.disabled = !(state.allLines || state.selected || state.selectedLineId);
  }

  function renderLinePanel() {
    if (!state.selectedLineId) {
      els.linePanel.hidden = true;
      els.linePanel.innerHTML = '';
      els.regionPanel.hidden = false;
      return;
    }

    const line = LINE_MAP[state.selectedLineId];
    const view = getLineView(line);
    els.regionPanel.hidden = true;
    els.linePanel.hidden = false;

    const endpointHtml = (endpoint, role) => {
      const statusHtml = endpoint.kind === 'external'
        ? '<span class="status external"><i></i>未纳管</span>'
        : `<span class="status ${endpoint.statusKey}"><i></i>${endpoint.statusLabel}</span>`;
      const markHtml = endpoint.kind === 'external'
        ? '<span class="endpoint-ext-mark" aria-hidden="true"></span>'
        : `<img class="flag" src="${NODE_MAP[endpoint.nodeId].flag}" alt="">`;
      const foot = endpoint.kind === 'external' ? '外部节点 · 未接入 FLZX' : endpoint.code;
      return `
        <div class="endpoint">
          <div class="endpoint-label"><span>${role}</span>${statusHtml}</div>
          <div class="endpoint-name">${markHtml}<span>${escapeHtml(endpoint.name)}</span></div>
          <code class="endpoint-addr">${escapeHtml(endpoint.address)}</code>
          <div class="endpoint-foot"><span class="endpoint-code">${escapeHtml(foot)}</span></div>
        </div>`;
    };

    els.linePanel.innerHTML = `
      <div class="detail-top">
        <button type="button" class="back-btn" id="backToRegions">← 地区列表</button>
        <span class="eyebrow">线路详情</span>
      </div>
      <div class="detail-title">
        <div class="detail-tags">
          <span class="status ${view.tone === 'ok' ? 'online' : 'warn'}"><i></i>${view.tone === 'ok' ? '线路正常' : view.label}</span>
          <span class="route-tag">${escapeHtml(line.note)}</span>
        </div>
        <h2>${escapeHtml(line.name)}</h2>
        <p class="detail-sub">${escapeHtml(view.from.place)} → ${escapeHtml(view.to.place)}</p>
      </div>
      <div class="endpoint-list">
        ${endpointHtml(view.from, '入口')}
        ${endpointHtml(view.to, '出口')}
      </div>
      <p class="detail-hint">点击地图空白处或按 Esc 返回地区列表</p>`;

    els.linePanel.querySelector('#backToRegions').addEventListener('click', () => {
      clearLineSelection({ restoreFocus: inputModality === 'keyboard' });
    });
  }

  function render() {
    const visibleLines = getVisibleLines();
    currentVisibleLineIds = new Set(visibleLines.map((line) => line.id));
    const relatedNodes = getRelatedNodes(visibleLines);

    for (const line of LINES) updateLineEl(line, currentVisibleLineIds.has(line.id));
    for (const node of NODES) updateNodeEl(node, relatedNodes);

    updateRegionList();
    updateExternalFilter();
    renderLinePanel();
    updatePanelHint(visibleLines);
    updateHeader();
    renderOverlays();
    updateStageCursor();
  }

  function renderTransient() {
    for (const line of LINES) {
      const group = lineEls.get(line.id);
      if (group) group.classList.toggle('is-hovered', state.hoverLineId === line.id);
    }
    for (const node of NODES) {
      const group = nodeEls.get(node.id);
      if (group) group.classList.toggle('is-hovered', state.hoverNodeId === node.id);
    }
    renderOverlays();
    updateStageCursor();
  }

  function renderOverlays() {
    renderNodePopover();
    renderLineTooltip();
  }

  function renderNodePopover() {
    let nodeId = null;
    if (!state.hoverLineId && !state.focusedLineId) {
      nodeId = state.hoverNodeId
        || state.focusedNodeId
        || (!state.selectedLineId && state.selected ? state.selected.id : null);
    }

    if (!nodeId || state.collapsed) {
      els.nodePopover.hidden = true;
      els.nodePopover.innerHTML = '';
      delete els.nodePopover.dataset.node;
      return;
    }

    const node = NODE_MAP[nodeId];
    let html = '';
    if (node.kind === 'region') {
      const status = getRegionStatus(node);
      const rows = node.serverIds.map((serverId) => {
        const server = SERVERS[serverId];
        const online = isServerOnline(serverId);
        return `<div class="pop-row"><span class="srv" title="${escapeHtml(server.code)} · ${escapeHtml(server.ip)}">${escapeHtml(server.name)}</span><span class="status ${online ? 'online' : 'offline'}"><i></i>${online ? '在线' : '离线'}</span></div>`;
      }).join('');
      html = `
        <div class="pop-head">
          <img class="flag" src="${node.flag}" alt="">
          <strong>${escapeHtml(node.name)}</strong>
          <span class="code">${escapeHtml(node.code)}</span>
          <span class="pop-count">共 ${status.total} 台</span>
        </div>
        <div class="pop-list">${rows}</div>`;
    } else {
      html = `
        <div class="pop-head">
          <span class="pop-ext-mark" aria-hidden="true"></span>
          <strong>${escapeHtml(node.name)}</strong>
          <span class="pop-badge">外部节点</span>
        </div>
        <div class="pop-list">
          <div class="pop-row"><span class="srv">${escapeHtml(node.fullName)}</span><span class="status external"><i></i>未纳管</span></div>
        </div>
        <div class="pop-address">${escapeHtml(node.ip)}:${node.port || 443}</div>
        <div class="pop-note">${escapeHtml(node.note)}，不统计在线状态</div>`;
    }

    els.nodePopover.innerHTML = html;
    els.nodePopover.dataset.node = nodeId;
    els.nodePopover.className = 'popover node-popover';
    els.nodePopover.hidden = false;
    positionNodePopover(nodeId);
  }

  function renderLineTooltip() {
    let lineId = null;
    if (state.hoverLineId) lineId = state.hoverLineId;
    else if (state.focusedLineId) lineId = state.focusedLineId;

    if (
      !lineId
      || lineId === state.selectedLineId
      || !currentVisibleLineIds.has(lineId)
      || state.collapsed
    ) {
      els.lineTooltip.hidden = true;
      els.lineTooltip.innerHTML = '';
      delete els.lineTooltip.dataset.line;
      return;
    }

    const line = LINE_MAP[lineId];
    const view = getLineView(line);
    els.lineTooltip.innerHTML = `
      <div class="lt-top">
        <span class="lt-kicker">转发线路</span>
        <span class="status ${view.tone === 'ok' ? 'online' : 'warn'}"><i></i>${view.tone === 'ok' ? '正常' : view.label}</span>
      </div>
      <p class="lt-name">${escapeHtml(line.name)}</p>
      <div class="lt-row"><span class="k">入口</span><div class="v"><strong>${escapeHtml(view.from.name)}</strong><code>${escapeHtml(view.from.address)}</code></div></div>
      <div class="lt-row"><span class="k">出口</span><div class="v"><strong>${escapeHtml(view.to.name)}</strong><code>${escapeHtml(view.to.address)}</code></div></div>`;
    els.lineTooltip.dataset.line = lineId;
    els.lineTooltip.className = 'popover line-tooltip';
    els.lineTooltip.hidden = false;
    positionLineTooltip();
  }

  function updateStageCursor() {
    els.mapStage.classList.toggle('is-pointing', !!(state.hoverNodeId || state.hoverLineId));
  }

  /* ------------------------------------------------------------------ *
   * Actions
   * ------------------------------------------------------------------ */

  let liveTimer = 0;
  function announce(message) {
    if (!els.liveRegion) return;
    window.clearTimeout(liveTimer);
    els.liveRegion.textContent = '';
    liveTimer = window.setTimeout(() => {
      els.liveRegion.textContent = message;
    }, 40);
  }

  function blurMapFocus() {
    const active = document.activeElement;
    if (active && active.closest && active.closest('.node, .link')) active.blur();
  }

  function activateNode(nodeId, source) {
    const node = NODE_MAP[nodeId];
    if (!node) return;
    const type = node.kind === 'external' ? 'external' : 'region';
    const same = !!(state.selected && state.selected.type === type && state.selected.id === nodeId);

    if (same) {
      state.selected = null;
      announce('已取消筛选');
    } else {
      state.selected = { type, id: nodeId };
      state.allLines = false;
      announce(`已筛选${node.name}相关线路`);
    }

    state.selectedLineId = null;
    state.hoverLineId = null;
    state.focusedLineId = null;
    if (source !== 'map') state.hoverNodeId = null;
    if (source === 'list') state.focusedNodeId = null;
    render();
  }

  function selectLine(lineId) {
    const line = LINE_MAP[lineId];
    if (!line) return;
    state.selectedLineId = lineId;
    state.hoverLineId = null;
    state.focusedLineId = null;
    state.focusedNodeId = null;
    state.hoverNodeId = null;
    const active = document.activeElement;
    if (active && active.closest && active.closest('.node')) active.blur();
    render();
    announce(`已打开线路详情：${line.name}`);
  }

  function clearLineSelection({ restoreFocus = false } = {}) {
    if (!state.selectedLineId) return;
    const lineId = state.selectedLineId;
    state.selectedLineId = null;
    state.hoverLineId = null;
    state.focusedLineId = null;
    render();
    announce('已返回地区列表');
    if (restoreFocus) {
      const lineGroup = lineEls.get(lineId);
      if (lineGroup && !lineGroup.classList.contains('is-hidden')) {
        lineGroup.focus({ preventScroll: true });
      } else {
        const firstRow = els.regionList.querySelector('.region-row');
        if (firstRow) firstRow.focus({ preventScroll: true });
      }
    }
  }

  function clearSelection() {
    if (!state.selected && !state.selectedLineId && !state.hoverNodeId && !state.hoverLineId) return;
    state.selected = null;
    state.selectedLineId = null;
    state.hoverNodeId = null;
    state.hoverLineId = null;
    state.focusedNodeId = null;
    state.focusedLineId = null;
    render();
  }

  function handleBlankClick() {
    if (state.selected || state.selectedLineId) {
      state.selected = null;
      state.selectedLineId = null;
      state.hoverNodeId = null;
      state.hoverLineId = null;
      state.focusedNodeId = null;
      state.focusedLineId = null;
      blurMapFocus();
      render();
      announce('已恢复全部节点');
      return;
    }
    if (state.hoverNodeId || state.hoverLineId || state.focusedNodeId || state.focusedLineId) {
      state.hoverNodeId = null;
      state.hoverLineId = null;
      state.focusedNodeId = null;
      state.focusedLineId = null;
      blurMapFocus();
      renderTransient();
    }
  }

  function resetAll() {
    state.allLines = false;
    state.selected = null;
    state.selectedLineId = null;
    state.hoverNodeId = null;
    state.hoverLineId = null;
    state.focusedNodeId = null;
    state.focusedLineId = null;
    blurMapFocus();
    render();
    announce('已复位');
  }

  function toggleAllLines() {
    state.allLines = !state.allLines;
    state.selected = null;
    state.selectedLineId = null;
    state.hoverLineId = null;
    state.focusedLineId = null;
    state.hoverNodeId = null;
    blurMapFocus();
    render();
    announce(state.allLines ? '已显示全部线路' : '已隐藏全部线路');
  }

  function syncScenarioButtons() {
    for (const button of els.scenarioControl.querySelectorAll('button[data-scenario]')) {
      button.setAttribute('aria-pressed', String(button.dataset.scenario === state.scenario));
    }
  }

  function setScenario(scenario) {
    if (!SCENARIOS[scenario] || state.scenario === scenario) return;
    state.scenario = scenario;
    syncScenarioButtons();
    render();
    const serverIds = Object.keys(SERVERS);
    const online = serverIds.filter(isServerOnline).length;
    announce(`模拟状态：${SCENARIOS[scenario].label}，${online}/${serverIds.length} 台服务器在线`);
  }

  function setCollapsed(collapsed) {
    state.collapsed = collapsed;
    els.cardBody.hidden = collapsed;
    els.collapseBtn.setAttribute('aria-expanded', String(!collapsed));
    els.collapseLabel.textContent = collapsed ? '展开地图' : '收起地图';
    if (collapsed) {
      state.hoverNodeId = null;
      state.hoverLineId = null;
      state.focusedNodeId = null;
      state.focusedLineId = null;
      blurMapFocus();
      renderTransient();
      if (!els.nodePopover.hidden) els.nodePopover.hidden = true;
      if (!els.lineTooltip.hidden) els.lineTooltip.hidden = true;
    } else {
      window.requestAnimationFrame(() => {
        updateScaleDeps();
        renderOverlays();
      });
    }
  }

  /* ------------------------------------------------------------------ *
   * Pointer & keyboard interaction
   * ------------------------------------------------------------------ */

  function nearestNode(clientX, clientY, maxDistance) {
    const rect = els.mapStage.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    let best = null;
    let bestDistance = maxDistance;
    for (const node of NODES) {
      const x = rect.left + (node.x / W) * rect.width;
      const y = rect.top + (node.y / H) * rect.height;
      const distance = Math.hypot(clientX - x, clientY - y);
      if (distance < bestDistance) {
        bestDistance = distance;
        best = node;
      }
    }
    return best;
  }

  function onStagePointerMove(event) {
    if (event.pointerType === 'touch') return;
    state.pointer.x = event.clientX;
    state.pointer.y = event.clientY;

    const node = nearestNode(event.clientX, event.clientY, 20);
    let nextNodeId = node ? node.id : null;
    let nextLineId = null;

    if (!node) {
      const link = event.target && event.target.closest ? event.target.closest('.link') : null;
      if (link && !link.classList.contains('is-hidden')) nextLineId = link.dataset.line;
    }

    if (nextNodeId !== state.hoverNodeId || nextLineId !== state.hoverLineId) {
      state.hoverNodeId = nextNodeId;
      state.hoverLineId = nextLineId;
      renderTransient();
    } else if (nextLineId) {
      positionLineTooltip();
    }
  }

  function onStagePointerDown(event) {
    pointerDown = {
      x: event.clientX,
      y: event.clientY,
      id: event.pointerId,
      target: event.target,
    };
  }

  function onStagePointerUp(event) {
    if (!pointerDown || pointerDown.id !== event.pointerId) {
      pointerDown = null;
      return;
    }
    const down = pointerDown;
    pointerDown = null;
    if (Math.hypot(event.clientX - down.x, event.clientY - down.y) > 8) return;

    const isTouch = event.pointerType === 'touch';
    const radius = isTouch ? 30 : 22;
    const node = nearestNode(event.clientX, event.clientY, radius);

    if (node) {
      if (isTouch) {
        state.hoverNodeId = null;
        state.hoverLineId = null;
      }
      activateNode(node.id, 'map');
      return;
    }

    const link = event.target && event.target.closest ? event.target.closest('.link') : null;
    if (link && !link.classList.contains('is-hidden')) {
      if (isTouch) {
        state.hoverNodeId = null;
        state.hoverLineId = null;
      }
      selectLine(link.dataset.line);
      return;
    }

    handleBlankClick();
  }

  function onStagePointerLeave() {
    if (state.hoverNodeId || state.hoverLineId) {
      state.hoverNodeId = null;
      state.hoverLineId = null;
      renderTransient();
    }
  }

  function onGlobalKeydown(event) {
    if (event.key !== 'Escape') return;
    if (state.selectedLineId) {
      event.preventDefault();
      clearLineSelection();
      return;
    }
    if (state.selected) {
      event.preventDefault();
      state.selected = null;
      state.selectedLineId = null;
      state.hoverNodeId = null;
      state.hoverLineId = null;
      state.focusedNodeId = null;
      state.focusedLineId = null;
      render();
      announce('已取消筛选');
      return;
    }
    if (state.allLines) {
      event.preventDefault();
      state.allLines = false;
      state.hoverNodeId = null;
      state.hoverLineId = null;
      state.focusedNodeId = null;
      state.focusedLineId = null;
      render();
      announce('已隐藏全部线路');
      return;
    }
    if (state.hoverNodeId || state.hoverLineId || state.focusedNodeId || state.focusedLineId) {
      event.preventDefault();
      state.hoverNodeId = null;
      state.hoverLineId = null;
      state.focusedNodeId = null;
      state.focusedLineId = null;
      renderTransient();
    }
  }

  function bindEvents() {
    els.allLinesToggle.addEventListener('click', toggleAllLines);
    els.resetBtn.addEventListener('click', resetAll);
    els.collapseBtn.addEventListener('click', () => setCollapsed(!state.collapsed));

    els.scenarioControl.addEventListener('click', (event) => {
      const button = event.target.closest('button[data-scenario]');
      if (!button) return;
      setScenario(button.dataset.scenario);
    });

    els.mapStage.addEventListener('pointermove', onStagePointerMove);
    els.mapStage.addEventListener('pointerdown', onStagePointerDown);
    els.mapStage.addEventListener('pointerup', onStagePointerUp);
    els.mapStage.addEventListener('pointercancel', () => { pointerDown = null; });
    els.mapStage.addEventListener('pointerleave', onStagePointerLeave);

    document.addEventListener('keydown', (event) => {
      inputModality = 'keyboard';
      onGlobalKeydown(event);
    }, true);
    document.addEventListener('pointerdown', () => {
      inputModality = 'pointer';
    }, true);
  }

  function observeResize() {
    if (typeof ResizeObserver !== 'undefined') {
      const observer = new ResizeObserver(() => {
        window.requestAnimationFrame(updateScaleDeps);
      });
      observer.observe(els.mapStage);
    }
    window.addEventListener('resize', () => {
      window.requestAnimationFrame(updateScaleDeps);
    });
  }

  function init() {
    cacheElements();
    buildMapSkeleton();
    buildLines();
    buildNodes();
    buildRegionList();
    bindEvents();
    updateSummary();
    syncScenarioButtons();
    render();
    setCollapsed(false);
    updateScaleDeps();
    observeResize();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
