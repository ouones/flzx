package network

import (
	"context"
	"errors"
	"testing"
)

func domainBaseInput() Input {
	in := baseInput()
	in.Nodes = map[int64]Node{
		1: {ID: 1, Name: "HK", Status: 1, ServerIP: "192.0.2.1", ServerIPv4: "192.0.2.1", CountryCode: "HK", CountrySource: "auto"},
		2: {ID: 2, Name: "JP", Status: 1, ServerIP: "198.51.100.8", ServerIPv4: "198.51.100.8", ServerIPv6: "2001:db8::8", CountryCode: "JP", CountrySource: "auto"},
		3: {ID: 3, Name: "US", Status: 1, ServerIP: "203.0.113.9", ServerIPv4: "203.0.113.9", CountryCode: "US", CountrySource: "auto"},
	}
	in.Forwards = []Forward{
		{ID: 1, UserID: 2, UserName: "alice", Name: "domain up", TunnelID: 10, TunnelName: "hk", RemoteAddr: "relay.example:22001", Status: 1},
		{ID: 2, UserID: 2, UserName: "alice", Name: "jp down", TunnelID: 11, TunnelName: "jp", RemoteAddr: "203.0.113.9:443", Status: 1},
		{ID: 3, UserID: 2, UserName: "alice", Name: "us down", TunnelID: 11, TunnelName: "jp", RemoteAddr: "203.0.113.9:443", Status: 1},
	}
	in.Ports = map[int64][]EntryPort{
		1: {{ForwardID: 1, NodeID: 1, Port: 31001}},
		2: {{ForwardID: 2, NodeID: 2, Port: 22001}},
		3: {{ForwardID: 3, NodeID: 3, Port: 22001}},
	}
	return in
}

func TestBuildSnapshotDomainPerIPGeoKeepsActualAddressLocation(t *testing.T) {
	in := domainBaseInput()
	in.Forwards = in.Forwards[:2]
	in.Ports = map[int64][]EntryPort{
		1: {{ForwardID: 1, NodeID: 1, Port: 31001}},
		2: {{ForwardID: 2, NodeID: 2, Port: 22001}},
	}
	in.Resolve = func(context.Context, string, int) ([]string, error) {
		return []string{"198.51.100.77"}, nil
	}
	in.ResolveLocation = func(host string, ownerNodeID int64) GeoLocation {
		if host == "198.51.100.77" {
			return GeoLocation{CountryCode: "US", CountrySource: "auto"}
		}
		return GeoLocation{CountryCode: "JP", CountrySource: "auto"}
	}
	s := BuildSnapshot(in)
	seg := filterSegmentsByForward(s.Segments, 1)[0]
	if seg.Target.CountryCode != "US" || seg.Target.CountrySource != "auto" {
		t.Fatalf("auto target location must follow actual IP instead of downstream entry auto location: %+v", seg.Target)
	}
}

