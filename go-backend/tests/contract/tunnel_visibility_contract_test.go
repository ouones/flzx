package contract_test

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"go-backend/internal/authtest"
	"go-backend/internal/http/response"
)

func TestTunnelListVisibleToSingleAdmin(t *testing.T) {
	secret := "contract-jwt-secret"
	router, repo := setupContractRouter(t, secret)
	now := time.Now().UnixMilli()

	insertTunnel := func(name string, status int, inx int64) int64 {
		if err := repo.DB().Exec(`
			INSERT INTO tunnel(name,type,created_time,updated_time,status,in_ip,inx) VALUES (?,?,?,?,?,?,?)`, name, 1, now, now, status, nil, inx).Error; err != nil {
			t.Fatalf("insert tunnel %s: %v", name, err)
		}
		return mustLastInsertID(t, repo, name)
	}
	enabledA := insertTunnel("enabled-A", 1, 1)
	enabledB := insertTunnel("enabled-B", 1, 2)
	insertTunnel("disabled-C", 0, 3)

	adminToken, err := authtest.Session(repo, 1, secret)
	if err != nil {
		t.Fatalf("generate admin token: %v", err)
	}
	req := httptest.NewRequest(http.MethodPost, "/api/v1/tunnel/user/tunnel", nil)
	authtest.Browser(req, adminToken)
	res := httptest.NewRecorder()
	router.ServeHTTP(res, req)
	if res.Code != http.StatusNotFound {
		t.Fatalf("removed tunnel/user/tunnel must return 404, got %d", res.Code)
	}
	req = httptest.NewRequest(http.MethodPost, "/api/v1/tunnel/list", nil)
	authtest.Browser(req, adminToken)
	res = httptest.NewRecorder()
	router.ServeHTTP(res, req)
	var out response.R
	if err := json.NewDecoder(res.Body).Decode(&out); err != nil {
		t.Fatalf("decode response: %v", err)
	}
	if out.Code != 0 {
		t.Fatalf("expected code 0, got %d (%s)", out.Code, out.Msg)
	}
	ids := collectTunnelIDs(t, out.Data)
	if !ids[enabledA] || !ids[enabledB] {
		t.Fatalf("expected all tunnels for admin, got %v", ids)
	}
}

func collectTunnelIDs(t *testing.T, data interface{}) map[int64]bool {
	t.Helper()
	arr, ok := data.([]interface{})
	if !ok {
		t.Fatalf("expected array data, got %T", data)
	}
	ids := make(map[int64]bool, len(arr))
	for _, item := range arr {
		obj, ok := item.(map[string]interface{})
		if !ok {
			t.Fatalf("expected object item, got %T", item)
		}
		idFloat, ok := obj["id"].(float64)
		if !ok {
			t.Fatalf("expected id to be float64, got %T", obj["id"])
		}
		ids[int64(idFloat)] = true
	}
	return ids
}
