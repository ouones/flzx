package handler

import (
	"net"
	"testing"
)

func TestForwardTargetLabelDomainResolutionBranches(t *testing.T) {
	f := newNetworkDomainFixture(t)
	forwardID := f.addForward(2, "alice_domain", "domain rule", f.tunnelHK, "example.com:443,example.com:8443", f.nodeHK, 31001)
	answer := &controlledLookup{}
	answer.set([]net.IP{net.ParseIP("198.51.100.40"), net.ParseIP("198.51.100.41")}, nil)
	f.setLookup(answer.lookup)

	res := postJSON(t, f.router, f.userToken, "/api/v1/forward/target-label/set", map[string]any{
		"forwardId": forwardID,
		"target":    "EXAMPLE.com:443",
		"ixEntry":   true,
	})
	if res.Code != 0 {
		t.Fatalf("mark domain target: code %d (%s)", res.Code, res.Msg)
	}
	data, _ := res.Data.(map[string]interface{})
	if data["host"] != "example.com" || data["port"] != float64(443) || data["target"] != "example.com:443" {
		t.Fatalf("domain target should be stored by normalized configured host+port: %v", data)
	}

	snap, err := f.h.buildNetworkSnapshot(2, 1, nil)
	if err != nil {
		t.Fatalf("snapshot: %v", err)
	}
	segs := f.segment(snap, forwardID)
	if len(segs) != 4 {
		t.Fatalf("expected 4 resolved branch segments, got %d: %+v", len(segs), segs)
	}
	markedByIndex := map[int]int{}
	for _, seg := range segs {
		if seg.Target.Host != "example.com" || seg.Target.Kind != "domain" {
			t.Fatalf("target should keep configured domain metadata: %+v", seg.Target)
		}
		if seg.Target.IXEntry {
			markedByIndex[seg.Target.Index]++
		}
	}
	if markedByIndex[0] != 2 || markedByIndex[1] != 0 {
		t.Fatalf("label must show on every resolved branch of the configured domain+port only: %+v", markedByIndex)
	}

	// Changing the configured port/domain does not carry the label to another target.
	if err := f.h.repo.UpdateForward(forwardID, "domain rule", f.tunnelHK, "example.com:8444,example.com:8443", "round", 2, 0, 0, 0); err != nil {
		t.Fatalf("replace port: %v", err)
	}
	snap, err = f.h.buildNetworkSnapshot(2, 1, nil)
	if err != nil {
		t.Fatalf("snapshot after replace: %v", err)
	}
	for _, seg := range f.segment(snap, forwardID) {
		if seg.Target.IXEntry {
			t.Fatalf("replaced domain port must not inherit label: %+v", seg.Target)
		}
	}

	// Re-add the original domain port and mark again, then unmark clears all branches.
	if err := f.h.repo.UpdateForward(forwardID, "domain rule", f.tunnelHK, "example.com:443,example.com:8443", "round", 3, 0, 0, 0); err != nil {
		t.Fatalf("restore domain: %v", err)
	}
	if res := postJSON(t, f.router, f.userToken, "/api/v1/forward/target-label/set", map[string]any{
		"forwardId": forwardID, "target": "example.com:443", "ixEntry": true,
	}); res.Code != 0 {
		t.Fatalf("re-mark domain: %+v", res)
	}
	if res := postJSON(t, f.router, f.userToken, "/api/v1/forward/target-label/set", map[string]any{
		"forwardId": forwardID, "target": "Example.Com:443", "ixEntry": false,
	}); res.Code != 0 {
		t.Fatalf("unmark domain: %+v", res)
	}
	snap, err = f.h.buildNetworkSnapshot(2, 1, nil)
	if err != nil {
		t.Fatalf("snapshot after unmark: %v", err)
	}
	for _, seg := range f.segment(snap, forwardID) {
		if seg.Target.IXEntry {
			t.Fatalf("unmark should clear every resolved branch: %+v", seg.Target)
		}
	}
}
