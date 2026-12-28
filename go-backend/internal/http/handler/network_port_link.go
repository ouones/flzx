package handler

import (
	"context"
	"errors"
	"net"
	"net/http"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"

	"go-backend/internal/http/response"
	"go-backend/internal/network"
	"go-backend/internal/store/model"
	"go-backend/internal/store/repo"
)

var portLinkEntryPattern = regexp.MustCompile(`^f(\d+)-n(\d+)-p(\d+)$`)

type portLinkSnapshotIndex struct {
	snapshot                network.Snapshot
	entries                 map[string]network.Entry
	entryForwardName        map[string]string
	entryForwardUser        map[string]int64
	segmentsByID            map[string]network.Segment
	segmentsByForwardTarget map[targetKey][]network.Segment
	adjacency               map[string][]string
}

type portLinkConflictKind int

const (
	portLinkConflictSelf portLinkConflictKind = iota + 1
	portLinkConflictEntryMissing
	portLinkConflictUpstreamMissing
	portLinkConflictAutoLink
	portLinkConflictCycle
)

type portLinkValidateError struct {
	kind portLinkConflictKind
	msg  string
}

func (e *portLinkValidateError) Error() string { return e.msg }

func newPortLinkValidateError(kind portLinkConflictKind, msg string) error {
	return &portLinkValidateError{kind: kind, msg: msg}
}

const portLinkHiddenConflictMessage = "无法标记这两个端口"

type targetKey struct {
	forwardID int64
	index     int
}

type portLinkRequestError struct {
	status int
	msg    string
}

func (e *portLinkRequestError) Error() string { return e.msg }

func newPortLinkRequestError(msg string) error {
	return &portLinkRequestError{msg: msg}
}

func newPortLinkHTTPError(status int, msg string) error {
	return &portLinkRequestError{status: status, msg: msg}
}

func buildPortLinkSnapshotIndex(snapshot network.Snapshot) *portLinkSnapshotIndex {
	index := &portLinkSnapshotIndex{
		snapshot:                snapshot,
		entries:                 make(map[string]network.Entry),
		entryForwardName:        make(map[string]string),
		entryForwardUser:        make(map[string]int64),
		segmentsByID:            make(map[string]network.Segment),
		segmentsByForwardTarget: make(map[targetKey][]network.Segment),
		adjacency:               make(map[string][]string),
	}
	for _, seg := range snapshot.Segments {
		index.entries[seg.Entry.ID] = seg.Entry
		index.entryForwardName[seg.Entry.ID] = seg.ForwardName
		index.entryForwardUser[seg.Entry.ID] = seg.UserID
		index.segmentsByID[seg.ID] = seg
		key := targetKey{forwardID: seg.ForwardID, index: seg.Target.Index}
		index.segmentsByForwardTarget[key] = append(index.segmentsByForwardTarget[key], seg)
	}
	for _, link := range snapshot.Links {
		upstream, ok := index.segmentsByID[link.UpstreamSegmentID]
		if !ok {
			continue
		}
		index.adjacency[upstream.Entry.ID] = appendUniqueString(index.adjacency[upstream.Entry.ID], link.EntryID)
	}
	return index
}

func appendUniqueString(list []string, value string) []string {
	for _, item := range list {
		if item == value {
			return list
		}
	}
	return append(list, value)
}

func (h *Handler) currentNetworkPending() map[int64]bool {
	pending := make(map[int64]bool)
	h.forwardUpdates.Range(func(key, value any) bool {
		if id, ok := key.(int64); ok {
			pending[id] = true
		}
		return true
	})
	return pending
}

func parsePortLinkEntryID(raw string) (forwardID, nodeID int64, port int, ok bool) {
	match := portLinkEntryPattern.FindStringSubmatch(strings.TrimSpace(raw))
	if match == nil {
		return 0, 0, 0, false
	}
	fid, err1 := strconv.ParseInt(match[1], 10, 64)
	nid, err2 := strconv.ParseInt(match[2], 10, 64)
	portValue, err3 := strconv.Atoi(match[3])
	if err1 != nil || err2 != nil || err3 != nil || fid <= 0 || nid <= 0 || portValue <= 0 || portValue > 65535 {
		return 0, 0, 0, false
	}
	return fid, nid, portValue, true
}

