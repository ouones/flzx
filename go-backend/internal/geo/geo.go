// Package geo resolves IP addresses to countries using a local DB-IP MMDB.
// It never performs network lookups and degrades to unknown when the database
// is missing or damaged so forwarding management stays available.
package geo

import (
	"errors"
	"fmt"
	"log"
	"net"
	"net/netip"
	"strconv"
	"strings"

	"github.com/oschwald/maxminddb-golang/v2"
)

type Source string

const (
	SourceAuto    Source = "auto"
	SourceManual  Source = "manual"
	SourcePrivate Source = "private"
	SourceUnknown Source = "unknown"
)

// Location is the region shown for an address. CountryCode is empty for
// private and unknown addresses; CountrySource explains why.
type Location struct {
	CountryCode   string `json:"countryCode"`
	CountrySource Source `json:"countrySource"`
}

func UnknownLocation() Location {
	return Location{CountrySource: SourceUnknown}
}

func PrivateLocation() Location {
	return Location{CountrySource: SourcePrivate}
}

// Resolver is the small seam used by the network snapshot and other views.
type Resolver interface {
	Lookup(addr netip.Addr) Location
}

// DB is a read-only MMDB country lookup.
type DB struct {
	reader *maxminddb.Reader
}

func Open(path string) (*DB, error) {
	path = strings.TrimSpace(path)
	if path == "" {
		return nil, errors.New("geo database path is empty")
	}
	reader, err := maxminddb.Open(path)
	if err != nil {
		return nil, err
	}
	return &DB{reader: reader}, nil
}

// Load opens a database and returns a working resolver even when the file is
// missing or corrupt. The failure is logged once; callers can keep serving.
func Load(path string) *DB {
	db, err := Open(path)
	if err != nil {
		log.Printf("geo database unavailable path=%q err=%v; location lookups will return unknown", path, err)
		return &DB{}
	}
	return db
}

func (d *DB) Close() error {
	if d == nil || d.reader == nil {
		return nil
	}
	return d.reader.Close()
}

func (d *DB) Available() bool {
	return d != nil && d.reader != nil
}

type countryRecord struct {
	Country struct {
		ISO string `maxminddb:"iso_code"`
	} `maxminddb:"country"`
}

func (d *DB) Lookup(addr netip.Addr) Location {
	if !addr.IsValid() {
		return UnknownLocation()
	}
	addr = addr.Unmap()
	if IsPrivate(addr) {
		return PrivateLocation()
	}
	if d == nil || d.reader == nil {
		return UnknownLocation()
	}
	var rec countryRecord
	if err := d.reader.Lookup(addr).Decode(&rec); err != nil {
		return UnknownLocation()
	}
	code := strings.ToUpper(strings.TrimSpace(rec.Country.ISO))
	if !IsValidCountryCode(code) {
		return UnknownLocation()
	}
	return Location{CountryCode: code, CountrySource: SourceAuto}
}

// LookupHost resolves a bare host, host:port, or [IPv6]:port. Domains are
// deliberately not resolved over the network and report unknown.
func (d *DB) LookupHost(raw string) Location {
	host := NormalizeHost(raw)
	if host == "" {
		return UnknownLocation()
	}
	addr, err := netip.ParseAddr(host)
	if err != nil {
		return UnknownLocation()
	}
	return d.Lookup(addr)
}

// IsPrivate reports addresses that should be labelled 内网 instead of queried.
func IsPrivate(addr netip.Addr) bool {
	if !addr.IsValid() {
		return false
	}
	addr = addr.Unmap()
	if !addr.IsGlobalUnicast() || addr.IsPrivate() || addr.IsLoopback() ||
		addr.IsLinkLocalUnicast() || addr.IsLinkLocalMulticast() ||
		addr.IsUnspecified() || addr.IsMulticast() {
		return true
	}
	if addr.Is4() {
		b := addr.As4()
		// RFC 6598 carrier-grade NAT is not publicly routable.
		if b[0] == 100 && b[1] >= 64 && b[1] <= 127 {
			return true
		}
	}
	return false
}

// NormalizeHost extracts the host portion and canonicalizes IPs. Do not use it
// as a display string; it is only for lookups and map keys.
func NormalizeHost(raw string) string {
	s := strings.TrimSpace(raw)
	if s == "" {
		return ""
	}
	if strings.HasPrefix(s, "[") {
		if end := strings.Index(s, "]"); end > 1 {
			s = s[1:end]
		}
	}
	if addr, err := netip.ParseAddr(s); err == nil {
		return addr.Unmap().String()
	}
	if host, _, err := net.SplitHostPort(s); err == nil {
		host = strings.Trim(host, "[]")
		if addr, err := netip.ParseAddr(host); err == nil {
			return addr.Unmap().String()
		}
		return strings.ToLower(host)
	}
	if colon := strings.LastIndex(s, ":"); colon > 0 && !strings.Contains(s[:colon], ":") {
		if _, err := strconv.Atoi(s[colon+1:]); err == nil {
			return strings.ToLower(strings.TrimSpace(s[:colon]))
		}
	}
	return strings.ToLower(s)
}

