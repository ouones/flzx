package handler

import (
	"context"
	"errors"
	"net"
	"net/http"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"go-backend/internal/kernel"
	"go-backend/internal/network"
	"go-backend/internal/store/model"
)

func TestLatencyDispatchDueKeepsActiveScheduleWithBlockedSibling(t *testing.T) {
	svc, _ := newLatencyTestService(t)
	base := time.UnixMilli(1_000_000)
	svc.now = func() time.Time { return base }
	key := latencyProbeKey{SourceNodeID: 7, TargetIP: "192.0.2.10", TargetPort: 443, Protocol: "tcp"}
	active := latencySegment{ID: "seg-active", ForwardID: 1, Key: key}
	paused := latencySegment{ID: "seg-paused", ForwardID: 2, Key: key, Paused: true}
	svc.syncCatalog(latencyCatalog{Revision: "r1", Segments: []latencySegment{active, paused}}, base, 180)
	offset := key.stableOffset(180 * time.Second)
	if offset <= 0 {
		t.Fatal("test key needs a non-zero offset")
	}
	var probes atomic.Int32
	svc.probe = func(context.Context, latencyProbeKey) latencyProbeOutcome {
		probes.Add(1)
		return latencyProbeOutcome{Status: latencyStatusOK, LatencyMs: 4, HasLatency: true}
	}

	svc.dispatchDue(context.Background(), base, 180)
	waitLatencyIdle(t, svc)
	if probes.Load() != 0 {
		t.Fatalf("probe ran before due time: %d", probes.Load())
	}
	due := base.Add(offset)
	svc.dispatchDue(context.Background(), due, 180)
	waitLatencyIdle(t, svc)
	if probes.Load() != 1 {
		t.Fatalf("paused sibling reset active schedule; probes=%d", probes.Load())
	}
	if got := svc.segmentResult(paused, due, 180); got.Status != latencyStatusPaused {
		t.Fatalf("paused sibling must stay paused: %+v", got)
	}
}

type autoLatencyFixture struct {
	router    http.Handler
	h         *Handler
	nodeID    int64
	forwardID int64
	segment   latencySegment
}

func newAutoLatencyFixture(t *testing.T) *autoLatencyFixture {
	t.Helper()
	router, h, r, _ := setupUsersTestRouter(t)
	h.wsServer = nil
	now := time.Now().UnixMilli()
	if err := r.DB().Exec(`
		INSERT INTO node(id, name, secret, server_ip, server_ip_v4, server_ip_v6, port, interface_name, version, created_time, updated_time, status, tcp_listen_addr, udp_listen_addr, inx)
		VALUES(70, 'auto-src', 'auto-src-secret', '192.0.2.70', '192.0.2.70', '', '30000-30010', '', 'v1', ?, ?, 1, '[::]', '[::]', 0)
	`, now, now).Error; err != nil {
		t.Fatal(err)
	}
	if err := r.DB().Exec(`
		INSERT INTO tunnel(id, name, traffic_ratio, type, flow, created_time, updated_time, status, in_ip, inx)
		VALUES(71, 'auto-tunnel', 1.0, 1, 1, ?, ?, 1, NULL, 0)
	`, now, now).Error; err != nil {
		t.Fatal(err)
	}
	if err := r.DB().Exec(`INSERT INTO chain_tunnel(tunnel_id, chain_type, node_id, port, strategy, inx, protocol) VALUES(71, '1', 70, NULL, 'round', 1, '')`).Error; err != nil {
		t.Fatal(err)
	}
	if err := r.DB().Exec(`
		INSERT INTO forward(id, user_id, user_name, name, tunnel_id, remote_addr, strategy, in_flow, out_flow, created_time, updated_time, status, inx)
		VALUES(72, 1, 'admin_user', 'auto-forward', 71, '203.0.113.5:443', 'round', 0, 0, ?, ?, 1, 0)
	`, now, now).Error; err != nil {
		t.Fatal(err)
	}
	if err := r.DB().Exec(`INSERT INTO forward_port(forward_id, node_id, port) VALUES(72, 70, 31001)`).Error; err != nil {
		t.Fatal(err)
	}
	snap, err := h.buildNetworkSnapshot(1, 0, nil)
	if err != nil {
		t.Fatal(err)
	}
	catalog := h.latencyCatalogFromSnapshot(snap, time.Now())
	if len(catalog.Segments) != 1 {
		t.Fatalf("expected one catalog segment, got %+v", catalog.Segments)
	}
	return &autoLatencyFixture{router: router, h: h, nodeID: 70, forwardID: 72, segment: catalog.Segments[0]}
}

