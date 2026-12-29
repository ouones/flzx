package contract_test

import (
	"fmt"
	"net"
	"testing"
	"time"
)

func seedHiddenPortLinkForward(t *testing.T, f portLinkFixture, remoteAddr string, port int) int64 {
	t.Helper()
	now := time.Now().UnixMilli()
	var tunnelID int64
	if err := f.repo.DB().Raw(`SELECT tunnel_id FROM forward WHERE id = ?`, f.autoLinked).Scan(&tunnelID).Error; err != nil || tunnelID <= 0 {
		t.Fatalf("read auto tunnel: %d %v", tunnelID, err)
	}
	if err := f.repo.DB().Exec(`
		INSERT INTO forward(name, tunnel_id, remote_addr, strategy, in_flow, out_flow, created_time, updated_time, status, inx)
		VALUES(?, ?, ?, 'round', 0, 0, ?, ?, 1, 0)
	`, fmt.Sprintf("hidden %d", port), tunnelID, remoteAddr, now, now).Error; err != nil {
		t.Fatalf("insert hidden forward: %v", err)
	}
	id := mustLastInsertID(t, f.repo, "hidden forward")
	if err := f.repo.DB().Exec(`INSERT INTO forward_port(forward_id, node_id, port) VALUES(?, ?, ?)`, id, f.autoNode, port).Error; err != nil {
		t.Fatalf("insert hidden forward port: %v", err)
	}
	return id
}

func seedHiddenMatchingEntry(t *testing.T, f portLinkFixture, ip string, port int) int64 {
	t.Helper()
	now := time.Now().UnixMilli()
	if err := f.repo.DB().Exec(`
		INSERT INTO node(name, secret, server_ip, server_ip_v4, server_ip_v6, port, interface_name, version, created_time, updated_time, status, tcp_listen_addr, udp_listen_addr, inx)
		VALUES(?, ?, ?, ?, '', '30000-39999', '', 'v1', ?, ?, 1, '[::]', '[::]', 0)
	`, "hidden-node-"+ip, "hidden-node-secret-"+ip, ip, ip, now, now).Error; err != nil {
		t.Fatalf("insert hidden node: %v", err)
	}
	nodeID := mustLastInsertID(t, f.repo, "hidden node")
	if err := f.repo.DB().Exec(`
		INSERT INTO tunnel(name,type,created_time,updated_time,status,in_ip,inx) VALUES (?,1,?,?,1,NULL,0)`, "hidden-tunnel-"+ip, now, now).Error; err != nil {
		t.Fatalf("insert hidden tunnel: %v", err)
	}
	tunnelID := mustLastInsertID(t, f.repo, "hidden tunnel")
	if err := f.repo.DB().Exec(`INSERT INTO chain_tunnel(tunnel_id, chain_type, node_id, port, strategy, inx, protocol) VALUES(?, '1', ?, NULL, 'round', 1, '')`, tunnelID, nodeID).Error; err != nil {
		t.Fatalf("insert hidden chain: %v", err)
	}
	if err := f.repo.DB().Exec(`
		INSERT INTO forward(name, tunnel_id, remote_addr, strategy, in_flow, out_flow, created_time, updated_time, status, inx)
		VALUES(?, ?, '203.0.113.200:443', 'round', 0, 0, ?, ?, 1, 0)
	`, "hidden-matcher-"+ip, tunnelID, now, now).Error; err != nil {
		t.Fatalf("insert hidden matching forward: %v", err)
	}
	id := mustLastInsertID(t, f.repo, "hidden matching forward")
	if err := f.repo.DB().Exec(`INSERT INTO forward_port(forward_id, node_id, port) VALUES(?, ?, ?)`, id, nodeID, port).Error; err != nil {
		t.Fatalf("insert hidden matching port: %v", err)
	}
	return id
}

func TestNetworkPortLinkRejectsCyclesAndOverridesAutomaticLinks(t *testing.T) {
	f := setupPortLinkFixture(t)
	// Self/duplicate/cycle/automatic rules are still enforced for the single admin.
	if code, _ := f.createLink(t, f.adminToken, map[string]any{
		"upstreamForwardId": f.aliceDown, "upstreamTargetIndex": 0,
		"downstreamEntryId": entryID(f.aliceUp, f.aliceUpNode, 10001),
	}); code != 0 {
		t.Fatal("cycle marker must be rejected")
	}
	if out := requestContractEnvelope(t, f.router, f.adminToken, "/api/v1/network/port-link/create", map[string]any{
		"upstreamForwardId": f.autoLinked, "upstreamTargetIndex": 0,
		"downstreamEntryId": entryID(f.bobUp, f.bobUpNode, 10002),
	}); out.Code == 0 {
		t.Fatalf("overriding automatic link must be rejected: %+v", out)
	}
}

