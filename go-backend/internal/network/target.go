package network

import (
	"fmt"
	"net/netip"
	"strconv"
	"strings"
)

// TargetAddress is one configured forwarding target normalized to an IPv4 or
// IPv6 literal with an explicit port. IPv6 targets always use brackets.
type TargetAddress struct {
	Host       string
	Port       int
	Normalized string
}

// SplitTargets splits a multi-target string by commas, CR and LF while
// trimming whitespace and dropping empty entries.
func SplitTargets(raw string) []string {
	raw = strings.ReplaceAll(raw, "\r", ",")
	raw = strings.ReplaceAll(raw, "\n", ",")
	parts := strings.Split(raw, ",")
	out := make([]string, 0, len(parts))
	for _, part := range parts {
		part = strings.TrimSpace(part)
		if part != "" {
			out = append(out, part)
		}
	}
	return out
}

// ParseTargetAddress strictly parses a single forwarding target as IPv4:port
// or [IPv6]:port. Domains, missing or out-of-range ports and unbracketed IPv6
// targets are rejected.
func ParseTargetAddress(raw string) (TargetAddress, error) {
	target := strings.TrimSpace(raw)
	if target == "" {
		return TargetAddress{}, fmt.Errorf("目标地址不能为空")
	}
	if strings.ContainsAny(target, " \t\r\n") {
		return TargetAddress{}, fmt.Errorf("目标地址 %q 格式错误，应为 IPv4:端口 或 [IPv6]:端口", target)
	}
	var addrPart, portPart string
	bracketed := false
	if strings.HasPrefix(target, "[") {
		bracketed = true
		end := strings.Index(target, "]")
		if end <= 1 {
			return TargetAddress{}, fmt.Errorf("目标地址 %q 的 IPv6 方括号格式错误", target)
		}
		rest := target[end+1:]
		if rest == "" {
			return TargetAddress{}, fmt.Errorf("目标地址 %q 缺少端口，应为 [IPv6]:端口", target)
		}
		if !strings.HasPrefix(rest, ":") {
			return TargetAddress{}, fmt.Errorf("目标地址 %q 格式错误，应为 [IPv6]:端口", target)
		}
		addrPart = target[1:end]
		portPart = rest[1:]
	} else {
		if strings.ContainsAny(target, "[]") {
			return TargetAddress{}, fmt.Errorf("目标地址 %q 方括号格式错误，应为 IPv4:端口 或 [IPv6]:端口", target)
		}
		if strings.Count(target, ":") != 1 {
			if strings.Contains(target, ":") {
				return TargetAddress{}, fmt.Errorf("IPv6 目标地址 %q 必须使用方括号，例如 [2001:db8::1]:443", target)
			}
			return TargetAddress{}, fmt.Errorf("目标地址 %q 缺少端口，应为 IPv4:端口 或 [IPv6]:端口", target)
		}
		idx := strings.LastIndex(target, ":")
		addrPart = target[:idx]
		portPart = target[idx+1:]
	}
	if portPart == "" {
		return TargetAddress{}, fmt.Errorf("目标地址 %q 缺少端口，端口必须为 1-65535", target)
	}
	for i := 0; i < len(portPart); i++ {
		if portPart[i] < '0' || portPart[i] > '9' {
			return TargetAddress{}, fmt.Errorf("目标地址 %q 端口格式错误，端口必须为 1-65535", target)
		}
	}
	portNumber, convErr := strconv.Atoi(portPart)
	if convErr != nil || portNumber < 1 || portNumber > 65535 {
		return TargetAddress{}, fmt.Errorf("目标地址 %q 端口必须在 1-65535 范围内", target)
	}
	addr, parseErr := netip.ParseAddr(addrPart)
	if parseErr != nil {
		if strings.Contains(addrPart, ":") {
			return TargetAddress{}, fmt.Errorf("目标地址 %q 的 IPv6 地址无效", target)
		}
		return TargetAddress{}, fmt.Errorf("目标地址 %q 不是有效的 IPv4 或 IPv6 地址，不支持域名", target)
	}
	if addr.Zone() != "" {
		return TargetAddress{}, fmt.Errorf("目标地址 %q 不支持 IPv6 区域标识", target)
	}
	if bracketed && !addr.Is6() {
		return TargetAddress{}, fmt.Errorf("目标地址 %q 方括号中必须为 IPv6 地址", target)
	}
	if !bracketed && !addr.Is4() {
		return TargetAddress{}, fmt.Errorf("IPv6 目标地址 %q 必须使用方括号，例如 [2001:db8::1]:443", target)
	}
	addr = addr.Unmap()
	host := addr.String()
	normalized := host + ":" + strconv.Itoa(portNumber)
	if addr.Is6() {
		normalized = "[" + host + "]:" + strconv.Itoa(portNumber)
	}
	return TargetAddress{Host: host, Port: portNumber, Normalized: normalized}, nil
}

// NormalizeTargetList validates every target in a comma/newline separated list
// and returns the canonical comma-separated list in the original order.
func NormalizeTargetList(raw string) (string, error) {
	parts := SplitTargets(raw)
	if len(parts) == 0 {
		return "", fmt.Errorf("目标地址不能为空")
	}
	targets := make([]string, 0, len(parts))
	for _, part := range parts {
		parsed, err := ParseTargetAddress(part)
		if err != nil {
			return "", err
		}
		targets = append(targets, parsed.Normalized)
	}
	return strings.Join(targets, ","), nil
}
