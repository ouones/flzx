package handler

import (
	"context"
	"net/http"
	"sync/atomic"
	"testing"
	"time"

	"go-backend/internal/authtest"
	"go-backend/internal/http/response"
)

func seedLatencyRefreshFixture(t *testing.T, h *Handler) (token string, segment latencySegment) {
	t.Helper()
	r := h.repo
	now := time.Now().UnixMilli()
	if err := r.DB().Exec(`
		INSERT INTO node(id, name, secret, server_ip, server_ip_v4, server_ip_v6, port, interface_name, version, created_time, updated_time, status, tcp_listen_addr, udp_listen_addr, inx)
		VALUES(10, 'lat-src', 'lat-src-secret', '192.0.2.1', '192.0.2.1', '', '30000-30010', '', 'v1', ?, ?, 1, '[::]', '[::]', 0)
	`, now, now).Error; err != nil {
		t.Fatalf("insert node: %v", err)
	}
	if err := r.DB().Exec(`
		INSERT INTO tunnel(id,name,type,created_time,updated_time,status,in_ip,inx) VALUES (20,'lat-tunnel',1,?,?,1,NULL,0)`, now, now).Error; err != nil {
		t.Fatalf("insert tunnel: %v", err)
	}
	if err := r.DB().Exec(`
		INSERT INTO forward(id,name,tunnel_id,remote_addr,strategy,in_flow,out_flow,created_time,updated_time,status,pause_reason,pause_pending,inx) VALUES (30,'lat-forward',20,'203.0.113.5:443','round',0,0,?,?,1,'',0,0)`, now, now).Error; err != nil {
		t.Fatalf("insert forward: %v", err)
	}
	secret := "users-test-secret"
	token, err := authtest.Session(r, 1, secret)
	if err != nil {
		t.Fatalf("admin token: %v", err)
	}
	segment = latencySegment{
		ID:        "f30-n10-p31001-t0-ip:203.0.113.5:443",
		ForwardID: 30,
		TunnelID:  20,
		Key: latencyProbeKey{
			SourceNodeID: 10, TargetIP: "203.0.113.5", TargetPort: 443, Protocol: "tcp",
		},
	}
	return token, segment
}

func newLatencyRefreshRouter(t *testing.T) (http.Handler, *Handler, string, latencySegment) {
	t.Helper()
	router, h, _, _ := setupUsersTestRouter(t)
	h.wsServer = nil
	token, seg := seedLatencyRefreshFixture(t, h)
	svc := h.ensureLatency()
	svc.validate = func(context.Context, latencySegment) bool { return true }
	svc.now = func() time.Time { return time.UnixMilli(100_000_000) }
	svc.probeRetryWait = 0
	return router, h, token, seg
}

