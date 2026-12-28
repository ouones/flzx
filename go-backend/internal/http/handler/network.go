package handler

import (
	"context"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/netip"
	"sort"
	"strconv"
	"strings"

	"go-backend/internal/geo"
	"go-backend/internal/http/response"
	"go-backend/internal/network"
	"go-backend/internal/store/model"
)

func (h *Handler) networkSnapshot(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		response.WriteJSON(w, response.ErrDefault("请求失败"))
		return
	}
	userID, roleID, err := userRoleFromRequest(r)
	if err != nil {
		response.WriteJSON(w, response.Err(401, "无效的token或token已过期"))
		return
	}
	pending := make(map[int64]bool)
	h.forwardUpdates.Range(func(key, value any) bool {
		if id, ok := key.(int64); ok {
			pending[id] = true
		}
		return true
	})
	snapshot, err := h.buildNetworkSnapshot(userID, roleID, pending)
	if err != nil {
		if errors.Is(err, errForwardNotFound) {
			response.WriteJSON(w, response.ErrDefault(err.Error()))
			return
		}
		writeInternalError(w, "network.snapshot", err)
		return
	}
	h.applyLatencyResults(&snapshot, h.ensureLatency().now())
	response.WriteJSON(w, response.OK(snapshot))
}

func (h *Handler) buildNetworkSnapshot(userID int64, roleID int, pending map[int64]bool) (network.Snapshot, error) {
	scopeUserID := userID
	if roleID == 0 {
		scopeUserID = 0
	}
	forwards, err := h.repo.ListNetworkForwards(scopeUserID)
	if err != nil {
		return network.Snapshot{}, err
	}
	forwardIDs := make([]int64, 0, len(forwards))
	tunnelIDSet := make(map[int64]struct{})
	tunnelIDs := make([]int64, 0)
	for _, f := range forwards {
		forwardIDs = append(forwardIDs, f.ID)
		if _, ok := tunnelIDSet[f.TunnelID]; !ok {
			tunnelIDSet[f.TunnelID] = struct{}{}
			tunnelIDs = append(tunnelIDs, f.TunnelID)
		}
	}
	portsByForward, err := h.repo.ListForwardPortsByForwardIDs(forwardIDs)
	if err != nil {
		return network.Snapshot{}, err
	}
	tunnels, err := h.repo.ListNetworkTunnelsByIDs(tunnelIDs)
	if err != nil {
		return network.Snapshot{}, err
	}
	chainEntries, err := h.repo.ListNetworkChainEntries(tunnelIDs)
	if err != nil {
		return network.Snapshot{}, err
	}
	tunnelMap := make(map[int64]network.Tunnel, len(tunnels))
	for _, t := range tunnels {
		tunnelMap[t.ID] = network.Tunnel{
			ID:           t.ID,
			Name:         t.Name,
			Status:       t.Status,
			IPPreference: t.IPPreference,
		}
	}
	protocolByTunnelNode := make(map[string]string, len(chainEntries))
	for _, entry := range chainEntries {
		key := fmt.Sprintf("%d:%d", entry.TunnelID, entry.NodeID)
		if _, exists := protocolByTunnelNode[key]; !exists {
			protocolByTunnelNode[key] = entry.Protocol
		}
	}

	var nodeRows []model.NetworkNode
	if roleID == 0 {
		nodeRows, err = h.repo.ListAllNetworkNodes()
	} else {
		nodeIDSet := make(map[int64]struct{})
		nodeIDs := make([]int64, 0)
		for _, ports := range portsByForward {
			for _, port := range ports {
				if _, ok := nodeIDSet[port.NodeID]; !ok {
					nodeIDSet[port.NodeID] = struct{}{}
					nodeIDs = append(nodeIDs, port.NodeID)
				}
			}
		}
		nodeRows, err = h.repo.ListNetworkNodesByIDs(nodeIDs)
	}
	if err != nil {
		return network.Snapshot{}, err
	}
	geoIndex := h.newGeoContext()
	nodeMap := make(map[int64]network.Node, len(nodeRows))
	for _, n := range nodeRows {
		location := geo.ResolveNode(h.geoDB, n.CountryOverride, geo.NodeAddresses{
			IPv4:    n.ServerIPv4,
			IPv6:    n.ServerIPv6,
			Generic: n.ServerIP,
		})
		nodeMap[n.ID] = network.Node{
			ID:            n.ID,
			Name:          n.Name,
			Status:        n.Status,
			ServerIP:      n.ServerIP,
			ServerIPv4:    n.ServerIPv4,
			ServerIPv6:    n.ServerIPv6,
			ExtraIPs:      n.ExtraIPs,
			TCPListenAddr: n.TCPListenAddr,
			UDPListenAddr: n.UDPListenAddr,
			CountryCode:   location.CountryCode,
			CountrySource: string(location.CountrySource),
			CountryName:   geo.DisplayName(location),
		}
	}

	forwardMap := make(map[int64]network.Forward, len(forwards))
	networkForwards := make([]network.Forward, 0, len(forwards))
	for _, f := range forwards {
		nf := network.Forward{
			ID:            f.ID,
			UserID:        f.UserID,
			UserName:      f.UserName,
			Name:          f.Name,
			TunnelID:      f.TunnelID,
			TunnelName:    f.TunnelName,
			RemoteAddr:    f.RemoteAddr,
			Strategy:      f.Strategy,
			Status:        f.Status,
			PauseReason:   f.PauseReason,
			PausePending:  f.PausePending,
			ResumePending: f.ResumePending,
			Inx:           f.Inx,
			SavePending:   pending[f.ID],
		}
		forwardMap[f.ID] = nf
		networkForwards = append(networkForwards, nf)
	}
	networkPorts := make(map[int64][]network.EntryPort, len(portsByForward))
	for forwardID, ports := range portsByForward {
		f := forwardMap[forwardID]
		list := make([]network.EntryPort, 0, len(ports))
		for _, port := range ports {
			protocol := protocolByTunnelNode[fmt.Sprintf("%d:%d", f.TunnelID, port.NodeID)]
			list = append(list, network.EntryPort{
				ForwardID: forwardID,
				NodeID:    port.NodeID,
				Port:      port.Port,
				BindIP:    port.InIP,
				Protocol:  protocol,
			})
		}
		networkPorts[forwardID] = list
	}

	scopeKey := fmt.Sprintf("admin:%d:%d", userID, roleID)
	resolver := networkResolveAdmin
	if roleID != 0 {
		scopeKey, err = h.networkScopeKey(userID, roleID)
		if err != nil {
			return network.Snapshot{}, err
		}
		resolver = networkResolveUser
	}
	return network.BuildSnapshot(network.Input{
		ActorID:   userID,
		ActorRole: roleID,
		ScopeKey:  scopeKey,
		Forwards:  networkForwards,
		Ports:     networkPorts,
		Nodes:     nodeMap,
		Tunnels:   tunnelMap,
		Resolve:   resolver,
		ResolveLocation: func(host string, ownerNodeID int64) network.GeoLocation {
			var location geo.Location
			if ownerNodeID != 0 {
				location = geoIndex.resolveEntry(host, ownerNodeID)
			} else {
				location = geoIndex.resolveHost(host)
			}
			return network.GeoLocation{
				CountryCode:   location.CountryCode,
				CountrySource: string(location.CountrySource),
				CountryName:   geo.DisplayName(location),
			}
		},
	}), nil
}