func validatePortLinkRelation(index *portLinkSnapshotIndex, upstreamID int64, targetIndex int, downstreamID int64, entryID string) error {
	if upstreamID == downstreamID {
		return newPortLinkValidateError(portLinkConflictSelf, "不能标记规则自身的入口")
	}
	entry, ok := index.entries[entryID]
	if !ok || entry.ForwardID != downstreamID {
		return newPortLinkValidateError(portLinkConflictEntryMissing, "下游入口端口不存在")
	}
	segments := index.segmentsByForwardTarget[targetKey{forwardID: upstreamID, index: targetIndex}]
	if len(segments) == 0 {
		return newPortLinkValidateError(portLinkConflictUpstreamMissing, "上游规则没有可用入口")
	}
	sources := make(map[string]struct{}, len(segments))
	for _, seg := range segments {
		if seg.LinkState == network.LinkLinked {
			return newPortLinkValidateError(portLinkConflictAutoLink, "该目标已有自动衔接，不能覆盖")
		}
		sources[seg.Entry.ID] = struct{}{}
	}
	if _, self := sources[entryID]; self {
		return newPortLinkValidateError(portLinkConflictSelf, "不能标记规则自身的入口")
	}
	// Reject any marker that would close a directed cycle in the current
	// automatic + manual path graph.
	visited := map[string]bool{entryID: true}
	queue := []string{entryID}
	for len(queue) > 0 {
		current := queue[0]
		queue = queue[1:]
		if _, isSource := sources[current]; isSource {
			return newPortLinkValidateError(portLinkConflictCycle, "标记会形成循环")
		}
		for _, next := range index.adjacency[current] {
			if !visited[next] {
				visited[next] = true
				queue = append(queue, next)
			}
		}
	}
	return nil
}

func (index *portLinkSnapshotIndex) entryOwnedByActor(entryID string, actorID int64) bool {
	owner, ok := index.entryForwardUser[entryID]
	return ok && owner == actorID
}

func (index *portLinkSnapshotIndex) hasVisibleAutoLink(upstreamID int64, targetIndex int, actorID int64) bool {
	for _, seg := range index.segmentsByForwardTarget[targetKey{forwardID: upstreamID, index: targetIndex}] {
		if seg.LinkState != network.LinkLinked || seg.UserID != actorID {
			continue
		}
		for _, link := range index.snapshot.Links {
			if link.Source == "auto" && link.UpstreamSegmentID == seg.ID && index.entryOwnedByActor(link.EntryID, actorID) {
				return true
			}
		}
	}
	return false
}

func (index *portLinkSnapshotIndex) visibleAdjacency(actorID int64) map[string][]string {
	adjacency := make(map[string][]string)
	for _, link := range index.snapshot.Links {
		upstream, ok := index.segmentsByID[link.UpstreamSegmentID]
		if !ok || upstream.UserID != actorID || !index.entryOwnedByActor(link.EntryID, actorID) {
			continue
		}
		adjacency[upstream.Entry.ID] = appendUniqueString(adjacency[upstream.Entry.ID], link.EntryID)
	}
	return adjacency
}

func (index *portLinkSnapshotIndex) hasVisibleCycle(upstreamID int64, targetIndex int, entryID string, actorID int64) bool {
	sources := make(map[string]struct{})
	for _, seg := range index.segmentsByForwardTarget[targetKey{forwardID: upstreamID, index: targetIndex}] {
		sources[seg.Entry.ID] = struct{}{}
	}
	adjacency := index.visibleAdjacency(actorID)
	visited := map[string]bool{entryID: true}
	queue := []string{entryID}
	for len(queue) > 0 {
		current := queue[0]
		queue = queue[1:]
		if _, isSource := sources[current]; isSource {
			return true
		}
		for _, next := range adjacency[current] {
			if !visited[next] {
				visited[next] = true
				queue = append(queue, next)
			}
		}
	}
	return false
}

