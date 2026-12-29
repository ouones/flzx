package contract_test

import (
	"encoding/json"
	"net/http"
	"path/filepath"
	"testing"
	"time"

	"go-backend/internal/authtest"
	httpserver "go-backend/internal/http"
	"go-backend/internal/http/handler"
	"go-backend/internal/http/middleware"
	"go-backend/internal/store/repo"
)

func mustJSON(t *testing.T, value interface{}) []byte {
	t.Helper()
	raw, err := json.Marshal(value)
	if err != nil {
		t.Fatalf("marshal: %v", err)
	}
	return raw
}

type targetLabelContractFixture struct {
	t          *testing.T
	dbPath     string
	secret     string
	router     http.Handler
	repo       *repo.Repository
	adminToken string
	aliceToken string
	bobToken   string
	nodeID     int64
	tunnelID   int64
}

func newTargetLabelContractFixture(t *testing.T) *targetLabelContractFixture {
	t.Helper()
	secret := "contract-jwt-secret"
	dbPath := filepath.Join(t.TempDir(), "target-label.db")
	f := &targetLabelContractFixture{t: t, dbPath: dbPath, secret: secret}
	var err error
	f.repo, err = repo.Open(dbPath)
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}
	t.Cleanup(func() {
		if f.repo != nil {
			_ = f.repo.Close()
		}
	})
	if err := f.repo.SetUserMustChangePassword(1, false); err != nil {
		t.Fatalf("clear must_change_password: %v", err)
	}
	f.reconnect()

	now := time.Now().UnixMilli()
	for _, user := range []struct {
		id   int64
		name string
	}{{2, "alice"}, {3, "bob"}} {
		if err := f.repo.DB().Exec(`
			INSERT INTO user(id, user, pwd, role_id, exp_time, flow, in_flow, out_flow, flow_reset_time, num, created_time, updated_time, status)
			VALUES(?, ?, '3c85cdebade1c51cf64ca9f3c09d182d', 1, 2727251700000, 99999, 0, 0, 1, 99999, ?, ?, 1)
		`, user.id, user.name, now, now).Error; err != nil {
			t.Fatalf("insert user %s: %v", user.name, err)
		}
	}
	if err := f.repo.DB().Exec(`
		INSERT INTO node(name, secret, server_ip, server_ip_v4, server_ip_v6, port, interface_name, version, created_time, updated_time, status, tcp_listen_addr, udp_listen_addr, inx)
		VALUES('hk', 'secret', '192.0.2.10', '192.0.2.10', '', '30000-39999', '', 'v1', ?, ?, 1, '[::]', '[::]', 0)
	`, now, now).Error; err != nil {
		t.Fatalf("insert node: %v", err)
	}
	f.nodeID = mustLastInsertID(t, f.repo, "node")
	if err := f.repo.DB().Exec(`
		INSERT INTO tunnel(name, traffic_ratio, type, flow, created_time, updated_time, status, in_ip, inx)
		VALUES('tunnel', 1.0, 1, 99999, ?, ?, 1, NULL, 0)
	`, now, now).Error; err != nil {
		t.Fatalf("insert tunnel: %v", err)
	}
	f.tunnelID = mustLastInsertID(t, f.repo, "tunnel")
	if err := f.repo.DB().Exec(`INSERT INTO chain_tunnel(tunnel_id, chain_type, node_id, port, strategy, inx, protocol) VALUES(?, '1', ?, NULL, 'round', 1, '')`, f.tunnelID, f.nodeID).Error; err != nil {
		t.Fatalf("insert chain_tunnel: %v", err)
	}
	for _, token := range []struct {
		userID int64
		dest   *string
	}{{1, &f.adminToken}, {2, &f.aliceToken}, {3, &f.bobToken}} {
		value, err := authtest.Session(f.repo, token.userID, secret)
		if err != nil {
			t.Fatalf("session %d: %v", token.userID, err)
		}
		*token.dest = value
	}
	return f
}

func (f *targetLabelContractFixture) reconnect() {
	f.t.Helper()
	f.router = httpserver.NewRouter(handler.New(f.repo, f.secret), f.secret, middleware.OriginPolicy{})
}

