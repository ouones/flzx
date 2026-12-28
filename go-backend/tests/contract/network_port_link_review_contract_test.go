package contract_test

import (
	"encoding/json"
	"fmt"
	"net"
	"strings"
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
		INSERT INTO forward(user_id, user_name, name, tunnel_id, remote_addr, strategy, in_flow, out_flow, created_time, updated_time, status, inx)
		VALUES(1, 'admin_user', ?, ?, ?, 'round', 0, 0, ?, ?, 1, 0)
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
		INSERT INTO tunnel(name, traffic_ratio, type, flow, created_time, updated_time, status, in_ip, inx)
		VALUES(?, 1.0, 1, 99999, ?, ?, 1, NULL, 0)
	`, "hidden-tunnel-"+ip, now, now).Error; err != nil {
		t.Fatalf("insert hidden tunnel: %v", err)
	}
	tunnelID := mustLastInsertID(t, f.repo, "hidden tunnel")
	if err := f.repo.DB().Exec(`INSERT INTO chain_tunnel(tunnel_id, chain_type, node_id, port, strategy, inx, protocol) VALUES(?, '1', ?, NULL, 'round', 1, '')`, tunnelID, nodeID).Error; err != nil {
		t.Fatalf("insert hidden chain: %v", err)
	}
	if err := f.repo.DB().Exec(`
		INSERT INTO forward(user_id, user_name, name, tunnel_id, remote_addr, strategy, in_flow, out_flow, created_time, updated_time, status, inx)
		VALUES(1, 'admin_user', ?, ?, '203.0.113.200:443', 'round', 0, 0, ?, ?, 1, 0)
	`, "hidden-matcher-"+ip, tunnelID, now, now).Error; err != nil {
		t.Fatalf("insert hidden matching forward: %v", err)
	}
	id := mustLastInsertID(t, f.repo, "hidden matching forward")
	if err := f.repo.DB().Exec(`INSERT INTO forward_port(forward_id, node_id, port) VALUES(?, ?, ?)`, id, nodeID, port).Error; err != nil {
		t.Fatalf("insert hidden matching port: %v", err)
	}
	return id
}

func TestNetworkPortLinkHiddenGraphDoesNotLeakOrAllowCycles(t *testing.T) {
	t.Run("hidden marker does not alter candidates or counts", func(t *testing.T) {
		f := setupPortLinkFixture(t)
		beforeCode, beforeData := f.candidates(t, f.aliceToken, map[string]any{
			"upstreamForwardId": f.aliceDown, "upstreamTargetIndex": 0,
		})
		if beforeCode != 0 {
			t.Fatalf("alice candidates before hidden marker: code=%d data=%v", beforeCode, beforeData)
		}
		beforeJSON, _ := json.Marshal(beforeData)

		hiddenForward := seedHiddenPortLinkForward(t, f, "192.0.2.120:10001", 10004)
		hiddenEntry := entryID(hiddenForward, f.autoNode, 10004)
		if out := requestContractEnvelope(t, f.router, f.adminToken, "/api/v1/network/port-link/create", map[string]any{
			"upstreamForwardId": f.aliceDown, "upstreamTargetIndex": 0, "downstreamEntryId": hiddenEntry,
		}); out.Code != 0 {
			t.Fatalf("admin hidden marker failed: %+v", out)
		}
		afterCode, afterData := f.candidates(t, f.aliceToken, map[string]any{
			"upstreamForwardId": f.aliceDown, "upstreamTargetIndex": 0,
		})
		if afterCode != 0 {
			t.Fatalf("alice candidates after hidden marker: code=%d data=%v", afterCode, afterData)
		}
		afterJSON, _ := json.Marshal(afterData)
		if string(beforeJSON) != string(afterJSON) {
			t.Fatalf("hidden marker changed Alice candidates:\nbefore=%s\nafter=%s", beforeJSON, afterJSON)
		}
		aliceSnap := f.snapshot(t, f.aliceToken)
		if got := len(manualLinks(aliceSnap)); got != 0 {
			t.Fatalf("hidden marker leaked into Alice snapshot: %v", aliceSnap["links"])
		}

		// Create still rejects the hidden conflict, but without revealing hidden endpoints.
		code, created := f.createLink(t, f.aliceToken, map[string]any{
			"upstreamForwardId": f.aliceDown, "upstreamTargetIndex": 0,
			"downstreamEntryId": entryID(f.aliceUp, f.aliceUpNode, 10001),
		})
		if code == 0 {
			t.Fatalf("create must reject hidden target conflict, got %v", created)
		}
		raw, _ := json.Marshal(created)
		if strings.Contains(string(raw), hiddenEntry) || strings.Contains(string(raw), fmt.Sprintf("hidden %d", 10004)) {
			t.Fatalf("conflict response leaked hidden marker details: %s", raw)
		}
	})

	t.Run("hidden cross-account path blocks cycle", func(t *testing.T) {
		f := setupPortLinkFixture(t)
		hiddenForward := seedHiddenPortLinkForward(t, f, "192.0.2.120:10001", 10004)
		hiddenEntry := entryID(hiddenForward, f.autoNode, 10004)
		if out := requestContractEnvelope(t, f.router, f.adminToken, "/api/v1/network/port-link/create", map[string]any{
			"upstreamForwardId": f.aliceDown, "upstreamTargetIndex": 0, "downstreamEntryId": hiddenEntry,
		}); out.Code != 0 {
			t.Fatalf("admin hidden path marker failed: %+v", out)
		}
		// Alice cannot see the hidden marker or forward, but the master graph has
		// aliceDown -> hidden -> aliceUp. Marking aliceUp -> aliceDown would close a cycle.
		if code, data := f.candidates(t, f.aliceToken, map[string]any{
			"upstreamForwardId": f.aliceUp, "upstreamTargetIndex": 0,
		}); code != 0 {
			t.Fatalf("alice candidates: code=%d data=%v", code, data)
		}
		code, created := f.createLink(t, f.aliceToken, map[string]any{
			"upstreamForwardId": f.aliceUp, "upstreamTargetIndex": 0,
			"downstreamEntryId": entryID(f.aliceDown, f.aliceDnNode, 30001),
		})
		if code == 0 {
			t.Fatalf("hidden cycle-forming marker must be rejected, got %v", created)
		}
		raw, _ := json.Marshal(created)
		if strings.Contains(string(raw), hiddenEntry) || strings.Contains(string(raw), "hidden 10004") {
			t.Fatalf("cycle rejection leaked hidden endpoints: %s", raw)
		}
	})

	t.Run("hidden automatic link blocks override", func(t *testing.T) {
		f := setupPortLinkFixture(t)
		// Alice's upstream target automatically matches a hidden admin forward entry.
		seedHiddenMatchingEntry(t, f, "198.51.100.160", 20001)
		code, created := f.createLink(t, f.aliceToken, map[string]any{
			"upstreamForwardId": f.aliceUp, "upstreamTargetIndex": 0,
			"downstreamEntryId": entryID(f.aliceDown, f.aliceDnNode, 30001),
		})
		if code == 0 {
			t.Fatalf("existing hidden automatic link must block manual override, got %v", created)
		}
		raw, _ := json.Marshal(created)
		if strings.Contains(string(raw), "hidden-matcher") {
			t.Fatalf("automatic-link rejection leaked hidden endpoint: %s", raw)
		}
	})
}

func TestNetworkPortLinkDeleteDoesNotRevealUnauthorizedMarkers(t *testing.T) {
	f := setupPortLinkFixture(t)
	if code, data := f.createLink(t, f.adminToken, map[string]any{
		"upstreamForwardId": f.aliceUp, "upstreamTargetIndex": 0,
		"downstreamEntryId": entryID(f.aliceDown, f.aliceDnNode, 30001),
	}); code != 0 {
		t.Fatalf("seed visible marker: code=%d data=%v", code, data)
	}
	var markerID int64
	if err := f.repo.DB().Raw(`SELECT id FROM forward_port_link LIMIT 1`).Scan(&markerID).Error; err != nil || markerID <= 0 {
		t.Fatalf("read marker id: %d %v", markerID, err)
	}
	unauthorized := requestContractEnvelope(t, f.router, f.bobToken, "/api/v1/network/port-link/delete", map[string]any{"id": markerID})
	missing := requestContractEnvelope(t, f.router, f.bobToken, "/api/v1/network/port-link/delete", map[string]any{"id": 99999999})
	if unauthorized.Code != missing.Code || unauthorized.Msg != missing.Msg {
		t.Fatalf("unauthorized delete differs from nonexistent: unauthorized=%+v missing=%+v", unauthorized, missing)
	}
	var count int64
	if err := f.repo.DB().Raw(`SELECT count(*) FROM forward_port_link`).Scan(&count).Error; err != nil || count != 1 {
		t.Fatalf("unauthorized delete changed marker table: count=%d err=%v", count, err)
	}
}

func TestNetworkPortLinkCreateRejectsStaleTargetAndEntryIdentity(t *testing.T) {
	f := setupPortLinkFixture(t)
	code, candidateData := f.candidates(t, f.aliceToken, map[string]any{
		"upstreamForwardId": f.aliceUp, "upstreamTargetIndex": 0,
	})
	if code != 0 {
		t.Fatalf("alice candidates: code=%d data=%v", code, candidateData)
	}
	candidates := candidateData["candidates"].([]interface{})
	if len(candidates) != 1 {
		t.Fatalf("expected one candidate, got %v", candidates)
	}
	candidate := candidates[0].(map[string]interface{})
	entryAddr := net.JoinHostPort(candidate["ip"].(string), fmt.Sprintf("%v", candidate["port"]))
	targetAddr := "198.51.100.160:20001"
	entry := entryID(f.aliceDown, f.aliceDnNode, 30001)

	// Matching identity fields are accepted.
	if code, data := f.createLink(t, f.aliceToken, map[string]any{
		"upstreamForwardId": f.aliceUp, "upstreamTargetIndex": 0,
		"downstreamEntryId": entry,
		"upstreamTarget":    targetAddr, "downstreamEntryAddress": entryAddr,
	}); code != 0 {
		t.Fatalf("matching identity create failed: code=%d data=%v", code, data)
	}
	if code := f.deleteLink(t, f.aliceToken, map[string]any{
		"upstreamForwardId": f.aliceUp, "upstreamTargetIndex": 0,
	}); code != 0 {
		t.Fatalf("delete seeded marker failed: code=%d", code)
	}

	// Target at the same index changed while the modal stayed open.
	if err := f.repo.UpdateForward(f.aliceUp, "alice 120 -> 160", f.upTunnel, "198.51.100.160:20002", "round", time.Now().UnixMilli(), 0, 0, 0); err != nil {
		t.Fatalf("change upstream target: %v", err)
	}
	out := requestContractEnvelope(t, f.router, f.aliceToken, "/api/v1/network/port-link/create", map[string]any{
		"upstreamForwardId": f.aliceUp, "upstreamTargetIndex": 0,
		"downstreamEntryId": entry,
		"upstreamTarget":    targetAddr, "downstreamEntryAddress": entryAddr,
	})
	if out.Code == 0 || !strings.Contains(out.Msg, "重新选择") {
		t.Fatalf("stale target must fail with reselect prompt: %+v", out)
	}
	var linkCount int64
	if err := f.repo.DB().Raw(`SELECT count(*) FROM forward_port_link`).Scan(&linkCount).Error; err != nil || linkCount != 0 {
		t.Fatalf("stale target created marker: count=%d err=%v", linkCount, err)
	}

	// Restore target and change the downstream entry's displayed address.
	if err := f.repo.UpdateForward(f.aliceUp, "alice 120 -> 160", f.upTunnel, targetAddr, "round", time.Now().UnixMilli(), 0, 0, 0); err != nil {
		t.Fatalf("restore upstream target: %v", err)
	}
	if err := f.repo.DB().Exec(`UPDATE node SET server_ip = '192.0.2.151', server_ip_v4 = '192.0.2.151' WHERE id = ?`, f.aliceDnNode).Error; err != nil {
		t.Fatalf("change entry address: %v", err)
	}
	out = requestContractEnvelope(t, f.router, f.aliceToken, "/api/v1/network/port-link/create", map[string]any{
		"upstreamForwardId": f.aliceUp, "upstreamTargetIndex": 0,
		"downstreamEntryId": entry,
		"upstreamTarget":    targetAddr, "downstreamEntryAddress": entryAddr,
	})
	if out.Code == 0 || !strings.Contains(out.Msg, "重新选择") {
		t.Fatalf("stale entry address must fail with reselect prompt: %+v", out)
	}
	if err := f.repo.DB().Raw(`SELECT count(*) FROM forward_port_link`).Scan(&linkCount).Error; err != nil || linkCount != 0 {
		t.Fatalf("stale entry created marker: count=%d err=%v", linkCount, err)
	}
}
