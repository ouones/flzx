package handler

import (
	"context"
	"crypto/sha256"
	"encoding/binary"
	"errors"
	"fmt"
	"log"
	"net/netip"
	"sort"
	"strings"
	"sync"
	"time"

	"go-backend/internal/network"
	"go-backend/internal/store/repo"
)

const (
	latencyStatusUntested    = "untested"
	latencyStatusOK          = "ok"
	latencyStatusTimeout     = "timeout"
	latencyStatusFailed      = "failed"
	latencyStatusBusy        = "busy"
	latencyStatusExpired     = "expired"
	latencyStatusPaused      = "paused"
	latencyStatusOffline     = "offline"
	latencyStatusUnsupported = "unsupported"

	latencyProbeDialTimeoutMS = 3000
	latencyProbeCommandBudget = 5 * time.Second

	latencyProbeRetryInterval      = 2 * time.Second
	latencyProbeDefaultMaxAttempts = 2

	latencyAutoGlobalConcurrency  = 32
	latencyAutoPerNodeConcurrency = 2
	latencySchedulerTick          = time.Second
	latencyCatalogRefreshInterval = 5 * time.Second
	latencySegmentTombstoneTTL    = 10 * time.Minute

	latencyManualRefreshWindow      = time.Minute
	latencyManualRefreshBurst       = 30
	latencyManualGlobalConcurrency  = 16
	latencyManualRequestConcurrency = 16
)

type latencyProbeKey struct {
	SourceNodeID int64
	TargetIP     string
	TargetPort   int
	Protocol     string
}

func (k latencyProbeKey) normalized() latencyProbeKey {
	k.TargetIP = normalizeLatencyIP(k.TargetIP)
	k.Protocol = strings.ToLower(strings.TrimSpace(k.Protocol))
	if k.Protocol == "" {
		k.Protocol = "tcp"
	}
	return k
}

func normalizeLatencyIP(raw string) string {
	raw = strings.TrimSpace(strings.Trim(raw, "[]"))
	if addr, err := netip.ParseAddr(raw); err == nil {
		return addr.Unmap().String()
	}
	return raw
}

func (k latencyProbeKey) String() string {
	return fmt.Sprintf("%d|%s|%d|%s", k.SourceNodeID, k.TargetIP, k.TargetPort, k.Protocol)
}

func (k latencyProbeKey) stableOffset(interval time.Duration) time.Duration {
	if interval <= 0 {
		return 0
	}
	sum := sha256.Sum256([]byte(k.String()))
	v := binary.BigEndian.Uint64(sum[:8]) % uint64(interval.Nanoseconds())
	return time.Duration(v)
}

type latencySegment struct {
	ID           string
	ForwardID    int64
	UserID       int64
	TunnelID     int64
	TargetNodeID int64
	EntryPort    int
	Key          latencyProbeKey
	Paused       bool
	Offline      bool
	Unsupported  bool
	SkipDispatch bool
}

func (seg latencySegment) normalized() latencySegment {
	seg.Key = seg.Key.normalized()
	if seg.Key.Protocol == "" {
		seg.Key.Protocol = "tcp"
	}
	return seg
}

type latencyCatalog struct {
	Revision string
	Segments []latencySegment
}

type latencySegmentResult struct {
	Status    string   `json:"status"`
	LatencyMs *float64 `json:"latencyMs"`
	CheckedAt int64    `json:"checkedAt,omitempty"`
	ExpiresAt int64    `json:"expiresAt,omitempty"`
	Message   string   `json:"message,omitempty"`
}

type latencyStoredResult struct {
	Status     string
	LatencyMs  float64
	HasLatency bool
	CheckedAt  int64
	Message    string
	Expired    bool
	Seq        uint64
}

type latencySegmentState struct {
	Key        latencyProbeKey
	Blocked    bool
	Generation uint64
	MinSeq     uint64
	MissingAt  time.Time
}

type latencyFlight struct {
	done    chan struct{}
	outcome latencyProbeOutcome
	stored  bool
}

type latencyProbeOutcome struct {
	Status     string
	LatencyMs  float64
	HasLatency bool
	Message    string
}

type latencyProbeOptions struct {
	BeforeSend  func() bool
	AllowStore  func() bool
	MaxAttempts int
}

type latencyService struct {
	h              *Handler
	now            func() time.Time
	probe          func(ctx context.Context, key latencyProbeKey) latencyProbeOutcome
	probeRetryWait time.Duration

	mu                  sync.Mutex
	results             map[latencyProbeKey]latencyStoredResult
	segments            map[string]*latencySegmentState
	seq                 uint64
	inFlight            map[latencyProbeKey]*latencyFlight
	nextDue             map[latencyProbeKey]time.Time
	grayRetried         map[latencyProbeKey]bool
	catalog             latencyCatalog
	catalogLoaded       bool
	lastSync            time.Time
	lastAutoEnabled     bool
	lastInterval        int
	scheduleInitialized bool
	autoInFlight        int
	nodeInFlight        map[int64]int

	catalogProvider func(ctx context.Context) (latencyCatalog, error)
	validate        func(ctx context.Context, seg latencySegment) bool

	wakeCh chan struct{}

	generation         uint64
	settingsGeneration uint64

	manualMu        sync.Mutex
	manualHits      map[int64][]int64
	manualInFlight  int
	requestInFlight int
}