func (f *targetLabelContractFixture) addForward(userID int64, userName, name, remoteAddr string, port int) int64 {
	f.t.Helper()
	now := time.Now().UnixMilli()
	if err := f.repo.DB().Exec(`
		INSERT INTO forward(user_id, user_name, name, tunnel_id, remote_addr, strategy, in_flow, out_flow, raw_in_flow, raw_out_flow, created_time, updated_time, status, inx)
		VALUES(?, ?, ?, ?, ?, 'round', 0, 0, 0, 0, ?, ?, 1, 0)
	`, userID, userName, name, f.tunnelID, remoteAddr, now, now).Error; err != nil {
		f.t.Fatalf("insert forward %s: %v", name, err)
	}
	forwardID := mustLastInsertID(f.t, f.repo, name)
	if err := f.repo.DB().Exec(`INSERT INTO forward_port(forward_id, node_id, port) VALUES(?, ?, ?)`, forwardID, f.nodeID, port).Error; err != nil {
		f.t.Fatalf("insert forward_port: %v", err)
	}
	return forwardID
}

func (f *targetLabelContractFixture) setLabel(token string, forwardID int64, target string, ixEntry bool) (int, map[string]interface{}) {
	f.t.Helper()
	out := requestContractEnvelope(f.t, f.router, token, "/api/v1/forward/target-label/set", map[string]any{
		"forwardId": forwardID,
		"target":    target,
		"ixEntry":   ixEntry,
	})
	data, _ := out.Data.(map[string]interface{})
	return out.Code, data
}

func (f *targetLabelContractFixture) snapshot(token string) map[string]interface{} {
	f.t.Helper()
	out := requestContractEnvelope(f.t, f.router, token, "/api/v1/network/snapshot", map[string]any{})
	if out.Code != 0 {
		f.t.Fatalf("snapshot: code %d (%s)", out.Code, out.Msg)
	}
	return out.Data.(map[string]interface{})
}

func snapshotTargetLabels(t *testing.T, snapshot map[string]interface{}, forwardID int64) map[int]bool {
	t.Helper()
	out := make(map[int]bool)
	for _, raw := range snapshot["segments"].([]interface{}) {
		seg := raw.(map[string]interface{})
		if contractValueAsInt64(seg["forwardId"]) != forwardID {
			continue
		}
		target := seg["target"].(map[string]interface{})
		index := valueAsInt(target["index"])
		out[index] = target["ixEntry"] == true
	}
	return out
}

func TestForwardTargetLabelAPIBasicContract(t *testing.T) {
	f := newTargetLabelContractFixture(t)
	forwardID := f.addForward(2, "alice", "alice rule", "198.51.100.160:20001", 10001)

	beforeSnapshot := f.snapshot(f.aliceToken)
	beforeTarget := snapshotTargetLabels(t, beforeSnapshot, forwardID)
	if beforeTarget[0] {
		t.Fatalf("newly created target must not have ixEntry: %v", beforeTarget)
	}
	var updatedBefore int64
	if err := f.repo.DB().Raw(`SELECT updated_time FROM forward WHERE id = ?`, forwardID).Row().Scan(&updatedBefore); err != nil {
		t.Fatalf("read updated_time: %v", err)
	}

	code, data := f.setLabel(f.aliceToken, forwardID, " 198.51.100.160:20001 ", true)
	if code != 0 {
		t.Fatalf("set target label ixEntry=true: code %d data=%v", code, data)
	}
	if data["forwardId"] != float64(forwardID) || data["ixEntry"] != true ||
		data["host"] != "198.51.100.160" || data["port"] != float64(20001) ||
		data["target"] != "198.51.100.160:20001" {
		t.Fatalf("unexpected response data: %v", data)
	}
	afterSnapshot := f.snapshot(f.aliceToken)
	if target := snapshotTargetLabels(t, afterSnapshot, forwardID); !target[0] {
		t.Fatalf("snapshot target should carry ixEntry=true, got %v", target)
	}
	if afterSnapshot["revision"] != beforeSnapshot["revision"] {
		t.Fatalf("descriptive label toggle must not change forwarding/probe revision: %v -> %v", beforeSnapshot["revision"], afterSnapshot["revision"])
	}
	if string(mustJSON(t, afterSnapshot["results"])) != string(mustJSON(t, beforeSnapshot["results"])) {
		t.Fatalf("descriptive label toggle must not change probe results")
	}
	var updatedAfter int64
	if err := f.repo.DB().Raw(`SELECT updated_time FROM forward WHERE id = ?`, forwardID).Row().Scan(&updatedAfter); err != nil {
		t.Fatalf("read updated_time: %v", err)
	}
	if updatedAfter != updatedBefore {
		t.Fatalf("label toggle must not modify forward config updated_time: %d -> %d", updatedBefore, updatedAfter)
	}

	// Idempotent mark and unmark.
	if code, _ := f.setLabel(f.aliceToken, forwardID, "198.51.100.160:20001", true); code != 0 {
		t.Fatalf("idempotent mark failed")
	}
	if target := snapshotTargetLabels(t, f.snapshot(f.aliceToken), forwardID); !target[0] {
		t.Fatalf("idempotent mark lost label: %v", target)
	}
	if code, _ := f.setLabel(f.aliceToken, forwardID, "198.51.100.160:20001", false); code != 0 {
		t.Fatalf("unmark failed")
	}
	if target := snapshotTargetLabels(t, f.snapshot(f.aliceToken), forwardID); target[0] {
		t.Fatalf("unmark should clear ixEntry, got %v", target)
	}
	if code, _ := f.setLabel(f.aliceToken, forwardID, "198.51.100.160:20001", false); code != 0 {
		t.Fatalf("idempotent unmark failed")
	}
}

