package contract_test

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strconv"
	"testing"
	"time"

	"go-backend/internal/authtest"
	"go-backend/internal/http/response"
	"go-backend/internal/store/repo"
)

type portLinkFixture struct {
	router      http.Handler
	repo        *repo.Repository
	dbPath      string
	secret      string
	adminToken  string
	aliceToken  string
	bobToken    string
	aliceUp     int64
	aliceDown   int64
	bobUp       int64
	autoLinked  int64
	aliceUpNode int64
	aliceDnNode int64
	bobUpNode   int64
	autoNode    int64
	upTunnel    int64
	downTunnel  int64
}

func setupPortLinkFixture(t *testing.T) portLinkFixture {
	t.Helper()
	secret := "contract-jwt-secret"
	dbPath := filepath.Join(t.TempDir(), "contract-port-link.db")
	r, err := repo.Open(dbPath)
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}
	t.Cleanup(func() {
		_ = r.Close()
	})
	if err := r.SetUserMustChangePassword(1, false); err != nil {
		t.Fatalf("clear must_change_password: %v", err)
	}
	router := adminContractRouter(r, secret)
	now := time.Now().UnixMilli()

	insertNode := func(name, ip string) int64 {
		if err := r.DB().Exec(`
			INSERT INTO node(name, secret, server_ip, server_ip_v4, server_ip_v6, port, interface_name, version, created_time, updated_time, status, tcp_listen_addr, udp_listen_addr, inx)
			VALUES(?, ?, ?, ?, '', '30000-39999', '', 'v1', ?, ?, 1, '[::]', '[::]', 0)
		`, name, name+"-secret", ip, ip, now, now).Error; err != nil {
			t.Fatalf("insert node %s: %v", name, err)
		}
		return mustLastInsertID(t, r, name)
	}
	upNode := insertNode("node-120", "192.0.2.120")
	downNode := insertNode("node-150", "192.0.2.150")
	bobNode := insertNode("node-130", "192.0.2.130")
	autoNode := insertNode("node-140", "192.0.2.140")

	insertTunnel := func(name string, nodeID int64) int64 {
		if err := r.DB().Exec(`
			INSERT INTO tunnel(name,type,created_time,updated_time,status,in_ip,inx) VALUES (?,1,?,?,1,NULL,0)`, name, now, now).Error; err != nil {
			t.Fatalf("insert tunnel %s: %v", name, err)
		}
		id := mustLastInsertID(t, r, name)
		if err := r.DB().Exec(`INSERT INTO chain_tunnel(tunnel_id, chain_type, node_id, port, strategy, inx, protocol) VALUES(?, '1', ?, NULL, 'round', 1, '')`, id, nodeID).Error; err != nil {
			t.Fatalf("insert chain_tunnel %s: %v", name, err)
		}
		return id
	}
	upTunnel := insertTunnel("tunnel-120", upNode)
	downTunnel := insertTunnel("tunnel-150", downNode)
	bobTunnel := insertTunnel("tunnel-130", bobNode)
	autoTunnel := insertTunnel("tunnel-140", autoNode)

	insertForward := func(name string, tunnelID int64, remoteAddr string) int64 {
		if err := r.DB().Exec(`
			INSERT INTO forward(name, tunnel_id, remote_addr, strategy, in_flow, out_flow, created_time, updated_time, status, inx)
			VALUES(?, ?, ?, 'round', 0, 0, ?, ?, 1, 0)
		`, name, tunnelID, remoteAddr, now, now).Error; err != nil {
			t.Fatalf("insert forward %s: %v", name, err)
		}
		return mustLastInsertID(t, r, name)
	}
	aliceUp := insertForward("alice 120 -> 160", upTunnel, "198.51.100.160:20001")
	aliceDown := insertForward("alice 150 -> 50", downTunnel, "198.51.100.50:40001")
	bobUp := insertForward("bob 130 -> 170", bobTunnel, "198.51.100.170:20001")
	// autoLinked targets aliceDown's entry, so its target already has an automatic link.
	autoLinked := insertForward("admin auto -> alice down", autoTunnel, "192.0.2.150:30001")

	insertPort := func(forwardID, nodeID int64, port int) {
		if err := r.DB().Exec(`INSERT INTO forward_port(forward_id, node_id, port) VALUES(?, ?, ?)`, forwardID, nodeID, port).Error; err != nil {
			t.Fatalf("insert forward_port: %v", err)
		}
	}
	insertPort(aliceUp, upNode, 10001)
	insertPort(aliceDown, downNode, 30001)
	insertPort(bobUp, bobNode, 10002)
	insertPort(autoLinked, autoNode, 10003)

	token := func(userID int64) string {
		value, err := authtest.Session(r, userID, secret)
		if err != nil {
			t.Fatalf("session %d: %v", userID, err)
		}
		return value
	}
	return portLinkFixture{
		router:      router,
		repo:        r,
		dbPath:      dbPath,
		secret:      secret,
		adminToken:  token(1),
		aliceToken:  token(1),
		bobToken:    token(1),
		aliceUp:     aliceUp,
		aliceDown:   aliceDown,
		bobUp:       bobUp,
		autoLinked:  autoLinked,
		aliceUpNode: upNode,
		aliceDnNode: downNode,
		bobUpNode:   bobNode,
		autoNode:    autoNode,
		upTunnel:    upTunnel,
		downTunnel:  downTunnel,
	}
}

