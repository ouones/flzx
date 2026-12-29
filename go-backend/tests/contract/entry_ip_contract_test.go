package contract_test

import (
	"testing"
	"time"
)

func TestEntryIPOnlyManagedIPv4OrIPv6Contract(t *testing.T) {
	secret := "contract-jwt-secret"
	router, repo := setupContractRouter(t, secret)
	adminToken := mustAdminSession(t, repo, secret)
	now := time.Now().UnixMilli()

	insertNode := func(name, serverIP, v4, v6, portRange string, inx int) int64 {
		t.Helper()
		if err := repo.DB().Exec(`
			INSERT INTO node(name, secret, server_ip, server_ip_v4, server_ip_v6, port, interface_name, version, created_time, updated_time, status, tcp_listen_addr, udp_listen_addr, inx)
			VALUES(?, ?, ?, ?, ?, ?, '', 'v1', ?, ?, 1, '[::]', '[::]', ?)
		`, name, name+"-secret", serverIP, v4, v6, portRange, now, now, inx).Error; err != nil {
			t.Fatalf("insert node %s: %v", name, err)
		}
		return mustLastInsertID(t, repo, name)
	}
	insertTunnel := func(name string, entries ...int64) int64 {
		t.Helper()
		if err := repo.DB().Exec(`INSERT INTO tunnel(name,type,created_time,updated_time,status,in_ip,inx) VALUES (?,1,?,?,1,NULL,0)`, name, now, now).Error; err != nil {
			t.Fatalf("insert tunnel %s: %v", name, err)
		}
		id := mustLastInsertID(t, repo, name)
		for i, n := range entries {
			if err := repo.DB().Exec(`INSERT INTO chain_tunnel(tunnel_id, chain_type, node_id, port, strategy, inx) VALUES(?, '1', ?, NULL, 'round', ?)`, id, n, i+1).Error; err != nil {
				t.Fatalf("insert chain_tunnel %s: %v", name, err)
			}
		}
		return id
	}

	dual := insertNode("entry-dual", "198.51.100.10", "198.51.100.10", "2001:db8::10", "30000-30020", 0)
	domainNode := insertNode("entry-domain", "entry.example.com", "", "", "30000-30020", 1)
	multiA := insertNode("entry-multi-a", "198.51.100.21", "198.51.100.21", "", "30000-30020", 2)
	multiB := insertNode("entry-multi-b", "198.51.100.22", "198.51.100.22", "2001:db8::22", "30000-30020", 3)

	dualTunnel := insertTunnel("entry-dual-tunnel", dual)
	domainTunnel := insertTunnel("entry-domain-tunnel", domainNode)
	multiTunnel := insertTunnel("entry-multi-tunnel", multiA, multiB)

	create := func(payload map[string]any) (int, string) {
		out := requestContractEnvelope(t, router, adminToken, "/api/v1/forward/create", payload)
		return out.Code, out.Msg
	}

	// Blank inIp and managed server IPv4/IPv6 are accepted; entry options stay IP-only.
	if code, msg := create(map[string]any{"name": "auto-entry", "tunnelId": dualTunnel, "inPort": 30001, "remoteAddr": "192.0.2.2:443"}); code != 0 {
		t.Fatalf("blank inIp create failed: %d %s", code, msg)
	}
	if code, msg := create(map[string]any{"name": "v4-entry", "tunnelId": dualTunnel, "inPort": 30002, "inIp": "198.51.100.10", "remoteAddr": "192.0.2.2:443"}); code != 0 {
		t.Fatalf("managed IPv4 inIp create failed: %d %s", code, msg)
	}
	if code, msg := create(map[string]any{"name": "v6-entry", "tunnelId": dualTunnel, "inPort": 30003, "inIp": "2001:db8::10", "remoteAddr": "192.0.2.2:443"}); code != 0 {
		t.Fatalf("managed IPv6 inIp create failed: %d %s", code, msg)
	}

	validBefore := mustQueryInt(t, repo, `SELECT COUNT(*) FROM forward`)
	for _, tc := range []struct {
		name   string
		tunnel int64
		inIp   any
		inPort int
	}{
		{"domain", dualTunnel, "entry.example.com", 30010},
		{"foreign-ip", dualTunnel, "192.0.2.99", 30010},
		{"unspecified-v4", dualTunnel, "0.0.0.0", 30010},
		{"unspecified-v6", dualTunnel, "::", 30010},
		{"with-port", dualTunnel, "198.51.100.10:30010", 30010},
		{"multi-entry-custom", multiTunnel, "198.51.100.21", 30010},
		{"domain-server-only", domainTunnel, "entry.example.com:443", 30010},
		{"domain-server-ip", domainTunnel, "203.0.113.9", 30010},
	} {
		t.Run(tc.name, func(t *testing.T) {
			code, msg := create(map[string]any{"name": "bad-" + tc.name, "tunnelId": tc.tunnel, "inPort": tc.inPort, "inIp": tc.inIp, "remoteAddr": "192.0.2.2:443"})
			if code == 0 || msg == "" {
				t.Fatalf("invalid entry IP accepted: code=%d msg=%q", code, msg)
			}
		})
	}
	if after := mustQueryInt(t, repo, `SELECT COUNT(*) FROM forward`); after != validBefore {
		t.Fatalf("rejected creates persisted forwards: %d -> %d", validBefore, after)
	}

	// Multi-entry lists each entry's actual managed IP and port (IPv6 bracketed).
	if code, msg := create(map[string]any{"name": "multi-entry", "tunnelId": multiTunnel, "inPort": 30012, "remoteAddr": "192.0.2.2:443"}); code != 0 {
		t.Fatalf("multi-entry create failed: %d %s", code, msg)
	}

	out := requestContractEnvelope(t, router, adminToken, "/api/v1/forward/list", map[string]any{})
	if out.Code != 0 {
		t.Fatalf("forward list failed: %d %s", out.Code, out.Msg)
	}
	rows := mustContractSlice(t, out.Data, "forward list data")
	byName := map[string]map[string]interface{}{}
	for _, raw := range rows {
		if item, ok := raw.(map[string]interface{}); ok {
			byName[contractValueAsString(item["name"])] = item
		}
	}
	if got := contractValueAsString(byName["multi-entry"]["inIp"]); got != "198.51.100.21:30012,198.51.100.22:30012" {
		t.Fatalf("multi-entry actual addresses mismatch: %q", got)
	}
	if got := contractValueAsString(byName["v6-entry"]["inIp"]); got != "[2001:db8::10]:30003" {
		t.Fatalf("IPv6 entry must be bracketed with port: %q", got)
	}
	if got := contractValueAsString(byName["v4-entry"]["inIp"]); got != "198.51.100.10:30002" {
		t.Fatalf("IPv4 entry mismatch: %q", got)
	}
	if got := contractValueAsString(byName["auto-entry"]["inIp"]); got != "198.51.100.10:30001" {
		t.Fatalf("auto entry should derive managed IPv4: %q", got)
	}

	// Edit failures keep the old rule intact; successful edit updates inIp.
	forwardID := contractValueAsInt64(byName["v4-entry"]["id"])
	for _, badInIp := range []string{"entry.example.com", "192.0.2.99", "0.0.0.0", "::", "198.51.100.10:30002"} {
		upd := requestContractEnvelope(t, router, adminToken, "/api/v1/forward/update", map[string]any{"id": forwardID, "inIp": badInIp})
		if upd.Code == 0 || upd.Msg == "" {
			t.Fatalf("update accepted invalid entry IP %q: %d %s", badInIp, upd.Code, upd.Msg)
		}
		stored := mustQueryString(t, repo, `SELECT COALESCE(in_ip,'') FROM forward_port WHERE forward_id = ?`, forwardID)
		if stored != "198.51.100.10" {
			t.Fatalf("failed update changed stored inIp: %q", stored)
		}
	}
	upd := requestContractEnvelope(t, router, adminToken, "/api/v1/forward/update", map[string]any{"id": forwardID, "inIp": "2001:db8::10"})
	if upd.Code != 0 {
		t.Fatalf("valid IPv6 update failed: %d %s", upd.Code, upd.Msg)
	}
	if stored := mustQueryString(t, repo, `SELECT COALESCE(in_ip,'') FROM forward_port WHERE forward_id = ?`, forwardID); stored != "2001:db8::10" {
		t.Fatalf("valid update did not store IPv6: %q", stored)
	}

	// Tunnel API rejects domain inIp and derives only managed IPv4/IPv6.
	badTunnel := map[string]any{"name": "bad-tunnel-inip", "type": 1, "status": 1, "inIp": "nat.example.com", "inNodeId": []map[string]any{{"nodeId": dual}}}
	if res := requestContractEnvelope(t, router, adminToken, "/api/v1/tunnel/create", badTunnel); res.Code == 0 || res.Msg == "" {
		t.Fatalf("tunnel create accepted domain inIp: %+v", res)
	}
	if count := mustQueryInt(t, repo, `SELECT COUNT(*) FROM tunnel WHERE name = 'bad-tunnel-inip'`); count != 0 {
		t.Fatalf("rejected tunnel was persisted: %d", count)
	}
	goodTunnel := map[string]any{"name": "good-tunnel-inip", "type": 1, "status": 1, "inNodeId": []map[string]any{{"nodeId": dual}}}
	if res := requestContractEnvelope(t, router, adminToken, "/api/v1/tunnel/create", goodTunnel); res.Code != 0 {
		t.Fatalf("tunnel create failed: %+v", res)
	}
	if stored := mustQueryString(t, repo, `SELECT COALESCE(in_ip,'') FROM tunnel WHERE name = 'good-tunnel-inip'`); stored != "198.51.100.10,2001:db8::10" {
		t.Fatalf("tunnel derived inIp mismatch: %q", stored)
	}
	// A node whose only address is a domain contributes no rule entry IP.
	domainOnlyTunnel := map[string]any{"name": "domain-only-tunnel", "type": 1, "status": 1, "inNodeId": []map[string]any{{"nodeId": domainNode}}}
	if res := requestContractEnvelope(t, router, adminToken, "/api/v1/tunnel/create", domainOnlyTunnel); res.Code != 0 {
		t.Fatalf("domain-only tunnel create failed: %+v", res)
	}
	if stored := mustQueryString(t, repo, `SELECT COALESCE(in_ip,'') FROM tunnel WHERE name = 'domain-only-tunnel'`); stored != "" {
		t.Fatalf("domain node must not become a tunnel entry IP: %q", stored)
	}
	// Switching tunnels clears an unrelated explicit entry IP (blank derives from the new entry server).
	v6ForwardID := contractValueAsInt64(byName["v6-entry"]["id"])
	if res := requestContractEnvelope(t, router, adminToken, "/api/v1/forward/update", map[string]any{"id": v6ForwardID, "tunnelId": domainTunnel}); res.Code != 0 {
		t.Fatalf("switching tunnels failed: %+v", res)
	}
	if stored := mustQueryString(t, repo, `SELECT COALESCE(in_ip,'') FROM forward_port WHERE forward_id = ?`, v6ForwardID); stored != "" {
		t.Fatalf("switching tunnels kept unrelated entry IP: %q", stored)
	}
	if stored := mustQueryString(t, repo, `SELECT COALESCE(in_ip,'') FROM tunnel WHERE name = 'domain-only-tunnel'`); stored != "" {
		t.Fatalf("domain node must not populate tunnel entry IP: %q", stored)
	}
}
