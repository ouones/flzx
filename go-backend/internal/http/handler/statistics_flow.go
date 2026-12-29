package handler

import (
	"context"
	"log"
	"net/http"
	"time"

	"go-backend/internal/http/response"
	"go-backend/internal/store/model"
	"go-backend/internal/store/repo"
)

const statisticsFlowRetention = 48 * time.Hour

type statisticsFlowPoint struct {
	ID        int64  `json:"id"`
	UserID    int64  `json:"userId,omitempty"`
	Flow      int64  `json:"flow"`
	InFlow    int64  `json:"inFlow"`
	OutFlow   int64  `json:"outFlow"`
	TotalFlow int64  `json:"totalFlow"`
	Time      string `json:"time"`
	Timestamp int64  `json:"timestamp"`
}

func statisticsFlowWindow24h(now time.Time) (time.Time, time.Time) {
	if now.IsZero() {
		now = time.Now()
	}
	loc := now.Location()
	currentHour := time.Date(now.Year(), now.Month(), now.Day(), now.Hour(), 0, 0, 0, loc)
	windowStart := currentHour.Add(-23 * time.Hour)
	windowEnd := currentHour.Add(time.Hour)
	return windowStart, windowEnd
}

// buildHourlyStatisticsFlowSeries returns 24 chronological hourly buckets ending
// at the current hour. When userID is 0, rows from all users are aggregated per hour.
func buildHourlyStatisticsFlowSeries(rows []model.StatisticsFlow, userID int64, now time.Time) []statisticsFlowPoint {
	if now.IsZero() {
		now = time.Now()
	}
	loc := now.Location()
	windowStart, windowEnd := statisticsFlowWindow24h(now)
	windowStartMs := windowStart.UnixMilli()
	windowEndMs := windowEnd.UnixMilli()
	const hourMs = int64(time.Hour / time.Millisecond)

	points := make([]statisticsFlowPoint, 24)
	for i := 0; i < 24; i++ {
		slot := windowStart.Add(time.Duration(i) * time.Hour)
		points[i] = statisticsFlowPoint{
			UserID:    userID,
			Time:      slot.In(loc).Format("15:00"),
			Timestamp: slot.UnixMilli(),
		}
	}

	for _, row := range rows {
		if row.CreatedTime < windowStartMs || row.CreatedTime >= windowEndMs {
			continue
		}
		idx := int((row.CreatedTime - windowStartMs) / hourMs)
		if idx < 0 || idx >= len(points) {
			continue
		}
		if row.Flow > 0 {
			points[idx].Flow += row.Flow
		}
		if userID > 0 {
			points[idx].ID = row.ID
			points[idx].TotalFlow = row.TotalFlow
		} else {
			points[idx].TotalFlow += row.TotalFlow
		}
	}

	return points
}

// buildHourlyTrafficFlowSeries returns the real upload/download hourly trend
// for one scope. Manual counter resets never touch these buckets.
func buildHourlyTrafficFlowSeries(rows []model.TrafficFlow, now time.Time) []statisticsFlowPoint {
	if now.IsZero() {
		now = time.Now()
	}
	loc := now.Location()
	windowStart, windowEnd := statisticsFlowWindow24h(now)
	windowStartMs := windowStart.UnixMilli()
	windowEndMs := windowEnd.UnixMilli()
	const hourMs = int64(time.Hour / time.Millisecond)

	points := make([]statisticsFlowPoint, 24)
	for i := 0; i < 24; i++ {
		slot := windowStart.Add(time.Duration(i) * time.Hour)
		points[i] = statisticsFlowPoint{
			Time:      slot.In(loc).Format("15:00"),
			Timestamp: slot.UnixMilli(),
		}
	}
	for _, row := range rows {
		if row.CreatedTime < windowStartMs || row.CreatedTime >= windowEndMs {
			continue
		}
		idx := int((row.CreatedTime - windowStartMs) / hourMs)
		if idx < 0 || idx >= len(points) {
			continue
		}
		if row.InFlow > 0 {
			points[idx].InFlow += row.InFlow
		}
		if row.OutFlow > 0 {
			points[idx].OutFlow += row.OutFlow
		}
		points[idx].Flow = points[idx].InFlow + points[idx].OutFlow
	}
	return points
}