func (h *Handler) networkScopeKey(userID int64, roleID int) (string, error) {
	user, err := h.repo.GetUserByID(userID)
	if err != nil {
		return "", err
	}
	if user == nil {
		return "", errForwardNotFound
	}
	parts := []string{fmt.Sprintf("u:%d:%d:%d:%d:%d:%d:%d:%d:%d:%d", user.ID, user.RoleID, user.Status, user.ExpTime, user.Num, user.Flow, user.FlowMiB, user.InFlow, user.OutFlow, user.FlowResetTime)}
	if roleID != 0 {
		grants, err := h.repo.ListNetworkUserTunnels(userID)
		if err != nil {
			return "", err
		}
		sort.Slice(grants, func(i, j int) bool {
			if grants[i].TunnelID != grants[j].TunnelID {
				return grants[i].TunnelID < grants[j].TunnelID
			}
			return grants[i].ID < grants[j].ID
		})
		for _, g := range grants {
			parts = append(parts, fmt.Sprintf("g:%d:%d:%d:%d:%d:%d:%d:%d:%d:%d", g.TunnelID, g.Status, g.Num, g.Flow, g.FlowMiB, g.InFlow, g.OutFlow, g.ExpTime, g.FlowResetTime, g.FlowResetAt))
		}
	}
	return strings.Join(parts, "|"), nil
}

func networkResolveAdmin(_ context.Context, host string, _ int) ([]string, error) {
	ips, err := lookupForwardIPs(host)
	if err != nil {
		return nil, err
	}
	return ipStrings(ips), nil
}

func networkResolveUser(_ context.Context, host string, port int) ([]string, error) {
	ips, err := lookupForwardIPs(host)
	if err != nil || len(ips) == 0 {
		return nil, fmt.Errorf("无法解析目标地址 %q", host)
	}
	out := make([]string, 0, len(ips))
	seen := make(map[string]struct{}, len(ips))
	for _, ip := range ips {
		addr, ok := netip.AddrFromSlice(ip)
		if !ok {
			continue
		}
		addr = addr.Unmap()
		text := addr.String()
		if _, ok := seen[text]; ok {
			continue
		}
		if !DisableSafeRemoteAddrCheckForTesting && !isPublicForwardIP(ip) {
			return nil, fmt.Errorf("普通用户的目标地址 %q 不允许指向本机、内网或特殊用途地址", net.JoinHostPort(host, strconv.Itoa(port)))
		}
		seen[text] = struct{}{}
		out = append(out, text)
	}
	if len(out) == 0 {
		return nil, fmt.Errorf("无法解析目标地址 %q", host)
	}
	if !DisableSafeRemoteAddrCheckForTesting && len(out) > maxForwardResolvedIPs {
		return nil, fmt.Errorf("目标地址解析结果数量超过上限 (%d)", maxForwardResolvedIPs)
	}
	return out, nil
}

func ipStrings(ips []net.IP) []string {
	out := make([]string, 0, len(ips))
	for _, ip := range ips {
		out = append(out, ip.String())
	}
	return out
}
