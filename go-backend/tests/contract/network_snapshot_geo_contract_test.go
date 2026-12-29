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
			INSERT INTO tunnel(name, traffic_ratio, type, flow, created_time, updated_time, status, in_ip, inx)
			VALUES(?, 1.0, 1, 99999, ?, ?, 1, NULL, 0)
		`, name, now, now).Error; err != nil {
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
			INSERT INTO forward(user_id, user_name, name, tunnel_id, remote_addr, strategy, in_flow, out_flow, created_time, updated_time, status, inx)
			VALUES(1, 'admin_user', ?, ?, ?, 'round', 0, 0, ?, ?, 1, 0)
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

func TestNetworkSnapshotExternalNodesFollowGeoRefsAndVisibility(t *testing.T) {
	t.Setenv("FLZX_GEO_DB_PATH", geoContractFixture(t))
	secret := "contract-jwt-secret"
	router, r := setupLegacyContractRouter(t, secret)
	now := time.Now().UnixMilli()

	if err := r.DB().Exec(`
		INSERT INTO user(id, user, pwd, role_id, exp_time, flow, in_flow, out_flow, flow_reset_time, num, created_time, updated_time, status)
		VALUES(2, 'alice_ext', '3c85cdebade1c51cf64ca9f3c09d182d', 1, 2727251700000, 99999, 0, 0, 1, 99999, ?, ?, 1)
	`, now, now).Error; err != nil {
		t.Fatalf("insert user: %v", err)
	}
	insertNode := func(name, ip string, status int) int64 {
		t.Helper()
		if err := r.DB().Exec(`
			INSERT INTO node(name, secret, server_ip, server_ip_v4, server_ip_v6, port, interface_name, version, created_time, updated_time, status, tcp_listen_addr, udp_listen_addr, inx)
			VALUES(?, ?, ?, ?, '', '30000-39999', '', 'v1', ?, ?, ?, '[::]', '[::]', 0)
		`, name, name+"-secret", ip, ip, now, now, status).Error; err != nil {
			t.Fatalf("insert node %s: %v", name, err)
		}
		return mustLastInsertID(t, r, name)
	}
	hk := insertNode("hk-managed", "203.0.113.10", 1)
	sg := insertNode("sg-managed", "198.51.100.17", 1)
	insertNode("offline-unused", "203.0.113.99", 0)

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
	hkTunnel := insertTunnel("hk-tunnel", hk)
	sgTunnel := insertTunnel("sg-tunnel", sg)

	insertForward := func(userID int64, userName, name string, tunnelID int64, remote string) int64 {
		t.Helper()
		if err := r.DB().Exec(`
			INSERT INTO forward(user_id, user_name, name, tunnel_id, remote_addr, strategy, in_flow, out_flow, created_time, updated_time, status, inx)
			VALUES(?, ?, ?, ?, ?, 'round', 0, 0, ?, ?, 1, 0)
		`, userID, userName, name, tunnelID, remote, now, now).Error; err != nil {
			t.Fatalf("insert forward %s: %v", name, err)
		}
		return mustLastInsertID(t, r, name)
	}
	insertPort := func(forwardID, nodeID int64, port int) {
		t.Helper()
		if err := r.DB().Exec(`INSERT INTO forward_port(forward_id, node_id, port) VALUES(?, ?, ?)`, forwardID, nodeID, port).Error; err != nil {
			t.Fatalf("insert forward_port: %v", err)
		}
	}
	r1 := insertForward(1, "admin_user", "120 -> 160", hkTunnel, "198.51.100.12:20001")
	r2 := insertForward(1, "admin_user", "120 -> 160 second", hkTunnel, "198.51.100.12:20002")
	r3 := insertForward(1, "admin_user", "150 -> 50", sgTunnel, "198.51.100.33:40001")
	r4 := insertForward(2, "alice_ext", "alice -> 160", hkTunnel, "198.51.100.12:20001")
	insertPort(r1, hk, 10001)
	insertPort(r2, hk, 10002)
	insertPort(r3, sg, 30001)
	insertPort(r4, hk, 10003)

	adminToken, err := authtest.Session(r, 1, secret)
	if err != nil {
		t.Fatal(err)
	}
	aliceToken, err := authtest.Session(r, 2, secret)
	if err != nil {
		t.Fatal(err)
	}
	snapshot := func(token string) map[string]interface{} {
		t.Helper()
		out := requestContractEnvelope(t, router, token, "/api/v1/network/snapshot", map[string]any{})
		if out.Code != 0 {
			t.Fatalf("snapshot code %d (%s)", out.Code, out.Msg)
		}
		return out.Data.(map[string]interface{})
	}

	admin := snapshot(adminToken)
	nodes := admin["nodes"].([]interface{})
	if len(nodes) != 3 {
		t.Fatalf("managed nodes must include offline unused server without external nodes: %+v", nodes)
	}
	external := admin["externalNodes"].([]interface{})
	if len(external) != 2 {
		t.Fatalf("expected two external nodes, got %+v", external)
	}
	byHost := map[string]map[string]interface{}{}
	for _, raw := range external {
		row := raw.(map[string]interface{})
		byHost[row["host"].(string)] = row
	}
	jp := byHost["198.51.100.12"]
	if jp == nil || jp["countryCode"] != "JP" || jp["countrySource"] != "auto" || jp["countryName"] != "日本" {
		t.Fatalf("JP external node geo mismatch: %+v", jp)
	}
	ports := jp["ports"].([]interface{})
	if len(ports) != 2 || contractValueAsInt64(ports[0]) != 20001 || contractValueAsInt64(ports[1]) != 20002 {
		t.Fatalf("shared external host ports mismatch: %+v", jp)
	}
	us := byHost["198.51.100.33"]
	if us == nil || us["countryCode"] != "US" || us["countrySource"] != "auto" || us["countryName"] != "美国" {
		t.Fatalf("US external node geo mismatch: %+v", us)
	}
	if links := admin["links"].([]interface{}); len(links) != 0 {
		t.Fatalf("external rules must not infer 160 -> 150 link: %+v", links)
	}
	segments := admin["segments"].([]interface{})
	if len(segments) != 4 {
		t.Fatalf("expected four visible branches, got %d", len(segments))
	}
	for _, raw := range segments {
		seg := raw.(map[string]interface{})
		target := seg["target"].(map[string]interface{})
		if seg["linkState"] != "terminal" || target["nodeId"] != nil || target["externalNodeId"] == nil || target["externalNodeId"] == "" {
			t.Fatalf("external target branch mismatch: %+v", seg)
		}
	}

	alice := snapshot(aliceToken)
	if alice["scope"] != "visible" {
		t.Fatalf("expected visible scope, got %v", alice["scope"])
	}
	if nodes := alice["nodes"].([]interface{}); len(nodes) != 1 || contractValueAsInt64(nodes[0].(map[string]interface{})["id"]) != hk {
		t.Fatalf("alice managed nodes mismatch: %+v", nodes)
	}
	if external := alice["externalNodes"].([]interface{}); len(external) != 1 || external[0].(map[string]interface{})["host"] != "198.51.100.12" {
		t.Fatalf("alice must only see external nodes from own visible rules: %+v", external)
	}

	// Deleting one shard keeps the shared external node; deleting the last reference removes it.
	if err := r.DB().Exec(`DELETE FROM forward WHERE id = ?`, r3).Error; err != nil {
		t.Fatal(err)
	}
	afterDeleteOne := snapshot(adminToken)
	external = afterDeleteOne["externalNodes"].([]interface{})
	if len(external) != 1 || external[0].(map[string]interface{})["host"] != "198.51.100.12" {
		t.Fatalf("shared external node must remain after deleting unrelated port: %+v", external)
	}
	if afterDeleteOne["revision"] == admin["revision"] {
		t.Fatalf("deleting referenced rule must change revision")
	}
	for _, id := range []int64{r1, r2, r4} {
		if err := r.DB().Exec(`DELETE FROM forward WHERE id = ?`, id).Error; err != nil {
			t.Fatal(err)
		}
	}
	afterDeleteAll := snapshot(adminToken)
	if external := afterDeleteAll["externalNodes"].([]interface{}); len(external) != 0 {
		t.Fatalf("last reference deletion must remove external node: %+v", external)
	}
	if nodes := afterDeleteAll["nodes"].([]interface{}); len(nodes) != 3 {
		t.Fatalf("managed nodes must remain after rule deletion: %+v", nodes)
	}
}
