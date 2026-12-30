package handler

import (
	"context"
	"errors"
	"path/filepath"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"go-backend/internal/store/repo"
)

func newLatencyTestService(t *testing.T) (*latencyService, *repo.Repository) {
	t.Helper()
	r, err := repo.Open(filepath.Join(t.TempDir(), "latency.db"))
	if err != nil {
		t.Fatalf("open repo: %v", err)
	}
	t.Cleanup(func() { _ = r.Close() })
	h := &Handler{repo: r}
	svc := h.ensureLatency()
	svc.validate = func(context.Context, latencySegment) bool { return true }
	svc.probeRetryWait = 0
	return svc, r
}

func waitLatencyIdle(t *testing.T, svc *latencyService) {
	t.Helper()
	deadline := time.Now().Add(2 * time.Second)
	for {
		svc.mu.Lock()
		active := svc.autoInFlight
		svc.mu.Unlock()
		if active == 0 {
			return
		}
		if time.Now().After(deadline) {
			t.Fatalf("latency scheduler did not become idle, active=%d", active)
		}
		time.Sleep(2 * time.Millisecond)
	}
}

func setLatencyTestConfig(t *testing.T, r *repo.Repository, auto string, interval string) {
	t.Helper()
	values := map[string]string{}
	if auto != "" {
		values[repo.LatencyAutoEnabledConfigKey] = auto
	}
	if interval != "" {
		values[repo.LatencyCheckIntervalConfigKey] = interval
	}
	if err := r.UpsertConfigs(values, time.Now().UnixMilli()); err != nil {
		t.Fatalf("set latency config: %v", err)
	}
}

func TestLatencySchedulerSharedKeyStaggerAndExpiry(t *testing.T) {
	svc, _ := newLatencyTestService(t)
	current := time.UnixMilli(1_000_000)
	svc.now = func() time.Time { return current }
	svc.validate = func(context.Context, latencySegment) bool { return true }

	key := latencyProbeKey{SourceNodeID: 7, TargetIP: "192.0.2.10", TargetPort: 443, Protocol: "tcp"}
	segA := latencySegment{ID: "seg-a", ForwardID: 1, Key: key}
	segB := latencySegment{ID: "seg-b", ForwardID: 2, Key: key}
	svc.catalogProvider = func(context.Context) (latencyCatalog, error) {
		return latencyCatalog{Revision: "r1", Segments: []latencySegment{segA, segB}}, nil
	}

	var mu sync.Mutex
	probes := 0
	svc.probe = func(context.Context, latencyProbeKey) latencyProbeOutcome {
		mu.Lock()
		probes++
		mu.Unlock()
		return latencyProbeOutcome{Status: latencyStatusOK, LatencyMs: 42.5, HasLatency: true}
	}

	offset := key.stableOffset(180 * time.Second)
	if offset <= 0 || offset >= 180*time.Second {
		t.Fatalf("expected staggered offset within interval, got %v", offset)
	}
	svc.tick(context.Background(), current)
	waitLatencyIdle(t, svc)
	if probes != 0 {
		t.Fatalf("probe ran before staggered due time: %d", probes)
	}
	if got := svc.segmentResult(segA, current, 180); got.Status != latencyStatusUntested || got.LatencyMs != nil {
		t.Fatalf("expected untested before first probe, got %+v", got)
	}

	current = current.Add(offset - time.Millisecond)
	svc.tick(context.Background(), current)
	waitLatencyIdle(t, svc)
	if probes != 0 {
		t.Fatalf("probe ran 1ms before due time: %d", probes)
	}

	current = current.Add(time.Millisecond)
	svc.tick(context.Background(), current)
	waitLatencyIdle(t, svc)
	if probes != 1 {
		t.Fatalf("expected one shared probe for both segments, got %d", probes)
	}
	for _, seg := range []latencySegment{segA, segB} {
		got := svc.segmentResult(seg, current, 180)
		if got.Status != latencyStatusOK || got.LatencyMs == nil || *got.LatencyMs != 42.5 {
			t.Fatalf("expected ok 42.5ms for %s, got %+v", seg.ID, got)
		}
		if got.CheckedAt != current.UnixMilli() {
			t.Fatalf("expected checkedAt %d, got %d", current.UnixMilli(), got.CheckedAt)
		}
	}

	// Results expire after two current intervals; shortening the interval can
	// expire sooner, and lengthening it must not revive an expired value.
	svc.mu.Lock()
	svc.catalogLoaded = false
	svc.mu.Unlock()
	beforeExpiry := current.Add(179*time.Second + 999*time.Millisecond)
	if got := svc.segmentResult(segA, beforeExpiry, 180); got.Status != latencyStatusOK {
		t.Fatalf("expected still ok before 2 intervals, got %+v", got)
	}
	atExpiry := current.Add(6 * time.Minute)
	if got := svc.segmentResult(segA, atExpiry, 180); got.Status != latencyStatusExpired || got.LatencyMs != nil {
		t.Fatalf("expected expired with hidden latency at 6m, got %+v", got)
	}
	if got := svc.segmentResult(segA, atExpiry, 300); got.Status != latencyStatusExpired {
		t.Fatalf("lengthening interval revived expired result: %+v", got)
	}

	// A fresh probe stores a new result.
	svc.now = func() time.Time { return atExpiry.Add(time.Second) }
	current = atExpiry.Add(time.Second)
	svc.mu.Lock()
	svc.nextDue[key] = current
	svc.mu.Unlock()
	svc.tick(context.Background(), current)
	waitLatencyIdle(t, svc)
	if probes != 2 {
		t.Fatalf("expected fresh probe after expiry, got %d probes", probes)
	}
	if got := svc.segmentResult(segA, current, 300); got.Status != latencyStatusOK {
		t.Fatalf("expected refreshed ok result, got %+v", got)
	}
}

