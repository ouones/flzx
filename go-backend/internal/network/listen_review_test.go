package network

import "testing"

func TestBuildSnapshotListenAddressProtocolAndFamilyAlignment(t *testing.T) {
	in := baseInput()
	in.Nodes = map[int64]Node{
		1: {ID: 1, Name: "src", Status: 1, ServerIP: "192.0.2.1", ServerIPv4: "192.0.2.1", ServerIPv6: "2001:db8::1", TCPListenAddr: "0.0.0.0", UDPListenAddr: "[::]"},
		2: {ID: 2, Name: "dst", Status: 1, ServerIP: "198.51.100.8", ServerIPv4: "198.51.100.8", ServerIPv6: "2001:db8::8", TCPListenAddr: "0.0.0.0", UDPListenAddr: "[::]"},
	}
	in.Forwards = []Forward{
		{ID: 1, UserID: 1, Name: "tcp v6", TunnelID: 10, RemoteAddr: "[2001:db8::8]:22001", Status: 1},
		{ID: 2, UserID: 1, Name: "tcp v4", TunnelID: 10, RemoteAddr: "198.51.100.8:22001", Status: 1},
		{ID: 103, UserID: 1, Name: "down", TunnelID: 11, RemoteAddr: "203.0.113.9:443", Status: 1},
	}
	in.Ports = map[int64][]EntryPort{
		1:   {{ForwardID: 1, NodeID: 1, Port: 31001, Protocol: "tcp-only"}},
		2:   {{ForwardID: 2, NodeID: 1, Port: 31002, Protocol: "tcp-only"}},
		103: {{ForwardID: 103, NodeID: 2, Port: 22001}},
	}
	s := BuildSnapshot(in)
	down := filterSegmentsByForward(s.Segments, 103)[0]
	if len(down.Entry.Addresses) != 2 || !containsString(down.Entry.Addresses, "198.51.100.8") || !containsString(down.Entry.Addresses, "2001:db8::8") {
		t.Fatalf("UDP wildcard :: should expose both families: %+v", down.Entry)
	}
	v6Up := filterSegmentsByForward(s.Segments, 1)[0]
	if v6Up.LinkState != LinkTerminal || len(s.Links) != 1 {
		t.Fatalf("IPv4 TCP wildcard must not cover IPv6 TCP listener: %+v links=%+v", v6Up, s.Links)
	}
	v4Up := filterSegmentsByForward(s.Segments, 2)[0]
	if v4Up.LinkState != LinkLinked || s.Links[0].EntryID != "f103-n2-p22001" {
		t.Fatalf("IPv4 TCP wildcard must link IPv4 entry: %+v links=%+v", v4Up, s.Links)
	}

	// The same IPv6 target does link when the upstream port is UDP-only.
	in.Ports[1] = []EntryPort{{ForwardID: 1, NodeID: 1, Port: 31001, Protocol: "udp-only"}}
	udp := BuildSnapshot(in)
	udpV6 := filterSegmentsByForward(udp.Segments, 1)[0]
	if udpV6.LinkState != LinkLinked || udpV6.TCPSupported {
		t.Fatalf("UDP wildcard :: should link IPv6 only for UDP: %+v", udpV6)
	}
}

func TestBuildSnapshotSpecificListenAddressDoesNotExpandNodeAddresses(t *testing.T) {
	in := baseInput()
	in.Nodes = map[int64]Node{
		1: {ID: 1, Name: "src", Status: 1, ServerIP: "192.0.2.1", ServerIPv4: "192.0.2.1"},
		2: {ID: 2, Name: "dst", Status: 1, ServerIP: "198.51.100.8", ServerIPv4: "198.51.100.8", TCPListenAddr: "127.0.0.1", UDPListenAddr: "127.0.0.1"},
	}
	in.Forwards = []Forward{
		{ID: 1, UserID: 1, Name: "up", TunnelID: 10, RemoteAddr: "198.51.100.8:22001", Status: 1},
		{ID: 103, UserID: 1, Name: "down", TunnelID: 11, RemoteAddr: "203.0.113.9:443", Status: 1},
	}
	in.Ports = map[int64][]EntryPort{
		1:   {{ForwardID: 1, NodeID: 1, Port: 31001}},
		103: {{ForwardID: 103, NodeID: 2, Port: 22001}},
	}
	s := BuildSnapshot(in)
	down := filterSegmentsByForward(s.Segments, 103)[0]
	if len(down.Entry.Addresses) != 1 || down.Entry.Addresses[0] != "127.0.0.1" {
		t.Fatalf("specific listen address must not expand server addresses: %+v", down.Entry)
	}
	if up := filterSegmentsByForward(s.Segments, 1)[0]; up.LinkState != LinkTerminal || len(s.Links) != 0 {
		t.Fatalf("target not bound by specific listener must not link: %+v links=%+v", up, s.Links)
	}
}
