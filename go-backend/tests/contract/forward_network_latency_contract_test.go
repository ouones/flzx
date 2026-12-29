package contract_test

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/gorilla/websocket"

	"go-backend/internal/authtest"
	"go-backend/internal/security"
	"go-backend/internal/store/repo"
)

type latencyPingRequest struct {
	IP      string `json:"ip"`
	Port    int    `json:"port"`
	Count   int    `json:"count"`
	Timeout int    `json:"timeout"`
}

type latencyMockBehavior struct {
	mode    string
	latency float64
	gate    <-chan struct{}
}

type latencyMockCommand struct {
	secret string
	kind   string
	ping   latencyPingRequest
}

type latencyMockController struct {
	mu        sync.Mutex
	behaviors map[string]latencyMockBehavior
	commands  []latencyMockCommand
}

func newLatencyMockController() *latencyMockController {
	return &latencyMockController{behaviors: make(map[string]latencyMockBehavior)}
}

func (c *latencyMockController) set(secret, target string, behavior latencyMockBehavior) {
	c.mu.Lock()
	defer c.mu.Unlock()
	key := secret
	if target != "" {
		key = secret + "|" + target
	}
	if behavior.mode == "" {
		behavior.mode = "ok"
	}
	if behavior.mode == "ok" && behavior.latency == 0 {
		behavior.latency = 10
	}
	c.behaviors[key] = behavior
}

func (c *latencyMockController) behaviorFor(secret, target string) latencyMockBehavior {
	c.mu.Lock()
	defer c.mu.Unlock()
	if b, ok := c.behaviors[secret+"|"+target]; ok {
		return b
	}
	if b, ok := c.behaviors[secret]; ok {
		return b
	}
	return latencyMockBehavior{mode: "ok", latency: 10}
}

func (c *latencyMockController) record(secret, kind string, ping latencyPingRequest) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.commands = append(c.commands, latencyMockCommand{secret: secret, kind: kind, ping: ping})
}

func (c *latencyMockController) pingCommands(secret string) []latencyPingRequest {
	c.mu.Lock()
	defer c.mu.Unlock()
	out := make([]latencyPingRequest, 0)
	for _, cmd := range c.commands {
		if cmd.kind == "TcpPing" && (secret == "" || cmd.secret == secret) {
			out = append(out, cmd.ping)
		}
	}
	return out
}

func (c *latencyMockController) waitPingCount(t *testing.T, secret string, want int, timeout time.Duration) []latencyPingRequest {
	t.Helper()
	deadline := time.Now().Add(timeout)
	for {
		cmds := c.pingCommands(secret)
		if len(cmds) >= want {
			return cmds
		}
		if time.Now().After(deadline) {
			t.Fatalf("expected %d TcpPing commands for %s, got %d", want, secret, len(cmds))
		}
		time.Sleep(10 * time.Millisecond)
	}
}

func startLatencyMockNode(t *testing.T, baseURL, secret string, controller *latencyMockController) func() {
	t.Helper()
	u, err := url.Parse(baseURL)
	if err != nil {
		t.Fatalf("parse base url: %v", err)
	}
	if strings.EqualFold(u.Scheme, "https") {
		u.Scheme = "wss"
	} else {
		u.Scheme = "ws"
	}
	u.Path = "/system-info"
	q := u.Query()
	q.Set("type", "1")
	q.Set("version", "v1")
	u.RawQuery = q.Encode()
	conn, _, err := websocket.DefaultDialer.Dial(u.String(), http.Header{"X-Node-Secret": {secret}})
	if err != nil {
		t.Fatalf("dial mock node %s: %v", secret, err)
	}
	crypto, err := security.NewAESCrypto(secret)
	if err != nil {
		t.Fatalf("crypto %s: %v", secret, err)
	}
	done := make(chan struct{})
	var wg sync.WaitGroup
	wg.Add(1)
	go func() {
		defer wg.Done()
		defer close(done)
		for {
			_, raw, readErr := conn.ReadMessage()
			if readErr != nil {
				return
			}
			plain := raw
			var wrap struct {
				Encrypted bool   `json:"encrypted"`
				Data      string `json:"data"`
			}
			if err := json.Unmarshal(raw, &wrap); err == nil && wrap.Encrypted && strings.TrimSpace(wrap.Data) != "" {
				if dec, decErr := crypto.Decrypt(wrap.Data); decErr == nil {
					plain = []byte(dec)
				}
			}
			var cmd struct {
				Type      string          `json:"type"`
				RequestID string          `json:"requestId"`
				Data      json.RawMessage `json:"data"`
			}
			if err := json.Unmarshal(plain, &cmd); err != nil || strings.TrimSpace(cmd.RequestID) == "" {
				continue
			}
			cmdType := strings.TrimSpace(cmd.Type)
			var ping latencyPingRequest
			if cmdType == "TcpPing" {
				_ = json.Unmarshal(cmd.Data, &ping)
				controller.record(secret, cmdType, ping)
			}
			respPayload := map[string]interface{}{
				"type":      cmdType + "Response",
				"success":   true,
				"message":   "OK",
				"requestId": cmd.RequestID,
			}
			switch cmdType {
			case "TcpPing":
				behavior := controller.behaviorFor(secret, fmt.Sprintf("%s:%d", ping.IP, ping.Port))
				if behavior.gate != nil {
					<-behavior.gate
				}
				switch behavior.mode {
				case "aggregate_fail":
					respPayload["data"] = map[string]interface{}{
						"success": false, "errorMessage": "所有TCP连接尝试都失败", "packetLoss": 100,
					}
				case "timeout":
					respPayload["success"] = false
					respPayload["message"] = "TCP探测执行超时（含排队等待）"
				case "busy":
					respPayload["success"] = false
					respPayload["message"] = "TCP探测队列已满，请稍后重试"
				case "offline":
					respPayload["success"] = false
					respPayload["message"] = "服务器不在线"
				default:
					respPayload["data"] = map[string]interface{}{
						"success": true, "averageTime": behavior.latency, "packetLoss": 0,
					}
				}
			case "KernelApply":
				var data struct {
					Hash                      string
					Enabled, SnapshotCounters bool
				}
				_ = json.Unmarshal(cmd.Data, &data)
				state := map[string]any{"type": "realm", "configHash": data.Hash, "running": data.Enabled}
				if data.SnapshotCounters {
					state["snapshotStatus"] = "empty"
				}
				respPayload["data"] = state
			}
			respBytes, err := json.Marshal(respPayload)
			if err != nil {
				continue
			}
			if enc, encErr := crypto.Encrypt(respBytes); encErr == nil {
				if wrapped, wErr := json.Marshal(map[string]interface{}{"encrypted": true, "data": enc, "timestamp": time.Now().UnixMilli()}); wErr == nil {
					respBytes = wrapped
				}
			}
			_ = conn.WriteMessage(websocket.TextMessage, respBytes)
		}
	}()
	var stopOnce sync.Once
	return func() {
		stopOnce.Do(func() {
			_ = conn.Close()
			wg.Wait()
			<-done
		})
	}
}

