package geo

import (
	"net/netip"
	"os"
	"path/filepath"
	"testing"
)

func sampleDB(t *testing.T) *DB {
	t.Helper()
	db, err := Open(filepath.Join("testdata", "sample.mmdb"))
	if err != nil {
		t.Fatalf("open sample mmdb: %v", err)
	}
	t.Cleanup(func() { _ = db.Close() })
	return db
}

func TestLookupCountryAndSpecialAddresses(t *testing.T) {
	db := sampleDB(t)
	cases := []struct {
		addr string
		want Location
	}{
		{"203.0.113.10", Location{CountryCode: "HK", CountrySource: SourceAuto}},
		{"198.51.100.12", Location{CountryCode: "JP", CountrySource: SourceAuto}},
		{"198.51.100.33", Location{CountryCode: "US", CountrySource: SourceAuto}},
		{"198.51.100.17", Location{CountryCode: "SG", CountrySource: SourceAuto}},
		{"2001:db8:2::1", Location{CountryCode: "US", CountrySource: SourceAuto}},
		{"::ffff:203.0.113.10", Location{CountryCode: "HK", CountrySource: SourceAuto}},
		{"8.8.8.8", Location{CountrySource: SourceUnknown}},
		{"10.0.0.1", Location{CountrySource: SourcePrivate}},
		{"172.16.1.2", Location{CountrySource: SourcePrivate}},
		{"192.168.1.5", Location{CountrySource: SourcePrivate}},
		{"127.0.0.1", Location{CountrySource: SourcePrivate}},
		{"::1", Location{CountrySource: SourcePrivate}},
		{"fc00::1", Location{CountrySource: SourcePrivate}},
		{"fe80::1", Location{CountrySource: SourcePrivate}},
	}
	for _, tc := range cases {
		got := db.Lookup(netip.MustParseAddr(tc.addr))
		if got != tc.want {
			t.Errorf("Lookup(%s) = %+v, want %+v", tc.addr, got, tc.want)
		}
		if host := db.LookupHost(tc.addr); host != tc.want {
			t.Errorf("LookupHost(%s) = %+v, want %+v", tc.addr, host, tc.want)
		}
	}
	if got := db.LookupHost("node.example.com:443"); got != (Location{CountrySource: SourceUnknown}) {
		t.Fatalf("domain lookup = %+v, want unknown", got)
	}
	if got := db.LookupHost("[2001:db8:2::1]:443"); got != (Location{CountryCode: "US", CountrySource: SourceAuto}) {
		t.Fatalf("IPv6 host lookup = %+v, want US", got)
	}
}

func TestLoadMissingOrBrokenDatabaseDegradesToUnknown(t *testing.T) {
	missing := Load(filepath.Join(t.TempDir(), "missing.mmdb"))
	if got := missing.Lookup(netip.MustParseAddr("203.0.113.10")); got != (Location{CountrySource: SourceUnknown}) {
		t.Fatalf("missing db lookup = %+v", got)
	}
	if got := missing.Lookup(netip.MustParseAddr("10.0.0.1")); got != (Location{CountrySource: SourcePrivate}) {
		t.Fatalf("missing db private lookup = %+v", got)
	}
	brokenPath := filepath.Join(t.TempDir(), "broken.mmdb")
	if err := os.WriteFile(brokenPath, []byte("not an mmdb"), 0o600); err != nil {
		t.Fatal(err)
	}
	broken := Load(brokenPath)
	if got := broken.Lookup(netip.MustParseAddr("203.0.113.10")); got != (Location{CountrySource: SourceUnknown}) {
		t.Fatalf("broken db lookup = %+v", got)
	}
}

func TestCountryOverrideValidation(t *testing.T) {
	for input, want := range map[string]string{
		"":     "",
		"  ":   "",
		"us":   "US",
		" HK ": "HK",
		"sg":   "SG",
		"DE":   "DE",
	} {
		got, err := NormalizeCountryOverride(input)
		if err != nil || got != want {
			t.Errorf("NormalizeCountryOverride(%q) = %q, %v; want %q", input, got, err, want)
		}
	}
	for _, input := range []string{"USA", "ZZ", "CN-HK", "12", "U", "U1", "香港"} {
		if got, err := NormalizeCountryOverride(input); err == nil {
			t.Errorf("NormalizeCountryOverride(%q) = %q, want error", input, got)
		}
	}
}

