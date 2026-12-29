package contract_test

import (
	"testing"
	"time"

	"go-backend/internal/authtest"
	httpserver "go-backend/internal/http"
	"go-backend/internal/http/handler"
	"go-backend/internal/http/middleware"
	"go-backend/internal/store/repo"
)

func seedSecondAliceUpstream(t *testing.T, f portLinkFixture) int64 {
	t.Helper()
	now := time.Now().UnixMilli()
	if err := f.repo.DB().Exec(`
		INSERT INTO forward(user_id, user_name, name, tunnel_id, remote_addr, strategy, in_flow, out_flow, created_time, updated_time, status, inx)
		VALUES(2, 'alice', 'alice 130 -> 170', ?, '198.51.100.170:20001', 'round', 0, 0, ?, ?, 1, 0)
	`, f.upTunnel, now, now).Error; err != nil {
		t.Fatalf("insert second alice upstream: %v", err)
	}
	id := mustLastInsertID(t, f.repo, "second alice upstream")
	if err := f.repo.DB().Exec(`INSERT INTO forward_port(forward_id, node_id, port) VALUES(?, ?, ?)`, id, f.aliceUpNode, 10004).Error; err != nil {
		t.Fatalf("insert second alice port: %v", err)
	}
	return id
}

func TestNetworkPortLinkSharedDownstreamMultiToOneAndLifecycleContract(t *testing.T) {
	f := setupPortLinkFixture(t)
	aliceUp2 := seedSecondAliceUpstream(t, f)
	downEntry := entryID(f.aliceDown, f.aliceDnNode, 30001)

	code1, created1 := f.createLink(t, f.aliceToken, map[string]any{
		"upstreamForwardId":   f.aliceUp,
		"upstreamTargetIndex": 0,
		"downstreamEntryId":   downEntry,
	})
	if code1 != 0 {
		t.Fatalf("first shared marker failed: code %d data=%v", code1, created1)
	}
	code2, created2 := f.createLink(t, f.aliceToken, map[string]any{
		"upstreamForwardId":   aliceUp2,
		"upstreamTargetIndex": 0,
		"downstreamEntryId":   downEntry,
	})
	if code2 != 0 {
		t.Fatalf("second shared marker failed: code %d data=%v", code2, created2)
	}
	marker1 := contractValueAsInt64(created1["id"])
	marker2 := contractValueAsInt64(created2["id"])

	snap := f.snapshot(t, f.aliceToken)
	links := manualLinks(snap)
	if len(links) != 2 {
		t.Fatalf("expected two manual links sharing one downstream, got %v", links)
	}
	seenUpstream := map[string]bool{}
	for _, link := range links {
		if link["entryId"] != downEntry {
			t.Fatalf("expected shared downstream %s, got %v", downEntry, link)
		}
		seenUpstream[contractValueAsString(link["upstreamSegmentId"])] = true
	}
	if len(seenUpstream) != 2 {
		t.Fatalf("expected two distinct upstream segments, got %v", seenUpstream)
	}
	segments := snap["segments"].([]interface{})
	downstreamSegments := 0
	for _, raw := range segments {
		seg := raw.(map[string]interface{})
		if seg["entry"].(map[string]interface{})["id"] == downEntry {
			downstreamSegments++
		}
	}
	if downstreamSegments != 1 {
		t.Fatalf("shared downstream segment should appear once, got %d", downstreamSegments)
	}

	// Removing one marker must leave the other shared path intact.
	if code := f.deleteLink(t, f.aliceToken, map[string]any{"id": marker1}); code != 0 {
		t.Fatalf("delete first marker code %d", code)
	}
	remaining := manualLinks(f.snapshot(t, f.aliceToken))
	if len(remaining) != 1 || contractValueAsInt64(remaining[0]["markerId"]) != marker2 || remaining[0]["entryId"] != downEntry {
		t.Fatalf("unexpected remaining links after removing one: %v", remaining)
	}
	if code := f.deleteLink(t, f.aliceToken, map[string]any{"id": marker2}); code != 0 {
		t.Fatalf("delete second marker code %d", code)
	}
	if got := manualLinks(f.snapshot(t, f.aliceToken)); len(got) != 0 {
		t.Fatalf("expected all markers cleared, got %v", got)
	}

	// Rename keeps markers; replacing only one upstream target or changing the
	// selected downstream port only clears the marker it affects.
	_, c1 := f.createLink(t, f.aliceToken, map[string]any{
		"upstreamForwardId":   f.aliceUp,
		"upstreamTargetIndex": 0,
		"downstreamEntryId":   downEntry,
	})
	_, c2 := f.createLink(t, f.aliceToken, map[string]any{
		"upstreamForwardId":   aliceUp2,
		"upstreamTargetIndex": 0,
		"downstreamEntryId":   downEntry,
	})
	keptTargetMarker := contractValueAsInt64(c1["id"])
	replacedTargetMarker := contractValueAsInt64(c2["id"])
	if err := f.repo.UpdateForward(aliceUp2, "alice renamed", f.upTunnel, "198.51.100.170:20001", "round", time.Now().UnixMilli(), 0, 0, 0); err != nil {
		t.Fatalf("rename forward: %v", err)
	}
	if links := manualLinks(f.snapshot(t, f.aliceToken)); len(links) != 2 {
		t.Fatalf("rename must keep both markers, got %v", links)
	}
	if err := f.repo.UpdateForward(aliceUp2, "alice renamed", f.upTunnel, "198.51.100.171:20003", "round", time.Now().UnixMilli(), 0, 0, 0); err != nil {
		t.Fatalf("replace upstream target: %v", err)
	}
	links = manualLinks(f.snapshot(t, f.aliceToken))
	if len(links) != 1 || contractValueAsInt64(links[0]["markerId"]) != keptTargetMarker || contractValueAsInt64(links[0]["markerId"]) == replacedTargetMarker {
		t.Fatalf("replacing one target must keep only the unaffected marker: %v", links)
	}
	if err := f.repo.ReplaceForwardPorts(f.aliceDown, []struct {
		NodeID int64
		Port   int
		InIP   string
	}{{NodeID: f.aliceDnNode, Port: 30002}}); err != nil {
		t.Fatalf("replace downstream ports: %v", err)
	}
	if links := manualLinks(f.snapshot(t, f.aliceToken)); len(links) != 0 {
		t.Fatalf("changing selected downstream port must clear affected marker, got %v", links)
	}
}