func entryID(forwardID, nodeID int64, port int) string {
	return "f" + strconv.FormatInt(forwardID, 10) + "-n" + strconv.FormatInt(nodeID, 10) + "-p" + strconv.Itoa(port)
}

func (f portLinkFixture) snapshot(t *testing.T, token string) map[string]interface{} {
	t.Helper()
	out := requestContractEnvelope(t, f.router, token, "/api/v1/network/snapshot", map[string]any{})
	if out.Code != 0 {
		t.Fatalf("snapshot code %d (%s)", out.Code, out.Msg)
	}
	return out.Data.(map[string]interface{})
}

func (f portLinkFixture) candidates(t *testing.T, token string, body map[string]any) (int, map[string]interface{}) {
	t.Helper()
	out := requestContractEnvelope(t, f.router, token, "/api/v1/network/port-link/candidates", body)
	data, _ := out.Data.(map[string]interface{})
	return out.Code, data
}

func (f portLinkFixture) createLink(t *testing.T, token string, body map[string]any) (int, map[string]interface{}) {
	t.Helper()
	out := requestContractEnvelope(t, f.router, token, "/api/v1/network/port-link/create", body)
	data, _ := out.Data.(map[string]interface{})
	return out.Code, data
}

func (f portLinkFixture) deleteLink(t *testing.T, token string, body map[string]any) int {
	t.Helper()
	out := requestContractEnvelope(t, f.router, token, "/api/v1/network/port-link/delete", body)
	return out.Code
}

func manualLinks(data map[string]interface{}) []map[string]interface{} {
	rawLinks, _ := data["links"].([]interface{})
	out := make([]map[string]interface{}, 0)
	for _, raw := range rawLinks {
		link := raw.(map[string]interface{})
		if link["source"] == "manual" {
			out = append(out, link)
		}
	}
	return out
}

