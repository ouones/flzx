package handler

import (
	"testing"
	"time"

	"go-backend/internal/authtest"
	"go-backend/internal/kernel"
	"go-backend/internal/store/model"
	"go-backend/internal/store/repo"
)

func TestTrafficScopesExposedByListsAndStatisticsAPI(t *testing.T) {
	router, h, r, secret := setupUsersTestRouter(t)
	adminToken, err := authtest.Session(r, 1, secret)
	if err != nil {
		t.Fatalf("admin token: %v", err)
	}
	now := time.Date(2026, 12, 3, 12, 0, 0, 0, time.UTC)
	nowMs := now.UnixMilli()
	statements := []string{
		`INSERT INTO node(id, name, secret, server_ip, port, tcp_listen_addr, udp_listen_addr, created_time, updated_time, status) VALUES(1, 'node-a', 's1', '198.51.100.1', '30000-39999', '[::]', '[::]', ?, ?, 1)`,
		`INSERT INTO node(id, name, secret, server_ip, port, tcp_listen_addr, udp_listen_addr, created_time, updated_time, status) VALUES(2, 'node-b', 's2', '198.51.100.2', '30000-39999', '[::]', '[::]', ?, ?, 1)`,
		`INSERT INTO tunnel(id, name, traffic_ratio, type, flow, created_time, updated_time, status, in_ip, inx) VALUES(1, 'zero-ratio', 0, 1, 1, ?, ?, 1, NULL, 0)`,
		`INSERT INTO tunnel(id, name, traffic_ratio, type, flow, created_time, updated_time, status, in_ip, inx) VALUES(2, 'triple-dual', 3, 1, 2, ?, ?, 1, NULL, 0)`,
		`INSERT INTO forward(id, user_id, user_name, name, tunnel_id, remote_addr, strategy, created_time, updated_time, status, inx) VALUES(20, 1, 'admin', 'f20', 1, '192.0.2.1:80', 'round', ?, ?, 1, 0)`,
		`INSERT INTO forward(id, user_id, user_name, name, tunnel_id, remote_addr, strategy, created_time, updated_time, status, inx) VALUES(21, 1, 'admin', 'f21', 2, '192.0.2.2:80', 'round', ?, ?, 1, 1)`,
		`INSERT INTO forward_port(forward_id, node_id, port) VALUES(20, 1, 30001)`,
		`INSERT INTO forward_port(forward_id, node_id, port) VALUES(21, 1, 30002)`,
		`INSERT INTO forward_port(forward_id, node_id, port) VALUES(21, 2, 30002)`,
	}
	for _, statement := range statements {
		if err := r.DB().Exec(statement, nowMs, nowMs).Error; err != nil {
			t.Fatalf("seed: %v", err)
		}
	}
	if _, err := r.ApplyTrafficAccounting([]repo.FlowUploadCounterDelta{
		{ForwardID: 20, NodeID: 1, TunnelID: 1, InFlow: 300, OutFlow: 400, BilledInFlow: 0, BilledOutFlow: 0},
		{ForwardID: 21, NodeID: 1, TunnelID: 2, InFlow: 50, OutFlow: 70, BilledInFlow: 300, BilledOutFlow: 420},
		{ForwardID: 21, NodeID: 2, TunnelID: 2, InFlow: 10, OutFlow: 20, BilledInFlow: 60, BilledOutFlow: 120},
	}, nil, time.Now()); err != nil {
		t.Fatalf("apply: %v", err)
	}

	listItem := func(path string, id int64) map[string]interface{} {
		t.Helper()
		res := postJSON(t, router, adminToken, path, map[string]interface{}{})
		if res.Code != 0 {
			t.Fatalf("%s failed: %+v", path, res)
		}
		for _, raw := range res.Data.([]interface{}) {
			item := raw.(map[string]interface{})
			if int64(item["id"].(float64)) == id {
				return item
			}
		}
		t.Fatalf("%s missing id %d", path, id)
		return nil
	}
	nodeA := listItem("/api/v1/node/list", 1)
	nodeB := listItem("/api/v1/node/list", 2)
	if nodeA["inFlow"] != float64(350) || nodeA["outFlow"] != float64(470) ||
		nodeB["inFlow"] != float64(10) || nodeB["outFlow"] != float64(20) {
		t.Fatalf("node traffic = %+v / %+v", nodeA, nodeB)
	}
	tun1 := listItem("/api/v1/tunnel/list", 1)
	tun2 := listItem("/api/v1/tunnel/list", 2)
	if tun1["inFlow"] != float64(300) || tun1["outFlow"] != float64(400) ||
		tun2["inFlow"] != float64(60) || tun2["outFlow"] != float64(90) {
		t.Fatalf("tunnel traffic = %+v / %+v", tun1, tun2)
	}
	f20 := listItem("/api/v1/forward/list", 20)
	f21 := listItem("/api/v1/forward/list", 21)
	// Tunnel 1 has ratio 0 and tunnel 2 ratio 3 x dual: real bytes stay raw.
	if f20["inFlow"] != float64(300) || f20["outFlow"] != float64(400) || f20["rawInFlow"] != float64(300) {
		t.Fatalf("forward 20 traffic = %+v", f20)
	}
	if f21["inFlow"] != float64(60) || f21["outFlow"] != float64(90) || f21["rawOutFlow"] != float64(90) {
		t.Fatalf("forward 21 traffic = %+v", f21)
	}

	series := func(body map[string]interface{}) (int64, int64, int) {
		t.Helper()
		res := postJSON(t, router, adminToken, "/api/v1/flow/statistics", body)
		if res.Code != 0 {
			t.Fatalf("flow/statistics %v failed: %+v", body, res)
		}
		points, ok := res.Data.([]interface{})
		if !ok {
			t.Fatalf("bad series type: %T", res.Data)
		}
		var in, out int64
		for _, raw := range points {
			pt := raw.(map[string]interface{})
			in += int64(pt["inFlow"].(float64))
			out += int64(pt["outFlow"].(float64))
			if int64(pt["flow"].(float64)) != int64(pt["inFlow"].(float64)+pt["outFlow"].(float64)) {
				t.Fatalf("flow != in + out: %+v", pt)
			}
		}
		return in, out, len(points)
	}
	for _, tc := range []struct {
		body       map[string]interface{}
		in, out    int64
		pointCount int
	}{
		{map[string]interface{}{}, 360, 490, 24},
		{map[string]interface{}{"scope": "node", "id": 1}, 350, 470, 24},
		{map[string]interface{}{"scope": "tunnel", "id": 2}, 60, 90, 24},
		{map[string]interface{}{"scope": "forward", "id": 21}, 60, 90, 24},
	} {
		in, out, count := series(tc.body)
		if in != tc.in || out != tc.out || count != 24 {
			t.Fatalf("statistics %v = in %d out %d len %d, want %d/%d/24", tc.body, in, out, count, tc.in, tc.out)
		}
	}
	if res := postJSON(t, router, adminToken, "/api/v1/flow/statistics", map[string]interface{}{"scope": "unknown"}); res.Code == 0 {
		t.Fatal("unknown scope accepted")
	}
	if res := postJSON(t, router, adminToken, "/api/v1/flow/statistics", map[string]interface{}{"scope": "node"}); res.Code == 0 {
		t.Fatal("missing object id accepted")
	}
	_ = h
}

