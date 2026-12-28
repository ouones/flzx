package handler

import (
	"context"
	"time"

	"go-backend/internal/network"
	"go-backend/internal/store/model"
)

func (h *Handler) pendingLatencyForwardIDs() map[int64]bool {
	pending := make(map[int64]bool)
	if h == nil {
		return pending
	}
	h.forwardUpdates.Range(func(key, value any) bool {
		if id, ok := key.(int64); ok {
			pending[id] = true
		}
		return true
	})
	return pending
}

func (h *Handler) latencySnapshotAccess(snapshot network.Snapshot, now time.Time) map[userTunnelSlotKey]bool {
	eligible := make(map[userTunnelSlotKey]bool)
	if h == nil || h.repo == nil || len(snapshot.Segments) == 0 {
		return eligible
	}
	userIDs := make([]int64, 0)
	userIDSet := make(map[int64]struct{})
	pairs := make([]userTunnelSlotKey, 0)
	pairSet := make(map[userTunnelSlotKey]struct{})
	for _, seg := range snapshot.Segments {
		if seg.UserID <= 0 {
			continue
		}
		if _, ok := userIDSet[seg.UserID]; !ok {
			userIDSet[seg.UserID] = struct{}{}
			userIDs = append(userIDs, seg.UserID)
		}
		key := userTunnelSlotKey{userID: seg.UserID, tunnelID: seg.TunnelID}
		if _, ok := pairSet[key]; !ok {
			pairSet[key] = struct{}{}
			pairs = append(pairs, key)
		}
	}
	if len(userIDs) == 0 {
		return eligible
	}
	users, err := h.repo.GetUsersByIDs(userIDs)
	if err != nil {
		return eligible
	}
	grantsList, err := h.repo.ListUserTunnelsByUserIDs(userIDs)
	if err != nil {
		return eligible
	}
	grants := make(map[userTunnelSlotKey]*model.UserTunnel, len(grantsList))
	for i := range grantsList {
		grant := grantsList[i]
		key := userTunnelSlotKey{userID: grant.UserID, tunnelID: grant.TunnelID}
		if _, exists := grants[key]; !exists {
			grants[key] = &grant
		}
	}
	nowMs := now.UnixMilli()
	for _, pair := range pairs {
		owner := users[pair.userID]
		if owner == nil || owner.Status != 1 {
			continue
		}
		var grant *model.UserTunnel
		if owner.RoleID != 0 {
			grant = grants[pair]
			if grant == nil {
				continue
			}
		}
		if err := checkForwardRuntimeAccess(owner, grant, nowMs); err == nil {
			eligible[pair] = true
		}
	}
	return eligible
}

func (h *Handler) latencySegmentsFromSnapshot(snapshot network.Snapshot, now time.Time) []latencySegment {
	nodeStatus := make(map[int64]int, len(snapshot.Nodes))
	for _, node := range snapshot.Nodes {
		nodeStatus[node.ID] = node.Status
	}
	eligible := h.latencySnapshotAccess(snapshot, now)
	segments := make([]latencySegment, 0, len(snapshot.Segments))
	for _, seg := range snapshot.Segments {
		offline := false
		if status, ok := nodeStatus[seg.Entry.NodeID]; !ok || status != 1 {
			offline = true
		}
		var targetNodeID int64
		if seg.Target.NodeID != nil {
			targetNodeID = *seg.Target.NodeID
			if status, ok := nodeStatus[targetNodeID]; !ok || status != 1 {
				offline = true
			}
		}
		protocol := "tcp"
		if !seg.TCPSupported {
			protocol = "udp"
			if len(seg.Protocols) == 1 {
				protocol = seg.Protocols[0]
			}
		}
		key := latencyProbeKey{
			SourceNodeID: seg.Entry.NodeID,
			TargetIP:     normalizeLatencyIP(seg.Target.IP),
			TargetPort:   seg.Target.Port,
			Protocol:     protocol,
		}
		pair := userTunnelSlotKey{userID: seg.UserID, tunnelID: seg.TunnelID}
		segments = append(segments, latencySegment{
			ID:           seg.ID,
			ForwardID:    seg.ForwardID,
			UserID:       seg.UserID,
			TunnelID:     seg.TunnelID,
			TargetNodeID: targetNodeID,
			EntryPort:    seg.Entry.Port,
			Key:          key,
			Paused:       seg.Paused || (seg.UserID > 0 && !eligible[pair]),
			Offline:      offline,
			Unsupported:  !seg.TCPSupported,
			SkipDispatch: seg.SavePending || seg.Target.IP == "" || seg.Target.Port <= 0,
		})
	}
	return segments
}

func (h *Handler) latencyCatalogFromSnapshot(snapshot network.Snapshot, now time.Time) latencyCatalog {
	return latencyCatalog{
		Revision: snapshot.Revision,
		Segments: h.latencySegmentsFromSnapshot(snapshot, now),
	}
}

func (h *Handler) buildLatencyActorCatalog(ctx context.Context, userID int64, roleID int) (latencyCatalog, error) {
	snapshot, err := h.buildNetworkSnapshotContext(ctx, userID, roleID, h.pendingLatencyForwardIDs())
	if err != nil {
		return latencyCatalog{}, err
	}
	return h.latencyCatalogFromSnapshot(snapshot, h.ensureLatency().now()), nil
}

func (h *Handler) buildLatencyAdminCatalog(ctx context.Context) (latencyCatalog, error) {
	snapshot, err := h.buildNetworkSnapshotContext(ctx, 0, 0, h.pendingLatencyForwardIDs())
	if err != nil {
		return latencyCatalog{}, err
	}
	return h.latencyCatalogFromSnapshot(snapshot, h.ensureLatency().now()), nil
}

func (h *Handler) applyLatencyResults(snapshot *network.Snapshot, now time.Time) {
	if h == nil || snapshot == nil {
		return
	}
	interval, err := h.latencyIntervalSeconds()
	if err != nil {
		return
	}
	svc := h.ensureLatency()
	if svc == nil {
		return
	}
	segments := h.latencySegmentsFromSnapshot(*snapshot, now)
	if snapshot.Results == nil {
		snapshot.Results = make(map[string]network.SegmentResult, len(segments))
	}
	for i, seg := range segments {
		if i >= len(snapshot.Segments) {
			break
		}
		id := snapshot.Segments[i].ID
		if id == "" {
			continue
		}
		result := svc.segmentResult(seg, now, interval)
		snapshot.Results[id] = network.SegmentResult{
			Status:    result.Status,
			LatencyMs: result.LatencyMs,
			CheckedAt: result.CheckedAt,
			ExpiresAt: result.ExpiresAt,
			Message:   result.Message,
		}
	}
}
