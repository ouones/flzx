package contract_test

import (
	"testing"
	"time"

	"go-backend/internal/authtest"
)

func TestNetworkSnapshotGeoFieldsFollowManualAndSharedRules(t *testing.T) {
	t.Setenv("FLZX_GEO_DB_PATH", geoContractFixture(t))
	secret := "contract-jwt-secret"
	router, r := setupContractRouter(t, secret)
	now := time.Now().UnixMilli()

	insertNode := func(name, ip string, override any) int64 {
		t.Helper()
		if err := r.DB().Exec(`
			INSERT INTO node(name, secret, server_ip, server_ip_v4, server_ip_v6, port, interface_name, version, created_time, updated_time, status, tcp_listen_addr, udp_listen_addr, inx, country_override)
			VALUES(?, ?, ?, ?, '', '30000-39999', '', 'v1', ?, ?, 1, '[::]', '[::]', 0, ?)
		`, name, name+"-secret", ip, ip, now, now, override).Error; err != nil {
			t.Fatalf("insert node %s: %v", name, err)
		}
		return mustLastInsertID(t, r, name)
	}
	entryNode := insertNode("entry-manual", "203.0.113.10", "US")
	autoNode := insertNode("auto-bind", "203.0.113.20", nil)
	sharedA := insertNode("shared-a", "198.51.100.33", "DE")
	sharedB := insertNode("shared-b", "198.51.100.33", "SG")
	landing := insertNode("landing", "198.51.100.49", "SG")

	insertTunnel := func(name string, nodeID int64) int64 {
		t.Helper()
		if err := r.DB().Exec(`
			INSERT INTO tunnel(name,type,created_time,updated_time,status,in_ip,inx) VALUES (?,1,?,?,1,NULL,0)`, name, now, now).Error; err != nil {
			t.Fatalf("insert tunnel %s: %v", name, err)
		}
		id := mustLastInsertID(t, r, name)
		if err := r.DB().Exec(`INSERT INTO chain_tunnel(tunnel_id, chain_type, node_id, port, strategy, inx, protocol) VALUES(?, '1', ?, NULL, 'round', 1, '')`, id, nodeID).Error; err != nil {
			t.Fatal(err)
		}
		return id
	}
	insertForward := func(name string, tunnelID int64, remote string) int64 {
		t.Helper()
		if err := r.DB().Exec(`
			INSERT INTO forward(name, tunnel_id, remote_addr, strategy, in_flow, out_flow, created_time, updated_time, status, inx)
			VALUES(?, ?, ?, 'round', 0, 0, ?, ?, 1, 0)
		`, name, tunnelID, remote, now, now).Error; err != nil {
			t.Fatalf("insert forward %s: %v", name, err)
		}
		return mustLastInsertID(t, r, name)
	}

	entryTunnel := insertTunnel("entry-tunnel", entryNode)
	autoTunnel := insertTunnel("auto-tunnel", autoNode)
	sharedTunnel := insertTunnel("shared-tunnel", sharedA)
	landingTunnel := insertTunnel("landing-tunnel", landing)

	upstream := insertForward("upstream", entryTunnel, "198.51.100.33:32001,198.51.100.33:39999,10.1.1.1:443,8.8.8.8:443")
	linked := insertForward("linked-shared", sharedTunnel, "203.0.113.20:443")
	if err := r.DB().Exec(`INSERT INTO forward_port(forward_id, node_id, port) VALUES(?, ?, ?)`, upstream, entryNode, 31001).Error; err != nil {
		t.Fatal(err)
	}
	if err := r.DB().Exec(`INSERT INTO forward_port(forward_id, node_id, port) VALUES(?, ?, ?)`, linked, sharedA, 32001).Error; err != nil {
		t.Fatal(err)
	}
	// Explicit bind IP differs from the server's primary address.
	autoRule := insertForward("auto-bind-rule", autoTunnel, "198.51.100.49:22001")
	if err := r.DB().Exec(`INSERT INTO forward_port(forward_id, node_id, port, in_ip) VALUES(?, ?, ?, ?)`, autoRule, autoNode, 31002, "198.51.100.17").Error; err != nil {
		t.Fatal(err)
	}
	// Landing rule consumes the auto rule target for the linked case.
	landingRule := insertForward("landing-rule", landingTunnel, "203.0.113.20:443")
	if err := r.DB().Exec(`INSERT INTO forward_port(forward_id, node_id, port) VALUES(?, ?, ?)`, landingRule, landing, 22001).Error; err != nil {
		t.Fatal(err)
	}
	_ = sharedB

	adminToken, err := authtest.Session(r, 1, secret)
	if err != nil {
		t.Fatal(err)
	}
	out := requestContractEnvelope(t, router, adminToken, "/api/v1/network/snapshot", map[string]any{})
	if out.Code != 0 {
		t.Fatalf("snapshot code %d (%s)", out.Code, out.Msg)
	}
	data := out.Data.(map[string]interface{})

	byID := func(rows []interface{}, id int64) map[string]interface{} {
		t.Helper()
		for _, raw := range rows {
			row := raw.(map[string]interface{})
			if contractValueAsInt64(row["id"]) == id {
				return row
			}
		}
		t.Fatalf("id %d missing in %v", id, rows)
		return nil
	}
	nodes := data["nodes"].([]interface{})
	entryRef := byID(nodes, entryNode)
	if entryRef["countryCode"] != "US" || entryRef["countrySource"] != "manual" || entryRef["countryName"] != "美国" {
		t.Fatalf("manual NodeRef fields mismatch: %+v", entryRef)
	}
	autoRef := byID(nodes, autoNode)
	if autoRef["countryCode"] != "HK" || autoRef["countrySource"] != "auto" || autoRef["countryName"] != "香港" {
		t.Fatalf("auto NodeRef fields mismatch: %+v", autoRef)
	}

	segments := data["segments"].([]interface{})
	var upstreamSegs []map[string]interface{}
	var autoSeg map[string]interface{}
	for _, raw := range segments {
		seg := raw.(map[string]interface{})
		if contractValueAsInt64(seg["forwardId"]) == upstream {
			upstreamSegs = append(upstreamSegs, seg)
		}
		if contractValueAsInt64(seg["forwardId"]) == autoRule {
			autoSeg = seg
		}
	}
	if len(upstreamSegs) != 4 {
		t.Fatalf("expected four upstream target segments, got %d", len(upstreamSegs))
	}
	findTarget := func(port int) map[string]interface{} {
		t.Helper()
		for _, seg := range upstreamSegs {
			target := seg["target"].(map[string]interface{})
			if contractValueAsInt64(target["port"]) == int64(port) {
				return seg
			}
		}
		t.Fatalf("missing target port %d", port)
		return nil
	}

	linkedSeg := findTarget(32001)
	if linkedSeg["linkState"] != "linked" {
		t.Fatalf("expected shared entry link, got %+v", linkedSeg)
	}
	linkedEntry := linkedSeg["entry"].(map[string]interface{})
	if linkedEntry["countryCode"] != "US" || linkedEntry["countrySource"] != "manual" {
		t.Fatalf("entry should inherit owning node manual override: %+v", linkedEntry)
	}
	linkedTarget := linkedSeg["target"].(map[string]interface{})
	if linkedTarget["countryCode"] != "DE" || linkedTarget["countrySource"] != "manual" {
		t.Fatalf("linked target should prefer matched downstream entry manual region: %+v", linkedTarget)
	}
	if linkedTarget["nodeId"] != nil {
		t.Fatalf("shared IP must not expose a single target nodeId: %+v", linkedTarget)
	}

	sharedTerminal := findTarget(39999)["target"].(map[string]interface{})
	if sharedTerminal["countryCode"] != "US" || sharedTerminal["countrySource"] != "auto" {
		t.Fatalf("unlinked shared IP must stay automatic: %+v", sharedTerminal)
	}
	privateTarget := findTarget(443)["target"].(map[string]interface{})
	if _, ok := privateTarget["countryCode"]; ok || privateTarget["countrySource"] != "private" {
		t.Fatalf("private target geo mismatch: %+v", privateTarget)
	}
	// 8.8.8.8 also uses port 443; find it by host.
	var unknownTarget map[string]interface{}
	for _, seg := range upstreamSegs {
		target := seg["target"].(map[string]interface{})
		if target["ip"] == "8.8.8.8" {
			unknownTarget = target
		}
	}
	if unknownTarget == nil || unknownTarget["countrySource"] != "unknown" {
		t.Fatalf("unknown target geo mismatch: %+v", unknownTarget)
	}

	if autoSeg == nil {
		t.Fatal("auto bind rule segment missing")
	}
	autoEntry := autoSeg["entry"].(map[string]interface{})
	if autoEntry["countryCode"] != "SG" || autoEntry["countrySource"] != "auto" {
		t.Fatalf("entry must resolve actual bind IP in auto mode: %+v", autoEntry)
	}
}