func TestManualResetsPerScopeKeepStatusAndHistory(t *testing.T) {
	router, _, r, secret := setupUsersTestRouter(t)
	adminToken, err := authtest.Session(r, 1, secret)
	if err != nil {
		t.Fatalf("admin token: %v", err)
	}
	now := time.Date(2026, 12, 3, 12, 0, 0, 0, time.UTC)
	for _, statement := range []string{
		`INSERT INTO node(id, name, secret, server_ip, port, tcp_listen_addr, udp_listen_addr, created_time, updated_time, status) VALUES(1, 'node-a', 's1', '198.51.100.1', '30000-39999', '[::]', '[::]', 1000, 1000, 1)`,
		`INSERT INTO node(id, name, secret, server_ip, port, tcp_listen_addr, udp_listen_addr, created_time, updated_time, status) VALUES(2, 'node-b', 's2', '198.51.100.2', '30000-39999', '[::]', '[::]', 1000, 1000, 1)`,
		`INSERT INTO tunnel(id, name, traffic_ratio, type, flow, created_time, updated_time, status, in_ip, inx) VALUES(1, 't1', 1, 1, 1, 1000, 1000, 1, NULL, 0)`,
		`INSERT INTO forward(id, user_id, user_name, name, tunnel_id, remote_addr, strategy, created_time, updated_time, status, inx) VALUES(20, 1, 'admin', 'f20', 1, '192.0.2.1:80', 'round', 1000, 1000, 1, 0)`,
		`INSERT INTO forward(id, user_id, user_name, name, tunnel_id, remote_addr, strategy, created_time, updated_time, status, inx) VALUES(21, 1, 'admin', 'f21', 1, '192.0.2.1:81', 'round', 1000, 1000, 1, 1)`,
		`INSERT INTO forward_port(forward_id, node_id, port) VALUES(20, 1, 30001)`,
		`INSERT INTO forward_port(forward_id, node_id, port) VALUES(21, 2, 30002)`,
	} {
		if err := r.DB().Exec(statement).Error; err != nil {
			t.Fatalf("seed: %v", err)
		}
	}
	if _, err := r.ApplyTrafficAccounting([]repo.FlowUploadCounterDelta{
		{ForwardID: 20, NodeID: 1, TunnelID: 1, InFlow: 100, OutFlow: 200, BilledInFlow: 100, BilledOutFlow: 200},
		{ForwardID: 21, NodeID: 2, TunnelID: 1, InFlow: 300, OutFlow: 400, BilledInFlow: 300, BilledOutFlow: 400},
	}, nil, now); err != nil {
		t.Fatalf("apply: %v", err)
	}

	// Reset one rule: its own totals clear, status stays 1, sibling rule,
	// server and tunnel totals and history remain.
	if res := postJSON(t, router, adminToken, "/api/v1/forward/reset-flow", map[string]interface{}{"id": 20}); res.Code != 0 {
		t.Fatalf("forward reset failed: %+v", res)
	}
	var f20 model.Forward
	if err := r.DB().First(&f20, 20).Error; err != nil {
		t.Fatal(err)
	}
	if f20.InFlow != 0 || f20.OutFlow != 0 || f20.Status != 1 || f20.PauseReason != "" {
		t.Fatalf("forward 20 after reset: %+v", f20)
	}
	var f21 model.Forward
	if err := r.DB().First(&f21, 21).Error; err != nil || f21.InFlow != 300 || f21.OutFlow != 400 {
		t.Fatalf("sibling forward changed: %+v %v", f21, err)
	}
	var node1 model.Node
	if err := r.DB().First(&node1, 1).Error; err != nil || node1.InFlow != 100 || node1.OutFlow != 200 {
		t.Fatalf("node 1 changed by forward reset: %+v %v", node1, err)
	}
	var tun model.Tunnel
	if err := r.DB().First(&tun, 1).Error; err != nil || tun.InFlow != 400 || tun.OutFlow != 600 {
		t.Fatalf("tunnel changed by forward reset: %+v %v", tun, err)
	}
	// History buckets are untouched by manual reset.
	rows, err := r.ListTrafficFlowsSince("forward", 20, now.Add(-time.Hour).UnixMilli())
	if err != nil || len(rows) != 1 || rows[0].InFlow != 100 || rows[0].OutFlow != 200 {
		t.Fatalf("forward history after reset: %+v %v", rows, err)
	}

	// Node and tunnel resets are admin-only and only clear their own object.
	if res := postJSON(t, router, adminToken, "/api/v1/node/reset-flow", map[string]interface{}{"id": 1}); res.Code != 0 {
		t.Fatalf("node reset failed: %+v", res)
	}
	var node2 model.Node
	if err := r.DB().First(&node2, 2).Error; err != nil || node2.InFlow != 300 || node2.OutFlow != 400 {
		t.Fatalf("node 2 changed by node 1 reset: %+v %v", node2, err)
	}
	if err := r.DB().First(&node1, 1).Error; err != nil || node1.InFlow != 0 || node1.OutFlow != 0 || node1.Status != 1 {
		t.Fatalf("node 1 after reset: %+v %v", node1, err)
	}
	if res := postJSON(t, router, adminToken, "/api/v1/tunnel/reset-flow", map[string]interface{}{"id": 1}); res.Code != 0 {
		t.Fatalf("tunnel reset failed: %+v", res)
	}
	if err := r.DB().First(&tun, 1).Error; err != nil || tun.InFlow != 0 || tun.OutFlow != 0 || tun.Status != 1 {
		t.Fatalf("tunnel 1 after reset: %+v %v", tun, err)
	}
	if err := r.DB().First(&f21, 21).Error; err != nil || f21.InFlow != 300 || f21.OutFlow != 400 {
		t.Fatalf("forward 21 changed by tunnel reset: %+v %v", f21, err)
	}
	for _, path := range []string{"/api/v1/node/reset-flow", "/api/v1/tunnel/reset-flow"} {
		if res := postJSON(t, router, adminToken, path, map[string]interface{}{"id": 999}); res.Code == 0 {
			t.Fatalf("%s accepted missing object", path)
		}
	}
	// Non-admin user is denied by the middleware allowlist.
	if err := r.DB().Exec(`INSERT INTO user(id, user, pwd, role_id, exp_time, flow, in_flow, out_flow, flow_reset_time, num, created_time, updated_time, status) VALUES(5, 'bob', 'pwd', 1, 0, 100, 0, 0, 0, 10, 1000, 1000, 1)`).Error; err != nil {
		t.Fatal(err)
	}
	userToken, err := authtest.Session(r, 5, secret)
	if err != nil {
		t.Fatalf("user token: %v", err)
	}
	for _, path := range []string{"/api/v1/node/reset-flow", "/api/v1/tunnel/reset-flow"} {
		if res := postJSON(t, router, userToken, path, map[string]interface{}{"id": 1}); res.Code == 0 {
			t.Fatalf("non-admin %s accepted", path)
		}
	}
}

