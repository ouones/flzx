package network

import (
	"context"
	"testing"
)

func strPtr(v string) *string { return &v }

func baseInput() Input {
	return Input{
		ActorID:   1,
		ActorRole: 0,
		Now:       1700000000000,
		Tunnels: map[int64]Tunnel{
			10: {ID: 10, Name: "hk", Status: 1},
			11: {ID: 11, Name: "jp", Status: 1},
		},
		Nodes: map[int64]Node{
			1: {ID: 1, Name: "HK-01", Status: 1, ServerIP: "192.0.2.1", ServerIPv4: "192.0.2.1"},
			2: {ID: 2, Name: "HK-02", Status: 1, ServerIP: "192.0.2.2", ServerIPv4: "192.0.2.2"},
			3: {ID: 3, Name: "JP-01", Status: 1, ServerIP: "198.51.100.8", ServerIPv4: "198.51.100.8"},
			4: {ID: 4, Name: "US-01", Status: 1, ServerIP: "203.0.113.9", ServerIPv4: "203.0.113.9"},
		},
		Forwards: []Forward{
			{ID: 101, UserID: 1, UserName: "admin", Name: "HK A -> JP", TunnelID: 10, TunnelName: "hk", RemoteAddr: "198.51.100.8:22001", Strategy: "round", Status: 1},
			{ID: 102, UserID: 1, UserName: "admin", Name: "HK B -> JP", TunnelID: 10, TunnelName: "hk", RemoteAddr: "198.51.100.8:22001", Strategy: "round", Status: 1},
			{ID: 103, UserID: 1, UserName: "admin", Name: "JP -> US", TunnelID: 11, TunnelName: "jp", RemoteAddr: "203.0.113.9:443", Strategy: "round", Status: 1},
		},
		Ports: map[int64][]EntryPort{
			101: {{ForwardID: 101, NodeID: 1, Port: 31001}},
			102: {{ForwardID: 102, NodeID: 2, Port: 31002}},
			103: {{ForwardID: 103, NodeID: 3, Port: 22001}},
		},
		Resolve: func(context.Context, string, int) ([]string, error) { return nil, nil },
	}
}

func findSegment(s Snapshot, id string) *Segment {
	for i := range s.Segments {
		if s.Segments[i].ID == id {
			return &s.Segments[i]
		}
	}
	return nil
}

func TestBuildSnapshotMergesTwoEntriesIntoOneSharedDownstream(t *testing.T) {
	s := BuildSnapshot(baseInput())

	if len(s.Segments) != 3 {
		t.Fatalf("expected 3 segments, got %d: %+v", len(s.Segments), s.Segments)
	}
	if len(s.Links) != 2 {
		t.Fatalf("expected 2 links into shared downstream, got %+v", s.Links)
	}
	entry103 := "f103-n3-p22001"
	for _, link := range s.Links {
		if link.EntryID != entry103 || link.ForwardID != 103 {
			t.Fatalf("expected links into shared downstream %s, got %+v", entry103, link)
		}
	}
	// The three independent rules are preserved, and the shared downstream segment is unique.
	ruleIDs := map[int64]bool{}
	for _, seg := range s.Segments {
		ruleIDs[seg.ForwardID] = true
		if seg.ForwardID == 103 {
			if seg.LinkState != "terminal" {
				t.Fatalf("expected external landing terminal, got %s state=%s", seg.ID, seg.LinkState)
			}
		} else if seg.LinkState != "linked" {
			t.Fatalf("expected upstream segments linked, got %s state=%s", seg.ID, seg.LinkState)
		}
		if len(seg.Protocols) == 0 || !seg.TCPSupported {
			t.Fatalf("expected default TCP+UDP protocol facts, got %+v", seg)
		}
	}
	if len(ruleIDs) != 3 {
		t.Fatalf("expected 3 distinct rules, got %v", ruleIDs)
	}
	if seg := findSegment(s, "f101-n1-p31001-t0-ip:198.51.100.8:22001"); seg == nil {
		t.Fatalf("expected entry+target based segment id, got %+v", s.Segments)
	}
}

func TestBuildSnapshotRevisionChangesWithConfigButNotGeneratedAt(t *testing.T) {
	a := baseInput()
	s1 := BuildSnapshot(a)
	b := baseInput()
	b.Now = a.Now + 5000
	s2 := BuildSnapshot(b)
	if s1.Revision == "" || s1.Revision != s2.Revision {
		t.Fatalf("revision must ignore generatedAt: %q vs %q", s1.Revision, s2.Revision)
	}
	c := baseInput()
	c.Forwards[0].RemoteAddr = "198.51.100.8:22002"
	s3 := BuildSnapshot(c)
	if s3.Revision == s1.Revision {
		t.Fatalf("revision must change after target change")
	}
	if len(s3.Links) != 1 || s3.Links[0].UpstreamSegmentID != "f102-n2-p31002-t0-ip:198.51.100.8:22001" {
		t.Fatalf("old relation must disappear after target port change, got %+v", s3.Links)
	}
	d := baseInput()
	d.Ports[103] = []EntryPort{{ForwardID: 103, NodeID: 3, Port: 22002}}
	s4 := BuildSnapshot(d)
	if len(s4.Links) != 0 {
		t.Fatalf("old relation must disappear after entry port change, got %+v", s4.Links)
	}
}

