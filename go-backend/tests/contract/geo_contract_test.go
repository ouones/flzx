package contract_test

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"

	"go-backend/internal/authtest"
	"go-backend/internal/http/response"
)

func geoContractFixture(t *testing.T) string {
	t.Helper()
	path, err := filepath.Abs(filepath.Join("..", "..", "internal", "geo", "testdata", "sample.mmdb"))
	if err != nil {
		t.Fatal(err)
	}
	return path
}

func geoPost(t *testing.T, router http.Handler, token, path string, body any) response.R {
	t.Helper()
	raw, err := json.Marshal(body)
	if err != nil {
		t.Fatal(err)
	}
	req := httptest.NewRequest(http.MethodPost, path, bytes.NewReader(raw))
	authtest.Browser(req, token)
	req.Header.Set("Content-Type", "application/json")
	res := httptest.NewRecorder()
	router.ServeHTTP(res, req)
	if res.Code != http.StatusOK {
		t.Fatalf("%s http status = %d, body=%s", path, res.Code, res.Body.String())
	}
	var out response.R
	if err := json.NewDecoder(res.Body).Decode(&out); err != nil {
		t.Fatalf("decode %s: %v", path, err)
	}
	return out
}

func geoNodeByName(t *testing.T, router http.Handler, token, name string) map[string]any {
	t.Helper()
	out := geoPost(t, router, token, "/api/v1/node/list", map[string]any{})
	if out.Code != 0 {
		t.Fatalf("node/list failed: %+v", out)
	}
	rows, _ := out.Data.([]any)
	for _, raw := range rows {
		row, _ := raw.(map[string]any)
		if row["name"] == name {
			return row
		}
	}
	t.Fatalf("node %q not found in %+v", name, rows)
	return nil
}