type latencyContractFixture struct {
	router     http.Handler
	repo       *repo.Repository
	server     *httptest.Server
	controller *latencyMockController
	secret     string

	adminToken string
	aliceToken string
	bobToken   string

	nodeA  int64
	nodeB  int64
	nodeJP int64

	aliceTunnel  int64
	aliceTunnel2 int64
	udpTunnel    int64

	aliceFwd       int64
	aliceFwd2      int64
	bobFwd         int64
	adminFwd       int64
	udpFwd         int64
	adminDomainFwd int64

	aliceSegID       string
	aliceSeg2ID      string
	bobSegID         string
	adminSegID       string
	udpSegID         string
	adminDomainSegID string

	secrets map[int64]string
	stops   []func()
}

func newLatencyContractFixture(t *testing.T) *latencyContractFixture {
	t.Helper()
	secret := "contract-jwt-secret"
	router, r := setupLegacyContractRouter(t, secret)
	server := httptest.NewServer(router)
	controller := newLatencyMockController()
	now := time.Now().UnixMilli()

	insertUser := func(id int64, name string) {
		if err := r.DB().Exec(`
			INSERT INTO user(id, user, pwd, role_id, exp_time, flow, flow_mib, in_flow, out_flow, flow_reset_time, num, created_time, updated_time, status)
			VALUES(?, ?, '3c85cdebade1c51cf64ca9f3c09d182d', 1, 2727251700000, 99999, 0, 0, 0, 1, 99999, ?, ?, 1)
		`, id, name, now, now).Error; err != nil {
			t.Fatalf("insert user %s: %v", name, err)
		}
	}
	insertUser(2, "alice")
	insertUser(3, "bob")

	insertNode := func(name, ip string) int64 {
		if err := r.DB().Exec(`
			INSERT INTO node(name, secret, server_ip, server_ip_v4, server_ip_v6, port, interface_name, version, created_time, updated_time, status, tcp_listen_addr, udp_listen_addr, inx)
			VALUES(?, ?, ?, ?, '', '30000-39999', '', 'v1', ?, ?, 0, '[::]', '[::]', 0)
		`, name, name+"-secret", ip, ip, now, now).Error; err != nil {
			t.Fatalf("insert node %s: %v", name, err)
		}
		return mustLastInsertID(t, r, name)
	}
	nodeA := insertNode("lat-hk-a", "192.0.2.10")
	nodeB := insertNode("lat-hk-b", "192.0.2.11")
	nodeJP := insertNode("lat-jp", "198.51.100.8")

	insertTunnel := func(name string, entryNodeID int64, protocol string) int64 {
		if err := r.DB().Exec(`
			INSERT INTO tunnel(name, traffic_ratio, type, flow, created_time, updated_time, status, in_ip, inx)
			VALUES(?, 1.0, 1, 99999, ?, ?, 1, NULL, 0)
		`, name, now, now).Error; err != nil {
			t.Fatalf("insert tunnel %s: %v", name, err)
		}
		id := mustLastInsertID(t, r, name)
		if err := r.DB().Exec(`INSERT INTO chain_tunnel(tunnel_id, chain_type, node_id, port, strategy, inx, protocol) VALUES(?, '1', ?, NULL, 'round', 1, ?)`, id, entryNodeID, protocol).Error; err != nil {
			t.Fatalf("insert chain_tunnel %s: %v", name, err)
		}
		return id
	}
	aliceTunnel := insertTunnel("lat-alice-tunnel", nodeA, "")
	aliceTunnel2 := insertTunnel("lat-alice-tunnel-2", nodeA, "")
	udpTunnel := insertTunnel("lat-udp-tunnel", nodeA, "udp-only")
	bobTunnel := insertTunnel("lat-bob-tunnel", nodeB, "")
	adminTunnel := insertTunnel("lat-admin-tunnel", nodeJP, "")

	insertGrant := func(userID, tunnelID int64) {
		if err := r.DB().Exec(`
			INSERT INTO user_tunnel(user_id, tunnel_id, num, flow, in_flow, out_flow, flow_reset_time, exp_time, status)
			VALUES(?, ?, 10, 99999, 0, 0, 1, 2727251700000, 1)
		`, userID, tunnelID).Error; err != nil {
			t.Fatalf("insert grant user=%d tunnel=%d: %v", userID, tunnelID, err)
		}
	}
	insertGrant(2, aliceTunnel)
	insertGrant(2, aliceTunnel2)
	insertGrant(2, udpTunnel)
	insertGrant(3, bobTunnel)
	insertGrant(2, adminTunnel)

	insertForward := func(userID int64, userName, name string, tunnelID int64, remoteAddr string) int64 {
		if err := r.DB().Exec(`
			INSERT INTO forward(user_id, user_name, name, tunnel_id, remote_addr, strategy, in_flow, out_flow, created_time, updated_time, status, inx)
			VALUES(?, ?, ?, ?, ?, 'round', 0, 0, ?, ?, 1, 0)
		`, userID, userName, name, tunnelID, remoteAddr, now, now).Error; err != nil {
			t.Fatalf("insert forward %s: %v", name, err)
		}
		return mustLastInsertID(t, r, name)
	}
	aliceFwd := insertForward(2, "alice", "alice hk -> jp", aliceTunnel, "198.51.100.8:22001")
	aliceFwd2 := insertForward(2, "alice", "alice hk shared result -> jp", aliceTunnel2, "198.51.100.8:22001")
	bobFwd := insertForward(3, "bob", "bob hk -> jp", bobTunnel, "198.51.100.8:22001")
	adminFwd := insertForward(1, "admin_user", "shared jp -> us", adminTunnel, "203.0.113.9:443")
	udpFwd := insertForward(2, "alice", "alice udp only", udpTunnel, "203.0.113.50:53")
	adminDomainFwd := insertForward(1, "admin_user", "admin domain target", adminTunnel, "localhost:443")

	insertPort := func(forwardID, nodeID int64, port int) {
		if err := r.DB().Exec(`INSERT INTO forward_port(forward_id, node_id, port) VALUES(?, ?, ?)`, forwardID, nodeID, port).Error; err != nil {
			t.Fatalf("insert forward_port (%d,%d,%d): %v", forwardID, nodeID, port, err)
		}
	}
	insertPort(aliceFwd, nodeA, 31001)
	insertPort(aliceFwd2, nodeA, 31004)
	insertPort(udpFwd, nodeA, 31003)
	insertPort(bobFwd, nodeB, 31002)
	insertPort(adminFwd, nodeJP, 22001)
	insertPort(adminDomainFwd, nodeJP, 22002)

	adminToken, err := authtest.Session(r, 1, secret)
	if err != nil {
		t.Fatalf("admin session: %v", err)
	}
	aliceToken, err := authtest.Session(r, 2, secret)
	if err != nil {
		t.Fatalf("alice session: %v", err)
	}
	bobToken, err := authtest.Session(r, 3, secret)
	if err != nil {
		t.Fatalf("bob session: %v", err)
	}

	secrets := map[int64]string{
		nodeA:  "lat-hk-a-secret",
		nodeB:  "lat-hk-b-secret",
		nodeJP: "lat-jp-secret",
	}
	stops := make([]func(), 0, 3)
	for _, nodeID := range []int64{nodeA, nodeB, nodeJP} {
		stops = append(stops, startLatencyMockNode(t, server.URL, secrets[nodeID], controller))
	}
	for _, nodeID := range []int64{nodeA, nodeB, nodeJP} {
		waitNodeStatus(t, r, nodeID, 1)
	}
	t.Cleanup(func() {
		for _, stop := range stops {
			stop()
		}
		server.Close()
	})

	f := &latencyContractFixture{
		router: router, repo: r, server: server, controller: controller, secret: secret,
		adminToken: adminToken, aliceToken: aliceToken, bobToken: bobToken,
		nodeA: nodeA, nodeB: nodeB, nodeJP: nodeJP,
		aliceTunnel: aliceTunnel, aliceTunnel2: aliceTunnel2, udpTunnel: udpTunnel,
		aliceFwd: aliceFwd, aliceFwd2: aliceFwd2, bobFwd: bobFwd, adminFwd: adminFwd, udpFwd: udpFwd, adminDomainFwd: adminDomainFwd,
		secrets: secrets, stops: stops,
	}
	f.aliceSegID = fmt.Sprintf("f%d-n%d-p31001-t0-ip:198.51.100.8:22001", aliceFwd, nodeA)
	f.aliceSeg2ID = fmt.Sprintf("f%d-n%d-p31004-t0-ip:198.51.100.8:22001", aliceFwd2, nodeA)
	f.bobSegID = fmt.Sprintf("f%d-n%d-p31002-t0-ip:198.51.100.8:22001", bobFwd, nodeB)
	f.adminSegID = fmt.Sprintf("f%d-n%d-p22001-t0-ip:203.0.113.9:443", adminFwd, nodeJP)
	f.udpSegID = fmt.Sprintf("f%d-n%d-p31003-t0-ip:203.0.113.50:53", udpFwd, nodeA)
	return f
}

