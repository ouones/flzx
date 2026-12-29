package repo

import (
	"strings"

	"go-backend/internal/portrange"
	"go-backend/internal/store/model"
)

func (r *Repository) ListEnabledTunnelSummaries() ([]map[string]interface{}, error) {
	if err := r.ensureReady(); err != nil {
		return nil, err
	}
	query := r.db.Model(&model.Tunnel{}).Where("tunnel.status = 1")
	var rows []struct {
		ID     int64
		Name   string
		NodeID int64
		Port   string
	}
	err := query.Select("tunnel.id, tunnel.name, COALESCE(c.node_id, 0) AS node_id, COALESCE(n.port, '') AS port").
		Joins("LEFT JOIN chain_tunnel c ON c.tunnel_id = tunnel.id AND c.chain_type = ?", "1").
		Joins("LEFT JOIN node n ON n.id = c.node_id").
		Order("tunnel.inx ASC, tunnel.id ASC, c.inx ASC").Find(&rows).Error
	if err != nil {
		return nil, err
	}

	items := make([]map[string]interface{}, 0, len(rows))
	for i := 0; i < len(rows); {
		row := rows[i]
		var common portrange.Ranges
		for i < len(rows) && rows[i].ID == row.ID {
			if rows[i].NodeID > 0 {
				ranges := portrange.Parse(rows[i].Port)
				if common == nil {
					common = ranges
				} else {
					common = common.Intersect(ranges)
				}
			}
			i++
		}
		item := map[string]interface{}{"id": row.ID, "name": row.Name, "portRanges": common}
		if common == nil {
			item["portRanges"] = portrange.Ranges{}
		}
		if len(common) > 0 {
			// Old clients know only the outer bounds.
			item["portRangeMin"] = common[0].Min
			item["portRangeMax"] = common[len(common)-1].Max
		}
		items = append(items, item)
	}
	return items, nil
}

func (r *Repository) ListTunnels() ([]map[string]interface{}, error) {
	if err := r.ensureReady(); err != nil {
		return nil, err
	}

	var tunnels []model.Tunnel
	if err := r.db.Order("inx ASC, id ASC").Find(&tunnels).Error; err != nil {
		return nil, err
	}

	tunnelMap := make(map[int64]map[string]interface{})
	orderedIDs := make([]int64, 0, len(tunnels))

	for _, t := range tunnels {
		tunnelMap[t.ID] = map[string]interface{}{
			"id": t.ID, "inx": t.Inx, "name": t.Name,
			"type":   1,
			"status": t.Status, "createdTime": t.CreatedTime,
			"inIp":         nullableString(t.InIP),
			"ipPreference": t.IPPreference,
			"inFlow":       t.InFlow,
			"outFlow":      t.OutFlow,
			"inNodeId":     make([]map[string]interface{}, 0),
		}
		orderedIDs = append(orderedIDs, t.ID)
	}

	// Build node IP map
	nodeIPMap := map[int64]string{}
	var nodeList []model.Node
	if err := r.db.Select("id, server_ip").Find(&nodeList).Error; err == nil {
		for _, n := range nodeList {
			nodeIPMap[n.ID] = n.ServerIP
		}
	}

	// Load chain tunnels (entry nodes)
	var chains []model.ChainTunnel
	if err := r.db.Where("chain_type = ?", "1").Order("tunnel_id ASC, inx ASC, id ASC").Find(&chains).Error; err != nil {
		return nil, err
	}

	inNodeIPs := map[int64][]string{}

	for _, c := range chains {
		t, ok := tunnelMap[c.TunnelID]
		if !ok {
			continue
		}

		inx := int64(0)
		if c.Inx.Valid {
			inx = c.Inx.Int64
		}

		nodeObj := map[string]interface{}{
			"nodeId":    c.NodeID,
			"chainType": 1,
			"inx":       inx,
		}
		if c.Strategy.Valid {
			nodeObj["strategy"] = c.Strategy.String
		}

		t["inNodeId"] = append(t["inNodeId"].([]map[string]interface{}), nodeObj)
		if ip, ok := nodeIPMap[c.NodeID]; ok && ip != "" {
			inNodeIPs[c.TunnelID] = append(inNodeIPs[c.TunnelID], ip)
		}
	}

	for _, id := range orderedIDs {
		t := tunnelMap[id]
		if t == nil {
			continue
		}
		if s, ok := t["inIp"].(string); !ok || strings.TrimSpace(s) == "" {
			if ips := inNodeIPs[id]; len(ips) > 0 {
				t["inIp"] = strings.Join(ips, ",")
			}
		}
	}

	result := make([]map[string]interface{}, 0, len(orderedIDs))
	for _, id := range orderedIDs {
		if t, ok := tunnelMap[id]; ok {
			result = append(result, t)
		}
	}
	return result, nil
}
