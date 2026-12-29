package contract_test

import (
	"net/http"
	"path/filepath"
	"testing"

	httpserver "go-backend/internal/http"
	"go-backend/internal/http/handler"
	"go-backend/internal/http/middleware"
	"go-backend/internal/store/repo"
)

// Admin-only contract test routers (single administrator, no roles or grants).
func adminContractRouter(r *repo.Repository, secret string) http.Handler {
	return httpserver.NewRouter(handler.New(r, secret), secret, middleware.OriginPolicy{})
}

func setupAdminContractRouter(t *testing.T, jwtSecret string) (http.Handler, *repo.Repository) {
	t.Helper()
	r, err := repo.Open(filepath.Join(t.TempDir(), "contract.db"))
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}
	t.Cleanup(func() { _ = r.Close() })
	if err := r.SetUserMustChangePassword(1, false); err != nil {
		t.Fatalf("clear must_change_password: %v", err)
	}
	return adminContractRouter(r, jwtSecret), r
}