func newLatencyService(h *Handler) *latencyService {
	s := &latencyService{
		h:              h,
		now:            time.Now,
		probeRetryWait: latencyProbeRetryInterval,
		results:        make(map[latencyProbeKey]latencyStoredResult),
		segments:       make(map[string]*latencySegmentState),
		inFlight:       make(map[latencyProbeKey]*latencyFlight),
		nextDue:        make(map[latencyProbeKey]time.Time),
		grayRetried:    make(map[latencyProbeKey]bool),
		nodeInFlight:   make(map[int64]int),
		manualHits:     make(map[int64][]int64),
		wakeCh:         make(chan struct{}, 1),
	}
	s.probe = func(ctx context.Context, key latencyProbeKey) latencyProbeOutcome {
		return h.probeLatencyTCP(ctx, key)
	}
	s.validate = func(ctx context.Context, seg latencySegment) bool {
		return h.validateLatencySegmentRuntime(ctx, seg)
	}
	return s
}

func (h *Handler) ensureLatency() *latencyService {
	if h == nil {
		return nil
	}
	h.latencyOnce.Do(func() {
		if h.latency == nil {
			svc := newLatencyService(h)
			svc.catalogProvider = h.buildLatencyAdminCatalog
			h.latency = svc
		}
	})
	return h.latency
}

func (s *latencyService) wake() {
	if s == nil || s.wakeCh == nil {
		return
	}
	select {
	case s.wakeCh <- struct{}{}:
	default:
	}
}

// notifyLatencySettingsChanged wakes the latency scheduler after a config save.
func (h *Handler) notifyLatencySettingsChanged() {
	if h == nil {
		return
	}
	if s := h.ensureLatency(); s != nil {
		// Invalidate in-flight automatic probes immediately on settings saves,
		// even if disable/re-enable happens between scheduler ticks.
		s.mu.Lock()
		s.settingsGeneration++
		s.mu.Unlock()
		s.wake()
	}
}

func (h *Handler) runLatencyLoop(ctx context.Context) {
	svc := h.ensureLatency()
	if svc == nil {
		return
	}
	ticker := time.NewTicker(latencySchedulerTick)
	defer ticker.Stop()
	svc.tick(ctx, svc.now())
	for {
		select {
		case <-ctx.Done():
			return
		case <-svc.wakeCh:
		case <-ticker.C:
		}
		if ctx.Err() != nil {
			return
		}
		svc.tick(ctx, svc.now())
	}
}

func (s *latencyService) tick(ctx context.Context, now time.Time) {
	if s == nil || s.h == nil || s.h.repo == nil {
		return
	}
	autoEnabled, interval, err := s.h.repo.GetLatencySettings()
	if err != nil {
		log.Printf("latency settings: %v", err)
		return
	}
	if interval <= 0 {
		interval = repo.DefaultLatencyCheckIntervalSeconds
	}
	s.mu.Lock()
	if !s.scheduleInitialized || s.lastAutoEnabled != autoEnabled || s.lastInterval != interval {
		s.scheduleInitialized = true
		s.lastAutoEnabled = autoEnabled
		s.lastInterval = interval
		s.settingsGeneration++
		s.nextDue = make(map[latencyProbeKey]time.Time)
		s.grayRetried = make(map[latencyProbeKey]bool)
	}
	// Even with automatic probes disabled, periodically synchronize the catalog
	// so deleted rules/results and expired tombstones are reclaimed cheaply.
	needSync := !s.catalogLoaded || s.lastSync.IsZero() || now.Sub(s.lastSync) >= latencyCatalogRefreshInterval
	provider := s.catalogProvider
	s.mu.Unlock()

	if provider != nil && needSync {
		catalog, err := provider(ctx)
		if err != nil {
			log.Printf("latency catalog refresh: %v", err)
		} else {
			s.syncCatalog(catalog, now, interval)
		}
	}
	if autoEnabled {
		s.dispatchDue(ctx, now, interval)
	}
	s.expireResults(now, interval)
}

func (s *latencyService) syncCatalog(catalog latencyCatalog, now time.Time, interval int) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.catalog = catalog
	s.catalogLoaded = true
	s.lastSync = now

	seen := make(map[string]struct{}, len(catalog.Segments))
	keys := make(map[latencyProbeKey]struct{}, len(catalog.Segments))
	for i := range catalog.Segments {
		seg := catalog.Segments[i].normalized()
		if strings.TrimSpace(seg.ID) == "" {
			continue
		}
		seen[seg.ID] = struct{}{}
		keys[seg.Key] = struct{}{}
		st := s.segmentStateLocked(seg.ID)
		st.MissingAt = time.Time{}
		blocked := seg.Paused || seg.Offline || seg.Unsupported
		s.updateSegmentStateLocked(st, seg.Key, blocked)
	}
	for key := range s.results {
		if _, ok := keys[key]; !ok {
			delete(s.results, key)
		}
	}
	for key := range s.nextDue {
		if _, ok := keys[key]; !ok {
			delete(s.nextDue, key)
		}
	}
	for key := range s.grayRetried {
		if _, ok := keys[key]; !ok {
			delete(s.grayRetried, key)
		}
	}
	for id, st := range s.segments {
		if _, ok := seen[id]; ok {
			continue
		}
		s.updateSegmentStateLocked(st, st.Key, true)
		if st.MissingAt.IsZero() {
			st.MissingAt = now
		}
		if now.Sub(st.MissingAt) > latencySegmentTombstoneTTL {
			delete(s.segments, id)
		}
	}
}