func TestNetworkRefreshValidatesVersionSegmentAndAuthorizationWithoutDispatch(t *testing.T) {
	router, h, adminToken, seg := newLatencyRefreshRouter(t)
	svc := h.ensureLatency()
	var probes atomic.Int32
	svc.probe = func(context.Context, latencyProbeKey) latencyProbeOutcome {
		probes.Add(1)
		return latencyProbeOutcome{Status: latencyStatusOK, LatencyMs: 12.5, HasLatency: true}
	}
	svc.catalogProvider = func(context.Context) (latencyCatalog, error) {
		return latencyCatalog{Revision: "rev-1", Segments: []latencySegment{seg}}, nil
	}

	out := postJSON(t, router, adminToken, "/api/v1/network/refresh", map[string]interface{}{
		"forwardId": seg.ForwardID, "segmentId": seg.ID, "revision": "old-rev",
	})
	if out.Code != 409 {
		t.Fatalf("stale revision: expected 409, got %d (%s)", out.Code, out.Msg)
	}
	if probes.Load() != 0 {
		t.Fatalf("stale revision dispatched a probe")
	}

	for _, body := range []map[string]interface{}{
		{"forwardId": seg.ForwardID, "segmentId": "forged-segment", "revision": "rev-1"},
		{"forwardId": seg.ForwardID + 1, "segmentId": seg.ID, "revision": "rev-1"},
	} {
		out = postJSON(t, router, adminToken, "/api/v1/network/refresh", body)
		if out.Code == 0 || out.Msg != "转发或段不存在" {
			t.Fatalf("forged segment: expected unified not-found error, got code=%d msg=%q", out.Code, out.Msg)
		}
	}
	if probes.Load() != 0 {
		t.Fatalf("forged segment dispatched a probe")
	}

	out = postJSON(t, router, adminToken, "/api/v1/network/refresh", map[string]interface{}{
		"forwardId": seg.ForwardID, "segmentId": seg.ID, "revision": "rev-1",
	})
	if out.Code != 0 {
		t.Fatalf("valid refresh failed: code=%d msg=%q", out.Code, out.Msg)
	}
	if probes.Load() != 1 {
		t.Fatalf("expected one probe, got %d", probes.Load())
	}
	payload := out.Data.(map[string]interface{})
	if payload["revision"] != "rev-1" || payload["segmentId"] != seg.ID {
		t.Fatalf("unexpected refresh payload identity: %+v", payload)
	}
	result := payload["result"].(map[string]interface{})
	if result["status"] != latencyStatusOK || result["latencyMs"] != 12.5 {
		t.Fatalf("unexpected refresh result: %+v", result)
	}
}

func TestNetworkRefreshReturnsBlockedStatusesWithoutProbe(t *testing.T) {
	router, h, token, baseSeg := newLatencyRefreshRouter(t)
	svc := h.ensureLatency()
	var probes atomic.Int32
	svc.probe = func(context.Context, latencyProbeKey) latencyProbeOutcome {
		probes.Add(1)
		return latencyProbeOutcome{Status: latencyStatusOK, LatencyMs: 1, HasLatency: true}
	}
	cases := []struct {
		name   string
		mutate func(*latencySegment)
		status string
	}{
		{"paused", func(s *latencySegment) { s.Paused = true }, latencyStatusPaused},
		{"offline", func(s *latencySegment) { s.Offline = true }, latencyStatusOffline},
		{"udp only", func(s *latencySegment) { s.Unsupported = true }, latencyStatusUnsupported},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			seg := baseSeg
			tc.mutate(&seg)
			svc.catalogProvider = func(context.Context) (latencyCatalog, error) {
				return latencyCatalog{Revision: "rev-block", Segments: []latencySegment{seg}}, nil
			}
			out := postJSON(t, router, token, "/api/v1/network/refresh", map[string]interface{}{
				"forwardId": seg.ForwardID, "segmentId": seg.ID, "revision": "rev-block",
			})
			if out.Code != 0 {
				t.Fatalf("blocked refresh failed: code=%d msg=%q", out.Code, out.Msg)
			}
			payload := out.Data.(map[string]interface{})
			result := payload["result"].(map[string]interface{})
			if result["status"] != tc.status || result["latencyMs"] != nil {
				t.Fatalf("expected %s without value, got %+v", tc.status, result)
			}
		})
	}
	if probes.Load() != 0 {
		t.Fatalf("blocked segments dispatched %d probes", probes.Load())
	}
}