func TestLatencyIntervalBoundariesExpireAtTwoCycles(t *testing.T) {
	svc, _ := newLatencyTestService(t)
	base := time.UnixMilli(5_000_000)
	key := latencyProbeKey{SourceNodeID: 1, TargetIP: "192.0.2.1", TargetPort: 80, Protocol: "tcp"}
	seg := latencySegment{ID: "seg", ForwardID: 1, Key: key}
	for _, tc := range []struct {
		interval int
		expire   time.Duration
	}{
		{60, 2 * time.Minute},
		{180, 6 * time.Minute},
		{300, 10 * time.Minute},
	} {
		svc.mu.Lock()
		svc.results = make(map[latencyProbeKey]latencyStoredResult)
		svc.segments = make(map[string]*latencySegmentState)
		svc.seq = 1
		svc.results[key] = latencyStoredResult{
			Status: latencyStatusOK, LatencyMs: 10, HasLatency: true,
			CheckedAt: base.UnixMilli(), Seq: 1,
		}
		svc.mu.Unlock()
		before := svc.segmentResult(seg, base.Add(tc.expire-time.Millisecond), tc.interval)
		if before.Status != latencyStatusOK {
			t.Fatalf("interval %d: expired 1ms early: %+v", tc.interval, before)
		}
		at := svc.segmentResult(seg, base.Add(tc.expire), tc.interval)
		if at.Status != latencyStatusExpired {
			t.Fatalf("interval %d: expected expiry at %v, got %+v", tc.interval, tc.expire, at)
		}
	}
}

