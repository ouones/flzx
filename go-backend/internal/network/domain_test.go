package network

import (
	"context"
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
		{ID: 1, UserID: 2, UserName: "alice", Name: "up", TunnelID: 10, TunnelName: "hk", RemoteAddr: "198.51.100.77:22001", Status: 1},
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

func TestBuildSnapshotPerIPGeoKeepsActualAddressLocation(t *testing.T) {
	in := domainBaseInput()
	in.Forwards = in.Forwards[:2]
	in.Ports = map[int64][]EntryPort{
		1: {{ForwardID: 1, NodeID: 1, Port: 31001}},
		2: {{ForwardID: 2, NodeID: 2, Port: 22001}},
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

func TestBuildSnapshotIPMultiTargetBranchesPreserveOrder(t *testing.T) {
	in := domainBaseInput()
	in.Forwards[0].RemoteAddr = "198.51.100.8:22001,203.0.113.9:443"
	s := BuildSnapshot(in)
	segs := filterSegmentsByForward(s.Segments, 1)
	if len(segs) != 2 {
		t.Fatalf("expected one segment per configured target, got %+v", segs)
	}
	if segs[0].Target.Index != 0 || segs[0].Target.Count != 2 || segs[0].Target.Host != "198.51.100.8" || segs[0].Target.Port != 22001 || segs[0].Target.Kind != "ip" {
		t.Fatalf("first target mismatch: %+v", segs[0].Target)
	}
	if segs[1].Target.Index != 1 || segs[1].Target.Count != 2 || segs[1].Target.Host != "203.0.113.9" || segs[1].Target.Port != 443 {
		t.Fatalf("second target mismatch: %+v", segs[1].Target)
	}
	if !segs[0].Target.Managed || !segs[1].Target.Managed {
		t.Fatalf("managed servers must be recognized by IP: %+v %+v", segs[0].Target, segs[1].Target)
	}
	if in.Forwards[0].RemoteAddr != "198.51.100.8:22001,203.0.113.9:443" {
		t.Fatalf("snapshot build must not rewrite original rule target")
	}
}

func TestBuildSnapshotLegacyDomainTargetsAreNeverResolved(t *testing.T) {
	in := domainBaseInput()
	in.Forwards[0].RemoteAddr = "relay.example:22001"
	called := false
	in.Resolve = func(context.Context, string, int) ([]string, error) {
		called = true
		return []string{"198.51.100.8"}, nil
	}
	in.ResolveFor = func(context.Context, int64, int64, string, int) ([]string, error) {
		called = true
		return []string{"198.51.100.8"}, nil
	}
	s := BuildSnapshot(in)
	if called {
		t.Fatal("snapshot must not resolve forwarding targets")
	}
	segs := filterSegmentsByForward(s.Segments, 1)
	if len(segs) != 1 || segs[0].LinkState != LinkUnresolved || segs[0].Target.Host != "relay.example:22001" || segs[0].Target.Port != 0 {
		t.Fatalf("invalid legacy target must stay visible unresolved without resolution: %+v", segs)
	}
	if len(s.Links) != 0 {
		t.Fatalf("invalid target must not link: %+v", s.Links)
	}
}

func TestBuildSnapshotIPv6TargetMatchesDownstreamEntry(t *testing.T) {
	in := domainBaseInput()
	in.Forwards[0].RemoteAddr = "[2001:DB8::8]:22001"
	in.Ports[2] = []EntryPort{{ForwardID: 2, NodeID: 2, Port: 22001}}
	in.Forwards[1].RemoteAddr = "203.0.113.9:443"
	s := BuildSnapshot(in)
	seg := filterSegmentsByForward(s.Segments, 1)[0]
	if seg.Target.Host != "2001:db8::8" || seg.Target.Raw != "[2001:db8::8]:22001" || seg.Target.Kind != "ip" {
		t.Fatalf("IPv6 target must be canonicalized: %+v", seg.Target)
	}
	if seg.LinkState != LinkLinked || len(s.Links) != 1 {
		t.Fatalf("canonical IPv6 target must link matching entry: seg=%+v links=%+v", seg, s.Links)
	}
}

func TestBuildSnapshotVisibleScopeDoesNotLeakHiddenEntry(t *testing.T) {
	in := domainBaseInput()
	in.ActorID = 2
	in.ActorRole = 1
	// Only alice's rule 1 is visible; admin rule 4 is hidden on node 3.
	in.Forwards = []Forward{
		{ID: 1, UserID: 2, Name: "alice up", TunnelID: 10, TunnelName: "hk", RemoteAddr: "203.0.113.9:22001", Status: 1},
		{ID: 4, UserID: 1, Name: "hidden admin", TunnelID: 11, TunnelName: "jp", RemoteAddr: "203.0.113.9:443", Status: 1},
	}
	in.Ports = map[int64][]EntryPort{
		1: {{ForwardID: 1, NodeID: 1, Port: 31001}},
		4: {{ForwardID: 4, NodeID: 3, Port: 22001}},
	}
	s := BuildSnapshot(in)
	if s.Scope != ScopeVisible {
		t.Fatalf("expected visible scope, got %q", s.Scope)
	}
	seg := filterSegmentsByForward(s.Segments, 1)[0]
	if len(s.Links) != 0 || seg.LinkState == LinkLinked {
		t.Fatalf("visible target pointing to hidden entry must not link or leak hidden rule: %+v links=%+v", seg, s.Links)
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
