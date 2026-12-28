package handler

import (
	"context"
	"encoding/json"
	"fmt"
	"testing"
	"time"

	"go-backend/internal/ws"
)

type latencySchedulerPingRequest struct {
	IP      string `json:"ip"`
	Port    int    `json:"port"`
	Count   int    `json:"count"`
	Timeout int    `json:"timeout"`
}

func TestLatencySchedulerUsesRealAuthorizedCatalogAndDefaultValidation(t *testing.T) {
	var pings []latencySchedulerPingRequest
	a := newCleanupAgentWithReply(t, func(command cleanupAgentCommand) ws.CommandResult {
		if command.Type != "TcpPing" {
			return ws.CommandResult{Success: true}
		}
		var req latencySchedulerPingRequest
		if err := json.Unmarshal(command.Data, &req); err != nil {
			t.Errorf("decode TcpPing: %v", err)
		}
		pings = append(pings, req)
		return ws.CommandResult{
			Success: true,
			Data: map[string]interface{}{
				"success": true, "averageTime": 4.5, "packetLoss": 0,
			},
		}
	})
	nowMs := time.Now().UnixMilli()
	if err := a.h.repo.DB().Exec(`
		INSERT INTO tunnel(id, name, traffic_ratio, type, flow, created_time, updated_time, status, in_ip, inx)
		VALUES(50, 'lat-sched-tunnel', 1.0, 1, 1, ?, ?, 1, NULL, 0)
	`, nowMs, nowMs).Error; err != nil {
		t.Fatalf("insert tunnel: %v", err)
	}
	if err := a.h.repo.DB().Exec(`INSERT INTO chain_tunnel(tunnel_id, chain_type, node_id, port, strategy, inx, protocol) VALUES(50, '1', 1, NULL, 'round', 1, '')`).Error; err != nil {
		t.Fatalf("insert chain: %v", err)
	}
	if err := a.h.repo.DB().Exec(`
		INSERT INTO forward(id, user_id, user_name, name, tunnel_id, remote_addr, strategy, in_flow, out_flow, created_time, updated_time, status, inx)
		VALUES(60, 1, 'admin_user', 'lat-sched-forward', 50, '203.0.113.5:443', 'round', 0, 0, ?, ?, 1, 0)
	`, nowMs, nowMs).Error; err != nil {
		t.Fatalf("insert forward: %v", err)
	}
	if err := a.h.repo.DB().Exec(`INSERT INTO forward_port(forward_id, node_id, port) VALUES(60, 1, 31001)`).Error; err != nil {
		t.Fatalf("insert forward_port: %v", err)
	}

	svc := a.h.ensureLatency()
	current := time.UnixMilli(30_000_000)
	svc.now = func() time.Time { return current }
	key := latencyProbeKey{SourceNodeID: 1, TargetIP: "203.0.113.5", TargetPort: 443, Protocol: "tcp"}
	offset := key.stableOffset(180 * time.Second)

	svc.tick(context.Background(), current)
	waitLatencyIdle(t, svc)
	if len(pings) != 0 {
		t.Fatalf("scheduler probed before staggered due time: %d", len(pings))
	}
	current = current.Add(offset)
	svc.tick(context.Background(), current)
	waitLatencyIdle(t, svc)
	if len(pings) != 1 || pings[0].Count != 1 || pings[0].IP != "203.0.113.5" || pings[0].Port != 443 {
		t.Fatalf("expected one count=1 probe from real snapshot catalog, got %+v", pings)
	}
	snap, err := a.h.buildNetworkSnapshot(1, 0, nil)
	if err != nil {
		t.Fatalf("snapshot: %v", err)
	}
	if len(snap.Segments) != 1 {
		t.Fatalf("expected one segment, got %d", len(snap.Segments))
	}
	svcResult := svc.segmentResult(latencySegment{
		ID:        snap.Segments[0].ID,
		ForwardID: 60,
		UserID:    1,
		TunnelID:  50,
		Key:       key,
	}, current, 180)
	if svcResult.Status != latencyStatusOK || svcResult.LatencyMs == nil || *svcResult.LatencyMs != 4.5 {
		t.Fatalf("expected scheduled probe result ok 4.5, got %+v", svcResult)
	}
	segID := fmt.Sprintf("f60-n1-p31001-t0-ip:203.0.113.5:443")
	if snap.Segments[0].ID != segID {
		t.Fatalf("unexpected segment id: %s", snap.Segments[0].ID)
	}
}

