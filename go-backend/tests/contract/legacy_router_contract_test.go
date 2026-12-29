package contract_test

import (
	"context"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"go-backend/internal/auth"
	httpserver "go-backend/internal/http"
	"go-backend/internal/http/handler"
	"go-backend/internal/http/middleware"
	"go-backend/internal/store/repo"
)

// legacyContractMiddleware admits browser sessions for any role in legacy
// multi-user behavioral contracts. The production router only admits the
// administrator; these tests stay here until #40 removes ordinary-user features.
func legacyContractMiddleware(r *repo.Repository, secret string, next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		if !strings.HasPrefix(req.URL.Path, "/api/") {
			next.ServeHTTP(w, req)
			return
		}
		hash := auth.CookieDigest(req, secret)
		if hash == "" {
			next.ServeHTTP(w, req)
			return
		}
		var row struct {
			UserID             int64
			RoleID             int
			Version            int64
			ExpiresAtMs        int64
			Name               string
			MustChangePassword int
		}
		err := r.DB().Raw(`
			SELECT s.user_id, s.role_id, s.version, s.expires_at_ms, u.user AS name, u.must_change_password
			FROM browser_session AS s
			JOIN user AS u ON s.user_id = u.id AND s.version = u.password_changed_at AND s.role_id = u.role_id
			WHERE s.hash = ? AND u.status = 1 AND s.expires_at_ms > ?
			  AND (s.role_id <> 0 OR s.active_at_ms > ?)
		`, hash, time.Now().UnixMilli(), time.Now().Add(-auth.AdminIdle).UnixMilli()).Scan(&row).Error
		if err == nil && row.UserID > 0 {
			if row.MustChangePassword != 0 && req.URL.Path != "/api/v1/user/updatePassword" && req.URL.Path != "/api/v1/session/current" && req.URL.Path != "/api/v1/session/logout" && req.URL.Path != "/api/v1/session/activity" {
				respondContractJSON(w, 403, "请先修改默认用户名和密码")
				return
			}
			if row.RoleID != 0 && !legacyAllowsNonAdmin(req.URL.Path) {
				respondContractJSON(w, 403, "权限不足")
				return
			}
			version := row.Version
			claims := auth.Claims{
				SessionHash:       hash,
				Sub:               strconv.FormatInt(row.UserID, 10),
				Exp:               row.ExpiresAtMs / 1000,
				User:              row.Name,
				RoleID:            row.RoleID,
				CredentialVersion: &version,
			}
			req = req.WithContext(context.WithValue(req.Context(), middleware.ClaimsContextKey, claims))
		}
		next.ServeHTTP(w, req)
	})
}

func respondContractJSON(w http.ResponseWriter, code int, msg string) {
	w.Header().Set("Content-Type", "application/json")
	_, _ = w.Write([]byte(`{"code":` + strconv.Itoa(code) + `,"msg":"` + msg + `","ts":1}`))
}

func legacyAllowsNonAdmin(path string) bool {
	switch path {
	case "/api/v1/totp/status", "/api/v1/totp/begin", "/api/v1/totp/confirm", "/api/v1/totp/cancel", "/api/v1/totp/disable",
		"/api/v1/session/current", "/api/v1/session/list", "/api/v1/session/activity", "/api/v1/session/revoke", "/api/v1/session/logout", "/api/v1/session/logout-all",
		"/api/v1/config/get",
		"/api/v1/user/updatePassword",
		"/api/v1/user/package",
		"/api/v1/tunnel/user/tunnel",
		"/api/v1/forward/list",
		"/api/v1/forward/create",
		"/api/v1/forward/update",
		"/api/v1/forward/delete",
		"/api/v1/forward/force-delete",
		"/api/v1/forward/pause",
		"/api/v1/forward/resume",
		"/api/v1/forward/diagnose",
		"/api/v1/forward/diagnose/stream",
		"/api/v1/forward/update-order",
		"/api/v1/forward/batch-delete",
		"/api/v1/forward/batch-pause",
		"/api/v1/forward/batch-resume",
		"/api/v1/forward/batch-redeploy",
		"/api/v1/forward/batch-change-tunnel",
		"/api/v1/network/snapshot",
		"/api/v1/network/refresh",
		"/api/v1/network/port-link/candidates",
		"/api/v1/network/port-link/create",
		"/api/v1/network/port-link/delete",
		"/api/v1/forward/target-label/set":
		return true
	default:
		return false
	}
}

func legacyContractRouterFor(r *repo.Repository, secret string) http.Handler {
	h := handler.New(r, secret)
	mux := http.NewServeMux()
	h.Register(mux)
	origins := middleware.OriginPolicy{}
	mux.Handle("/system-info", h.WebSocketHandler(origins.Allows))
	return legacyContractMiddleware(r, secret, origins.CORS(mux))
}

func legacyContractRouter(t *testing.T, r *repo.Repository, secret string) http.Handler {
	t.Helper()
	return legacyContractRouterFor(r, secret)
}

func setupLegacyContractRouter(t *testing.T, jwtSecret string) (http.Handler, *repo.Repository) {
	t.Helper()
	dbPath := filepath.Join(t.TempDir(), "contract.db")
	r, err := repo.Open(dbPath)
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}
	t.Cleanup(func() {
		_ = r.Close()
	})
	if err := r.SetUserMustChangePassword(1, false); err != nil {
		t.Fatalf("clear must_change_password: %v", err)
	}
	return legacyContractRouter(t, r, jwtSecret), r
}

func legacyNewRouter(r *repo.Repository, secret string) http.Handler {
	return legacyContractRouterFor(r, secret)
}

var _ = httptest.NewRecorder
var _ = httpserver.NewRouter