func TestLatencyBlockedStatesHideOldValueAndResumeNeedsFreshResult(t *testing.T) {
	svc, _ := newLatencyTestService(t)
	current := time.UnixMilli(9_000_000)
	svc.now = func() time.Time { return current }
	key := latencyProbeKey{SourceNodeID: 3, TargetIP: "198.51.100.4", TargetPort: 8443, Protocol: "tcp"}
	seg := latencySegment{ID: "seg-block", ForwardID: 5, Key: key}
	svc.syncCatalog(latencyCatalog{Segments: []latencySegment{seg}}, current, 180)
	svc.mu.Lock()
	svc.seq++
	svc.results[key] = latencyStoredResult{Status: latencyStatusOK, LatencyMs: 12, HasLatency: true, CheckedAt: current.UnixMilli(), Seq: svc.seq}
	svc.mu.Unlock()
	if got := svc.segmentResult(seg, current, 180); got.Status != latencyStatusOK {
		t.Fatalf("expected initial ok, got %+v", got)
	}

	paused := seg
	paused.Paused = true
	if got := svc.segmentResult(paused, current, 180); got.Status != latencyStatusPaused || got.LatencyMs != nil {
		t.Fatalf("expected paused hiding old value, got %+v", got)
	}
	offline := seg
	offline.Offline = true
	if got := svc.segmentResult(offline, current, 180); got.Status != latencyStatusOffline || got.LatencyMs != nil {
		t.Fatalf("expected offline hiding old value, got %+v", got)
	}
	unsupported := seg
	unsupported.Unsupported = true
	if got := svc.segmentResult(unsupported, current, 180); got.Status != latencyStatusUnsupported || got.LatencyMs != nil {
		t.Fatalf("expected unsupported hiding old value, got %+v", got)
	}

	// Active again without a new result: the old shared value must not come back.
	if got := svc.segmentResult(seg, current, 180); got.Status != latencyStatusUntested || got.LatencyMs != nil {
		t.Fatalf("resume showed stale old value: %+v", got)
	}

	// A new completed probe makes the value visible.
	svc.probe = func(context.Context, latencyProbeKey) latencyProbeOutcome {
		return latencyProbeOutcome{Status: latencyStatusOK, LatencyMs: 7.2, HasLatency: true}
	}
	if _, _, err := svc.runProbe(context.Background(), key, latencyProbeOptions{}); err != nil {
		t.Fatalf("probe: %v", err)
	}
	if got := svc.segmentResult(seg, current, 180); got.Status != latencyStatusOK || got.LatencyMs == nil || *got.LatencyMs != 7.2 {
		t.Fatalf("expected fresh value after resume, got %+v", got)
	}
}

func TestLatencyProbeFailureReplacesOldValueAndClassifiesStatuses(t *testing.T) {
	svc, _ := newLatencyTestService(t)
	current := time.UnixMilli(11_000_000)
	svc.now = func() time.Time { return current }
	key := latencyProbeKey{SourceNodeID: 1, TargetIP: "203.0.113.5", TargetPort: 443, Protocol: "tcp"}
	seg := latencySegment{ID: "seg-fail", ForwardID: 1, Key: key}

	svc.probe = func(context.Context, latencyProbeKey) latencyProbeOutcome {
		return latencyProbeOutcome{Status: latencyStatusOK, LatencyMs: 15, HasLatency: true}
	}
	_, _, _ = svc.runProbe(context.Background(), key, latencyProbeOptions{})
	if got := svc.segmentResult(seg, current, 180); got.Status != latencyStatusOK {
		t.Fatalf("setup ok failed: %+v", got)
	}

	for _, tc := range []struct {
		outcome latencyProbeOutcome
		status  string
	}{
		{latencyProbeOutcome{Status: latencyStatusFailed, Message: "所有TCP连接尝试都失败"}, latencyStatusFailed},
		{latencyProbeOutcome{Status: latencyStatusTimeout, Message: "等待服务器响应超时"}, latencyStatusTimeout},
		{latencyProbeOutcome{Status: latencyStatusBusy, Message: "TCP探测队列已满，请稍后重试"}, latencyStatusBusy},
	} {
		current = current.Add(time.Second)
		out := tc.outcome
		svc.probe = func(context.Context, latencyProbeKey) latencyProbeOutcome { return out }
		_, _, _ = svc.runProbe(context.Background(), key, latencyProbeOptions{})
		got := svc.segmentResult(seg, current, 180)
		if got.Status != tc.status || got.LatencyMs != nil {
			t.Fatalf("expected %s replacing old value, got %+v", tc.status, got)
		}
	}

	for _, tc := range []struct {
		err    error
		status string
	}{
		{errors.New("等待服务器响应超时"), latencyStatusTimeout},
		{context.DeadlineExceeded, latencyStatusTimeout},
		{errors.New("TCP探测执行超时（含排队等待）"), latencyStatusTimeout},
		{errors.New("TCP探测队列已满，请稍后重试"), latencyStatusBusy},
		{errors.New("命令并发过多，请稍后重试"), latencyStatusBusy},
		{errors.New("所有TCP连接尝试都失败"), latencyStatusFailed},
		{errors.New("服务器不在线"), latencyStatusOffline},
	} {
		if got := classifyLatencyProbeError(tc.err); got.Status != tc.status {
			t.Fatalf("classify %v = %+v, want %s", tc.err, got, tc.status)
		}
	}
}

