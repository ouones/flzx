package repo

import (
	"errors"
	"sort"
	"time"

	"gorm.io/gorm"

	"go-backend/internal/store/model"
)

type FlowUploadForwardMeta struct {
	ForwardID int64
	UserID    int64
	TunnelID  int64
}

const flowUploadForwardMetaChunkSize = 500

func chunkFlowUploadForwardIDs(ids []int64) [][]int64 {
	if len(ids) == 0 {
		return nil
	}
	chunks := make([][]int64, 0, (len(ids)+flowUploadForwardMetaChunkSize-1)/flowUploadForwardMetaChunkSize)
	for start := 0; start < len(ids); start += flowUploadForwardMetaChunkSize {
		end := start + flowUploadForwardMetaChunkSize
		if end > len(ids) {
			end = len(ids)
		}
		chunks = append(chunks, ids[start:end])
	}
	return chunks
}

func (r *Repository) GetFlowUploadForwardMetas(forwardIDs []int64) (map[int64]FlowUploadForwardMeta, error) {
	return r.getFlowUploadForwardMetas(0, forwardIDs)
}

func (r *Repository) GetFlowUploadForwardMetasForNode(nodeID int64, forwardIDs []int64) (map[int64]FlowUploadForwardMeta, error) {
	if err := r.ensureReady(); err != nil {
		return nil, err
	}
	if nodeID <= 0 {
		return map[int64]FlowUploadForwardMeta{}, nil
	}
	return r.getFlowUploadForwardMetas(nodeID, forwardIDs)
}

func (r *Repository) getFlowUploadForwardMetas(nodeID int64, forwardIDs []int64) (map[int64]FlowUploadForwardMeta, error) {
	if err := r.ensureReady(); err != nil {
		return nil, err
	}
	if len(forwardIDs) == 0 {
		return map[int64]FlowUploadForwardMeta{}, nil
	}

	ids := make([]int64, 0, len(forwardIDs))
	seen := make(map[int64]struct{}, len(forwardIDs))
	for _, id := range forwardIDs {
		if id <= 0 {
			continue
		}
		if _, ok := seen[id]; ok {
			continue
		}
		seen[id] = struct{}{}
		ids = append(ids, id)
	}
	if len(ids) == 0 {
		return map[int64]FlowUploadForwardMeta{}, nil
	}

	type row struct {
		ForwardID int64 `gorm:"column:forward_id"`
		UserID    int64 `gorm:"column:user_id"`
		TunnelID  int64 `gorm:"column:tunnel_id"`
	}

	out := make(map[int64]FlowUploadForwardMeta, len(ids))
	for _, chunk := range chunkFlowUploadForwardIDs(ids) {
		var rows []row
		query := r.db.Table("forward AS f").
			Select("f.id AS forward_id, f.user_id AS user_id, f.tunnel_id AS tunnel_id").
			Where("f.id IN ?", chunk)
		if nodeID > 0 {
			query = query.Where("EXISTS (SELECT 1 FROM forward_port fp WHERE fp.forward_id = f.id AND fp.node_id = ?)", nodeID)
		}
		err := query.Scan(&rows).Error
		if err != nil {
			return nil, err
		}
		for _, row := range rows {
			out[row.ForwardID] = FlowUploadForwardMeta{
				ForwardID: row.ForwardID,
				UserID:    row.UserID,
				TunnelID:  row.TunnelID,
			}
		}
	}
	return out, nil
}

func (r *Repository) UpdateForwardStatusWithReason(forwardID int64, status int, pauseReason string, now int64) error {
	if err := r.ensureReady(); err != nil {
		return err
	}
	if status == 1 {
		pauseReason = model.ForwardPauseReasonNone
	}
	return r.db.Model(&model.Forward{}).Where("id = ?", forwardID).Updates(map[string]interface{}{
		"status": status, "pause_reason": pauseReason, "pause_pending": 0, "updated_time": now,
	}).Error
}

func (r *Repository) RestoreForwardControlState(forwardID int64, status int, pauseReason string, pausePending int, updatedTime int64) error {
	if err := r.ensureReady(); err != nil {
		return err
	}
	return r.db.Model(&model.Forward{}).Where("id = ?", forwardID).Updates(map[string]interface{}{
		"status":        status,
		"pause_reason":  pauseReason,
		"pause_pending": pausePending,
		"updated_time":  updatedTime,
	}).Error
}

func (r *Repository) MarkForwardPausePending(forwardID int64, pauseReason string, now int64) error {
	if err := r.ensureReady(); err != nil {
		return err
	}
	res := r.db.Model(&model.Forward{}).Where("id = ?", forwardID).Updates(map[string]interface{}{
		"pause_reason": pauseReason, "pause_pending": 1, "updated_time": now,
	})
	if res.Error == nil && res.RowsAffected == 0 {
		return gorm.ErrRecordNotFound
	}
	return res.Error
}