func (s *latencyService) segmentStateLocked(id string) *latencySegmentState {
	st := s.segments[id]
	if st == nil {
		st = &latencySegmentState{}
		s.segments[id] = st
	}
	return st
}

func (s *latencyService) updateSegmentStateLocked(st *latencySegmentState, key latencyProbeKey, blocked bool) {
	if st == nil {
		return
	}
	if st.Generation == 0 {
		st.Key = key
		st.Blocked = blocked
		s.generation++
		st.Generation = s.generation
		if blocked {
			st.MinSeq = s.seq + 1
		}
		return
	}
	if st.Key == key && st.Blocked == blocked {
		return
	}
	st.Key = key
	st.Blocked = blocked
	s.generation++
	st.Generation = s.generation
	st.MinSeq = s.seq + 1
}

func (s *latencyService) expireResults(now time.Time, interval int) {
	if interval <= 0 {
		interval = repo.DefaultLatencyCheckIntervalSeconds
	}
	limit := int64(2 * interval * 1000)
	nowMs := now.UnixMilli()
	s.mu.Lock()
	for key, res := range s.results {
		if !res.Expired && res.CheckedAt > 0 && nowMs-res.CheckedAt >= limit {
			res.Expired = true
			s.results[key] = res
		}
	}
	s.mu.Unlock()
}

func (s *latencyService) segmentResult(seg latencySegment, now time.Time, interval int) latencySegmentResult {
	if interval <= 0 {
		interval = repo.DefaultLatencyCheckIntervalSeconds
	}
	seg = seg.normalized()
	s.mu.Lock()
	defer s.mu.Unlock()
	res := s.projectLocked(seg, now, interval)
	return res
}

func (s *latencyService) projectLocked(seg latencySegment, now time.Time, interval int) latencySegmentResult {
	st := s.segmentStateLocked(seg.ID)
	blocked := seg.Paused || seg.Offline || seg.Unsupported
	s.updateSegmentStateLocked(st, seg.Key, blocked)
	if seg.Paused {
		return latencySegmentResult{Status: latencyStatusPaused, Message: "已暂停"}
	}
	if seg.Offline {
		return latencySegmentResult{Status: latencyStatusOffline, Message: "服务器离线"}
	}
	if seg.Unsupported {
		return latencySegmentResult{Status: latencyStatusUnsupported, Message: "不支持 TCP 检测"}
	}
	res, ok := s.results[seg.Key]
	if !ok || res.Seq < st.MinSeq {
		return latencySegmentResult{Status: latencyStatusUntested}
	}
	nowMs := now.UnixMilli()
	expiresAt := res.CheckedAt + int64(2*interval*1000)
	if !res.Expired && res.CheckedAt > 0 && nowMs-res.CheckedAt >= int64(2*interval*1000) {
		res.Expired = true
		s.results[seg.Key] = res
	}
	if res.Expired {
		return latencySegmentResult{
			Status:    latencyStatusExpired,
			CheckedAt: res.CheckedAt,
			ExpiresAt: expiresAt,
			Message:   "检测结果已过期",
		}
	}
	out := latencySegmentResult{
		Status:    res.Status,
		CheckedAt: res.CheckedAt,
		ExpiresAt: expiresAt,
		Message:   res.Message,
	}
	if res.Status == latencyStatusOK && res.HasLatency {
		v := res.LatencyMs
		out.LatencyMs = &v
	}
	return out
}

