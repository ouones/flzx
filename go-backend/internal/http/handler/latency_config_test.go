package handler

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"go-backend/internal/authtest"
	"go-backend/internal/http/response"
	"go-backend/internal/store/repo"
)

func openConfigAccessRepository(path string) (*repo.Repository, error) {
	return repo.Open(path)
}

func TestLatencyConfigDefaultsValidationAndPersistence(t *testing.T) {
	router, r := setupConfigAccessTestRouter(t)
	adminToken := mustConfigSession(t, r, 1)

	t.Run("defaults are readable by admin and hidden from ordinary users", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodPost, "/api/v1/config/list", bytes.NewBufferString(`{}`))
		req.Header.Set("Content-Type", "application/json")
		authtest.Browser(req, adminToken)
		resp := httptest.NewRecorder()
		router.ServeHTTP(resp, req)

		var out struct {
			Code int               `json:"code"`
			Data map[string]string `json:"data"`
		}
		if err := json.NewDecoder(resp.Body).Decode(&out); err != nil {
			t.Fatalf("decode config list: %v", err)
		}
		if out.Code != 0 {
			t.Fatalf("expected config list code 0, got %d", out.Code)
		}
		if out.Data["latency_auto_enabled"] != "true" {
			t.Fatalf("expected latency_auto_enabled default true, got %q", out.Data["latency_auto_enabled"])
		}
		if out.Data["latency_check_interval_seconds"] != "180" {
			t.Fatalf("expected interval default 180, got %q", out.Data["latency_check_interval_seconds"])
		}

		for name, want := range map[string]string{
			"latency_auto_enabled":           "true",
			"latency_check_interval_seconds": "180",
		} {
			req := httptest.NewRequest(http.MethodPost, "/api/v1/config/get", bytes.NewBufferString(`{"name":"`+name+`"}`))
			req.Header.Set("Content-Type", "application/json")
			authtest.Browser(req, adminToken)
			resp := httptest.NewRecorder()
			router.ServeHTTP(resp, req)
			assertHandlerConfigValue(t, resp, name, want)
		}

		if _, err := r.CreateUser("latency_normal", "hashed", 1, 0, 100, 1, 10, 1, 1); err != nil {
			t.Fatalf("create ordinary user: %v", err)
		}
		user, err := r.GetUserByUsername("latency_normal")
		if err != nil || user == nil {
			t.Fatalf("lookup ordinary user: %v", err)
		}
		userToken := mustConfigSession(t, r, user.ID)
		req = httptest.NewRequest(http.MethodPost, "/api/v1/config/get", bytes.NewBufferString(`{"name":"latency_check_interval_seconds"}`))
		req.Header.Set("Content-Type", "application/json")
		authtest.Browser(req, userToken)
		resp = httptest.NewRecorder()
		router.ServeHTTP(resp, req)
		assertHandlerCodeMsg(t, resp, 401, "未登录或token已过期")
	})

	t.Run("single update validates range and integer format", func(t *testing.T) {
		for _, bad := range []string{"59", "301", "180.5", "abc", "", " 180 ms"} {
			out := postRawJSON(t, router, adminToken, "/api/v1/config/update-single",
				`{"name":"latency_check_interval_seconds","value":"`+bad+`"}`)
			if out.Code == 0 {
				t.Fatalf("expected invalid interval %q to be rejected", bad)
			}
		}
		if auto, interval, err := r.GetLatencySettings(); err != nil || !auto || interval != 180 {
			t.Fatalf("invalid values changed settings: auto=%v interval=%d err=%v", auto, interval, err)
		}

		for _, valid := range []string{"60", "300", "180"} {
			out := postRawJSON(t, router, adminToken, "/api/v1/config/update-single",
				`{"name":"latency_check_interval_seconds","value":"`+valid+`"}`)
			if out.Code != 0 {
				t.Fatalf("expected interval %q to be accepted, got code=%d msg=%q", valid, out.Code, out.Msg)
			}
		}

		for _, bad := range []string{"yes", "1", ""} {
			out := postRawJSON(t, router, adminToken, "/api/v1/config/update-single",
				`{"name":"latency_auto_enabled","value":"`+bad+`"}`)
			if out.Code == 0 {
				t.Fatalf("expected invalid boolean %q to be rejected", bad)
			}
		}
		if out := postRawJSON(t, router, adminToken, "/api/v1/config/update-single",
			`{"name":"latency_auto_enabled","value":" TRUE "}`); out.Code != 0 {
			t.Fatalf("expected trimmed canonical boolean to be accepted, got code=%d msg=%q", out.Code, out.Msg)
		}
		if auto, _, err := r.GetLatencySettings(); err != nil || !auto {
			t.Fatalf("expected canonical true to be stored as enabled: auto=%v err=%v", auto, err)
		}
	})

	t.Run("batch update rejects whole payload when one value is invalid", func(t *testing.T) {
		if out := postRawJSON(t, router, adminToken, "/api/v1/config/update",
			`{"latency_auto_enabled":"false","latency_check_interval_seconds":"301"}`); out.Code == 0 {
			t.Fatal("expected batch with invalid interval to be rejected")
		}
		if auto, interval, err := r.GetLatencySettings(); err != nil || !auto || interval != 180 {
			t.Fatalf("rejected batch partially applied: auto=%v interval=%d err=%v", auto, interval, err)
		}

		if out := postRawJSON(t, router, adminToken, "/api/v1/config/update",
			`{"latency_auto_enabled":"false","latency_check_interval_seconds":"300"}`); out.Code != 0 {
			t.Fatalf("expected valid batch update, got code=%d msg=%q", out.Code, out.Msg)
		}
		if auto, interval, err := r.GetLatencySettings(); err != nil || auto || interval != 300 {
			t.Fatalf("expected saved disabled/300, got auto=%v interval=%d err=%v", auto, interval, err)
		}
	})

	t.Run("saved values survive reopening the database", func(t *testing.T) {
		path := t.TempDir() + "/latency-persist.db"
		first, err := openConfigAccessRepository(path)
		if err != nil {
			t.Fatalf("open repository: %v", err)
		}
		if err := first.UpsertConfigs(map[string]string{
			"latency_auto_enabled":           "false",
			"latency_check_interval_seconds": "300",
		}, 1); err != nil {
			t.Fatalf("save latency config: %v", err)
		}
		if err := first.Close(); err != nil {
			t.Fatalf("close first repository: %v", err)
		}
		second, err := openConfigAccessRepository(path)
		if err != nil {
			t.Fatalf("reopen repository: %v", err)
		}
		defer second.Close()
		if auto, interval, err := second.GetLatencySettings(); err != nil || auto || interval != 300 {
			t.Fatalf("expected persisted disabled/300 after reopen, got auto=%v interval=%d err=%v", auto, interval, err)
		}
	})
}

func TestLatencyConfigInvalidValuesDoNotLeakInternalError(t *testing.T) {
	router, r := setupConfigAccessTestRouter(t)
	adminToken := mustConfigSession(t, r, 1)
	out := postRawJSON(t, router, adminToken, "/api/v1/config/update-single",
		`{"name":"latency_check_interval_seconds","value":"301"}`)
	if out.Code == 0 {
		t.Fatal("expected invalid interval rejection")
	}
	if out.Msg == "" || out.TS == 0 {
		t.Fatalf("expected user-facing envelope, got %+v", out)
	}
	if out.Code != response.ErrDefault("").Code && out.Code != -1 && out.Code != -2 {
		t.Fatalf("unexpected error code: %d", out.Code)
	}
}