func TestLatencyAutoDisabledStopsNewProbesAndManualStillWorks(t *testing.T) {
	svc, r := newLatencyTestService(t)
	current := time.UnixMilli(13_000_000)
	svc.now = func() time.Time { return current }
	key := latencyProbeKey{SourceNodeID: 2, TargetIP: "192.0.2.2", TargetPort: 443, Protocol: "tcp"}
	seg := latencySegment{ID: "seg-off", ForwardID: 1, Key: key}
	svc.catalogProvider = func(context.Context) (latencyCatalog, error) {
		return latencyCatalog{Segments: []latencySegment{seg}}, nil
	}
	var mu sync.Mutex
	probes := 0
	svc.probe = func(context.Context, latencyProbeKey) latencyProbeOutcome {
		mu.Lock()
		probes++
		mu.Unlock()
		return latencyProbeOutcome{Status: latencyStatusOK, LatencyMs: 8, HasLatency: true}
	}
	setLatencyTestConfig(t, r, "false", "180")

	for i := 0; i < 5; i++ {
		current = current.Add(time.Minute)
		svc.tick(context.Background(), current)
		waitLatencyIdle(t, svc)
	}
	if probes != 0 {
		t.Fatalf("disabled auto detection dispatched %d probes", probes)
	}
	if _, _, err := svc.runProbe(context.Background(), key, latencyProbeOptions{}); err != nil {
		t.Fatalf("manual probe failed: %v", err)
	}
	if probes != 1 {
		t.Fatalf("manual probe did not run while disabled: %d", probes)
	}

	setLatencyTestConfig(t, r, "true", "180")
	current = current.Add(time.Second)
	svc.tick(context.Background(), current)
	waitLatencyIdle(t, svc)
	if probes != 1 {
		t.Fatalf("enabling auto should stagger instead of probing immediately, probes=%d", probes)
	}
}

func TestLatencyInFlightDeduplicatesManualAndAuto(t *testing.T) {
	svc, _ := newLatencyTestService(t)
	current := time.UnixMilli(15_000_000)
	svc.now = func() time.Time { return current }
	key := latencyProbeKey{SourceNodeID: 4, TargetIP: "198.51.100.8", TargetPort: 443, Protocol: "tcp"}
	seg := latencySegment{ID: "seg-dup", ForwardID: 1, Key: key}
	svc.catalogProvider = func(context.Context) (latencyCatalog, error) {
		return latencyCatalog{Segments: []latencySegment{seg}}, nil
	}
	started := make(chan struct{})
	release := make(chan struct{})
	var mu sync.Mutex
	probes := 0
	svc.probe = func(context.Context, latencyProbeKey) latencyProbeOutcome {
		mu.Lock()
		probes++
		mu.Unlock()
		close(started)
		<-release
		return latencyProbeOutcome{Status: latencyStatusOK, LatencyMs: 21, HasLatency: true}
	}

	var wg sync.WaitGroup
	wg.Add(2)
	results := make([]latencyProbeOutcome, 2)
	for i := 0; i < 2; i++ {
		go func(idx int) {
			defer wg.Done()
			out, _, err := svc.runProbe(context.Background(), key, latencyProbeOptions{})
			if err != nil {
				t.Errorf("runProbe: %v", err)
			}
			results[idx] = out
		}(i)
	}
	<-started
	// The scheduler sees the key due while the manual probe is in flight.
	svc.mu.Lock()
	svc.nextDue[key] = current
	svc.mu.Unlock()
	svc.tick(context.Background(), current)
	// Let the dispatched auto task reach runProbe and join the in-flight task.
	time.Sleep(20 * time.Millisecond)
	close(release)
	wg.Wait()
	waitLatencyIdle(t, svc)

	mu.Lock()
	gotProbes := probes
	mu.Unlock()
	if gotProbes != 1 {
		t.Fatalf("expected one in-flight probe shared by manual+auto, got %d", gotProbes)
	}
	for i, out := range results {
		if out.Status != latencyStatusOK || out.LatencyMs != 21 {
			t.Fatalf("waiter %d got unexpected outcome: %+v", i, out)
		}
	}
	if got := svc.segmentResult(seg, current, 180); got.Status != latencyStatusOK || got.LatencyMs == nil || *got.LatencyMs != 21 {
		t.Fatalf("expected stored shared result, got %+v", got)
	}
}

