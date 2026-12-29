package handler

import (
	"net/netip"
	"strconv"
	"strings"

	"go-backend/internal/network"
)

// normalizeForwardRemoteAddr validates every target strictly as IPv4:port or
// [IPv6]:port with the shared network parser and returns the canonical
// comma-separated list, preserving the caller's order.
func normalizeForwardRemoteAddr(addr string) (string, error) {
	if err := validateForwardRemoteAddrBounds(addr); err != nil {
		return "", err
	}
	return network.NormalizeTargetList(addr)
}

// forwardTargets returns the canonical target list for deployment and runtime
// checks. Invalid stored rows are rejected so they are never pushed to nodes.
func forwardTargets(remoteAddr string) ([]string, error) {
	normalized, err := normalizeForwardRemoteAddr(remoteAddr)
	if err != nil {
		return nil, err
	}
	return strings.Split(normalized, ","), nil
}

func parseForwardTarget(raw string) (string, int, string, error) {
	parsed, err := network.ParseTargetAddress(raw)
	if err != nil {
		return "", 0, "", err
	}
	return parsed.Host, parsed.Port, parsed.Normalized, nil
}

// normalizeForwardTargetHost keeps IPv4/IPv6 hosts canonical and falls back to
// a trimmed literal for legacy invalid rows.
func normalizeForwardTargetHost(host string) string {
	host = strings.Trim(strings.TrimSpace(host), "[]")
	if addr, err := netip.ParseAddr(host); err == nil {
		return addr.Unmap().String()
	}
	return strings.ToLower(host)
}

func formatForwardHostPort(host string, port int) string {
	host = normalizeForwardTargetHost(host)
	if host == "" {
		return ""
	}
	if strings.Contains(host, ":") {
		return "[" + host + "]:" + strconv.Itoa(port)
	}
	return host + ":" + strconv.Itoa(port)
}