func TestGeoNodeContract(t *testing.T) {
	t.Setenv("FLZX_GEO_DB_PATH", geoContractFixture(t))
	secret := "contract-jwt-secret"
	router, r := setupLegacyContractRouter(t, secret)
	adminToken, err := authtest.Session(r, 1, secret)
	if err != nil {
		t.Fatal(err)
	}
	now := time.Now().UnixMilli()
	if err := r.DB().Exec(`
		INSERT INTO user(id, user, pwd, role_id, exp_time, flow, in_flow, out_flow, flow_reset_time, num, created_time, updated_time, status)
		VALUES(2, 'geo_user', '3c85cdebade1c51cf64ca9f3c09d182d', 1, 2727251700000, 99999, 0, 0, 1, 99999, ?, ?, 1)
	`, now, now).Error; err != nil {
		t.Fatal(err)
	}
	userToken, err := authtest.Session(r, 2, secret)
	if err != nil {
		t.Fatal(err)
	}

	for _, body := range []map[string]any{
		{"name": "hk-auto", "serverIp": "203.0.113.10", "serverIpV4": "203.0.113.10", "port": "20000-20010"},
		{"name": "dual-stack", "serverIp": "203.0.113.11", "serverIpV4": "203.0.113.11", "serverIpV6": "2001:db8:2::1", "port": "20000-20010"},
		{"name": "v6-only", "serverIp": "2001:db8:2::1", "serverIpV4": "", "serverIpV6": "2001:db8:2::1", "port": "20000-20010"},
		{"name": "private-node", "serverIp": "10.0.0.10", "serverIpV4": "10.0.0.10", "port": "20000-20010"},
	} {
		if out := geoPost(t, router, adminToken, "/api/v1/node/create", body); out.Code != 0 {
			t.Fatalf("create %v: %+v", body, out)
		}
	}

	hk := geoNodeByName(t, router, adminToken, "hk-auto")
	if hk["countryCode"] != "HK" || hk["countrySource"] != "auto" || hk["countryOverride"] != nil {
		t.Fatalf("hk-auto geo fields: %+v", hk)
	}
	dual := geoNodeByName(t, router, adminToken, "dual-stack")
	if dual["countryCode"] != "HK" || dual["countrySource"] != "auto" {
		t.Fatalf("dual-stack should prefer IPv4: %+v", dual)
	}
	v6 := geoNodeByName(t, router, adminToken, "v6-only")
	if v6["countryCode"] != "US" || v6["countrySource"] != "auto" {
		t.Fatalf("v6-only should use IPv6: %+v", v6)
	}
	privateNode := geoNodeByName(t, router, adminToken, "private-node")
	if privateNode["countryCode"] != "" || privateNode["countrySource"] != "private" {
		t.Fatalf("private node geo fields: %+v", privateNode)
	}

	id := int64(hk["id"].(float64))
	if out := geoPost(t, router, adminToken, "/api/v1/node/update", map[string]any{"id": id, "countryOverride": "us"}); out.Code != 0 {
		t.Fatalf("manual override failed: %+v", out)
	}
	hk = geoNodeByName(t, router, adminToken, "hk-auto")
	if hk["countryOverride"] != "US" || hk["countryCode"] != "US" || hk["countrySource"] != "manual" {
		t.Fatalf("manual override not applied: %+v", hk)
	}

	// Changing the IP preserves the manual correction.
	if out := geoPost(t, router, adminToken, "/api/v1/node/update", map[string]any{"id": id, "serverIp": "198.51.100.17", "serverIpV4": "198.51.100.17"}); out.Code != 0 {
		t.Fatalf("change ip failed: %+v", out)
	}
	hk = geoNodeByName(t, router, adminToken, "hk-auto")
	if hk["countryCode"] != "US" || hk["countrySource"] != "manual" || hk["countryOverride"] != "US" {
		t.Fatalf("manual override lost after IP change: %+v", hk)
	}

	// Invalid values are rejected without changing the stored value.
	for _, invalid := range []any{"USA", "ZZ", "CN-HK", 12} {
		if out := geoPost(t, router, adminToken, "/api/v1/node/update", map[string]any{"id": id, "countryOverride": invalid}); out.Code == 0 {
			t.Fatalf("invalid override %v was accepted", invalid)
		}
	}
	hk = geoNodeByName(t, router, adminToken, "hk-auto")
	if hk["countryOverride"] != "US" || hk["countrySource"] != "manual" {
		t.Fatalf("invalid update changed stored override: %+v", hk)
	}

	// Empty string restores automatic detection using the current address.
	if out := geoPost(t, router, adminToken, "/api/v1/node/update", map[string]any{"id": id, "countryOverride": ""}); out.Code != 0 {
		t.Fatalf("restore auto failed: %+v", out)
	}
	hk = geoNodeByName(t, router, adminToken, "hk-auto")
	if hk["countryOverride"] != nil || hk["countryCode"] != "SG" || hk["countrySource"] != "auto" {
		t.Fatalf("restore auto did not re-detect current IP: %+v", hk)
	}

	// A normal user cannot write node fields directly.
	for _, path := range []string{"/api/v1/node/create", "/api/v1/node/update"} {
		out := geoPost(t, router, userToken, path, map[string]any{"id": id, "countryOverride": "DE", "name": "x", "serverIp": "203.0.113.10", "port": "20000-20010"})
		if out.Code != 403 {
			t.Fatalf("%s by normal user: %+v", path, out)
		}
	}
}