func TestBuildSnapshotDomainSameEntryMultiAddressAndDualEntryAmbiguity(t *testing.T) {
	in := domainBaseInput()
	// JP expands IPv4 and IPv6; US also listens on 22001 for the dual-entry case.
	in.Resolve = func(context.Context, string, int) ([]string, error) {
		return []string{"198.51.100.8", "2001:db8::8"}, nil
	}
	s := BuildSnapshot(in)
	segs := filterSegmentsByForward(s.Segments, 1)
	if len(segs) != 2 {
		t.Fatalf("expected one segment per resolved IP, got %+v", segs)
	}
	if len(s.Links) != 2 {
		t.Fatalf("same entry multi-address must link every address to that entry, got %+v", s.Links)
	}
	for _, seg := range segs {
		if seg.Target.Host != "relay.example" || seg.Target.Raw != "relay.example:22001" || seg.Target.Kind != "domain" {
			t.Fatalf("original domain must be preserved: %+v", seg.Target)
		}
		if seg.ResolvedCount != 2 || seg.Target.Count != 1 || seg.Target.Index != 0 {
			t.Fatalf("DNS multi-address must stay distinct from configured multi-target branches: %+v", seg)
		}
		if seg.LinkState != LinkLinked {
			t.Fatalf("all addresses uniquely pointing to one entry must link: %+v", seg)
		}
	}
	if s.Links[0].EntryID != "f2-n2-p22001" || s.Links[1].EntryID != "f2-n2-p22001" {
		t.Fatalf("unexpected downstream entry: %+v", s.Links)
	}

	// Japan + US addresses point to two different entries: stop linking.
	in.Resolve = func(context.Context, string, int) ([]string, error) {
		return []string{"198.51.100.8", "203.0.113.9"}, nil
	}
	dual := BuildSnapshot(in)
	if len(dual.Links) != 0 {
		t.Fatalf("addresses pointing to different entries must be ambiguous: %+v", dual.Links)
	}
	for _, seg := range filterSegmentsByForward(dual.Segments, 1) {
		if seg.LinkState != LinkAmbiguous {
			t.Fatalf("expected ambiguous dual-entry resolution, got %+v", seg)
		}
	}
	if dual.Revision == s.Revision {
		t.Fatalf("resolution change must change revision")
	}

	// One matching, one external: partial match must stay ambiguous.
	in.Resolve = func(context.Context, string, int) ([]string, error) {
		return []string{"198.51.100.8", "203.0.113.200"}, nil
	}
	partial := BuildSnapshot(in)
	if len(partial.Links) != 0 {
		t.Fatalf("partial domain match must not link: %+v", partial.Links)
	}
	for _, seg := range filterSegmentsByForward(partial.Segments, 1) {
		if seg.LinkState != LinkAmbiguous {
			t.Fatalf("expected ambiguous partial resolution, got %+v", seg)
		}
	}
	if len(filterSegmentsByForward(partial.Segments, 1)) != 2 {
		t.Fatalf("partial resolution must keep each actual IP segment visible")
	}

	// Resolve to US only: old JP relation disappears, new US link appears.
	in.Resolve = func(context.Context, string, int) ([]string, error) {
		return []string{"203.0.113.9"}, nil
	}
	switched := BuildSnapshot(in)
	if len(switched.Links) != 1 || switched.Links[0].EntryID != "f3-n3-p22001" {
		t.Fatalf("resolution switch must revoke old relation and link new entry: %+v", switched.Links)
	}

	// Timeout: keep rule as unresolved and revoke the relation; recovery restores it.
	in.Resolve = func(context.Context, string, int) ([]string, error) {
		return nil, context.DeadlineExceeded
	}
	timeout := BuildSnapshot(in)
	failed := filterSegmentsByForward(timeout.Segments, 1)
	if len(failed) != 1 || failed[0].LinkState != LinkUnresolved || len(timeout.Links) != 0 {
		t.Fatalf("timeout must revoke old link and keep unresolved domain segment: %+v links=%+v", failed, timeout.Links)
	}
	if failed[0].ID != "f1-n1-p31001-t0-host:relay.example:22001" || failed[0].Target.Host != "relay.example" {
		t.Fatalf("unresolved domain must preserve original host: %+v", failed[0])
	}
	in.Resolve = func(context.Context, string, int) ([]string, error) {
		return []string{"203.0.113.9"}, nil
	}
	recovered := BuildSnapshot(in)
	if len(recovered.Links) != 1 || recovered.Links[0].EntryID != "f3-n3-p22001" {
		t.Fatalf("recovery must relink: %+v", recovered.Links)
	}
	if recovered.Revision == timeout.Revision {
		t.Fatalf("timeout/recovery must change revision")
	}
}

