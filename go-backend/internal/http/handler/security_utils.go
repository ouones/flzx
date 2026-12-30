package handler

import (
	"errors"
	"fmt"
	"net"
	"net/netip"
	"strconv"
	"strings"
)

const (
	maxForwardRemoteAddrLen = 2048
	maxForwardRemoteTargets = 20
)

func validateForwardRemoteAddrBounds(addr string) error {
	if len(addr) > maxForwardRemoteAddrLen {
		return fmt.Errorf("目标地址长度不能超过 %d 字节", maxForwardRemoteAddrLen)
	}
	parts := splitRemoteParts(addr)
	if len(parts) == 0 {
		return fmt.Errorf("目标地址不能为空")
	}
	if len(parts) > maxForwardRemoteTargets {
		return fmt.Errorf("目标地址数量超过上限 (%d)", maxForwardRemoteTargets)
	}
	return nil
}

// splitRemoteParts splits a multi-address string by commas and newlines.
func splitRemoteParts(addr string) []string {
	addr = strings.ReplaceAll(addr, "\n", ",")
	addr = strings.ReplaceAll(addr, "\r", ",")
	parts := strings.Split(addr, ",")
	out := make([]string, 0, len(parts))
	for _, part := range parts {
		part = strings.TrimSpace(part)
		if part != "" {
			out = append(out, part)
		}
	}
	return out
}

var errForwardRuntimeInvalid = errors.New("invalid forward runtime target")

type forwardRuntimeInvalidError struct {
	msg string
}

func (e forwardRuntimeInvalidError) Error() string { return e.msg }
func (e forwardRuntimeInvalidError) Unwrap() error { return errForwardRuntimeInvalid }

// Validate stored targets and send only canonical IP literals to the
// forwarding engine. This also checks old rules during redeploy and diagnosis.
func prepareForwardForRuntime(forward *forwardRecord) (*forwardRecord, error) {
	if forward == nil {
		return nil, forwardRuntimeInvalidError{msg: "转发不存在"}
	}
	remote, err := normalizeForwardRemoteAddr(forward.RemoteAddr)
	if err != nil {
		return nil, forwardRuntimeInvalidError{msg: err.Error()}
	}
	copy := *forward
	copy.RemoteAddr = remote
	return &copy, nil
}

// normalizeListenIP accepts only a plain IPv4 or IPv6 literal (optionally
// bracketed) and returns its canonical form. Domains, ports, zones and
// unspecified addresses are rejected so rule entries can only bind to an
// actual address of an entry server.
func normalizeListenIP(addr string) (string, error) {
	trimmed := strings.TrimSpace(addr)
	if trimmed == "" {
		return "", nil
	}
	if strings.HasPrefix(trimmed, "[") && strings.HasSuffix(trimmed, "]") {
		trimmed = trimmed[1 : len(trimmed)-1]
	}
	parsed, err := netip.ParseAddr(trimmed)
	if err != nil || parsed.Zone() != "" {
		return "", fmt.Errorf("监听 IP %q 必须是 IPv4 或 IPv6 地址，不能包含端口或域名", addr)
	}
	if parsed.IsUnspecified() {
		return "", fmt.Errorf("监听 IP %q 不能使用未指定地址", addr)
	}
	return parsed.Unmap().String(), nil
}

func validateListenIP(addr string) error {
	_, err := normalizeListenIP(addr)
	return err
}

// Old database rows may still contain host:port. Never let that embedded port
// override the allocated, range-checked forward_port.port.
func forwardListenAddr(addr string, port int) string {
	addr = strings.TrimSpace(addr)
	if host, _, err := net.SplitHostPort(addr); err == nil {
		addr = host
	}
	return net.JoinHostPort(strings.Trim(addr, "[]"), strconv.Itoa(port))
}

// IsValidNodeAddress ensures the address is strictly a host or host:port.
// It explicitly denies schemes (http://, https://), paths (/...), query/fragment
// components, whitespace, malformed hostnames, and non-numeric or out-of-range ports.
func IsValidNodeAddress(addr string) error {
	addr = strings.TrimSpace(addr)
	if addr == "" {
		return fmt.Errorf("服务器地址不能为空")
	}
	if strings.Contains(addr, "://") {
		return fmt.Errorf("address must not contain scheme (e.g. http://)")
	}
	if strings.ContainsAny(addr, "/?# \t\n\r@") {
		return fmt.Errorf("address must not contain path, query, fragment, or whitespace")
	}
	// A bare IPv6 literal contains multiple colons, so net.SplitHostPort treats
	// it as a malformed host:port pair. Accept IP literals before attempting
	// host:port parsing; netip also handles scoped IPv6 addresses.
	if _, err := netip.ParseAddr(addr); err == nil {
		return nil
	}
	if strings.HasPrefix(addr, "[") && strings.HasSuffix(addr, "]") {
		inner := addr[1 : len(addr)-1]
		if ip, err := netip.ParseAddr(inner); err == nil && ip.Is6() {
			return nil
		}
		return fmt.Errorf("invalid address format")
	}

	if strings.Contains(addr, ":") || strings.ContainsAny(addr, "[]") {
		host, portStr, err := net.SplitHostPort(addr)
		if err != nil || host == "" || portStr == "" {
			return fmt.Errorf("invalid address format")
		}
		port, err := strconv.ParseUint(portStr, 10, 16)
		if err != nil || port < 1 || port > 65535 {
			return fmt.Errorf("invalid port in address")
		}
		if strings.HasPrefix(addr, "[") {
			if ip, ipErr := netip.ParseAddr(host); ipErr != nil || !ip.Is6() {
				return fmt.Errorf("invalid IPv6 host in address")
			}
			return nil
		}
		if ip, ipErr := netip.ParseAddr(host); ipErr == nil && ip.Is4() {
			return nil
		}
		if !isValidNodeHostname(host) {
			return fmt.Errorf("invalid host in address")
		}
		return nil
	}

	if !isValidNodeHostname(addr) {
		return fmt.Errorf("invalid address format")
	}
	return nil
}

func isValidNodeHostname(host string) bool {
	trimmed := strings.TrimSuffix(host, ".")
	if trimmed == "" || len(trimmed) > 253 {
		return false
	}
	labels := strings.Split(trimmed, ".")
	for _, label := range labels {
		if !panelHostLabel.MatchString(label) {
			return false
		}
	}
	last := labels[len(labels)-1]
	allDigits := true
	for i := 0; i < len(last); i++ {
		if last[i] < '0' || last[i] > '9' {
			allDigits = false
			break
		}
	}
	return !allDigits
}
