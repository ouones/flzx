package handler

import (
	"context"
	"net"
	"strings"
	"sync/atomic"
	"testing"

	"go-backend/internal/network"
)

// failForwardDNSStrings installs a Go DNS resolver that fails the test when
// asked to resolve any forwarding target string. Valid IP endpoints must never
// reach DNS along create, snapshot, render or probe paths.
func guardForwardDNS(t *testing.T) *atomic.Int32 {
	t.Helper()
	var calls atomic.Int32
	prev := net.DefaultResolver
	resolver := &net.Resolver{
		PreferGo: true,
		Dial: func(ctx context.Context, network, address string) (net.Conn, error) {
			calls.Add(1)
			t.Errorf("forwarding path performed DNS lookup via %s %s", network, address)
			return nil, &net.DNSError{Err: "dns disabled in test", Name: address, IsNotFound: true}
		},
	}
	net.DefaultResolver = resolver
	t.Cleanup(func() { net.DefaultResolver = prev })
	return &calls
}

func TestForwardPathsUseIPLiteralWithoutDNSResolution(t *testing.T) {
	f := newNetworkDomainFixture(t)
	calls := guardForwardDNS(t)

	forwardID := f.addForward(1, "admin_user", "ipv4 v6 multi", f.tunnelAdmin, "198.51.100.8:443,[2001:DB8::9]:8443", f.nodeAdmin, 31501)
	if _, err := f.h.buildNetworkSnapshot(1, 0, nil); err != nil {
		t.Fatalf("snapshot: %v", err)
	}
	if _, err := f.h.buildNetworkSnapshotContext(context.Background(), 1, 0, nil); err != nil {
		t.Fatalf("snapshot context: %v", err)
	}
	if _, err := f.h.prepareForwardForRuntime(&forwardRecord{UserID: 1, RemoteAddr: "198.51.100.8:443,[2001:db8::9]:8443"}); err != nil {
		t.Fatalf("runtime prepare: %v", err)
	}
	if _, _, err := f.h.prepareForwardDiagnosis(&forwardRecord{ID: forwardID, UserID: 1, Name: "ip", TunnelID: f.tunnelAdmin, RemoteAddr: "198.51.100.8:443,[2001:DB8::9]:8443"}); err != nil {
		t.Fatalf("diagnosis prepare: %v", err)
	}
	if _, _, err := f.h.realmNodeEndpoints(f.nodeAdmin, realmRenderOptions{}); err != nil {
		t.Fatalf("realm render: %v", err)
	}

	// Domain target is rejected without DNS resolution.
	if _, err := f.h.prepareForwardForRuntime(&forwardRecord{UserID: 1, RemoteAddr: "relay.example:443"}); err == nil {
		t.Fatal("domain target must be rejected")
	}
	res := postJSON(t, f.router, f.adminToken, "/api/v1/forward/create", map[string]any{
		"name": "domain", "tunnelId": f.tunnelAdmin, "remoteAddr": "relay.example:443", "inPort": 31502,
	})
	if res.Code == 0 {
		t.Fatal("create accepted domain target")
	}
	// Valid IPv4/IPv6 runtime preparation and render succeed without DNS.
	prepared, err := f.h.prepareForwardForRuntime(&forwardRecord{UserID: 1, RemoteAddr: "198.51.100.8:443\n[2001:DB8::9]:8443"})
	if err != nil || prepared.RemoteAddr != "198.51.100.8:443,[2001:db8::9]:8443" {
		t.Fatalf("valid IPv4/IPv6 runtime prepare failed: prepared=%+v err=%v", prepared, err)
	}
	if calls.Load() != 0 {
		t.Fatalf("forwarding paths performed %d DNS lookups", calls.Load())
	}
}

