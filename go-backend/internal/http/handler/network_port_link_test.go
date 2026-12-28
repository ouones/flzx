package handler

import (
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gorilla/websocket"

	"go-backend/internal/authtest"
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
		&model.Forward{ID: 33, UserID: 2, UserName: "review", Name: "entry", TunnelID: 10, RemoteAddr: "198.51.100.55:444", Strategy: "round", Status: 1},
		&model.ForwardPort{ForwardID: 33, NodeID: 1, Port: 30003},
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
		makeLink(33, 0, "198.51.100.55", 444, 31, 1, 30001),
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
	for _, fid := range []int64{31, 32, 33} {
		ports, err := a.h.listForwardPorts(fid)
		if err != nil || len(ports) != 1 || ports[0].NodeID != 1 {
			t.Fatalf("forward %d ports not rolled back: %+v err=%v", fid, ports, err)
		}
	}
	check()
}

func TestNetworkPortLinkConcurrentCreatesCannotCloseCycle(t *testing.T) {
	prev := DisableSafeRemoteAddrCheckForTesting
	DisableSafeRemoteAddrCheckForTesting = true
	t.Cleanup(func() { DisableSafeRemoteAddrCheckForTesting = prev })

	router, h, r, secret := setupUsersTestRouter(t)
	h.wsServer = nil
	now := time.Now().UnixMilli()
	if err := r.DB().Exec(`
		INSERT INTO user(id, user, pwd, role_id, exp_time, flow, in_flow, out_flow, flow_reset_time, num, created_time, updated_time, status)
		VALUES(2, 'alice', 'unused', 1, 2727251700000, 99999, 0, 0, 1, 99999, ?, ?, 1)
	`, now, now).Error; err != nil {
		t.Fatal(err)
	}
	if err := r.SetUserMustChangePassword(1, false); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"node-a", "node-b"} {
		if err := r.DB().Exec(`
			INSERT INTO node(name, secret, server_ip, server_ip_v4, server_ip_v6, port, interface_name, version, created_time, updated_time, status, tcp_listen_addr, udp_listen_addr, inx)
			VALUES(?, ?, ?, '', '', '30000-39999', '', 'v1', ?, ?, 1, '[::]', '[::]', 0)
		`, name, name+"-secret", map[string]string{"node-a": "192.0.2.10", "node-b": "192.0.2.11"}[name], now, now).Error; err != nil {
			t.Fatal(err)
		}
	}
	var nodeA, nodeB int64
	if err := r.DB().Raw(`SELECT id FROM node WHERE name = 'node-a'`).Scan(&nodeA).Error; err != nil {
		t.Fatal(err)
	}
	if err := r.DB().Raw(`SELECT id FROM node WHERE name = 'node-b'`).Scan(&nodeB).Error; err != nil {
		t.Fatal(err)
	}
	if err := r.DB().Exec(`
		INSERT INTO tunnel(name, traffic_ratio, type, flow, created_time, updated_time, status, in_ip, inx)
		VALUES('tunnel-a', 1.0, 1, 99999, ?, ?, 1, NULL, 0)
	`, now, now).Error; err != nil {
		t.Fatal(err)
	}
	var tunnelA int64
	if err := r.DB().Raw(`SELECT id FROM tunnel WHERE name = 'tunnel-a'`).Scan(&tunnelA).Error; err != nil {
		t.Fatal(err)
	}
	if err := r.DB().Exec(`INSERT INTO chain_tunnel(tunnel_id, chain_type, node_id, port, strategy, inx, protocol) VALUES(?, '1', ?, NULL, 'round', 1, '')`, tunnelA, nodeA).Error; err != nil {
		t.Fatal(err)
	}
	if err := r.DB().Exec(`
		INSERT INTO tunnel(name, traffic_ratio, type, flow, created_time, updated_time, status, in_ip, inx)
		VALUES('tunnel-b', 1.0, 1, 99999, ?, ?, 1, NULL, 0)
	`, now, now).Error; err != nil {
		t.Fatal(err)
	}
	var tunnelB int64
	if err := r.DB().Raw(`SELECT id FROM tunnel WHERE name = 'tunnel-b'`).Scan(&tunnelB).Error; err != nil {
		t.Fatal(err)
	}
	if err := r.DB().Exec(`INSERT INTO chain_tunnel(tunnel_id, chain_type, node_id, port, strategy, inx, protocol) VALUES(?, '1', ?, NULL, 'round', 1, '')`, tunnelB, nodeB).Error; err != nil {
		t.Fatal(err)
	}
	insertForward := func(name string, tunnelID int64, remote string) int64 {
		if err := r.DB().Exec(`
			INSERT INTO forward(user_id, user_name, name, tunnel_id, remote_addr, strategy, in_flow, out_flow, created_time, updated_time, status, inx)
			VALUES(2, 'alice', ?, ?, ?, 'round', 0, 0, ?, ?, 1, 0)
		`, name, tunnelID, remote, now, now).Error; err != nil {
			t.Fatal(err)
		}
		return mustLastInsertID(t, r, name)
	}
	forwardA := insertForward("A", tunnelA, "a.example:9001")
	forwardB := insertForward("B", tunnelB, "b.example:9002")
	if err := r.DB().Exec(`INSERT INTO forward_port(forward_id, node_id, port) VALUES(?, ?, ?)`, forwardA, nodeA, 31001).Error; err != nil {
		t.Fatal(err)
	}
	if err := r.DB().Exec(`INSERT INTO forward_port(forward_id, node_id, port) VALUES(?, ?, ?)`, forwardB, nodeB, 31002).Error; err != nil {
		t.Fatal(err)
	}
	token, err := authtest.Session(r, 2, secret)
	if err != nil {
		t.Fatal(err)
	}

	arrived := make(chan struct{}, 2)
	release := make(chan struct{})
	h.forwardLookup = func(host string) ([]net.IP, error) {
		if host == "a.example" {
			arrived <- struct{}{}
			select {
			case <-release:
			case <-time.After(3 * time.Second):
			}
		}
		if host == "a.example" {
			return []net.IP{net.ParseIP("198.51.100.201")}, nil
		}
		return []net.IP{net.ParseIP("198.51.100.202")}, nil
	}
	type result struct {
		code int
		msg  string
	}
	results := make(chan result, 2)
	post := func(body map[string]any) {
		req := httptest.NewRequest(http.MethodPost, "/api/v1/network/port-link/create", strings.NewReader(jsonString(t, body)))
		req.Header.Set("Content-Type", "application/json")
		authtest.Browser(req, token)
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, req)
		var out struct {
			Code int    `json:"code"`
			Msg  string `json:"msg"`
		}
		_ = json.NewDecoder(rec.Body).Decode(&out)
		results <- result{code: out.Code, msg: out.Msg}
	}
	go post(map[string]any{
		"upstreamForwardId": forwardA, "upstreamTargetIndex": 0,
		"downstreamEntryId": entryToken(forwardB, nodeB, 31002),
	})
	go post(map[string]any{
		"upstreamForwardId": forwardB, "upstreamTargetIndex": 0,
		"downstreamEntryId": entryToken(forwardA, nodeA, 31001),
	})
	for i := 0; i < 2; i++ {
		select {
		case <-arrived:
		case <-time.After(2 * time.Second):
		}
	}
	close(release)
	r1 := <-results
	r2 := <-results
	successes := 0
	for _, item := range []result{r1, r2} {
		if item.code == 0 {
			successes++
		}
	}
	if successes != 1 {
		t.Fatalf("expected exactly one concurrent create to succeed, got %+v / %+v", r1, r2)
	}
	var links int64
	if err := r.DB().Raw(`SELECT count(*) FROM forward_port_link`).Scan(&links).Error; err != nil || links != 1 {
		t.Fatalf("expected one stored marker without a cycle, count=%d err=%v", links, err)
	}
	snap, err := h.buildNetworkSnapshot(2, 1, nil)
	if err != nil {
		t.Fatal(err)
	}
	manual := 0
	for _, link := range snap.Links {
		if link.Source == "manual" {
			manual++
		}
	}
	if manual != 1 {
		t.Fatalf("snapshot manual links mismatch after concurrent create: %d", manual)
	}
}

