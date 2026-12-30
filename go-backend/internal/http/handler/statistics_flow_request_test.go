package handler

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestFlowStatisticsAllowsEmptyBodyAndRejectsMalformedJSON(t *testing.T) {
	a, _, _ := setupForwardReconciliation(t, nil)
	mux := http.NewServeMux()
	a.h.Register(mux)

	for _, tc := range []struct {
		name        string
		body        string
		wantSuccess bool
	}{
		{name: "empty body defaults to global scope", body: "", wantSuccess: true},
		{name: "malformed JSON is rejected", body: "{", wantSuccess: false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			req := httptest.NewRequest(http.MethodPost, "/api/v1/flow/statistics", bytes.NewBufferString(tc.body))
			res := httptest.NewRecorder()
			mux.ServeHTTP(res, req)

			var envelope struct {
				Code int `json:"code"`
				Data any `json:"data"`
			}
			if err := json.NewDecoder(res.Body).Decode(&envelope); err != nil {
				t.Fatalf("decode response: %v", err)
			}
			if tc.wantSuccess {
				if envelope.Code != 0 {
					t.Fatalf("empty body code = %d, want 0", envelope.Code)
				}
				points, ok := envelope.Data.([]any)
				if !ok || len(points) != 24 {
					t.Fatalf("empty body data = %#v, want 24 global points", envelope.Data)
				}
				return
			}
			if envelope.Code == 0 {
				t.Fatal("malformed JSON unexpectedly used the global scope")
			}
		})
	}
}