func TestBuildSnapshotDomainConfiguredMultiTargetBranches(t *testing.T) {
	in := domainBaseInput()
	in.Forwards[0].RemoteAddr = "relay.example:22001,203.0.113.9:443"
	in.Resolve = func(context.Context, string, int) ([]string, error) {
		return []string{"198.51.100.8", "203.0.113.9"}, nil
	}
	s := BuildSnapshot(in)
	segs := filterSegmentsByForward(s.Segments, 1)
	var domainSegs, literalSegs []Segment
	for _, seg := range segs {
		if seg.Target.Kind == "domain" {
			domainSegs = append(domainSegs, seg)
		} else {
			literalSegs = append(literalSegs, seg)
		}
	}
	if len(domainSegs) != 2 || len(literalSegs) != 1 {
		t.Fatalf("expected two DNS IP segments and one configured literal target, got domain=%d literal=%d", len(domainSegs), len(literalSegs))
	}
	for _, seg := range domainSegs {
		if seg.Target.Index != 0 || seg.Target.Count != 2 || seg.ResolvedCount != 2 {
			t.Fatalf("domain branch metadata mismatch: %+v", seg.Target)
		}
	}
	if literalSegs[0].Target.Index != 1 || literalSegs[0].Target.Count != 2 {
		t.Fatalf("configured second target metadata mismatch: %+v", literalSegs[0].Target)
	}
	if in.Forwards[0].RemoteAddr != "relay.example:22001,203.0.113.9:443" {
		t.Fatalf("snapshot build must not rewrite original rule target")
	}
}

func TestBuildSnapshotUsesOwnerAwareResolver(t *testing.T) {
	in := domainBaseInput()
	in.ActorID = 1
	in.ActorRole = 0
	// Admin owns rule 1; alice owns rule 2/3. Same hostname must resolve with
	// the owner's own validation snapshot, not the viewer's role.
	in.Forwards[0].UserID = 1
	in.Forwards[0].UserName = "admin"
	var calls []string
	in.Resolve = func(context.Context, string, int) ([]string, error) {
		calls = append(calls, "default")
		return []string{"203.0.113.9"}, nil
	}
	in.ResolveFor = func(_ context.Context, forwardID, ownerUserID int64, host string, port int) ([]string, error) {
		calls = append(calls, host)
		if forwardID == 1 && ownerUserID == 1 {
			return []string{"10.0.0.1"}, nil
		}
		return nil, errors.New("normal owner denied internal answer")
	}
	s := BuildSnapshot(in)
	for _, seg := range filterSegmentsByForward(s.Segments, 1) {
		if seg.Target.IP != "10.0.0.1" {
			t.Fatalf("admin-owned rule must use admin resolution: %+v", seg.Target)
		}
	}
	if len(calls) != 1 || calls[0] != "relay.example" {
		t.Fatalf("BuildSnapshot must call owner-aware resolver, calls=%v", calls)
	}
}

func TestBuildSnapshotDomainHiddenEntryNotLinkedAndOwnerResolverNormalUser(t *testing.T) {
	in := domainBaseInput()
	in.ActorID = 2
	in.ActorRole = 1
	// Only alice's rule 1 is visible; admin rule 4 is hidden on node 3.
	in.Forwards = []Forward{
		{ID: 1, UserID: 2, Name: "alice domain", TunnelID: 10, TunnelName: "hk", RemoteAddr: "relay.example:22001", Status: 1},
		{ID: 4, UserID: 1, Name: "hidden admin", TunnelID: 11, TunnelName: "jp", RemoteAddr: "203.0.113.9:443", Status: 1},
	}
	in.Ports = map[int64][]EntryPort{
		1: {{ForwardID: 1, NodeID: 1, Port: 31001}},
		4: {{ForwardID: 4, NodeID: 3, Port: 22001}},
	}
	in.Resolve = func(context.Context, string, int) ([]string, error) {
		return []string{"203.0.113.9"}, nil
	}
	s := BuildSnapshot(in)
	if s.Scope != ScopeVisible {
		t.Fatalf("expected visible scope, got %q", s.Scope)
	}
	seg := filterSegmentsByForward(s.Segments, 1)[0]
	if len(s.Links) != 0 || seg.LinkState == LinkLinked {
		t.Fatalf("domain pointing to hidden entry must not link or leak hidden rule: %+v links=%+v", seg, s.Links)
	}
	if seg.Target.NodeID != nil {
		t.Fatalf("hidden node must not be attached to visible target: %+v", seg.Target)
	}
	for _, node := range s.Nodes {
		if node.ID != 1 {
			t.Fatalf("hidden node leaked: %+v", s.Nodes)
		}
	}
}
