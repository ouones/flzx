package handler

import (
	"context"
	"errors"
	"net/http"
	"strings"
	"time"

	"go-backend/internal/http/response"
	"go-backend/internal/store/repo"
)

var (
	errLatencySnapshotStale      = errors.New("快照已过期，请重新加载")
	errLatencySegmentNotFound    = errors.New("转发或段不存在")
	errLatencyRefreshRateLimited = errors.New("刷新请求过于频繁，请稍后重试")
)

type networkRefreshRequest struct {
	ForwardID int64  `json:"forwardId"`
	SegmentID string `json:"segmentId"`
	Revision  string `json:"revision"`
}

type networkRefreshResponse struct {
	Revision  string               `json:"revision"`
	SegmentID string               `json:"segmentId"`
	Result    latencySegmentResult `json:"result"`
}

func writeLatencyRefreshError(w http.ResponseWriter, op string, err error) {
	switch {
	case errors.Is(err, errLatencySnapshotStale):
		response.WriteJSON(w, response.Err(409, errLatencySnapshotStale.Error()))
	case errors.Is(err, errLatencyRefreshRateLimited):
		response.WriteJSON(w, response.Err(429, errLatencyRefreshRateLimited.Error()))
	case errors.Is(err, errLatencySegmentNotFound):
		response.WriteJSON(w, response.ErrDefault(errLatencySegmentNotFound.Error()))
	case errors.Is(err, errDiagnosisRateLimited):
		response.WriteJSON(w, response.Err(429, errDiagnosisRateLimited.Error()))
	case errors.Is(err, errDiagnosisClient), errors.Is(err, errForwardActionDenied), errors.Is(err, errForwardRuntimeInvalid), errors.Is(err, errTunnelNotFound):
		response.WriteJSON(w, response.ErrDefault(err.Error()))
	default:
		writeInternalError(w, op, err)
	}
}

func findLatencyCatalogSegment(catalog latencyCatalog, forwardID int64, segmentID string) (latencySegment, bool) {
	for _, raw := range catalog.Segments {
		if raw.ID != segmentID {
			continue
		}
		if forwardID > 0 && raw.ForwardID != forwardID {
			return latencySegment{}, false
		}
		return raw.normalized(), true
	}
	return latencySegment{}, false
}

