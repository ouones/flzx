package repo

import (
	"errors"
	"time"

	"gorm.io/gorm"

	"go-backend/internal/store/model"
)

const (
	TrafficFlowScopeGlobal  = "global"
	TrafficFlowScopeNode    = "node"
	TrafficFlowScopeTunnel  = "tunnel"
	TrafficFlowScopeForward = "forward"
)

// recordTrafficFlowDeltaTx merges upload/download bytes into one hourly bucket
// per scope and object. A missing hour is created, existing hours add up.
func recordTrafficFlowDeltaTx(tx *gorm.DB, scope string, objectID, inFlow, outFlow int64, now time.Time) error {
	if tx == nil || scope == "" || inFlow <= 0 && outFlow <= 0 {
		return nil
	}
	if now.IsZero() {
		now = time.Now()
	}
	loc := now.Location()
	hourStart := time.Date(now.Year(), now.Month(), now.Day(), now.Hour(), 0, 0, 0, loc)
	hourStartMs := hourStart.UnixMilli()
	nextHourMs := hourStart.Add(time.Hour).UnixMilli()

	var existing model.TrafficFlow
	err := tx.Where("scope = ? AND object_id = ? AND created_time >= ? AND created_time < ?", scope, objectID, hourStartMs, nextHourMs).
		Order("id DESC").
		First(&existing).Error
	if err != nil {
		if !errors.Is(err, gorm.ErrRecordNotFound) {
			return err
		}
		row := model.TrafficFlow{
			Scope: scope, ObjectID: objectID,
			InFlow: inFlow, OutFlow: outFlow,
			Time: hourStart.Format("15:00"), CreatedTime: hourStartMs,
		}
		return tx.Create(&row).Error
	}
	return tx.Model(&model.TrafficFlow{}).
		Where("id = ?", existing.ID).
		UpdateColumns(map[string]interface{}{
			"in_flow":  gorm.Expr("in_flow + ?", inFlow),
			"out_flow": gorm.Expr("out_flow + ?", outFlow),
		}).Error
}

func (r *Repository) ListTrafficFlowsSince(scope string, objectID int64, sinceMs int64) ([]model.TrafficFlow, error) {
	if err := r.ensureReady(); err != nil {
		return nil, err
	}
	if scope != TrafficFlowScopeGlobal && scope != TrafficFlowScopeNode && scope != TrafficFlowScopeTunnel && scope != TrafficFlowScopeForward {
		return nil, errors.New("不支持的流量维度")
	}
	var rows []model.TrafficFlow
	err := r.db.Where("scope = ? AND object_id = ? AND created_time >= ?", scope, objectID, sinceMs).
		Order("created_time ASC, id ASC").
		Find(&rows).Error
	if err != nil {
		return nil, err
	}
	return rows, nil
}

func (r *Repository) DeleteTrafficFlowsBefore(cutoffMs int64) error {
	if err := r.ensureReady(); err != nil {
		return err
	}
	return r.db.Where("created_time < ?", cutoffMs).Delete(&model.TrafficFlow{}).Error
}

// ResetForwardFlow clears only this rule's real upload/download totals. History
// buckets and other objects are untouched, and the rule keeps running.
func (r *Repository) ResetForwardFlow(forwardID int64, now int64) error {
	if err := r.ensureReady(); err != nil {
		return err
	}
	return r.db.Model(&model.Forward{}).
		Where("id = ?", forwardID).
		Updates(map[string]interface{}{
			"in_flow":      0,
			"out_flow":     0,
			"raw_in_flow":  0,
			"raw_out_flow": 0,
			"updated_time": now,
		}).Error
}

// ResetTunnelFlow clears only this tunnel's real upload/download totals.
func (r *Repository) ResetTunnelFlow(tunnelID int64, now int64) error {
	if err := r.ensureReady(); err != nil {
		return err
	}
	return r.db.Model(&model.Tunnel{}).
		Where("id = ?", tunnelID).
		Updates(map[string]interface{}{
			"in_flow":      0,
			"out_flow":     0,
			"updated_time": now,
		}).Error
}

// ResetNodeFlow clears only this server's real upload/download totals.
func (r *Repository) ResetNodeFlow(nodeID int64, now int64) error {
	if err := r.ensureReady(); err != nil {
		return err
	}
	return r.db.Model(&model.Node{}).
		Where("id = ?", nodeID).
		Updates(map[string]interface{}{
			"in_flow":      0,
			"out_flow":     0,
			"updated_time": now,
		}).Error
}