func TestForwardTargetLabelMultiTargetPermissionsReplaceAndRestartContract(t *testing.T) {
	f := newTargetLabelContractFixture(t)
	aliceFwd := f.addForward(2, "alice", "alice multi", "198.51.100.160:20001,198.51.100.160:20002,198.51.100.170:20001", 10001)
	bobFwd := f.addForward(3, "bob", "bob same endpoint", "198.51.100.160:20002", 10002)

	if code, _ := f.setLabel(f.aliceToken, aliceFwd, "198.51.100.160:20002", true); code != 0 {
		t.Fatalf("alice mark failed")
	}
	targets := snapshotTargetLabels(t, f.snapshot(f.aliceToken), aliceFwd)
	if targets[0] || !targets[1] || targets[2] {
		t.Fatalf("expected only second target marked, got %v", targets)
	}
	if bobTargets := snapshotTargetLabels(t, f.snapshot(f.bobToken), bobFwd); bobTargets[0] {
		t.Fatalf("same endpoint on another rule must be independent: %v", bobTargets)
	}

	// Unauthorized user cannot modify another rule, and malformed/unconfigured target is rejected.
	if code, _ := f.setLabel(f.bobToken, aliceFwd, "198.51.100.160:20002", true); code == 0 {
		t.Fatal("bob must not mark alice's target")
	}
	if code, _ := f.setLabel(f.bobToken, aliceFwd, "198.51.100.160:20002", false); code == 0 {
		t.Fatal("bob must not unmark alice's target")
	}
	if code, _ := f.setLabel(f.bobToken, bobFwd, "198.51.100.160:9999", true); code == 0 {
		t.Fatal("unconfigured target must be rejected")
	}
	if code, _ := f.setLabel(f.bobToken, bobFwd, "198.51.100.160:20002,198.51.100.160:20003", true); code == 0 {
		t.Fatal("multi-target request must be rejected")
	}
	if targets := snapshotTargetLabels(t, f.snapshot(f.aliceToken), aliceFwd); targets[0] || !targets[1] || targets[2] {
		t.Fatalf("rejected requests must not change labels, got %v", targets)
	}
	if bobTargets := snapshotTargetLabels(t, f.snapshot(f.bobToken), bobFwd); bobTargets[0] {
		t.Fatalf("rejected requests must not mark bob's target: %v", bobTargets)
	}

	// Bob can mark the same configured endpoint on his own rule independently.
	if code, _ := f.setLabel(f.bobToken, bobFwd, "198.51.100.160:20002", true); code != 0 {
		t.Fatalf("bob mark own rule failed")
	}
	if bobTargets := snapshotTargetLabels(t, f.snapshot(f.bobToken), bobFwd); !bobTargets[0] {
		t.Fatalf("bob label missing: %v", bobTargets)
	}
	if targets := snapshotTargetLabels(t, f.snapshot(f.aliceToken), aliceFwd); targets[0] || !targets[1] || targets[2] {
		t.Fatalf("alice labels changed by bob: %v", targets)
	}

	// Same IP with a different port is independent on the same rule.
	if code, _ := f.setLabel(f.aliceToken, aliceFwd, "198.51.100.160:20001", true); code != 0 {
		t.Fatalf("alice mark other port failed")
	}
	if targets := snapshotTargetLabels(t, f.snapshot(f.aliceToken), aliceFwd); !targets[0] || !targets[1] || targets[2] {
		t.Fatalf("expected ports 20001 and 20002 marked only, got %v", targets)
	}
	if code, _ := f.setLabel(f.aliceToken, aliceFwd, "198.51.100.160:20001", false); code != 0 {
		t.Fatalf("alice unmark other port failed")
	}

	// Reorder keeps the label bound to host+port rather than list index.
	now := time.Now().UnixMilli()
	if err := f.repo.UpdateForward(aliceFwd, "alice multi", f.tunnelID, "198.51.100.170:20001,198.51.100.160:20002,198.51.100.160:20001", "round", now, 0, 0, 0); err != nil {
		t.Fatalf("reorder forward: %v", err)
	}
	if targets := snapshotTargetLabels(t, f.snapshot(f.aliceToken), aliceFwd); targets[0] || !targets[1] || targets[2] {
		t.Fatalf("reorder must preserve label on the same endpoint, got %v", targets)
	}

	// Replacing the target clears the old label; re-adding it later must not inherit.
	if err := f.repo.UpdateForward(aliceFwd, "alice multi", f.tunnelID, "198.51.100.170:20001,198.51.100.180:20002,198.51.100.160:20001", "round", now+1, 0, 0, 0); err != nil {
		t.Fatalf("replace target: %v", err)
	}
	if targets := snapshotTargetLabels(t, f.snapshot(f.aliceToken), aliceFwd); targets[0] || targets[1] || targets[2] {
		t.Fatalf("replaced target must not inherit label, got %v", targets)
	}
	if err := f.repo.UpdateForward(aliceFwd, "alice multi", f.tunnelID, "198.51.100.170:20001,198.51.100.160:20002,198.51.100.160:20001", "round", now+2, 0, 0, 0); err != nil {
		t.Fatalf("re-add target: %v", err)
	}
	if targets := snapshotTargetLabels(t, f.snapshot(f.aliceToken), aliceFwd); targets[0] || targets[1] || targets[2] {
		t.Fatalf("re-added target must not inherit deleted label, got %v", targets)
	}

	// Mark again and verify persistence across service restart.
	if code, _ := f.setLabel(f.aliceToken, aliceFwd, "198.51.100.160:20002", true); code != 0 {
		t.Fatalf("alice re-mark failed")
	}
	if err := f.repo.Close(); err != nil {
		t.Fatalf("close before restart: %v", err)
	}
	f.repo = nil
	reopened, err := repo.Open(f.dbPath)
	if err != nil {
		t.Fatalf("reopen after restart: %v", err)
	}
	f.repo = reopened
	f.reconnect()
	if targets := snapshotTargetLabels(t, f.snapshot(f.aliceToken), aliceFwd); targets[0] || !targets[1] || targets[2] {
		t.Fatalf("label did not persist across restart, got %v", targets)
	}
	if bobTargets := snapshotTargetLabels(t, f.snapshot(f.bobToken), bobFwd); !bobTargets[0] {
		t.Fatalf("bob label did not persist across restart: %v", bobTargets)
	}

	// Starting from a request without ixEntry (old client) remains valid: unknown field check
	// only applies to explicit malformed payloads; existing endpoints still accept old bodies.
	out := requestContractEnvelope(t, f.router, f.aliceToken, "/api/v1/forward/list", map[string]any{})
	if out.Code != 0 {
		t.Fatalf("old forward/list request broke: %+v", out)
	}
}