func (h *Handler) networkRefresh(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		response.WriteJSON(w, response.ErrDefault("请求失败"))
		return
	}
	userID, roleID, err := userRoleFromRequest(r)
	if err != nil {
		response.WriteJSON(w, response.Err(401, "无效的token或token已过期"))
		return
	}
	var req networkRefreshRequest
	if err := decodeJSON(r.Body, &req); err != nil {
		response.WriteJSON(w, response.ErrDefault("请求参数错误"))
		return
	}
	if req.ForwardID <= 0 || strings.TrimSpace(req.SegmentID) == "" {
		writeLatencyRefreshError(w, "network.refresh", errLatencySegmentNotFound)
		return
	}
	svc := h.ensureLatency()
	if svc == nil || svc.actorCatalogProvider == nil {
		writeInternalError(w, "network.refresh", errors.New("network snapshot unavailable"))
		return
	}
	ctx := r.Context()
	now := svc.now()
	if svc.manualRefreshRateLimited(userID, now) {
		writeLatencyRefreshError(w, "network.refresh", errLatencyRefreshRateLimited)
		return
	}
	releaseRequest, requestBusy := svc.beginManualRequest()
	if requestBusy {
		response.WriteJSON(w, response.OK(networkRefreshResponse{
			Revision:  req.Revision,
			SegmentID: req.SegmentID,
			Result:    latencySegmentResult{Status: latencyStatusBusy, Message: "检测繁忙，请稍后重试"},
		}))
		return
	}
	defer releaseRequest()
	catalog, err := svc.actorCatalogProvider(ctx, userID, roleID)
	if err != nil {
		if ctx.Err() != nil {
			return
		}
		writeLatencyRefreshError(w, "network.refresh", err)
		return
	}
	if err := ctx.Err(); err != nil {
		return
	}
	if req.Revision == "" || req.Revision != catalog.Revision {
		writeLatencyRefreshError(w, "network.refresh", errLatencySnapshotStale)
		return
	}
	seg, ok := findLatencyCatalogSegment(catalog, req.ForwardID, req.SegmentID)
	if !ok {
		writeLatencyRefreshError(w, "network.refresh", errLatencySegmentNotFound)
		return
	}
	interval, err := h.latencyIntervalSeconds()
	if err != nil {
		writeLatencyRefreshError(w, "network.refresh", err)
		return
	}
	now = svc.now()
	projected := svc.segmentResult(seg, now, interval)
	if projected.Status == latencyStatusPaused || projected.Status == latencyStatusOffline || projected.Status == latencyStatusUnsupported {
		response.WriteJSON(w, response.OK(networkRefreshResponse{Revision: catalog.Revision, SegmentID: seg.ID, Result: projected}))
		return
	}
	if !h.nodeOnlineForLatency(seg.Key.SourceNodeID) || (seg.TargetNodeID > 0 && !h.nodeOnlineForLatency(seg.TargetNodeID)) {
		offline := seg
		offline.Offline = true
		result := svc.segmentResult(offline, now, interval)
		response.WriteJSON(w, response.OK(networkRefreshResponse{Revision: catalog.Revision, SegmentID: seg.ID, Result: result}))
		return
	}
	if err := h.checkLatencySegmentEligibility(seg, now.UnixMilli()); err != nil {
		writeLatencyRefreshError(w, "network.refresh", err)
		return
	}
	current, err := h.latencySegmentTargetCurrentContext(ctx, seg)
	if err != nil {
		writeLatencyRefreshError(w, "network.refresh", err)
		return
	}
	if !current {
		writeLatencyRefreshError(w, "network.refresh", errLatencySnapshotStale)
		return
	}

	release, limited, busy := svc.allowManualRefresh(userID, now)
	if limited {
		writeLatencyRefreshError(w, "network.refresh", errLatencyRefreshRateLimited)
		return
	}
	if busy {
		result := latencySegmentResult{Status: latencyStatusBusy, Message: "检测繁忙，请稍后重试"}
		response.WriteJSON(w, response.OK(networkRefreshResponse{Revision: catalog.Revision, SegmentID: seg.ID, Result: result}))
		return
	}
	defer release()

	allowStore := func() bool {
		checkCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		currentCatalog, err := svc.actorCatalogProvider(checkCtx, userID, roleID)
		if err != nil || currentCatalog.Revision != req.Revision {
			return false
		}
		currentSeg, ok := findLatencyCatalogSegment(currentCatalog, req.ForwardID, req.SegmentID)
		if !ok || currentSeg.Paused || currentSeg.Offline || currentSeg.Unsupported || currentSeg.Key != seg.Key {
			return false
		}
		if !h.nodeOnlineForLatency(currentSeg.Key.SourceNodeID) || (currentSeg.TargetNodeID > 0 && !h.nodeOnlineForLatency(currentSeg.TargetNodeID)) {
			return false
		}
		if err := h.checkLatencySegmentEligibility(currentSeg, svc.now().UnixMilli()); err != nil {
			return false
		}
		current, err := h.latencySegmentTargetCurrentContext(checkCtx, currentSeg)
		return err == nil && current
	}
	outcome, stored, err := svc.runProbe(ctx, seg.Key, latencyProbeOptions{AllowStore: allowStore})
	if err != nil {
		if ctx.Err() == nil {
			writeLatencyRefreshError(w, "network.refresh", err)
		}
		return
	}
	postCatalog, err := svc.actorCatalogProvider(ctx, userID, roleID)
	if err != nil {
		if ctx.Err() != nil {
			return
		}
		writeLatencyRefreshError(w, "network.refresh", err)
		return
	}
	if postCatalog.Revision != req.Revision {
		writeLatencyRefreshError(w, "network.refresh", errLatencySnapshotStale)
		return
	}
	postSeg, ok := findLatencyCatalogSegment(postCatalog, req.ForwardID, req.SegmentID)
	if !ok {
		writeLatencyRefreshError(w, "network.refresh", errLatencySegmentNotFound)
		return
	}
	if !stored && outcome.Status != latencyStatusOffline {
		if h.validateLatencySegmentRuntime(ctx, postSeg) {
			svc.applyProbeOutcome(postSeg.Key, outcome)
		}
	}
	now = svc.now()
	interval, err = h.latencyIntervalSeconds()
	if err != nil {
		writeLatencyRefreshError(w, "network.refresh", err)
		return
	}
	result := svc.segmentResult(postSeg, now, interval)
	if outcome.Status == latencyStatusOffline {
		result = latencySegmentResult{Status: latencyStatusOffline, Message: outcome.Message}
	}
	response.WriteJSON(w, response.OK(networkRefreshResponse{Revision: postCatalog.Revision, SegmentID: postSeg.ID, Result: result}))
}

func (h *Handler) latencyIntervalSeconds() (int, error) {
	if h == nil || h.repo == nil {
		return repo.DefaultLatencyCheckIntervalSeconds, errors.New("repository unavailable")
	}
	_, interval, err := h.repo.GetLatencySettings()
	if err != nil {
		return 0, err
	}
	if interval <= 0 {
		interval = repo.DefaultLatencyCheckIntervalSeconds
	}
	return interval, nil
}