func jsonString(t *testing.T, v any) string {
	t.Helper()
	raw, err := json.Marshal(v)
	if err != nil {
		t.Fatal(err)
	}
	return string(raw)
}

func entryToken(forwardID, nodeID int64, port int) string {
	return fmt.Sprintf("f%d-n%d-p%d", forwardID, nodeID, port)
}

func TestPortLinkDeleteRejectedDuringRollbackWindow(t *testing.T) {
	started := make(chan struct{})
	release := make(chan struct{})
	var once sync.Once
	a, router, token := setupForwardReconciliation(t, func(cmd cleanupAgentCommand) ws.CommandResult {
		if cmd.Type == "KernelApply" {
			once.Do(func() { close(started) })
			<-release
			return ws.CommandResult{Message: "rejected"}
		}
		return ws.CommandResult{Success: true}
	})
	ids, check := seedRollbackPortLinks(t, a)
	updateDone := make(chan int, 1)
	go func() {
		res := postJSON(t, router, token, "/api/v1/forward/update", map[string]any{
			"id":         31,
			"remoteAddr": "192.0.2.9:80",
		})
		updateDone <- res.Code
	}()
	select {
	case <-started:
	case <-time.After(3 * time.Second):
		t.Fatal("forward update deploy did not start")
	}
	del := postJSON(t, router, token, "/api/v1/network/port-link/delete", map[string]any{"id": ids[0]})
	close(release)
	updateCode := <-updateDone
	if updateCode == 0 {
		t.Fatal("expected deploy failure")
	}
	if del.Code == 0 {
		t.Fatal("port-link delete must not run while forward deploy can still roll back")
	}
	check()
}