func startAutoProbe(t *testing.T, f *autoLatencyFixture, auto bool) (svc *latencyService, current *time.Time, started, release chan struct{}, probes *atomic.Int32) {
	t.Helper()
	svc = f.h.ensureLatency()
	base := time.UnixMilli(40_000_000)
	current = new(time.Time)
	*current = base
	svc.now = func() time.Time { return *current }
	setLatencyTestConfig(t, f.h.repo, map[bool]string{true: "true", false: "false"}[auto], "180")
	snap, err := f.h.buildNetworkSnapshot(1, 0, nil)
	if err != nil {
		t.Fatal(err)
	}
	catalog := f.h.latencyCatalogFromSnapshot(snap, *current)
	svc.catalogProvider = func(context.Context) (latencyCatalog, error) { return catalog, nil }
	started = make(chan struct{})
	release = make(chan struct{})
	probes = &atomic.Int32{}
	var once sync.Once
	svc.probe = func(context.Context, latencyProbeKey) latencyProbeOutcome {
		probes.Add(1)
		once.Do(func() { close(started) })
		<-release
		return latencyProbeOutcome{Status: latencyStatusOK, LatencyMs: 12.5, HasLatency: true}
	}
	offset := f.segment.Key.stableOffset(180 * time.Second)
	if offset <= 0 {
		t.Fatal("test key needs a non-zero offset")
	}
	svc.tick(context.Background(), *current)
	waitLatencyIdle(t, svc)
	*current = current.Add(offset)
	svc.tick(context.Background(), *current)
	select {
	case <-started:
	case <-time.After(time.Second):
		t.Fatal("auto probe did not start")
	}
	return svc, current, started, release, probes
}