func TestGeoDegradedDatabaseKeepsManagementAvailable(t *testing.T) {
	broken := filepath.Join(t.TempDir(), "broken.mmdb")
	if err := os.WriteFile(broken, []byte("broken"), 0o600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("FLZX_GEO_DB_PATH", broken)
	secret := "contract-jwt-secret"
	router, r := setupContractRouter(t, secret)
	adminToken, err := authtest.Session(r, 1, secret)
	if err != nil {
		t.Fatal(err)
	}
	if out := geoPost(t, router, adminToken, "/api/v1/node/create", map[string]any{
		"name": "manual-without-db", "serverIp": "203.0.113.10", "serverIpV4": "203.0.113.10", "port": "20000-20010", "countryOverride": "jp",
	}); out.Code != 0 {
		t.Fatalf("create with broken geo db: %+v", out)
	}
	if out := geoPost(t, router, adminToken, "/api/v1/node/create", map[string]any{
		"name": "auto-without-db", "serverIp": "203.0.113.11", "serverIpV4": "203.0.113.11", "port": "20000-20010",
	}); out.Code != 0 {
		t.Fatalf("create auto with broken geo db: %+v", out)
	}
	manual := geoNodeByName(t, router, adminToken, "manual-without-db")
	if manual["countryCode"] != "JP" || manual["countrySource"] != "manual" {
		t.Fatalf("manual region lost without database: %+v", manual)
	}
	auto := geoNodeByName(t, router, adminToken, "auto-without-db")
	if auto["countryCode"] != "" || auto["countrySource"] != "unknown" {
		t.Fatalf("auto region should be unknown without database: %+v", auto)
	}
	if out := geoPost(t, router, adminToken, "/api/v1/forward/list", map[string]any{}); out.Code != 0 {
		t.Fatalf("forward list failed without geo db: %+v", out)
	}
}

func TestGeoForwardListFlagsContract(t *testing.T) {
	t.Setenv("FLZX_GEO_DB_PATH", geoContractFixture(t))
	secret := "contract-jwt-secret"
	router, r := setupLegacyContractRouter(t, secret)
	adminToken, err := authtest.Session(r, 1, secret)
	if err != nil {
		t.Fatal(err)
	}
	now := time.Now().UnixMilli()
	if err := r.DB().Exec(`
		INSERT INTO user(id, user, pwd, role_id, exp_time, flow, in_flow, out_flow, flow_reset_time, num, created_time, updated_time, status)
		VALUES(2, 'geo_forward_user', '3c85cdebade1c51cf64ca9f3c09d182d', 1, 2727251700000, 99999, 0, 0, 1, 99999, ?, ?, 1)
	`, now, now).Error; err != nil {
		t.Fatal(err)
	}
	userToken, err := authtest.Session(r, 2, secret)
	if err != nil {
		t.Fatal(err)
	}
	insertNode := func(name, ip string, override any) int64 {
		t.Helper()
		if err := r.DB().Exec(`
			INSERT INTO node(name, secret, server_ip, server_ip_v4, server_ip_v6, port, interface_name, version, created_time, updated_time, status, tcp_listen_addr, udp_listen_addr, inx, country_override)
			VALUES(?, ?, ?, ?, '', '30000-30010', '', 'v1', ?, ?, 1, '[::]', '[::]', 0, ?)
		`, name, name+"-secret", ip, ip, now, now, override).Error; err != nil {
			t.Fatalf("insert node %s: %v", name, err)
		}
		return mustLastInsertID(t, r, "node-"+name)
	}
	entryNode := insertNode("entry", "203.0.113.10", "US")
	landingNode := insertNode("landing", "198.51.100.49", "SG")
	insertNode("shared-a", "198.51.100.33", "DE")
	insertNode("shared-b", "198.51.100.33", "SG")
	_ = insertNode("other", "203.0.113.20", nil)
	_ = landingNode
	if err := r.DB().Exec(`
		INSERT INTO tunnel(name, traffic_ratio, type, flow, created_time, updated_time, status, in_ip, inx)
		VALUES('geo-tunnel', 1, 1, 1, ?, ?, 1, NULL, 0)
	`, now, now).Error; err != nil {
		t.Fatal(err)
	}
	tunnelID := mustLastInsertID(t, r, "geo-tunnel")
	insertForward := func(userID int64, userName, name, remote string) int64 {
		t.Helper()
		if err := r.DB().Exec(`
			INSERT INTO forward(user_id, user_name, name, tunnel_id, remote_addr, strategy, in_flow, out_flow, created_time, updated_time, status, inx)
			VALUES(?, ?, ?, ?, ?, 'round', 0, 0, ?, ?, 1, 0)
		`, userID, userName, name, tunnelID, remote, now, now).Error; err != nil {
			t.Fatalf("insert forward %s: %v", name, err)
		}
		return mustLastInsertID(t, r, "forward-"+name)
	}
	adminForward := insertForward(1, "admin_user", "admin-flag-rule", "198.51.100.49:443,198.51.100.33:443,203.0.113.20:443,198.51.100.50:4444")
	userForward := insertForward(2, "geo_forward_user", "user-flag-rule", "198.51.100.49:443")
	if err := r.DB().Exec(`INSERT INTO forward_port(forward_id, node_id, port) VALUES(?, ?, ?)`, adminForward, entryNode, 31001).Error; err != nil {
		t.Fatal(err)
	}
	// Explicit bind address differs from the landing node's server IP.
	if err := r.DB().Exec(`INSERT INTO forward_port(forward_id, node_id, port, in_ip) VALUES(?, ?, ?, ?)`, adminForward, landingNode, 4444, "198.51.100.50").Error; err != nil {
		t.Fatal(err)
	}
	if err := r.DB().Exec(`INSERT INTO forward_port(forward_id, node_id, port) VALUES(?, ?, ?)`, userForward, entryNode, 31002).Error; err != nil {
		t.Fatal(err)
	}

	list := func(token string) map[string]map[string]any {
		t.Helper()
		out := geoPost(t, router, token, "/api/v1/forward/list", map[string]any{})
		if out.Code != 0 {
			t.Fatalf("forward/list: %+v", out)
		}
		rows, _ := out.Data.([]any)
		byName := map[string]map[string]any{}
		for _, raw := range rows {
			row := raw.(map[string]any)
			byName[row["name"].(string)] = row
		}
		return byName
	}
	adminRows := list(adminToken)
	adminRule := adminRows["admin-flag-rule"]
	if adminRule == nil {
		t.Fatalf("admin rule missing: %+v", adminRows)
	}
	adminGeo, _ := adminRule["addressGeo"].(map[string]any)
	expectGeo := func(geoMap map[string]any, host, code, source string) {
		t.Helper()
		raw, ok := geoMap[host].(map[string]any)
		if !ok {
			t.Fatalf("missing geo for %s in %+v", host, geoMap)
		}
		if raw["countryCode"] != code || raw["countrySource"] != source {
			t.Fatalf("geo %s = %+v, want code=%q source=%q", host, raw, code, source)
		}
	}
	expectGeo(adminGeo, "203.0.113.10", "US", "manual")
	expectGeo(adminGeo, "198.51.100.49", "SG", "manual")
	expectGeo(adminGeo, "198.51.100.33", "US", "auto")
	expectGeo(adminGeo, "203.0.113.20", "HK", "auto")
	// The explicit bind IP belongs to the landing node and inherits its manual region.
	expectGeo(adminGeo, "198.51.100.50", "SG", "manual")

	userRows := list(userToken)
	if len(userRows) != 1 || userRows["user-flag-rule"] == nil {
		t.Fatalf("normal user should only see own rule: %+v", userRows)
	}
	userGeo, _ := userRows["user-flag-rule"]["addressGeo"].(map[string]any)
	expectGeo(userGeo, "203.0.113.10", "US", "manual")
	// The landing server is outside the ordinary user's authorized node scope,
	// so its manual override must not leak; automatic DB-IP data stays visible.
	expectGeo(userGeo, "198.51.100.49", "DE", "auto")
	if _, leaked := userGeo["203.0.113.20"]; leaked {
		t.Fatalf("normal user received hidden address geo: %+v", userGeo)
	}
	if len(userGeo) != 2 {
		t.Fatalf("normal user geo map contains unexpected addresses: %+v", userGeo)
	}
}
