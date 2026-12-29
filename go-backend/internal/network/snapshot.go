package network

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net"
	"net/netip"
	"sort"
	"strconv"
	"strings"
	"time"
)

const (
	ScopeFull    = "full"
	ScopeVisible = "visible"

	LinkLinked     = "linked"
	LinkTerminal   = "terminal"
	LinkAmbiguous  = "ambiguous"
	LinkUnresolved = "unresolved"

	ProtocolTCP = "tcp"
	ProtocolUDP = "udp"

	ResultUntested    = "untested"
	ResultOK          = "ok"
	ResultTimeout     = "timeout"
	ResultFailed      = "failed"
	ResultBusy        = "busy"
	ResultExpired     = "expired"
	ResultPaused      = "paused"
	ResultOffline     = "offline"
	ResultUnsupported = "unsupported"
)

type entryKey struct {
	addr string
	port int
}

type entryCandidate struct {
	entryID   string
	forwardID int64
	protocols []string
}

type entryState struct {
	entry   Entry
	ports   []entryCandidate
	forward Forward
	paused  bool
}

type targetKey struct {
	forwardID int64
	index     int
}

type targetLabelKey struct {
	forwardID int64
	host      string
	port      int
}

type TargetSpec struct {
	Index int
	Raw   string
	Host  string
	Port  int
}

// ParseTargetSpecs exposes the same target splitting and parsing rules used by
// the snapshot builder so write validation and lifecycle cleanup stay aligned.
func ParseTargetSpecs(raw string) []TargetSpec {
	raws := splitTargets(raw)
	out := make([]TargetSpec, 0, len(raws))
	for i, item := range raws {
		host, port, err := parseTarget(item)
		if err != nil || port <= 0 {
			port = 0
		}
		out = append(out, TargetSpec{Index: i, Raw: item, Host: host, Port: port})
	}
	return out
}

func NormalizeTargetHost(host string) string {
	host = strings.Trim(strings.TrimSpace(host), "[]")
	if ip, ok := normalizeIP(host); ok {
		return ip
	}
	return strings.ToLower(host)
}

func FormatHostPort(host string, port int) string {
	host = strings.Trim(strings.TrimSpace(host), "[]")
	if host == "" {
		return ""
	}
	return net.JoinHostPort(host, strconv.Itoa(port))
}

type resolvedTarget struct {
	index   int
	raw     string
	host    string
	port    int
	kind    string
	ips     []string
	ixEntry bool
}

// BuildSnapshot derives the directed forwarding graph from authorization-scoped
// single-hop rules. It never mutates configuration and never drops a rule for a
// graph ambiguity; ambiguous/unresolved targets stay visible as segments.
func BuildSnapshot(in Input) Snapshot {
	snap, _ := BuildSnapshotContext(in.Context, in)
	return snap
}