func TestLatencyAutoProbeRejectsStaleEntrySaveAndGeneration(t *testing.T) {
	cases := []struct {
		name   string
		mutate func(*testing.T, *autoLatencyFixture)
	}{
		{
			name: "entry port changed",
			mutate: func(t *testing.T, f *autoLatencyFixture) {
				if err := f.h.repo.DB().Exec(`UPDATE forward_port SET port = 31002 WHERE forward_id = ?`, f.forwardID).Error; err != nil {
					t.Fatal(err)
				}
			},
		},
		{
			name: "tcp eligibility removed",
			mutate: func(t *testing.T, f *autoLatencyFixture) {
				if err := f.h.repo.DB().Exec(`UPDATE chain_tunnel SET protocol = 'udp-only' WHERE tunnel_id = 71 AND node_id = 70`).Error; err != nil {
					t.Fatal(err)
				}
			},
		},
		{
			name: "target changed during probe",
			mutate: func(t *testing.T, f *autoLatencyFixture) {
				if err := f.h.repo.DB().Exec(`UPDATE forward SET remote_addr = '203.0.113.6:443' WHERE id = ?`, f.forwardID).Error; err != nil {
					t.Fatal(err)
				}
			},
		},
		{
			name: "pause and resume generation changed",
			mutate: func(t *testing.T, f *autoLatencyFixture) {
				now := time.Now().UnixMilli() + 1000
				if err := f.h.repo.DB().Exec(`UPDATE forward SET status = 0, updated_time = ? WHERE id = ?`, now, f.forwardID).Error; err != nil {
					t.Fatal(err)
				}
				if err := f.h.repo.DB().Exec(`UPDATE forward SET status = 1, updated_time = ? WHERE id = ?`, now+1, f.forwardID).Error; err != nil {
					t.Fatal(err)
				}
			},
		},
		{
			name: "auto disabled during probe",
			mutate: func(t *testing.T, f *autoLatencyFixture) {
				setLatencyTestConfig(t, f.h.repo, "false", "180")
			},
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			f := newAutoLatencyFixture(t)
			svc, _, _, release, _ := startAutoProbe(t, f, true)
			tc.mutate(t, f)
			close(release)
			waitLatencyIdle(t, svc)
			if got := svc.segmentResult(f.segment, svc.now(), 180); got.Status != latencyStatusUntested || got.LatencyMs != nil {
				t.Fatalf("stale auto result was published: %+v", got)
			}
		})
	}

	t.Run("save pending blocks dispatch", func(t *testing.T) {
		f := newAutoLatencyFixture(t)
		f.h.forwardUpdates.Store(f.forwardID, struct{}{})
		defer f.h.forwardUpdates.Delete(f.forwardID)
		svc := f.h.ensureLatency()
		base := time.UnixMilli(40_000_000)
		svc.now = func() time.Time { return base }
		setLatencyTestConfig(t, f.h.repo, "true", "180")
		snap, err := f.h.buildNetworkSnapshot(1, 0, nil)
		if err != nil {
			t.Fatal(err)
		}
		catalog := f.h.latencyCatalogFromSnapshot(snap, base)
		svc.catalogProvider = func(context.Context) (latencyCatalog, error) { return catalog, nil }
		var probes atomic.Int32
		svc.probe = func(context.Context, latencyProbeKey) latencyProbeOutcome {
			probes.Add(1)
			return latencyProbeOutcome{Status: latencyStatusOK, LatencyMs: 1, HasLatency: true}
		}
		offset := f.segment.Key.stableOffset(180 * time.Second)
		svc.tick(context.Background(), base)
		waitLatencyIdle(t, svc)
		svc.tick(context.Background(), base.Add(offset))
		waitLatencyIdle(t, svc)
		if probes.Load() != 0 {
			t.Fatalf("save-pending forward dispatched %d probes", probes.Load())
		}
	})

	t.Run("fresh probe stores result", func(t *testing.T) {
		f := newAutoLatencyFixture(t)
		svc, current, _, release, _ := startAutoProbe(t, f, true)
		close(release)
		waitLatencyIdle(t, svc)
		if got := svc.segmentResult(f.segment, *current, 180); got.Status != latencyStatusOK || got.LatencyMs == nil || *got.LatencyMs != 12.5 {
			t.Fatalf("fresh auto result not stored: %+v", got)
		}
	})
}

func TestRealmRenderHonorsChainProtocolUDPAndTCPOnly(t *testing.T) {
	a, _, _ := setupForwardReconciliation(t, nil)
	for _, tc := range []struct {
		protocol  string
		wantUDP   bool
		portNet   string
		assertCfg []string
	}{
		{"udp-only", false, "udp", []string{"no_tcp = true, use_udp = true"}},
		{"tcp-only", true, "tcp", []string{"use_udp = false"}},
	} {
		t.Run(tc.protocol, func(t *testing.T) {
			if err := a.h.repo.DB().Model(&model.ChainTunnel{}).Where("tunnel_id = ?", 10).Update("protocol", tc.protocol).Error; err != nil {
				t.Fatal(err)
			}
			endpoints, ports, err := a.h.realmNodeEndpoints(1, realmRenderOptions{})
			if err != nil {
				t.Fatal(err)
			}
			if len(endpoints) != 1 {
				t.Fatalf("expected one %s endpoint, got %+v", tc.protocol, endpoints)
			}
			if tc.wantUDP {
				if endpoints[0].NoTCP || endpoints[0].UseUDP == nil || *endpoints[0].UseUDP {
					t.Fatalf("expected TCP-only endpoint, got %+v", endpoints[0])
				}
			} else if !endpoints[0].NoTCP || endpoints[0].UseUDP == nil || !*endpoints[0].UseUDP {
				t.Fatalf("expected UDP-only endpoint, got %+v", endpoints[0])
			}
			if len(ports) != 1 || ports[0]["network"] != tc.portNet {
				t.Fatalf("expected port network %q, got %+v", tc.portNet, ports)
			}
			rendered, err := kernel.RenderRealm(endpoints)
			if err != nil {
				t.Fatal(err)
			}
			cfg := rendered.Files[0].Content
			for _, want := range tc.assertCfg {
				if !strings.Contains(cfg, want) {
					t.Fatalf("rendered config misses %q:\n%s", want, cfg)
				}
			}
		})
	}
}