func portLinkConflictMessage(index *portLinkSnapshotIndex, upstreamID int64, targetIndex int, entryID string, actorID int64, roleID int, err error) string {
	if roleID == 0 {
		return err.Error()
	}
	var conflict *portLinkValidateError
	if !errors.As(err, &conflict) {
		return err.Error()
	}
	switch conflict.kind {
	case portLinkConflictAutoLink:
		if !index.hasVisibleAutoLink(upstreamID, targetIndex, actorID) {
			return portLinkHiddenConflictMessage
		}
	case portLinkConflictCycle:
		if !index.hasVisibleCycle(upstreamID, targetIndex, entryID, actorID) {
			return portLinkHiddenConflictMessage
		}
	}
	return err.Error()
}

func (h *Handler) writePortLinkError(w http.ResponseWriter, status int, msg string) {
	if status == 0 {
		response.WriteJSON(w, response.ErrDefault(msg))
		return
	}
	response.WriteJSON(w, response.Err(status, msg))
}

func writePortLinkHTTPError(w http.ResponseWriter, op string, err error) {
	var reqErr *portLinkRequestError
	if errors.As(err, &reqErr) {
		hStatus := reqErr.status
		if hStatus == 0 {
			response.WriteJSON(w, response.ErrDefault(reqErr.msg))
			return
		}
		response.WriteJSON(w, response.Err(hStatus, reqErr.msg))
		return
	}
	if errors.Is(err, errForwardSaveBusy) {
		response.WriteJSON(w, response.ErrDefault(errForwardSaveBusy.Error()))
		return
	}
	writeInternalError(w, op, err)
}

func sortedUniqueForwardIDs(ids []int64) []int64 {
	seen := make(map[int64]struct{}, len(ids))
	out := make([]int64, 0, len(ids))
	for _, id := range ids {
		if id <= 0 {
			continue
		}
		if _, ok := seen[id]; ok {
			continue
		}
		seen[id] = struct{}{}
		out = append(out, id)
	}
	sort.Slice(out, func(i, j int) bool { return out[i] < out[j] })
	return out
}

func (h *Handler) withPortLinkWriteLock(forwardIDs []int64, fn func() error) error {
	ids := sortedUniqueForwardIDs(forwardIDs)
	h.forwardPortMu.Lock()
	defer h.forwardPortMu.Unlock()
	claimed := make([]int64, 0, len(ids))
	for _, id := range ids {
		if !h.beginForwardSave(id) {
			for _, claimedID := range claimed {
				h.finishForwardSave(claimedID)
			}
			return errForwardSaveBusy
		}
		claimed = append(claimed, id)
	}
	defer func() {
		for _, id := range claimed {
			h.finishForwardSave(id)
		}
	}()
	return fn()
}

func portLinkForwardAccess(r *repo.Repository, actorID int64, roleID int, forwardID int64) (*forwardRecord, bool, error) {
	forward, err := r.GetForwardRecord(forwardID)
	if err != nil {
		return nil, false, err
	}
	if forward == nil {
		return nil, false, nil
	}
	if roleID != 0 && forward.UserID != actorID {
		return forward, false, nil
	}
	return forward, true, nil
}

func portLinkMarkerVisibleToActor(r *repo.Repository, actorID int64, roleID int, link *model.ForwardPortLink) (bool, error) {
	if roleID == 0 {
		return true, nil
	}
	_, upstreamOK, err := portLinkForwardAccess(r, actorID, roleID, link.UpstreamForwardID)
	if err != nil {
		return false, err
	}
	if !upstreamOK {
		return false, nil
	}
	_, downstreamOK, err := portLinkForwardAccess(r, actorID, roleID, link.DownstreamForwardID)
	if err != nil {
		return false, err
	}
	return downstreamOK, nil
}