func TestLatencySchedulerStopsForExhaustedQuotaAndResumesWithFreshResult(t *testing.T) {
	var pings []latencySchedulerPingRequest
	a := newCleanupAgentWithReply(t, func(command cleanupAgentCommand) ws.CommandResult {
		if command.Type != "TcpPing" {
			return ws.CommandResult{Success: true}
		}
		var req latencySchedulerPingRequest
		if err := json.Unmarshal(command.Data, &req); err != nil {
			t.Errorf("decode TcpPing: %v", err)
		}
		pings = append(pings, req)
		return ws.CommandResult{
			Success: true,
			Data: map[string]interface{}{
				"success": true, "averageTime": 6.5, "packetLoss": 0,
			},
		}
	})
	nowMs := time.Now().UnixMilli()
	if err := a.h.repo.DB().Exec(`
		INSERT INTO user(id, user, pwd, role_id, exp_time, flow, flow_mib, in_flow, out_flow, flow_reset_time, num, created_time, updated_time, status)
		VALUES(2, 'lat_quota_user', 'unused', 1, 2727251700000, 0, 1, 1048576, 0, 1, 100, ?, ?, 1)
	`, nowMs, nowMs).Error; err != nil {
		t.Fatalf("insert user: %v", err)
	}
	if err := a.h.repo.DB().Exec(`
		INSERT INTO tunnel(id, name, traffic_ratio, type, flow, created_time, updated_time, status, in_ip, inx)
		VALUES(50, 'lat-quota-tunnel', 1.0, 1, 1, ?, ?, 1, NULL, 0)
	`, nowMs, nowMs).Error; err != nil {
		t.Fatalf("insert tunnel: %v", err)
	}
	if err := a.h.repo.DB().Exec(`INSERT INTO chain_tunnel(tunnel_id, chain_type, node_id, port, strategy, inx, protocol) VALUES(50, '1', 1, NULL, 'round', 1, '')`).Error; err != nil {
		t.Fatalf("insert chain: %v", err)
	}
	if err := a.h.repo.DB().Exec(`
		INSERT INTO user_tunnel(user_id, tunnel_id, num, flow, flow_mib, in_flow, out_flow, flow_reset_time, exp_time, status)
		VALUES(2, 50, 10, 0, 0, 0, 0, 1, 2727251700000, 1)
	`).Error; err != nil {
		t.Fatalf("insert grant: %v", err)
	}
	if err := a.h.repo.DB().Exec(`
		INSERT INTO forward(id, user_id, user_name, name, tunnel_id, remote_addr, strategy, in_flow, out_flow, created_time, updated_time, status, inx)
		VALUES(60, 2, 'lat_quota_user', 'lat-quota-forward', 50, '203.0.113.5:443', 'round', 0, 0, ?, ?, 1, 0)
	`, nowMs, nowMs).Error; err != nil {
		t.Fatalf("insert forward: %v", err)
	}
	if err := a.h.repo.DB().Exec(`INSERT INTO forward_port(forward_id, node_id, port) VALUES(60, 1, 31001)`).Error; err != nil {
		t.Fatalf("insert forward_port: %v", err)
	}

	svc := a.h.ensureLatency()
	current := time.UnixMilli(30_000_000)
	svc.now = func() time.Time { return current }
	key := latencyProbeKey{SourceNodeID: 1, TargetIP: "203.0.113.5", TargetPort: 443, Protocol: "tcp"}
	offset := key.stableOffset(180 * time.Second)

	svc.tick(context.Background(), current)
	waitLatencyIdle(t, svc)
	current = current.Add(offset)
	svc.tick(context.Background(), current)
	waitLatencyIdle(t, svc)
	if len(pings) != 0 {
		t.Fatalf("exhausted quota auto-dispatched %d probes", len(pings))
	}
	snap, err := a.h.buildNetworkSnapshot(2, 1, nil)
	if err != nil {
		t.Fatalf("snapshot: %v", err)
	}
	a.h.applyLatencyResults(&snap, current)
	if len(snap.Segments) != 1 || snap.Results[snap.Segments[0].ID].Status != "paused" {
		t.Fatalf("quota-exhausted snapshot must be paused: %+v", snap.Results)
	}

	// Resetting usage allows a fresh scheduled result on the next due cycle.
	if err := a.h.repo.DB().Exec(`UPDATE user SET in_flow = 0, out_flow = 0 WHERE id = 2`).Error; err != nil {
		t.Fatalf("reset quota: %v", err)
	}
	current = current.Add(10 * time.Second)
	svc.tick(context.Background(), current)
	waitLatencyIdle(t, svc)
	current = current.Add(offset)
	svc.tick(context.Background(), current)
	waitLatencyIdle(t, svc)
	if len(pings) != 1 {
		t.Fatalf("expected one auto probe after quota reset, got %d", len(pings))
	}
	snap, err = a.h.buildNetworkSnapshot(2, 1, nil)
	if err != nil {
		t.Fatalf("snapshot after reset: %v", err)
	}
	a.h.applyLatencyResults(&snap, current)
	result := snap.Results[snap.Segments[0].ID]
	if result.Status != "ok" || result.LatencyMs == nil || *result.LatencyMs != 6.5 {
		t.Fatalf("expected fresh ok result after quota reset, got %+v", result)
	}
}
