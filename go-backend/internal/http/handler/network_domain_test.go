package handler

import (
	"context"
	"encoding/json"
	"net"
	"net/http"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"go-backend/internal/authtest"
	"go-backend/internal/network"
)

type controlledLookup struct {
	mu  sync.Mutex
	ips []net.IP
	err error
}

func (c *controlledLookup) set(ips []net.IP, err error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.ips = ips
	c.err = err
}

func (c *controlledLookup) lookup(string) ([]net.IP, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.err != nil {
		return nil, c.err
	}
	return c.ips, nil
}

type networkDomainFixture struct {
	t          *testing.T
	router     http.Handler
	h          *Handler
	secret     string
	adminToken string
	userToken  string

	nodeHK     int64
	nodeJP     int64
	nodeUS     int64
	nodeHidden int64
	nodeAdmin  int64

	tunnelHK     int64
	tunnelJP     int64
	tunnelUS     int64
	tunnelHidden int64
	tunnelAdmin  int64
}

func (f *networkDomainFixture) exec(query string, args ...any) {
	f.t.Helper()
	if err := f.h.repo.DB().Exec(query, args...).Error; err != nil {
		f.t.Fatalf("exec %q: %v", query, err)
	}
}

func (f *networkDomainFixture) lastID() int64 {
	f.t.Helper()
	var id int64
	if err := f.h.repo.DB().Raw("SELECT last_insert_rowid()").Row().Scan(&id); err != nil || id <= 0 {
		f.t.Fatalf("read last_insert_rowid: id=%d err=%v", id, err)
	}
	return id
}

func (f *networkDomainFixture) addForward(userID int64, userName, name string, tunnelID int64, remote string, nodeID int64, port int) int64 {
	f.t.Helper()
	now := time.Now().UnixMilli()
	f.exec(`INSERT INTO forward(user_id, user_name, name, tunnel_id, remote_addr, strategy, in_flow, out_flow, created_time, updated_time, status, inx) VALUES(?, ?, ?, ?, ?, 'round', 0, 0, ?, ?, 1, 0)`, userID, userName, name, tunnelID, remote, now, now)
	id := f.lastID()
	f.exec(`INSERT INTO forward_port(forward_id, node_id, port) VALUES(?, ?, ?)`, id, nodeID, port)
	return id
}

func (f *networkDomainFixture) setLookup(lookup func(string) ([]net.IP, error)) {
	f.t.Helper()
	f.h.forwardLookup = lookup
}

func (f *networkDomainFixture) segment(snapshot network.Snapshot, forwardID int64) []network.Segment {
	f.t.Helper()
	out := make([]network.Segment, 0)
	for _, seg := range snapshot.Segments {
		if seg.ForwardID == forwardID {
			out = append(out, seg)
		}
	}
	return out
}

func (f *networkDomainFixture) linkEntry(snapshot network.Snapshot, forwardID int64) string {
	f.t.Helper()
	segs := f.segment(snapshot, forwardID)
	if len(segs) == 0 {
		f.t.Fatalf("forward %d has no segment", forwardID)
	}
	for _, seg := range segs {
		if seg.LinkState != network.LinkLinked {
			continue
		}
		for _, link := range snapshot.Links {
			if link.UpstreamSegmentID == seg.ID {
				return link.EntryID
			}
		}
	}
	return ""
}

