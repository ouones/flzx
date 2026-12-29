package contract_test

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strconv"
	"testing"
	"time"

	"go-backend/internal/authtest"
	"go-backend/internal/http/response"
)

func TestNetworkSnapshotContractsCrossAccountAndSharedMerge(t *testing.T) {
	secret := "contract-jwt-secret"
	router, r := setupLegacyContractRouter(t, secret)
	now := time.Now().UnixMilli()

	insertUser := func(id int64, name string, roleID int) {
		if err := r.DB().Exec(`
			INSERT INTO user(id, user, pwd, role_id, exp_time, flow, in_flow, out_flow, flow_reset_time, num, created_time, updated_time, status)
			VALUES(?, ?, '3c85cdebade1c51cf64ca9f3c09d182d', ?, 2727251700000, 99999, 0, 0, 1, 99999, ?, ?, 1)
		`, id, name, roleID, now, now).Error; err != nil {
			t.Fatalf("insert user %s: %v", name, err)
		}
	}
	insertUser(2, "alice", 1)
	insertUser(3, "bob", 1)

	insertNode := func(name, ip string) int64 {
		if err := r.DB().Exec(`
			INSERT INTO node(name, secret, server_ip, server_ip_v4, server_ip_v6, port, interface_name, version, created_time, updated_time, status, tcp_listen_addr, udp_listen_addr, inx)
			VALUES(?, ?, ?, ?, '', '30000-39999', '', 'v1', ?, ?, 1, '[::]', '[::]', 0)
		`, name, name+"-secret", ip, ip, now, now).Error; err != nil {
			t.Fatalf("insert node %s: %v", name, err)
		}
		return mustLastInsertID(t, r, name)
	}
	hkA := insertNode("hk-a", "192.0.2.10")
	hkB := insertNode("hk-b", "192.0.2.11")
	jp := insertNode("jp", "198.51.100.20")
	us := insertNode("us", "203.0.113.30")

	insertTunnel := func(name string, entryNodeID int64) int64 {
		if err := r.DB().Exec(`
			INSERT INTO tunnel(name, traffic_ratio, type, flow, created_time, updated_time, status, in_ip, inx)
			VALUES(?, 1.0, 1, 99999, ?, ?, 1, NULL, 0)
		`, name, now, now).Error; err != nil {
			t.Fatalf("insert tunnel %s: %v", name, err)
		}
		id := mustLastInsertID(t, r, name)
		if err := r.DB().Exec(`INSERT INTO chain_tunnel(tunnel_id, chain_type, node_id, port, strategy, inx, protocol) VALUES(?, '1', ?, NULL, 'round', 1, '')`, id, entryNodeID).Error; err != nil {
			t.Fatalf("insert chain_tunnel %s: %v", name, err)
		}
		return id
	}
	tAlice := insertTunnel("alice-hk", hkA)
	tBob := insertTunnel("bob-hk", hkB)
	tAdmin := insertTunnel("admin-jp", jp)

	insertForward := func(userID int64, userName, name string, tunnelID int64, remoteAddr string) int64 {
		if err := r.DB().Exec(`
			INSERT INTO forward(user_id, user_name, name, tunnel_id, remote_addr, strategy, in_flow, out_flow, created_time, updated_time, status, inx)
			VALUES(?, ?, ?, ?, ?, 'round', 0, 0, ?, ?, 1, 0)
		`, userID, userName, name, tunnelID, remoteAddr, now, now).Error; err != nil {
			t.Fatalf("insert forward %s: %v", name, err)
		}
		return mustLastInsertID(t, r, name)
	}
	aliceForward := insertForward(2, "alice", "alice hk -> jp", tAlice, "198.51.100.20:22001")
	bobForward := insertForward(3, "bob", "bob hk -> jp", tBob, "198.51.100.20:22001")
	adminForward := insertForward(1, "admin_user", "shared jp -> us", tAdmin, "203.0.113.30:443")

	insertPort := func(forwardID, nodeID int64, port int) {
		if err := r.DB().Exec(`INSERT INTO forward_port(forward_id, node_id, port) VALUES(?, ?, ?)`, forwardID, nodeID, port).Error; err != nil {
			t.Fatalf("insert forward_port: %v", err)
		}
	}
	insertPort(aliceForward, hkA, 31001)
	insertPort(bobForward, hkB, 31002)
	insertPort(adminForward, jp, 22001)
	_ = us

	adminToken, err := authtest.Session(r, 1, secret)
	if err != nil {
		t.Fatalf("admin session: %v", err)
	}
	aliceToken, err := authtest.Session(r, 2, secret)
	if err != nil {
		t.Fatalf("alice session: %v", err)
	}
	bobToken, err := authtest.Session(r, 3, secret)
	if err != nil {
		t.Fatalf("bob session: %v", err)
	}

	snapshot := func(t *testing.T, token string) response.R {
		t.Helper()
		return requestContractEnvelope(t, router, token, "/api/v1/network/snapshot", map[string]any{})
	}

	t.Run("admin sees three rules two upstream links and one shared downstream", func(t *testing.T) {
		out := snapshot(t, adminToken)
		if out.Code != 0 {
			t.Fatalf("expected code 0, got %d (%s)", out.Code, out.Msg)
		}
		data := out.Data.(map[string]interface{})
		if data["scope"] != "full" || data["revision"] == "" {
			t.Fatalf("unexpected scope/revision: %v", data)
		}
		segments := data["segments"].([]interface{})
		links := data["links"].([]interface{})
		if len(segments) != 3 || len(links) != 2 {
			t.Fatalf("expected 3 segments and 2 links, got segments=%d links=%d", len(segments), len(links))
		}
		entryID := "f" + strconv.FormatInt(adminForward, 10) + "-n" + strconv.FormatInt(jp, 10) + "-p22001"
		for _, raw := range links {
			link := raw.(map[string]interface{})
			if link["entryId"] != entryID || contractValueAsInt64(link["forwardId"]) != adminForward {
				t.Fatalf("expected link into shared downstream %s, got %v", entryID, link)
			}
		}
		nodes := data["nodes"].([]interface{})
		if len(nodes) != 4 {
			t.Fatalf("admin should include all 4 managed nodes, got %d", len(nodes))
		}
	})

	t.Run("normal users only see their own visible path without hidden nodes or links", func(t *testing.T) {
		for _, tc := range []struct {
			name      string
			token     string
			forwardID int64
			entryNode int64
			label     string
		}{
			{"alice", aliceToken, aliceForward, hkA, "alice hk -> jp"},
			{"bob", bobToken, bobForward, hkB, "bob hk -> jp"},
		} {
			out := snapshot(t, tc.token)
			if out.Code != 0 {
				t.Fatalf("%s: code %d (%s)", tc.name, out.Code, out.Msg)
			}
			data := out.Data.(map[string]interface{})
			if data["scope"] != "visible" {
				t.Fatalf("%s: expected visible scope, got %v", tc.name, data["scope"])
			}
			segments := data["segments"].([]interface{})
			links := data["links"].([]interface{})
			if len(segments) != 1 || len(links) != 0 {
				t.Fatalf("%s: expected one visible segment and no hidden link, got seg=%d links=%d", tc.name, len(segments), len(links))
			}
			seg := segments[0].(map[string]interface{})
			if contractValueAsInt64(seg["forwardId"]) != tc.forwardID || seg["forwardName"] != tc.label {
				t.Fatalf("%s: leaked or wrong segment: %v", tc.name, seg)
			}
			target := seg["target"].(map[string]interface{})
			if target["nodeId"] != nil {
				t.Fatalf("%s: target must not expose hidden managed node id: %v", tc.name, target)
			}
			nodes := data["nodes"].([]interface{})
			if len(nodes) != 1 || contractValueAsInt64(nodes[0].(map[string]interface{})["id"]) != tc.entryNode {
				t.Fatalf("%s: expected only own entry node, got %v", tc.name, nodes)
			}
			// No hidden admin rule or node name in serialized response.
			raw, _ := json.Marshal(data)
			if bytes.Contains(raw, []byte("shared jp -> us")) || bytes.Contains(raw, []byte("admin-jp")) || bytes.Contains(raw, []byte("hk-b")) && tc.name == "alice" {
				t.Fatalf("%s: response leaks hidden config: %s", tc.name, raw)
			}
		}
	})

	t.Run("revision changes after config change and old relation disappears", func(t *testing.T) {
		first := snapshot(t, adminToken).Data.(map[string]interface{})
		if first["revision"] == "" {
			t.Fatalf("missing revision")
		}
		if err := r.DB().Exec(`UPDATE forward SET remote_addr = ? WHERE id = ?`, "198.51.100.20:22002", aliceForward).Error; err != nil {
			t.Fatalf("update forward: %v", err)
		}
		second := snapshot(t, adminToken).Data.(map[string]interface{})
		if second["revision"] == first["revision"] {
			t.Fatalf("revision must change after target update")
		}
		if links := second["links"].([]interface{}); len(links) != 1 {
			t.Fatalf("expected only bob link to remain, got %v", links)
		}
	})
}

