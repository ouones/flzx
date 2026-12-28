package handler

import (
	"errors"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"time"

	"go-backend/internal/http/response"
	"go-backend/internal/network"
	"go-backend/internal/store/model"
)

var portLinkEntryPattern = regexp.MustCompile(`^f(\d+)-n(\d+)-p(\d+)$`)

type portLinkSnapshotIndex struct {
	snapshot                network.Snapshot
	entries                 map[string]network.Entry
	entryForwardName        map[string]string
	segmentsByID            map[string]network.Segment
	segmentsByForwardTarget map[targetKey][]network.Segment
	adjacency               map[string][]string
}

type targetKey struct {
	forwardID int64
	index     int
}

func buildPortLinkSnapshotIndex(snapshot network.Snapshot) *portLinkSnapshotIndex {
	index := &portLinkSnapshotIndex{
		snapshot:                snapshot,
		entries:                 make(map[string]network.Entry),
		entryForwardName:        make(map[string]string),
		segmentsByID:            make(map[string]network.Segment),
		segmentsByForwardTarget: make(map[targetKey][]network.Segment),
		adjacency:               make(map[string][]string),
	}
	for _, seg := range snapshot.Segments {
		index.entries[seg.Entry.ID] = seg.Entry
		index.entryForwardName[seg.Entry.ID] = seg.ForwardName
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
		return errors.New("不能标记规则自身的入口")
	}
	entry, ok := index.entries[entryID]
	if !ok || entry.ForwardID != downstreamID {
		return errors.New("下游入口端口不存在")
	}
	segments := index.segmentsByForwardTarget[targetKey{forwardID: upstreamID, index: targetIndex}]
	if len(segments) == 0 {
		return errors.New("上游规则没有可用入口")
	}
	sources := make(map[string]struct{}, len(segments))
	for _, seg := range segments {
		if seg.LinkState == network.LinkLinked {
			return errors.New("该目标已有自动衔接，不能覆盖")
		}
		sources[seg.Entry.ID] = struct{}{}
	}
	if _, self := sources[entryID]; self {
		return errors.New("不能标记规则自身的入口")
	}
	// Reject any marker that would close a directed cycle in the current
	// automatic + manual path graph.
	visited := map[string]bool{entryID: true}
	queue := []string{entryID}
	for len(queue) > 0 {
		current := queue[0]
		queue = queue[1:]
		if _, isSource := sources[current]; isSource {
			return errors.New("标记会形成循环")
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

func (h *Handler) writePortLinkError(w http.ResponseWriter, status int, msg string) {
	if status == 0 {
		response.WriteJSON(w, response.ErrDefault(msg))
		return
	}
	response.WriteJSON(w, response.Err(status, msg))
}

func (h *Handler) networkPortLinkCreate(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		response.WriteJSON(w, response.ErrDefault("请求失败"))
		return
	}
	var req struct {
		UpstreamForwardID   int64  `json:"upstreamForwardId"`
		UpstreamTargetIndex *int   `json:"upstreamTargetIndex"`
		DownstreamEntryID   string `json:"downstreamEntryId"`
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
	upstream, err := h.ensureForwardAccessByActor(actorID, roleID, req.UpstreamForwardID)
	if err != nil {
		h.writePortLinkError(w, 403, "无权操作该转发规则")
		return
	}
	downstreamForwardID, downstreamNodeID, downstreamPort, ok := parsePortLinkEntryID(req.DownstreamEntryID)
	if !ok {
		response.WriteJSON(w, response.ErrDefault("下游入口端口不存在"))
		return
	}
	downstream, err := h.ensureForwardAccessByActor(actorID, roleID, downstreamForwardID)
	if err != nil {
		h.writePortLinkError(w, 403, "无权操作该转发规则")
		return
	}
	if upstream.ID == downstream.ID {
		response.WriteJSON(w, response.ErrDefault("不能标记规则自身的入口"))
		return
	}
	specs := network.ParseTargetSpecs(upstream.RemoteAddr)
	targetIndex := *req.UpstreamTargetIndex
	if targetIndex >= len(specs) || specs[targetIndex].Port <= 0 {
		response.WriteJSON(w, response.ErrDefault("当前目标端口不存在"))
		return
	}
	spec := specs[targetIndex]
	host := network.NormalizeTargetHost(spec.Host)
	if host == "" {
		response.WriteJSON(w, response.ErrDefault("当前目标端口不存在"))
		return
	}
	ports, err := h.repo.ListForwardPorts(downstream.ID)
	if err != nil {
		writeInternalError(w, "network.port-link.ports", err)
		return
	}
	entryExists := false
	for _, p := range ports {
		if p.NodeID == downstreamNodeID && p.Port == downstreamPort {
			entryExists = true
			break
		}
	}
	if !entryExists {
		response.WriteJSON(w, response.ErrDefault("下游入口端口不存在"))
		return
	}
	if node, nodeErr := h.repo.GetNodeRecord(downstreamNodeID); nodeErr != nil {
		writeInternalError(w, "network.port-link.node", nodeErr)
		return
	} else if node == nil {
		response.WriteJSON(w, response.ErrDefault("下游入口端口不存在"))
		return
	}
	existing, err := h.repo.FindForwardPortLinkByTarget(upstream.ID, targetIndex)
	if err != nil {
		writeInternalError(w, "network.port-link.existing", err)
		return
	}
	if existing != nil {
		response.WriteJSON(w, response.ErrDefault("该目标已标记端口互联，每个目标只能指向一个下游入口"))
		return
	}
	pending := h.currentNetworkPending()
	snapshot, err := h.buildNetworkSnapshotContext(r.Context(), actorID, roleID, pending)
	if err != nil {
		if r.Context().Err() != nil {
			return
		}
		writeInternalError(w, "network.port-link.snapshot", err)
		return
	}
	index := buildPortLinkSnapshotIndex(snapshot)
	if err := validatePortLinkRelation(index, upstream.ID, targetIndex, downstream.ID, req.DownstreamEntryID); err != nil {
		response.WriteJSON(w, response.ErrDefault(err.Error()))
		return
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
	if err := h.repo.CreateForwardPortLink(link); err != nil {
		response.WriteJSON(w, response.ErrDefault("该目标已标记端口互联，每个目标只能指向一个下游入口"))
		return
	}
	response.WriteJSON(w, response.OK(map[string]interface{}{
		"id":                  link.ID,
		"upstreamForwardId":   link.UpstreamForwardID,
		"upstreamTargetIndex": link.UpstreamTargetIndex,
		"downstreamEntryId":   req.DownstreamEntryID,
		"downstreamForwardId": link.DownstreamForwardID,
		"upstreamTarget":      network.FormatHostPort(spec.Host, spec.Port),
	}))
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
	var link *model.ForwardPortLink
	if req.ID > 0 {
		link, err = h.repo.GetForwardPortLink(req.ID)
	} else if req.UpstreamForwardID > 0 && req.UpstreamTargetIndex != nil {
		link, err = h.repo.FindForwardPortLinkByTarget(req.UpstreamForwardID, *req.UpstreamTargetIndex)
	} else {
		response.WriteJSON(w, response.ErrDefault("端口互联标记不存在"))
		return
	}
	if err != nil {
		writeInternalError(w, "network.port-link.read", err)
		return
	}
	if link == nil {
		response.WriteJSON(w, response.ErrDefault("端口互联标记不存在"))
		return
	}
	if _, err := h.ensureForwardAccessByActor(actorID, roleID, link.UpstreamForwardID); err != nil {
		h.writePortLinkError(w, 403, "无权解除该端口互联标记")
		return
	}
	if _, err := h.ensureForwardAccessByActor(actorID, roleID, link.DownstreamForwardID); err != nil {
		h.writePortLinkError(w, 403, "无权解除该端口互联标记")
		return
	}
	if err := h.repo.DeleteForwardPortLink(link.ID); err != nil {
		writeInternalError(w, "network.port-link.delete", err)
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
		h.writePortLinkError(w, 403, "无权操作该转发规则")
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
	for _, f := range forwards {
		forwardRemote[f.ID] = f.RemoteAddr
	}
	blocked := false
	if targetIndex >= 0 {
		if existing, findErr := h.repo.FindForwardPortLinkByTarget(upstream.ID, targetIndex); findErr != nil {
			writeInternalError(w, "network.port-link.candidates.existing", findErr)
			return
		} else if existing != nil {
			blocked = true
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