func samePortLinkTargetIdentity(expected string, spec network.TargetSpec) bool {
	specs := network.ParseTargetSpecs(expected)
	if len(specs) != 1 || specs[0].Port <= 0 || strings.TrimSpace(specs[0].Host) == "" {
		return false
	}
	return network.NormalizeTargetHost(specs[0].Host) == network.NormalizeTargetHost(spec.Host) && specs[0].Port == spec.Port
}

func samePortLinkEntryAddress(expected string, entry network.Entry) bool {
	specs := network.ParseTargetSpecs(expected)
	if len(specs) != 1 || specs[0].Port <= 0 || strings.TrimSpace(specs[0].Host) == "" {
		return false
	}
	host := entry.IP
	if host == "" && len(entry.Addresses) > 0 {
		host = entry.Addresses[0]
	}
	return network.NormalizeTargetHost(specs[0].Host) == network.NormalizeTargetHost(host) && specs[0].Port == entry.Port
}

func (h *Handler) prefetchPortLinkResolutions(ctx context.Context) (map[networkResolveKey]networkResolveResult, error) {
	forwards, err := h.repo.ListNetworkForwards(0)
	if err != nil {
		return nil, err
	}
	sort.SliceStable(forwards, func(i, j int) bool {
		if forwards[i].Inx != forwards[j].Inx {
			return forwards[i].Inx < forwards[j].Inx
		}
		return forwards[i].ID < forwards[j].ID
	})
	resolver, err := h.newNetworkResolverWithRepo(h.repo, forwards, nil)
	if err != nil {
		return nil, err
	}
	resolver.collected = make(map[networkResolveKey]networkResolveResult)
	for _, f := range forwards {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		seen := make(map[networkResolveKey]bool)
		for _, spec := range network.ParseTargetSpecs(f.RemoteAddr) {
			if spec.Port <= 0 || strings.TrimSpace(spec.Host) == "" {
				continue
			}
			host := network.NormalizeTargetHost(spec.Host)
			if net.ParseIP(strings.Trim(host, "[]")) != nil {
				continue
			}
			key := networkResolveKey{
				forwardID:   f.ID,
				ownerUserID: f.UserID,
				host:        strings.ToLower(strings.TrimSpace(spec.Host)),
				port:        spec.Port,
			}
			if seen[key] {
				continue
			}
			seen[key] = true
			_, _ = resolver.resolve(ctx, f.ID, f.UserID, spec.Host, spec.Port)
			if err := ctx.Err(); err != nil {
				return nil, err
			}
		}
	}
	return resolver.collected, nil
}