// BuildSnapshotContext builds a snapshot while honoring cancellation during
// graph composition and DNS resolution.
func BuildSnapshotContext(ctx context.Context, in Input) (Snapshot, error) {
	if ctx == nil {
		ctx = in.Context
	}
	if ctx == nil {
		ctx = context.Background()
	}
	if err := ctx.Err(); err != nil {
		return Snapshot{}, err
	}
	now := in.Now
	if now <= 0 {
		now = time.Now().UnixMilli()
	}
	scope := ScopeFull
	if in.ActorRole != 0 {
		scope = ScopeVisible
	}

	forwards := make([]Forward, 0, len(in.Forwards))
	for _, f := range in.Forwards {
		if err := ctx.Err(); err != nil {
			return Snapshot{}, err
		}
		if in.ActorRole != 0 && f.UserID != in.ActorID {
			continue
		}
		if strings.TrimSpace(f.Strategy) == "" {
			f.Strategy = "round"
		}
		f.Strategy = strings.ToLower(strings.TrimSpace(f.Strategy))
		forwards = append(forwards, f)
	}
	sort.SliceStable(forwards, func(i, j int) bool {
		if forwards[i].Inx != forwards[j].Inx {
			return forwards[i].Inx < forwards[j].Inx
		}
		return forwards[i].ID < forwards[j].ID
	})

	// For normal users only nodes that are entry servers of their visible rules
	// are exposed. Admins see all managed nodes, including unused ones.
	visibleNodes := make(map[int64]Node)
	if in.ActorRole == 0 {
		for id, n := range in.Nodes {
			visibleNodes[id] = n
		}
	} else {
		for _, f := range forwards {
			for _, p := range in.Ports[f.ID] {
				if n, ok := in.Nodes[p.NodeID]; ok {
					visibleNodes[p.NodeID] = n
				}
			}
		}
	}

	entriesByForward := make(map[int64][]*entryState)
	entryByID := make(map[string]*entryState)
	index := make(map[entryKey][]entryCandidate)

	for _, f := range forwards {
		if err := ctx.Err(); err != nil {
			return Snapshot{}, err
		}
		tunnel := in.Tunnels[f.TunnelID]
		basePaused := f.Status != 1 || f.PausePending != 0
		if tunnel.ID != 0 && tunnel.Status != 1 {
			basePaused = true
		}
		for _, p := range in.Ports[f.ID] {
			if p.Port <= 0 {
				continue
			}
			node, hasNode := visibleNodes[p.NodeID]
			nodeName := fmt.Sprintf("node_%d", p.NodeID)
			if hasNode && strings.TrimSpace(node.Name) != "" {
				nodeName = node.Name
			}
			entryID := fmt.Sprintf("f%d-n%d-p%d", f.ID, p.NodeID, p.Port)
			if _, exists := entryByID[entryID]; exists {
				continue
			}
			bindIP := strings.TrimSpace(p.BindIP)
			wildcard := bindIP == "" || isWildcardIP(bindIP)
			protocols := entryProtocols(p.Protocol)
			addressesByProtocol := entryAddressesByProtocol(node, hasNode, bindIP, protocols)
			addresses := unionProtocolAddresses(protocols, addressesByProtocol)
			displayIP := ""
			if !wildcard {
				if addr, ok := normalizeIP(bindIP); ok {
					displayIP = addr
				}
			}
			if displayIP == "" && len(addresses) > 0 {
				displayIP = addresses[0]
			}
			entryCountryCode, entryCountrySource := node.CountryCode, node.CountrySource
			if in.ResolveLocation != nil && displayIP != "" {
				loc := in.ResolveLocation(displayIP, p.NodeID)
				entryCountryCode, entryCountrySource = loc.CountryCode, loc.CountrySource
			}
			entry := Entry{
				ID:            entryID,
				ForwardID:     f.ID,
				NodeID:        p.NodeID,
				NodeName:      nodeName,
				IP:            displayIP,
				Addresses:     addresses,
				Port:          p.Port,
				BindIP:        bindIP,
				Wildcard:      wildcard,
				Protocols:     protocols,
				TCPSupported:  containsProtocol(protocols, ProtocolTCP),
				CountryCode:   entryCountryCode,
				CountrySource: entryCountrySource,
			}
			state := &entryState{entry: entry, forward: f, paused: basePaused}
			addressProtocols := make(map[string][]string)
			for _, proto := range protocols {
				for _, addr := range addressesByProtocol[proto] {
					if !containsProtocol(addressProtocols[addr], proto) {
						addressProtocols[addr] = append(addressProtocols[addr], proto)
					}
				}
			}
			for _, addr := range addresses {
				ps := addressProtocols[addr]
				if len(ps) == 0 {
					continue
				}
				key := entryKey{addr: addr, port: p.Port}
				exists := false
				for _, existing := range index[key] {
					if existing.entryID == entryID {
						exists = true
						break
					}
				}
				if !exists {
					index[key] = append(index[key], entryCandidate{entryID: entryID, forwardID: f.ID, protocols: ps})
				}
			}
			entriesByForward[f.ID] = append(entriesByForward[f.ID], state)
			entryByID[entryID] = state
		}
	}

	// Map each visible managed server address to its node only when unique.
	nodeByAddress := make(map[string][]int64)
	for id, n := range visibleNodes {
		for _, addr := range nodeAddresses(n) {
			nodeByAddress[addr] = appendUniqueInt64(nodeByAddress[addr], id)
		}
	}

	resolver := in.Resolve
	if resolver == nil {
		resolver = func(context.Context, string, int) ([]string, error) {
			return nil, fmt.Errorf("no resolver")
		}
	}
	resolveCache := make(map[string][]string)
	resolveErr := make(map[string]error)
	resolveDomain := func(forwardID, ownerUserID int64, host string, port int) ([]string, error) {
		key := strings.ToLower(host) + ":" + strconv.Itoa(port)
		if in.ResolveFor != nil {
			key = fmt.Sprintf("%d|%d|%s", forwardID, ownerUserID, key)
		}
		if ips, ok := resolveCache[key]; ok {
			return ips, resolveErr[key]
		}
		var ips []string
		var err error
		if in.ResolveFor != nil {
			ips, err = in.ResolveFor(ctx, forwardID, ownerUserID, host, port)
		} else {
			ips, err = resolver(ctx, host, port)
		}
		normalized := normalizeIPList(ips)
		resolveCache[key] = normalized
		resolveErr[key] = err
		return normalized, err
	}

	targetLabels := make(map[targetLabelKey]struct{}, len(in.TargetLabels))
	for _, label := range in.TargetLabels {
		if label.ForwardID <= 0 || label.Port <= 0 || strings.TrimSpace(label.Host) == "" {
			continue
		}
		targetLabels[targetLabelKey{forwardID: label.ForwardID, host: NormalizeTargetHost(label.Host), port: label.Port}] = struct{}{}
	}

	results := make(map[string]SegmentResult)
	segments := make([]Segment, 0)
	var links []Link
	targetByForward := make(map[int64][]resolvedTarget)
	segmentsByTarget := make(map[targetKey][]string)
	autoLinkedSegments := make(map[string]bool)
	linkAdjacency := make(map[string]map[string]struct{})
	addLinkEdge := func(from, to string) {
		if from == "" || to == "" {
			return
		}
		targets := linkAdjacency[from]
		if targets == nil {
			targets = make(map[string]struct{})
			linkAdjacency[from] = targets
		}
		targets[to] = struct{}{}
	}
	linkReaches := func(start, target string) bool {
		if start == "" || target == "" {
			return false
		}
		visited := map[string]bool{start: true}
		queue := []string{start}
		for len(queue) > 0 {
			current := queue[0]
			queue = queue[1:]
			if current == target {
				return true
			}
			for next := range linkAdjacency[current] {
				if !visited[next] {
					visited[next] = true
					queue = append(queue, next)
				}
			}
		}
		return false
	}

	for _, f := range forwards {
		if err := ctx.Err(); err != nil {
			return Snapshot{}, err
		}
		tunnel := in.Tunnels[f.TunnelID]
		tunnelName := strings.TrimSpace(f.TunnelName)
		if tunnelName == "" {
			tunnelName = strings.TrimSpace(tunnel.Name)
		}
		rawTargets := splitTargets(f.RemoteAddr)
		parsedTargets := make([]resolvedTarget, 0, len(rawTargets))
		for i, raw := range rawTargets {
			if err := ctx.Err(); err != nil {
				return Snapshot{}, err
			}
			host, port, err := parseTarget(raw)
			rt := resolvedTarget{index: i, raw: raw, host: host, port: port}
			if err == nil && port > 0 {
				_, rt.ixEntry = targetLabels[targetLabelKey{forwardID: f.ID, host: NormalizeTargetHost(host), port: port}]
			}
			if err != nil || port <= 0 {
				rt.kind = "domain"
				parsedTargets = append(parsedTargets, rt)
				continue
			}
			if addr, ok := normalizeIP(host); ok {
				rt.kind = "ip"
				rt.ips = []string{addr}
			} else {
				rt.kind = "domain"
				ips, resolveErr := resolveDomain(f.ID, f.UserID, host, port)
				if resolveErr == nil && len(ips) > 0 {
					rt.ips = ips
				}
			}
			parsedTargets = append(parsedTargets, rt)
		}
		targetByForward[f.ID] = parsedTargets

		for _, es := range entriesByForward[f.ID] {
			if es == nil {
				continue
			}
			entry := es.entry
			for _, rt := range parsedTargets {
				if err := ctx.Err(); err != nil {
					return Snapshot{}, err
				}
				linkState, downstreamEntryIDs := matchTarget(entry, rt, index)
				// matchTarget returns one entry id per resolved IP when linked;
				// otherwise a single state applies to all segments of this target.
				if len(rt.ips) == 0 {
					seg := buildSegment(f, tunnelName, es, rt, len(parsedTargets), 0, "unresolved", entry.Protocols, nil, visibleNodes, nodeByAddress, in.ResolveLocation)
					seg.ID = fmt.Sprintf("%s-t%d-host:%s:%d", entry.ID, rt.index, strings.ToLower(rt.host), rt.port)
					segments = append(segments, seg)
					segmentsByTarget[targetKey{f.ID, rt.index}] = append(segmentsByTarget[targetKey{f.ID, rt.index}], seg.ID)
					continue
				}
				for ipIdx, ip := range rt.ips {
					seg := buildSegment(f, tunnelName, es, rt, len(parsedTargets), ipIdx, linkState, entry.Protocols, &ip, visibleNodes, nodeByAddress, in.ResolveLocation)
					seg.ID = fmt.Sprintf("%s-t%d-ip:%s:%d", entry.ID, rt.index, ip, rt.port)
					if linkState == LinkLinked && ipIdx < len(downstreamEntryIDs) {
						downstreamID := downstreamEntryIDs[ipIdx]
						if downstream, ok := entryByID[downstreamID]; ok {
							seg.Protocols = intersectProtocols(entry.Protocols, downstream.entry.Protocols)
							seg.TCPSupported = containsProtocol(seg.Protocols, ProtocolTCP)
							seg.Target.Managed = true
							// A uniquely matched downstream entry is the preferred
							// owner for a manual override; automatic location stays
							// tied to the actual target IP.
							if downstream.entry.CountrySource == "manual" {
								seg.Target.CountryCode = downstream.entry.CountryCode
								seg.Target.CountrySource = downstream.entry.CountrySource
								if in.ResolveLocation != nil {
									loc := in.ResolveLocation(ip, downstream.entry.NodeID)
									if loc.CountryName != "" {
										seg.Target.CountryName = loc.CountryName
									}
								}
							}
							links = append(links, Link{
								UpstreamSegmentID: seg.ID,
								EntryID:           downstreamID,
								ForwardID:         downstream.forward.ID,
								Source:            "auto",
							})
							addLinkEdge(seg.Entry.ID, downstreamID)
							autoLinkedSegments[seg.ID] = true
						}
					}
					segments = append(segments, seg)
					segmentsByTarget[targetKey{f.ID, rt.index}] = append(segmentsByTarget[targetKey{f.ID, rt.index}], seg.ID)
				}
			}
		}
	}

	if len(in.PortLinks) > 0 {
		segmentEntryID := make(map[string]string, len(segments))
		for _, seg := range segments {
			segmentEntryID[seg.ID] = seg.Entry.ID
		}
		orderedLinks := append([]PortLink(nil), in.PortLinks...)
		sort.SliceStable(orderedLinks, func(i, j int) bool { return orderedLinks[i].ID < orderedLinks[j].ID })
		for _, pl := range orderedLinks {
			if err := ctx.Err(); err != nil {
				return Snapshot{}, err
			}
			if pl.UpstreamTargetIndex < 0 || pl.DownstreamForwardID == pl.UpstreamForwardID {
				continue
			}
			targets := targetByForward[pl.UpstreamForwardID]
			if pl.UpstreamTargetIndex >= len(targets) {
				continue
			}
			rt := targets[pl.UpstreamTargetIndex]
			if NormalizeTargetHost(rt.host) != pl.UpstreamHost || rt.port != pl.UpstreamPort {
				continue
			}
			downstreamID := fmt.Sprintf("f%d-n%d-p%d", pl.DownstreamForwardID, pl.DownstreamNodeID, pl.DownstreamPort)
			downstream, ok := entryByID[downstreamID]
			if !ok || downstream == nil {
				continue
			}
			for _, segID := range segmentsByTarget[targetKey{pl.UpstreamForwardID, pl.UpstreamTargetIndex}] {
				if autoLinkedSegments[segID] {
					continue
				}
				sourceEntryID := segmentEntryID[segID]
				if sourceEntryID == "" || sourceEntryID == downstreamID || linkReaches(downstreamID, sourceEntryID) {
					continue
				}
				index := pl.UpstreamTargetIndex
				links = append(links, Link{
					UpstreamSegmentID:   segID,
					EntryID:             downstreamID,
					ForwardID:           downstream.forward.ID,
					Source:              "manual",
					MarkerID:            pl.ID,
					UpstreamForwardID:   pl.UpstreamForwardID,
					UpstreamTargetIndex: &index,
					UpstreamTarget:      FormatHostPort(rt.host, rt.port),
				})
				addLinkEdge(sourceEntryID, downstreamID)
			}
		}
	}
	externalByID := make(map[string]*ExternalNode)
	for i := range segments {
		seg := &segments[i]
		if seg.Target.Managed {
			continue
		}
		id := externalNodeKey(seg.Target.Host, seg.Target.IP)
		if id == "" {
			continue
		}
		seg.Target.ExternalNodeID = id
		node := externalByID[id]
		if node == nil {
			host := strings.TrimSpace(seg.Target.Host)
			if host == "" {
				host = seg.Target.IP
			}
			node = &ExternalNode{
				ID:            id,
				Host:          host,
				IP:            seg.Target.IP,
				Ports:         []int{},
				CountryCode:   seg.Target.CountryCode,
				CountrySource: seg.Target.CountrySource,
				CountryName:   seg.Target.CountryName,
			}
			externalByID[id] = node
		}
		if seg.Target.Port > 0 && !containsInt(node.Ports, seg.Target.Port) {
			node.Ports = append(node.Ports, seg.Target.Port)
		}
	}
	externalNodes := make([]ExternalNode, 0, len(externalByID))
	for _, node := range externalByID {
		sort.Ints(node.Ports)
		externalNodes = append(externalNodes, *node)
	}
	sort.Slice(externalNodes, func(i, j int) bool { return externalNodes[i].ID < externalNodes[j].ID })

	// Stable display order: rule order already drives generation; keep it.
	// Links are sorted for deterministic revision hashing and API output.
	sort.Slice(links, func(i, j int) bool {
		if links[i].UpstreamSegmentID != links[j].UpstreamSegmentID {
			return links[i].UpstreamSegmentID < links[j].UpstreamSegmentID
		}
		if links[i].EntryID != links[j].EntryID {
			return links[i].EntryID < links[j].EntryID
		}
		if links[i].ForwardID != links[j].ForwardID {
			return links[i].ForwardID < links[j].ForwardID
		}
		if links[i].Source != links[j].Source {
			return links[i].Source < links[j].Source
		}
		return links[i].MarkerID < links[j].MarkerID
	})

	nodes := make([]NodeRef, 0, len(visibleNodes))
	for _, n := range visibleNodes {
		nodes = append(nodes, NodeRef{
			ID:            n.ID,
			Name:          n.Name,
			Status:        n.Status,
			CountryCode:   n.CountryCode,
			CountrySource: n.CountrySource,
			CountryName:   n.CountryName,
		})
	}
	sort.Slice(nodes, func(i, j int) bool { return nodes[i].ID < nodes[j].ID })

	for i := range segments {
		seg := &segments[i]
		status := ResultUntested
		if seg.Paused {
			status = ResultPaused
		} else if nodeOffline(visibleNodes, seg.Entry.NodeID) || (seg.Target.NodeID != nil && nodeOffline(visibleNodes, *seg.Target.NodeID)) {
			status = ResultOffline
		} else if !seg.TCPSupported {
			status = ResultUnsupported
		}
		results[seg.ID] = SegmentResult{Status: status}
	}

	snap := Snapshot{
		Revision:      computeRevision(scope, in, nodes, externalNodes, segments, links),
		Scope:         scope,
		GeneratedAt:   now,
		Nodes:         nodes,
		ExternalNodes: externalNodes,
		Segments:      segments,
		Links:         links,
		Results:       results,
	}
	if snap.ExternalNodes == nil {
		snap.ExternalNodes = []ExternalNode{}
	}
	if snap.Links == nil {
		snap.Links = []Link{}
	}
	if snap.Segments == nil {
		snap.Segments = []Segment{}
	}
	if snap.Nodes == nil {
		snap.Nodes = []NodeRef{}
	}
	if err := ctx.Err(); err != nil {
		return Snapshot{}, err
	}
	return snap, nil
}

