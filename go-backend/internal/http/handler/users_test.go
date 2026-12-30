package handler

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"

	"go-backend/internal/auth"
	"go-backend/internal/authtest"
	"go-backend/internal/http/middleware"
	"go-backend/internal/http/response"
	"go-backend/internal/store/model"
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
	return middleware.BrowserSession(middleware.AuthOptions{BrowserClaims: h.BrowserClaims, SessionSecret: secret, GetUserAuthState: h.GetUserAuthState})(mux), h, r, secret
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

func TestUserManagementRoutesRemovedAndAdminWorks(t *testing.T) {
	router, _, r, secret := setupUsersTestRouter(t)
	adminToken, err := authtest.Session(r, 1, secret)
	if err != nil {
		t.Fatalf("admin token: %v", err)
	}
	for _, path := range []string{
		"/api/v1/user/list", "/api/v1/user/create", "/api/v1/user/update", "/api/v1/user/delete",
		"/api/v1/user/reset", "/api/v1/user/package",
		"/api/v1/tunnel/user/tunnel", "/api/v1/tunnel/user/assign", "/api/v1/tunnel/user/list",
		"/api/v1/tunnel/user/update", "/api/v1/tunnel/user/remove",
	} {
		req := httptest.NewRequest(http.MethodPost, path, bytes.NewReader([]byte(`{}`)))
		authtest.Browser(req, adminToken)
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, req)
		if rec.Code != http.StatusNotFound {
			t.Errorf("%s: expected 404 after route removal, got %d", path, rec.Code)
		}
	}
	// Only the seeded administrator exists; no ordinary account can be created.
	var users int64
	if err := r.DB().Model(&model.User{}).Count(&users).Error; err != nil || users != 1 {
		t.Fatalf("expected single admin user, got %d err=%v", users, err)
	}
	if res := postJSON(t, router, adminToken, "/api/v1/node/list", map[string]interface{}{}); res.Code != 0 {
		t.Fatalf("admin node/list failed: %+v", res)
	}
}