type trafficStatisticsRequest struct {
	Scope string `json:"scope"`
	ID    int64  `json:"id"`
}

// flowStatistics returns the 24-hour real traffic trend. With no scope it
// returns the global total across all nodes; scope=node|tunnel|forward with id
// returns that object's trend. Upload/download are raw counters from nodes.
func (h *Handler) flowStatistics(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		response.WriteJSON(w, response.ErrDefault("请求失败"))
		return
	}
	var req trafficStatisticsRequest
	if r.Body != nil {
		_ = decodeJSON(r.Body, &req)
	}
	scope := req.Scope
	if scope == "" {
		scope = repo.TrafficFlowScopeGlobal
	}
	objectID := int64(0)
	switch scope {
	case repo.TrafficFlowScopeGlobal:
		if req.ID != 0 {
			response.WriteJSON(w, response.ErrDefault("全局统计不接受对象编号"))
			return
		}
	case repo.TrafficFlowScopeNode, repo.TrafficFlowScopeTunnel, repo.TrafficFlowScopeForward:
		if req.ID <= 0 {
			response.WriteJSON(w, response.ErrDefault("缺少统计对象编号"))
			return
		}
		objectID = req.ID
	default:
		response.WriteJSON(w, response.ErrDefault("不支持的流量统计维度"))
		return
	}
	now := time.Now()
	windowStart, _ := statisticsFlowWindow24h(now)
	rows, err := h.repo.ListTrafficFlowsSince(scope, objectID, windowStart.UnixMilli())
	if err != nil {
		response.WriteJSON(w, response.Err(-2, err.Error()))
		return
	}
	response.WriteJSON(w, response.OK(buildHourlyTrafficFlowSeries(rows, now)))
}

func (h *Handler) runStatisticsFlowLoop(ctx context.Context) {
	defer h.jobsWG.Done()

	h.pruneOldStatisticsFlow(time.Now())
	for {
		wait := durationUntilNextHour(time.Now())
		timer := time.NewTimer(wait)
		select {
		case <-ctx.Done():
			if !timer.Stop() {
				select {
				case <-timer.C:
				default:
				}
			}
			return
		case <-timer.C:
			h.pruneOldStatisticsFlow(time.Now())
		}
	}
}

func durationUntilNextHour(now time.Time) time.Duration {
	if now.IsZero() {
		now = time.Now()
	}
	next := now.Truncate(time.Hour).Add(time.Hour)
	return next.Sub(now)
}

func (h *Handler) pruneOldStatisticsFlow(now time.Time) {
	if h == nil || h.repo == nil {
		return
	}
	if now.IsZero() {
		now = time.Now()
	}
	cutoffMs := now.Add(-statisticsFlowRetention).UnixMilli()
	// With a fall-back clock change, yesterday's first hour can be more
	// than 48 hours old by the time a late report runs.
	if cfg := h.telegram.active.Load(); cfg != nil && cfg.Enabled && cfg.DailyReport.Enabled {
		if loc, err := reportLocation(cfg.DailyReport.TimeZone); err == nil {
			local := now.In(loc)
			start := time.Date(local.Year(), local.Month(), local.Day()-1, 0, 0, 0, 0, loc)
			cutoffMs = min(cutoffMs, start.UnixMilli())
		}
	}
	if err := h.repo.DeleteStatisticsFlowsBefore(cutoffMs); err != nil {
		log.Printf("prune statistics_flow failed: %v", err)
	}
	if err := h.repo.DeleteTrafficFlowsBefore(cutoffMs); err != nil {
		log.Printf("prune traffic_flow failed: %v", err)
	}
}