func TestLegacyInvalidTargetsStayUnresolvedWithoutDNS(t *testing.T) {
	f := newNetworkDomainFixture(t)
	calls := guardForwardDNS(t)

	legacy := f.addForward(1, "admin_user", "legacy", f.tunnelAdmin, "relay.example:443", f.nodeAdmin, 31511)
	snap, err := f.h.buildNetworkSnapshot(1, 0, nil)
	if err != nil {
		t.Fatalf("snapshot: %v", err)
	}
	segs := f.segment(snap, legacy)
	if len(segs) != 1 || segs[0].LinkState != network.LinkUnresolved || segs[0].Target.IP != "" || segs[0].Target.Host != "relay.example:443" {
		t.Fatalf("legacy invalid target must stay unresolved: %+v", segs)
	}
	if strings.Contains(segs[0].ID, "ip:") {
		t.Fatalf("legacy invalid target must not get an ip segment id: %s", segs[0].ID)
	}
	if calls.Load() != 0 {
		t.Fatalf("legacy snapshot performed %d DNS lookups", calls.Load())
	}
	// Legacy invalid target is rejected by runtime prepare/render.
	if _, err := f.h.prepareForwardForRuntime(&forwardRecord{UserID: 1, RemoteAddr: "relay.example:443"}); err == nil {
		t.Fatal("legacy domain target must be rejected by runtime")
	}
}

func TestMultiEntryIPv4IPv6ActualTargetAndPortLinkPreserved(t *testing.T) {
	f := newNetworkDomainFixture(t)
	calls := guardForwardDNS(t)

	// Node JP has IPv4 and IPv6; dual stack entry serves both actual addresses.
	// Downstream entry listens on IPv6 only (explicit bind) and matches by actual IP+port.
	up := f.addForward(1, "admin_user", "up multi", f.tunnelAdmin, "198.51.100.8:22001,[2001:DB8::8]:22001", f.nodeAdmin, 31601)
	down := f.addForward(1, "admin_user", "down v6", f.tunnelJP, "203.0.113.9:443", f.nodeJP, 22001)
	_ = down
	// Explicitly bind downstream entry to IPv6 only to verify address-specific matching.
	f.exec(`UPDATE forward_port SET in_ip = '2001:db8::8' WHERE forward_id = ?`, down)
	// Also bind upsream entry to a single IPv4 so the upstream segment exists once.
	f.exec(`UPDATE forward_port SET in_ip = '192.0.2.50' WHERE forward_id = ?`, up)

	snap, err := f.h.buildNetworkSnapshot(1, 0, nil)
	if err != nil {
		t.Fatalf("snapshot: %v", err)
	}
	segs := f.segment(snap, up)
	if len(segs) != 2 {
		t.Fatalf("expected one segment per configured target, got %d: %+v", len(segs), segs)
	}
	byHost := map[string]network.Segment{}
	for _, seg := range segs {
		byHost[seg.Target.Host] = seg
	}
	v4, ok4 := byHost["198.51.100.8"]
	v6, ok6 := byHost["2001:db8::8"]
	if !ok4 || !ok6 {
		t.Fatalf("missing IPv4/IPv6 target segments: %+v", segs)
	}
	if v4.Target.Raw != "198.51.100.8:22001" || v4.Target.Port != 22001 || v4.Target.Kind != "ip" {
		t.Fatalf("IPv4 target metadata: %+v", v4.Target)
	}
	if v6.Target.Raw != "[2001:db8::8]:22001" || v6.Target.Port != 22001 || v6.Target.Kind != "ip" || v6.Target.IP != "2001:db8::8" {
		t.Fatalf("IPv6 target metadata: %+v", v6.Target)
	}
	// IPv4 external address does not match IPv6-only downstream entry; IPv6 target links to it.
	if v4.LinkState != network.LinkTerminal {
		t.Fatalf("IPv4 target must not link IPv6-only entry: %+v", v4)
	}
	if v6.LinkState != network.LinkLinked || !v6.Target.Managed {
		t.Fatalf("IPv6 target must link managed downstream entry: %+v", v6)
	}
	linksForV6 := 0
	for _, link := range snap.Links {
		if link.UpstreamSegmentID == v6.ID && link.Source == "auto" {
			linksForV6++
		}
	}
	if linksForV6 != 1 {
		t.Fatalf("expected one auto link for IPv6 target, got %d links=%+v", linksForV6, snap.Links)
	}
	// Targets with same IP multiple ports count once as external node listing all ports.
	multiPort := f.addForward(1, "admin_user", "same ip ports", f.tunnelAdmin, "198.51.100.44:80,198.51.100.44:443", f.nodeAdmin, 31602)
	snap2, err := f.h.buildNetworkSnapshot(1, 0, nil)
	if err != nil {
		t.Fatalf("snapshot 2: %v", err)
	}
	if len(f.segment(snap2, multiPort)) != 2 {
		t.Fatalf("same IP multi-port must keep two target segments")
	}
	var ext *network.ExternalNode
	for i := range snap2.ExternalNodes {
		if snap2.ExternalNodes[i].IP == "198.51.100.44" {
			ext = &snap2.ExternalNodes[i]
		}
	}
	if ext == nil || ext.Host != "198.51.100.44" || len(ext.Ports) != 2 || ext.Ports[0] != 80 || ext.Ports[1] != 443 {
		t.Fatalf("external node for same IP must merge ports: %+v", snap2.ExternalNodes)
	}
	for _, seg := range f.segment(snap2, multiPort) {
		if seg.Target.ExternalNodeID != ext.ID {
			t.Fatalf("both ports must reference the same external node: %+v", seg.Target)
		}
	}
	if calls.Load() != 0 {
		t.Fatalf("forwarding paths performed %d DNS lookups", calls.Load())
	}
}

