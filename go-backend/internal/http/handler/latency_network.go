package handler

import (
	"context"
	"time"

	"go-backend/internal/network"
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

func (h *Handler) latencySegmentsFromSnapshot(snapshot network.Snapshot, now time.Time) []latencySegment {
	nodeStatus := make(map[int64]int, len(snapshot.Nodes))
	for _, node := range snapshot.Nodes {
		nodeStatus[node.ID] = node.Status
	}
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
		segments = append(segments, latencySegment{
			ID:           seg.ID,
			ForwardID:    seg.ForwardID,
			UserID:       accountAdminID,
			TunnelID:     seg.TunnelID,
			TargetNodeID: targetNodeID,
			EntryPort:    seg.Entry.Port,
			Key:          key,
			Paused:       seg.Paused,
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

const accountAdminID int64 = 1

func (h *Handler) buildLatencyAdminCatalog(ctx context.Context) (latencyCatalog, error) {
	snapshot, err := h.buildNetworkSnapshotContext(ctx, h.pendingLatencyForwardIDs())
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