func TestBuildSnapshotSeparatesSameRuleDifferentEntryPortsAndOnlyMatchesSecond(t *testing.T) {
	in := baseInput()
	in.Forwards = []Forward{
		{ID: 101, UserID: 1, Name: "upstream", TunnelID: 10, TunnelName: "hk", RemoteAddr: "203.0.113.9:31002", Strategy: "round", Status: 1},
		{ID: 102, UserID: 1, Name: "downstream", TunnelID: 11, TunnelName: "jp", RemoteAddr: "203.0.113.9:443", Strategy: "round", Status: 1},
	}
	in.Ports = map[int64][]EntryPort{
		101: {{ForwardID: 101, NodeID: 1, Port: 31000}},
		102: {
			{ForwardID: 102, NodeID: 3, Port: 31001},
			{ForwardID: 102, NodeID: 4, Port: 31002},
		},
	}
	s := BuildSnapshot(in)
	if len(s.Links) != 1 {
		t.Fatalf("expected only the 31002 entry to match, got %+v", s.Links)
	}
	if s.Links[0].EntryID != "f102-n4-p31002" {
		t.Fatalf("matched wrong entry: %+v", s.Links[0])
	}
	// Two entry segments of one rule are preserved independently.
	if got := len(filterSegmentsByForward(s.Segments, 102)); got != 2 {
		t.Fatalf("expected 2 segments for the multi-entry rule, got %d", got)
	}
}

func filterSegmentsByForward(segments []Segment, forwardID int64) []Segment {
	out := make([]Segment, 0)
	for _, seg := range segments {
		if seg.ForwardID == forwardID {
			out = append(out, seg)
		}
	}
	return out
}

var _ = strPtr

func TestBuildSnapshotWildcardExpansionIPv6AndMappedAddresses(t *testing.T) {
	in := baseInput()
	in.Nodes = map[int64]Node{
		1: {ID: 1, Name: "dual", Status: 1, ServerIP: "192.0.2.1", ServerIPv4: "192.0.2.1", ServerIPv6: "2001:db8::1", ExtraIPs: "192.0.2.9, ::ffff:192.0.2.10"},
		2: {ID: 2, Name: "v6", Status: 1, ServerIP: "2001:db8::2", ServerIPv6: "2001:db8::2"},
	}
	in.Forwards = []Forward{
		{ID: 1, UserID: 1, Name: "up", TunnelID: 10, TunnelName: "hk", RemoteAddr: "[2001:db8::2]:8443", Status: 1},
		{ID: 2, UserID: 1, Name: "down", TunnelID: 11, TunnelName: "jp", RemoteAddr: "203.0.113.9:443", Status: 1},
	}
	in.Ports = map[int64][]EntryPort{
		1: {{ForwardID: 1, NodeID: 1, Port: 8444}},
		2: {{ForwardID: 2, NodeID: 2, Port: 8443}},
	}
	s := BuildSnapshot(in)
	seg := findSegment(s, "f1-n1-p8444-t0-ip:2001:db8::2:8443")
	if seg == nil || seg.LinkState != LinkLinked {
		t.Fatalf("expected wildcard IPv6 entry to link to mapped downstream, got %+v", s.Segments)
	}
	entry := seg.Entry
	if !entry.Wildcard || len(entry.Addresses) != 4 {
		t.Fatalf("wildcard must expand all usable node addresses, got %+v", entry.Addresses)
	}
	// IPv4-mapped IPv6 is normalized to IPv4 and 0.0.0.0/:: never appear.
	if !containsString(entry.Addresses, "192.0.2.10") || containsString(entry.Addresses, "0.0.0.0") || containsString(entry.Addresses, "::") {
		t.Fatalf("unexpected expanded addresses: %+v", entry.Addresses)
	}

	// Explicit bind only uses that address, not the node's other addresses.
	in.Ports[2] = []EntryPort{{ForwardID: 2, NodeID: 2, Port: 8443, BindIP: "2001:db8::2"}}
	s2 := BuildSnapshot(in)
	seg2 := filterSegmentsByForward(s2.Segments, 2)[0]
	if seg2.Entry.Wildcard || len(seg2.Entry.Addresses) != 1 || seg2.Entry.Addresses[0] != "2001:db8::2" {
		t.Fatalf("explicit bind must not expand: %+v", seg2.Entry)
	}
}

func TestBuildSnapshotAmbiguitySameAddressAndProtocols(t *testing.T) {
	in := baseInput()
	in.Nodes[5] = Node{ID: 5, Name: "HK-03", Status: 1, ServerIP: "192.0.2.1", ServerIPv4: "192.0.2.1"}
	in.Ports[102] = []EntryPort{{ForwardID: 102, NodeID: 2, Port: 22001}}
	in.Ports[103] = []EntryPort{{ForwardID: 103, NodeID: 5, Port: 22001}}
	in.Forwards[0].RemoteAddr = "198.51.100.8:22001"
	in.Forwards[1].RemoteAddr = "203.0.113.9:443"
	in.Forwards[2].RemoteAddr = "203.0.113.9:443"
	in.Tunnels[10] = Tunnel{ID: 10, Name: "hk", Status: 1}
	in.Ports[102] = []EntryPort{{ForwardID: 102, NodeID: 2, Port: 22001}}
	// f102 listens on 198.51.100.8? node2 is 192.0.2.2; add alias to node2 matching JP address.
	in.Nodes[2] = Node{ID: 2, Name: "HK-02", Status: 1, ServerIP: "198.51.100.8", ServerIPv4: "198.51.100.8"}
	in.Nodes[5] = Node{ID: 5, Name: "JP-02", Status: 1, ServerIP: "198.51.100.8", ServerIPv4: "198.51.100.8"}
	in.Ports = map[int64][]EntryPort{
		101: {{ForwardID: 101, NodeID: 1, Port: 31001}},
		102: {{ForwardID: 102, NodeID: 2, Port: 22001}},
		103: {{ForwardID: 103, NodeID: 5, Port: 22001}},
	}
	s := BuildSnapshot(in)
	var upstream *Segment
	for i := range s.Segments {
		if s.Segments[i].ForwardID == 101 {
			upstream = &s.Segments[i]
		}
	}
	if upstream == nil || upstream.LinkState != LinkAmbiguous || len(s.Links) != 0 {
		t.Fatalf("same address+port on two rules must be ambiguous without links: %+v links=%+v", upstream, s.Links)
	}
}

