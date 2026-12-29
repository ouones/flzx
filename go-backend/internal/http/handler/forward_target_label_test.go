package handler

import (
	"sync/atomic"
	"testing"

	"go-backend/internal/store/model"
	"go-backend/internal/ws"
)

func TestForwardTargetLabelSetRejectsWhileRuleSaving(t *testing.T) {
	a, router, token := setupForwardReconciliation(t, nil)
	label := &model.ForwardTargetLabel{
		ForwardID: 31, TargetHost: "192.0.2.1", TargetPort: 80,
		CreatedBy: 1, CreatedTime: 100,
	}
	if err := a.h.repo.CreateForwardTargetLabel(label); err != nil {
		t.Fatalf("create label: %v", err)
	}
	a.h.forwardUpdates.Store(int64(31), struct{}{})
	defer a.h.forwardUpdates.Delete(int64(31))

	body := map[string]any{
		"forwardId": 31, "target": "192.0.2.1:80", "ixEntry": false,
	}
	res := postJSON(t, router, token, "/api/v1/forward/target-label/set", body)
	if res.Code == 0 || res.Msg != errForwardSaveBusy.Error() {
		t.Fatalf("expected save-busy rejection, got %+v", res)
	}
	rows, err := a.h.repo.ListNetworkForwardTargetLabels([]int64{31})
	if err != nil || len(rows) != 1 || rows[0].ID != label.ID {
		t.Fatalf("busy window must not change target labels: rows=%+v err=%v", rows, err)
	}

	a.h.forwardUpdates.Delete(int64(31))
	res = postJSON(t, router, token, "/api/v1/forward/target-label/set", body)
	if res.Code != 0 {
		t.Fatalf("unmark after busy window failed: %+v", res)
	}
	rows, err = a.h.repo.ListNetworkForwardTargetLabels([]int64{31})
	if err != nil || len(rows) != 0 {
		t.Fatalf("unmark after busy window should clear label: rows=%+v err=%v", rows, err)
	}
}

func TestForwardTargetLabelSetChecksOwnershipBeforeReportingBusy(t *testing.T) {
	f := newNetworkDomainFixture(t)
	id := f.addForward(1, "admin", "admin target", f.tunnelAdmin, "192.0.2.20:443", f.nodeAdmin, 31002)
	f.h.forwardUpdates.Store(id, struct{}{})
	t.Cleanup(func() { f.h.forwardUpdates.Delete(id) })

	res := postJSON(t, f.router, f.userToken, "/api/v1/forward/target-label/set", map[string]any{
		"forwardId": id, "target": "192.0.2.20:443", "ixEntry": true,
	})
	if res.Code != 403 {
		t.Fatalf("expected ownership rejection while the rule saves, got %+v", res)
	}
}

func TestForwardUpdateDeployFailureRestoresTargetLabels(t *testing.T) {
	var failApply atomic.Bool
	a, router, token := setupForwardReconciliation(t, func(cmd cleanupAgentCommand) ws.CommandResult {
		if failApply.Load() && cmd.Type == "KernelApply" {
			return ws.CommandResult{Message: "rejected"}
		}
		return ws.CommandResult{Success: true}
	})
	label := &model.ForwardTargetLabel{
		ForwardID: 31, TargetHost: "192.0.2.1", TargetPort: 80,
		CreatedBy: 1, CreatedTime: 100,
	}
	if err := a.h.repo.CreateForwardTargetLabel(label); err != nil {
		t.Fatalf("create label: %v", err)
	}
	checkLabel := func() {
		t.Helper()
		rows, err := a.h.repo.ListNetworkForwardTargetLabels([]int64{31})
		if err != nil {
			t.Fatal(err)
		}
		if len(rows) != 1 || rows[0].ID != label.ID {
			t.Fatalf("expected label %d to remain, got %+v", label.ID, rows)
		}
		snap, err := a.h.buildNetworkSnapshot(1, 0, nil)
		if err != nil {
			t.Fatal(err)
		}
		found := false
		for _, seg := range snap.Segments {
			if seg.ForwardID == 31 && seg.Target.IXEntry {
				found = true
			}
		}
		if !found {
			t.Fatalf("snapshot lost target label after rollback")
		}
	}
	checkLabel()
	failApply.Store(true)
	res := postJSON(t, router, token, "/api/v1/forward/update", map[string]any{
		"id":         31,
		"remoteAddr": "192.0.2.9:80",
	})
	if res.Code == 0 {
		t.Fatalf("expected deploy failure, got %+v", res)
	}
	forward, err := a.h.getForwardRecord(31)
	if err != nil || forward.RemoteAddr != "192.0.2.1:80" {
		t.Fatalf("forward target not rolled back: %+v err=%v", forward, err)
	}
	checkLabel()
}