func TestLegacyBareChainProtocolsKeepTCPAndUDPAndExplicitMarkersStaySingle(t *testing.T) {
	for _, protocol := range []string{"tcp", "udp", "tls", "wss", "mtls", "mwss", "mtcp", "kcp"} {
		t.Run("legacy "+protocol, func(t *testing.T) {
			a, _, _ := setupForwardReconciliation(t, nil)
			if err := a.h.repo.DB().Model(&model.ChainTunnel{}).Where("tunnel_id = ?", 10).Update("protocol", protocol).Error; err != nil {
				t.Fatal(err)
			}
			endpoints, ports, err := a.h.realmNodeEndpoints(1, realmRenderOptions{})
			if err != nil {
				t.Fatal(err)
			}
			if len(endpoints) != 1 || endpoints[0].NoTCP || endpoints[0].UseUDP != nil {
				t.Fatalf("legacy %q must keep TCP+UDP render, got %+v", protocol, endpoints)
			}
			if len(ports) != 1 || ports[0]["network"] != "tcp,udp" {
				t.Fatalf("legacy %q must meter both protocols, got %+v", protocol, ports)
			}
			rendered, err := kernel.RenderRealm(endpoints)
			if err != nil {
				t.Fatal(err)
			}
			cfg := rendered.Files[0].Content
			if strings.Contains(cfg, "no_tcp") || strings.Contains(cfg, "use_udp = false") || !strings.Contains(cfg, "use_udp = true") {
				t.Fatalf("legacy %q rendered config closed a protocol:\n%s", protocol, cfg)
			}
			snap, err := a.h.buildNetworkSnapshot(1, 0, nil)
			if err != nil {
				t.Fatal(err)
			}
			var seg *network.Segment
			for i := range snap.Segments {
				if snap.Segments[i].ForwardID == 31 {
					seg = &snap.Segments[i]
					break
				}
			}
			if seg == nil || len(seg.Protocols) != 2 || !seg.TCPSupported || snap.Results[seg.ID].Status == network.ResultUnsupported {
				t.Fatalf("legacy %q snapshot must report TCP+UDP: %+v results=%+v", protocol, seg, snap.Results)
			}
			latencySegs := a.h.latencySegmentsFromSnapshot(snap, time.Now())
			if len(latencySegs) != 1 || latencySegs[0].Unsupported || latencySegs[0].Key.Protocol != "tcp" {
				t.Fatalf("legacy %q latency segment must stay TCP-capable: %+v", protocol, latencySegs)
			}
		})
	}
	for _, tc := range []struct {
		protocol string
		wantUDP  bool
		network  string
	}{
		{"udp-only", false, "udp"},
		{"tcp-only", true, "tcp"},
	} {
		t.Run(tc.protocol, func(t *testing.T) {
			a, _, _ := setupForwardReconciliation(t, nil)
			if err := a.h.repo.DB().Model(&model.ChainTunnel{}).Where("tunnel_id = ?", 10).Update("protocol", tc.protocol).Error; err != nil {
				t.Fatal(err)
			}
			endpoints, ports, err := a.h.realmNodeEndpoints(1, realmRenderOptions{})
			if err != nil {
				t.Fatal(err)
			}
			if len(endpoints) != 1 || len(ports) != 1 || ports[0]["network"] != tc.network {
				t.Fatalf("explicit %q mismatch endpoints=%+v ports=%+v", tc.protocol, endpoints, ports)
			}
			if tc.wantUDP {
				if endpoints[0].NoTCP || endpoints[0].UseUDP == nil || *endpoints[0].UseUDP {
					t.Fatalf("expected tcp-only endpoint: %+v", endpoints[0])
				}
			} else if !endpoints[0].NoTCP || endpoints[0].UseUDP == nil || !*endpoints[0].UseUDP {
				t.Fatalf("expected udp-only endpoint: %+v", endpoints[0])
			}
			snap, err := a.h.buildNetworkSnapshot(1, 0, nil)
			if err != nil {
				t.Fatal(err)
			}
			var seg *network.Segment
			for i := range snap.Segments {
				if snap.Segments[i].ForwardID == 31 {
					seg = &snap.Segments[i]
					break
				}
			}
			if seg == nil || len(seg.Protocols) != 1 || seg.Protocols[0] != tc.network || seg.TCPSupported != tc.wantUDP {
				t.Fatalf("explicit %q snapshot mismatch: %+v", tc.protocol, seg)
			}
			latencySegs := a.h.latencySegmentsFromSnapshot(snap, time.Now())
			if len(latencySegs) != 1 || latencySegs[0].Unsupported == tc.wantUDP || latencySegs[0].Key.Protocol != tc.network {
				t.Fatalf("explicit %q latency mismatch: %+v", tc.protocol, latencySegs)
			}
		})
	}
}

