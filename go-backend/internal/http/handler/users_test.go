package handler

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"
	"time"

	"go-backend/internal/auth"
	"go-backend/internal/authtest"
	"go-backend/internal/http/response"
	"go-backend/internal/store/repo"
)

func setupUsersTestRouter(t *testing.T) (http.Handler, *Handler, *repo.Repository, string) {
	t.Helper()
	dbPath := filepath.Join(t.TempDir(), "users_test.db")
	r, err := repo.Open(dbPath)
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}
	t.Cleanup(func() { _ = r.Close() })
	if err := r.SetUserMustChangePassword(1, false); err != nil {
		t.Fatalf("clear must_change_password: %v", err)
	}
	secret := "users-test-secret"
	h := New(r, secret)
	mux := http.NewServeMux()
	h.Register(mux)
	return legacySessionMiddleware(r, secret, mux), h, r, secret
}

func postJSON(t *testing.T, router http.Handler, token, path string, body interface{}) response.R {
	t.Helper()
	out, _ := postWithSession(t, router, token, path, body)
	return out
}

func postWithSession(t *testing.T, router http.Handler, token, path string, body interface{}) (response.R, string) {
	t.Helper()
	var buf bytes.Buffer
	if body != nil {
		if err := json.NewEncoder(&buf).Encode(body); err != nil {
			t.Fatalf("encode body: %v", err)
		}
	}
	req := httptest.NewRequest(http.MethodPost, path, &buf)
	req.Header.Set("Content-Type", "application/json")
	authtest.Browser(req, token)
	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, req)
	var out response.R
	if err := json.NewDecoder(rec.Body).Decode(&out); err != nil {
		t.Fatalf("decode %s response (status %d): %v", path, rec.Code, err)
	}
	for _, c := range rec.Result().Cookies() {
		if c.Name == auth.BrowserCookie {
			return out, c.Value
		}
	}
	return out, ""
}

func TestMultiUserCRUDAndAccessControl(t *testing.T) {
	router, _, r, secret := setupUsersTestRouter(t)
	adminToken, err := authtest.Session(r, 1, secret)
	if err != nil {
		t.Fatalf("admin token: %v", err)
	}

	// Seed a tunnel.
	now := time.Now().UnixMilli()
	if err := r.DB().Exec(`INSERT INTO tunnel(name,type,status,created_time,updated_time,inx) VALUES ('T1',1,1,?,?,1)`, now, now).Error; err != nil {
		t.Fatalf("seed tunnel: %v", err)
	}
	tunnelID := mustLastInsertID(t, r, "tunnel")

	// Admin creates user alice with tunnel.
	createRes := postJSON(t, router, adminToken, "/api/v1/user/create", map[string]interface{}{
		"user":          "alice",
		"pwd":           "secret123",
		"status":        1,
		"expTime":       0,
		"flow":          10,
		"flowMiB":       0,
		"flowResetTime": 1,
		"num":           2,
		"tunnelIds":     []int64{tunnelID},
	})
	if createRes.Code != 0 {
		t.Fatalf("create user failed: %+v", createRes)
	}

	// Ordinary-user credentials no longer obtain a management session.
	loginRes := postJSON(t, router, "", "/api/v1/user/login", map[string]interface{}{
		"username": "alice",
		"password": "secret123",
	})
	if loginRes.Code == 0 {
		t.Fatalf("ordinary user login succeeded: %+v", loginRes)
	}

	// Admin lists users and deletes alice.
	listRes := postJSON(t, router, adminToken, "/api/v1/user/list", nil)
	if listRes.Code != 0 {
		t.Fatalf("user/list failed: %+v", listRes)
	}
	listItems, _ := listRes.Data.([]interface{})
	if len(listItems) != 1 {
		t.Fatalf("expected 1 non-admin user, got %d", len(listItems))
	}
	aliceID := int64(listItems[0].(map[string]interface{})["id"].(float64))

	if delRes := postJSON(t, router, adminToken, "/api/v1/user/delete", map[string]interface{}{"id": aliceID}); delRes.Code != 0 {
		t.Fatalf("user/delete failed: %+v", delRes)
	}
}