func TestNetworkPortLinkPermissionChangesContract(t *testing.T) {
	f := setupPortLinkFixture(t)
	downEntry := entryID(f.aliceDown, f.aliceDnNode, 30001)
	code, created := f.createLink(t, f.adminToken, map[string]any{
		"upstreamForwardId":   f.aliceUp,
		"upstreamTargetIndex": 0,
		"downstreamEntryId":   downEntry,
	})
	if code != 0 {
		t.Fatalf("admin cross-owner marker failed: code %d data=%v", code, created)
	}
	markerID := contractValueAsInt64(created["id"])

	if got := manualLinks(f.snapshot(t, f.aliceToken)); len(got) != 1 {
		t.Fatalf("alice should see marker while owning both sides, got %v", got)
	}
	if got := manualLinks(f.snapshot(t, f.bobToken)); len(got) != 0 {
		t.Fatalf("bob must not see marker for hidden endpoints, got %v", got)
	}

	// Transfer the upstream rule away from Alice: neither single-side owner may
	// see or delete the relationship, while admin keeps full visibility.
	if err := f.repo.DB().Exec(`UPDATE forward SET user_id = 3, user_name = 'bob' WHERE id = ?`, f.aliceUp).Error; err != nil {
		t.Fatalf("transfer upstream ownership: %v", err)
	}
	if got := manualLinks(f.snapshot(t, f.aliceToken)); len(got) != 0 {
		t.Fatalf("alice must lose marker after upstream transfer, got %v", got)
	}
	if got := manualLinks(f.snapshot(t, f.bobToken)); len(got) != 0 {
		t.Fatalf("bob must not see marker without downstream ownership, got %v", got)
	}
	if got := manualLinks(f.snapshot(t, f.adminToken)); len(got) != 1 {
		t.Fatalf("admin must still see marker, got %v", got)
	}
	if code := f.deleteLink(t, f.aliceToken, map[string]any{"id": markerID}); code == 0 {
		t.Fatal("alice must not delete marker after losing upstream ownership")
	}
	if code := f.deleteLink(t, f.bobToken, map[string]any{"id": markerID}); code == 0 {
		t.Fatal("bob must not delete marker without owning both sides")
	}
	if code, data := f.candidates(t, f.bobToken, map[string]any{"upstreamForwardId": f.aliceUp}); code != 0 {
		t.Fatalf("bob candidates for new upstream failed: code %d data=%v", code, data)
	} else {
		for _, raw := range data["candidates"].([]interface{}) {
			if raw.(map[string]interface{})["entryId"] == downEntry {
				t.Fatalf("bob candidates leaked alice downstream entry: %v", raw)
			}
		}
	}
	if code, _ := f.candidates(t, f.aliceToken, map[string]any{"upstreamForwardId": f.aliceUp}); code == 0 {
		t.Fatal("alice must lose candidate access after transfer")
	}
	if code := f.deleteLink(t, f.adminToken, map[string]any{"id": markerID}); code != 0 {
		t.Fatalf("admin delete marker code %d", code)
	}
}