func buildSegment(f Forward, tunnelName string, es *entryState, rt resolvedTarget, targetCount, ipIdx int, state string, protocols []string, actualIP *string, visibleNodes map[int64]Node, nodeByAddress map[string][]int64, resolveLocation func(string, int64) GeoLocation) Segment {
	entry := es.entry
	protocolCopy := append([]string(nil), protocols...)
	ip := ""
	if actualIP != nil {
		ip = *actualIP
	}
	target := Target{
		Index:            rt.index,
		Count:            targetCount,
		Host:             rt.host,
		Raw:              rt.raw,
		IP:               ip,
		Port:             rt.port,
		Kind:             rt.kind,
		ResolutionSource: "panel",
		IXEntry:          rt.ixEntry,
	}
	if ip != "" {
		if ids := nodeByAddress[ip]; len(ids) > 0 {
			target.Managed = true
			if len(ids) == 1 {
				id := ids[0]
				if n, ok := visibleNodes[id]; ok {
					target.NodeID = &id
					if resolveLocation == nil {
						target.CountryCode = n.CountryCode
						target.CountrySource = n.CountrySource
						target.CountryName = n.CountryName
					}
				}
			}
		}
		if resolveLocation != nil {
			loc := resolveLocation(ip, 0)
			target.CountryCode = loc.CountryCode
			target.CountrySource = loc.CountrySource
			target.CountryName = loc.CountryName
		}
	}
	tc := containsProtocol(protocolCopy, ProtocolTCP)
	return Segment{
		ID:            "",
		ForwardID:     f.ID,
		ForwardName:   f.Name,
		TunnelID:      f.TunnelID,
		TunnelName:    tunnelName,
		UserID:        f.UserID,
		UserName:      f.UserName,
		Strategy:      f.Strategy,
		Status:        f.Status,
		Paused:        es.paused,
		SavePending:   f.SavePending,
		Entry:         entry,
		Target:        target,
		LinkState:     state,
		ResolvedCount: len(rt.ips),
		Protocols:     protocolCopy,
		TCPSupported:  tc,
	}
}