func TestPortLinkIdentityWithIPv4AndIPv6Targets(t *testing.T) {
	f := newNetworkDomainFixture(t)
	calls := guardForwardDNS(t)
	up := f.addForward(1, "admin_user", "up", f.tunnelAdmin, "198.51.100.8:22001,[2001:DB8::8]:22001", f.nodeAdmin, 31701)
	down := f.addForward(1, "admin_user", "down", f.tunnelJP, "203.0.113.9:443", f.nodeJP, 22001)
	// Make upstream targets distinct: target 1 is IPv6 to JP entry port 22001.
	// Bind downstream entry to IPv6 so only the IPv6 target auto-links; IPv4 target is manual-only.
	f.exec(`UPDATE forward_port SET in_ip = '2001:db8::8' WHERE forward_id = ?`, down)

	// Mark IPv4 target index 0 -> downstream JP entry port 22001 (manual marker on non-auto-linked target).
	res := postJSON(t, f.router, f.adminToken, "/api/v1/network/port-link/create", map[string]any{
		"upstreamForwardId":   up,
		"upstreamTargetIndex": 0,
		"downstreamEntryId":   "f" + itoa(down) + "-n" + itoa(f.nodeJP) + "-p22001",
		"upstreamTarget":      "198.51.100.8:22001",
	})
	if res.Code != 0 {
		t.Fatalf("port link create on IPv6-only entry target failed: %+v", res)
	}
	snap, err := f.h.buildNetworkSnapshot(1, 0, nil)
	if err != nil {
		t.Fatal(err)
	}
	manual := 0
	for _, link := range snap.Links {
		if link.Source == "manual" && link.UpstreamForwardID == up && link.UpstreamTarget == "198.51.100.8:22001" {
			manual++
		}
	}
	if manual != 1 {
		t.Fatalf("manual port link on IPv6 target missing: %+v", snap.Links)
	}
	for _, seg := range f.segment(snap, up) {
		if seg.Target.Index == 0 && (seg.Target.IP != "198.51.100.8" || seg.Target.Raw != "198.51.100.8:22001") {
			t.Fatalf("IPv4 target metadata changed: %+v", seg.Target)
		}
		if seg.Target.Index == 1 && (seg.LinkState != network.LinkLinked || seg.Target.IP != "2001:db8::8") {
			t.Fatalf("IPv6 target should auto link by actual IP: %+v", seg)
		}
	}
	if calls.Load() != 0 {
		t.Fatalf("port link path performed %d DNS lookups", calls.Load())
	}
}

func itoa(v int64) string {
	if v == 0 {
		return "0"
	}
	neg := v < 0
	if neg {
		v = -v
	}
	var b [20]byte
	i := len(b)
	for v > 0 {
		i--
		b[i] = byte('0' + v%10)
		v /= 10
	}
	if neg {
		i--
		b[i] = '-'
	}
	return string(b[i:])
}
