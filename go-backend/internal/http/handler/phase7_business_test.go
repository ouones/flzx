package handler

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"go-backend/internal/auth"
	"go-backend/internal/http/middleware"
	"go-backend/internal/kernel"
	"go-backend/internal/store/model"
	"go-backend/internal/store/repo"
)

func callHandlerJSON(t *testing.T, fn http.HandlerFunc, body interface{}, claims *auth.Claims) map[string]interface{} {
	t.Helper()
	var buf bytes.Buffer
	if body != nil {
		if err := json.NewEncoder(&buf).Encode(body); err != nil {
			t.Fatalf("encode request: %v", err)
		}
	}
	req := httptest.NewRequest(http.MethodPost, "/test", &buf)
	req.Header.Set("Content-Type", "application/json")
	if claims != nil {
		ctx := context.WithValue(req.Context(), middleware.ClaimsContextKey, *claims)
		req = req.WithContext(ctx)
	}
	rec := httptest.NewRecorder()
	fn(rec, req)
	var out map[string]interface{}
	if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
		t.Fatalf("decode response (%d): %v body=%s", rec.Code, err, rec.Body.String())
	}
	return out
}

func TestTunnelCreateIgnoresRemovedBillingFields(t *testing.T) {
	r, err := repo.Open(filepath.Join(t.TempDir(), "tunnel-billing-removed.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = r.Close() })
	h := &Handler{repo: r}
	nowMs := time.Now().UnixMilli()
	if err := r.DB().Create(&model.Node{ID: 1, Name: "n1", Secret: "node-sec", ServerIP: "127.0.0.1", Port: "10000-20000", TCPListenAddr: "[::]", UDPListenAddr: "[::]", CreatedTime: nowMs, Status: 1}).Error; err != nil {
		t.Fatal(err)
	}
	for _, body := range []map[string]interface{}{
		{"name": "zero-ratio", "type": 1, "flow": 1, "trafficRatio": 0, "inNodeId": []map[string]interface{}{{"nodeId": 1, "chainType": 1}}},
		{"name": "legacy-values", "type": 1, "flow": 9, "trafficRatio": 100.5, "inNodeId": []map[string]interface{}{{"nodeId": 1, "chainType": 1}}},
	} {
		res := callHandlerJSON(t, h.tunnelCreate, body, &auth.Claims{Sub: "1"})
		if int(res["code"].(float64)) != 0 {
			t.Fatalf("tunnelCreate %v failed: %#v", body, res)
		}
	}
	items, err := r.ListTunnels()
	if err != nil || len(items) != 2 {
		t.Fatalf("list tunnels: %v %d", err, len(items))
	}
	for _, item := range items {
		if _, ok := item["flow"]; ok {
			t.Fatalf("tunnel/list still returns flow: %#v", item)
		}
		if _, ok := item["trafficRatio"]; ok {
			t.Fatalf("tunnel/list still returns trafficRatio: %#v", item)
		}
	}
}

func TestConcurrentForwardCreateAndMigrateWithoutGrantLimits(t *testing.T) {
	a := newCleanupAgent(t)
	h := a.h
	r := h.repo
	nowMs := time.Now().UnixMilli()

	if err := r.DB().Model(&model.Node{}).Where("id = 1").Updates(map[string]interface{}{
		"port":            "10000-20000",
		"tcp_listen_addr": "[::]",
		"udp_listen_addr": "[::]",
	}).Error; err != nil {
		t.Fatal(err)
	}
	if err := r.DB().Create(&model.NodeKernel{
		NodeID: 1, KernelType: kernel.TypeRealm, Version: kernel.RealmVersion, Status: kernelStatusRunning, Enabled: 1,
	}).Error; err != nil {
		t.Fatal(err)
	}
	for _, tid := range []int64{10, 20, 30} {
		if err := r.DB().Create(&model.Tunnel{
			ID: tid, Name: fmt.Sprintf("tun-%d", tid), Type: 1, CreatedTime: nowMs, UpdatedTime: nowMs, Status: 1,
		}).Error; err != nil {
			t.Fatal(err)
		}
		if err := r.DB().Create(&model.ChainTunnel{TunnelID: tid, ChainType: "1", NodeID: 1}).Error; err != nil {
			t.Fatal(err)
		}
	}
	adminClaims := &auth.Claims{Sub: "1"}
	const workers = 4
	startCreate := make(chan struct{})
	createResults := make([]map[string]interface{}, workers)
	var wg sync.WaitGroup
	wg.Add(workers)
	for i := 0; i < workers; i++ {
		i := i
		go func() {
			defer wg.Done()
			<-startCreate
			createResults[i] = callHandlerJSON(t, h.forwardCreate, map[string]interface{}{
				"name":       fmt.Sprintf("concurrent-%d", i),
				"tunnelId":   10,
				"remoteAddr": "1.1.1.1:80",
				"inPort":     11000 + i,
			}, adminClaims)
		}()
	}
	close(startCreate)
	wg.Wait()
	for _, res := range createResults {
		if int(res["code"].(float64)) != 0 {
			t.Fatalf("concurrent create failed without grant limit: %#v", res)
		}
	}
	if got := mustHandlerCount(t, h, "SELECT COUNT(*) FROM forward WHERE tunnel_id = 10"); got != workers {
		t.Fatalf("expected %d forwards in tunnel 10, got %d", workers, got)
	}

	for idx, fid := range []int64{301, 302} {
		if err := r.DB().Create(&model.Forward{
			ID: fid, Name: fmt.Sprintf("mig-%d", idx), TunnelID: 30, RemoteAddr: "1.1.1.1:80", Strategy: "round", CreatedTime: nowMs, UpdatedTime: nowMs, Status: 1,
		}).Error; err != nil {
			t.Fatal(err)
		}
		if err := r.DB().Create(&model.ForwardPort{ForwardID: fid, NodeID: 1, Port: 12000 + idx}).Error; err != nil {
			t.Fatal(err)
		}
	}
	startMigrate := make(chan struct{})
	migrateResults := make([]map[string]interface{}, 2)
	wg.Add(2)
	for i, fid := range []int64{301, 302} {
		i, fid := i, fid
		go func() {
			defer wg.Done()
			<-startMigrate
			migrateResults[i] = callHandlerJSON(t, h.forwardUpdate, map[string]interface{}{
				"id":         fid,
				"name":       fmt.Sprintf("mig-%d", i),
				"tunnelId":   20,
				"remoteAddr": "1.1.1.1:80",
				"inPort":     13000 + i,
			}, adminClaims)
		}()
	}
	close(startMigrate)
	wg.Wait()
	for _, res := range migrateResults {
		if int(res["code"].(float64)) != 0 {
			t.Fatalf("concurrent migration failed without grant limit: %#v", res)
		}
	}
	if got := mustHandlerCount(t, h, "SELECT COUNT(*) FROM forward WHERE tunnel_id = 20"); got != 2 {
		t.Fatalf("expected 2 forwards in tunnel 20 after migration, got %d", got)
	}
}