func IsValidCountryCode(code string) bool {
	_, ok := validCountryCodes[code]
	return ok
}

var ErrInvalidCountryCode = errors.New("地区代码无效，应为两位 ISO 国家和地区代码")

// NormalizeCountryOverride trims and uppercases manual overrides. Empty means
// automatic detection; non-empty must be a valid region code.
func NormalizeCountryOverride(raw string) (string, error) {
	code := strings.ToUpper(strings.TrimSpace(raw))
	if code == "" {
		return "", nil
	}
	if !IsValidCountryCode(code) {
		return "", fmt.Errorf("%w: %s", ErrInvalidCountryCode, code)
	}
	return code, nil
}

type NodeAddresses struct {
	IPv4    string
	IPv6    string
	Generic string
}

// ResolveNode applies manual override first, then the primary address order
// IPv4 -> IPv6 -> generic address.
func ResolveNode(lookup Resolver, override string, addrs NodeAddresses) Location {
	if code, err := NormalizeCountryOverride(override); err == nil && code != "" {
		return Location{CountryCode: code, CountrySource: SourceManual}
	}
	for _, raw := range []string{addrs.IPv4, addrs.IPv6, addrs.Generic} {
		if strings.TrimSpace(raw) == "" {
			continue
		}
		host := NormalizeHost(raw)
		addr, err := netip.ParseAddr(host)
		if err != nil {
			return UnknownLocation()
		}
		if lookup == nil {
			if IsPrivate(addr) {
				return PrivateLocation()
			}
			return UnknownLocation()
		}
		return lookup.Lookup(addr)
	}
	return UnknownLocation()
}

// Owner describes the addresses belonging to one managed server.
type Owner struct {
	NodeID    int64
	Override  string
	Addresses []string
}

// AddressIndex resolves visible rule addresses while applying a server's
// manual correction only when the address belongs to exactly one server.
type AddressIndex struct {
	lookup         Resolver
	ownersByAddr   map[netip.Addr]map[int64]string
	overrideByNode map[int64]string
}

func NewAddressIndex(lookup Resolver, owners []Owner) *AddressIndex {
	idx := &AddressIndex{
		lookup:         lookup,
		ownersByAddr:   make(map[netip.Addr]map[int64]string),
		overrideByNode: make(map[int64]string),
	}
	for _, owner := range owners {
		code, _ := NormalizeCountryOverride(owner.Override)
		if owner.NodeID != 0 {
			if existing, ok := idx.overrideByNode[owner.NodeID]; !ok || existing == "" {
				idx.overrideByNode[owner.NodeID] = code
			}
		}
		for _, raw := range owner.Addresses {
			host := NormalizeHost(raw)
			addr, err := netip.ParseAddr(host)
			if err != nil || IsPrivate(addr) {
				continue
			}
			byNode := idx.ownersByAddr[addr]
			if byNode == nil {
				byNode = make(map[int64]string)
				idx.ownersByAddr[addr] = byNode
			}
			byNode[owner.NodeID] = code
		}
	}
	return idx
}

// ResolveHost resolves an address or domain. A manual value propagates only
// when exactly one server owns the public IP; shared IPs stay automatic.
func (idx *AddressIndex) ResolveHost(raw string) Location {
	host := NormalizeHost(raw)
	if host == "" {
		return UnknownLocation()
	}
	addr, err := netip.ParseAddr(host)
	if err != nil {
		return UnknownLocation()
	}
	if IsPrivate(addr) {
		return PrivateLocation()
	}
	if idx != nil {
		if byNode := idx.ownersByAddr[addr]; len(byNode) == 1 {
			for _, code := range byNode {
				if code != "" {
					return Location{CountryCode: code, CountrySource: SourceManual}
				}
			}
		}
	}
	if idx == nil || idx.lookup == nil {
		return UnknownLocation()
	}
	return idx.lookup.Lookup(addr)
}

// ResolveEntry resolves a rule entry address. Its owning server is explicit,
// so that server's manual value applies even when the IP is shared.
func (idx *AddressIndex) ResolveEntry(raw string, nodeID int64) Location {
	if idx != nil && nodeID != 0 {
		if code := idx.overrideByNode[nodeID]; code != "" {
			return Location{CountryCode: code, CountrySource: SourceManual}
		}
	}
	return idx.ResolveHost(raw)
}

// NodeOverride returns the normalized manual value stored for a node.
func (idx *AddressIndex) NodeOverride(nodeID int64) string {
	if idx == nil {
		return ""
	}
	return idx.overrideByNode[nodeID]
}

// DisplayName returns the Chinese region name, or 内网 / 未知地区.
func DisplayName(location Location) string {
	if location.CountrySource == SourcePrivate {
		return "内网"
	}
	if code := strings.ToUpper(strings.TrimSpace(location.CountryCode)); code != "" {
		if name, ok := countryNames[code]; ok {
			return name
		}
	}
	return "未知地区"
}