func (f *latencyContractFixture) snapshot(t *testing.T, token string) map[string]interface{} {
	t.Helper()
	out := requestContractEnvelope(t, f.router, token, "/api/v1/network/snapshot", map[string]any{})
	if out.Code != 0 {
		t.Fatalf("snapshot failed: code=%d msg=%q", out.Code, out.Msg)
	}
	data, ok := out.Data.(map[string]interface{})
	if !ok {
		t.Fatalf("unexpected snapshot payload: %T", out.Data)
	}
	return data
}

func (f *latencyContractFixture) refreshRaw(token string, forwardID int64, segmentID, revision string) (int, map[string]interface{}, string) {
	req := map[string]any{"forwardId": forwardID, "segmentId": segmentID, "revision": revision}
	body, err := json.Marshal(req)
	if err != nil {
		return -1, nil, err.Error()
	}
	httpReq := httptest.NewRequest(http.MethodPost, "/api/v1/network/refresh", bytes.NewReader(body))
	httpReq.Header.Set("Content-Type", "application/json")
	authtest.Browser(httpReq, token)
	rec := httptest.NewRecorder()
	f.router.ServeHTTP(rec, httpReq)
	var out struct {
		Code int         `json:"code"`
		Msg  string      `json:"msg"`
		Data interface{} `json:"data"`
	}
	if err := json.NewDecoder(rec.Body).Decode(&out); err != nil {
		return -2, nil, err.Error()
	}
	if out.Code != 0 {
		return out.Code, nil, out.Msg
	}
	payload, _ := out.Data.(map[string]interface{})
	return 0, payload, out.Msg
}

