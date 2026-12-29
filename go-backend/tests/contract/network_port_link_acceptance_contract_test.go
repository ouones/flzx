package contract_test

import (
	"encoding/json"
	"fmt"
	"net/http/httptest"
	"testing"
	"time"

	"go-backend/internal/authtest"
	"go-backend/internal/store/repo"
)

// TestNetworkPortLinkAcceptanceNoRuleProbeTrafficOrBillingChanges proves that a
// manual port link is display-only: it must not edit rules, dispatch a probe,
// or change forward/user traffic and billing counters. It uses the real router,
// a real SQLite database, the bundled sample geo database and mock node
// WebSockets that receive the latency commands.
func TestNetworkPortLinkAcceptanceNoRuleProbeTrafficOrBillingChanges(t *testing.T) {
	t.Setenv("FLZX_GEO_DB_PATH", geoContractFixture(t))
	secret := "contract-jwt-secret"
	router, r := setupLegacyContractRouter(t, secret)
	server := httptest.NewServer(router)
	controller := newLatencyMockController()
	now := time.Now().UnixMilli()

	if err := r.UpsertConfigs(map[string]string{
		repo.LatencyAutoEnabledConfigKey:   "false",
		repo.LatencyCheckIntervalConfigKey: "180",
	}, now); err != nil {
		t.Fatalf("disable auto latency: %v", err)
	}

	if err := r.DB().Exec(`
		INSERT INTO user(id, user, pwd, role_id, exp_time, flow, flow_mib, in_flow, out_flow, flow_reset_time, num, created_time, updated_time, status)
		VALUES(2, 'ix_alice', '3c85cdebade1c51cf64ca9f3c09d182d', 1, 2727251700000, 100, 102400, 777, 888, 1, 20, ?, ?, 1)
	`, now, now).Error; err != nil {
		t.Fatalf("insert user: %v", err)
	}

	insertNode := func(name, ip string) int64 {
		t.Helper()
		if err := r.DB().Exec(`
			INSERT INTO node(name, secret, server_ip, server_ip_v4, server_ip_v6, port, interface_name, version, created_time, updated_time, status, tcp_listen_addr, udp_listen_addr, inx)
			VALUES(?, ?, ?, ?, '', '30000-39999', '', 'v1', ?, ?, 0, '[::]', '[::]', 0)
		`, name, name+"-secret", ip, ip, now, now).Error; err != nil {
			t.Fatalf("insert node %s: %v", name, err)
		}
		return mustLastInsertID(t, r, name)
	}
	node120 := insertNode("ix-hk-120", "203.0.113.10")
	node150 := insertNode("ix-sg-150", "198.51.100.17")

	insertTunnel := func(name string, nodeID int64) int64 {
		t.Helper()
		if err := r.DB().Exec(`
			INSERT INTO tunnel(name, traffic_ratio, type, flow, created_time, updated_time, status, in_ip, inx)
			VALUES(?, 1.0, 1, 99999, ?, ?, 1, NULL, 0)
		`, name, now, now).Error; err != nil {
			t.Fatalf("insert tunnel %s: %v", name, err)
		}
		id := mustLastInsertID(t, r, name)
		if err := r.DB().Exec(`INSERT INTO chain_tunnel(tunnel_id, chain_type, node_id, port, strategy, inx, protocol) VALUES(?, '1', ?, NULL, 'round', 1, '')`, id, nodeID).Error; err != nil {
			t.Fatalf("insert chain_tunnel %s: %v", name, err)
		}
		return id
	}
	hkTunnel := insertTunnel("ix-tunnel-hk", node120)
	sgTunnel := insertTunnel("ix-tunnel-sg", node150)
	for _, tunnelID := range []int64{hkTunnel, sgTunnel} {
		if err := r.DB().Exec(`
			INSERT INTO user_tunnel(user_id, tunnel_id, num, flow, in_flow, out_flow, flow_reset_time, exp_time, status)
			VALUES(2, ?, 10, 99999, 0, 0, 1, 2727251700000, 1)
		`, tunnelID).Error; err != nil {
			t.Fatalf("insert grant tunnel %d: %v", tunnelID, err)
		}
	}

	insertForward := func(name string, tunnelID int64, remote, userName string, userID int64, inFlow, outFlow, rawIn, rawOut int64) int64 {
		t.Helper()
		if err := r.DB().Exec(`
			INSERT INTO forward(user_id, user_name, name, tunnel_id, remote_addr, strategy, in_flow, out_flow, raw_in_flow, raw_out_flow, created_time, updated_time, status, inx)
			VALUES(?, ?, ?, ?, ?, 'round', ?, ?, ?, ?, ?, ?, 1, 0)
		`, userID, userName, name, tunnelID, remote, inFlow, outFlow, rawIn, rawOut, now, now).Error; err != nil {
			t.Fatalf("insert forward %s: %v", name, err)
		}
		return mustLastInsertID(t, r, name)
	}
	f1 := insertForward("120 -> 160", hkTunnel, "198.51.100.12:20001", "ix_alice", 2, 120, 80, 200, 160)
	f2 := insertForward("150 -> 50", sgTunnel, "198.51.100.33:40001", "ix_alice", 2, 60, 40, 100, 80)
	insertPort := func(forwardID, nodeID int64, port int) {
		t.Helper()
		if err := r.DB().Exec(`INSERT INTO forward_port(forward_id, node_id, port) VALUES(?, ?, ?)`, forwardID, nodeID, port).Error; err != nil {
			t.Fatalf("insert forward_port: %v", err)
		}
	}
	insertPort(f1, node120, 10001)
	insertPort(f2, node150, 30001)

	secrets := map[int64]string{node120: "ix-hk-120-secret", node150: "ix-sg-150-secret"}
	stops := make([]func(), 0, 2)
	for _, nodeID := range []int64{node120, node150} {
		stops = append(stops, startLatencyMockNode(t, server.URL, secrets[nodeID], controller))
	}
	for _, nodeID := range []int64{node120, node150} {
		waitNodeStatus(t, r, nodeID, 1)
	}
	t.Cleanup(func() {
		for _, stop := range stops {
			stop()
		}
		server.Close()
	})

	adminToken, err := authtest.Session(r, 1, secret)
	if err != nil {
		t.Fatalf("admin session: %v", err)
	}
	aliceToken, err := authtest.Session(r, 2, secret)
	if err != nil {
		t.Fatalf("alice session: %v", err)
	}

	snapshot := func(token string) map[string]interface{} {
		t.Helper()
		out := requestContractEnvelope(t, router, token, "/api/v1/network/snapshot", map[string]any{})
		if out.Code != 0 {
			t.Fatalf("snapshot code %d (%s)", out.Code, out.Msg)
		}
		return out.Data.(map[string]interface{})
	}
	asJSON := func(value interface{}) string {
		raw, err := json.Marshal(value)
		if err != nil {
			t.Fatalf("marshal: %v", err)
		}
		return string(raw)
	}
	stablePackage := func() string {
		t.Helper()
		out := requestContractEnvelope(t, router, aliceToken, "/api/v1/user/package", map[string]any{})
		if out.Code != 0 {
			t.Fatalf("user/package code %d (%s)", out.Code, out.Msg)
		}
		data := out.Data.(map[string]interface{})
		return asJSON(map[string]interface{}{
			"userInfo":          data["userInfo"],
			"tunnelPermissions": data["tunnelPermissions"],
		})
	}
	forwardList := func() string {
		t.Helper()
		out := requestContractEnvelope(t, router, adminToken, "/api/v1/forward/list", map[string]any{})
		if out.Code != 0 {
			t.Fatalf("forward/list code %d (%s)", out.Code, out.Msg)
		}
		return asJSON(out.Data)
	}
	beforeMarkSnapshot := snapshot(adminToken)
	segments, _ := beforeMarkSnapshot["segments"].([]interface{})
	if len(segments) != 2 {
		t.Fatalf("expected two segments, got %s", asJSON(segments))
	}
	segIDs := make(map[int64]string)
	for _, raw := range segments {
		seg := raw.(map[string]interface{})
		segIDs[contractValueAsInt64(seg["forwardId"])] = seg["id"].(string)
	}
	// Establish real probe results before marking, then compare them afterwards.
	for _, fid := range []int64{f1, f2} {
		rev := snapshot(adminToken)["revision"].(string)
		out := requestContractEnvelope(t, router, adminToken, "/api/v1/network/refresh", map[string]any{
			"forwardId": fid, "segmentId": segIDs[fid], "revision": rev,
		})
		if out.Code != 0 {
			t.Fatalf("refresh forward %d: code=%d msg=%s", fid, out.Code, out.Msg)
		}
	}
	pingsBeforeMark := len(controller.pingCommands(""))
	if pingsBeforeMark != 2 {
		t.Fatalf("expected two TcpPing commands before marking, got %d", pingsBeforeMark)
	}
	beforeSnapshot := snapshot(adminToken)
	beforeResults := asJSON(beforeSnapshot["results"])
	beforeSegments := asJSON(beforeSnapshot["segments"])
	beforeNodes := asJSON(beforeSnapshot["nodes"])
	beforeExternal := asJSON(beforeSnapshot["externalNodes"])
	beforeForwards := forwardList()
	beforePackage := stablePackage()

	entryIDFor := func(forwardID, nodeID int64, port int) string {
		return fmt.Sprintf("f%d-n%d-p%d", forwardID, nodeID, port)
	}
	downstreamEntry := entryIDFor(f2, node150, 30001)
	created := requestContractEnvelope(t, router, aliceToken, "/api/v1/network/port-link/create", map[string]any{
		"upstreamForwardId":   f1,
		"upstreamTargetIndex": 0,
		"downstreamEntryId":   downstreamEntry,
	})
	if created.Code != 0 {
		t.Fatalf("create port link failed: code=%d msg=%s", created.Code, created.Msg)
	}
	markerID := contractValueAsInt64(created.Data.(map[string]interface{})["id"])
	if markerID <= 0 {
		t.Fatalf("expected marker id, got %v", created.Data)
	}
	time.Sleep(100 * time.Millisecond)
	if got := len(controller.pingCommands("")); got != pingsBeforeMark {
		t.Fatalf("marking dispatched extra TcpPing commands: before=%d after=%d", pingsBeforeMark, got)
	}

	afterSnapshot := snapshot(adminToken)
	if got := asJSON(afterSnapshot["results"]); got != beforeResults {
		t.Fatalf("marking changed latency results:\nbefore=%s\nafter=%s", beforeResults, got)
	}
	if got := asJSON(afterSnapshot["segments"]); got != beforeSegments {
		t.Fatalf("marking changed segments:\nbefore=%s\nafter=%s", beforeSegments, got)
	}
	if got := asJSON(afterSnapshot["nodes"]); got != beforeNodes || asJSON(afterSnapshot["externalNodes"]) != beforeExternal {
		t.Fatalf("marking changed nodes or external nodes")
	}
	if got := forwardList(); got != beforeForwards {
		t.Fatalf("marking changed forward list:\nbefore=%s\nafter=%s", beforeForwards, got)
	}
	if got := stablePackage(); got != beforePackage {
		t.Fatalf("marking changed user package flows:\nbefore=%s\nafter=%s", beforePackage, got)
	}
	links, _ := afterSnapshot["links"].([]interface{})
	if len(links) != 1 {
		t.Fatalf("expected one manual link, got %s", asJSON(links))
	}
	link := links[0].(map[string]interface{})
	if link["source"] != "manual" || link["entryId"] != downstreamEntry ||
		contractValueAsInt64(link["markerId"]) != markerID ||
		contractValueAsInt64(link["upstreamForwardId"]) != f1 ||
		link["upstreamTarget"] != "198.51.100.12:20001" {
		t.Fatalf("unexpected manual link payload: %v", link)
	}
	// Four locatable regions: 120(HK) -> 160(JP) and 150(SG) -> 50(US).
	external, _ := afterSnapshot["externalNodes"].([]interface{})
	if len(external) != 2 {
		t.Fatalf("expected two external nodes, got %s", asJSON(external))
	}
	regions := map[string]bool{}
	for _, raw := range external {
		row := raw.(map[string]interface{})
		regions[row["countryCode"].(string)] = true
	}
	if !regions["JP"] || !regions["US"] {
		t.Fatalf("expected JP and US external nodes, got %s", asJSON(external))
	}
	for _, raw := range segments {
		seg := raw.(map[string]interface{})
		if seg["linkState"] != "terminal" {
			t.Fatalf("manual marker must not rewrite automatic link state: %v", seg["linkState"])
		}
	}

	deleted := requestContractEnvelope(t, router, aliceToken, "/api/v1/network/port-link/delete", map[string]any{"id": markerID})
	if deleted.Code != 0 {
		t.Fatalf("delete port link failed: code=%d msg=%s", deleted.Code, deleted.Msg)
	}
	restored := snapshot(adminToken)
	if links, _ := restored["links"].([]interface{}); len(links) != 0 {
		t.Fatalf("deleting marker must split paths, got %s", asJSON(links))
	}
	if got := asJSON(restored["results"]); got != beforeResults {
		t.Fatalf("unlinking changed results")
	}
	if got := forwardList(); got != beforeForwards || stablePackage() != beforePackage {
		t.Fatalf("unlinking changed rules, traffic or billing")
	}
}