func TestNetworkSnapshotExternalNodesFollowGeoRefs(t *testing.T) {
	t.Setenv("FLZX_GEO_DB_PATH", geoContractFixture(t))
	secret := "contract-jwt-secret"
	router, r := setupAdminContractRouter(t, secret)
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
	hk := insertNode("ext-hk", "192.0.2.10")
	sg := insertNode("ext-sg", "198.51.100.33")
	insertTunnel := func(name string, nodeID int64) int64 {
		if err := r.DB().Exec(`
			INSERT INTO tunnel(name,type,created_time,updated_time,status,in_ip,inx) VALUES (?,1,?,?,1,NULL,0)`, name, now, now).Error; err != nil {
			t.Fatalf("insert tunnel %s: %v", name, err)
		}
		id := mustLastInsertID(t, r, name)
		if err := r.DB().Exec(`INSERT INTO chain_tunnel(tunnel_id, chain_type, node_id, port, strategy, inx, protocol) VALUES(?, '1', ?, NULL, 'round', 1, '')`, id, nodeID).Error; err != nil {
			t.Fatalf("insert chain_tunnel %s: %v", name, err)
		}
		return id
	}
	hkT := insertTunnel("ext-hk-tunnel", hk)
	insertForward := func(name string, tunnelID int64, remote string) int64 {
		if err := r.DB().Exec(`
			INSERT INTO forward(name, tunnel_id, remote_addr, strategy, in_flow, out_flow, created_time, updated_time, status, inx)
			VALUES(?, ?, ?, 'round', 0, 0, ?, ?, 1, 0)
		`, name, tunnelID, remote, now, now).Error; err != nil {
			t.Fatalf("insert forward %s: %v", name, err)
		}
		return mustLastInsertID(t, r, name)
	}
	r1 := insertForward("120 -> 160", hkT, "198.51.100.12:20001")
	r2 := insertForward("120 -> 160 second", hkT, "198.51.100.12:20002")
	r3 := insertForward("150 -> 50", hkT, "203.0.113.20:443")
	if err := r.DB().Exec(`INSERT INTO forward_port(forward_id, node_id, port) VALUES(?, ?, ?)`, r1, hk, 10001).Error; err != nil {
		t.Fatal(err)
	}
	if err := r.DB().Exec(`INSERT INTO forward_port(forward_id, node_id, port) VALUES(?, ?, ?)`, r2, hk, 10002).Error; err != nil {
		t.Fatal(err)
	}
	_ = sg
	if err := r.DB().Exec(`INSERT INTO forward_port(forward_id, node_id, port) VALUES(?, ?, ?)`, r3, hk, 20002).Error; err != nil {
		t.Fatal(err)
	}
	adminToken, err := authtest.Session(r, 1, secret)
	if err != nil {
		t.Fatal(err)
	}
	out := requestContractEnvelope(t, router, adminToken, "/api/v1/network/snapshot", map[string]any{})
	if out.Code != 0 {
		t.Fatalf("snapshot: code %d (%s)", out.Code, out.Msg)
	}
	data := out.Data.(map[string]interface{})
	if data["scope"] != "full" {
		t.Fatalf("expected full scope, got %v", data["scope"])
	}
	external, _ := data["externalNodes"].([]interface{})
	ports := map[float64]bool{}
	for _, raw := range external {
		row := raw.(map[string]interface{})
		if row["ip"] == "198.51.100.12" {
			for _, p := range row["ports"].([]interface{}) {
				ports[p.(float64)] = true
			}
		}
	}
	if len(external) != 2 || !ports[20001] || !ports[20002] {
		t.Fatalf("external node ports dedup mismatch: %v", external)
	}
}