func (f *latencyContractFixture) refresh(t *testing.T, token string, forwardID int64, segmentID, revision string) (int, map[string]interface{}) {
	t.Helper()
	code, payload, _ := f.refreshRaw(token, forwardID, segmentID, revision)
	return code, payload
}

func snapshotSegment(data map[string]interface{}, segmentID string) map[string]interface{} {
	segments, _ := data["segments"].([]interface{})
	for _, raw := range segments {
		seg, ok := raw.(map[string]interface{})
		if ok && seg["id"] == segmentID {
			return seg
		}
	}
	return nil
}

func snapshotResult(data map[string]interface{}, segmentID string) map[string]interface{} {
	results, _ := data["results"].(map[string]interface{})
	if results == nil {
		return nil
	}
	result, _ := results[segmentID].(map[string]interface{})
	return result
}

func TestForwardNetworkLatencyRefreshUsesAuthorizedSnapshotAndSharedResults(t *testing.T) {
	f := newLatencyContractFixture(t)

	aliceSnapshot := f.snapshot(t, f.aliceToken)
	if aliceSnapshot["scope"] != "visible" {
		t.Fatalf("alice scope: %v", aliceSnapshot["scope"])
	}
	if snapshotSegment(aliceSnapshot, f.aliceSegID) == nil || snapshotSegment(aliceSnapshot, f.aliceSeg2ID) == nil {
		t.Fatalf("alice snapshot missing own segments")
	}
	if snapshotSegment(aliceSnapshot, f.bobSegID) != nil || snapshotSegment(aliceSnapshot, f.adminSegID) != nil {
		t.Fatalf("alice snapshot leaked other account segments")
	}
	if got := snapshotResult(aliceSnapshot, f.aliceSegID); got == nil || got["status"] != "untested" || got["latencyMs"] != nil {
		t.Fatalf("expected untested initial result, got %v", got)
	}

	bobSnapshot := f.snapshot(t, f.bobToken)
	if snapshotSegment(bobSnapshot, f.bobSegID) == nil || snapshotSegment(bobSnapshot, f.aliceSegID) != nil {
		t.Fatalf("bob snapshot visibility mismatch")
	}
	if got := snapshotResult(bobSnapshot, f.bobSegID); got == nil || got["status"] != "untested" {
		t.Fatalf("expected bob untested, got %v", got)
	}

	adminSnapshot := f.snapshot(t, f.adminToken)
	if adminSnapshot["scope"] != "full" {
		t.Fatalf("admin scope: %v", adminSnapshot["scope"])
	}
	for _, id := range []string{f.aliceSegID, f.aliceSeg2ID, f.bobSegID, f.adminSegID, f.udpSegID} {
		if snapshotSegment(adminSnapshot, id) == nil {
			t.Fatalf("admin snapshot missing segment %s", id)
		}
	}

	// UDP-only segments are unsupported before any TCP command is sent.
	if got := snapshotResult(adminSnapshot, f.udpSegID); got == nil || got["status"] != "unsupported" || got["latencyMs"] != nil {
		t.Fatalf("expected udp-only unsupported, got %v", got)
	}
	code, payload := f.refresh(t, f.aliceToken, f.udpFwd, f.udpSegID, f.snapshot(t, f.aliceToken)["revision"].(string))
	if code != 0 || payload == nil {
		t.Fatalf("udp-only refresh should still answer status, code=%d", code)
	}
	if result := payload["result"].(map[string]interface{}); result["status"] != "unsupported" || result["latencyMs"] != nil {
		t.Fatalf("udp-only refresh result: %v", result)
	}
	if cmds := f.controller.pingCommands(f.secrets[f.nodeA]); len(cmds) != 0 {
		t.Fatalf("udp-only refresh dispatched TcpPing: %v", cmds)
	}

	// Alice cannot refresh Bob's segment with her own revision, and no probe is sent.
	aliceRev := aliceSnapshot["revision"].(string)
	code, _, msg := f.refreshRaw(f.aliceToken, f.bobFwd, f.bobSegID, aliceRev)
	if code == 0 || msg != "转发或段不存在" {
		t.Fatalf("cross-account refresh: expected unified not-found error, got code=%d msg=%q", code, msg)
	}
	if cmds := f.controller.pingCommands(f.secrets[f.nodeB]); len(cmds) != 0 {
		t.Fatalf("cross-account refresh dispatched TcpPing: %v", cmds)
	}

	// Stale revision is rejected before any command.
	code, _ = f.refresh(t, f.aliceToken, f.aliceFwd, f.aliceSegID, "stale-revision")
	if code != 409 {
		t.Fatalf("expected 409 for stale revision, got %d", code)
	}
	if cmds := f.controller.pingCommands(f.secrets[f.nodeA]); len(cmds) != 0 {
		t.Fatalf("stale refresh dispatched TcpPing: %v", cmds)
	}

	// Quick refresh measures once and shares the result across both Alice rules
	// with the same source/target/port/protocol key.
	f.controller.set(f.secrets[f.nodeA], "198.51.100.8:22001", latencyMockBehavior{mode: "ok", latency: 3.25})
	code, payload = f.refresh(t, f.aliceToken, f.aliceFwd, f.aliceSegID, aliceRev)
	if code != 0 || payload == nil {
		t.Fatalf("alice refresh failed: code=%d", code)
	}
	result := payload["result"].(map[string]interface{})
	if result["status"] != "ok" || result["latencyMs"] != 3.25 {
		t.Fatalf("unexpected alice refresh result: %v", result)
	}
	cmds := f.controller.waitPingCount(t, f.secrets[f.nodeA], 1, time.Second)
	if cmds[0].Count != 1 || cmds[0].Timeout != 3000 {
		t.Fatalf("quick refresh command must use count=1 timeout=3000, got %+v", cmds[0])
	}
	aliceAfter := f.snapshot(t, f.aliceToken)
	for _, id := range []string{f.aliceSegID, f.aliceSeg2ID} {
		got := snapshotResult(aliceAfter, id)
		if got == nil || got["status"] != "ok" || got["latencyMs"] != 3.25 {
			t.Fatalf("expected shared ok result for %s, got %v", id, got)
		}
	}
	if got := snapshotResult(f.snapshot(t, f.bobToken), f.bobSegID); got["status"] != "untested" {
		t.Fatalf("different source node must not share result: %v", got)
	}
	if len(f.controller.pingCommands(f.secrets[f.nodeB])) != 0 {
		t.Fatalf("bob node should not be probed")
	}

	// Failure replaces the old value immediately; aggregate errors are not timeouts.
	f.controller.set(f.secrets[f.nodeA], "198.51.100.8:22001", latencyMockBehavior{mode: "aggregate_fail"})
	currentRev := f.snapshot(t, f.aliceToken)["revision"].(string)
	code, payload = f.refresh(t, f.aliceToken, f.aliceFwd, f.aliceSegID, currentRev)
	if code != 0 {
		t.Fatalf("aggregate failure refresh failed: code=%d", code)
	}
	result = payload["result"].(map[string]interface{})
	if result["status"] != "failed" || result["latencyMs"] != nil {
		t.Fatalf("expected failed without stale latency, got %v", result)
	}
	for _, id := range []string{f.aliceSegID, f.aliceSeg2ID} {
		got := snapshotResult(f.snapshot(t, f.aliceToken), id)
		if got == nil || got["status"] != "failed" || got["latencyMs"] != nil {
			t.Fatalf("failure did not replace shared value for %s: %v", id, got)
		}
	}

	f.controller.set(f.secrets[f.nodeA], "198.51.100.8:22001", latencyMockBehavior{mode: "timeout"})
	code, payload = f.refresh(t, f.aliceToken, f.aliceFwd, f.aliceSegID, f.snapshot(t, f.aliceToken)["revision"].(string))
	if code != 0 {
		t.Fatalf("timeout refresh failed: code=%d", code)
	}
	if result = payload["result"].(map[string]interface{}); result["status"] != "timeout" || result["latencyMs"] != nil {
		t.Fatalf("expected timeout, got %v", result)
	}

	f.controller.set(f.secrets[f.nodeA], "198.51.100.8:22001", latencyMockBehavior{mode: "busy"})
	code, payload = f.refresh(t, f.aliceToken, f.aliceFwd, f.aliceSegID, f.snapshot(t, f.aliceToken)["revision"].(string))
	if code != 0 {
		t.Fatalf("busy refresh failed: code=%d", code)
	}
	if result = payload["result"].(map[string]interface{}); result["status"] != "busy" || result["latencyMs"] != nil {
		t.Fatalf("expected busy, got %v", result)
	}

	// Original full diagnosis still sends count=4.
	f.controller.set(f.secrets[f.nodeA], "", latencyMockBehavior{mode: "ok", latency: 8})
	out := requestContractEnvelope(t, f.router, f.aliceToken, "/api/v1/forward/diagnose", map[string]any{"forwardId": f.aliceFwd})
	if out.Code != 0 {
		t.Fatalf("forward diagnose failed: code=%d msg=%q", out.Code, out.Msg)
	}
	allCmds := f.controller.pingCommands(f.secrets[f.nodeA])
	last := allCmds[len(allCmds)-1]
	if last.Count != 4 || last.IP != "198.51.100.8" || last.Port != 22001 {
		t.Fatalf("full diagnosis must keep count=4, got %+v", last)
	}
}