// countTargets is patched by BuildSnapshot below via target count; keeping this
// method avoids exposing internal parsing types.
func splitTargets(raw string) []string {
	raw = strings.ReplaceAll(raw, "\r", ",")
	raw = strings.ReplaceAll(raw, "\n", ",")
	parts := strings.Split(raw, ",")
	out := make([]string, 0, len(parts))
	for _, part := range parts {
		part = strings.TrimSpace(part)
		if part != "" {
			out = append(out, part)
		}
	}
	return out
}

func parseTarget(raw string) (string, int, error) {
	addr := strings.TrimSpace(raw)
	if addr == "" {
		return "", 0, fmt.Errorf("empty target")
	}
	host, portStr, err := net.SplitHostPort(addr)
	if err != nil {
		idx := strings.LastIndex(addr, ":")
		if idx <= 0 || idx >= len(addr)-1 {
			return addr, 0, err
		}
		host = strings.TrimSpace(addr[:idx])
		portStr = strings.TrimSpace(addr[idx+1:])
	}
	port, err := strconv.Atoi(portStr)
	if err != nil || port < 1 || port > 65535 {
		return host, 0, fmt.Errorf("invalid target port")
	}
	host = strings.Trim(strings.TrimSpace(host), "[]")
	return host, port, nil
}

