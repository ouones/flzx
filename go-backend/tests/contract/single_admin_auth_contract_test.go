package contract_test

import (
	"net/http"
	"path/filepath"
	"testing"
	"time"

	"go-backend/internal/auth"
	httpserver "go-backend/internal/http"
	"go-backend/internal/http/handler"
	"go-backend/internal/http/middleware"
	"go-backend/internal/store/repo"
)

// seedOrdinaryUser inserts a row outside the single administrator ID to prove
// no ordinary account can obtain a management session.
func seedOrdinaryUser(t *testing.T, r *repo.Repository, id int64, username, password string) {
	t.Helper()
	seedBcryptUserWithStatus(t, r, id, username, password, 1)
}

func loginWith(t *testing.T, router http.Handler, username, password string) *browserClient {
	t.Helper()
	c := &browserClient{t: t, router: router}
	c.post("user/login", map[string]string{"username": username, "password": password}, 0)
	return c
}

func TestSingleAdminLoginAndSessionContract(t *testing.T) {
	const secret = "contract-single-admin"
	router, r := setupContractRouter(t, secret)
	seedBcryptUserWithStatus(t, r, 1, "single-admin", browserPassword, 1)
	seedOrdinaryUser(t, r, 9202, "ordinary-user", browserPassword)

	// Wrong credentials never create a session.
	wrong := browserClient{t: t, router: router}
	wrong.post("user/login", map[string]string{"username": "single-admin", "password": "wrong-password"}, -1)
	if wrong.cookie != nil {
		t.Fatal("wrong password created a session cookie")
	}

	// Ordinary-user credentials are rejected even with the correct password.
	ordinary := browserClient{t: t, router: router}
	ordinary.post("user/login", map[string]string{"username": "ordinary-user", "password": browserPassword}, -1)
	if ordinary.cookie != nil {
		t.Fatal("ordinary user login created a session cookie")
	}

	// A pre-existing session bound to a non-admin account ID is rejected.
	ordinaryValue := auth.OpaqueID()
	if err := r.DB().Exec(`INSERT INTO browser_session(hash, device_id, user_id, version, agent, created_at_ms, active_at_ms, expires_at_ms) VALUES(?,?,?,?,?,?,?,?)`,
		auth.SessionDigest(ordinaryValue, secret), auth.OpaqueID(), 9202, 0, "test", 1, time.Now().UnixMilli(), time.Now().Add(time.Hour).UnixMilli()).Error; err != nil {
		t.Fatalf("seed ordinary session fixture: %v", err)
	}
	ordinarySession := ordinaryValue
	stale := browserClient{t: t, router: router, cookie: &http.Cookie{Name: auth.BrowserCookie, Value: ordinarySession}}
	for _, path := range []string{"node/list", "tunnel/list", "forward/list", "flow/statistics", "network/snapshot", "session/current", "config/update"} {
		stale.post(path, map[string]any{}, 401)
	}

	// Unauthenticated requests cannot access protected management APIs.
	anonymous := browserClient{t: t, router: router}
	for _, path := range []string{"node/list", "tunnel/list", "forward/list", "flow/statistics"} {
		anonymous.post(path, map[string]any{}, 401)
	}

	// The unique administrator logs in and reaches overview, server, tunnel and forward APIs.
	admin := loginWith(t, router, "single-admin", browserPassword)
	if admin.cookie == nil {
		t.Fatal("admin login did not issue a session cookie")
	}
	for _, path := range []string{"flow/statistics", "node/list", "tunnel/list", "forward/list", "network/snapshot", "session/current"} {
		admin.post(path, map[string]any{}, 0)
	}

	// Logging out invalidates the old cookie.
	oldCookie := *admin.cookie
	admin.post("session/logout", map[string]any{}, 0)
	loggedOut := browserClient{t: t, router: router, cookie: &oldCookie}
	loggedOut.post("node/list", map[string]any{}, 401)
	loggedOut.post("session/current", map[string]any{}, 401)

	// Changing credentials invalidates existing sessions and old credentials; re-login works.
	first := loginWith(t, router, "single-admin", browserPassword)
	second := loginWith(t, router, "single-admin", browserPassword)
	first.post("user/updatePassword", map[string]string{
		"newUsername": "panel-owner", "currentPassword": browserPassword,
		"newPassword": "new-owner-pass", "confirmPassword": "new-owner-pass",
	}, 0)
	second.post("node/list", map[string]any{}, 401)
	second.post("session/current", map[string]any{}, 401)
	oldCreds := browserClient{t: t, router: router}
	oldCreds.post("user/login", map[string]string{"username": "single-admin", "password": browserPassword}, -1)
	relogin := loginWith(t, router, "panel-owner", "new-owner-pass")
	if relogin.cookie == nil {
		t.Fatal("re-login with new credentials failed")
	}
	relogin.post("node/list", map[string]any{}, 0)
}

func TestFreshAdminSetupAndRestartContract(t *testing.T) {
	const secret = "contract-fresh-admin"
	dbPath := filepath.Join(t.TempDir(), "fresh.db")
	open := func() (http.Handler, *repo.Repository) {
		r, err := repo.Open(dbPath)
		if err != nil {
			t.Fatalf("open repo: %v", err)
		}
		h := handler.New(r, secret)
		return httpserver.NewRouter(h, secret, middleware.OriginPolicy{}), r
	}
	router, r := open()
	initialUser, initialPassword, ok := r.InitialAdminCredentials()
	if !ok || initialPassword == "" {
		t.Fatal("fresh environment did not seed initial administrator credentials")
	}

	login := &browserClient{t: t, router: router}
	info := login.post("user/login", map[string]string{"username": initialUser, "password": initialPassword}, 0).(map[string]any)
	if info["requirePasswordChange"] != true || login.cookie == nil {
		t.Fatalf("expected first login to require credential change: %+v", info)
	}
	login.post("node/list", map[string]any{}, 403)

	oldCookie := *login.cookie
	login.post("user/updatePassword", map[string]string{
		"newUsername": "owner-next", "currentPassword": initialPassword,
		"newPassword": "owner-next-pass", "confirmPassword": "owner-next-pass",
	}, 0)
	oldSession := browserClient{t: t, router: router, cookie: &oldCookie}
	oldSession.post("node/list", map[string]any{}, 401)

	if err := r.Close(); err != nil {
		t.Fatalf("close before restart: %v", err)
	}
	restartedRouter, restarted := open()
	defer restarted.Close()

	oldCreds := browserClient{t: t, router: restartedRouter}
	oldCreds.post("user/login", map[string]string{"username": initialUser, "password": initialPassword}, -1)
	newCreds := loginWith(t, restartedRouter, "owner-next", "owner-next-pass")
	newCreds.post("node/list", map[string]any{}, 0)
	newCreds.post("forward/list", map[string]any{}, 0)
}