func newNetworkDomainFixture(t *testing.T) *networkDomainFixture {
	t.Helper()
	t.Setenv("FLZX_GEO_DB_PATH", filepath.Join(t.TempDir(), "missing.mmdb"))
	prevDisable := DisableSafeRemoteAddrCheckForTesting
	DisableSafeRemoteAddrCheckForTesting = false
	t.Cleanup(func() { DisableSafeRemoteAddrCheckForTesting = prevDisable })

	router, h, r, secret := setupUsersTestRouter(t)
	h.wsServer = nil
	now := time.Now().UnixMilli()
	f := &networkDomainFixture{t: t, router: router, h: h, secret: secret}

	f.exec(`
		INSERT INTO user(id, user, pwd, role_id, exp_time, flow, in_flow, out_flow, flow_reset_time, num, created_time, updated_time, status)
		VALUES(2, 'alice_domain', 'unused', 1, 2727251700000, 99999, 0, 0, 1, 99999, ?, ?, 1)
	`, now, now)
	var err error
	f.adminToken, err = authtest.Session(r, 1, secret)
	if err != nil {
		t.Fatalf("admin token: %v", err)
	}
	f.userToken, err = authtest.Session(r, 2, secret)
	if err != nil {
		t.Fatalf("user token: %v", err)
	}

	insertNode := func(name, ip, ipv6 string, override any) int64 {
		f.exec(`
			INSERT INTO node(name, secret, server_ip, server_ip_v4, server_ip_v6, port, interface_name, version, created_time, updated_time, status, tcp_listen_addr, udp_listen_addr, inx, country_override)
			VALUES(?, ?, ?, ?, ?, '30000-39999', '', 'v1', ?, ?, 1, '[::]', '[::]', 0, ?)
		`, name, name+"-secret", ip, ip, ipv6, now, now, override)
		return f.lastID()
	}
	f.nodeHK = insertNode("domain-hk", "192.0.2.10", "", nil)
	f.nodeJP = insertNode("domain-jp", "198.51.100.8", "2001:db8::8", nil)
	f.nodeUS = insertNode("domain-us", "203.0.113.9", "", nil)
	f.nodeHidden = insertNode("hidden-admin-node", "203.0.113.30", "", "US")
	f.nodeAdmin = insertNode("admin-entry", "192.0.2.50", "", nil)

	insertTunnel := func(name string, nodeID int64) int64 {
		f.exec(`
			INSERT INTO tunnel(name, traffic_ratio, type, flow, created_time, updated_time, status, in_ip, inx)
			VALUES(?, 1.0, 1, 99999, ?, ?, 1, NULL, 0)
		`, name, now, now)
		id := f.lastID()
		f.exec(`INSERT INTO chain_tunnel(tunnel_id, chain_type, node_id, port, strategy, inx, protocol) VALUES(?, '1', ?, NULL, 'round', 1, '')`, id, nodeID)
		return id
	}
	f.tunnelHK = insertTunnel("domain-hk-tunnel", f.nodeHK)
	f.tunnelJP = insertTunnel("domain-jp-tunnel", f.nodeJP)
	f.tunnelUS = insertTunnel("domain-us-tunnel", f.nodeUS)
	f.tunnelHidden = insertTunnel("hidden-admin-tunnel", f.nodeHidden)
	f.tunnelAdmin = insertTunnel("admin-entry-tunnel", f.nodeAdmin)

	for _, tunnelID := range []int64{f.tunnelHK, f.tunnelJP, f.tunnelUS} {
		f.exec(`
			INSERT INTO user_tunnel(user_id, tunnel_id, num, flow, in_flow, out_flow, flow_reset_time, exp_time, status)
			VALUES(2, ?, 10, 99999, 0, 0, 1, 2727251700000, 1)
		`, tunnelID)
	}
	return f
}