func TestPortLinkCreateRevalidatesOwnershipAfterPrefetch(t *testing.T) {
	f := newNetworkDomainFixture(t)
	up := f.addForward(2, "alice_domain", "up", f.tunnelHK, "up.example:443", f.nodeHK, 35001)
	down := f.addForward(2, "alice_domain", "down", f.tunnelJP, "down.example:443", f.nodeJP, 22001)
	arrived := make(chan struct{}, 1)
	release := make(chan struct{})
	f.setLookup(func(host string) ([]net.IP, error) {
		if host == "up.example" {
			select {
			case arrived <- struct{}{}:
			default:
			}
			<-release
		}
		return []net.IP{net.ParseIP("198.51.100.60")}, nil
	})
	result := make(chan int, 1)
	go func() {
		out := postJSON(t, f.router, f.userToken, "/api/v1/network/port-link/create", map[string]any{
			"upstreamForwardId":      up,
			"upstreamTargetIndex":    0,
			"downstreamEntryId":      entryToken(down, f.nodeJP, 22001),
			"upstreamTarget":         "up.example:443",
			"downstreamEntryAddress": "198.51.100.8:22001",
		})
		result <- out.Code
	}()
	select {
	case <-arrived:
	case <-time.After(3 * time.Second):
		t.Fatal("prefetch did not start")
	}
	if err := f.h.repo.DB().Exec(`UPDATE forward SET user_id = 1, user_name = 'admin_user' WHERE id = ?`, down).Error; err != nil {
		t.Fatal(err)
	}
	close(release)
	if code := <-result; code == 0 {
		t.Fatal("create must reject after downstream ownership changed")
	}
	var count int64
	if err := f.h.repo.DB().Raw(`SELECT count(*) FROM forward_port_link`).Scan(&count).Error; err != nil || count != 0 {
		t.Fatalf("stale ownership request stored a marker: count=%d err=%v", count, err)
	}
}

func TestTunnelUpdateRejectsWhenForwardRelationSaveInFlight(t *testing.T) {
	a, router, token := setupForwardReconciliation(t, nil)
	if !a.h.beginForwardSave(31) {
		t.Fatal("marker unexpectedly busy")
	}
	defer a.h.finishForwardSave(31)
	out := postJSON(t, router, token, "/api/v1/tunnel/update", map[string]any{
		"id":           10,
		"name":         "renamed",
		"type":         1,
		"flow":         1,
		"trafficRatio": 1,
		"status":       1,
		"inNodeId":     []map[string]any{{"nodeId": 1, "strategy": "round"}},
	})
	if out.Code == 0 || !strings.Contains(out.Msg, "保存") {
		t.Fatalf("tunnel update must coordinate with forward save marker: %+v", out)
	}
}