func TestNetworkPortLinkCleanupPersistsAndStartupCleansStaleContract(t *testing.T) {
	f := setupPortLinkFixture(t)
	aliceUp2 := seedSecondAliceUpstream(t, f)
	downEntry := entryID(f.aliceDown, f.aliceDnNode, 30001)
	_, createdKeep := f.createLink(t, f.aliceToken, map[string]any{
		"upstreamForwardId":   f.aliceUp,
		"upstreamTargetIndex": 0,
		"downstreamEntryId":   downEntry,
	})
	keepID := contractValueAsInt64(createdKeep["id"])
	if code, data := f.createLink(t, f.aliceToken, map[string]any{
		"upstreamForwardId":   aliceUp2,
		"upstreamTargetIndex": 0,
		"downstreamEntryId":   downEntry,
	}); code != 0 {
		t.Fatalf("second restart marker failed: code %d data=%v", code, data)
	}
	_, createdStale := f.createLink(t, f.adminToken, map[string]any{
		"upstreamForwardId":   f.bobUp,
		"upstreamTargetIndex": 0,
		"downstreamEntryId":   downEntry,
	})
	staleID := contractValueAsInt64(createdStale["id"])

	// Normal mutation cleanup must be durable across restart.
	if err := f.repo.UpdateForward(aliceUp2, "alice renamed", f.upTunnel, "198.51.100.171:20003", "round", time.Now().UnixMilli(), 0, 0, 0); err != nil {
		t.Fatalf("replace upstream target: %v", err)
	}
	// Simulate a crash/direct database edit that leaves a stale marker for the
	// startup reconciliation path.
	if err := f.repo.DB().Exec(`UPDATE forward SET remote_addr = '198.51.100.172:20004' WHERE id = ?`, f.bobUp).Error; err != nil {
		t.Fatalf("corrupt bob target: %v", err)
	}
	if err := f.repo.Close(); err != nil {
		t.Fatalf("close repo: %v", err)
	}

	reopened, err := repo.Open(f.dbPath)
	if err != nil {
		t.Fatalf("reopen sqlite: %v", err)
	}
	t.Cleanup(func() { _ = reopened.Close() })
	rows, err := reopened.ListNetworkForwardPortLinks(nil)
	if err != nil {
		t.Fatalf("list links after restart: %v", err)
	}
	if len(rows) != 1 || rows[0].ID != keepID || rows[0].ID == staleID {
		t.Fatalf("expected only valid marker %d after restart, got %+v", keepID, rows)
	}
	router := httpserver.NewRouter(handler.New(reopened, f.secret), f.secret, middleware.OriginPolicy{})
	adminToken, err := authtest.Session(reopened, 1, f.secret)
	if err != nil {
		t.Fatalf("admin session after restart: %v", err)
	}
	out := requestContractEnvelope(t, router, adminToken, "/api/v1/network/snapshot", map[string]any{})
	if out.Code != 0 {
		t.Fatalf("snapshot after restart code %d (%s)", out.Code, out.Msg)
	}
	data := out.Data.(map[string]interface{})
	links := manualLinks(data)
	if len(links) != 1 || contractValueAsInt64(links[0]["markerId"]) != keepID || links[0]["entryId"] != downEntry {
		t.Fatalf("unexpected markers after restart: %v", links)
	}
}