func TestNetworkSnapshotNeverResolvesTargetsAndKeepsStoredRules(t *testing.T) {
	f := newNetworkDomainFixture(t)
	adminLegacy := f.addForward(1, "admin_user", "admin legacy domain", f.tunnelAdmin, "admin.local:443", f.nodeAdmin, 31001)
	userPrivate := f.addForward(2, "alice_domain", "user private ip", f.tunnelHK, "10.0.0.8:443", f.nodeHK, 31002)
	userIPv6 := f.addForward(2, "alice_domain", "user ipv6", f.tunnelHK, "[2001:DB8::77]:443", f.nodeHK, 31003)

	lookupCalled := false
	f.setLookup(func(host string) ([]net.IP, error) {
		lookupCalled = true
		return []net.IP{net.ParseIP("198.51.100.40")}, nil
	})

	adminSnapshot, err := f.h.buildNetworkSnapshot(1, 0, nil)
	if err != nil {
		t.Fatalf("admin snapshot: %v", err)
	}
	if lookupCalled {
		t.Fatal("snapshot must not resolve forwarding targets")
	}
	legacy := f.segment(adminSnapshot, adminLegacy)
	if len(legacy) != 1 || legacy[0].Target.IP != "" || legacy[0].LinkState != network.LinkUnresolved {
		t.Fatalf("legacy domain target must stay visible unresolved: %+v", legacy)
	}
	private := f.segment(adminSnapshot, userPrivate)
	if len(private) != 1 || private[0].Target.Host != "10.0.0.8" || private[0].Target.IP != "10.0.0.8" {
		t.Fatalf("stored private IP target must be read without resolution: %+v", private)
	}
	ipv6 := f.segment(adminSnapshot, userIPv6)
	if len(ipv6) != 1 || ipv6[0].Target.Host != "2001:db8::77" || ipv6[0].Target.Raw != "[2001:db8::77]:443" {
		t.Fatalf("stored IPv6 target must be canonical in snapshot: %+v", ipv6)
	}

	userSnapshot, err := f.h.buildNetworkSnapshot(2, 1, nil)
	if err != nil {
		t.Fatalf("user snapshot: %v", err)
	}
	if segs := f.segment(userSnapshot, adminLegacy); len(segs) != 0 {
		t.Fatalf("normal user snapshot leaked admin rule: %+v", segs)
	}
	var stored string
	if err := f.h.repo.DB().Raw(`SELECT remote_addr FROM forward WHERE id = ?`, userIPv6).Row().Scan(&stored); err != nil || stored != "[2001:DB8::77]:443" {
		t.Fatalf("snapshot lookup rewrote stored rule target: %q err=%v", stored, err)
	}
}

func TestNetworkSnapshotIPRevisionStableAndChangesOnTargetChange(t *testing.T) {
	f := newNetworkDomainFixture(t)
	up := f.addForward(2, "alice_domain", "ip upstream", f.tunnelHK, "198.51.100.8:22001", f.nodeHK, 31101)
	jpDown := f.addForward(2, "alice_domain", "jp downstream", f.tunnelJP, "203.0.113.9:443", f.nodeJP, 22001)
	f.addForward(2, "alice_domain", "us downstream", f.tunnelUS, "203.0.113.9:443", f.nodeUS, 22001)

	snapshot := func() network.Snapshot {
		t.Helper()
		s, err := f.h.buildNetworkSnapshot(2, 1, nil)
		if err != nil {
			t.Fatalf("snapshot: %v", err)
		}
		return s
	}
	s1 := snapshot()
	entryJP := "f" + strconv.FormatInt(jpDown, 10) + "-n" + strconv.FormatInt(f.nodeJP, 10) + "-p22001"
	if got := f.linkEntry(s1, up); got != entryJP {
		t.Fatalf("expected link to %s, got %q", entryJP, got)
	}
	seg1 := f.segment(s1, up)[0]
	if seg1.Target.Host != "198.51.100.8" || seg1.Target.Raw != "198.51.100.8:22001" || seg1.Target.IP != "198.51.100.8" || seg1.Target.Kind != "ip" {
		t.Fatalf("IP target metadata mismatch: %+v", seg1.Target)
	}
	s2 := snapshot()
	if s2.Revision != s1.Revision {
		t.Fatalf("unchanged snapshot must keep revision stable: %q vs %q", s2.Revision, s1.Revision)
	}

	// Changing the target revokes the old relation and links the new entry.
	if err := f.h.repo.UpdateForward(up, "ip upstream", f.tunnelHK, "203.0.113.9:22001", "round", time.Now().UnixMilli(), 0, 0, 0); err != nil {
		t.Fatalf("update target: %v", err)
	}
	targetUpdated := snapshot()
	entryUS := "f" + strconv.FormatInt(f.nodeUS, 10) + "-n" + strconv.FormatInt(f.nodeUS, 10) + "-p22001"
	_ = entryUS
	if got := f.linkEntry(targetUpdated, up); got == entryJP || got == "" {
		t.Fatalf("target change must revoke old relation and link new entry, got %q", got)
	}
	if targetUpdated.Revision == s1.Revision {
		t.Fatalf("target change must change revision")
	}
}