func TestUserLegacyQuotaAndExpiryFieldsAreIgnored(t *testing.T) {
	router, h, r, secret := setupUsersTestRouter(t)
	adminToken, err := authtest.Session(r, 1, secret)
	if err != nil {
		t.Fatal(err)
	}
	now := time.Now().UnixMilli()
	if err := r.DB().Exec(`INSERT INTO tunnel(name,type,status,created_time,updated_time,inx) VALUES ('T1',1,1,?,?,1)`, now, now).Error; err != nil {
		t.Fatalf("seed tunnel: %v", err)
	}
	tunnelID := mustLastInsertID(t, r, "tunnel")

	// Creating a user accepts legacy quota/expiry fields but stores none of them.
	if out := postJSON(t, router, adminToken, "/api/v1/user/create", map[string]interface{}{
		"user": "bob", "pwd": "secret123", "status": 1,
		"expTime": now - 1000, "flow": 0, "flowMiB": 10, "flowResetTime": 1, "num": 1,
		"tunnelIds": []int64{tunnelID},
	}); out.Code != 0 {
		t.Fatalf("create bob: %+v", out)
	}
	bob, err := r.GetUserByUsername("bob")
	if err != nil || bob == nil {
		t.Fatalf("get bob: %v", err)
	}
	if err := r.DB().Exec(`INSERT INTO forward(user_id, user_name, name, tunnel_id, remote_addr, strategy, status, created_time, updated_time, inx) VALUES(?, 'bob', 'F1', ?, '1.1.1.1:80', 'fifo', 1, ?, ?, 1)`, bob.ID, tunnelID, now, now).Error; err != nil {
		t.Fatalf("seed forward: %v", err)
	}
	fwdID := mustLastInsertID(t, r, "forward")

	// Legacy counters no longer cap creation, pause rules, or block resume.
	if err := h.checkForwardCreateAllowed(bob.ID, 1, tunnelID); err != nil {
		t.Fatalf("create should be allowed: %v", err)
	}
	if err := r.DB().Exec("UPDATE user SET in_flow = 11534336, out_flow = 11534336 WHERE id = ?", bob.ID).Error; err != nil {
		t.Fatal(err)
	}
	h.runResetAndExpiryJob(time.Now())
	if status := mustQueryInt(t, r, "SELECT status FROM forward WHERE id = ?", fwdID); status != 1 {
		t.Fatalf("quota/expiry conditions paused forward: status=%d", status)
	}
	if err := h.checkForwardResumeAllowed(bob.ID, 1, tunnelID); err != nil {
		t.Fatalf("resume should be allowed: %v", err)
	}
	// Legacy user/reset endpoint was removed.
	req := httptest.NewRequest(http.MethodPost, "/api/v1/user/reset", bytes.NewReader([]byte(`{"id":1}`)))
	req.Header.Set("Content-Type", "application/json")
	authtest.Browser(req, adminToken)
	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, req)
	if rec.Code != http.StatusNotFound {
		t.Fatalf("removed user/reset endpoint status=%d", rec.Code)
	}
	// user/list does not expose quota/expiry controls.
	listRes := postJSON(t, router, adminToken, "/api/v1/user/list", map[string]interface{}{})
	if listRes.Code != 0 {
		t.Fatalf("user/list failed: %+v", listRes)
	}
	item := listRes.Data.([]interface{})[0].(map[string]interface{})
	for _, removed := range []string{"expTime", "flow", "flowMiB", "flowLimitBytes", "flowResetTime", "num", "overQuota", "expired"} {
		if _, ok := item[removed]; ok {
			t.Fatalf("user/list still exposes %s: %+v", removed, item)
		}
	}
}
