package handler

import (
	"sync/atomic"
	"testing"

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