func (h *Handler) networkPortLinkCreate(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		response.WriteJSON(w, response.ErrDefault("请求失败"))
		return
	}
	var req struct {
		UpstreamForwardID      int64  `json:"upstreamForwardId"`
		UpstreamTargetIndex    *int   `json:"upstreamTargetIndex"`
		DownstreamEntryID      string `json:"downstreamEntryId"`
		UpstreamTarget         string `json:"upstreamTarget"`
		DownstreamEntryAddress string `json:"downstreamEntryAddress"`
	}
	if err := decodeJSON(r.Body, &req); err != nil {
		response.WriteJSON(w, response.ErrDefault("请求参数错误"))
		return
	}
	actorID, roleID, err := userRoleFromRequest(r)
	if err != nil {
		response.WriteJSON(w, response.Err(401, "无效的token或token已过期"))
		return
	}
	if req.UpstreamForwardID <= 0 || req.UpstreamTargetIndex == nil || *req.UpstreamTargetIndex < 0 || strings.TrimSpace(req.DownstreamEntryID) == "" {
		response.WriteJSON(w, response.ErrDefault("请选择目标端口和已互联的入口端口"))
		return
	}
	if _, ok, accessErr := portLinkForwardAccess(h.repo, actorID, roleID, req.UpstreamForwardID); accessErr != nil {
		writeInternalError(w, "network.port-link.access", accessErr)
		return
	} else if !ok {
		h.writePortLinkError(w, http.StatusForbidden, "无权操作该转发规则")
		return
	}
	downstreamForwardID, downstreamNodeID, downstreamPort, ok := parsePortLinkEntryID(req.DownstreamEntryID)
	if !ok {
		response.WriteJSON(w, response.ErrDefault("下游入口端口不存在"))
		return
	}
	if _, ok, accessErr := portLinkForwardAccess(h.repo, actorID, roleID, downstreamForwardID); accessErr != nil {
		writeInternalError(w, "network.port-link.access", accessErr)
		return
	} else if !ok {
		h.writePortLinkError(w, http.StatusForbidden, "无权操作该转发规则")
		return
	}
	if req.UpstreamForwardID == downstreamForwardID {
		response.WriteJSON(w, response.ErrDefault("不能标记规则自身的入口"))
		return
	}

	targetIndex := *req.UpstreamTargetIndex
	reqEntryID := strings.TrimSpace(req.DownstreamEntryID)
	expectedTarget := strings.TrimSpace(req.UpstreamTarget)
	expectedEntryAddress := strings.TrimSpace(req.DownstreamEntryAddress)
	hasExpectedIdentity := expectedTarget != "" || expectedEntryAddress != ""

	type createResult struct {
		link         *model.ForwardPortLink
		upstreamHost string
		upstreamPort int
	}
	var result createResult
	attempts := 3
	for attempt := 0; attempt < attempts; attempt++ {
		if r.Context().Err() != nil {
			return
		}
		prefetched, prefetchErr := h.prefetchPortLinkResolutions(r.Context())
		if prefetchErr != nil {
			if r.Context().Err() != nil {
				return
			}
			writeInternalError(w, "network.port-link.prefetch", prefetchErr)
			return
		}
		attemptResult := createResult{}
		createErr := h.withPortLinkWriteLock([]int64{req.UpstreamForwardID, downstreamForwardID}, func() error {
			return h.repo.Transaction(func(tx *repo.Repository) error {
				upstream, ok, err := portLinkForwardAccess(tx, actorID, roleID, req.UpstreamForwardID)
				if err != nil {
					return err
				}
				if !ok {
					return newPortLinkHTTPError(http.StatusForbidden, "无权操作该转发规则")
				}
				downstream, ok, err := portLinkForwardAccess(tx, actorID, roleID, downstreamForwardID)
				if err != nil {
					return err
				}
				if !ok {
					return newPortLinkHTTPError(http.StatusForbidden, "无权操作该转发规则")
				}
				if upstream.ID == downstream.ID {
					return newPortLinkRequestError("不能标记规则自身的入口")
				}
				specs := network.ParseTargetSpecs(upstream.RemoteAddr)
				if targetIndex < 0 || targetIndex >= len(specs) || specs[targetIndex].Port <= 0 {
					if hasExpectedIdentity {
						return newPortLinkRequestError("当前目标端口已变化，请重新选择目标")
					}
					return newPortLinkRequestError("当前目标端口不存在")
				}
				spec := specs[targetIndex]
				host := network.NormalizeTargetHost(spec.Host)
				if host == "" {
					if hasExpectedIdentity {
						return newPortLinkRequestError("当前目标端口已变化，请重新选择目标")
					}
					return newPortLinkRequestError("当前目标端口不存在")
				}
				if expectedTarget != "" && !samePortLinkTargetIdentity(expectedTarget, spec) {
					return newPortLinkRequestError("当前目标端口已变化，请重新选择目标")
				}
				ports, err := tx.ListForwardPorts(downstream.ID)
				if err != nil {
					return err
				}
				entryExists := false
				for _, p := range ports {
					if p.NodeID == downstreamNodeID && p.Port == downstreamPort {
						entryExists = true
						break
					}
				}
				if !entryExists {
					if hasExpectedIdentity {
						return newPortLinkRequestError("下游入口端口已变化，请重新选择入口")
					}
					return newPortLinkRequestError("下游入口端口不存在")
				}
				node, err := tx.GetNodeRecord(downstreamNodeID)
				if err != nil {
					return err
				}
				if node == nil {
					if hasExpectedIdentity {
						return newPortLinkRequestError("下游入口端口已变化，请重新选择入口")
					}
					return newPortLinkRequestError("下游入口端口不存在")
				}
				existing, err := tx.FindForwardPortLinkByTarget(upstream.ID, targetIndex)
				if err != nil {
					return err
				}
				if existing != nil {
					visible, err := portLinkMarkerVisibleToActor(tx, actorID, roleID, existing)
					if err != nil {
						return err
					}
					if !visible {
						return newPortLinkRequestError(portLinkHiddenConflictMessage)
					}
					return newPortLinkRequestError("该目标已标记端口互联，每个目标只能指向一个下游入口")
				}
				snapshot, err := h.buildNetworkSnapshotContextWithRepo(r.Context(), tx, 0, 0, h.currentNetworkPending(), prefetched)
				if err != nil {
					return err
				}
				index := buildPortLinkSnapshotIndex(snapshot)
				if expectedEntryAddress != "" {
					entry, found := index.entries[reqEntryID]
					if !found || !samePortLinkEntryAddress(expectedEntryAddress, entry) {
						return newPortLinkRequestError("下游入口地址已变化，请重新选择入口")
					}
				}
				if err := validatePortLinkRelation(index, upstream.ID, targetIndex, downstream.ID, reqEntryID); err != nil {
					return newPortLinkRequestError(portLinkConflictMessage(index, upstream.ID, targetIndex, reqEntryID, actorID, roleID, err))
				}
				link := &model.ForwardPortLink{
					UpstreamForwardID:   upstream.ID,
					UpstreamTargetIndex: targetIndex,
					UpstreamHost:        host,
					UpstreamPort:        spec.Port,
					DownstreamForwardID: downstream.ID,
					DownstreamNodeID:    downstreamNodeID,
					DownstreamPort:      downstreamPort,
					CreatedBy:           actorID,
					CreatedTime:         time.Now().UnixMilli(),
				}
				if err := tx.CreateForwardPortLink(link); err != nil {
					return newPortLinkRequestError("该目标已标记端口互联，每个目标只能指向一个下游入口")
				}
				attemptResult.link = link
				attemptResult.upstreamHost = spec.Host
				attemptResult.upstreamPort = spec.Port
				return nil
			})
		})
		if errors.Is(createErr, errNetworkResolveStale) {
			continue
		}
		if createErr != nil {
			if errors.Is(createErr, context.Canceled) || errors.Is(createErr, context.DeadlineExceeded) {
				if r.Context().Err() != nil {
					return
				}
			}
			writePortLinkHTTPError(w, "network.port-link.create", createErr)
			return
		}
		result = attemptResult
		response.WriteJSON(w, response.OK(map[string]interface{}{
			"id":                  result.link.ID,
			"upstreamForwardId":   result.link.UpstreamForwardID,
			"upstreamTargetIndex": result.link.UpstreamTargetIndex,
			"downstreamEntryId":   reqEntryID,
			"downstreamForwardId": result.link.DownstreamForwardID,
			"upstreamTarget":      network.FormatHostPort(result.upstreamHost, result.upstreamPort),
		}))
		return
	}
	response.WriteJSON(w, response.ErrDefault(errForwardSaveBusy.Error()))
}