func TestBuildSnapshotSuppressesManualLinksThatWouldCloseCycle(t *testing.T) {
	in := baseInput()
	in.Nodes = map[int64]Node{
		1: {ID: 1, Name: "A", Status: 1, ServerIP: "192.0.2.1", ServerIPv4: "192.0.2.1"},
		2: {ID: 2, Name: "B", Status: 1, ServerIP: "192.0.2.2", ServerIPv4: "192.0.2.2"},
	}
	in.Forwards = []Forward{
		{ID: 101, UserID: 1, UserName: "admin", Name: "A -> ext", TunnelID: 10, TunnelName: "hk", RemoteAddr: "203.0.113.50:443", Strategy: "round", Status: 1},
		{ID: 102, UserID: 1, UserName: "admin", Name: "B -> A", TunnelID: 11, TunnelName: "jp", RemoteAddr: "192.0.2.1:31001", Strategy: "round", Status: 1},
	}
	in.Ports = map[int64][]EntryPort{
		101: {{ForwardID: 101, NodeID: 1, Port: 31001, Protocol: "tcp-only"}},
		102: {{ForwardID: 102, NodeID: 2, Port: 31002, Protocol: "tcp-only"}},
	}
	in.PortLinks = []PortLink{{
		ID: 1, UpstreamForwardID: 101, UpstreamTargetIndex: 0,
		UpstreamHost: "203.0.113.50", UpstreamPort: 443,
		DownstreamForwardID: 102, DownstreamNodeID: 2, DownstreamPort: 31002,
	}}
	s := BuildSnapshot(in)
	auto, manual := 0, 0
	for _, link := range s.Links {
		switch link.Source {
		case "auto":
			auto++
			if link.UpstreamSegmentID != "f102-n2-p31002-t0-ip:192.0.2.1:31001" || link.EntryID != "f101-n1-p31001" {
				t.Fatalf("unexpected auto link: %+v", link)
			}
		case "manual":
			manual++
		}
	}
	if auto != 1 || manual != 0 {
		t.Fatalf("auto edge must stay and cycle-forming manual edge must be suppressed: auto=%d manual=%d links=%+v", auto, manual, s.Links)
	}

	// Two manual edges closing a cycle keep the earlier marker and suppress only the closing edge.
	manualOnly := baseInput()
	manualOnly.Forwards = []Forward{
		{ID: 101, UserID: 1, UserName: "admin", Name: "A", TunnelID: 10, TunnelName: "hk", RemoteAddr: "203.0.113.50:443", Strategy: "round", Status: 1},
		{ID: 102, UserID: 1, UserName: "admin", Name: "B", TunnelID: 11, TunnelName: "jp", RemoteAddr: "203.0.113.51:443", Strategy: "round", Status: 1},
	}
	manualOnly.Ports = map[int64][]EntryPort{
		101: {{ForwardID: 101, NodeID: 1, Port: 31001, Protocol: "tcp-only"}},
		102: {{ForwardID: 102, NodeID: 2, Port: 31002, Protocol: "tcp-only"}},
	}
	manualOnly.PortLinks = []PortLink{
		{ID: 2, UpstreamForwardID: 101, UpstreamTargetIndex: 0, UpstreamHost: "203.0.113.50", UpstreamPort: 443, DownstreamForwardID: 102, DownstreamNodeID: 2, DownstreamPort: 31002},
		{ID: 1, UpstreamForwardID: 102, UpstreamTargetIndex: 0, UpstreamHost: "203.0.113.51", UpstreamPort: 443, DownstreamForwardID: 101, DownstreamNodeID: 1, DownstreamPort: 31001},
	}
	manualSnap := BuildSnapshot(manualOnly)
	var keptIDs []int64
	for _, link := range manualSnap.Links {
		if link.Source == "manual" {
			keptIDs = append(keptIDs, link.MarkerID)
		}
	}
	if len(keptIDs) != 1 || keptIDs[0] != 1 {
		t.Fatalf("expected marker 1 kept and marker 2 suppressed, got %v", keptIDs)
	}
}

func TestBuildSnapshotDomainResolutionRules(t *testing.T) {
	in := baseInput()
	in.Forwards = []Forward{
		{ID: 1, UserID: 1, Name: "domain up", TunnelID: 10, TunnelName: "hk", RemoteAddr: "relay.example:22001", Status: 1},
		{ID: 2, UserID: 1, Name: "down", TunnelID: 11, TunnelName: "jp", RemoteAddr: "203.0.113.9:443", Status: 1},
	}
	in.Ports = map[int64][]EntryPort{
		1: {{ForwardID: 1, NodeID: 1, Port: 31001}},
		2: {{ForwardID: 2, NodeID: 3, Port: 22001}},
	}
	in.Resolve = func(_ context.Context, host string, port int) ([]string, error) {
		if host == "relay.example" {
			return []string{"198.51.100.8", "::ffff:198.51.100.8"}, nil
		}
		return nil, nil
	}
	s := BuildSnapshot(in)
	seg := filterSegmentsByForward(s.Segments, 1)
	if len(seg) != 1 || seg[0].LinkState != LinkLinked || seg[0].Target.Host != "relay.example" || seg[0].Target.Raw != "relay.example:22001" {
		t.Fatalf("unique domain resolution must preserve domain and link: %+v", seg)
	}
	if seg[0].Target.IP != "198.51.100.8" || seg[0].Target.Kind != "domain" {
		t.Fatalf("expected normalized actual target IP: %+v", seg[0].Target)
	}
	if len(s.Links) != 1 {
		t.Fatalf("expected one link, got %+v", s.Links)
	}

	// One IP hits, the other does not: partial match must stop and mark ambiguous.
	in.Resolve = func(context.Context, string, int) ([]string, error) {
		return []string{"198.51.100.8", "203.0.113.9"}, nil
	}
	s2 := BuildSnapshot(in)
	seg2 := filterSegmentsByForward(s2.Segments, 1)
	if len(seg2) != 2 || len(s2.Links) != 0 {
		t.Fatalf("partial domain match must keep both IP segments with no links: seg=%+v links=%+v", seg2, s2.Links)
	}
	for _, item := range seg2 {
		if item.LinkState != LinkAmbiguous {
			t.Fatalf("expected ambiguous, got %+v", item)
		}
	}

	// Resolution failure invalidates old relation and keeps the rule visible.
	in.Resolve = func(context.Context, string, int) ([]string, error) {
		return nil, context.DeadlineExceeded
	}
	s3 := BuildSnapshot(in)
	seg3 := filterSegmentsByForward(s3.Segments, 1)
	if len(seg3) != 1 || seg3[0].LinkState != LinkUnresolved || len(s3.Links) != 0 {
		t.Fatalf("unresolved domain must keep rule with pending state: %+v links=%+v", seg3, s3.Links)
	}
	if s3.Revision == s.Revision {
		t.Fatalf("resolution change must change revision")
	}
}