func (r *Repository) ListActiveForwardsByUserTunnel(userID, tunnelID int64) ([]model.ForwardRecord, error) {
	if err := r.ensureReady(); err != nil {
		return nil, err
	}
	var forwards []model.Forward
	query := r.db.Where("user_id = ? AND (status = 1 OR pause_pending = 1)", userID)
	if tunnelID != 0 {
		query = query.Where("tunnel_id = ?", tunnelID)
	}
	err := query.Order("id ASC").Find(&forwards).Error
	if err != nil {
		return nil, err
	}
	return forwardRecordsFromModels(forwards), nil
}

func (r *Repository) GetForwardRecord(forwardID int64) (*model.ForwardRecord, error) {
	if err := r.ensureReady(); err != nil {
		return nil, err
	}
	f, err := firstOrNil[model.Forward](r.db.Where("id = ?", forwardID))
	if err != nil || f == nil {
		return nil, err
	}
	fr := mapForwardToRecord(*f)
	return &fr, nil
}

func (r *Repository) GetTunnelRecord(tunnelID int64) (*model.TunnelRecord, error) {
	t, err := r.GetTunnelModel(tunnelID)
	if err != nil || t == nil {
		return nil, err
	}
	return &model.TunnelRecord{
		ID:     t.ID,
		Type:   t.Type,
		Status: t.Status,
	}, nil
}

func (r *Repository) TunnelExists(tunnelID int64) (bool, error) {
	if err := r.ensureReady(); err != nil {
		return false, err
	}
	var count int64
	err := r.db.Model(&model.Tunnel{}).Where("id = ?", tunnelID).Count(&count).Error
	if err != nil {
		return false, err
	}
	return count > 0, nil
}

func sortedFlowUploadTargetIDs[T any](totals map[int64]T) []int64 {
	ids := make([]int64, 0, len(totals))
	for id := range totals {
		ids = append(ids, id)
	}
	sort.Slice(ids, func(i, j int) bool { return ids[i] < ids[j] })
	return ids
}

// ApplyTrafficAccounting commits real upload/download counters and their
// optional nft snapshot together.
func (r *Repository) ApplyTrafficAccounting(deltas []FlowUploadCounterDelta, states []NftCounterStateInput, now time.Time) error {
	if err := r.ensureReady(); err != nil {
		return err
	}
	if len(deltas) == 0 && len(states) == 0 {
		return nil
	}
	return r.db.Transaction(func(tx *gorm.DB) error {
		if err := applyFlowUploadDeltasTx(tx, deltas, now); err != nil {
			return err
		}
		return upsertNftCounterStatesTx(tx, states, now.UnixMilli())
	})
}

func applyFlowUploadDeltasTx(tx *gorm.DB, deltas []FlowUploadCounterDelta, now time.Time) error {
	if tx == nil {
		return errors.New("database unavailable")
	}
	if len(deltas) == 0 {
		return nil
	}

	forwardTotals := make(map[int64][2]int64, len(deltas))
	nodeTotals := make(map[int64][2]int64, len(deltas))
	tunnelTotals := make(map[int64][2]int64, len(deltas))
	userTotals := make(map[int64][2]int64, len(deltas))
	add := func(totals map[int64][2]int64, id, in, out int64) {
		if id <= 0 {
			return
		}
		current := totals[id]
		current[0] += in
		current[1] += out
		totals[id] = current
	}
	for _, delta := range deltas {
		add(forwardTotals, delta.ForwardID, delta.InFlow, delta.OutFlow)
		add(nodeTotals, delta.NodeID, delta.InFlow, delta.OutFlow)
		add(tunnelTotals, delta.TunnelID, delta.InFlow, delta.OutFlow)
		add(userTotals, delta.UserID, delta.InFlow, delta.OutFlow)
	}

	for _, forwardID := range sortedFlowUploadTargetIDs(forwardTotals) {
		total := forwardTotals[forwardID]
		if err := tx.Model(&model.Forward{}).Where("id = ?", forwardID).UpdateColumns(map[string]interface{}{
			"in_flow":  gorm.Expr("in_flow + ?", total[0]),
			"out_flow": gorm.Expr("out_flow + ?", total[1]),
		}).Error; err != nil {
			return err
		}
	}
	for _, tunnelID := range sortedFlowUploadTargetIDs(tunnelTotals) {
		total := tunnelTotals[tunnelID]
		if err := tx.Model(&model.Tunnel{}).Where("id = ?", tunnelID).UpdateColumns(map[string]interface{}{
			"in_flow":  gorm.Expr("in_flow + ?", total[0]),
			"out_flow": gorm.Expr("out_flow + ?", total[1]),
		}).Error; err != nil {
			return err
		}
	}
	for _, nodeID := range sortedFlowUploadTargetIDs(nodeTotals) {
		total := nodeTotals[nodeID]
		if err := tx.Model(&model.Node{}).Where("id = ?", nodeID).UpdateColumns(map[string]interface{}{
			"in_flow":  gorm.Expr("in_flow + ?", total[0]),
			"out_flow": gorm.Expr("out_flow + ?", total[1]),
		}).Error; err != nil {
			return err
		}
	}
	for _, userID := range sortedFlowUploadTargetIDs(userTotals) {
		total := userTotals[userID]
		if err := tx.Model(&model.User{}).Where("id = ?", userID).UpdateColumns(map[string]interface{}{
			"in_flow":  gorm.Expr("in_flow + ?", total[0]),
			"out_flow": gorm.Expr("out_flow + ?", total[1]),
		}).Error; err != nil {
			return err
		}
		if err := recordStatisticsFlowDeltaTx(tx, userID, total[0]+total[1], now); err != nil {
			return err
		}
	}

	traffic := map[string]map[int64][2]int64{
		TrafficFlowScopeGlobal:  {0: {0, 0}},
		TrafficFlowScopeNode:    nodeTotals,
		TrafficFlowScopeTunnel:  tunnelTotals,
		TrafficFlowScopeForward: forwardTotals,
	}
	for _, delta := range deltas {
		if delta.ForwardID <= 0 && delta.NodeID <= 0 && delta.TunnelID <= 0 {
			continue
		}
		traffic[TrafficFlowScopeGlobal][0] = addDelta(traffic[TrafficFlowScopeGlobal][0], delta.InFlow, delta.OutFlow)
	}
	for _, scope := range []string{TrafficFlowScopeGlobal, TrafficFlowScopeNode, TrafficFlowScopeTunnel, TrafficFlowScopeForward} {
		for _, objectID := range sortedFlowUploadTargetIDs(traffic[scope]) {
			total := traffic[scope][objectID]
			if total[0] <= 0 && total[1] <= 0 {
				continue
			}
			if err := recordTrafficFlowDeltaTx(tx, scope, objectID, total[0], total[1], now); err != nil {
				return err
			}
		}
	}
	return nil
}