func TestLatencyStaleResponseIgnoredWhenConfigChanged(t *testing.T) {
	svc, _ := newLatencyTestService(t)
	current := time.UnixMilli(17_000_000)
	svc.now = func() time.Time { return current }
	key := latencyProbeKey{SourceNodeID: 5, TargetIP: "203.0.113.9", TargetPort: 443, Protocol: "tcp"}
	seg := latencySegment{ID: "seg-stale", ForwardID: 1, Key: key}
	svc.catalogProvider = func(context.Context) (latencyCatalog, error) {
		return latencyCatalog{Segments: []latencySegment{seg}}, nil
	}
	started := make(chan struct{})
	release := make(chan struct{})
	svc.probe = func(context.Context, latencyProbeKey) latencyProbeOutcome {
		close(started)
		<-release
		return latencyProbeOutcome{Status: latencyStatusOK, LatencyMs: 99, HasLatency: true}
	}
	var validMu sync.Mutex
	valid := true
	svc.validate = func(context.Context, latencySegment) bool {
		validMu.Lock()
		defer validMu.Unlock()
		return valid
	}

	outCh := make(chan latencyProbeOutcome, 1)
	go func() {
		out, _, _ := svc.runProbe(context.Background(), key, latencyProbeOptions{
			AllowStore: func() bool {
				validMu.Lock()
				defer validMu.Unlock()
				return valid
			},
		})
		outCh <- out
	}()
	<-started
	validMu.Lock()
	valid = false
	validMu.Unlock()
	close(release)
	<-outCh
	if got := svc.segmentResult(seg, current, 180); got.Status != latencyStatusUntested || got.LatencyMs != nil {
		t.Fatalf("stale response overwrote new state: %+v", got)
	}
}

func TestLatencySchedulerPerNodeConcurrencyAndOverloadSkip(t *testing.T) {
	svc, _ := newLatencyTestService(t)
	current := time.UnixMilli(19_000_000)
	svc.now = func() time.Time { return current }
	segs := make([]latencySegment, 0, 3)
	keys := make([]latencyProbeKey, 0, 3)
	for i := 1; i <= 3; i++ {
		key := latencyProbeKey{SourceNodeID: 9, TargetIP: "192.0.2." + string(rune('0'+i)), TargetPort: 443, Protocol: "tcp"}
		keys = append(keys, key)
		segs = append(segs, latencySegment{ID: "seg-" + string(rune('0'+i)), ForwardID: int64(i), Key: key})
	}
	svc.catalogProvider = func(context.Context) (latencyCatalog, error) {
		return latencyCatalog{Segments: segs}, nil
	}
	releases := []chan struct{}{make(chan struct{}), make(chan struct{}), make(chan struct{})}
	var mu sync.Mutex
	started := 0
	svc.probe = func(_ context.Context, key latencyProbeKey) latencyProbeOutcome {
		mu.Lock()
		idx := started
		started++
		mu.Unlock()
		if idx < len(releases) {
			<-releases[idx]
		}
		return latencyProbeOutcome{Status: latencyStatusOK, LatencyMs: 5, HasLatency: true}
	}
	// Make all three due immediately.
	svc.mu.Lock()
	svc.scheduleInitialized = true
	svc.lastAutoEnabled = true
	svc.lastInterval = 180
	for _, key := range keys {
		svc.nextDue[key] = current
	}
	svc.mu.Unlock()

	// Force catalog load first without dispatching: tick's provider sync and
	// dispatch happen in one call, so prepopulate the catalog.
	svc.mu.Lock()
	svc.catalog = latencyCatalog{Segments: segs}
	svc.catalogLoaded = true
	svc.lastSync = current
	for _, key := range keys {
		svc.nextDue[key] = current
	}
	svc.mu.Unlock()
	svc.dispatchDue(context.Background(), current, 180)
	time.Sleep(50 * time.Millisecond)
	mu.Lock()
	inFlightProbes := started
	mu.Unlock()
	if inFlightProbes != latencyAutoPerNodeConcurrency {
		t.Fatalf("expected per-node cap %d, got %d in-flight", latencyAutoPerNodeConcurrency, inFlightProbes)
	}
	// Release one; next tick should dispatch the remaining due key.
	close(releases[0])
	waitLatencyIdlePartial(t, svc, 1)
	svc.dispatchDue(context.Background(), current.Add(time.Second), 180)
	time.Sleep(50 * time.Millisecond)
	mu.Lock()
	inFlightProbes = started
	mu.Unlock()
	if inFlightProbes != 3 {
		t.Fatalf("expected remaining due key dispatched after slot freed, got %d", inFlightProbes)
	}
	close(releases[1])
	close(releases[2])
	waitLatencyIdle(t, svc)
}