func TestForwardNetworkLatencyPauseResumeRevokeQuotaAndProtocol(t *testing.T) {
	f := newLatencyContractFixture(t)
	f.controller.set(f.secrets[f.nodeA], "198.51.100.8:22001", latencyMockBehavior{mode: "ok", latency: 5})

	// Establish a current value.
	rev := f.snapshot(t, f.aliceToken)["revision"].(string)
	code, payload := f.refresh(t, f.aliceToken, f.aliceFwd, f.aliceSegID, rev)
	if code != 0 || payload["result"].(map[string]interface{})["status"] != "ok" {
		t.Fatalf("setup refresh failed: code=%d payload=%v", code, payload)
	}

	// Manual pause hides the old value and stops dispatch; resume waits for a fresh value.
	out := requestContractEnvelope(t, f.router, f.aliceToken, "/api/v1/forward/pause", map[string]any{"id": f.aliceFwd})
	if out.Code != 0 {
		t.Fatalf("pause failed: code=%d msg=%q", out.Code, out.Msg)
	}
	pausedSnapshot := f.snapshot(t, f.aliceToken)
	if got := snapshotResult(pausedSnapshot, f.aliceSegID); got == nil || got["status"] != "paused" || got["latencyMs"] != nil {
		t.Fatalf("pause must hide old value, got %v", got)
	}
	before := len(f.controller.pingCommands(f.secrets[f.nodeA]))
	code, payload = f.refresh(t, f.aliceToken, f.aliceFwd, f.aliceSegID, pausedSnapshot["revision"].(string))
	if code != 0 || payload == nil || payload["result"].(map[string]interface{})["status"] != "paused" {
		t.Fatalf("paused refresh should return paused, code=%d payload=%v", code, payload)
	}
	if got := len(f.controller.pingCommands(f.secrets[f.nodeA])); got != before {
		t.Fatalf("paused refresh dispatched a probe: %d -> %d", before, got)
	}

	out = requestContractEnvelope(t, f.router, f.aliceToken, "/api/v1/forward/resume", map[string]any{"id": f.aliceFwd})
	if out.Code != 0 {
		t.Fatalf("resume failed: code=%d msg=%q", out.Code, out.Msg)
	}
	resumedSnapshot := f.snapshot(t, f.aliceToken)
	if got := snapshotResult(resumedSnapshot, f.aliceSegID); got == nil || got["status"] != "untested" || got["latencyMs"] != nil {
		t.Fatalf("resume must wait for a fresh result, got %v", got)
	}
	code, payload = f.refresh(t, f.aliceToken, f.aliceFwd, f.aliceSegID, resumedSnapshot["revision"].(string))
	if code != 0 || payload["result"].(map[string]interface{})["status"] != "ok" {
		t.Fatalf("refresh after resume failed: code=%d payload=%v", code, payload)
	}

	// Revoking the tunnel grant hides old values and stops dispatch; restoring waits for fresh.
	if err := f.repo.DB().Exec(`UPDATE user_tunnel SET status = 0 WHERE user_id = 2 AND tunnel_id = ?`, f.aliceTunnel).Error; err != nil {
		t.Fatalf("revoke grant: %v", err)
	}
	revokedSnapshot := f.snapshot(t, f.aliceToken)
	if got := snapshotResult(revokedSnapshot, f.aliceSegID); got == nil || got["status"] != "paused" || got["latencyMs"] != nil {
		t.Fatalf("revoked grant must hide old value, got %v", got)
	}
	before = len(f.controller.pingCommands(f.secrets[f.nodeA]))
	code, payload = f.refresh(t, f.aliceToken, f.aliceFwd, f.aliceSegID, revokedSnapshot["revision"].(string))
	if code != 0 || payload == nil || payload["result"].(map[string]interface{})["status"] != "paused" {
		t.Fatalf("revoked grant refresh should not dispatch, code=%d payload=%v", code, payload)
	}
	if got := len(f.controller.pingCommands(f.secrets[f.nodeA])); got != before {
		t.Fatalf("revoked grant refresh dispatched a probe")
	}
	if err := f.repo.DB().Exec(`UPDATE user_tunnel SET status = 1 WHERE user_id = 2 AND tunnel_id = ?`, f.aliceTunnel).Error; err != nil {
		t.Fatalf("restore grant: %v", err)
	}
	restoredSnapshot := f.snapshot(t, f.aliceToken)
	if got := snapshotResult(restoredSnapshot, f.aliceSegID); got == nil || got["status"] != "untested" {
		t.Fatalf("restored grant must wait for fresh value, got %v", got)
	}

	// Exhaust user quota, verify no dispatch, then restore.
	code, payload = f.refresh(t, f.aliceToken, f.aliceFwd, f.aliceSegID, restoredSnapshot["revision"].(string))
	if code != 0 || payload["result"].(map[string]interface{})["status"] != "ok" {
		t.Fatalf("refresh after restore failed: code=%d payload=%v", code, payload)
	}
	if err := f.repo.DB().Exec(`UPDATE user SET flow = 0, flow_mib = 1, in_flow = 1048576 WHERE id = 2`).Error; err != nil {
		t.Fatalf("exhaust user quota: %v", err)
	}
	quotaSnapshot := f.snapshot(t, f.aliceToken)
	if got := snapshotResult(quotaSnapshot, f.aliceSegID); got == nil || got["status"] != "paused" || got["latencyMs"] != nil {
		t.Fatalf("quota exhausted must hide old value, got %v", got)
	}
	before = len(f.controller.pingCommands(f.secrets[f.nodeA]))
	code, payload = f.refresh(t, f.aliceToken, f.aliceFwd, f.aliceSegID, quotaSnapshot["revision"].(string))
	if code != 0 || payload == nil || payload["result"].(map[string]interface{})["status"] != "paused" {
		t.Fatalf("quota exhausted refresh should not dispatch, code=%d payload=%v", code, payload)
	}
	if got := len(f.controller.pingCommands(f.secrets[f.nodeA])); got != before {
		t.Fatalf("quota exhausted refresh dispatched a probe")
	}
	if err := f.repo.DB().Exec(`UPDATE user SET flow = 99999, flow_mib = 0, in_flow = 0 WHERE id = 2`).Error; err != nil {
		t.Fatalf("restore user quota: %v", err)
	}
	restoredQuota := f.snapshot(t, f.aliceToken)
	if got := snapshotResult(restoredQuota, f.aliceSegID); got == nil || got["status"] != "untested" {
		t.Fatalf("restored quota must wait for fresh value, got %v", got)
	}

	// UDP-only segment never sends a TCP probe even when it is the only forward.
	udpSnapshot := f.snapshot(t, f.aliceToken)
	if got := snapshotResult(udpSnapshot, f.udpSegID); got == nil || got["status"] != "unsupported" {
		t.Fatalf("udp-only result must be unsupported, got %v", got)
	}
	before = len(f.controller.pingCommands(f.secrets[f.nodeA]))
	code, payload = f.refresh(t, f.aliceToken, f.udpFwd, f.udpSegID, udpSnapshot["revision"].(string))
	if code != 0 || payload == nil || payload["result"].(map[string]interface{})["status"] != "unsupported" {
		t.Fatalf("udp-only refresh result: code=%d payload=%v", code, payload)
	}
	if got := len(f.controller.pingCommands(f.secrets[f.nodeA])); got != before {
		t.Fatalf("udp-only refresh dispatched TcpPing")
	}
}

