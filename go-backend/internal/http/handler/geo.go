package handler

import (
	"os"
	"strings"
	"unicode"

	"go-backend/internal/geo"
	"go-backend/internal/store/model"
	"go-backend/internal/store/repo"
)

const defaultGeoDBPath = "/app/geo/country.mmdb"

func geoDBPath() string {
	for _, key := range []string{"FLZX_GEO_DB_PATH", "GEO_DB_PATH"} {
		if value := strings.TrimSpace(os.Getenv(key)); value != "" {
			return value
		}
	}
	return defaultGeoDBPath
}

func mapString(value any) string {
	s, _ := value.(string)
	return strings.TrimSpace(s)
}

func splitAddressList(raw string) []string {
	parts := strings.FieldsFunc(raw, func(r rune) bool {
		return r == ',' || r == ';' || unicode.IsSpace(r)
	})
	out := make([]string, 0, len(parts))
	for _, part := range parts {
		if trimmed := strings.TrimSpace(part); trimmed != "" {
			out = append(out, trimmed)
		}
	}
	return out
}

func nodeItemAddresses(item map[string]interface{}) []string {
	addresses := []string{
		mapString(item["serverIp"]),
		mapString(item["serverIpV4"]),
		mapString(item["serverIpV6"]),
	}
	addresses = append(addresses, splitAddressList(mapString(item["extraIPs"]))...)
	return addresses
}

func (h *Handler) nodeLocation(item map[string]interface{}) geo.Location {
	return geo.ResolveNode(h.geoDB, mapString(item["countryOverride"]), geo.NodeAddresses{
		IPv4:    mapString(item["serverIpV4"]),
		IPv6:    mapString(item["serverIpV6"]),
		Generic: mapString(item["serverIp"]),
	})
}

func (h *Handler) applyNodeGeo(items []map[string]interface{}) {
	for _, item := range items {
		location := h.nodeLocation(item)
		item["countryCode"] = location.CountryCode
		item["countrySource"] = string(location.CountrySource)
		item["countryName"] = geo.DisplayName(location)
	}
}

type geoContext struct {
	index     *geo.AddressIndex
	nodesByID map[int64]map[string]interface{}
}

func (h *Handler) newGeoContext() *geoContext {
	return h.newScopedGeoContext(nil)
}

// newScopedGeoContext keeps every node in the ownership index (so shared IPs
// never inherit a manual override) but only exposes manual overrides for
// authorized nodes. A nil set authorizes all nodes.
func (h *Handler) newScopedGeoContext(allowed map[int64]bool) *geoContext {
	ctx := &geoContext{
		index:     geo.NewAddressIndex(h.geoDB, nil),
		nodesByID: make(map[int64]map[string]interface{}),
	}
	nodes, err := h.repo.ListNodes()
	if err != nil {
		return ctx
	}
	owners := make([]geo.Owner, 0, len(nodes))
	ownerIndex := make(map[int64]int, len(nodes))
	for _, node := range nodes {
		id := asInt64(node["id"], 0)
		if id == 0 {
			continue
		}
		ctx.nodesByID[id] = node
		ownerIndex[id] = len(owners)
		override := ""
		if allowed == nil || allowed[id] {
			override = mapString(node["countryOverride"])
		}
		owners = append(owners, geo.Owner{
			NodeID:    id,
			Override:  override,
			Addresses: nodeItemAddresses(node),
		})
	}
	if bindings, bindErr := h.repo.ListNodeBindAddresses(); bindErr == nil {
		for nodeID, addresses := range bindings {
			if pos, ok := ownerIndex[nodeID]; ok {
				owners[pos].Addresses = append(owners[pos].Addresses, addresses...)
			}
		}
	}
	ctx.index = geo.NewAddressIndex(h.geoDB, owners)
	return ctx
}

// newNetworkGeoContext indexes only the nodes included in a network snapshot so
// ordinary users never inherit manual region overrides from hidden servers.
func (h *Handler) newNetworkGeoContext(nodes []model.NetworkNode) *geoContext {
	return h.newNetworkGeoContextWithRepo(h.repo, nodes)
}

