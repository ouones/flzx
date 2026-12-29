package repo

import (
	"fmt"

	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"go-backend/internal/network"
	"go-backend/internal/store/model"
)

// ListNetworkForwardPortLinks returns manual markers. A nil forwardIDs slice
// selects all markers (admin scope); otherwise only markers whose both sides
// are in the authorized forward set are returned.
func (r *Repository) ListNetworkForwardPortLinks(forwardIDs []int64) ([]model.ForwardPortLink, error) {
	if err := r.ensureReady(); err != nil {
		return nil, err
	}
	query := r.db.Model(&model.ForwardPortLink{}).Order("id ASC")
	if forwardIDs != nil {
		if len(forwardIDs) == 0 {
			return []model.ForwardPortLink{}, nil
		}
		query = query.Where("upstream_forward_id IN ? AND downstream_forward_id IN ?", forwardIDs, forwardIDs)
	}
	var rows []model.ForwardPortLink
	if err := query.Find(&rows).Error; err != nil {
		return nil, err
	}
	return rows, nil
}

func (r *Repository) GetForwardPortLink(id int64) (*model.ForwardPortLink, error) {
	if err := r.ensureReady(); err != nil {
		return nil, err
	}
	return firstOrNil[model.ForwardPortLink](r.db.Where("id = ?", id))
}

func (r *Repository) FindForwardPortLinkByTarget(upstreamForwardID int64, targetIndex int) (*model.ForwardPortLink, error) {
	if err := r.ensureReady(); err != nil {
		return nil, err
	}
	return firstOrNil[model.ForwardPortLink](r.db.Where("upstream_forward_id = ? AND upstream_target_index = ?", upstreamForwardID, targetIndex))
}

func (r *Repository) CreateForwardPortLink(link *model.ForwardPortLink) error {
	if err := r.ensureReady(); err != nil {
		return err
	}
	if link == nil {
		return fmt.Errorf("empty port link")
	}
	if err := r.db.Create(link).Error; err != nil {
		return err
	}
	return nil
}

func (r *Repository) DeleteForwardPortLink(id int64) error {
	if err := r.ensureReady(); err != nil {
		return err
	}
	return r.db.Where("id = ?", id).Delete(&model.ForwardPortLink{}).Error
}

// ListForwardPortLinksTouchingForwards returns markers whose upstream or
// downstream side references any of the given forwards, ordered by id.
func (r *Repository) ListForwardPortLinksTouchingForwards(forwardIDs []int64) ([]model.ForwardPortLink, error) {
	if err := r.ensureReady(); err != nil {
		return nil, err
	}
	return listForwardPortLinksTouchingForwardsTx(r.db, forwardIDs)
}

func listForwardPortLinksTouchingForwardsTx(tx *gorm.DB, forwardIDs []int64) ([]model.ForwardPortLink, error) {
	if len(forwardIDs) == 0 {
		return []model.ForwardPortLink{}, nil
	}
	var rows []model.ForwardPortLink
	if err := tx.Where("upstream_forward_id IN ? OR downstream_forward_id IN ?", forwardIDs, forwardIDs).
		Order("id ASC").Find(&rows).Error; err != nil {
		return nil, err
	}
	return rows, nil
}

// RestoreForwardPortLinks re-inserts markers captured before a mutation. Rows
// that are still present (or conflict with a newer marker) are left untouched.
func (r *Repository) RestoreForwardPortLinks(rows []model.ForwardPortLink) error {
	if err := r.ensureReady(); err != nil {
		return err
	}
	return restoreForwardPortLinksTx(r.db, rows)
}

func restoreForwardPortLinksTx(tx *gorm.DB, rows []model.ForwardPortLink) error {
	if len(rows) == 0 {
		return nil
	}
	return tx.Clauses(clause.OnConflict{DoNothing: true}).Create(&rows).Error
}