func TestBuildSnapshotOnlyVisibleScopeAndNoLeaks(t *testing.T) {
	in := baseInput()
	in.ActorID = 2
	in.ActorRole = 1
	in.Nodes = map[int64]Node{
		1: {ID: 1, Name: "HK-01", Status: 1, ServerIP: "192.0.2.1", ServerIPv4: "192.0.2.1"},
		3: {ID: 3, Name: "JP-01", Status: 1, ServerIP: "198.51.100.8", ServerIPv4: "198.51.100.8"},
		4: {ID: 4, Name: "US-secret", Status: 1, ServerIP: "203.0.113.9", ServerIPv4: "203.0.113.9"},
	}
	in.Forwards = []Forward{
		{ID: 101, UserID: 1, UserName: "admin", Name: "hidden admin rule", TunnelID: 10, TunnelName: "hk", RemoteAddr: "198.51.100.8:22001", Status: 1},
		{ID: 102, UserID: 2, UserName: "alice", Name: "alice rule", TunnelID: 10, TunnelName: "hk", RemoteAddr: "198.51.100.8:22001", Status: 1},
		{ID: 103, UserID: 1, UserName: "admin", Name: "hidden downstream", TunnelID: 11, TunnelName: "jp", RemoteAddr: "203.0.113.9:443", Status: 1},
	}
	in.Ports = map[int64][]EntryPort{
		101: {{ForwardID: 101, NodeID: 1, Port: 31001}},
		102: {{ForwardID: 102, NodeID: 1, Port: 31002}},
		103: {{ForwardID: 103, NodeID: 3, Port: 22001}},
	}
	s := BuildSnapshot(in)
	if s.Scope != ScopeVisible {
		t.Fatalf("expected visible scope, got %q", s.Scope)
	}
	for _, seg := range s.Segments {
		if seg.ForwardID == 101 || seg.ForwardID == 103 || seg.ForwardName == "hidden admin rule" {
			t.Fatalf("leaked hidden rule: %+v", seg)
		}
	}
	// Hidden downstream entry must not be linked or mentioned; node 4 must not leak.
	if len(s.Links) != 0 {
		t.Fatalf("must not link to hidden downstream rule: %+v", s.Links)
	}
	if len(s.Nodes) != 1 || s.Nodes[0].ID != 1 {
		t.Fatalf("expected only visible entry node, got %+v", s.Nodes)
	}
	if seg := filterSegmentsByForward(s.Segments, 102)[0]; seg.Target.NodeID != nil {
		t.Fatalf("target must not attach hidden managed node id: %+v", seg.Target)
	}

	in.ScopeKey = "grant-revoked"
	revoked := BuildSnapshot(in)
	if revoked.Revision == s.Revision {
		t.Fatalf("scope/permission change must change revision")
	}
}

