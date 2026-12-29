package repo

import (
	"path/filepath"
	"testing"
	"time"

	"go-backend/internal/store/model"
)

type trafficScopeSeed struct {
	repo *Repository
	now  time.Time
}

func seedTrafficScopeFixture(t *testing.T) trafficScopeSeed {
	t.Helper()
	r, err := Open(filepath.Join(t.TempDir(), "traffic-scope.db"))
	if err != nil {
		t.Fatalf("open repo: %v", err)
	}
	t.Cleanup(func() { _ = r.Close() })
	base := time.Date(2026, 12, 2, 10, 15, 0, 0, time.UTC)
	if err := r.DB().Exec(`INSERT INTO user(id, user, pwd, role_id, exp_time, flow, in_flow, out_flow, flow_reset_time, num, created_time, updated_time, status) VALUES(2, 'owner', 'pwd', 1, 0, 100, 0, 0, 0, 10, ?, ?, 1)`, base.UnixMilli(), base.UnixMilli()).Error; err != nil {
		t.Fatalf("insert user: %v", err)
	}
	for _, statement := range []string{
		`INSERT INTO node(id, name, secret, server_ip, port, tcp_listen_addr, udp_listen_addr, created_time, updated_time, status) VALUES(1, 'node-a', 's1', '198.51.100.1', '30000-39999', '[::]', '[::]', 1000, 1000, 1)`,
		`INSERT INTO node(id, name, secret, server_ip, port, tcp_listen_addr, udp_listen_addr, created_time, updated_time, status) VALUES(2, 'node-b', 's2', '198.51.100.2', '30000-39999', '[::]', '[::]', 1000, 1000, 1)`,
		`INSERT INTO tunnel(id, name, traffic_ratio, type, flow, created_time, updated_time, status, in_ip, inx) VALUES(1, 't1', 0.0, 1, 1, 1000, 1000, 1, NULL, 0)`,
		`INSERT INTO tunnel(id, name, traffic_ratio, type, flow, created_time, updated_time, status, in_ip, inx) VALUES(2, 't2', 3.0, 1, 2, 1000, 1000, 1, NULL, 0)`,
		`INSERT INTO user_tunnel(id, user_id, tunnel_id, num, flow, in_flow, out_flow, flow_reset_time, exp_time, status) VALUES(10, 2, 1, 10, 100, 0, 0, 0, 0, 1)`,
		`INSERT INTO user_tunnel(id, user_id, tunnel_id, num, flow, in_flow, out_flow, flow_reset_time, exp_time, status) VALUES(11, 2, 2, 10, 100, 0, 0, 0, 0, 1)`,
		`INSERT INTO forward(id, user_id, user_name, name, tunnel_id, remote_addr, strategy, in_flow, out_flow, raw_in_flow, raw_out_flow, created_time, updated_time, status, inx) VALUES(20, 2, 'owner', 'f20', 1, '192.0.2.1:80', 'round', 0, 0, 0, 0, 1000, 1000, 1, 0)`,
		`INSERT INTO forward(id, user_id, user_name, name, tunnel_id, remote_addr, strategy, in_flow, out_flow, raw_in_flow, raw_out_flow, created_time, updated_time, status, inx) VALUES(21, 2, 'owner', 'f21', 2, '192.0.2.2:80', 'round', 0, 0, 0, 0, 1000, 1000, 1, 1)`,
		`INSERT INTO forward_port(forward_id, node_id, port) VALUES(20, 1, 30001)`,
		`INSERT INTO forward_port(forward_id, node_id, port) VALUES(21, 1, 30002)`,
		`INSERT INTO forward_port(forward_id, node_id, port) VALUES(21, 2, 30002)`,
	} {
		if err := r.DB().Exec(statement).Error; err != nil {
			t.Fatalf("seed: %v", err)
		}
	}
	return trafficScopeSeed{repo: r, now: base}
}