func (h *Handler) networkPortLinkDelete(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		response.WriteJSON(w, response.ErrDefault("请求失败"))
		return
	}
	var req struct {
		ID                  int64 `json:"id"`
		UpstreamForwardID   int64 `json:"upstreamForwardId"`
		UpstreamTargetIndex *int  `json:"upstreamTargetIndex"`
	}
	if err := decodeJSON(r.Body, &req); err != nil {
		response.WriteJSON(w, response.ErrDefault("请求参数错误"))
		return
	}
	actorID, roleID, err := userRoleFromRequest(r)
	if err != nil {
		response.WriteJSON(w, response.Err(401, "无效的token或token已过期"))
		return
	}
	invalidRequest := req.ID <= 0 && (req.UpstreamForwardID <= 0 || req.UpstreamTargetIndex == nil)
	readLink := func(source *repo.Repository) (*model.ForwardPortLink, error) {
		if invalidRequest {
			return nil, nil
		}
		if req.ID > 0 {
			return source.GetForwardPortLink(req.ID)
		}
		return source.FindForwardPortLinkByTarget(req.UpstreamForwardID, *req.UpstreamTargetIndex)
	}
	notFound := func() {
		response.WriteJSON(w, response.ErrDefault("端口互联标记不存在"))
	}
	accessesBoth := func(source *repo.Repository, link *model.ForwardPortLink) (bool, error) {
		_, upstreamOK, err := portLinkForwardAccess(source, actorID, roleID, link.UpstreamForwardID)
		if err != nil {
			return false, err
		}
		if !upstreamOK {
			return false, nil
		}
		_, downstreamOK, err := portLinkForwardAccess(source, actorID, roleID, link.DownstreamForwardID)
		if err != nil {
			return false, err
		}
		return downstreamOK, nil
	}
	initial, err := readLink(h.repo)
	if err != nil {
		writeInternalError(w, "network.port-link.read", err)
		return
	}
	if initial == nil {
		notFound()
		return
	}
	allowed, err := accessesBoth(h.repo, initial)
	if err != nil {
		writeInternalError(w, "network.port-link.access", err)
		return
	}
	if !allowed {
		notFound()
		return
	}

	deleteErr := h.withPortLinkWriteLock([]int64{initial.UpstreamForwardID, initial.DownstreamForwardID}, func() error {
		return h.repo.Transaction(func(tx *repo.Repository) error {
			current, err := readLink(tx)
			if err != nil {
				return err
			}
			if current == nil {
				return newPortLinkRequestError("端口互联标记不存在")
			}
			if current.UpstreamForwardID != initial.UpstreamForwardID || current.DownstreamForwardID != initial.DownstreamForwardID {
				return newPortLinkRequestError("端口互联标记不存在")
			}
			ok, err := accessesBoth(tx, current)
			if err != nil {
				return err
			}
			if !ok {
				return newPortLinkRequestError("端口互联标记不存在")
			}
			return tx.DeleteForwardPortLink(current.ID)
		})
	})
	if deleteErr != nil {
		writePortLinkHTTPError(w, "network.port-link.delete", deleteErr)
		return
	}
	response.WriteJSON(w, response.OKEmpty())
}