func TestNetworkPortLinkMarkSnapshotDeleteAndPermissions(t *testing.T) {
	f := setupPortLinkFixture(t)
	upstreamSegmentID := entryID(f.aliceUp, f.aliceUpNode, 10001) + "-t0-ip:198.51.100.160:20001"
	downstreamEntryID := entryID(f.aliceDown, f.aliceDnNode, 30001)

	before := f.snapshot(t, f.adminToken)
	if got := len(manualLinks(before)); got != 0 {
		t.Fatalf("expected no manual links before marking, got %d", got)
	}
	beforeResults, _ := json.Marshal(before["results"])

	// Candidates are limited to rules the actor may operate, and exclude the upstream rule itself.
	code, data := f.candidates(t, f.aliceToken, map[string]any{"upstreamForwardId": f.aliceUp})
	if code != 0 {
		t.Fatalf("alice candidates code %d", code)
	}
	targets, _ := data["targets"].([]interface{})
	if len(targets) != 1 {
		t.Fatalf("expected one target for upstream rule, got %v", data["targets"])
	}
	target := targets[0].(map[string]interface{})
	if target["raw"] != "198.51.100.160:20001" || target["port"] != float64(20001) {
		t.Fatalf("unexpected target info: %v", target)
	}
	candidates, _ := data["candidates"].([]interface{})
	foundDownstream := false
	for _, raw := range candidates {
		candidate := raw.(map[string]interface{})
		if candidate["forwardId"] == float64(f.aliceUp) {
			t.Fatalf("candidates must exclude the upstream rule itself: %v", candidate)
		}
		if candidate["entryId"] == downstreamEntryID {
			foundDownstream = true
		}
	}
	if !foundDownstream {
		t.Fatalf("single admin should see the downstream entry as candidate, got %v", candidates)
	}

	// Alice marks her external target to her downstream entry.
	code, created := f.createLink(t, f.aliceToken, map[string]any{
		"upstreamForwardId":   f.aliceUp,
		"upstreamTargetIndex": 0,
		"downstreamEntryId":   downstreamEntryID,
	})
	if code != 0 {
		t.Fatalf("alice create mark code %d", code)
	}
	markerID := contractValueAsInt64(created["id"])
	if markerID <= 0 {
		t.Fatalf("expected positive marker id, got %v", created)
	}

	after := f.snapshot(t, f.adminToken)
	links := manualLinks(after)
	if len(links) != 1 {
		t.Fatalf("expected one manual link, got %v", after["links"])
	}
	link := links[0]
	if link["upstreamSegmentId"] != upstreamSegmentID || link["entryId"] != downstreamEntryID ||
		contractValueAsInt64(link["forwardId"]) != f.aliceDown ||
		contractValueAsInt64(link["markerId"]) != markerID ||
		contractValueAsInt64(link["upstreamForwardId"]) != f.aliceUp ||
		link["upstreamTargetIndex"] != float64(0) ||
		link["upstreamTarget"] != "198.51.100.160:20001" ||
		link["source"] != "manual" {
		t.Fatalf("unexpected manual link payload: %v", link)
	}
	// The real segment keeps its automatic state and results are untouched.
	segments := after["segments"].([]interface{})
	foundTerminal := false
	for _, raw := range segments {
		seg := raw.(map[string]interface{})
		if seg["id"] == upstreamSegmentID {
			if seg["linkState"] != "terminal" {
				t.Fatalf("manual marking must not rewrite automatic linkState: %v", seg)
			}
			foundTerminal = true
		}
	}
	if !foundTerminal {
		t.Fatal("upstream segment missing after marking")
	}
	afterResults, _ := json.Marshal(after["results"])
	if string(beforeResults) != string(afterResults) {
		t.Fatalf("marking must not change segment results:\nbefore=%s\nafter=%s", beforeResults, afterResults)
	}

	// The single administrator sees the link in the snapshot.
	aliceSnap := f.snapshot(t, f.adminToken)
	if len(manualLinks(aliceSnap)) != 1 {
		t.Fatalf("admin should see manual link, got %v", aliceSnap["links"])
	}

	// One target may only point to one downstream entry (no one-to-many).
	if code, _ := f.createLink(t, f.adminToken, map[string]any{
		"upstreamForwardId":   f.aliceUp,
		"upstreamTargetIndex": 0,
		"downstreamEntryId":   entryID(f.autoLinked, f.autoNode, 10003),
	}); code == 0 {
		t.Fatal("one target must not be marked to a second downstream entry")
	}

	// Admin delete restores two independent paths.
	if code := f.deleteLink(t, f.adminToken, map[string]any{"id": markerID}); code != 0 {
		t.Fatalf("alice delete mark code %d", code)
	}
	restored := f.snapshot(t, f.adminToken)
	if len(manualLinks(restored)) != 0 {
		t.Fatalf("manual link must disappear after delete, got %v", restored["links"])
	}
}