// reconcileInvalidForwardPortLinksTx removes markers that no longer match the
// configured rule target or downstream entry after an unclean shutdown or
// direct database edit. Normal mutations already clean affected rows inline.
func reconcileInvalidForwardPortLinksTx(tx *gorm.DB) error {
	var links []model.ForwardPortLink
	if err := tx.Find(&links).Error; err != nil {
		return err
	}
	if len(links) == 0 {
		return nil
	}
	remove := make([]int64, 0)
	for _, link := range links {
		if link.UpstreamForwardID <= 0 || link.DownstreamForwardID <= 0 || link.UpstreamForwardID == link.DownstreamForwardID {
			remove = append(remove, link.ID)
			continue
		}
		upstream, err := firstOrNil[model.Forward](tx.Select("id", "remote_addr").Where("id = ?", link.UpstreamForwardID))
		if err != nil {
			return err
		}
		if upstream == nil {
			remove = append(remove, link.ID)
			continue
		}
		specs := network.ParseTargetSpecs(upstream.RemoteAddr)
		if link.UpstreamTargetIndex < 0 || link.UpstreamTargetIndex >= len(specs) {
			remove = append(remove, link.ID)
			continue
		}
		spec := specs[link.UpstreamTargetIndex]
		if spec.Port <= 0 || network.NormalizeTargetHost(spec.Host) != link.UpstreamHost || spec.Port != link.UpstreamPort {
			remove = append(remove, link.ID)
			continue
		}
		downstream, err := firstOrNil[model.Forward](tx.Select("id").Where("id = ?", link.DownstreamForwardID))
		if err != nil {
			return err
		}
		if downstream == nil {
			remove = append(remove, link.ID)
			continue
		}
		var count int64
		if err := tx.Model(&model.ForwardPort{}).
			Where("forward_id = ? AND node_id = ? AND port = ?", link.DownstreamForwardID, link.DownstreamNodeID, link.DownstreamPort).
			Count(&count).Error; err != nil {
			return err
		}
		if count == 0 {
			remove = append(remove, link.ID)
		}
	}
	if len(remove) == 0 {
		return nil
	}
	return tx.Where("id IN ?", remove).Delete(&model.ForwardPortLink{}).Error
}

// reconcileForwardPortLinksUpstreamTx removes markers whose configured
// upstream target no longer exists at the same index/host/port.
type linkTargetKey struct {
	index int
	host  string
	port  int
}

type linkEntryKey struct {
	nodeID int64
	port   int
}

func reconcileForwardPortLinksUpstreamTx(tx *gorm.DB, forwardID int64, remoteAddr string) error {
	specs := network.ParseTargetSpecs(remoteAddr)
	valid := make(map[linkTargetKey]struct{}, len(specs))
	for _, spec := range specs {
		if spec.Port <= 0 {
			continue
		}
		valid[linkTargetKey{spec.Index, network.NormalizeTargetHost(spec.Host), spec.Port}] = struct{}{}
	}
	var rows []model.ForwardPortLink
	if err := tx.Where("upstream_forward_id = ?", forwardID).Find(&rows).Error; err != nil {
		return err
	}
	remove := make([]int64, 0)
	for _, row := range rows {
		key := linkTargetKey{row.UpstreamTargetIndex, row.UpstreamHost, row.UpstreamPort}
		if _, ok := valid[key]; !ok {
			remove = append(remove, row.ID)
		}
	}
	if len(remove) == 0 {
		return nil
	}
	return tx.Where("id IN ?", remove).Delete(&model.ForwardPortLink{}).Error
}

// reconcileForwardPortLinksDownstreamTx removes markers whose selected
// downstream entry port no longer exists on that forward.
func reconcileForwardPortLinksDownstreamTx(tx *gorm.DB, forwardID int64) error {
	var rows []model.ForwardPortLink
	if err := tx.Where("downstream_forward_id = ?", forwardID).Find(&rows).Error; err != nil {
		return err
	}
	if len(rows) == 0 {
		return nil
	}
	var ports []model.ForwardPort
	if err := tx.Where("forward_id = ?", forwardID).Find(&ports).Error; err != nil {
		return err
	}
	exists := make(map[linkEntryKey]struct{}, len(ports))
	for _, p := range ports {
		exists[linkEntryKey{p.NodeID, p.Port}] = struct{}{}
	}
	remove := make([]int64, 0)
	for _, row := range rows {
		if _, ok := exists[linkEntryKey{row.DownstreamNodeID, row.DownstreamPort}]; !ok {
			remove = append(remove, row.ID)
		}
	}
	if len(remove) == 0 {
		return nil
	}
	return tx.Where("id IN ?", remove).Delete(&model.ForwardPortLink{}).Error
}
