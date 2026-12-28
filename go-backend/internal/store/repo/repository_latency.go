package repo

import "go-backend/internal/store/model"

// ListUserTunnelsByUserIDs loads tunnel grants for a set of users in one query.
// Latency snapshots use it to decide whether rules are eligible for probing
// without issuing one query per segment.
func (r *Repository) ListUserTunnelsByUserIDs(userIDs []int64) ([]model.UserTunnel, error) {
	if err := r.ensureReady(); err != nil {
		return nil, err
	}
	if len(userIDs) == 0 {
		return []model.UserTunnel{}, nil
	}
	var grants []model.UserTunnel
	if err := r.db.Where("user_id IN ?", userIDs).Order("user_id ASC, tunnel_id ASC, id ASC").Find(&grants).Error; err != nil {
		return nil, err
	}
	return grants, nil
}