func TestForwardListGeoHidesUnauthorizedManualCountries(t *testing.T) {
	f := newNetworkDomainFixture(t)
	f.exec(`UPDATE node SET country_override = 'DE', extra_ips = '198.51.100.55' WHERE id = ?`, f.nodeHK)
	f.exec(`UPDATE node SET extra_ips = '198.51.100.55' WHERE id = ?`, f.nodeHidden)
	hiddenTarget := f.addForward(2, "alice_domain", "hidden target", f.tunnelHK, "203.0.113.30:443", f.nodeHK, 32001)
	sharedTarget := f.addForward(2, "alice_domain", "shared target", f.tunnelHK, "198.51.100.55:443", f.nodeHK, 32002)
	f.exec(`UPDATE forward_port SET in_ip = '192.0.2.10' WHERE forward_id = ?`, hiddenTarget)

	out := postJSON(t, f.router, f.userToken, "/api/v1/forward/list", map[string]interface{}{})
	if out.Code != 0 {
		t.Fatalf("forward list failed: code=%d msg=%q", out.Code, out.Msg)
	}
	items := out.Data.([]interface{})
	geoFor := func(forwardID int64) map[string]interface{} {
		for _, raw := range items {
			item := raw.(map[string]interface{})
			if asInt64(item["id"], 0) != forwardID {
				continue
			}
			geo, _ := item["addressGeo"].(map[string]interface{})
			return geo
		}
		t.Fatalf("forward %d missing from list: %+v", forwardID, items)
		return nil
	}
	entryGeo := geoFor(hiddenTarget)
	if loc, _ := entryGeo["192.0.2.10"].(map[string]interface{}); loc == nil || loc["countrySource"] != "manual" || loc["countryCode"] != "DE" {
		t.Fatalf("explicit entry override must stay visible: %+v", entryGeo)
	}
	if loc, _ := entryGeo["203.0.113.30"].(map[string]interface{}); loc != nil && (loc["countrySource"] == "manual" || loc["countryCode"] == "US") {
		t.Fatalf("hidden node manual country leaked: %+v", loc)
	}
	sharedGeo := geoFor(sharedTarget)
	if loc, _ := sharedGeo["198.51.100.55"].(map[string]interface{}); loc != nil && loc["countrySource"] == "manual" {
		t.Fatalf("shared IP spread a manual override: %+v", loc)
	}
	if loc, _ := sharedGeo["198.51.100.55"].(map[string]interface{}); loc != nil && loc["countryCode"] == "US" {
		t.Fatalf("hidden shared node override leaked: %+v", loc)
	}
}