func waitLatencyIdlePartial(t *testing.T, svc *latencyService, maxActive int) {
	t.Helper()
	deadline := time.Now().Add(2 * time.Second)
	for {
		svc.mu.Lock()
		active := svc.autoInFlight
		svc.mu.Unlock()
		if active <= maxActive {
			return
		}
		if time.Now().After(deadline) {
			t.Fatalf("latency scheduler active=%d did not drop to %d", active, maxActive)
		}
		time.Sleep(2 * time.Millisecond)
	}
}

func TestLatencyProbeRetriesOnTimeoutAndFailed(t *testing.T) {
	timeout := latencyProbeOutcome{Status: latencyStatusTimeout, Message: "等待服务器响应超时"}
	failed := latencyProbeOutcome{Status: latencyStatusFailed, Message: "所有TCP连接尝试都失败"}
	ok := latencyProbeOutcome{Status: latencyStatusOK, LatencyMs: 9.5, HasLatency: true}
	busy := latencyProbeOutcome{Status: latencyStatusBusy, Message: "TCP探测队列已满，请稍后重试"}

	cases := []struct {
		name       string
		outcomes   []latencyProbeOutcome
		wantStatus string
		wantCalls  int
	}{
		{"timeout then ok", []latencyProbeOutcome{timeout, ok}, latencyStatusOK, 2},
		{"two timeouts", []latencyProbeOutcome{timeout, timeout}, latencyStatusTimeout, 2},
		{"failed then ok", []latencyProbeOutcome{failed, ok}, latencyStatusOK, 2},
		{"busy does not retry", []latencyProbeOutcome{busy}, latencyStatusBusy, 1},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			svc, _ := newLatencyTestService(t)
			current := time.UnixMilli(21_000_000)
			svc.now = func() time.Time { return current }
			key := latencyProbeKey{SourceNodeID: 2, TargetIP: "192.0.2.21", TargetPort: 443, Protocol: "tcp"}
			seg := latencySegment{ID: "seg-retry", ForwardID: 1, Key: key}

			calls := 0
			svc.probe = func(context.Context, latencyProbeKey) latencyProbeOutcome {
				idx := calls
				calls++
				if idx == 1 {
					svc.mu.Lock()
					_, storedEarly := svc.results[key]
					svc.mu.Unlock()
					if storedEarly {
						t.Errorf("first failed attempt was stored before retry finished")
					}
				}
				if idx < len(tc.outcomes) {
					return tc.outcomes[idx]
				}
				return tc.outcomes[len(tc.outcomes)-1]
			}
			allowStoreCalls := 0
			out, stored, err := svc.runProbe(context.Background(), key, latencyProbeOptions{
				AllowStore: func() bool {
					allowStoreCalls++
					return true
				},
			})
			if err != nil {
				t.Fatalf("runProbe: %v", err)
			}
			if calls != tc.wantCalls {
				t.Fatalf("probe calls = %d, want %d", calls, tc.wantCalls)
			}
			if out.Status != tc.wantStatus || !stored {
				t.Fatalf("outcome = %+v stored=%v, want %s stored", out, stored, tc.wantStatus)
			}
			if allowStoreCalls != 1 {
				t.Fatalf("AllowStore calls = %d, want 1", allowStoreCalls)
			}
			if got := svc.segmentResult(seg, current, 180); got.Status != tc.wantStatus {
				t.Fatalf("stored result status = %s, want %s", got.Status, tc.wantStatus)
			}
		})
	}
}