func TestRepeatedNodeReportingDoesNotDoubleCountScopes(t *testing.T) {
	a, _, _ := setupForwardReconciliation(t, nil)
	db := a.h.repo.DB()
	if err := db.Exec("UPDATE tunnel SET traffic_ratio=2, flow=2 WHERE id=10").Error; err != nil {
		t.Fatal(err)
	}
	counters := []agentKernelCounter{
		{InboundID: kernel.RealmCounterID(31), Proto: "tcp", Dir: "in", Bytes: 1000},
		{InboundID: kernel.RealmCounterID(31), Proto: "tcp", Dir: "out", Bytes: 2000},
	}
	// Seed baseline, then report growth twice; the third identical report and
	// the duplicate receipt sample must not add bytes again.
	a.h.applyRealmCounters(1, "e1", counters, time.Now())
	grown := []agentKernelCounter{
		{InboundID: kernel.RealmCounterID(31), Proto: "tcp", Dir: "in", Bytes: 2500},
		{InboundID: kernel.RealmCounterID(31), Proto: "tcp", Dir: "out", Bytes: 5000},
	}
	for i := 0; i < 3; i++ {
		a.h.applyRealmCounters(1, "e1", grown, time.Now().Add(time.Duration(i)*time.Second))
	}
	// Real bytes are 1500 upload / 3000 download in every scope, not scaled 2x2.
	var f model.Forward
	if err := db.First(&f, 31).Error; err != nil || f.InFlow != 1500 || f.OutFlow != 3000 || f.RawInFlow != 1500 || f.RawOutFlow != 3000 {
		t.Fatalf("forward real bytes: %+v %v", f, err)
	}
	var node model.Node
	if err := db.First(&node, 1).Error; err != nil || node.InFlow != 1500 || node.OutFlow != 3000 {
		t.Fatalf("node real bytes: %+v %v", node, err)
	}
	var tun model.Tunnel
	if err := db.First(&tun, 10).Error; err != nil || tun.InFlow != 1500 || tun.OutFlow != 3000 {
		t.Fatalf("tunnel real bytes: %+v %v", tun, err)
	}
	// Legacy user settlement still uses the 2x ratio and dual mode.
	var u model.User
	if err := db.First(&u, 2).Error; err != nil || u.InFlow != 6000 || u.OutFlow != 12000 {
		t.Fatalf("user billed bytes: %+v %v", u, err)
	}
	rows, err := a.h.repo.ListTrafficFlowsSince("global", 0, 0)
	if err != nil || len(rows) != 1 || rows[0].InFlow != 1500 || rows[0].OutFlow != 3000 {
		t.Fatalf("global history after duplicate reports: %+v %v", rows, err)
	}
}