func TestNetworkSnapshotRevisionIgnoresSubThresholdTraffic(t *testing.T) {
	f := newNetworkDomainFixture(t)
	f.addForward(2, "alice_domain", "revision rule", f.tunnelHK, "198.51.100.8:22001", f.nodeHK, 33001)
	snapshot := func() map[string]interface{} {
		t.Helper()
		out := postJSON(t, f.router, f.userToken, "/api/v1/network/snapshot", map[string]interface{}{})
		if out.Code != 0 {
			t.Fatalf("snapshot failed: code=%d msg=%q", out.Code, out.Msg)
		}
		return out.Data.(map[string]interface{})
	}
	first := snapshot()
	rev := first["revision"].(string)
	f.exec(`UPDATE user SET in_flow = in_flow + 12345, out_flow = out_flow + 2345 WHERE id = 2`)
	second := snapshot()
	if second["revision"].(string) != rev {
		t.Fatalf("sub-threshold user traffic changed revision")
	}
	f.exec(`UPDATE user_tunnel SET in_flow = in_flow + 4321, out_flow = out_flow + 1234 WHERE user_id = 2 AND tunnel_id = ?`, f.tunnelHK)
	third := snapshot()
	if third["revision"].(string) != rev {
		t.Fatalf("sub-threshold grant traffic changed revision")
	}
	f.exec(`UPDATE user_tunnel SET flow_mib = 1, in_flow = 1048576, out_flow = 0 WHERE user_id = 2 AND tunnel_id = ?`, f.tunnelHK)
	overQuota := snapshot()
	if overQuota["revision"].(string) == rev {
		t.Fatalf("quota exhaustion must change revision")
	}
	f.exec(`UPDATE user_tunnel SET flow_mib = 0, flow = 99999, in_flow = 0, out_flow = 0 WHERE user_id = 2 AND tunnel_id = ?`, f.tunnelHK)
	restored := snapshot()
	if restored["revision"].(string) == overQuota["revision"].(string) {
		t.Fatalf("quota restoration must change revision")
	}
	f.exec(`UPDATE user SET exp_time = 1 WHERE id = 2`)
	expired := snapshot()
	if expired["revision"].(string) == restored["revision"].(string) {
		t.Fatalf("expiry status must change revision")
	}
}

func TestNetworkRefreshProtectsExpensiveWorkBeforeGraphAndDNS(t *testing.T) {
	router, h, token, seg := newLatencyRefreshRouter(t)
	svc := h.ensureLatency()
	var calls atomic.Int32
	svc.actorCatalogProvider = func(context.Context, int64, int) (latencyCatalog, error) {
		calls.Add(1)
		return latencyCatalog{Revision: "rev-limit", Segments: []latencySegment{seg}}, nil
	}
	now := svc.now()
	nowMs := now.UnixMilli()
	svc.manualMu.Lock()
	svc.manualHits = map[int64][]int64{1: make([]int64, latencyManualRefreshBurst)}
	for i := range svc.manualHits[1] {
		svc.manualHits[1][i] = nowMs
	}
	svc.manualMu.Unlock()
	out := postJSON(t, router, token, "/api/v1/network/refresh", map[string]interface{}{
		"forwardId": seg.ForwardID, "segmentId": seg.ID, "revision": "rev-limit",
	})
	if out.Code != 429 || calls.Load() != 0 {
		t.Fatalf("rate limited request reached graph: code=%d calls=%d", out.Code, calls.Load())
	}
	svc.manualMu.Lock()
	svc.manualHits = make(map[int64][]int64)
	svc.requestInFlight = latencyManualRequestConcurrency
	svc.manualMu.Unlock()
	out = postJSON(t, router, token, "/api/v1/network/refresh", map[string]interface{}{
		"forwardId": seg.ForwardID, "segmentId": seg.ID, "revision": "rev-limit",
	})
	if out.Code != 0 || calls.Load() != 0 {
		t.Fatalf("request budget busy reached graph: code=%d msg=%q calls=%d", out.Code, out.Msg, calls.Load())
	}
	if result := out.Data.(map[string]interface{})["result"].(map[string]interface{}); result["status"] != latencyStatusBusy {
		t.Fatalf("expected busy result from resource budget, got %+v", result)
	}
	svc.manualMu.Lock()
	svc.requestInFlight = 0
	svc.manualMu.Unlock()
}