func TestLatencySchedulerGrayRetryOncePerCycle(t *testing.T) {
	for _, tc := range []struct {
		name   string
		result latencyStoredResult
	}{
		{
			"expired",
			latencyStoredResult{Status: latencyStatusOK, LatencyMs: 5, HasLatency: true, CheckedAt: time.UnixMilli(22_000_000).Add(-10 * time.Minute).UnixMilli(), Seq: 1},
		},
		{
			"busy",
			latencyStoredResult{Status: latencyStatusBusy, CheckedAt: time.UnixMilli(22_000_000).UnixMilli(), Seq: 1},
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			svc, _ := newLatencyTestService(t)
			current := time.UnixMilli(22_000_000)
			svc.now = func() time.Time { return current }
			key := latencyProbeKey{SourceNodeID: 4, TargetIP: "198.51.100.22", TargetPort: 443, Protocol: "tcp"}
			seg := latencySegment{ID: "seg-gray", ForwardID: 3, Key: key}
			svc.syncCatalog(latencyCatalog{Revision: "r-gray", Segments: []latencySegment{seg}}, current, 180)
			due := current.Add(100 * time.Second)
			svc.mu.Lock()
			svc.seq = 1
			svc.results[key] = tc.result
			svc.nextDue[key] = due
			svc.mu.Unlock()

			var probes int
			var mu sync.Mutex
			svc.probe = func(context.Context, latencyProbeKey) latencyProbeOutcome {
				mu.Lock()
				probes++
				mu.Unlock()
				return latencyProbeOutcome{Status: latencyStatusBusy, Message: "TCP探测队列已满，请稍后重试"}
			}

			svc.dispatchDue(context.Background(), current, 180)
			waitLatencyIdle(t, svc)
			mu.Lock()
			first := probes
			mu.Unlock()
			if first != 1 {
				t.Fatalf("expected one gray retry, got %d probes", first)
			}
			svc.mu.Lock()
			marked := svc.grayRetried[key]
			gotDue := svc.nextDue[key]
			svc.mu.Unlock()
			if !marked {
				t.Fatal("gray retry was not marked")
			}
			if !gotDue.Equal(due) {
				t.Fatalf("gray retry advanced nextDue from %v to %v", due, gotDue)
			}

			svc.dispatchDue(context.Background(), current.Add(time.Second), 180)
			waitLatencyIdle(t, svc)
			mu.Lock()
			second := probes
			mu.Unlock()
			if second != 1 {
				t.Fatalf("gray retry ran again in same cycle: %d probes", second)
			}
		})
	}
}

