package repo

import (
	"strings"

	"go-backend/internal/store/model"
)

func (r *Repository) ListNetworkForwards() ([]model.NetworkForward, error) {
	if err := r.ensureReady(); err != nil {
		return nil, err
	}
	type row struct {
		ID           int64
		Name         string
		TunnelID     int64
		TunnelName   string
		RemoteAddr   string
		Strategy     string
		Status       int
		PauseReason  string
		PausePending int
		Inx          int
	}
	var rows []row
	if err := r.db.Model(&model.Forward{}).Select("forward.id, forward.name, forward.tunnel_id, COALESCE(tunnel.name, '') AS tunnel_name, forward.remote_addr, COALESCE(NULLIF(forward.strategy, ''), 'round') AS strategy, forward.status, COALESCE(forward.pause_reason, '') AS pause_reason, forward.pause_pending, forward.inx").
		Joins("LEFT JOIN tunnel ON tunnel.id = forward.tunnel_id").Order("forward.inx ASC, forward.id ASC").Find(&rows).Error; err != nil {
		return nil, err
	}
	out := make([]model.NetworkForward, 0, len(rows))
	for _, item := range rows {
		out = append(out, model.NetworkForward{
			ID:           item.ID,
			Name:         item.Name,
			TunnelID:     item.TunnelID,
			TunnelName:   item.TunnelName,
			RemoteAddr:   item.RemoteAddr,
			Strategy:     item.Strategy,
			Status:       item.Status,
			PauseReason:  item.PauseReason,
			PausePending: item.PausePending,
			Inx:          item.Inx,
		})
	}
	return out, nil
}

func (r *Repository) ListAllNetworkNodes() ([]model.NetworkNode, error) {
	if err := r.ensureReady(); err != nil {
		return nil, err
	}
	var nodes []model.Node
	if err := r.db.Order("inx ASC, id ASC").Find(&nodes).Error; err != nil {
		return nil, err
	}
	return networkNodesFromModels(nodes), nil
}

func networkNodesFromModels(nodes []model.Node) []model.NetworkNode {
	out := make([]model.NetworkNode, 0, len(nodes))
	for _, n := range nodes {
		out = append(out, model.NetworkNode{
			ID:              n.ID,
			Name:            n.Name,
			Status:          n.Status,
			ServerIP:        n.ServerIP,
			ServerIPv4:      n.ServerIPV4.String,
			ServerIPv6:      n.ServerIPV6.String,
			ExtraIPs:        n.ExtraIPs.String,
			TCPListenAddr:   n.TCPListenAddr,
			UDPListenAddr:   n.UDPListenAddr,
			CountryOverride: strings.TrimSpace(n.CountryOverride.String),
		})
	}
	return out
}

func (r *Repository) ListNetworkTunnelsByIDs(ids []int64) ([]model.NetworkTunnel, error) {
	if err := r.ensureReady(); err != nil {
		return nil, err
	}
	if len(ids) == 0 {
		return []model.NetworkTunnel{}, nil
	}
	var tunnels []model.Tunnel
	if err := r.db.Where("id IN ?", ids).Find(&tunnels).Error; err != nil {
		return nil, err
	}
	out := make([]model.NetworkTunnel, 0, len(tunnels))
	for _, t := range tunnels {
		out = append(out, model.NetworkTunnel{
			ID:           t.ID,
			Name:         t.Name,
			Status:       t.Status,
			IPPreference: t.IPPreference,
		})
	}
	return out, nil
}

func (r *Repository) ListNetworkChainEntries(tunnelIDs []int64) ([]model.NetworkChainEntry, error) {
	if err := r.ensureReady(); err != nil {
		return nil, err
	}
	if len(tunnelIDs) == 0 {
		return []model.NetworkChainEntry{}, nil
	}
	var rows []model.ChainTunnel
	if err := r.db.Where("tunnel_id IN ? AND chain_type = ?", tunnelIDs, "1").
		Order("tunnel_id ASC, inx ASC, id ASC").Find(&rows).Error; err != nil {
		return nil, err
	}
	out := make([]model.NetworkChainEntry, 0, len(rows))
	for _, row := range rows {
		protocol := ""
		if row.Protocol.Valid {
			protocol = row.Protocol.String
		}
		out = append(out, model.NetworkChainEntry{
			TunnelID: row.TunnelID,
			NodeID:   row.NodeID,
			Protocol: protocol,
		})
	}
	return out, nil
}