func addDelta(current [2]int64, in, out int64) [2]int64 {
	return [2]int64{current[0] + in, current[1] + out}
}

// ─── Statistics Queries ──────────────────────────────────────────────

func recordStatisticsFlowDeltaTx(tx *gorm.DB, userID int64, deltaBytes int64, now time.Time) error {
	if tx == nil || userID <= 0 || deltaBytes <= 0 {
		return nil
	}
	if now.IsZero() {
		now = time.Now()
	}
	loc := now.Location()
	hourStart := time.Date(now.Year(), now.Month(), now.Day(), now.Hour(), 0, 0, 0, loc)
	hourStartMs := hourStart.UnixMilli()
	nextHourMs := hourStart.Add(time.Hour).UnixMilli()
	hourLabel := hourStart.Format("15:00")

	var u model.User
	var totalFlow int64
	err := tx.Select("in_flow, out_flow").Where("id = ?", userID).First(&u).Error
	if err != nil && !errors.Is(err, gorm.ErrRecordNotFound) {
		return err
	}
	if err == nil {
		totalFlow = u.InFlow + u.OutFlow
	}

	var existing model.StatisticsFlow
	err = tx.Where("user_id = ? AND created_time >= ? AND created_time < ?", userID, hourStartMs, nextHourMs).
		Order("id DESC").
		First(&existing).Error
	if err != nil {
		if !errors.Is(err, gorm.ErrRecordNotFound) {
			return err
		}
		row := model.StatisticsFlow{
			UserID:      userID,
			Flow:        deltaBytes,
			TotalFlow:   totalFlow,
			Time:        hourLabel,
			CreatedTime: hourStartMs,
		}
		return tx.Create(&row).Error
	}

	return tx.Model(&model.StatisticsFlow{}).
		Where("id = ?", existing.ID).
		UpdateColumns(map[string]interface{}{
			"flow":       gorm.Expr("flow + ?", deltaBytes),
			"total_flow": totalFlow,
		}).Error
}

func (r *Repository) ListStatisticsFlowsByUserSince(userID int64, sinceMs int64) ([]model.StatisticsFlow, error) {
	if err := r.ensureReady(); err != nil {
		return nil, err
	}
	var rows []model.StatisticsFlow
	err := r.db.Where("user_id = ? AND created_time >= ?", userID, sinceMs).
		Order("created_time ASC, id ASC").
		Find(&rows).Error
	if err != nil {
		return nil, err
	}
	return rows, nil
}

func (r *Repository) ListStatisticsFlowsSince(sinceMs int64) ([]model.StatisticsFlow, error) {
	if err := r.ensureReady(); err != nil {
		return nil, err
	}
	var rows []model.StatisticsFlow
	err := r.db.Where("created_time >= ?", sinceMs).
		Order("created_time ASC, id ASC").
		Find(&rows).Error
	if err != nil {
		return nil, err
	}
	return rows, nil
}

func (r *Repository) DeleteStatisticsFlowsBefore(cutoffMs int64) error {
	if err := r.ensureReady(); err != nil {
		return err
	}
	return r.db.Where("created_time < ?", cutoffMs).Delete(&model.StatisticsFlow{}).Error
}