func TestNetworkRefreshBusyAndRateLimit(t *testing.T) {
	router, h, token, seg := newLatencyRefreshRouter(t)
	svc := h.ensureLatency()
	svc.catalogProvider = func(context.Context) (latencyCatalog, error) {
		return latencyCatalog{Revision: "rev-busy", Segments: []latencySegment{seg}}, nil
	}
	svc.probe = func(context.Context, latencyProbeKey) latencyProbeOutcome {
		return latencyProbeOutcome{Status: latencyStatusBusy, Message: "TCP探测队列已满，请稍后重试"}
	}
	out := postJSON(t, router, token, "/api/v1/network/refresh", map[string]interface{}{
		"forwardId": seg.ForwardID, "segmentId": seg.ID, "revision": "rev-busy",
	})
	if out.Code != 0 {
		t.Fatalf("busy refresh failed: code=%d msg=%q", out.Code, out.Msg)
	}
	result := out.Data.(map[string]interface{})["result"].(map[string]interface{})
	if result["status"] != latencyStatusBusy || result["latencyMs"] != nil {
		t.Fatalf("expected busy result, got %+v", result)
	}

	// The 31st request within the window is rate limited before dispatch.
	svc.probe = func(context.Context, latencyProbeKey) latencyProbeOutcome {
		return latencyProbeOutcome{Status: latencyStatusOK, LatencyMs: 3, HasLatency: true}
	}
	now := time.UnixMilli(200_000_000)
	svc.now = func() time.Time { return now }
	svc.manualMu.Lock()
	svc.manualHits = make(map[int64][]int64)
	svc.manualInFlight = 0
	svc.manualMu.Unlock()
	for i := 0; i < latencyManualRefreshBurst; i++ {
		out = postJSON(t, router, token, "/api/v1/network/refresh", map[string]interface{}{
			"forwardId": seg.ForwardID, "segmentId": seg.ID, "revision": "rev-busy",
		})
		if out.Code != 0 {
			t.Fatalf("request %d unexpectedly rejected: code=%d msg=%q", i+1, out.Code, out.Msg)
		}
	}
	out = postJSON(t, router, token, "/api/v1/network/refresh", map[string]interface{}{
		"forwardId": seg.ForwardID, "segmentId": seg.ID, "revision": "rev-busy",
	})
	if out.Code != 429 {
		t.Fatalf("expected 429 after burst, got code=%d msg=%q", out.Code, out.Msg)
	}
}

func TestNetworkRefreshRejectsConfigTargetChangeDuringProbe(t *testing.T) {
	router, h, token, seg := newLatencyRefreshRouter(t)
	svc := h.ensureLatency()
	revision := "rev-start"
	svc.catalogProvider = func(context.Context) (latencyCatalog, error) {
		return latencyCatalog{Revision: revision, Segments: []latencySegment{seg}}, nil
	}
	started := make(chan struct{})
	release := make(chan struct{})
	svc.probe = func(context.Context, latencyProbeKey) latencyProbeOutcome {
		close(started)
		<-release
		return latencyProbeOutcome{Status: latencyStatusOK, LatencyMs: 55, HasLatency: true}
	}
	done := make(chan response.R, 1)
	go func() {
		done <- postJSON(t, router, token, "/api/v1/network/refresh", map[string]interface{}{
			"forwardId": seg.ForwardID, "segmentId": seg.ID, "revision": "rev-start",
		})
	}()
	<-started
	revision = "rev-changed"
	close(release)
	out := <-done
	if out.Code != 409 {
		t.Fatalf("expected stale revision error, got code=%d msg=%q", out.Code, out.Msg)
	}
	if got := svc.segmentResult(seg, svc.now(), 180); got.Status != latencyStatusUntested {
		t.Fatalf("stale probe response was stored: %+v", got)
	}
}

