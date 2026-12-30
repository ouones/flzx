package handler

import (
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