func TestBuildSnapshotCycleSelfLoopPausedOfflineAndTargetNode(t *testing.T) {
	in := baseInput()
	in.Nodes = map[int64]Node{
		1: {ID: 1, Name: "A", Status: 1, ServerIP: "192.0.2.1", ServerIPv4: "192.0.2.1"},
		2: {ID: 2, Name: "B", Status: 0, ServerIP: "192.0.2.2", ServerIPv4: "192.0.2.2"},
		3: {ID: 3, Name: "shared", ServerIP: "198.51.100.8", ServerIPv4: "198.51.100.8", Status: 0},
		4: {ID: 4, Name: "shared2", ServerIP: "198.51.100.8", ServerIPv4: "198.51.100.8", Status: 1},
		5: {ID: 5, Name: "unused", Status: 1, ServerIP: "203.0.113.9", ServerIPv4: "203.0.113.9"},
	}
	in.Forwards = []Forward{
		{ID: 1, UserID: 1, Name: "A->B", TunnelID: 10, TunnelName: "a", RemoteAddr: "192.0.2.2:1000", Status: 1},
		{ID: 2, UserID: 1, Name: "B->A", TunnelID: 10, TunnelName: "a", RemoteAddr: "192.0.2.1:2000", Strategy: "hash", Status: 1},
		{ID: 3, UserID: 1, Name: "self", TunnelID: 10, TunnelName: "a", RemoteAddr: "203.0.113.9:3000", Status: 0, PauseReason: "manual", PausePending: 1},
		{ID: 4, UserID: 1, Name: "landing", TunnelID: 10, TunnelName: "a", RemoteAddr: "198.51.100.8:443", Status: 1},
	}
	in.Ports = map[int64][]EntryPort{
		1: {{ForwardID: 1, NodeID: 1, Port: 2000}},
		2: {{ForwardID: 2, NodeID: 2, Port: 1000}},
		3: {{ForwardID: 3, NodeID: 1, Port: 3000}},
		4: {{ForwardID: 4, NodeID: 2, Port: 443}},
	}
	// Self-loop: make forward 3 target its own entry address.
	in.Forwards[2].RemoteAddr = "192.0.2.1:3000"
	// Forward 4 targets 198.51.100.8, which is a shared IP of two nodes; no node ref.
	s := BuildSnapshot(in)
	if len(s.Segments) != 4 {
		t.Fatalf("expected all 4 segments retained, got %+v", s.Segments)
	}
	if len(s.Links) != 3 { // A->B, B->A, self->self
		t.Fatalf("expected cycle links retained, got %+v", s.Links)
	}
	self := filterSegmentsByForward(s.Segments, 3)[0]
	if !self.Paused || self.Entry.Protocols == nil {
		t.Fatalf("paused self-loop must retain rule and protocols: %+v", self)
	}
	if self.ResultsStatus(s.Results) != ResultPaused {
		t.Fatalf("expected paused result, got %+v", s.Results[self.ID])
	}
	landing := filterSegmentsByForward(s.Segments, 4)[0]
	if landing.Target.NodeID != nil {
		t.Fatalf("shared IP must not attach arbitrary node override: %+v", landing.Target)
	}
	if landing.ResultsStatus(s.Results) != ResultOffline {
		t.Fatalf("offline entry node must result offline, got %+v", s.Results[landing.ID])
	}
	for _, seg := range filterSegmentsByForward(s.Segments, 2) {
		if seg.Target.NodeID == nil || *seg.Target.NodeID != 1 {
			t.Fatalf("unique managed target must attach visible node id: %+v", seg.Target)
		}
	}
	// Unique server IP on unused node is still reported to admin.
	foundUnused := false
	for _, n := range s.Nodes {
		if n.ID == 5 {
			foundUnused = true
		}
	}
	if !foundUnused {
		t.Fatalf("admin snapshot must include managed unused nodes: %+v", s.Nodes)
	}
}

func TestBuildSnapshotProtocolCompatibilityAndUDPOnly(t *testing.T) {
	in := baseInput()
	in.Forwards = []Forward{
		{ID: 1, UserID: 1, Name: "tcp only up", TunnelID: 10, TunnelName: "hk", RemoteAddr: "198.51.100.8:22002", Status: 1},
	}
	in.Ports = map[int64][]EntryPort{
		1:   {{ForwardID: 1, NodeID: 1, Port: 31001, Protocol: "tcp-only"}},
		103: {{ForwardID: 103, NodeID: 3, Port: 22002, Protocol: "udp-only"}},
	}
	in.Forwards = append(in.Forwards, Forward{ID: 103, UserID: 1, Name: "udp only down", TunnelID: 11, TunnelName: "jp", RemoteAddr: "203.0.113.9:443", Status: 1})
	// Need node 3 entry at 198.51.100.8:22002
	in.Nodes[3] = Node{ID: 3, Name: "JP", Status: 1, ServerIP: "198.51.100.8", ServerIPv4: "198.51.100.8"}
	s := BuildSnapshot(in)
	seg := filterSegmentsByForward(s.Segments, 1)[0]
	if seg.LinkState != LinkTerminal || len(s.Links) != 0 {
		t.Fatalf("tcp-only upstream must not link to udp-only downstream: %+v", seg)
	}
	if !seg.TCPSupported || len(seg.Protocols) != 1 || seg.Protocols[0] != "tcp" {
		t.Fatalf("unexpected upstream protocols: %+v", seg.Protocols)
	}
	down := filterSegmentsByForward(s.Segments, 103)[0]
	if down.TCPSupported || down.ResultStatus(s.Results) != ResultUnsupported {
		t.Fatalf("udp-only segment must report unsupported TCP: %+v result=%+v", down, s.Results[down.ID])
	}

	// Both sides support UDP: compatible link, segment narrows to udp.
	in.Forwards[0].TunnelID = 10
	in.Ports[1] = []EntryPort{{ForwardID: 1, NodeID: 1, Port: 31001, Protocol: "tcp+udp"}}
	in.Ports[103] = []EntryPort{{ForwardID: 103, NodeID: 3, Port: 22002, Protocol: "udp-only"}}
	// entryProtocols for "tcp+udp" explicit unknown -> defaults both.
	s2 := BuildSnapshot(in)
	seg2 := filterSegmentsByForward(s2.Segments, 1)[0]
	if seg2.LinkState != LinkLinked || len(seg2.Protocols) != 1 || seg2.Protocols[0] != "udp" || seg2.TCPSupported {
		t.Fatalf("compatible udp subset should link with narrowed protocols: %+v", seg2)
	}
}

func containsString(list []string, want string) bool {
	for _, item := range list {
		if item == want {
			return true
		}
	}
	return false
}

func (seg Segment) ResultsStatus(results map[string]SegmentResult) string {
	return results[seg.ID].Status
}

func (seg Segment) ResultStatus(results map[string]SegmentResult) string {
	return results[seg.ID].Status
}