func (s *latencyService) dispatchDue(ctx context.Context, now time.Time, interval int) {
	if interval <= 0 {
		interval = repo.DefaultLatencyCheckIntervalSeconds
	}
	intervalDur := time.Duration(interval) * time.Second

	type candidate struct {
		key      latencyProbeKey
		segments []latencySegment
		due      time.Time
	}
	s.mu.Lock()
	// Group active catalog segments by probe key first. A blocked sibling on the
	// same key must never erase the schedule of an active member.
	byKey := make(map[latencyProbeKey][]latencySegment)
	for _, raw := range s.catalog.Segments {
		seg := raw.normalized()
		if strings.TrimSpace(seg.ID) == "" {
			continue
		}
		if seg.Paused || seg.Offline || seg.Unsupported || seg.SkipDispatch {
			continue
		}
		st := s.segmentStateLocked(seg.ID)
		s.updateSegmentStateLocked(st, seg.Key, false)
		byKey[seg.Key] = append(byKey[seg.Key], seg)
	}
	for key := range s.nextDue {
		if _, ok := byKey[key]; !ok {
			delete(s.nextDue, key)
		}
	}
	for key := range byKey {
		if _, ok := s.nextDue[key]; !ok {
			s.nextDue[key] = now.Add(key.stableOffset(intervalDur))
		}
	}

	var candidates []candidate
	for key, segs := range byKey {
		due := s.nextDue[key]
		if now.Before(due) {
			continue
		}
		if now.Sub(due) >= intervalDur {
			// Missed a complete cycle under load: skip it instead of building a backlog.
			s.nextDue[key] = due.Add(time.Duration(now.Sub(due)/intervalDur+1) * intervalDur)
			continue
		}
		candidates = append(candidates, candidate{key: key, segments: segs, due: due})
	}
	sort.Slice(candidates, func(i, j int) bool {
		if !candidates[i].due.Equal(candidates[j].due) {
			return candidates[i].due.Before(candidates[j].due)
		}
		return candidates[i].key.String() < candidates[j].key.String()
	})

	// Dispatch while respecting global and per-node background budgets.
	dispatched := make(map[latencyProbeKey]bool, len(candidates))
	for _, cand := range candidates {
		if s.autoInFlight >= latencyAutoGlobalConcurrency {
			break
		}
		nodeID := cand.key.SourceNodeID
		if s.nodeInFlight[nodeID] >= latencyAutoPerNodeConcurrency {
			continue
		}
		nextDue := cand.due.Add(intervalDur)
		for !nextDue.After(now) {
			nextDue = nextDue.Add(intervalDur)
		}
		s.nextDue[cand.key] = nextDue
		delete(s.grayRetried, cand.key)
		s.autoInFlight++
		s.nodeInFlight[nodeID]++
		dispatched[cand.key] = true
		segs := append([]latencySegment(nil), cand.segments...)
		go s.runAutoProbe(ctx, cand.key, segs, nodeID, latencyProbeDefaultMaxAttempts)
	}

	// Gray retry: a key that already has a stored result but still projects to
	// untested/expired/busy gets one extra single-attempt probe per cycle
	// without advancing its regular schedule.
	type grayCandidate struct {
		key      latencyProbeKey
		segments []latencySegment
	}
	var gray []grayCandidate
	for key, segs := range byKey {
		if dispatched[key] || s.grayRetried[key] {
			continue
		}
		if _, ok := s.results[key]; !ok {
			continue
		}
		needed := false
		for _, seg := range segs {
			switch s.projectLocked(seg, now, interval).Status {
			case latencyStatusUntested, latencyStatusExpired, latencyStatusBusy:
				needed = true
			}
			if needed {
				break
			}
		}
		if !needed {
			continue
		}
		gray = append(gray, grayCandidate{key: key, segments: segs})
	}
	sort.Slice(gray, func(i, j int) bool {
		return gray[i].key.String() < gray[j].key.String()
	})
	for _, cand := range gray {
		if s.autoInFlight >= latencyAutoGlobalConcurrency {
			break
		}
		nodeID := cand.key.SourceNodeID
		if s.nodeInFlight[nodeID] >= latencyAutoPerNodeConcurrency {
			continue
		}
		s.grayRetried[cand.key] = true
		s.autoInFlight++
		s.nodeInFlight[nodeID]++
		segs := append([]latencySegment(nil), cand.segments...)
		go s.runAutoProbe(ctx, cand.key, segs, nodeID, 1)
	}
	s.mu.Unlock()
}

func (s *latencyService) applyProbeOutcome(key latencyProbeKey, outcome latencyProbeOutcome) {
	if s == nil || outcome.Status == "" || outcome.Status == latencyStatusOffline {
		return
	}
	key = key.normalized()
	s.mu.Lock()
	s.seq++
	s.results[key] = latencyStoredResult{
		Status:     outcome.Status,
		LatencyMs:  outcome.LatencyMs,
		HasLatency: outcome.HasLatency,
		CheckedAt:  s.now().UnixMilli(),
		Message:    outcome.Message,
		Seq:        s.seq,
	}
	s.mu.Unlock()
}

func (s *latencyService) manualRefreshRateLimited(userID int64, now time.Time) bool {
	if s == nil {
		return true
	}
	nowMs := now.UnixMilli()
	cutoff := nowMs - latencyManualRefreshWindow.Milliseconds()
	s.manualMu.Lock()
	defer s.manualMu.Unlock()
	hits := s.manualHits[userID]
	kept := hits[:0]
	for _, ts := range hits {
		if ts > cutoff {
			kept = append(kept, ts)
		}
	}
	s.manualHits[userID] = kept
	return len(kept) >= latencyManualRefreshBurst
}

