package handler

import (
	"context"
	"fmt"
	"os"
	"testing"
	"time"
)

func TestLatencySchedulerCoverageLoad(t *testing.T) {
	if os.Getenv("FLZX_RUN_LOAD") != "1" {
		t.Skip("set FLZX_RUN_LOAD=1 to run the acceptance load measurement")
	}
	for _, n := range []int{100, 1000, 10000} {
		for _, concentrated := range []bool{true, false} {
			mode := "dispersed"
			if concentrated {
				mode = "concentrated"
			}
			svc, _ := newLatencyTestService(t)
			base := time.UnixMilli(50_000_000)
			current := base
			svc.now = func() time.Time { return current }
			svc.validate = func(context.Context, latencySegment) bool { return true }
			segments := make([]latencySegment, 0, n)
			for i := 0; i < n; i++ {
				src := 0
				dst := i % 80
				if !concentrated {
					src = i % 80
					dst = (i / 80) % 80
				}
				segments = append(segments, latencySegment{
					ID:        fmt.Sprintf("seg-%d", i),
					ForwardID: int64(i + 1),
					Key: latencyProbeKey{
						SourceNodeID: int64(src + 1),
						TargetIP:     fmt.Sprintf("198.51.%d.%d", 100+dst/250, 10+dst%250),
						TargetPort:   443,
						Protocol:     "tcp",
					},
				})
			}
			catalog := latencyCatalog{Revision: "load", Segments: segments}
			svc.catalogProvider = func(context.Context) (latencyCatalog, error) { return catalog, nil }
			svc.probe = func(context.Context, latencyProbeKey) latencyProbeOutcome {
				return latencyProbeOutcome{Status: latencyStatusOK, LatencyMs: 10, HasLatency: true}
			}
			for step := 0; step < 180; step++ {
				svc.tick(context.Background(), current)
				waitLatencyIdle(t, svc)
				current = current.Add(time.Second)
			}
			covered := 0
			for _, seg := range segments {
				if svc.segmentResult(seg, current, 180).Status == latencyStatusOK {
					covered++
				}
			}
			fmt.Printf("LOAD latency n=%d mode=%s covered=%d/%d (%.2f%%)\n", n, mode, covered, n, 100*float64(covered)/float64(n))
		}
	}
}
