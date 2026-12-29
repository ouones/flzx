package repo

import (
	"net/netip"
	"strings"

	"go-backend/internal/portrange"
	"go-backend/internal/store/model"
)

// normalizeEntryIP returns a canonical IPv4 or IPv6 literal, rejecting
// domains, ports, zones and unspecified addresses. Rule entries only come
// from managed entry server addresses.
func normalizeEntryIP(raw string) (string, bool) {
	text := strings.TrimSpace(raw)
	if strings.HasPrefix(text, "[") && strings.HasSuffix(text, "]") {
		text = text[1 : len(text)-1]
	}
	addr, err := netip.ParseAddr(text)
	if err != nil || addr.Zone() != "" || addr.IsUnspecified() {
		return "", false
	}
	return addr.Unmap().String(), true
}

func splitEntryIPs(raw string) []string {
	out := make([]string, 0)
	seen := map[string]bool{}
	for _, part := range strings.Split(strings.ReplaceAll(raw, "\n", ","), ",") {
		if ip, ok := normalizeEntryIP(part); ok && !seen[ip] {
			seen[ip] = true
			out = append(out, ip)
		}
	}
	return out
}

func nodeEntryIPs(serverIP, serverIPV4, serverIPV6, extraIPs, preference string) []string {
	v4 := splitEntryIPs(serverIPV4)
	v6 := splitEntryIPs(serverIPV6)
	if len(v4) == 0 && len(v6) == 0 {
		if ip, ok := normalizeEntryIP(serverIP); ok {
			if parsed, _ := netip.ParseAddr(ip); parsed.Is6() {
				v6 = []string{ip}
			} else {
				v4 = []string{ip}
			}
		}
	}
	extra := splitEntryIPs(extraIPs)
	out := make([]string, 0)
	if strings.TrimSpace(preference) == "v6" {
		out = append(out, v6...)
		out = append(out, v4...)
	} else {
		out = append(out, v4...)
		out = append(out, v6...)
	}
	out = append(out, extra...)
	return out
}

// TunnelListenOption is what a forward on a tunnel may listen on: the
// addresses of its entry servers (or the tunnel's own entry address when they
// have none), as the admin forward form offers them.
type TunnelListenOption struct {
	EntryCount int
	IPs        []string
}

// TunnelListenOptions returns the listen choices of the given tunnels.
func (r *Repository) TunnelListenOptions(tunnelIDs []int64) (map[int64]TunnelListenOption, error) {
	if err := r.ensureReady(); err != nil {
		return nil, err
	}
	out := make(map[int64]TunnelListenOption, len(tunnelIDs))
	if len(tunnelIDs) == 0 {
		return out, nil
	}
	type entry struct {
		TunnelID int64
		NodeID   int64
	}
	var entries []entry
	if err := r.db.Model(&model.ChainTunnel{}).Select("tunnel_id, node_id").
		Where("tunnel_id IN ? AND chain_type = ?", tunnelIDs, "1").
		Order("inx ASC, id ASC").Find(&entries).Error; err != nil {
		return nil, err
	}
	nodeIDs := make([]int64, 0, len(entries))
	for _, e := range entries {
		nodeIDs = append(nodeIDs, e.NodeID)
	}
	nodes := map[int64]model.Node{}
	if len(nodeIDs) > 0 {
		var rows []model.Node
		if err := r.db.Select("id, server_ip, server_ip_v4, server_ip_v6, extra_ips").
			Where("id IN ?", nodeIDs).Find(&rows).Error; err != nil {
			return nil, err
		}
		for _, n := range rows {
			nodes[n.ID] = n
		}
	}
	preference := map[int64]string{}
	var tunnels []model.Tunnel
	if err := r.db.Select("id, ip_preference").Where("id IN ?", tunnelIDs).Find(&tunnels).Error; err != nil {
		return nil, err
	}
	for _, t := range tunnels {
		preference[t.ID] = t.IPPreference
	}
	seen := map[int64]map[string]bool{}
	for _, id := range tunnelIDs {
		out[id] = TunnelListenOption{IPs: []string{}}
		seen[id] = map[string]bool{}
	}
	for _, e := range entries {
		opt := out[e.TunnelID]
		opt.EntryCount++
		if n, ok := nodes[e.NodeID]; ok {
			for _, ip := range nodeEntryIPs(n.ServerIP, n.ServerIPV4.String, n.ServerIPV6.String, n.ExtraIPs.String, preference[e.TunnelID]) {
				if !seen[e.TunnelID][ip] {
					seen[e.TunnelID][ip] = true
					opt.IPs = append(opt.IPs, ip)
				}
			}
		}
		out[e.TunnelID] = opt
	}
	return out, nil
}

func (r *Repository) ListEnabledTunnelSummaries() ([]map[string]interface{}, error) {
	return r.ListEnabledTunnelSummariesForUser(0)
}

func (r *Repository) ListEnabledTunnelSummariesForUser(userID int64) ([]map[string]interface{}, error) {
	if err := r.ensureReady(); err != nil {
		return nil, err
	}
	query := r.db.Model(&model.Tunnel{}).Where("tunnel.status = 1")
	if userID != 0 {
		query = query.Joins("INNER JOIN user_tunnel ut ON ut.tunnel_id = tunnel.id").
			Where("ut.user_id = ? AND ut.status = 1", userID)
	}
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

	// Build node IP map from managed IPv4/IPv6 fields only (never domains).
	nodeIPMap := map[int64]string{}
	nodeIPV6Map := map[int64]string{}
	var nodeList []model.Node
	if err := r.db.Select("id, server_ip, server_ip_v4, server_ip_v6").Find(&nodeList).Error; err == nil {
		for _, n := range nodeList {
			ip := ""
			if v4, ok := normalizeEntryIP(n.ServerIPV4.String); ok {
				ip = v4
			} else if v6, ok := normalizeEntryIP(n.ServerIPV6.String); ok {
				ip = v6
			} else if generic, ok := normalizeEntryIP(n.ServerIP); ok {
				ip = generic
			}
			nodeIPMap[n.ID] = ip
			if v6, ok := normalizeEntryIP(n.ServerIPV6.String); ok {
				nodeIPV6Map[n.ID] = v6
			}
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
		ip := nodeIPMap[c.NodeID]
		if pref, _ := t["ipPreference"].(string); strings.TrimSpace(pref) == "v6" && nodeIPV6Map[c.NodeID] != "" {
			ip = nodeIPV6Map[c.NodeID]
		}
		if ip != "" {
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