func TestForwardNetworkLatencyOfflineLateResponseAndDNSTarget(t *testing.T) {
	t.Run("offline node hides value and stops dispatch", func(t *testing.T) {
		f := newLatencyContractFixture(t)
		rev := f.snapshot(t, f.aliceToken)["revision"].(string)
		code, payload := f.refresh(t, f.aliceToken, f.aliceFwd, f.aliceSegID, rev)
		if code != 0 || payload["result"].(map[string]interface{})["status"] != "ok" {
			t.Fatalf("setup refresh failed: code=%d payload=%v", code, payload)
		}
		f.stops[0]()
		deadline := time.Now().Add(2 * time.Second)
		for {
			if status := mustQueryInt(t, f.repo, `SELECT status FROM node WHERE id = ?`, f.nodeA); status == 0 {
				break
			}
			if time.Now().After(deadline) {
				t.Fatal("node did not go offline")
			}
			time.Sleep(20 * time.Millisecond)
		}
		offlineSnapshot := f.snapshot(t, f.aliceToken)
		if got := snapshotResult(offlineSnapshot, f.aliceSegID); got == nil || got["status"] != "offline" || got["latencyMs"] != nil {
			t.Fatalf("offline node must hide old value, got %v", got)
		}
		before := len(f.controller.pingCommands(f.secrets[f.nodeA]))
		code, payload = f.refresh(t, f.aliceToken, f.aliceFwd, f.aliceSegID, offlineSnapshot["revision"].(string))
		if code != 0 || payload == nil || payload["result"].(map[string]interface{})["status"] != "offline" {
			t.Fatalf("offline refresh result: code=%d payload=%v", code, payload)
		}
		if got := len(f.controller.pingCommands(f.secrets[f.nodeA])); got != before {
			t.Fatalf("offline refresh dispatched a probe")
		}
	})

	t.Run("late response from old revision is not stored", func(t *testing.T) {
		f := newLatencyContractFixture(t)
		gate := make(chan struct{})
		f.controller.set(f.secrets[f.nodeA], "198.51.100.8:22001", latencyMockBehavior{mode: "ok", latency: 77, gate: gate})
		rev := f.snapshot(t, f.aliceToken)["revision"].(string)
		done := make(chan int, 1)
		go func() {
			code, _, _ := f.refreshRaw(f.aliceToken, f.aliceFwd, f.aliceSegID, rev)
			done <- code
		}()
		f.controller.waitPingCount(t, f.secrets[f.nodeA], 1, 2*time.Second)
		if err := f.repo.DB().Exec(`UPDATE forward SET name = ? WHERE id = ?`, "renamed while probing", f.aliceFwd).Error; err != nil {
			t.Fatalf("rename forward: %v", err)
		}
		close(gate)
		if code := <-done; code != 409 {
			t.Fatalf("expected 409 for changed revision during probe, got %d", code)
		}
		after := f.snapshot(t, f.aliceToken)
		if got := snapshotResult(after, f.aliceSegID); got == nil || got["status"] != "untested" || got["latencyMs"] != nil {
			t.Fatalf("late response from old revision was stored: %v", got)
		}
	})

	t.Run("valid DNS target remains probeable", func(t *testing.T) {
		f := newLatencyContractFixture(t)
		f.controller.set(f.secrets[f.nodeJP], "127.0.0.1:443", latencyMockBehavior{mode: "ok", latency: 6})
		adminSnapshot := f.snapshot(t, f.adminToken)
		segments := adminSnapshot["segments"].([]interface{})
		domainSegID := ""
		domainIP := ""
		for _, raw := range segments {
			seg := raw.(map[string]interface{})
			if contractValueAsInt64(seg["forwardId"]) != f.adminDomainFwd {
				continue
			}
			target := seg["target"].(map[string]interface{})
			ip, _ := target["ip"].(string)
			if ip == "127.0.0.1" || domainSegID == "" {
				domainSegID = seg["id"].(string)
				domainIP = ip
				if ip == "127.0.0.1" {
					break
				}
			}
		}
		if domainSegID == "" || domainIP == "" {
			t.Fatalf("admin domain forward did not resolve to a segment")
		}
		f.controller.set(f.secrets[f.nodeJP], domainIP+":443", latencyMockBehavior{mode: "ok", latency: 6})
		code, payload := f.refresh(t, f.adminToken, f.adminDomainFwd, domainSegID, adminSnapshot["revision"].(string))
		if code != 0 || payload == nil {
			t.Fatalf("DNS resolved target refresh failed: code=%d payload=%v", code, payload)
		}
		if got := payload["result"].(map[string]interface{}); got["status"] != "ok" || got["latencyMs"] != float64(6) {
			t.Fatalf("unexpected DNS target result: %v", got)
		}
	})
}