func TestNetworkSnapshotHiddenHiddenNodeGeoAndLinkStayHidden(t *testing.T) {
	f := newNetworkDomainFixture(t)
	hiddenForward := f.addForward(1, "admin_user", "hidden admin rule", f.tunnelHidden, "8.8.8.8:443", f.nodeHidden, 22001)
	visibleForward := f.addForward(2, "alice_domain", "alice target", f.tunnelHK, "203.0.113.30:22001", f.nodeHK, 31201)

	s, err := f.h.buildNetworkSnapshot(2, 1, nil)
	if err != nil {
		t.Fatal(err)
	}
	seg := f.segment(s, visibleForward)[0]
	if len(s.Links) != 0 || seg.LinkState == network.LinkLinked {
		t.Fatalf("visible rule must not link to hidden admin entry: %+v links=%+v", seg, s.Links)
	}
	if seg.Target.NodeID != nil || seg.Target.CountrySource == "manual" || seg.Target.CountryCode == "US" {
		t.Fatalf("hidden node identity or manual region leaked: %+v", seg.Target)
	}
	if len(s.Nodes) != 1 || s.Nodes[0].ID != f.nodeHK {
		t.Fatalf("hidden node included in visible nodes: %+v", s.Nodes)
	}
	raw, _ := json.Marshal(s)
	if strings.Contains(string(raw), "hidden-admin-node") || strings.Contains(string(raw), "hidden admin rule") || strings.Contains(string(raw), "hidden-admin-tunnel") {
		t.Fatalf("visible snapshot leaked hidden server/rule metadata: %s", raw)
	}

	adminSnapshot, err := f.h.buildNetworkSnapshot(1, 0, nil)
	if err != nil {
		t.Fatal(err)
	}
	if got := f.linkEntry(adminSnapshot, visibleForward); got != "f"+strconv.FormatInt(hiddenForward, 10)+"-n"+strconv.FormatInt(f.nodeHidden, 10)+"-p22001" {
		t.Fatalf("admin snapshot should still link visible rule to hidden entry, got %q", got)
	}
	adminSeg := f.segment(adminSnapshot, visibleForward)[0]
	if adminSeg.Target.NodeID == nil || *adminSeg.Target.NodeID != f.nodeHidden || adminSeg.Target.CountryCode != "US" || adminSeg.Target.CountrySource != "manual" {
		t.Fatalf("admin target should inherit unique hidden node geo: %+v", adminSeg.Target)
	}
}

func TestNetworkSnapshotRevokedAuthorizationInvalidatesRevisionAndPauses(t *testing.T) {
	f := newNetworkDomainFixture(t)
	f.addForward(2, "alice_domain", "revoke upstream", f.tunnelHK, "198.51.100.8:22001", f.nodeHK, 31301)
	down := f.addForward(2, "alice_domain", "revoke downstream", f.tunnelJP, "203.0.113.9:443", f.nodeJP, 22001)

	snapshotHTTP := func() map[string]interface{} {
		t.Helper()
		out := postJSON(t, f.router, f.userToken, "/api/v1/network/snapshot", map[string]interface{}{})
		if out.Code != 0 {
			t.Fatalf("snapshot failed: code=%d msg=%q", out.Code, out.Msg)
		}
		return out.Data.(map[string]interface{})
	}
	first := snapshotHTTP()
	firstRev := first["revision"].(string)
	if firstRev == "" {
		t.Fatal("missing snapshot revision")
	}
	if len(first["links"].([]interface{})) != 1 {
		t.Fatalf("expected initial link, got %v", first["links"])
	}
	downSegID := ""
	for _, raw := range first["segments"].([]interface{}) {
		seg := raw.(map[string]interface{})
		if contractInt(seg["forwardId"]) == down {
			downSegID = seg["id"].(string)
		}
	}
	if downSegID == "" {
		t.Fatal("downstream segment missing")
	}

	f.exec(`UPDATE user_tunnel SET status = 0 WHERE user_id = 2 AND tunnel_id = ?`, f.tunnelJP)
	revoked := snapshotHTTP()
	if revoked["revision"].(string) == firstRev {
		t.Fatal("revoking tunnel grant must change snapshot revision")
	}
	result := revoked["results"].(map[string]interface{})[downSegID].(map[string]interface{})
	if result["status"] != "paused" || result["latencyMs"] != nil {
		t.Fatalf("revoked grant segment must be paused without value, got %v", result)
	}
	refresh := postJSON(t, f.router, f.userToken, "/api/v1/network/refresh", map[string]interface{}{
		"forwardId": down, "segmentId": downSegID, "revision": firstRev,
	})
	if refresh.Code != 409 {
		t.Fatalf("old revision after revocation must be rejected as stale, got %d %q", refresh.Code, refresh.Msg)
	}

	f.exec(`UPDATE user_tunnel SET status = 1 WHERE user_id = 2 AND tunnel_id = ?`, f.tunnelJP)
	restored := snapshotHTTP()
	if restored["revision"].(string) == revoked["revision"].(string) {
		t.Fatal("restoring grant must change revision")
	}
	if result = restored["results"].(map[string]interface{})[downSegID].(map[string]interface{}); result["status"] != "untested" {
		t.Fatalf("restored grant must wait for fresh value, got %v", result)
	}
}

