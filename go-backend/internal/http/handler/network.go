package handler

import (
	"context"
	"errors"
	"fmt"
	"net/http"

	"go-backend/internal/geo"
	"go-backend/internal/http/response"
	"go-backend/internal/network"
	"go-backend/internal/store/model"
	"go-backend/internal/store/repo"
)

func (h *Handler) networkSnapshot(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		response.WriteJSON(w, response.ErrDefault("请求失败"))
		return
	}
	if _, err := userIDFromRequest(r); err != nil {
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
	snapshot, err := h.buildNetworkSnapshotContext(r.Context(), pending)
	if err != nil {
		if r.Context().Err() != nil {
			return
		}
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

func (h *Handler) buildNetworkSnapshot(pending map[int64]bool) (network.Snapshot, error) {
	return h.buildNetworkSnapshotContext(context.Background(), pending)
}

func (h *Handler) buildNetworkSnapshotContext(ctx context.Context, pending map[int64]bool) (network.Snapshot, error) {
	return h.buildNetworkSnapshotContextWithRepo(ctx, h.repo, pending, nil)
}

func (h *Handler) buildNetworkSnapshotContextWithRepo(ctx context.Context, r *repo.Repository, pending map[int64]bool, prefetched map[networkResolveKey]networkResolveResult) (network.Snapshot, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	if err := ctx.Err(); err != nil {
		return network.Snapshot{}, err
	}
	forwards, err := r.ListNetworkForwards()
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
	portsByForward, err := r.ListForwardPortsByForwardIDs(forwardIDs)
	if err != nil {
		return network.Snapshot{}, err
	}
	tunnels, err := r.ListNetworkTunnelsByIDs(tunnelIDs)
	if err != nil {
		return network.Snapshot{}, err
	}
	chainEntries, err := r.ListNetworkChainEntries(tunnelIDs)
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

	nodeRows, err := r.ListAllNetworkNodes()
	if err != nil {
		return network.Snapshot{}, err
	}
	geoIndex := h.newNetworkGeoContextWithRepo(r, nodeRows)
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
			ID:           f.ID,
			Name:         f.Name,
			TunnelID:     f.TunnelID,
			TunnelName:   f.TunnelName,
			RemoteAddr:   f.RemoteAddr,
			Strategy:     f.Strategy,
			Status:       f.Status,
			PauseReason:  f.PauseReason,
			PausePending: f.PausePending,
			Inx:          f.Inx,
			SavePending:  pending[f.ID],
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

	scopeKey := "admin:1"
	var linkRows []model.ForwardPortLink
	linkRows, err = r.ListNetworkForwardPortLinks(nil)
	if err != nil {
		return network.Snapshot{}, err
	}
	portLinks := make([]network.PortLink, 0, len(linkRows))
	for _, row := range linkRows {
		portLinks = append(portLinks, network.PortLink{
			ID:                  row.ID,
			UpstreamForwardID:   row.UpstreamForwardID,
			UpstreamTargetIndex: row.UpstreamTargetIndex,
			UpstreamHost:        row.UpstreamHost,
			UpstreamPort:        row.UpstreamPort,
			DownstreamForwardID: row.DownstreamForwardID,
			DownstreamNodeID:    row.DownstreamNodeID,
			DownstreamPort:      row.DownstreamPort,
		})
	}
	var labelRows []model.ForwardTargetLabel
	labelRows, err = r.ListNetworkForwardTargetLabels(nil)
	if err != nil {
		return network.Snapshot{}, err
	}
	targetLabels := make([]network.TargetLabel, 0, len(labelRows))
	for _, row := range labelRows {
		targetLabels = append(targetLabels, network.TargetLabel{
			ForwardID: row.ForwardID,
			Host:      row.TargetHost,
			Port:      row.TargetPort,
		})
	}
	domainResolver, err := h.newNetworkResolverWithRepo(r, forwards, prefetched)
	if err != nil {
		return network.Snapshot{}, err
	}
	snap, err := network.BuildSnapshotContext(ctx, network.Input{
		Context:      ctx,
		ScopeKey:     scopeKey,
		Forwards:     networkForwards,
		Ports:        networkPorts,
		Nodes:        nodeMap,
		Tunnels:      tunnelMap,
		PortLinks:    portLinks,
		TargetLabels: targetLabels,
		ResolveFor: func(ctx context.Context, forwardID int64, host string, port int) ([]string, error) {
			return domainResolver.resolve(ctx, forwardID, host, port)
		},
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
	})
	if err != nil {
		return network.Snapshot{}, err
	}
	if domainResolver.stale {
		return network.Snapshot{}, errNetworkResolveStale
	}
	return snap, nil
}