func matchTarget(entry Entry, rt resolvedTarget, index map[entryKey][]entryCandidate) (string, []string) {
	if len(rt.ips) == 0 {
		return LinkUnresolved, nil
	}
	if rt.kind == "ip" {
		candidates := compatibleCandidates(index[entryKey{addr: rt.ips[0], port: rt.port}], entry.Protocols)
		switch len(candidates) {
		case 0:
			return LinkTerminal, nil
		case 1:
			return LinkLinked, []string{candidates[0].entryID}
		default:
			return LinkAmbiguous, nil
		}
	}
	// Domain: every valid resolved IP must uniquely point to the same entry.
	linked := make([]string, len(rt.ips))
	var common string
	anyMatched := false
	for i, ip := range rt.ips {
		candidates := compatibleCandidates(index[entryKey{addr: ip, port: rt.port}], entry.Protocols)
		switch len(candidates) {
		case 0:
			// One IP unmatched while another matches is partial: the caller turns this into ambiguous.
			linked[i] = ""
		case 1:
			anyMatched = true
			linked[i] = candidates[0].entryID
			if common == "" {
				common = candidates[0].entryID
			} else if common != candidates[0].entryID {
				return LinkAmbiguous, nil
			}
		default:
			return LinkAmbiguous, nil
		}
	}
	if !anyMatched {
		return LinkTerminal, nil
	}
	for _, id := range linked {
		if id == "" || id != common {
			return LinkAmbiguous, nil
		}
	}
	// For linked domain all ip segments share the same downstream entry.
	out := make([]string, len(rt.ips))
	for i := range out {
		out[i] = common
	}
	return LinkLinked, out
}

