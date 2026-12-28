package handler

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gorilla/websocket"

	"go-backend/internal/security"
	"go-backend/internal/store/model"
	"go-backend/internal/ws"
)

func seedRollbackPortLinks(t *testing.T, a *cleanupAgent) ([]int64, func()) {
	t.Helper()
	r := a.h.repo
	db := r.DB()
	for _, row := range []any{
		&model.Forward{ID: 32, UserID: 2, UserName: "review", Name: "downstream", TunnelID: 10, RemoteAddr: "192.0.2.50:443", Strategy: "round", Status: 1},
		&model.ForwardPort{ForwardID: 32, NodeID: 1, Port: 30002},
	} {
		if err := db.Create(row).Error; err != nil {
			t.Fatal(err)
		}
	}
	makeLink := func(upstreamID int64, index int, host string, port int, downstreamID, nodeID int64, downstreamPort int) int64 {
		link := &model.ForwardPortLink{
			UpstreamForwardID:   upstreamID,
			UpstreamTargetIndex: index,
			UpstreamHost:        host,
			UpstreamPort:        port,
			DownstreamForwardID: downstreamID,
			DownstreamNodeID:    nodeID,
			DownstreamPort:      downstreamPort,
			CreatedBy:           1,
			CreatedTime:         100,
		}
		if err := r.CreateForwardPortLink(link); err != nil {
			t.Fatalf("create marker: %v", err)
		}
		return link.ID
	}
	ids := []int64{
		makeLink(31, 0, "192.0.2.1", 80, 32, 1, 30002),
		makeLink(32, 0, "192.0.2.50", 443, 31, 1, 30001),
	}
	return ids, func() {
		rows, err := r.ListNetworkForwardPortLinks(nil)
		if err != nil {
			t.Fatal(err)
		}
		if len(rows) != len(ids) {
			t.Fatalf("expected %d restored markers, got %+v", len(ids), rows)
		}
		for i, id := range ids {
			if rows[i].ID != id {
				t.Fatalf("marker order/id changed: want %v, got %+v", ids, rows)
			}
		}
		snap, err := a.h.buildNetworkSnapshot(1, 0, nil)
		if err != nil {
			t.Fatal(err)
		}
		manual := 0
		for _, link := range snap.Links {
			if link.Source == "manual" {
				manual++
			}
		}
		if manual != len(ids) {
			t.Fatalf("expected %d manual snapshot links, got %d", len(ids), manual)
		}
	}
}

func TestForwardUpdateDeployFailureRestoresPortLinkMarkers(t *testing.T) {
	t.Run("target change rollback", func(t *testing.T) {
		var failApply atomic.Bool
		a, router, token := setupForwardReconciliation(t, func(cmd cleanupAgentCommand) ws.CommandResult {
			if failApply.Load() && cmd.Type == "KernelApply" {
				return ws.CommandResult{Message: "rejected"}
			}
			return ws.CommandResult{Success: true}
		})
		_, check := seedRollbackPortLinks(t, a)
		check()
		failApply.Store(true)
		res := postJSON(t, router, token, "/api/v1/forward/update", map[string]any{
			"id":         31,
			"remoteAddr": "192.0.2.9:80",
		})
		if res.Code == 0 {
			t.Fatalf("expected deploy failure, got %+v", res)
		}
		f, err := a.h.getForwardRecord(31)
		if err != nil || f.RemoteAddr != "192.0.2.1:80" {
			t.Fatalf("forward target not rolled back: %+v err=%v", f, err)
		}
		check()
	})

	t.Run("downstream port change rollback", func(t *testing.T) {
		var failApply atomic.Bool
		a, router, token := setupForwardReconciliation(t, func(cmd cleanupAgentCommand) ws.CommandResult {
			if failApply.Load() && cmd.Type == "KernelApply" {
				return ws.CommandResult{Message: "rejected"}
			}
			return ws.CommandResult{Success: true}
		})
		_, check := seedRollbackPortLinks(t, a)
		check()
		failApply.Store(true)
		res := postJSON(t, router, token, "/api/v1/forward/update", map[string]any{
			"id":     31,
			"inPort": 30005,
		})
		if res.Code == 0 {
			t.Fatalf("expected deploy failure, got %+v", res)
		}
		ports, err := a.h.listForwardPorts(31)
		if err != nil || len(ports) != 1 || ports[0].Port != 30001 {
			t.Fatalf("forward port not rolled back: %+v err=%v", ports, err)
		}
		check()
	})
}

func TestTunnelUpdateDeployFailureRestoresPortLinkMarkers(t *testing.T) {
	a, router, token := setupForwardReconciliation(t, nil)
	r := a.h.repo
	const node2Secret = "port-link-reject-node"
	if err := r.DB().Create(&model.Node{ID: 2, Name: "node-2", Secret: node2Secret, ServerIP: "192.0.2.2", Port: "30000-30010", Status: 1}).Error; err != nil {
		t.Fatal(err)
	}
	if _, err := a.h.ensureRealmKernel(2, true); err != nil {
		t.Fatal(err)
	}
	_, check := seedRollbackPortLinks(t, a)
	check()

	ts := httptest.NewServer(a.h.wsServer)
	defer ts.Close()
	conn, _, err := websocket.DefaultDialer.Dial("ws"+strings.TrimPrefix(ts.URL, "http")+"?type=1", http.Header{"X-Node-Secret": {node2Secret}})
	if err != nil {
		t.Fatalf("dial node 2: %v", err)
	}
	defer conn.Close()
	crypto, err := security.NewAESCrypto(node2Secret)
	if err != nil {
		t.Fatal(err)
	}
	go func() {
		for {
			_, payload, err := conn.ReadMessage()
			if err != nil {
				return
			}
			var env struct {
				Encrypted bool   `json:"encrypted"`
				Data      string `json:"data"`
			}
			if json.Unmarshal(payload, &env) == nil && env.Encrypted {
				payload, _ = crypto.Decrypt(env.Data)
			}
			var cmd cleanupAgentCommand
			if json.Unmarshal(payload, &cmd) != nil {
				return
			}
			_ = writeEncryptedNodeJSON(conn, crypto, map[string]any{
				"type":      cmd.Type + "Response",
				"requestId": cmd.RequestID,
				"success":   false,
				"message":   "simulated node 2 failure",
			})
		}
	}()
	deadline := time.Now().Add(2 * time.Second)
	for !a.h.wsServer.IsNodeOnline(2) && time.Now().Before(deadline) {
		time.Sleep(10 * time.Millisecond)
	}
	if !a.h.wsServer.IsNodeOnline(2) {
		t.Fatal("node 2 did not connect")
	}

	res := postJSON(t, router, token, "/api/v1/tunnel/update", map[string]any{
		"id":           10,
		"name":         "renamed-should-rollback",
		"type":         1,
		"flow":         1,
		"trafficRatio": 1,
		"status":       1,
		"inNodeId":     []map[string]any{{"nodeId": 2, "strategy": "round"}},
	})
	if res.Code == 0 {
		t.Fatalf("expected tunnel update failure, got %+v", res)
	}
	for _, fid := range []int64{31, 32} {
		ports, err := a.h.listForwardPorts(fid)
		if err != nil || len(ports) != 1 || ports[0].NodeID != 1 {
			t.Fatalf("forward %d ports not rolled back: %+v err=%v", fid, ports, err)
		}
	}
	check()
}