func TestTrafficScopeAccountingRecordsRawUploadDownloadPerObject(t *testing.T) {
	f := seedTrafficScopeFixture(t)
	r := f.repo

	// Tunnel 1 has ratio 0 and tunnel 2 has ratio 3 / dual direction: these
	// settlement multipliers must not change the recorded real directions.
	_, err := r.ApplyTrafficAccounting([]FlowUploadCounterDelta{
		{ForwardID: 20, NodeID: 1, TunnelID: 1, UserID: 2, UserTunnelID: 10, InFlow: 1000, OutFlow: 2000, BilledInFlow: 0, BilledOutFlow: 0},
		{ForwardID: 21, NodeID: 1, TunnelID: 2, UserID: 2, UserTunnelID: 11, InFlow: 100, OutFlow: 200, BilledInFlow: 600, BilledOutFlow: 1200},
	}, nil, f.now)
	if err != nil {
		t.Fatalf("apply: %v", err)
	}
	if _, err := r.ApplyTrafficAccounting([]FlowUploadCounterDelta{
		{ForwardID: 21, NodeID: 2, TunnelID: 2, UserID: 2, UserTunnelID: 11, InFlow: 300, OutFlow: 400, BilledInFlow: 1800, BilledOutFlow: 2400},
	}, nil, f.now.Add(time.Minute)); err != nil {
		t.Fatalf("apply second node: %v", err)
	}

	checks := []struct {
		query string
		want  int64
	}{
		{`SELECT in_flow FROM forward WHERE id=20`, 1000},
		{`SELECT out_flow FROM forward WHERE id=20`, 2000},
		{`SELECT raw_in_flow FROM forward WHERE id=20`, 1000},
		{`SELECT raw_out_flow FROM forward WHERE id=20`, 2000},
		{`SELECT in_flow FROM forward WHERE id=21`, 400},
		{`SELECT out_flow FROM forward WHERE id=21`, 600},
		{`SELECT in_flow FROM node WHERE id=1`, 1100},
		{`SELECT out_flow FROM node WHERE id=1`, 2200},
		{`SELECT in_flow FROM node WHERE id=2`, 300},
		{`SELECT out_flow FROM node WHERE id=2`, 400},
		{`SELECT in_flow FROM tunnel WHERE id=1`, 1000},
		{`SELECT out_flow FROM tunnel WHERE id=1`, 2000},
		{`SELECT in_flow FROM tunnel WHERE id=2`, 400},
		{`SELECT out_flow FROM tunnel WHERE id=2`, 600},
		// User settlement is still recorded in billing units but is not used
		// by the real-traffic scope totals above.
		{`SELECT in_flow FROM user WHERE id=2`, 2400},
		{`SELECT out_flow FROM user WHERE id=2`, 3600},
	}
	for _, check := range checks {
		if got := mustFlowBatchCount(t, r, check.query); got != check.want {
			t.Errorf("%s = %d, want %d", check.query, got, check.want)
		}
	}

	rows, err := r.ListTrafficFlowsSince("global", 0, f.now.Add(-time.Hour).UnixMilli())
	if err != nil {
		t.Fatalf("list global history: %v", err)
	}
	if len(rows) != 1 || rows[0].InFlow != 1400 || rows[0].OutFlow != 2600 {
		t.Fatalf("global history = %+v", rows)
	}
	for _, scope := range []struct {
		name     string
		objectID int64
		in, out  int64
	}{
		{"node", 1, 1100, 2200},
		{"tunnel", 2, 400, 600},
		{"forward", 21, 400, 600},
	} {
		rows, err := r.ListTrafficFlowsSince(scope.name, scope.objectID, f.now.Add(-time.Hour).UnixMilli())
		if err != nil {
			t.Fatalf("list %s history: %v", scope.name, err)
		}
		if len(rows) != 1 || rows[0].InFlow != scope.in || rows[0].OutFlow != scope.out {
			t.Fatalf("%s history = %+v, want in=%d out=%d", scope.name, rows, scope.in, scope.out)
		}
	}
}

func TestManualTrafficResetIsScopedAndKeepsHistory(t *testing.T) {
	f := seedTrafficScopeFixture(t)
	r := f.repo
	if _, err := r.ApplyTrafficAccounting([]FlowUploadCounterDelta{
		{ForwardID: 20, NodeID: 1, TunnelID: 1, InFlow: 1000, OutFlow: 2000},
		{ForwardID: 21, NodeID: 1, TunnelID: 2, InFlow: 300, OutFlow: 400},
	}, nil, f.now); err != nil {
		t.Fatalf("apply: %v", err)
	}

	if err := r.ResetForwardFlow(20, f.now.Add(time.Minute).UnixMilli()); err != nil {
		t.Fatalf("reset forward: %v", err)
	}
	for _, check := range []struct {
		query string
		want  int64
	}{
		{`SELECT in_flow FROM forward WHERE id=20`, 0},
		{`SELECT out_flow FROM forward WHERE id=20`, 0},
		{`SELECT raw_in_flow FROM forward WHERE id=20`, 0},
		{`SELECT in_flow FROM forward WHERE id=21`, 300},
		{`SELECT status FROM forward WHERE id=20`, 1},
		{`SELECT in_flow FROM node WHERE id=1`, 1300},
		{`SELECT in_flow FROM tunnel WHERE id=1`, 1000},
	} {
		if got := mustFlowBatchCount(t, r, check.query); got != check.want {
			t.Errorf("after forward reset %s = %d, want %d", check.query, got, check.want)
		}
	}
	// The reset point starts accumulation again without re-crediting the
	// already-counted baseline bytes.
	if _, err := r.ApplyTrafficAccounting([]FlowUploadCounterDelta{
		{ForwardID: 20, NodeID: 1, TunnelID: 1, InFlow: 50, OutFlow: 60},
	}, nil, f.now.Add(2*time.Minute)); err != nil {
		t.Fatalf("apply after reset: %v", err)
	}
	if got := mustFlowBatchCount(t, r, `SELECT in_flow FROM forward WHERE id=20`); got != 50 {
		t.Fatalf("forward after reset = %d, want 50", got)
	}
	if got := mustFlowBatchCount(t, r, `SELECT in_flow FROM node WHERE id=1`); got != 1350 {
		t.Fatalf("unrelated node changed by forward reset: %d", got)
	}
	// History retains both hours.
	rows, err := r.ListTrafficFlowsSince("forward", 20, f.now.Add(-time.Hour).UnixMilli())
	if err != nil {
		t.Fatalf("history: %v", err)
	}
	if len(rows) != 1 || rows[0].InFlow != 1050 || rows[0].OutFlow != 2060 {
		t.Fatalf("forward history after reset = %+v", rows)
	}

	if err := r.ResetTunnelFlow(2, f.now.UnixMilli()); err != nil {
		t.Fatalf("reset tunnel: %v", err)
	}
	if got := mustFlowBatchCount(t, r, `SELECT in_flow FROM tunnel WHERE id=2`); got != 0 {
		t.Fatalf("tunnel 2 reset = %d", got)
	}
	if got := mustFlowBatchCount(t, r, `SELECT in_flow FROM forward WHERE id=21`); got != 300 {
		t.Fatalf("forward 21 changed by tunnel reset: %d", got)
	}

	if err := r.ResetNodeFlow(1, f.now.UnixMilli()); err != nil {
		t.Fatalf("reset node: %v", err)
	}
	if got := mustFlowBatchCount(t, r, `SELECT in_flow FROM node WHERE id=1`); got != 0 {
		t.Fatalf("node 1 reset = %d", got)
	}
	if got := mustFlowBatchCount(t, r, `SELECT in_flow FROM node WHERE id=2`); got != 0 {
		t.Fatalf("node 2 has no traffic yet: %d", got)
	}
	if got := mustFlowBatchCount(t, r, `SELECT in_flow FROM tunnel WHERE id=1`); got != 1050 {
		t.Fatalf("tunnel 1 changed by node reset: %d", got)
	}
}

