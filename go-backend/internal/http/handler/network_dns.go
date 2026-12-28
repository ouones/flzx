package handler

import (
	"context"
	"fmt"
	"net"
	"net/netip"
	"sort"
	"strconv"
	"strings"

	"go-backend/internal/store/model"
)

type networkLookupResult struct {
	ips []string
	err error
}

// networkResolver resolves snapshot target names with the same owner-scoped
// validation and runtime DNS fallback snapshot used by forward rendering.
type networkResolver struct {
	h             *Handler
	owners        map[int64]*model.User
	dns           realmRenderDNS
	disabled      bool
	adminCache    map[string]networkLookupResult
	seenByForward map[int64]map[string]struct{}
}

func (h *Handler) newNetworkResolver(forwards []model.NetworkForward) (*networkResolver, error) {
	ids := make([]int64, 0)
	seenIDs := make(map[int64]struct{})
	for _, f := range forwards {
		if _, ok := seenIDs[f.UserID]; ok {
			continue
		}
		seenIDs[f.UserID] = struct{}{}
		ids = append(ids, f.UserID)
	}
	owners, err := h.repo.GetUsersByIDs(ids)
	if err != nil {
		return nil, err
	}
	r := &networkResolver{
		h:             h,
		owners:        owners,
		disabled:      DisableSafeRemoteAddrCheckForTesting,
		adminCache:    make(map[string]networkLookupResult),
		seenByForward: make(map[int64]map[string]struct{}),
	}
	if !r.disabled {
		r.dns = h.realmDNS.forRender(h.lookupForwardIPs)
	}
	return r, nil
}

func (r *networkResolver) resolve(ctx context.Context, forwardID, ownerUserID int64, host string, port int) ([]string, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	owner := r.owners[ownerUserID]
	if owner == nil {
		return nil, fmt.Errorf("转发所属用户不存在")
	}
	// Administrators own targets without ordinary-user public address checks.
	if owner.RoleID == 0 {
		key := strings.ToLower(host)
		if cached, ok := r.adminCache[key]; ok {
			return cached.ips, cached.err
		}
		ips, err := r.h.lookupForwardIPs(host)
		var out []string
		if err == nil {
			out = normalizeResolvedIPStrings(ips)
		}
		r.adminCache[key] = networkLookupResult{ips: out, err: err}
		return out, err
	}

	lookup := r.h.lookupForwardIPs
	if !r.disabled {
		lookup = r.dns.lookup
	}
	ips, err := lookup(host)
	if err != nil || len(ips) == 0 {
		if err == nil {
			err = fmt.Errorf("no DNS answer")
		}
		return nil, fmt.Errorf("无法解析目标地址 %q: %w", host, err)
	}

	out := make([]string, 0, len(ips))
	outSeen := make(map[string]struct{}, len(ips))
	targets := make([]string, 0, len(ips))
	targetSeen := make(map[string]struct{}, len(ips))
	for _, ip := range ips {
		addr, ok := netip.AddrFromSlice(ip)
		if !ok {
			return nil, fmt.Errorf("目标地址解析结果无效")
		}
		addr = addr.Unmap()
		if !r.disabled && !isPublicForwardIP(ip) {
			return nil, fmt.Errorf("普通用户的目标地址 %q 不允许指向本机、内网或特殊用途地址", net.JoinHostPort(host, strconv.Itoa(port)))
		}
		text := addr.String()
		if _, ok := outSeen[text]; !ok {
			outSeen[text] = struct{}{}
			out = append(out, text)
		}
		if r.disabled {
			continue
		}
		target := net.JoinHostPort(text, strconv.Itoa(port))
		if _, ok := targetSeen[target]; !ok {
			targetSeen[target] = struct{}{}
			targets = append(targets, target)
		}
	}
	if len(out) == 0 {
		return nil, fmt.Errorf("无法解析目标地址 %q", host)
	}
	if !r.disabled {
		seen := r.seenByForward[forwardID]
		if seen == nil {
			seen = make(map[string]struct{})
			r.seenByForward[forwardID] = seen
		}
		added := 0
		for _, target := range targets {
			if _, ok := seen[target]; !ok {
				added++
			}
		}
		if len(seen)+added > maxForwardResolvedIPs {
			return nil, fmt.Errorf("目标地址解析结果数量超过上限 (%d)", maxForwardResolvedIPs)
		}
		for _, target := range targets {
			seen[target] = struct{}{}
		}
	}
	sort.Strings(out)
	return out, nil
}

func normalizeResolvedIPStrings(ips []net.IP) []string {
	out := make([]string, 0, len(ips))
	seen := make(map[string]struct{}, len(ips))
	for _, ip := range ips {
		addr, ok := netip.AddrFromSlice(ip)
		if !ok {
			continue
		}
		text := addr.Unmap().String()
		if _, ok := seen[text]; ok {
			continue
		}
		seen[text] = struct{}{}
		out = append(out, text)
	}
	sort.Strings(out)
	return out
}
