package handler

import (
	"testing"
)

func TestForwardTargetLabelRejectsDomainTargetsAndSupportsIPv6(t *testing.T) {
	f := newNetworkDomainFixture(t)
	forwardID := f.addForward(2, "alice_domain", "mixed targets", f.tunnelHK, "198.51.100.40:443,[2001:DB8::1]:8443", f.nodeHK, 31001)

	res := postJSON(t, f.router, f.userToken, "/api/v1/forward/target-label/set", map[string]any{
		"forwardId": forwardID,
		"target":    "EXAMPLE.com:443",
		"ixEntry":   true,
	})
	if res.Code == 0 {
		t.Fatal("domain target label must be rejected")
	}

	res = postJSON(t, f.router, f.userToken, "/api/v1/forward/target-label/set", map[string]any{
		"forwardId": forwardID,
		"target":    "[2001:db8::1]:8443",
		"ixEntry":   true,
	})
	if res.Code != 0 {
		t.Fatalf("mark IPv6 target: code %d (%s)", res.Code, res.Msg)
	}
	data, _ := res.Data.(map[string]interface{})
	if data["host"] != "2001:db8::1" || data["port"] != float64(8443) || data["target"] != "[2001:db8::1]:8443" {
		t.Fatalf("IPv6 target should be normalized: %v", data)
	}

	snap, err := f.h.buildNetworkSnapshot(2, 1, nil)
	if err != nil {
		t.Fatalf("snapshot: %v", err)
	}
	segs := f.segment(snap, forwardID)
	if len(segs) != 2 {
		t.Fatalf("expected two target segments, got %d: %+v", len(segs), segs)
	}
	for _, seg := range segs {
		if seg.Target.Index == 1 && !seg.Target.IXEntry {
			t.Fatalf("IPv6 target label missing: %+v", seg.Target)
		}
		if seg.Target.Index == 0 && seg.Target.IXEntry {
			t.Fatalf("unrelated target inherited label: %+v", seg.Target)
		}
	}

	// Reordering keeps labels bound to canonical host+port.
	if err := f.h.repo.UpdateForward(forwardID, "mixed targets", f.tunnelHK, "[2001:db8::1]:8443,198.51.100.40:443", "round", 2, 0, 0, 0); err != nil {
		t.Fatalf("reorder: %v", err)
	}
	snap, err = f.h.buildNetworkSnapshot(2, 1, nil)
	if err != nil {
		t.Fatalf("snapshot after reorder: %v", err)
	}
	for _, seg := range f.segment(snap, forwardID) {
		if (seg.Target.Index == 0) != seg.Target.IXEntry {
			t.Fatalf("reordered label mismatch: %+v", seg.Target)
		}
	}

	if res := postJSON(t, f.router, f.userToken, "/api/v1/forward/target-label/set", map[string]any{
		"forwardId": forwardID, "target": "[2001:db8::1]:8443", "ixEntry": false,
	}); res.Code != 0 {
		t.Fatalf("unmark IPv6: %+v", res)
	}
	snap, err = f.h.buildNetworkSnapshot(2, 1, nil)
	if err != nil {
		t.Fatalf("snapshot after unmark: %v", err)
	}
	for _, seg := range f.segment(snap, forwardID) {
		if seg.Target.IXEntry {
			t.Fatalf("unmark should clear label: %+v", seg.Target)
		}
	}
}