func TestLatencySchedulerGrayRetrySkipsBlockedAndColdStart(t *testing.T) {
	t.Run("blocked segments", func(t *testing.T) {
		for _, tc := range []struct {
			name   string
			mutate func(*latencySegment)
		}{
			{"paused", func(s *latencySegment) { s.Paused = true }},
			{"offline", func(s *latencySegment) { s.Offline = true }},
			{"unsupported", func(s *latencySegment) { s.Unsupported = true }},
		} {
			t.Run(tc.name, func(t *testing.T) {
				svc, _ := newLatencyTestService(t)
				current := time.UnixMilli(23_000_000)
				svc.now = func() time.Time { return current }
				key := latencyProbeKey{SourceNodeID: 5, TargetIP: "198.51.100.23", TargetPort: 443, Protocol: "tcp"}
				seg := latencySegment{ID: "seg-blocked-gray", ForwardID: 4, Key: key}
				tc.mutate(&seg)
				svc.syncCatalog(latencyCatalog{Revision: "r-block", Segments: []latencySegment{seg}}, current, 180)
				svc.mu.Lock()
				svc.seq = 1
				svc.results[key] = latencyStoredResult{Status: latencyStatusBusy, CheckedAt: current.UnixMilli(), Seq: 1}
				svc.nextDue[key] = current.Add(100 * time.Second)
				svc.mu.Unlock()
				var probes atomic.Int32
				svc.probe = func(context.Context, latencyProbeKey) latencyProbeOutcome {
					probes.Add(1)
					return latencyProbeOutcome{Status: latencyStatusOK, LatencyMs: 1, HasLatency: true}
				}
				svc.dispatchDue(context.Background(), current, 180)
				waitLatencyIdle(t, svc)
				if probes.Load() != 0 {
					t.Fatalf("blocked segment triggered gray retry: %d probes", probes.Load())
				}
			})
		}
	})

	t.Run("cold start", func(t *testing.T) {
		svc, _ := newLatencyTestService(t)
		current := time.UnixMilli(24_000_000)
		svc.now = func() time.Time { return current }
		key := latencyProbeKey{SourceNodeID: 6, TargetIP: "198.51.100.24", TargetPort: 443, Protocol: "tcp"}
		seg := latencySegment{ID: "seg-cold", ForwardID: 5, Key: key}
		svc.syncCatalog(latencyCatalog{Revision: "r-cold", Segments: []latencySegment{seg}}, current, 180)
		svc.mu.Lock()
		svc.nextDue[key] = current.Add(100 * time.Second)
		svc.mu.Unlock()
		var probes atomic.Int32
		svc.probe = func(context.Context, latencyProbeKey) latencyProbeOutcome {
			probes.Add(1)
			return latencyProbeOutcome{Status: latencyStatusOK, LatencyMs: 1, HasLatency: true}
		}
		svc.dispatchDue(context.Background(), current, 180)
		waitLatencyIdle(t, svc)
		if probes.Load() != 0 {
			t.Fatalf("cold start triggered immediate gray retry: %d probes", probes.Load())
		}
		svc.mu.Lock()
		svc.nextDue[key] = current
		svc.mu.Unlock()
		svc.dispatchDue(context.Background(), current, 180)
		waitLatencyIdle(t, svc)
		if probes.Load() != 1 {
			t.Fatalf("normal due probe expected once, got %d", probes.Load())
		}
	})
}

func TestLatencySchedulerGrayRetryRespectsConcurrency(t *testing.T) {
	svc, _ := newLatencyTestService(t)
	current := time.UnixMilli(25_000_000)
	svc.now = func() time.Time { return current }
	key := latencyProbeKey{SourceNodeID: 8, TargetIP: "198.51.100.25", TargetPort: 443, Protocol: "tcp"}
	seg := latencySegment{ID: "seg-gray-cap", ForwardID: 6, Key: key}
	svc.syncCatalog(latencyCatalog{Revision: "r-cap", Segments: []latencySegment{seg}}, current, 180)
	svc.mu.Lock()
	svc.seq = 1
	svc.results[key] = latencyStoredResult{Status: latencyStatusBusy, CheckedAt: current.UnixMilli(), Seq: 1}
	svc.nextDue[key] = current.Add(100 * time.Second)
	svc.autoInFlight = latencyAutoGlobalConcurrency
	svc.mu.Unlock()
	var probes atomic.Int32
	svc.probe = func(context.Context, latencyProbeKey) latencyProbeOutcome {
		probes.Add(1)
		return latencyProbeOutcome{Status: latencyStatusOK, LatencyMs: 2, HasLatency: true}
	}

	svc.dispatchDue(context.Background(), current, 180)
	if probes.Load() != 0 {
		t.Fatalf("gray retry ignored global concurrency cap: %d probes", probes.Load())
	}
	svc.mu.Lock()
	marked := svc.grayRetried[key]
	svc.autoInFlight = 0
	svc.mu.Unlock()
	if marked {
		t.Fatal("gray retry marked despite not being dispatched")
	}

	svc.dispatchDue(context.Background(), current.Add(time.Second), 180)
	waitLatencyIdle(t, svc)
	if probes.Load() != 1 {
		t.Fatalf("expected gray retry after slot freed, got %d probes", probes.Load())
	}
}