func compatibleCandidates(candidates []entryCandidate, protocols []string) []entryCandidate {
	if len(candidates) == 0 {
		return nil
	}
	out := make([]entryCandidate, 0, len(candidates))
	for _, c := range candidates {
		if len(intersectProtocols(protocols, c.protocols)) > 0 {
			out = append(out, c)
		}
	}
	return out
}

func entryProtocols(explicit string) []string {
	return ProtocolsForChainProtocol(explicit)
}

// ProtocolsForChainProtocol maps the stored chain protocol to actual L4
// listeners. Legacy database values (empty, tls/wss/mtcp/kcp, and bare
// tcp/udp persisted by the pre-Realm API) were ignored by realm and therefore
// keep listening on both TCP and UDP. Only explicit *-only markers select one
// protocol.
func ProtocolsForChainProtocol(explicit string) []string {
	switch strings.ToLower(strings.TrimSpace(explicit)) {
	case "udp-only", "udponly":
		return []string{ProtocolUDP}
	case "tcp-only", "tcponly":
		return []string{ProtocolTCP}
	default:
		return []string{ProtocolTCP, ProtocolUDP}
	}
}

func intersectProtocols(a, b []string) []string {
	out := make([]string, 0, 2)
	for _, p := range []string{ProtocolTCP, ProtocolUDP} {
		if containsProtocol(a, p) && containsProtocol(b, p) {
			out = append(out, p)
		}
	}
	return out
}