func (h *Handler) newNetworkGeoContextWithRepo(r *repo.Repository, nodes []model.NetworkNode) *geoContext {
	ctx := &geoContext{
		index:     geo.NewAddressIndex(h.geoDB, nil),
		nodesByID: make(map[int64]map[string]interface{}),
	}
	owners := make([]geo.Owner, 0, len(nodes))
	ownerIndex := make(map[int64]int, len(nodes))
	for _, node := range nodes {
		addresses := []string{node.ServerIP, node.ServerIPv4, node.ServerIPv6}
		addresses = append(addresses, splitAddressList(node.ExtraIPs)...)
		ownerIndex[node.ID] = len(owners)
		owners = append(owners, geo.Owner{
			NodeID:    node.ID,
			Override:  node.CountryOverride,
			Addresses: addresses,
		})
	}
	if bindings, err := r.ListNodeBindAddresses(); err == nil {
		for nodeID, addresses := range bindings {
			if pos, ok := ownerIndex[nodeID]; ok {
				owners[pos].Addresses = append(owners[pos].Addresses, addresses...)
			}
		}
	}
	ctx.index = geo.NewAddressIndex(h.geoDB, owners)
	return ctx
}

func (ctx *geoContext) resolveEntry(host string, nodeID int64) geo.Location {
	if ctx == nil || ctx.index == nil {
		return geo.UnknownLocation()
	}
	return ctx.index.ResolveEntry(host, nodeID)
}

func (ctx *geoContext) resolveHost(host string) geo.Location {
	if ctx == nil || ctx.index == nil {
		return geo.UnknownLocation()
	}
	return ctx.index.ResolveHost(host)
}

func nodeOwnsHost(node map[string]interface{}, bindIP, host string) bool {
	for _, raw := range splitAddressList(bindIP) {
		if geo.NormalizeHost(raw) == host {
			return true
		}
	}
	for _, raw := range nodeItemAddresses(node) {
		if geo.NormalizeHost(raw) == host {
			return true
		}
	}
	return false
}

// applyForwardGeo adds per-address flags only for addresses already present in
// the authorized forward rows. Unrelated servers are never returned.
func (h *Handler) applyForwardGeo(items []map[string]interface{}, actorRole int) {
	if len(items) == 0 {
		return
	}
	ids := make([]int64, 0, len(items))
	for _, item := range items {
		if id := asInt64(item["id"], 0); id > 0 {
			ids = append(ids, id)
		}
	}
	portsByForward, err := h.repo.ListForwardPortsByForwardIDs(ids)
	if err != nil {
		return
	}
	var allowed map[int64]bool
	if actorRole != 0 {
		allowed = make(map[int64]bool)
		for _, ports := range portsByForward {
			for _, port := range ports {
				if port.NodeID > 0 {
					allowed[port.NodeID] = true
				}
			}
		}
	}
	ctx := h.newScopedGeoContext(allowed)
	if len(ctx.nodesByID) == 0 {
		return
	}
	index := ctx.index
	nodesByID := ctx.nodesByID
	for _, item := range items {
		id := asInt64(item["id"], 0)
		ports := portsByForward[id]
		locations := make(map[string]geo.Location)

		for _, raw := range splitAddressList(mapString(item["inIp"])) {
			host := geo.NormalizeHost(raw)
			if host == "" {
				continue
			}
			ownerIDs := make([]int64, 0, 1)
			seen := make(map[int64]bool)
			for _, port := range ports {
				node := nodesByID[port.NodeID]
				if node == nil || seen[port.NodeID] || !nodeOwnsHost(node, port.InIP, host) {
					continue
				}
				seen[port.NodeID] = true
				ownerIDs = append(ownerIDs, port.NodeID)
			}
			if len(ownerIDs) == 1 {
				locations[host] = index.ResolveEntry(host, ownerIDs[0])
			} else {
				locations[host] = index.ResolveHost(host)
			}
		}
		for _, raw := range splitAddressList(mapString(item["remoteAddr"])) {
			host := geo.NormalizeHost(raw)
			if host == "" {
				continue
			}
			if _, exists := locations[host]; exists {
				continue
			}
			locations[host] = index.ResolveHost(host)
		}
		item["addressGeo"] = locations
	}
}