func TestNetworkSnapshotContextCancellationStopsDNSWithoutDroppingGrace(t *testing.T) {
	f := newNetworkDomainFixture(t)
	f.addForward(2, "alice_domain", "cancel domain", f.tunnelHK, "cancel.example:22001", f.nodeHK, 34001)
	f.setLookup(func(string) ([]net.IP, error) {
		return []net.IP{net.ParseIP("198.51.100.8")}, nil
	})
	if _, err := f.h.buildNetworkSnapshotContext(context.Background(), 2, 1, nil); err != nil {
		t.Fatalf("initial snapshot: %v", err)
	}
	f.h.realmDNS.mu.Lock()
	_, cached := f.h.realmDNS.recent["cancel.example"]
	f.h.realmDNS.mu.Unlock()
	if !cached {
		t.Fatal("expected grace DNS entry before cancellation")
	}

	started := make(chan struct{})
	release := make(chan struct{})
	var once sync.Once
	f.setLookup(func(string) ([]net.IP, error) {
		once.Do(func() { close(started) })
		<-release
		return []net.IP{net.ParseIP("198.51.100.8")}, nil
	})
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() {
		_, err := f.h.buildNetworkSnapshotContext(ctx, 2, 1, nil)
		done <- err
	}()
	select {
	case <-started:
	case <-time.After(time.Second):
		t.Fatal("DNS lookup did not start")
	}
	cancel()
	select {
	case err := <-done:
		if !errors.Is(err, context.Canceled) {
			t.Fatalf("expected context cancellation, got %v", err)
		}
	case <-time.After(time.Second):
		t.Fatal("snapshot did not stop promptly after cancellation")
	}
	close(release)
	f.h.realmDNS.mu.Lock()
	_, cached = f.h.realmDNS.recent["cancel.example"]
	f.h.realmDNS.mu.Unlock()
	if !cached {
		t.Fatal("canceled DNS lookup dropped validated grace answer")
	}
}

func TestLatencyAutoDisabledStillReclaimsDeletedSegmentsAndResults(t *testing.T) {
	svc, r := newLatencyTestService(t)
	current := time.UnixMilli(60_000_000)
	svc.now = func() time.Time { return current }
	key := latencyProbeKey{SourceNodeID: 2, TargetIP: "192.0.2.2", TargetPort: 443, Protocol: "tcp"}
	seg := latencySegment{ID: "seg-gone", ForwardID: 1, Key: key}
	var catalog latencyCatalog
	catalog = latencyCatalog{Revision: "rev-a", Segments: []latencySegment{seg}}
	svc.catalogProvider = func(context.Context) (latencyCatalog, error) { return catalog, nil }
	var probes atomic.Int32
	svc.probe = func(context.Context, latencyProbeKey) latencyProbeOutcome {
		probes.Add(1)
		return latencyProbeOutcome{Status: latencyStatusOK, LatencyMs: 8, HasLatency: true}
	}
	setLatencyTestConfig(t, r, "true", "180")
	svc.tick(context.Background(), current)
	waitLatencyIdle(t, svc)
	svc.mu.Lock()
	svc.seq++
	svc.results[key] = latencyStoredResult{Status: latencyStatusOK, LatencyMs: 8, HasLatency: true, CheckedAt: current.UnixMilli(), Seq: svc.seq}
	svc.mu.Unlock()
	if probes.Load() != 0 {
		t.Fatalf("unexpected probe during setup: %d", probes.Load())
	}

	setLatencyTestConfig(t, r, "false", "180")
	catalog = latencyCatalog{Revision: "rev-b"}
	current = current.Add(latencyCatalogRefreshInterval + time.Second)
	svc.tick(context.Background(), current)
	waitLatencyIdle(t, svc)
	svc.mu.Lock()
	_, resultStillThere := svc.results[key]
	svc.mu.Unlock()
	if resultStillThere {
		t.Fatal("deleted segment result was not reclaimed while auto disabled")
	}
	current = current.Add(latencySegmentTombstoneTTL + time.Second)
	svc.tick(context.Background(), current)
	waitLatencyIdle(t, svc)
	svc.mu.Lock()
	_, segmentStillThere := svc.segments["seg-gone"]
	svc.mu.Unlock()
	if segmentStillThere {
		t.Fatal("deleted segment tombstone was not reclaimed while auto disabled")
	}
	if probes.Load() != 0 {
		t.Fatalf("disabled auto dispatched %d probes", probes.Load())
	}
	if _, _, err := svc.runProbe(context.Background(), key, latencyProbeOptions{}); err != nil {
		t.Fatalf("manual probe failed while auto disabled: %v", err)
	}
	if probes.Load() != 1 {
		t.Fatalf("manual probe count = %d, want 1", probes.Load())
	}
}