func TestBuildSnapshotRepeatedMergeAndMultiTargetStrategy(t *testing.T) {
	in := baseInput()
	in.Nodes = map[int64]Node{
		1: {ID: 1, Name: "A", Status: 1, ServerIP: "192.0.2.1", ServerIPv4: "192.0.2.1"},
		2: {ID: 2, Name: "B", Status: 1, ServerIP: "192.0.2.2", ServerIPv4: "192.0.2.2"},
		3: {ID: 3, Name: "C", Status: 1, ServerIP: "192.0.2.3", ServerIPv4: "192.0.2.3"},
		4: {ID: 4, Name: "D", Status: 1, ServerIP: "192.0.2.4", ServerIPv4: "192.0.2.4"},
		5: {ID: 5, Name: "E", Status: 1, ServerIP: "192.0.2.5", ServerIPv4: "192.0.2.5"},
	}
	in.Forwards = []Forward{
		{ID: 1, UserID: 1, Name: "A->B", TunnelID: 10, RemoteAddr: "192.0.2.2:2000", Status: 1},
		{ID: 2, UserID: 1, Name: "C->D", TunnelID: 10, RemoteAddr: "192.0.2.4:2001", Status: 1},
		{ID: 3, UserID: 1, Name: "B->E", TunnelID: 10, RemoteAddr: "192.0.2.5:3000", Status: 1},
		{ID: 4, UserID: 1, Name: "D->E", TunnelID: 10, RemoteAddr: "192.0.2.5:3000", Status: 1},
		{ID: 5, UserID: 1, Name: "E->landing", TunnelID: 10, RemoteAddr: "203.0.113.9:443", Status: 1},
		{ID: 6, UserID: 1, Name: "multi-hash", TunnelID: 10, RemoteAddr: "192.0.2.2:2000,192.0.2.4:2001,203.0.113.9:443", Strategy: "hash", Status: 1},
	}
	in.Ports = map[int64][]EntryPort{
		1: {{ForwardID: 1, NodeID: 1, Port: 1000}},
		2: {{ForwardID: 2, NodeID: 3, Port: 1001}},
		3: {{ForwardID: 3, NodeID: 2, Port: 2000}},
		4: {{ForwardID: 4, NodeID: 4, Port: 2001}},
		5: {{ForwardID: 5, NodeID: 5, Port: 3000}},
		6: {{ForwardID: 6, NodeID: 1, Port: 1002}},
	}
	s := BuildSnapshot(in)
	// Repeated merge: B->E and D->E both link to the same single E entry.
	shared := "f5-n5-p3000"
	linksIntoShared := 0
	for _, link := range s.Links {
		if link.EntryID == shared && link.ForwardID == 5 {
			linksIntoShared++
		}
	}
	if linksIntoShared != 2 {
		t.Fatalf("expected two upstream links into repeated merge %s, got %+v", shared, s.Links)
	}
	// Multi-target rule has three separate target branches, all still one rule.
	multi := filterSegmentsByForward(s.Segments, 6)
	if len(multi) != 3 {
		t.Fatalf("expected 3 target branches for multi-target rule, got %+v", multi)
	}
	for _, seg := range multi {
		if seg.Target.Count != 3 || seg.Strategy != "hash" {
			t.Fatalf("expected count 3 and hash strategy, got %+v", seg)
		}
	}
	if multi[0].LinkState != LinkLinked || multi[1].LinkState != LinkLinked || multi[2].LinkState != LinkTerminal {
		t.Fatalf("unexpected multi-target link states: %+v", multi)
	}
}

func TestBuildSnapshotExternalNodesDeduplicateHostPortsWithoutInferringLinks(t *testing.T) {
	in := Input{
		ActorID:   1,
		ActorRole: 0,
		Now:       1700000000000,
		Tunnels: map[int64]Tunnel{
			10: {ID: 10, Name: "hk", Status: 1},
			11: {ID: 11, Name: "sg", Status: 1},
		},
		Nodes: map[int64]Node{
			120: {ID: 120, Name: "HK-120", Status: 1, ServerIP: "203.0.113.10", ServerIPv4: "203.0.113.10", CountryCode: "HK", CountrySource: "auto"},
			150: {ID: 150, Name: "SG-150", Status: 1, ServerIP: "198.51.100.17", ServerIPv4: "198.51.100.17", CountryCode: "SG", CountrySource: "auto"},
		},
		Forwards: []Forward{
			{ID: 1, UserID: 1, Name: "120 -> 160", TunnelID: 10, TunnelName: "hk", RemoteAddr: "198.51.100.12:20001", Status: 1},
			{ID: 2, UserID: 1, Name: "150 -> 50", TunnelID: 11, TunnelName: "sg", RemoteAddr: "198.51.100.33:40001", Status: 1},
			{ID: 3, UserID: 1, Name: "120 -> 160 second port", TunnelID: 10, TunnelName: "hk", RemoteAddr: "198.51.100.12:20002", Status: 1},
		},
		Ports: map[int64][]EntryPort{
			1: {{ForwardID: 1, NodeID: 120, Port: 10001}},
			2: {{ForwardID: 2, NodeID: 150, Port: 30001}},
			3: {{ForwardID: 3, NodeID: 120, Port: 10002}},
		},
		ResolveLocation: func(host string, ownerNodeID int64) GeoLocation {
			switch host {
			case "198.51.100.12":
				return GeoLocation{CountryCode: "JP", CountrySource: "auto", CountryName: "日本"}
			case "198.51.100.33":
				return GeoLocation{CountryCode: "US", CountrySource: "auto", CountryName: "美国"}
			}
			return GeoLocation{}
		},
	}

	s := BuildSnapshot(in)
	if len(s.Nodes) != 2 {
		t.Fatalf("external targets must not enter managed nodes: %+v", s.Nodes)
	}
	if len(s.ExternalNodes) != 2 {
		t.Fatalf("expected two deduplicated external nodes, got %+v", s.ExternalNodes)
	}
	byHost := map[string]ExternalNode{}
	for _, n := range s.ExternalNodes {
		byHost[n.Host] = n
	}
	jp := byHost["198.51.100.12"]
	if jp.ID == "" || jp.IP != "198.51.100.12" || jp.CountryCode != "JP" || jp.CountrySource != "auto" || jp.CountryName != "日本" {
		t.Fatalf("unexpected external node for 160: %+v", jp)
	}
	if len(jp.Ports) != 2 || jp.Ports[0] != 20001 || jp.Ports[1] != 20002 {
		t.Fatalf("same external host ports must be preserved and deduplicated: %+v", jp.Ports)
	}
	us := byHost["198.51.100.33"]
	if us.ID == "" || us.IP != "198.51.100.33" || us.CountryCode != "US" || us.CountryName != "美国" {
		t.Fatalf("unexpected external node for 50: %+v", us)
	}
	if len(us.Ports) != 1 || us.Ports[0] != 40001 {
		t.Fatalf("unexpected external node ports: %+v", us.Ports)
	}
	if len(s.Links) != 0 {
		t.Fatalf("external targets must not infer links between rules: %+v", s.Links)
	}
	if len(s.Segments) != 3 {
		t.Fatalf("expected three visible target branches, got %+v", s.Segments)
	}
	for _, seg := range s.Segments {
		if seg.LinkState != LinkTerminal {
			t.Fatalf("external target must stay terminal: %+v", seg)
		}
		if seg.Target.NodeID != nil || seg.Target.Managed {
			t.Fatalf("external target must not attach managed node: %+v", seg.Target)
		}
		if seg.Target.ExternalNodeID == "" {
			t.Fatalf("external target must reference external node: %+v", seg.Target)
		}
	}
	// The rules are only 120 -> 160 and 150 -> 50; 160 -> 150 must not exist.
	for _, seg := range s.Segments {
		if seg.Entry.NodeID == 120 && seg.Target.Port != 20001 && seg.Target.Port != 20002 {
			t.Fatalf("unexpected target branch from 120: %+v", seg.Target)
		}
		if seg.Entry.NodeID == 150 && seg.Target.Port != 40001 {
			t.Fatalf("unexpected target branch from 150: %+v", seg.Target)
		}
	}
}