// beginManualRequest bounds expensive refresh work (graph composition) with
// a separate resource budget from the per-user probe count window.
func (s *latencyService) beginManualRequest() (release func(), busy bool) {
	if s == nil {
		return func() {}, true
	}
	s.manualMu.Lock()
	if s.requestInFlight >= latencyManualRequestConcurrency || s.manualInFlight >= latencyManualGlobalConcurrency {
		s.manualMu.Unlock()
		return nil, true
	}
	s.requestInFlight++
	s.manualMu.Unlock()
	var once sync.Once
	return func() {
		once.Do(func() {
			s.manualMu.Lock()
			if s.requestInFlight > 0 {
				s.requestInFlight--
			}
			s.manualMu.Unlock()
		})
	}, false
}

func (s *latencyService) allowManualRefresh(userID int64, now time.Time) (release func(), limited bool, busy bool) {
	if s == nil {
		return func() {}, false, true
	}
	nowMs := now.UnixMilli()
	cutoff := nowMs - latencyManualRefreshWindow.Milliseconds()
	s.manualMu.Lock()
	defer s.manualMu.Unlock()
	hits := s.manualHits[userID]
	kept := hits[:0]
	for _, ts := range hits {
		if ts > cutoff {
			kept = append(kept, ts)
		}
	}
	if len(kept) >= latencyManualRefreshBurst {
		s.manualHits[userID] = kept
		return nil, true, false
	}
	if s.manualInFlight >= latencyManualGlobalConcurrency {
		s.manualHits[userID] = kept
		return nil, false, true
	}
	kept = append(kept, nowMs)
	s.manualHits[userID] = kept
	s.manualInFlight++
	var once sync.Once
	return func() {
		once.Do(func() {
			s.manualMu.Lock()
			if s.manualInFlight > 0 {
				s.manualInFlight--
			}
			s.manualMu.Unlock()
		})
	}, false, false
}

func (s *latencyService) runAutoProbe(ctx context.Context, key latencyProbeKey, segs []latencySegment, nodeID int64, maxAttempts int) {
	defer func() {
		s.mu.Lock()
		if s.autoInFlight > 0 {
			s.autoInFlight--
		}
		if s.nodeInFlight[nodeID] <= 1 {
			delete(s.nodeInFlight, nodeID)
		} else {
			s.nodeInFlight[nodeID]--
		}
		s.mu.Unlock()
	}()

	var chosen latencySegment
	valid := false
	for _, seg := range segs {
		if s.validate == nil || s.validate(ctx, seg) {
			chosen = seg
			valid = true
			break
		}
	}
	if !valid {
		return
	}
	seg, token, ok := s.autoProbeTokenLocked(chosen)
	if !ok {
		return
	}
	chosen = seg
	var runtimeToken latencyAutoRuntimeToken
	runtimeCaptured := false
	validateAuto := func(checkCtx context.Context) bool {
		if checkCtx == nil {
			checkCtx = context.Background()
		}
		if err := checkCtx.Err(); err != nil {
			return false
		}
		if !s.autoProbeTokenCurrent(chosen.ID, token) {
			return false
		}
		if _, busy := s.h.forwardUpdates.Load(chosen.ForwardID); busy {
			return false
		}
		enabled, _, err := s.h.repo.GetLatencySettings()
		if err != nil || !enabled {
			return false
		}
		return s.validate == nil || s.validate(checkCtx, chosen)
	}
	_, _, _ = s.runProbe(ctx, key, latencyProbeOptions{
		MaxAttempts: maxAttempts,
		BeforeSend: func() bool {
			if !validateAuto(ctx) {
				return false
			}
			if captured, ok := s.h.snapshotLatencyRuntime(chosen); ok {
				runtimeToken = captured
				runtimeCaptured = true
			}
			return true
		},
		AllowStore: func() bool {
			checkCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			defer cancel()
			if !validateAuto(checkCtx) {
				return false
			}
			if runtimeCaptured {
				current, ok := s.h.snapshotLatencyRuntime(chosen)
				if !ok || current != runtimeToken {
					return false
				}
			}
			return true
		},
	})
}

type latencyAutoRuntimeToken struct {
	ForwardUpdated int64
	UserID         int64
	TunnelID       int64
	RemoteAddr     string
	Status         int
	PauseReason    string
	PausePending   int
	Ports          string
	Protocol       string
}

func (h *Handler) snapshotLatencyRuntime(seg latencySegment) (latencyAutoRuntimeToken, bool) {
	if h == nil || h.repo == nil || seg.ForwardID <= 0 || seg.Key.SourceNodeID <= 0 {
		return latencyAutoRuntimeToken{}, false
	}
	forward, err := h.getForwardRecord(seg.ForwardID)
	if err != nil || forward == nil {
		return latencyAutoRuntimeToken{}, false
	}
	ports, err := h.repo.ListForwardPorts(seg.ForwardID)
	if err != nil {
		return latencyAutoRuntimeToken{}, false
	}
	portParts := make([]string, 0, len(ports))
	for _, port := range ports {
		portParts = append(portParts, fmt.Sprintf("%d:%d:%s", port.NodeID, port.Port, strings.TrimSpace(port.InIP)))
	}
	sort.Strings(portParts)
	entries, err := h.repo.ListNetworkChainEntries([]int64{forward.TunnelID})
	if err != nil {
		return latencyAutoRuntimeToken{}, false
	}
	protocol := ""
	found := false
	for _, entry := range entries {
		if entry.NodeID == seg.Key.SourceNodeID {
			protocol = entry.Protocol
			found = true
			break
		}
	}
	if !found {
		return latencyAutoRuntimeToken{}, false
	}
	return latencyAutoRuntimeToken{
		ForwardUpdated: forward.UpdatedTime,
		UserID:         accountAdminID,
		TunnelID:       forward.TunnelID,
		RemoteAddr:     forward.RemoteAddr,
		Status:         forward.Status,
		PauseReason:    forward.PauseReason,
		PausePending:   forward.PausePending,
		Ports:          strings.Join(portParts, ";"),
		Protocol:       protocol,
	}, true
}

