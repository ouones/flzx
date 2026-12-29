package handler

import (
	"context"
	"errors"
	"fmt"
	"net"
	"net/netip"
	"sort"
	"strconv"
	"strings"

	"go-backend/internal/store/model"
	"go-backend/internal/store/repo"
)

type networkResolveKey struct {
	forwardID   int64
	ownerUserID int64
	host        string
	port        int
}

type networkResolveResult struct {
	ips []string
	err error
}

var errNetworkResolveStale = errors.New("network resolution snapshot stale")

type networkLookupResult struct {
	ips []string
	err error
}

// networkResolver resolves snapshot target names with the same owner-scoped
// validation and runtime DNS fallback snapshot used by forward rendering.
type networkResolver struct {
	h             *Handler
	owners        map[int64]*model.User
	disabled      bool
	adminCache    map[string]networkLookupResult
	seenByForward map[int64]map[string]struct{}
	prefetched    map[networkResolveKey]networkResolveResult
	collected     map[networkResolveKey]networkResolveResult
	stale         bool
}

func (h *Handler) newNetworkResolver(forwards []model.NetworkForward) (*networkResolver, error) {
	return h.newNetworkResolverWithRepo(h.repo, forwards, nil)
}

func (h *Handler) newNetworkResolverWithRepo(r *repo.Repository, forwards []model.NetworkForward, prefetched map[networkResolveKey]networkResolveResult) (*networkResolver, error) {
	ids := make([]int64, 0)
	seenIDs := make(map[int64]struct{})
	for _, f := range forwards {
		if _, ok := seenIDs[f.UserID]; ok {
			continue
		}
		seenIDs[f.UserID] = struct{}{}
		ids = append(ids, f.UserID)
	}
	owners, err := r.GetUsersByIDs(ids)
	if err != nil {
		return nil, err
	}
	return &networkResolver{
		h:             h,
		owners:        owners,
		disabled:      DisableSafeRemoteAddrCheckForTesting,
		adminCache:    make(map[string]networkLookupResult),
		seenByForward: make(map[int64]map[string]struct{}),
		prefetched:    prefetched,
	}, nil
}

func (r *networkResolver) resolve(ctx context.Context, forwardID, ownerUserID int64, host string, port int) ([]string, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	key := networkResolveKey{
		forwardID:   forwardID,
		ownerUserID: ownerUserID,
		host:        strings.ToLower(strings.TrimSpace(host)),
		port:        port,
	}
	if r.prefetched != nil {
		result, ok := r.prefetched[key]
		if !ok {
			r.stale = true
			return nil, errNetworkResolveStale
		}
		return append([]string(nil), result.ips...), result.err
	}
	ips, err := r.resolveUncached(ctx, forwardID, ownerUserID, host, port)
	if r.collected != nil {
		r.collected[key] = networkResolveResult{ips: append([]string(nil), ips...), err: err}
	}
	return ips, err
}

func (r *networkResolver) resolveUncached(ctx context.Context, forwardID, ownerUserID int64, host string, port int) ([]string, error) {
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
			if err := ctx.Err(); err != nil {
				return nil, err
			}
			return cached.ips, cached.err
		}
		ips, err := r.h.lookupForwardIPsContext(ctx, host)
		if err != nil {
			if ctx.Err() != nil {
				return nil, ctx.Err()
			}
			r.adminCache[key] = networkLookupResult{err: err}
			return nil, err
		}
		out := normalizeResolvedIPStrings(ips)
		r.adminCache[key] = networkLookupResult{ips: out}
		return out, nil
	}

	var ips []net.IP
	var err error
	if r.disabled {
		ips, err = r.h.lookupForwardIPsContext(ctx, host)
	} else {
		ips, err = r.h.realmDNS.lookupContext(ctx, r.h.lookupForwardIPsContext, host)
	}
	if ctxErr := ctx.Err(); ctxErr != nil {
		return nil, ctxErr
	}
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