func TestResetTrafficOnlyUpdatesTargetRow(t *testing.T) {
	f := seedTrafficScopeFixture(t)
	r := f.repo
	if _, err := r.ApplyTrafficAccounting([]FlowUploadCounterDelta{
		{ForwardID: 20, NodeID: 1, TunnelID: 1, InFlow: 10, OutFlow: 20},
		{ForwardID: 21, NodeID: 1, TunnelID: 2, InFlow: 30, OutFlow: 40},
	}, nil, f.now); err != nil {
		t.Fatalf("apply: %v", err)
	}
	if err := r.ResetTunnelFlow(1, 5000); err != nil {
		t.Fatalf("ResetTunnelFlow: %v", err)
	}
	var t1, t2 model.Tunnel
	if err := r.DB().First(&t1, 1).Error; err != nil {
		t.Fatal(err)
	}
	if err := r.DB().First(&t2, 2).Error; err != nil {
		t.Fatal(err)
	}
	if t1.InFlow != 0 || t1.OutFlow != 0 || t1.UpdatedTime != 5000 || t1.Status != 1 {
		t.Fatalf("tunnel 1 after reset: %+v", t1)
	}
	if t2.InFlow != 30 || t2.OutFlow != 40 || t2.Status != 1 {
		t.Fatalf("tunnel 2 after reset: %+v", t2)
	}
	if err := r.ResetNodeFlow(1, 6000); err != nil {
		t.Fatalf("ResetNodeFlow: %v", err)
	}
	var n1 model.Node
	if err := r.DB().First(&n1, 1).Error; err != nil {
		t.Fatal(err)
	}
	if n1.InFlow != 0 || n1.OutFlow != 0 || n1.Status != 1 {
		t.Fatalf("node 1 after reset: %+v", n1)
	}
}

func TestTrafficHistoryPrunesByRetention(t *testing.T) {
	f := seedTrafficScopeFixture(t)
	r := f.repo
	old := f.now.Add(-49 * time.Hour)
	if _, err := r.ApplyTrafficAccounting([]FlowUploadCounterDelta{
		{ForwardID: 20, NodeID: 1, TunnelID: 1, InFlow: 11, OutFlow: 22},
	}, nil, old); err != nil {
		t.Fatalf("apply old: %v", err)
	}
	if _, err := r.ApplyTrafficAccounting([]FlowUploadCounterDelta{
		{ForwardID: 20, NodeID: 1, TunnelID: 1, InFlow: 33, OutFlow: 44},
	}, nil, f.now); err != nil {
		t.Fatalf("apply new: %v", err)
	}
	if err := r.DeleteTrafficFlowsBefore(f.now.Add(-48 * time.Hour).UnixMilli()); err != nil {
		t.Fatalf("prune: %v", err)
	}
	rows, err := r.ListTrafficFlowsSince("global", 0, 0)
	if err != nil {
		t.Fatal(err)
	}
	if len(rows) != 1 || rows[0].InFlow != 33 || rows[0].OutFlow != 44 {
		t.Fatalf("pruned global rows = %+v", rows)
	}
}