type latencyAutoProbeToken struct {
	revision   string
	generation uint64
	settings   uint64
}

func (s *latencyService) autoProbeTokenLocked(seg latencySegment) (latencySegment, latencyAutoProbeToken, bool) {
	if s == nil || s.h == nil {
		return latencySegment{}, latencyAutoProbeToken{}, false
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	var current *latencySegment
	for i := range s.catalog.Segments {
		candidate := s.catalog.Segments[i].normalized()
		if candidate.ID != seg.ID {
			continue
		}
		current = &candidate
		break
	}
	if current == nil || !sameLatencySegment(*current, seg) ||
		current.Paused || current.Offline || current.Unsupported || current.SkipDispatch {
		return latencySegment{}, latencyAutoProbeToken{}, false
	}
	st := s.segments[current.ID]
	if st == nil || st.Generation == 0 || st.Blocked || st.Key != current.Key {
		return latencySegment{}, latencyAutoProbeToken{}, false
	}
	token := latencyAutoProbeToken{
		revision:   s.catalog.Revision,
		generation: st.Generation,
		settings:   s.settingsGeneration,
	}
	return *current, token, true
}

func (s *latencyService) autoProbeTokenCurrent(id string, token latencyAutoProbeToken) bool {
	s.mu.Lock()
	if s.catalog.Revision != token.revision || s.settingsGeneration != token.settings {
		s.mu.Unlock()
		return false
	}
	st := s.segments[id]
	if st == nil || st.Generation != token.generation || st.Blocked {
		s.mu.Unlock()
		return false
	}
	found := false
	for i := range s.catalog.Segments {
		candidate := s.catalog.Segments[i].normalized()
		if candidate.ID == id && !candidate.Paused && !candidate.Offline && !candidate.Unsupported && !candidate.SkipDispatch && candidate.Key == st.Key {
			found = true
			break
		}
	}
	s.mu.Unlock()
	return found
}

func sameLatencySegment(a, b latencySegment) bool {
	a = a.normalized()
	b = b.normalized()
	return a.ID == b.ID && a.ForwardID == b.ForwardID && a.UserID == b.UserID &&
		a.TunnelID == b.TunnelID && a.TargetNodeID == b.TargetNodeID &&
		a.EntryPort == b.EntryPort && a.Key == b.Key &&
		a.Paused == b.Paused && a.Offline == b.Offline && a.Unsupported == b.Unsupported &&
		a.SkipDispatch == b.SkipDispatch
}

// runProbe merges duplicate probes for the same key. The owner executes one
// command; concurrent callers wait for that result.
func (s *latencyService) runProbe(ctx context.Context, key latencyProbeKey, opts latencyProbeOptions) (latencyProbeOutcome, bool, error) {
	key = key.normalized()
	if ctx == nil {
		ctx = context.Background()
	}
	s.mu.Lock()
	if flight, ok := s.inFlight[key]; ok {
		s.mu.Unlock()
		select {
		case <-flight.done:
			s.mu.Lock()
			out, stored := flight.outcome, flight.stored
			s.mu.Unlock()
			return out, stored, nil
		case <-ctx.Done():
			return latencyProbeOutcome{Status: latencyStatusBusy, Message: "检测已取消"}, false, ctx.Err()
		}
	}
	flight := &latencyFlight{done: make(chan struct{})}
	s.inFlight[key] = flight
	s.mu.Unlock()

	finish := func(outcome latencyProbeOutcome, store bool) (latencyProbeOutcome, bool, error) {
		s.mu.Lock()
		if store {
			s.seq++
			s.results[key] = latencyStoredResult{
				Status:     outcome.Status,
				LatencyMs:  outcome.LatencyMs,
				HasLatency: outcome.HasLatency,
				CheckedAt:  s.now().UnixMilli(),
				Message:    outcome.Message,
				Seq:        s.seq,
			}
		}
		if outcome.Status == latencyStatusOffline {
			for _, st := range s.segments {
				if st.Key.SourceNodeID == key.SourceNodeID {
					s.updateSegmentStateLocked(st, st.Key, true)
				}
			}
		}
		flight.outcome = outcome
		flight.stored = store
		delete(s.inFlight, key)
		close(flight.done)
		s.mu.Unlock()
		return outcome, store, nil
	}

	attempts := opts.MaxAttempts
	if attempts <= 0 {
		attempts = latencyProbeDefaultMaxAttempts
	}
	var outcome latencyProbeOutcome
	for attempt := 1; attempt <= attempts; attempt++ {
		if attempt > 1 {
			if wait := s.probeRetryWait; wait > 0 {
				timer := time.NewTimer(wait)
				select {
				case <-timer.C:
				case <-ctx.Done():
					timer.Stop()
					out, stored, _ := finish(latencyProbeOutcome{Status: latencyStatusBusy, Message: "检测已取消"}, false)
					return out, stored, ctx.Err()
				}
			} else if ctx.Err() != nil {
				out, stored, _ := finish(latencyProbeOutcome{Status: latencyStatusBusy, Message: "检测已取消"}, false)
				return out, stored, ctx.Err()
			}
		}
		if opts.BeforeSend != nil && !opts.BeforeSend() {
			outcome = latencyProbeOutcome{Status: latencyStatusBusy, Message: "已取消自动检测"}
			return finish(outcome, false)
		}

		probeCtx := ctx
		var cancel context.CancelFunc
		if _, hasDeadline := ctx.Deadline(); !hasDeadline {
			probeCtx, cancel = context.WithTimeout(ctx, latencyProbeCommandBudget)
		}
		outcome = s.probe(probeCtx, key)
		if cancel != nil {
			cancel()
		}
		if outcome.Status == "" {
			outcome.Status = latencyStatusFailed
		}
		if outcome.Status == latencyStatusOK && !outcome.HasLatency {
			outcome.Status = latencyStatusFailed
			outcome.Message = "未返回有效延迟"
		}
		if outcome.Status != latencyStatusTimeout && outcome.Status != latencyStatusFailed {
			break
		}
	}
	store := outcome.Status != latencyStatusOffline
	if store && opts.AllowStore != nil && !opts.AllowStore() {
		store = false
	}
	return finish(outcome, store)
}

func (h *Handler) probeLatencyTCP(ctx context.Context, key latencyProbeKey) latencyProbeOutcome {
	key = key.normalized()
	if key.SourceNodeID <= 0 || key.TargetIP == "" || key.TargetPort <= 0 || key.TargetPort > 65535 {
		return latencyProbeOutcome{Status: latencyStatusFailed, Message: "无效的检测目标"}
	}
	if key.Protocol != "tcp" {
		return latencyProbeOutcome{Status: latencyStatusUnsupported, Message: "不支持 TCP 检测"}
	}
	options := diagnosisExecOptions{
		commandTimeout: latencyProbeCommandBudget,
		pingTimeoutMS:  latencyProbeDialTimeoutMS,
	}
	data, err := h.tcpPingViaNodeCount(ctx, key.SourceNodeID, key.TargetIP, key.TargetPort, 1, options)
	if err != nil {
		return classifyLatencyProbeError(err)
	}
	if data == nil {
		return latencyProbeOutcome{Status: latencyStatusFailed, Message: "服务器未返回诊断数据"}
	}
	if !asBool(data["success"], false) {
		msg := strings.TrimSpace(asString(data["errorMessage"]))
		if msg == "" {
			msg = strings.TrimSpace(asString(data["message"]))
		}
		if msg == "" {
			msg = "连接失败"
		}
		// Aggregate failures from older agents do not prove a timeout.
		return latencyProbeOutcome{Status: latencyStatusFailed, Message: msg}
	}
	latency := asFloat(data["averageTime"], -1)
	if latency < 0 {
		return latencyProbeOutcome{Status: latencyStatusFailed, Message: "未返回有效延迟"}
	}
	return latencyProbeOutcome{Status: latencyStatusOK, LatencyMs: latency, HasLatency: true}
}

func classifyLatencyProbeError(err error) latencyProbeOutcome {
	if err == nil {
		return latencyProbeOutcome{Status: latencyStatusFailed, Message: "连接失败"}
	}
	msg := strings.TrimSpace(err.Error())
	lower := strings.ToLower(msg)
	if isLatencyBusyMessage(lower) {
		return latencyProbeOutcome{Status: latencyStatusBusy, Message: msg}
	}
	if isLatencyOfflineMessage(lower) {
		return latencyProbeOutcome{Status: latencyStatusOffline, Message: msg}
	}
	if errors.Is(err, context.DeadlineExceeded) || strings.Contains(lower, "超时") || strings.Contains(lower, "timeout") {
		return latencyProbeOutcome{Status: latencyStatusTimeout, Message: msg}
	}
	return latencyProbeOutcome{Status: latencyStatusFailed, Message: msg}
}

func isLatencyBusyMessage(lower string) bool {
	for _, part := range []string{"队列已满", "并发过多", "繁忙", "queue is full", "too many concurrent"} {
		if strings.Contains(lower, part) {
			return true
		}
	}
	return false
}

func isLatencyOfflineMessage(lower string) bool {
	for _, part := range []string{"服务器不在线", "节点不在线", "连接已断开", "not online", "disconnected"} {
		if strings.Contains(lower, part) {
			return true
		}
	}
	return false
}

func (h *Handler) validateLatencySegmentRuntime(ctx context.Context, seg latencySegment) bool {
	if h == nil || h.repo == nil || seg.ForwardID <= 0 || seg.Key.SourceNodeID <= 0 || seg.Key.TargetPort <= 0 {
		return false
	}
	seg = seg.normalized()
	if seg.Unsupported || seg.Key.Protocol != "tcp" {
		return false
	}
	if err := ctx.Err(); err != nil {
		return false
	}
	if err := h.checkLatencySegmentEligibility(seg, time.Now().UnixMilli()); err != nil {
		return false
	}
	if !h.nodeOnlineForLatency(seg.Key.SourceNodeID) {
		return false
	}
	if seg.TargetNodeID > 0 && !h.nodeOnlineForLatency(seg.TargetNodeID) {
		return false
	}
	current, err := h.latencySegmentTargetCurrentContext(ctx, seg)
	if err != nil || !current {
		return false
	}
	return h.latencySegmentEntryCurrent(seg)
}

func (h *Handler) latencySegmentEntryCurrent(seg latencySegment) bool {
	if h == nil || h.repo == nil || seg.ForwardID <= 0 || seg.Key.SourceNodeID <= 0 || seg.EntryPort <= 0 {
		return false
	}
	if _, busy := h.forwardUpdates.Load(seg.ForwardID); busy {
		return false
	}
	forward, err := h.getForwardRecord(seg.ForwardID)
	if err != nil || forward == nil {
		return false
	}
	ports, err := h.repo.ListForwardPorts(seg.ForwardID)
	if err != nil {
		return false
	}
	entryExists := false
	for _, port := range ports {
		if port.NodeID == seg.Key.SourceNodeID && port.Port == seg.EntryPort {
			entryExists = true
			break
		}
	}
	if !entryExists {
		return false
	}
	entries, err := h.repo.ListNetworkChainEntries([]int64{forward.TunnelID})
	if err != nil {
		return false
	}
	protocol := ""
	chainExists := false
	for _, entry := range entries {
		if entry.NodeID == seg.Key.SourceNodeID {
			protocol = entry.Protocol
			chainExists = true
			break
		}
	}
	if !chainExists {
		return false
	}
	protocols := network.ProtocolsForChainProtocol(protocol)
	for _, p := range protocols {
		if p == network.ProtocolTCP {
			return true
		}
	}
	return false
}

func (h *Handler) checkLatencySegmentEligibility(seg latencySegment, nowMs int64) error {
	if h == nil || h.repo == nil {
		return errors.New("服务不可用")
	}
	forward, err := h.getForwardRecord(seg.ForwardID)
	if err != nil || forward == nil {
		return errForwardNotFound
	}
	if seg.UserID > 0 && seg.UserID != accountAdminID {
		return errForwardNotFound
	}
	if seg.TunnelID > 0 && forward.TunnelID != seg.TunnelID {
		return errForwardNotFound
	}
	if forward.Status != 1 || forward.PausePending != 0 {
		return newForwardActionDeniedError("转发已暂停，请先恢复转发")
	}
	tunnel, err := h.getTunnelRecord(forward.TunnelID)
	if err != nil || tunnel == nil {
		return errTunnelNotFound
	}
	if tunnel.Status != 1 {
		return newForwardActionDeniedError("隧道已禁用，无法检测转发")
	}
	if _, err := prepareForwardForRuntime(forward); err != nil {
		return err
	}
	return nil
}

func (h *Handler) latencySegmentTargetCurrent(seg latencySegment) (bool, error) {
	return h.latencySegmentTargetCurrentContext(context.Background(), seg)
}

func (h *Handler) latencySegmentTargetCurrentContext(ctx context.Context, seg latencySegment) (bool, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	if err := ctx.Err(); err != nil {
		return false, err
	}
	forward, err := h.getForwardRecord(seg.ForwardID)
	if err != nil || forward == nil {
		return false, errForwardNotFound
	}
	if _, err := prepareForwardForRuntime(forward); err != nil {
		if ctx.Err() != nil {
			return false, ctx.Err()
		}
		return false, err
	}
	contains := forwardContainsLatencyTarget(forward.RemoteAddr, seg.Key)
	if ctx.Err() != nil {
		return false, ctx.Err()
	}
	return contains, nil
}

func (h *Handler) nodeOnlineForLatency(nodeID int64) bool {
	if h == nil || nodeID <= 0 {
		return false
	}
	if h.wsServer != nil {
		return h.wsServer.IsNodeOnline(nodeID)
	}
	node, err := h.getNodeRecord(nodeID)
	return err == nil && node != nil && node.Status == 1
}

func forwardContainsLatencyTarget(remoteAddr string, key latencyProbeKey) bool {
	for _, raw := range network.SplitTargets(remoteAddr) {
		parsed, err := network.ParseTargetAddress(raw)
		if err != nil || parsed.Port != key.TargetPort {
			continue
		}
		if normalizeLatencyIP(parsed.Host) == key.TargetIP {
			return true
		}
	}
	return false
}
