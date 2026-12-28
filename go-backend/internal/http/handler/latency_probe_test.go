package handler

import (
	"context"
	"encoding/json"
	"testing"

	"go-backend/internal/ws"
)

func TestLatencyProbeUsesSingleAttemptWhileFullDiagnosisKeepsFour(t *testing.T) {
	var counts []int
	var timeouts []int
	a := newCleanupAgentWithReply(t, func(command cleanupAgentCommand) ws.CommandResult {
		if command.Type != "TcpPing" {
			return ws.CommandResult{Success: true}
		}
		var req struct {
			IP      string `json:"ip"`
			Port    int    `json:"port"`
			Count   int    `json:"count"`
			Timeout int    `json:"timeout"`
		}
		if err := json.Unmarshal(command.Data, &req); err != nil {
			t.Errorf("decode TcpPing data: %v", err)
		}
		counts = append(counts, req.Count)
		timeouts = append(timeouts, req.Timeout)
		return ws.CommandResult{
			Success: true,
			Data: map[string]interface{}{
				"success": true, "averageTime": 7.5, "packetLoss": 0,
			},
		}
	})

	key := latencyProbeKey{SourceNodeID: 1, TargetIP: "203.0.113.5", TargetPort: 443, Protocol: "tcp"}
	outcome := a.h.probeLatencyTCP(context.Background(), key)
	if outcome.Status != latencyStatusOK || !outcome.HasLatency || outcome.LatencyMs != 7.5 {
		t.Fatalf("unexpected quick probe outcome: %+v", outcome)
	}
	if len(counts) != 1 || counts[0] != 1 {
		t.Fatalf("quick refresh must send count=1, got %v", counts)
	}
	if len(timeouts) != 1 || timeouts[0] != latencyProbeDialTimeoutMS {
		t.Fatalf("quick refresh timeout budget: got %v", timeouts)
	}

	data, err := a.h.tcpPingViaNode(context.Background(), 1, "203.0.113.5", 443, diagnosisExecOptions{})
	if err != nil || !asBool(data["success"], false) {
		t.Fatalf("full diagnosis ping failed: data=%v err=%v", data, err)
	}
	if len(counts) != 2 || counts[1] != 4 {
		t.Fatalf("full diagnosis must keep count=4, got %v", counts)
	}
}

func TestLatencyProbeOldAgentAggregateErrorIsFailureNotTimeout(t *testing.T) {
	reply := func(command cleanupAgentCommand) ws.CommandResult {
		if command.Type != "TcpPing" {
			return ws.CommandResult{Success: true}
		}
		return ws.CommandResult{
			Success: true,
			Data: map[string]interface{}{
				"success": false, "errorMessage": "所有TCP连接尝试都失败", "packetLoss": 100,
			},
		}
	}
	a := newCleanupAgentWithReply(t, reply)
	key := latencyProbeKey{SourceNodeID: 1, TargetIP: "203.0.113.5", TargetPort: 443, Protocol: "tcp"}
	outcome := a.h.probeLatencyTCP(context.Background(), key)
	if outcome.Status != latencyStatusFailed || outcome.LatencyMs != 0 {
		t.Fatalf("aggregate old-agent error must map to failed without inferring timeout: %+v", outcome)
	}
	if outcome.Message != "所有TCP连接尝试都失败" {
		t.Fatalf("preserved aggregate message expected, got %q", outcome.Message)
	}
}

func TestLatencyProbeAgentCommandErrorsMapToTimeoutBusyAndOffline(t *testing.T) {
	cases := []struct {
		name    string
		message string
		status  string
	}{
		{"timeout", "TCP探测执行超时（含排队等待）", latencyStatusTimeout},
		{"busy", "TCP探测队列已满，请稍后重试", latencyStatusBusy},
		{"offline", "服务器不在线", latencyStatusOffline},
		{"failed", "所有TCP连接尝试都失败", latencyStatusFailed},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			a := newCleanupAgentWithReply(t, func(command cleanupAgentCommand) ws.CommandResult {
				if command.Type != "TcpPing" {
					return ws.CommandResult{Success: true}
				}
				return ws.CommandResult{Success: false, Message: tc.message}
			})
			key := latencyProbeKey{SourceNodeID: 1, TargetIP: "203.0.113.5", TargetPort: 443, Protocol: "tcp"}
			outcome := a.h.probeLatencyTCP(context.Background(), key)
			if outcome.Status != tc.status {
				t.Fatalf("got status %q, want %q (msg=%q)", outcome.Status, tc.status, outcome.Message)
			}
		})
	}
}

func TestLatencyProbeMissingDataFails(t *testing.T) {
	a := newCleanupAgentWithReply(t, func(command cleanupAgentCommand) ws.CommandResult {
		if command.Type != "TcpPing" {
			return ws.CommandResult{Success: true}
		}
		return ws.CommandResult{Success: true}
	})
	key := latencyProbeKey{SourceNodeID: 1, TargetIP: "203.0.113.5", TargetPort: 443, Protocol: "tcp"}
	outcome := a.h.probeLatencyTCP(context.Background(), key)
	if outcome.Status != latencyStatusFailed {
		t.Fatalf("expected failed when agent returns no data, got %+v", outcome)
	}
}
