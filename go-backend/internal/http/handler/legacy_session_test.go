package handler

import (
	"context"
	"net/http"
	"strconv"
	"strings"
	"testing"
	"time"

	"go-backend/internal/auth"
	"go-backend/internal/http/middleware"
	"go-backend/internal/store/repo"
)

// legacySessionMiddleware admits sessions for any role in handler unit tests.
// Production middleware only admits the administrator; tests that still cover
// legacy per-user quota/ownership behavior use this helper until #40 removes it.
func legacySessionMiddleware(r *repo.Repository, secret string, next http.Handler) http.Handler {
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
			if row.MustChangePassword != 0 {
				switch req.URL.Path {
				case "/api/v1/user/updatePassword", "/api/v1/session/current", "/api/v1/session/logout", "/api/v1/session/activity":
				default:
					writeJSONFileForbidden(w)
					return
				}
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

func writeJSONFileForbidden(w http.ResponseWriter) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write([]byte(`{"code":403,"msg":"请先修改默认用户名和密码","ts":1}`))
}

func legacyRouterFor(h *Handler, secret string) http.Handler {
	mux := http.NewServeMux()
	h.Register(mux)
	return legacySessionMiddleware(h.repo, secret, mux)
}

func productionRouterFor(h *Handler, secret string) http.Handler {
	mux := http.NewServeMux()
	h.Register(mux)
	return middleware.BrowserSession(middleware.AuthOptions{BrowserClaims: h.BrowserClaims, SessionSecret: secret, GetUserAuthState: h.GetUserAuthState})(mux)
}

func setupUsersLegacyTestRouter(t *testing.T) (http.Handler, *Handler, *repo.Repository, string) {
	t.Helper()
	_, h, r, secret := setupUsersTestRouter(t)
	return legacyRouterFor(h, secret), h, r, secret
}