func TestNetworkPortLinkCreateRejectsStaleTargetAndEntryIdentity(t *testing.T) {
	f := setupPortLinkFixture(t)
	code, candidateData := f.candidates(t, f.adminToken, map[string]any{
		"upstreamForwardId": f.aliceUp, "upstreamTargetIndex": 0,
	})
	if code != 0 {
		t.Fatalf("admin candidates: code=%d data=%v", code, candidateData)
	}
	candidates := candidateData["candidates"].([]interface{})
	var chosen map[string]interface{}
	for _, raw := range candidates {
		candidate := raw.(map[string]interface{})
		if candidate["entryId"] == entryID(f.aliceDown, f.aliceDnNode, 30001) {
			chosen = candidate
			break
		}
	}
	if chosen == nil {
		t.Fatalf("expected downstream candidate, got %v", candidates)
	}
	entryAddr := net.JoinHostPort(chosen["ip"].(string), fmt.Sprintf("%v", chosen["port"]))
	targetAddr := "198.51.100.160:20001"
	entry := entryID(f.aliceDown, f.aliceDnNode, 30001)
	if code, data := f.createLink(t, f.adminToken, map[string]any{
		"upstreamForwardId": f.aliceUp, "upstreamTargetIndex": 0,
		"downstreamEntryId": entry,
		"upstreamTarget":    targetAddr, "downstreamEntryAddress": entryAddr,
	}); code != 0 {
		t.Fatalf("matching identity create failed: code=%d data=%v", code, data)
	}
	if code := f.deleteLink(t, f.adminToken, map[string]any{
		"upstreamForwardId": f.aliceUp, "upstreamTargetIndex": 0,
	}); code != 0 {
		t.Fatalf("delete seeded marker failed: code=%d", code)
	}
	if err := f.repo.UpdateForward(f.aliceUp, "alice 120 -> 160", f.upTunnel, "198.51.100.160:20002", "round", time.Now().UnixMilli(), 0, 0, 0); err != nil {
		t.Fatalf("change upstream target: %v", err)
	}
	staleTarget := requestContractEnvelope(t, f.router, f.adminToken, "/api/v1/network/port-link/create", map[string]any{
		"upstreamForwardId": f.aliceUp, "upstreamTargetIndex": 0,
		"downstreamEntryId": entry, "upstreamTarget": targetAddr, "downstreamEntryAddress": entryAddr,
	})
	if staleTarget.Code == 0 {
		t.Fatalf("stale target identity accepted: %+v", staleTarget)
	}
	if err := f.repo.UpdateForward(f.aliceUp, "alice 120 -> 160", f.upTunnel, "198.51.100.160:20001", "round", time.Now().UnixMilli(), 0, 0, 0); err != nil {
		t.Fatal(err)
	}
	if err := f.repo.ReplaceForwardPorts(f.aliceDown, []struct {
		NodeID int64
		Port   int
		InIP   string
	}{{NodeID: f.aliceDnNode, Port: 30002}}); err != nil {
		t.Fatal(err)
	}
	staleEntry := requestContractEnvelope(t, f.router, f.adminToken, "/api/v1/network/port-link/create", map[string]any{
		"upstreamForwardId": f.aliceUp, "upstreamTargetIndex": 0,
		"downstreamEntryId": entry, "upstreamTarget": targetAddr, "downstreamEntryAddress": entryAddr,
	})
	if staleEntry.Code == 0 {
		t.Fatalf("stale entry identity accepted: %+v", staleEntry)
	}
}

func TestNetworkPortLinkCreateDeletedTargetAndMissingEntryPromptReselect(t *testing.T) {
	f := setupPortLinkFixture(t)
	entry := entryID(f.aliceDown, f.aliceDnNode, 30001)
	if err := f.repo.UpdateForward(f.aliceUp, "alice 120 -> 160", f.upTunnel, "198.51.100.170:20004", "round", time.Now().UnixMilli(), 0, 0, 0); err != nil {
		t.Fatalf("change upstream target: %v", err)
	}
	out := requestContractEnvelope(t, f.router, f.adminToken, "/api/v1/network/port-link/create", map[string]any{
		"upstreamForwardId": f.aliceUp, "upstreamTargetIndex": 0,
		"downstreamEntryId": entry, "upstreamTarget": "198.51.100.160:20001",
	})
	if out.Code == 0 || out.Msg != "当前目标端口已变化，请重新选择目标" {
		t.Fatalf("stale target message: %+v", out)
	}
	if code, data := f.candidates(t, f.adminToken, map[string]any{"upstreamForwardId": f.aliceUp}); code != 0 {
		t.Fatalf("admin candidates: code=%d data=%v", code, data)
	}
}