func containsProtocol(list []string, proto string) bool {
	for _, p := range list {
		if p == proto {
			return true
		}
	}
	return false
}

func isWildcardIP(host string) bool {
	host = strings.Trim(strings.TrimSpace(host), "[]")
	if host == "" {
		return true
	}
	addr, err := netip.ParseAddr(host)
	if err != nil {
		return false
	}
	addr = addr.Unmap()
	return addr.IsUnspecified()
}

func normalizeIP(raw string) (string, bool) {
	raw = strings.Trim(strings.TrimSpace(raw), "[]")
	if raw == "" {
		return "", false
	}
	addr, err := netip.ParseAddr(raw)
	if err != nil {
		return "", false
	}
	return addr.Unmap().String(), true
}

func normalizeIPList(values []string) []string {
	seen := make(map[string]struct{}, len(values))
	out := make([]string, 0, len(values))
	for _, raw := range values {
		ip, ok := normalizeIP(raw)
		if !ok {
			continue
		}
		if _, ok := seen[ip]; ok {
			continue
		}
		seen[ip] = struct{}{}
		out = append(out, ip)
	}
	sort.Strings(out)
	return out
}

func entryAddressesByProtocol(node Node, hasNode bool, bindIP string, protocols []string) map[string][]string {
	out := make(map[string][]string, len(protocols))
	for _, proto := range protocols {
		host := strings.TrimSpace(bindIP)
		if host == "" {
			if !hasNode {
				out[proto] = nil
				continue
			}
			host = protocolListenHost(node, proto)
		}
		out[proto] = addressesForListenHost(node, hasNode, host)
	}
	return out
}

func protocolListenHost(node Node, proto string) string {
	tcpHost := strings.TrimSpace(node.TCPListenAddr)
	if tcpHost == "" {
		tcpHost = "[::]"
	}
	if proto == ProtocolTCP {
		return tcpHost
	}
	udpHost := strings.TrimSpace(node.UDPListenAddr)
	if udpHost == "" {
		return tcpHost
	}
	return udpHost
}

func addressesForListenHost(node Node, hasNode bool, host string) []string {
	host = strings.Trim(strings.TrimSpace(host), "[]")
	if host == "" {
		return nil
	}
	if addr, err := netip.ParseAddr(host); err == nil {
		addr = addr.Unmap()
		if !addr.IsUnspecified() {
			return []string{addr.String()}
		}
		if !hasNode {
			return nil
		}
		addrs := nodeAddresses(node)
		if addr.Is4() {
			out := make([]string, 0, len(addrs))
			for _, item := range addrs {
				if parsed, parseErr := netip.ParseAddr(item); parseErr == nil && parsed.Is4() {
					out = append(out, item)
				}
			}
			return out
		}
		return addrs
	}
	if !hasNode {
		return []string{strings.ToLower(host)}
	}
	// Non-IP listen hosts are not produced by validation, but keep the actual
	// configured host visible rather than silently expanding node addresses.
	return []string{strings.ToLower(host)}
}

func unionProtocolAddresses(protocols []string, byProtocol map[string][]string) []string {
	out := make([]string, 0)
	seen := make(map[string]struct{})
	for _, proto := range protocols {
		for _, addr := range byProtocol[proto] {
			if _, ok := seen[addr]; ok {
				continue
			}
			seen[addr] = struct{}{}
			out = append(out, addr)
		}
	}
	return out
}