func (h *Handler) networkPortLinkCandidates(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		response.WriteJSON(w, response.ErrDefault("请求失败"))
		return
	}
	var req struct {
		UpstreamForwardID   int64 `json:"upstreamForwardId"`
		UpstreamTargetIndex *int  `json:"upstreamTargetIndex"`
	}
	if err := decodeJSON(r.Body, &req); err != nil {
		response.WriteJSON(w, response.ErrDefault("请求参数错误"))
		return
	}
	actorID, roleID, err := userRoleFromRequest(r)
	if err != nil {
		response.WriteJSON(w, response.Err(401, "无效的token或token已过期"))
		return
	}
	if req.UpstreamForwardID <= 0 {
		response.WriteJSON(w, response.ErrDefault("转发ID不能为空"))
		return
	}
	upstream, err := h.ensureForwardAccessByActor(actorID, roleID, req.UpstreamForwardID)
	if err != nil {
		h.writePortLinkError(w, http.StatusForbidden, "无权操作该转发规则")
		return
	}
	specs := network.ParseTargetSpecs(upstream.RemoteAddr)
	targets := make([]map[string]interface{}, 0, len(specs))
	for _, spec := range specs {
		targets = append(targets, map[string]interface{}{
			"index": spec.Index,
			"raw":   spec.Raw,
			"host":  spec.Host,
			"port":  spec.Port,
		})
	}
	targetIndex := -1
	if req.UpstreamTargetIndex != nil {
		targetIndex = *req.UpstreamTargetIndex
		if targetIndex < 0 || targetIndex >= len(specs) || specs[targetIndex].Port <= 0 {
			response.WriteJSON(w, response.ErrDefault("目标分支不存在"))
			return
		}
	}
	pending := h.currentNetworkPending()
	snapshot, err := h.buildNetworkSnapshotContext(r.Context(), actorID, roleID, pending)
	if err != nil {
		if r.Context().Err() != nil {
			return
		}
		writeInternalError(w, "network.port-link.candidates.snapshot", err)
		return
	}
	if _, err := h.ensureForwardAccessByActor(actorID, roleID, req.UpstreamForwardID); err != nil {
		h.writePortLinkError(w, http.StatusForbidden, "无权操作该转发规则")
		return
	}
	index := buildPortLinkSnapshotIndex(snapshot)
	scopeUserID := actorID
	if roleID == 0 {
		scopeUserID = 0
	}
	forwards, err := h.repo.ListNetworkForwards(scopeUserID)
	if err != nil {
		writeInternalError(w, "network.port-link.candidates.forwards", err)
		return
	}
	forwardRemote := make(map[int64]string, len(forwards))
	forwardIDs := make([]int64, 0, len(forwards))
	for _, f := range forwards {
		forwardRemote[f.ID] = f.RemoteAddr
		forwardIDs = append(forwardIDs, f.ID)
	}
	blocked := false
	if targetIndex >= 0 {
		visibleLinks, findErr := h.repo.ListNetworkForwardPortLinks(forwardIDs)
		if findErr != nil {
			writeInternalError(w, "network.port-link.candidates.links", findErr)
			return
		}
		for _, link := range visibleLinks {
			if link.UpstreamForwardID == upstream.ID && link.UpstreamTargetIndex == targetIndex {
				blocked = true
				break
			}
		}
		if !blocked {
			for _, seg := range index.segmentsByForwardTarget[targetKey{forwardID: upstream.ID, index: targetIndex}] {
				if seg.LinkState == network.LinkLinked {
					blocked = true
					break
				}
			}
		}
	}
	candidates := make([]map[string]interface{}, 0)
	if !blocked {
		seen := make(map[string]struct{})
		for _, seg := range snapshot.Segments {
			entryID := seg.Entry.ID
			if _, ok := seen[entryID]; ok {
				continue
			}
			seen[entryID] = struct{}{}
			if seg.ForwardID == upstream.ID {
				continue
			}
			if targetIndex >= 0 {
				if err := validatePortLinkRelation(index, upstream.ID, targetIndex, seg.ForwardID, entryID); err != nil {
					continue
				}
			}
			addresses := append([]string(nil), seg.Entry.Addresses...)
			candidates = append(candidates, map[string]interface{}{
				"entryId":      entryID,
				"forwardId":    seg.ForwardID,
				"forwardName":  seg.ForwardName,
				"nodeId":       seg.Entry.NodeID,
				"nodeName":     seg.Entry.NodeName,
				"ip":           seg.Entry.IP,
				"addresses":    addresses,
				"port":         seg.Entry.Port,
				"protocols":    append([]string(nil), seg.Entry.Protocols...),
				"tcpSupported": seg.Entry.TCPSupported,
				"remoteAddr":   forwardRemote[seg.ForwardID],
			})
		}
	}
	response.WriteJSON(w, response.OK(map[string]interface{}{
		"targets":    targets,
		"candidates": candidates,
	}))
}
