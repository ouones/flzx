package handler

import (
	"context"
	"errors"
	"fmt"
	"net"
	"net/netip"
	"sort"
	"strings"

	"go-backend/internal/store/model"
	"go-backend/internal/store/repo"
)

type networkResolveKey struct {
	forwardID int64
	host      string
	port      int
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

// networkResolver resolves snapshot target names with the same runtime
// validation and fallback snapshot used by forward rendering.
type networkResolver struct {
	h          *Handler
	cache      map[string]networkLookupResult
	prefetched map[networkResolveKey]networkResolveResult
	collected  map[networkResolveKey]networkResolveResult
	stale      bool
}

func (h *Handler) newNetworkResolverWithRepo(_ *repo.Repository, _ []model.NetworkForward, prefetched map[networkResolveKey]networkResolveResult) (*networkResolver, error) {
	return &networkResolver{
		h:          h,
		cache:      make(map[string]networkLookupResult),
		prefetched: prefetched,
	}, nil
}

func (h *Handler) newNetworkResolver(forwards []model.NetworkForward) (*networkResolver, error) {
	return h.newNetworkResolverWithRepo(h.repo, forwards, nil)
}

func (r *networkResolver) resolve(ctx context.Context, forwardID int64, host string, port int) ([]string, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	key := networkResolveKey{
		forwardID: forwardID,
		host:      strings.ToLower(strings.TrimSpace(host)),
		port:      port,
	}
	if r.prefetched != nil {
		result, ok := r.prefetched[key]
		if !ok {
			r.stale = true
			return nil, errNetworkResolveStale
		}
		return append([]string(nil), result.ips...), result.err
	}
	ips, err := r.resolveUncached(ctx, forwardID, host, port)
	if r.collected != nil {
		r.collected[key] = networkResolveResult{ips: append([]string(nil), ips...), err: err}
	}
	return ips, err
}

func (r *networkResolver) resolveUncached(ctx context.Context, forwardID int64, host string, port int) ([]string, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	key := strings.ToLower(host)
	if cached, ok := r.cache[key]; ok {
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
		r.cache[key] = networkLookupResult{err: err}
		return nil, err
	}
	out := normalizeResolvedIPStrings(ips)
	if len(out) == 0 {
		err := fmt.Errorf("无法解析目标地址 %q", host)
		r.cache[key] = networkLookupResult{err: err}
		return nil, err
	}
	r.cache[key] = networkLookupResult{ips: out}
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