func nodeAddresses(n Node) []string {
	raw := []string{n.ServerIPv4, n.ServerIPv6, n.ServerIP}
	for _, part := range strings.FieldsFunc(n.ExtraIPs, func(r rune) bool {
		return r == ',' || r == '\n' || r == '\r' || r == ' ' || r == '\t'
	}) {
		raw = append(raw, part)
	}
	seen := make(map[string]struct{})
	out := make([]string, 0, len(raw))
	for _, value := range raw {
		ip, ok := normalizeIP(value)
		if !ok {
			continue
		}
		if addr, err := netip.ParseAddr(ip); err == nil && addr.IsUnspecified() {
			continue
		}
		if _, ok := seen[ip]; ok {
			continue
		}
		seen[ip] = struct{}{}
		out = append(out, ip)
	}
	return out
}

func appendUniqueInt64(list []int64, value int64) []int64 {
	for _, item := range list {
		if item == value {
			return list
		}
	}
	return append(list, value)
}

func nodeOffline(nodes map[int64]Node, nodeID int64) bool {
	n, ok := nodes[nodeID]
	return !ok || n.Status != 1
}

func computeRevision(scope string, in Input, nodes []NodeRef, externalNodes []ExternalNode, segments []Segment, links []Link) string {
	type hashPayload struct {
		Scope         string         `json:"scope"`
		ActorID       int64          `json:"actorId"`
		ActorRole     int            `json:"actorRole"`
		ScopeKey      string         `json:"scopeKey"`
		Nodes         []NodeRef      `json:"nodes"`
		ExternalNodes []ExternalNode `json:"externalNodes"`
		Segments      []Segment      `json:"segments"`
		Links         []Link         `json:"links"`
	}
	canonicalNodes := append([]NodeRef(nil), nodes...)
	sort.Slice(canonicalNodes, func(i, j int) bool { return canonicalNodes[i].ID < canonicalNodes[j].ID })
	canonicalExternalNodes := append([]ExternalNode(nil), externalNodes...)
	sort.Slice(canonicalExternalNodes, func(i, j int) bool { return canonicalExternalNodes[i].ID < canonicalExternalNodes[j].ID })
	canonicalSegments := append([]Segment(nil), segments...)
	for i := range canonicalSegments {
		// Target labels are descriptive only and must not invalidate probe
		// results or change the forwarding snapshot revision.
		canonicalSegments[i].Target.IXEntry = false
	}
	sort.Slice(canonicalSegments, func(i, j int) bool { return canonicalSegments[i].ID < canonicalSegments[j].ID })
	canonicalLinks := append([]Link(nil), links...)
	sort.Slice(canonicalLinks, func(i, j int) bool {
		if canonicalLinks[i].UpstreamSegmentID != canonicalLinks[j].UpstreamSegmentID {
			return canonicalLinks[i].UpstreamSegmentID < canonicalLinks[j].UpstreamSegmentID
		}
		if canonicalLinks[i].EntryID != canonicalLinks[j].EntryID {
			return canonicalLinks[i].EntryID < canonicalLinks[j].EntryID
		}
		if canonicalLinks[i].Source != canonicalLinks[j].Source {
			return canonicalLinks[i].Source < canonicalLinks[j].Source
		}
		return canonicalLinks[i].MarkerID < canonicalLinks[j].MarkerID
	})
	payload := hashPayload{
		Scope:         scope,
		ActorID:       in.ActorID,
		ActorRole:     in.ActorRole,
		ScopeKey:      in.ScopeKey,
		Nodes:         canonicalNodes,
		ExternalNodes: canonicalExternalNodes,
		Segments:      canonicalSegments,
		Links:         canonicalLinks,
	}
	raw, _ := json.Marshal(payload)
	sum := sha256.Sum256(raw)
	return hex.EncodeToString(sum[:])
}

func externalNodeKey(host, ip string) string {
	host = strings.TrimSpace(host)
	if normalized, ok := normalizeIP(host); ok {
		host = normalized
	} else {
		host = strings.ToLower(host)
	}
	ip = strings.TrimSpace(ip)
	if ip != "" {
		if host == "" || host == ip {
			return "ext:" + ip
		}
		return "ext:" + host + "@" + ip
	}
	if host != "" {
		return "ext:" + host
	}
	return ""
}

func containsInt(list []int, want int) bool {
	for _, item := range list {
		if item == want {
			return true
		}
	}
	return false
}