func TestLatencyConfigContractsAndAdminOnlyWrites(t *testing.T) {
	router, r := setupContractRouter(t, "contract-jwt-secret")
	now := time.Now().UnixMilli()
	if err := r.DB().Exec(`
		INSERT INTO user(id, user, pwd, role_id, exp_time, flow, in_flow, out_flow, flow_reset_time, num, created_time, updated_time, status)
		VALUES(2, 'cfg_user', '3c85cdebade1c51cf64ca9f3c09d182d', 1, 2727251700000, 99999, 0, 0, 1, 99999, ?, ?, 1)
	`, now, now).Error; err != nil {
		t.Fatalf("insert user: %v", err)
	}
	adminToken, _ := authtest.Session(r, 1, "contract-jwt-secret")
	userToken, _ := authtest.Session(r, 2, "contract-jwt-secret")

	out := requestContractEnvelope(t, router, adminToken, "/api/v1/config/list", map[string]any{})
	if out.Code != 0 {
		t.Fatalf("config list: code=%d msg=%q", out.Code, out.Msg)
	}
	cfg := out.Data.(map[string]interface{})
	if cfg["latency_auto_enabled"] != "true" || cfg["latency_check_interval_seconds"] != "180" {
		t.Fatalf("expected latency defaults, got %v", cfg)
	}

	for _, body := range []map[string]any{
		{"name": "latency_check_interval_seconds", "value": "59"},
		{"name": "latency_check_interval_seconds", "value": "301"},
		{"name": "latency_check_interval_seconds", "value": "180.5"},
		{"name": "latency_auto_enabled", "value": "maybe"},
	} {
		out = requestContractEnvelope(t, router, adminToken, "/api/v1/config/update-single", body)
		if out.Code == 0 {
			t.Fatalf("invalid config %v accepted", body)
		}
	}
	out = requestContractEnvelope(t, router, adminToken, "/api/v1/config/update", map[string]any{
		"latency_auto_enabled": "false", "latency_check_interval_seconds": "301",
	})
	if out.Code == 0 {
		t.Fatalf("batch with invalid interval accepted")
	}
	auto, interval, err := r.GetLatencySettings()
	if err != nil || !auto || interval != 180 {
		t.Fatalf("invalid writes changed settings: auto=%v interval=%d err=%v", auto, interval, err)
	}

	out = requestContractEnvelope(t, router, adminToken, "/api/v1/config/update", map[string]any{
		"latency_auto_enabled": "false", "latency_check_interval_seconds": "300",
	})
	if out.Code != 0 {
		t.Fatalf("valid batch update failed: code=%d msg=%q", out.Code, out.Msg)
	}
	if auto, interval, err := r.GetLatencySettings(); err != nil || auto || interval != 300 {
		t.Fatalf("expected persisted false/300, got auto=%v interval=%d err=%v", auto, interval, err)
	}

	out = requestContractEnvelope(t, router, adminToken, "/api/v1/config/update-single", map[string]any{
		"name": "latency_check_interval_seconds", "value": "60",
	})
	if out.Code != 0 {
		t.Fatalf("valid single update failed: code=%d msg=%q", out.Code, out.Msg)
	}
	if auto, interval, _ := r.GetLatencySettings(); auto || interval != 60 {
		// auto remains false from the earlier batch update
		t.Fatalf("expected auto=false interval=60, got auto=%v interval=%d", auto, interval)
	}

	out = requestContractEnvelope(t, router, userToken, "/api/v1/config/get", map[string]any{"name": "latency_check_interval_seconds"})
	if out.Code != 401 {
		t.Fatalf("ordinary session reading latency config: expected 401, got %d", out.Code)
	}
}
