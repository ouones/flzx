package handler

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"go-backend/internal/http/response"
	"go-backend/internal/store/repo"
)

func TestIDHandlersRejectNonPostBeforeDecoding(t *testing.T) {
	mux := http.NewServeMux()
	(&Handler{}).Register(mux)
	for _, path := range []string{
		"user/delete", "tunnel/get", "tunnel/delete", "tunnel/delete-preview",
		"tunnel/diagnose", "tunnel/diagnose/stream", "forward/diagnose", "forward/diagnose/stream",
	} {
		const ids = `{"id":1,"forwardId":1,"tunnelId":1}`
		for _, tc := range []struct{ method, payload string }{
			{http.MethodGet, ""}, {http.MethodGet, ids}, {http.MethodPut, ids},
			{http.MethodPatch, ids}, {http.MethodDelete, ids},
		} {
			body := strings.NewReader(tc.payload)
			req := httptest.NewRequest(tc.method, "/api/v1/"+path, body)
			rec := httptest.NewRecorder()
			mux.ServeHTTP(rec, req)
			var out response.R
			if err := json.NewDecoder(rec.Body).Decode(&out); err != nil || out.Code != -1 || out.Msg != "请求失败" || body.Len() != len(tc.payload) {
				t.Errorf("%s %s: unexpected response %+v, unread bytes=%d, err=%v", tc.method, path, out, body.Len(), err)
			}
		}
	}
}

func TestValidateForwardPortAvailabilityRejectsOtherForwardOccupancy(t *testing.T) {
	rawRepo, err := repo.Open(":memory:")
	if err != nil {
		t.Fatalf("open repo: %v", err)
	}
	defer func() { _ = rawRepo.Close() }()
	h := &Handler{repo: rawRepo}
	if err := rawRepo.DB().Exec(`INSERT INTO forward_port(forward_id, node_id, port) VALUES(1, 9, 2000)`).Error; err != nil {
		t.Fatalf("insert forward port: %v", err)
	}

	err = h.validateForwardPortAvailability(&nodeRecord{ID: 9, Name: "test-node"}, 2000, 2)
	if err == nil {
		t.Fatalf("expected occupancy error")
	}
	if err.Error() != "服务器 test-node 端口 2000 已被其他转发占用" {
		t.Fatalf("unexpected error: %v", err)
	}

	err = h.validateForwardPortAvailability(&nodeRecord{ID: 9, Name: "test-node"}, 2000, 1)
	if err != nil {
		t.Fatalf("same forward should be allowed, got %v", err)
	}
}

func TestProcessServerAddress_StripsURLSchemeAndPath(t *testing.T) {
	tests := []struct {
		name string
		in   string
		want string
	}{
		{
			name: "https with path",
			in:   "https://panel.example.com:8443/api/v1",
			want: "panel.example.com:8443",
		},
		{
			name: "wss with query",
			in:   "wss://panel.example.com:443/system-info?x=1",
			want: "panel.example.com:443",
		},
		{
			name: "http without port",
			in:   "http://panel.example.com",
			want: "panel.example.com",
		},
		{
			name: "manual host with trailing path",
			in:   "panel.example.com:8080/path",
			want: "panel.example.com:8080",
		},
	}

	for _, tt := range tests {
		if got := processServerAddress(tt.in); got != tt.want {
			t.Fatalf("%s: expected %q, got %q", tt.name, tt.want, got)
		}
	}
}

func TestProcessServerAddress_NormalizesIPv6(t *testing.T) {
	tests := []struct {
		name string
		in   string
		want string
	}{
		{
			name: "ipv6 host only",
			in:   "2001:db8::1",
			want: "[2001:db8::1]",
		},
		{
			name: "ipv6 host and port",
			in:   "https://[2001:db8::1]:8443/path",
			want: "[2001:db8::1]:8443",
		},
		{
			name: "already bracketed",
			in:   "[2001:db8::2]:9000",
			want: "[2001:db8::2]:9000",
		},
	}

	for _, tt := range tests {
		if got := processServerAddress(tt.in); got != tt.want {
			t.Fatalf("%s: expected %q, got %q", tt.name, tt.want, got)
		}
	}
}