func TestNetworkPortLinkRejectsInvalidRelations(t *testing.T) {
	f := setupPortLinkFixture(t)
	upEntry := entryID(f.aliceUp, f.aliceUpNode, 10001)
	downEntry := entryID(f.aliceDown, f.aliceDnNode, 30001)
	bobEntry := entryID(f.bobUp, f.bobUpNode, 10002)
	autoEntry := entryID(f.autoLinked, f.autoNode, 10003)

	// Self-link.
	if code, _ := f.createLink(t, f.adminToken, map[string]any{
		"upstreamForwardId":   f.aliceUp,
		"upstreamTargetIndex": 0,
		"downstreamEntryId":   upEntry,
	}); code == 0 {
		t.Fatal("self-link must be rejected")
	}
	// Existing automatic link must not be overridden.
	if code, _ := f.createLink(t, f.adminToken, map[string]any{
		"upstreamForwardId":   f.autoLinked,
		"upstreamTargetIndex": 0,
		"downstreamEntryId":   bobEntry,
	}); code == 0 {
		t.Fatal("overriding an automatic link must be rejected")
	}
	if code, data := f.candidates(t, f.adminToken, map[string]any{
		"upstreamForwardId":   f.autoLinked,
		"upstreamTargetIndex": 0,
	}); code != 0 || len(data["candidates"].([]interface{})) != 0 {
		t.Fatalf("auto-linked target must not offer manual candidates: code=%d data=%v", code, data)
	}
	_ = autoEntry
	// Unknown target / malformed entry.
	if code, _ := f.createLink(t, f.adminToken, map[string]any{
		"upstreamForwardId":   f.aliceUp,
		"upstreamTargetIndex": 4,
		"downstreamEntryId":   downEntry,
	}); code == 0 {
		t.Fatal("unknown target index must be rejected")
	}
	if code, _ := f.createLink(t, f.adminToken, map[string]any{
		"upstreamForwardId":   f.aliceUp,
		"upstreamTargetIndex": 0,
		"downstreamEntryId":   "not-an-entry",
	}); code == 0 {
		t.Fatal("malformed entry id must be rejected")
	}
	// Duplicate marker for the same target.
	if code, _ := f.createLink(t, f.adminToken, map[string]any{
		"upstreamForwardId":   f.aliceUp,
		"upstreamTargetIndex": 0,
		"downstreamEntryId":   downEntry,
	}); code != 0 {
		t.Fatalf("initial marker failed: code %d", code)
	}
	if code, _ := f.createLink(t, f.adminToken, map[string]any{
		"upstreamForwardId":   f.aliceUp,
		"upstreamTargetIndex": 0,
		"downstreamEntryId":   bobEntry,
	}); code == 0 {
		t.Fatal("duplicate/one-to-many marker must be rejected")
	}
	// Cycle: B -> A entry after A -> B entry already exists.
	if code, _ := f.createLink(t, f.adminToken, map[string]any{
		"upstreamForwardId":   f.aliceDown,
		"upstreamTargetIndex": 0,
		"downstreamEntryId":   upEntry,
	}); code == 0 {
		t.Fatal("cycle-forming marker must be rejected")
	}
}

func TestNetworkPortLinkRequiresAuth(t *testing.T) {
	f := setupPortLinkFixture(t)
	for _, path := range []string{
		"/api/v1/network/port-link/candidates",
		"/api/v1/network/port-link/create",
		"/api/v1/network/port-link/delete",
	} {
		req := httptest.NewRequest(http.MethodPost, path, bytes.NewBufferString(`{}`))
		res := httptest.NewRecorder()
		f.router.ServeHTTP(res, req)
		var out response.R
		if err := json.NewDecoder(res.Body).Decode(&out); err != nil {
			t.Fatal(err)
		}
		if out.Code == 0 {
			t.Fatalf("%s must require authentication", path)
		}
	}
}

// Keep imports used if helper names change during refactors.
var _ = authtest.Session
var _ = time.Now