func contractInt(v interface{}) int64 {
	switch n := v.(type) {
	case float64:
		return int64(n)
	case int64:
		return n
	case int:
		return int64(n)
	default:
		return 0
	}
}

func TestNetworkRefreshUsesIPRuntimeTargetAndRejectsStaleRevision(t *testing.T) {
	f := newNetworkDomainFixture(t)
	forwardID := f.addForward(2, "alice_domain", "refresh ip", f.tunnelHK, "203.0.113.50:22001", f.nodeHK, 31401)

	svc := f.h.ensureLatency()
	svc.now = func() time.Time { return time.UnixMilli(100_000_000) }
	var probes atomic.Int32
	svc.probe = func(context.Context, latencyProbeKey) latencyProbeOutcome {
		probes.Add(1)
		return latencyProbeOutcome{Status: latencyStatusOK, LatencyMs: 12.5, HasLatency: true}
	}

	out := postJSON(t, f.router, f.userToken, "/api/v1/network/snapshot", map[string]interface{}{})
	if out.Code != 0 {
		t.Fatalf("snapshot failed: %d %q", out.Code, out.Msg)
	}
	first := out.Data.(map[string]interface{})
	rev := first["revision"].(string)
	segID := "f" + strconv.FormatInt(forwardID, 10) + "-n" + strconv.FormatInt(f.nodeHK, 10) + "-p31401-t0-ip:203.0.113.50:22001"
	found := false
	for _, raw := range first["segments"].([]interface{}) {
		if raw.(map[string]interface{})["id"] == segID {
			found = true
		}
	}
	if !found {
		t.Fatalf("segment %s missing in %v", segID, first["segments"])
	}

	out = postJSON(t, f.router, f.userToken, "/api/v1/network/refresh", map[string]interface{}{
		"forwardId": forwardID, "segmentId": segID, "revision": rev,
	})
	if out.Code != 0 {
		t.Fatalf("refresh failed: code=%d msg=%q", out.Code, out.Msg)
	}
	result := out.Data.(map[string]interface{})["result"].(map[string]interface{})
	if result["status"] != latencyStatusOK || result["latencyMs"] != 12.5 || probes.Load() != 1 {
		t.Fatalf("unexpected refresh result=%v probes=%d", result, probes.Load())
	}

	// Changing the stored target changes the revision and makes the old one stale.
	if err := f.h.repo.UpdateForward(forwardID, "refresh ip", f.tunnelHK, "203.0.113.51:22001", "round", time.Now().UnixMilli(), 0, 0, 0); err != nil {
		t.Fatalf("update target: %v", err)
	}
	out = postJSON(t, f.router, f.userToken, "/api/v1/network/refresh", map[string]interface{}{
		"forwardId": forwardID, "segmentId": segID, "revision": rev,
	})
	if out.Code != 409 {
		t.Fatalf("refresh with stale revision must be rejected, got code=%d msg=%q", out.Code, out.Msg)
	}
	if probes.Load() != 1 {
		t.Fatalf("stale refresh dispatched a probe: %d", probes.Load())
	}
}