func TestNetworkRefreshJoinsInFlightProbeAndReturnsSameResult(t *testing.T) {
	router, h, token, seg := newLatencyRefreshRouter(t)
	svc := h.ensureLatency()
	svc.catalogProvider = func(context.Context) (latencyCatalog, error) {
		return latencyCatalog{Revision: "rev-join", Segments: []latencySegment{seg}}, nil
	}
	started := make(chan struct{})
	release := make(chan struct{})
	var count atomic.Int32
	svc.probe = func(context.Context, latencyProbeKey) latencyProbeOutcome {
		count.Add(1)
		close(started)
		<-release
		return latencyProbeOutcome{Status: latencyStatusOK, LatencyMs: 19, HasLatency: true}
	}
	body := map[string]interface{}{
		"forwardId": seg.ForwardID, "segmentId": seg.ID, "revision": "rev-join",
	}
	done := make(chan response.R, 2)
	go func() { done <- postJSON(t, router, token, "/api/v1/network/refresh", body) }()
	<-started
	go func() { done <- postJSON(t, router, token, "/api/v1/network/refresh", body) }()
	time.Sleep(20 * time.Millisecond)
	close(release)
	for i := 0; i < 2; i++ {
		out := <-done
		if out.Code != 0 {
			t.Fatalf("refresh %d failed: code=%d msg=%q", i, out.Code, out.Msg)
		}
		result := out.Data.(map[string]interface{})["result"].(map[string]interface{})
		if result["status"] != latencyStatusOK || result["latencyMs"] != float64(19) {
			t.Fatalf("refresh %d result: %+v", i, result)
		}
	}
	if count.Load() != 1 {
		t.Fatalf("expected one shared probe, got %d", count.Load())
	}
}

func TestNetworkRefreshRetriesTimeoutOnce(t *testing.T) {
	t.Run("timeout then ok", func(t *testing.T) {
		router, h, token, seg := newLatencyRefreshRouter(t)
		svc := h.ensureLatency()
		svc.catalogProvider = func(context.Context) (latencyCatalog, error) {
			return latencyCatalog{Revision: "rev-retry", Segments: []latencySegment{seg}}, nil
		}
		var probes atomic.Int32
		svc.probe = func(context.Context, latencyProbeKey) latencyProbeOutcome {
			if probes.Add(1) == 1 {
				return latencyProbeOutcome{Status: latencyStatusTimeout, Message: "等待服务器响应超时"}
			}
			return latencyProbeOutcome{Status: latencyStatusOK, LatencyMs: 17, HasLatency: true}
		}
		out := postJSON(t, router, token, "/api/v1/network/refresh", map[string]interface{}{
			"forwardId": seg.ForwardID, "segmentId": seg.ID, "revision": "rev-retry",
		})
		if out.Code != 0 {
			t.Fatalf("refresh failed: code=%d msg=%q", out.Code, out.Msg)
		}
		result := out.Data.(map[string]interface{})["result"].(map[string]interface{})
		if result["status"] != latencyStatusOK || result["latencyMs"] != float64(17) {
			t.Fatalf("expected retried ok result, got %+v", result)
		}
		if probes.Load() != 2 {
			t.Fatalf("expected two attempts, got %d", probes.Load())
		}
	})

	t.Run("two timeouts", func(t *testing.T) {
		router, h, token, seg := newLatencyRefreshRouter(t)
		svc := h.ensureLatency()
		svc.catalogProvider = func(context.Context) (latencyCatalog, error) {
			return latencyCatalog{Revision: "rev-retry2", Segments: []latencySegment{seg}}, nil
		}
		var probes atomic.Int32
		svc.probe = func(context.Context, latencyProbeKey) latencyProbeOutcome {
			probes.Add(1)
			return latencyProbeOutcome{Status: latencyStatusTimeout, Message: "等待服务器响应超时"}
		}
		out := postJSON(t, router, token, "/api/v1/network/refresh", map[string]interface{}{
			"forwardId": seg.ForwardID, "segmentId": seg.ID, "revision": "rev-retry2",
		})
		if out.Code != 0 {
			t.Fatalf("refresh failed: code=%d msg=%q", out.Code, out.Msg)
		}
		result := out.Data.(map[string]interface{})["result"].(map[string]interface{})
		if result["status"] != latencyStatusTimeout {
			t.Fatalf("expected timeout result, got %+v", result)
		}
		if probes.Load() != 2 {
			t.Fatalf("expected two attempts, got %d", probes.Load())
		}
	})
}