func TestResolveNodePrimaryAddressAndManualOverride(t *testing.T) {
	db := sampleDB(t)
	cases := []struct {
		name     string
		override string
		addrs    NodeAddresses
		want     Location
	}{
		{
			name:     "manual wins over address",
			override: "us",
			addrs:    NodeAddresses{IPv4: "203.0.113.10", IPv6: "2001:db8:2::1", Generic: "198.51.100.12"},
			want:     Location{CountryCode: "US", CountrySource: SourceManual},
		},
		{
			name:  "ipv4 first",
			addrs: NodeAddresses{IPv4: "203.0.113.10", IPv6: "2001:db8:2::1", Generic: "198.51.100.12"},
			want:  Location{CountryCode: "HK", CountrySource: SourceAuto},
		},
		{
			name:  "ipv6 second",
			addrs: NodeAddresses{IPv6: "2001:db8:2::1", Generic: "198.51.100.12"},
			want:  Location{CountryCode: "US", CountrySource: SourceAuto},
		},
		{
			name:  "generic third",
			addrs: NodeAddresses{Generic: "198.51.100.12"},
			want:  Location{CountryCode: "JP", CountrySource: SourceAuto},
		},
		{
			name:  "private generic",
			addrs: NodeAddresses{Generic: "192.168.1.2"},
			want:  Location{CountrySource: SourcePrivate},
		},
		{
			name:  "domain generic unknown",
			addrs: NodeAddresses{Generic: "relay.example.com"},
			want:  Location{CountrySource: SourceUnknown},
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := ResolveNode(db, tc.override, tc.addrs); got != tc.want {
				t.Fatalf("ResolveNode = %+v, want %+v", got, tc.want)
			}
		})
	}
}

func TestAddressIndexAppliesManualCorrectionOnlyWhenUnambiguous(t *testing.T) {
	db := sampleDB(t)
	index := NewAddressIndex(db, []Owner{
		{NodeID: 1, Override: "US", Addresses: []string{"203.0.113.10", "2001:db8:1::1"}},
		{NodeID: 2, Override: "", Addresses: []string{"198.51.100.12"}},
		{NodeID: 3, Override: "SG", Addresses: []string{"198.51.100.33"}},
		{NodeID: 4, Override: "DE", Addresses: []string{"198.51.100.33"}},
	})

	if got := index.ResolveHost("203.0.113.10"); got != (Location{CountryCode: "US", CountrySource: SourceManual}) {
		t.Fatalf("unique corrected target = %+v, want manual US", got)
	}
	if got := index.ResolveEntry("203.0.113.10", 1); got != (Location{CountryCode: "US", CountrySource: SourceManual}) {
		t.Fatalf("explicit entry = %+v, want manual US", got)
	}
	if got := index.ResolveHost("198.51.100.12"); got != (Location{CountryCode: "JP", CountrySource: SourceAuto}) {
		t.Fatalf("auto target = %+v, want auto JP", got)
	}
	// Two servers share this address with different manual values: neither may spread.
	if got := index.ResolveHost("198.51.100.33"); got != (Location{CountryCode: "US", CountrySource: SourceAuto}) {
		t.Fatalf("shared target = %+v, want auto US", got)
	}
	// Latest correction for a unique address is used; other addresses stay unchanged.
	if got := index.ResolveHost("198.51.100.17"); got != (Location{CountryCode: "SG", CountrySource: SourceAuto}) {
		t.Fatalf("unrelated target = %+v, want auto SG", got)
	}
	if got := index.ResolveHost("10.0.0.8"); got != (Location{CountrySource: SourcePrivate}) {
		t.Fatalf("private host = %+v, want private", got)
	}
	if got := index.ResolveHost("node.example.com"); got != (Location{CountrySource: SourceUnknown}) {
		t.Fatalf("domain host = %+v, want unknown", got)
	}
}