func TestBuildSnapshotExternalDomainMultiAddressFailureAndPrivateTargets(t *testing.T) {
	in := Input{
		ActorID:   1,
		ActorRole: 0,
		Now:       1700000000000,
		Tunnels: map[int64]Tunnel{
			10: {ID: 10, Name: "hk", Status: 1},
		},
		Nodes: map[int64]Node{
			1: {ID: 1, Name: "HK", Status: 1, ServerIP: "203.0.113.10", ServerIPv4: "203.0.113.10", CountryCode: "HK", CountrySource: "auto"},
		},
		Forwards: []Forward{
			{ID: 1, UserID: 1, Name: "domain multi", TunnelID: 10, TunnelName: "hk", RemoteAddr: "relay.example:22001", Status: 1},
			{ID: 2, UserID: 1, Name: "unresolved", TunnelID: 10, TunnelName: "hk", RemoteAddr: "missing.example:22002", Status: 1},
			{ID: 3, UserID: 1, Name: "private", TunnelID: 10, TunnelName: "hk", RemoteAddr: "10.0.0.8:443", Status: 1},
		},
		Ports: map[int64][]EntryPort{
			1: {{ForwardID: 1, NodeID: 1, Port: 31001}},
			2: {{ForwardID: 2, NodeID: 1, Port: 31002}},
			3: {{ForwardID: 3, NodeID: 1, Port: 31003}},
		},
		Resolve: func(_ context.Context, host string, _ int) ([]string, error) {
			if host == "relay.example" {
				return []string{"198.51.100.12", "198.51.100.33"}, nil
			}
			return nil, context.DeadlineExceeded
		},
		ResolveLocation: func(host string, ownerNodeID int64) GeoLocation {
			switch host {
			case "198.51.100.12":
				return GeoLocation{CountryCode: "JP", CountrySource: "auto", CountryName: "日本"}
			case "198.51.100.33":
				return GeoLocation{CountryCode: "US", CountrySource: "auto", CountryName: "美国"}
			case "10.0.0.8":
				return GeoLocation{CountrySource: "private", CountryName: "内网"}
			}
			return GeoLocation{}
		},
	}

	s := BuildSnapshot(in)
	segs := filterSegmentsByForward(s.Segments, 1)
	if len(segs) != 2 {
		t.Fatalf("domain multi-address must keep one segment per resolved IP: %+v", segs)
	}
	seenRegions := map[string]bool{}
	seenExternal := map[string]bool{}
	for _, seg := range segs {
		if seg.Target.Host != "relay.example" || seg.Target.Kind != "domain" || seg.Target.ExternalNodeID == "" {
			t.Fatalf("domain target must preserve host and external node ref: %+v", seg.Target)
		}
		seenRegions[seg.Target.CountryCode] = true
		seenExternal[seg.Target.ExternalNodeID] = true
	}
	if !seenRegions["JP"] || !seenRegions["US"] || len(seenExternal) != 2 {
		t.Fatalf("domain multi-address locations/nodes mismatch: regions=%v external=%v", seenRegions, seenExternal)
	}

	unresolved := filterSegmentsByForward(s.Segments, 2)
	if len(unresolved) != 1 || unresolved[0].LinkState != LinkUnresolved || unresolved[0].Target.ExternalNodeID == "" {
		t.Fatalf("unresolved target must stay visible with external node ref: %+v", unresolved)
	}
	private := filterSegmentsByForward(s.Segments, 3)
	if len(private) != 1 || private[0].Target.CountrySource != "private" || private[0].Target.ExternalNodeID == "" {
		t.Fatalf("private target must stay visible with private source and external node ref: %+v", private)
	}

	byKey := map[string]ExternalNode{}
	for _, n := range s.ExternalNodes {
		byKey[n.Host+"|"+n.IP] = n
	}
	for _, key := range []string{
		"relay.example|198.51.100.12",
		"relay.example|198.51.100.33",
		"missing.example|",
		"10.0.0.8|10.0.0.8",
	} {
		if _, ok := byKey[key]; !ok {
			t.Fatalf("missing external node %q in %+v", key, s.ExternalNodes)
		}
	}
	if n := byKey["missing.example|"]; n.CountryCode != "" || len(n.Ports) != 1 || n.Ports[0] != 22002 {
		t.Fatalf("unresolved external node mismatch: %+v", n)
	}
	if n := byKey["10.0.0.8|10.0.0.8"]; n.CountryCode != "" || n.CountrySource != "private" || n.CountryName != "内网" {
		t.Fatalf("private external node mismatch: %+v", n)
	}
}

