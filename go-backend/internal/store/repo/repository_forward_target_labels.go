package repo

import (
	"fmt"
	"strings"

	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"go-backend/internal/network"
	"go-backend/internal/store/model"
)

// ListNetworkForwardTargetLabels returns target labels. A nil forwardIDs slice
// selects all labels (admin scope); otherwise only labels for authorized rules
// are returned.
func (r *Repository) ListNetworkForwardTargetLabels(forwardIDs []int64) ([]model.ForwardTargetLabel, error) {
	if err := r.ensureReady(); err != nil {
		return nil, err
	}
	query := r.db.Model(&model.ForwardTargetLabel{}).Order("id ASC")
	if forwardIDs != nil {
		if len(forwardIDs) == 0 {
			return []model.ForwardTargetLabel{}, nil
		}
		query = query.Where("forward_id IN ?", forwardIDs)
	}
	var rows []model.ForwardTargetLabel
	if err := query.Find(&rows).Error; err != nil {
		return nil, err
	}
	return rows, nil
}

func (r *Repository) FindForwardTargetLabel(forwardID int64, host string, port int) (*model.ForwardTargetLabel, error) {
	if err := r.ensureReady(); err != nil {
		return nil, err
	}
	return firstOrNil[model.ForwardTargetLabel](r.db.Where("forward_id = ? AND target_host = ? AND target_port = ?", forwardID, host, port))
}

func (r *Repository) CreateForwardTargetLabel(label *model.ForwardTargetLabel) error {
	if err := r.ensureReady(); err != nil {
		return err
	}
	if label == nil {
		return fmt.Errorf("empty target label")
	}
	return r.db.Create(label).Error
}

func (r *Repository) DeleteForwardTargetLabel(id int64) error {
	if err := r.ensureReady(); err != nil {
		return err
	}
	return r.db.Where("id = ?", id).Delete(&model.ForwardTargetLabel{}).Error
}

// RestoreForwardTargetLabels re-inserts labels captured before a mutation.
// Rows that are still present are left untouched.
func (r *Repository) RestoreForwardTargetLabels(rows []model.ForwardTargetLabel) error {
	if err := r.ensureReady(); err != nil {
		return err
	}
	return restoreForwardTargetLabelsTx(r.db, rows)
}

func restoreForwardTargetLabelsTx(tx *gorm.DB, rows []model.ForwardTargetLabel) error {
	if len(rows) == 0 {
		return nil
	}
	return tx.Clauses(clause.OnConflict{DoNothing: true}).Create(&rows).Error
}

// reconcileInvalidForwardTargetLabelsTx removes labels that no longer match any
// configured target of their rule after an unclean shutdown or direct DB edit.
func reconcileInvalidForwardTargetLabelsTx(tx *gorm.DB) error {
	var labels []model.ForwardTargetLabel
	if err := tx.Find(&labels).Error; err != nil {
		return err
	}
	if len(labels) == 0 {
		return nil
	}
	remove := make([]int64, 0)
	for _, label := range labels {
		host := network.NormalizeTargetHost(label.TargetHost)
		if label.ForwardID <= 0 || label.TargetPort <= 0 || host == "" {
			remove = append(remove, label.ID)
			continue
		}
		forward, err := firstOrNil[model.Forward](tx.Select("id", "remote_addr").Where("id = ?", label.ForwardID))
		if err != nil {
			return err
		}
		if forward == nil {
			remove = append(remove, label.ID)
			continue
		}
		matched := false
		for _, spec := range network.ParseTargetSpecs(forward.RemoteAddr) {
			if spec.Port > 0 && network.NormalizeTargetHost(spec.Host) == host && spec.Port == label.TargetPort {
				matched = true
				break
			}
		}
		if !matched {
			remove = append(remove, label.ID)
		}
	}
	if len(remove) == 0 {
		return nil
	}
	return tx.Where("id IN ?", remove).Delete(&model.ForwardTargetLabel{}).Error
}

// reconcileForwardTargetLabelsUpstreamTx removes labels whose configured
// target host/port no longer exists on the rule. Reordering keeps labels.
type targetLabelTargetKey struct {
	host string
	port int
}

func reconcileForwardTargetLabelsUpstreamTx(tx *gorm.DB, forwardID int64, remoteAddr string) error {
	valid := make(map[targetLabelTargetKey]struct{})
	for _, spec := range network.ParseTargetSpecs(remoteAddr) {
		if spec.Port <= 0 || strings.TrimSpace(spec.Host) == "" {
			continue
		}
		valid[targetLabelTargetKey{host: network.NormalizeTargetHost(spec.Host), port: spec.Port}] = struct{}{}
	}
	var rows []model.ForwardTargetLabel
	if err := tx.Where("forward_id = ?", forwardID).Find(&rows).Error; err != nil {
		return err
	}
	remove := make([]int64, 0)
	for _, row := range rows {
		key := targetLabelTargetKey{host: network.NormalizeTargetHost(row.TargetHost), port: row.TargetPort}
		if _, ok := valid[key]; !ok {
			remove = append(remove, row.ID)
		}
	}
	if len(remove) == 0 {
		return nil
	}
	return tx.Where("id IN ?", remove).Delete(&model.ForwardTargetLabel{}).Error
}