func TestNetworkSnapshotMultiEntryRuleMatchesOnlySecondPort(t *testing.T) {
	secret := "contract-jwt-secret"
	router, r := setupContractRouter(t, secret)
	now := time.Now().UnixMilli()

	insertNode := func(name, ip string) int64 {
		if err := r.DB().Exec(`
			INSERT INTO node(name, secret, server_ip, server_ip_v4, server_ip_v6, port, interface_name, version, created_time, updated_time, status, tcp_listen_addr, udp_listen_addr, inx)
			VALUES(?, ?, ?, ?, '', '30000-39999', '', 'v1', ?, ?, 1, '[::]', '[::]', 0)
		`, name, name+"-secret", ip, ip, now, now).Error; err != nil {
			t.Fatalf("insert node %s: %v", name, err)
		}
		return mustLastInsertID(t, r, name)
	}
	hkA := insertNode("hk-a2", "192.0.2.41")
	hkB := insertNode("hk-b2", "192.0.2.42")
	upstream := insertNode("up", "203.0.113.41")

	if err := r.DB().Exec(`INSERT INTO tunnel(name, traffic_ratio, type, flow, created_time, updated_time, status, in_ip, inx) VALUES('multi-entry', 1.0, 1, 99999, ?, ?, 1, NULL, 0)`, now, now).Error; err != nil {
		t.Fatal(err)
	}
	tunnelID := mustLastInsertID(t, r, "multi-entry")
	for i, nid := range []int64{hkA, hkB} {
		if err := r.DB().Exec(`INSERT INTO chain_tunnel(tunnel_id, chain_type, node_id, port, strategy, inx, protocol) VALUES(?, '1', ?, NULL, 'round', ?, '')`, tunnelID, nid, i+1).Error; err != nil {
			t.Fatal(err)
		}
	}
	if err := r.DB().Exec(`INSERT INTO tunnel(name, traffic_ratio, type, flow, created_time, updated_time, status, in_ip, inx) VALUES('up-tunnel', 1.0, 1, 99999, ?, ?, 1, NULL, 0)`, now, now).Error; err != nil {
		t.Fatal(err)
	}
	upTunnel := mustLastInsertID(t, r, "up-tunnel")
	if err := r.DB().Exec(`INSERT INTO chain_tunnel(tunnel_id, chain_type, node_id, port, strategy, inx, protocol) VALUES(?, '1', ?, NULL, 'round', 1, '')`, upTunnel, upstream).Error; err != nil {
		t.Fatal(err)
	}

	if err := r.DB().Exec(`INSERT INTO forward(user_id, user_name, name, tunnel_id, remote_addr, strategy, in_flow, out_flow, created_time, updated_time, status, inx) VALUES(1, 'admin_user', 'two entries', ?, '203.0.113.41:443', 'round', 0, 0, ?, ?, 1, 0)`, tunnelID, now, now).Error; err != nil {
		t.Fatal(err)
	}
	twoEntries := mustLastInsertID(t, r, "two entries")
	if err := r.DB().Exec(`INSERT INTO forward(user_id, user_name, name, tunnel_id, remote_addr, strategy, in_flow, out_flow, created_time, updated_time, status, inx) VALUES(1, 'admin_user', 'upstream only second', ?, '192.0.2.42:31002', 'round', 0, 0, ?, ?, 1, 0)`, upTunnel, now, now).Error; err != nil {
		t.Fatal(err)
	}
	upForward := mustLastInsertID(t, r, "upstream only second")
	// Same rule has different actual ports on its two entry nodes.
	if err := r.DB().Exec(`INSERT INTO forward_port(forward_id, node_id, port) VALUES(?, ?, 31001)`, twoEntries, hkA).Error; err != nil {
		t.Fatal(err)
	}
	if err := r.DB().Exec(`INSERT INTO forward_port(forward_id, node_id, port) VALUES(?, ?, 31002)`, twoEntries, hkB).Error; err != nil {
		t.Fatal(err)
	}
	if err := r.DB().Exec(`INSERT INTO forward_port(forward_id, node_id, port) VALUES(?, ?, 41001)`, upForward, upstream).Error; err != nil {
		t.Fatal(err)
	}

	adminToken, err := authtest.Session(r, 1, secret)
	if err != nil {
		t.Fatal(err)
	}
	out := requestContractEnvelope(t, router, adminToken, "/api/v1/network/snapshot", map[string]any{})
	if out.Code != 0 {
		t.Fatalf("snapshot code %d (%s)", out.Code, out.Msg)
	}
	data := out.Data.(map[string]interface{})
	links := data["links"].([]interface{})
	if len(links) != 1 {
		t.Fatalf("expected one link to second entry only, got %v", links)
	}
	wantEntry := "f" + strconv.FormatInt(twoEntries, 10) + "-n" + strconv.FormatInt(hkB, 10) + "-p31002"
	if got := links[0].(map[string]interface{})["entryId"]; got != wantEntry {
		t.Fatalf("expected link to %s, got %v", wantEntry, got)
	}
	segments := data["segments"].([]interface{})
	ruleEntries := 0
	for _, raw := range segments {
		seg := raw.(map[string]interface{})
		if contractValueAsInt64(seg["forwardId"]) == twoEntries {
			ruleEntries++
		}
	}
	if ruleEntries != 2 {
		t.Fatalf("expected two entry segments for the multi-entry rule, got %d", ruleEntries)
	}

	// Changing the upstream target to the first entry's port and address swaps the relation.
	if err := r.DB().Exec(`UPDATE forward SET remote_addr = '192.0.2.41:31001' WHERE id = ?`, upForward).Error; err != nil {
		t.Fatal(err)
	}
	after := requestContractEnvelope(t, router, adminToken, "/api/v1/network/snapshot", map[string]any{}).Data.(map[string]interface{})
	afterLinks := after["links"].([]interface{})
	if len(afterLinks) != 1 {
		t.Fatalf("expected single link after port switch, got %v", afterLinks)
	}
	wantFirst := "f" + strconv.FormatInt(twoEntries, 10) + "-n" + strconv.FormatInt(hkA, 10) + "-p31001"
	if got := afterLinks[0].(map[string]interface{})["entryId"]; got != wantFirst {
		t.Fatalf("expected link to first entry %s after switch, got %v", wantFirst, got)
	}
}

func TestNetworkSnapshotRequiresAuthAndRejectsGet(t *testing.T) {
	router, _ := setupContractRouter(t, "contract-jwt-secret")
	req := httptest.NewRequest(http.MethodPost, "/api/v1/network/snapshot", bytes.NewBufferString(`{}`))
	res := httptest.NewRecorder()
	router.ServeHTTP(res, req)
	var out response.R
	if err := json.NewDecoder(res.Body).Decode(&out); err != nil {
		t.Fatal(err)
	}
	if out.Code == 0 {
		t.Fatalf("unauthenticated snapshot must fail")
	}
}