func TestBuildSnapshotExternalNodesFollowReferencesAndVisibleScope(t *testing.T) {
	in := Input{
		ActorID:   1,
		ActorRole: 0,
		Now:       1700000000000,
		Tunnels: map[int64]Tunnel{
			10: {ID: 10, Name: "hk", Status: 1},
		},
		Nodes: map[int64]Node{
			1: {ID: 1, Name: "HK", Status: 1, ServerIP: "203.0.113.10", ServerIPv4: "203.0.113.10"},
		},
		Forwards: []Forward{
			{ID: 1, UserID: 1, Name: "one", TunnelID: 10, RemoteAddr: "198.51.100.12:20001", Status: 1},
			{ID: 2, UserID: 1, Name: "two", TunnelID: 10, RemoteAddr: "198.51.100.12:20002", Status: 1},
		},
		Ports: map[int64][]EntryPort{
			1: {{ForwardID: 1, NodeID: 1, Port: 10001}},
			2: {{ForwardID: 2, NodeID: 1, Port: 10002}},
		},
		ResolveLocation: func(host string, ownerNodeID int64) GeoLocation {
			if host == "198.51.100.12" {
				return GeoLocation{CountryCode: "JP", CountrySource: "auto", CountryName: "日本"}
			}
			if host == "198.51.100.33" {
				return GeoLocation{CountryCode: "US", CountrySource: "auto", CountryName: "美国"}
			}
			return GeoLocation{}
		},
	}

	both := BuildSnapshot(in)
	if len(both.ExternalNodes) != 1 || len(both.ExternalNodes[0].Ports) != 2 {
		t.Fatalf("shared external host must keep one node with both ports: %+v", both.ExternalNodes)
	}
	in.Forwards = in.Forwards[1:]
	in.Ports = map[int64][]EntryPort{2: in.Ports[2]}
	one := BuildSnapshot(in)
	if len(one.ExternalNodes) != 1 || len(one.ExternalNodes[0].Ports) != 1 || one.ExternalNodes[0].Ports[0] != 20002 {
		t.Fatalf("removing one reference must keep shared node with remaining port: %+v", one.ExternalNodes)
	}
	in.Forwards = nil
	in.Ports = nil
	none := BuildSnapshot(in)
	if len(none.ExternalNodes) != 0 {
		t.Fatalf("removing last reference must remove external node: %+v", none.ExternalNodes)
	}
	if none.Revision == one.Revision {
		t.Fatalf("external node reference change must change revision")
	}

	in.Forwards = []Forward{
		{ID: 1, UserID: 1, Name: "one", TunnelID: 10, RemoteAddr: "198.51.100.12:20001", Status: 1},
		{ID: 2, UserID: 1, Name: "two", TunnelID: 10, RemoteAddr: "198.51.100.12:20002", Status: 1},
		{ID: 3, UserID: 99, Name: "hidden", TunnelID: 10, RemoteAddr: "198.51.100.33:443", Status: 1},
	}
	in.Ports = map[int64][]EntryPort{
		1: {{ForwardID: 1, NodeID: 1, Port: 10001}},
		2: {{ForwardID: 2, NodeID: 1, Port: 10002}},
		3: {{ForwardID: 3, NodeID: 1, Port: 10003}},
	}
	in.Forwards[0].UserID = 2
	in.Forwards[1].UserID = 2
	in.ActorID = 2
	in.ActorRole = 1
	visible := BuildSnapshot(in)
	if len(visible.Nodes) != 1 || visible.Nodes[0].ID != 1 {
		t.Fatalf("visible scope must keep only own entry node: %+v", visible.Nodes)
	}
	if len(visible.ExternalNodes) != 1 || visible.ExternalNodes[0].Host != "198.51.100.12" {
		t.Fatalf("visible scope must not leak hidden rule external node: %+v", visible.ExternalNodes)
	}
	if len(visible.Segments) != 2 {
		t.Fatalf("visible scope must only contain own rules: %+v", visible.Segments)
	}
}

func TestBuildSnapshotSharedManagedTargetStaysManagedNotExternal(t *testing.T) {
	in := baseInput()
	in.Nodes = map[int64]Node{
		1: {ID: 1, Name: "HK", Status: 1, ServerIP: "192.0.2.1", ServerIPv4: "192.0.2.1"},
		3: {ID: 3, Name: "shared-a", Status: 1, ServerIP: "198.51.100.8", ServerIPv4: "198.51.100.8"},
		4: {ID: 4, Name: "shared-b", Status: 1, ServerIP: "198.51.100.8", ServerIPv4: "198.51.100.8"},
	}
	in.Forwards = []Forward{
		{ID: 101, UserID: 1, Name: "shared target", TunnelID: 10, TunnelName: "hk", RemoteAddr: "198.51.100.8:9999", Status: 1},
	}
	in.Ports = map[int64][]EntryPort{
		101: {{ForwardID: 101, NodeID: 1, Port: 31001}},
	}
	s := BuildSnapshot(in)
	if len(s.Segments) != 1 {
		t.Fatalf("expected one segment, got %+v", s.Segments)
	}
	seg := s.Segments[0]
	if seg.Target.NodeID != nil {
		t.Fatalf("shared IP must not attach arbitrary managed node id: %+v", seg.Target)
	}
	if !seg.Target.Managed || seg.Target.ExternalNodeID != "" {
		t.Fatalf("shared visible managed IP must not become external node: %+v", seg.Target)
	}
	if len(s.ExternalNodes) != 0 {
		t.Fatalf("shared managed IP must not create external node: %+v", s.ExternalNodes)
	}
}
