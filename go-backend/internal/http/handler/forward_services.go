package handler

import (
	"errors"
	"fmt"
	"log"
	"net"
	"net/url"
	"strings"
	"time"

	"go-backend/internal/store/model"
)

var errForwardActionDenied = errors.New("forward action denied")

type forwardActionDeniedError struct {
	msg string
}

func (e forwardActionDeniedError) Error() string { return e.msg }
func (e forwardActionDeniedError) Unwrap() error { return errForwardActionDenied }

func newForwardActionDeniedError(msg string) error {
	return forwardActionDeniedError{msg: msg}
}

func newForwardActionDeniedErrorf(format string, args ...any) error {
	return forwardActionDeniedError{msg: fmt.Sprintf(format, args...)}
}

type forwardControlAction string

const (
	forwardActionPause  forwardControlAction = "pause"
	forwardActionResume forwardControlAction = "resume"
	forwardActionDelete forwardControlAction = "delete"
)

func (h *Handler) syncForwardServicesWithWarnings(forward *forwardRecord) ([]string, error) {
	if h == nil || forward == nil {
		return nil, errors.New("invalid forward sync context")
	}
	if _, err := h.getTunnelRecord(forward.TunnelID); err != nil {
		return nil, err
	}
	if forward.Status == 1 && forward.PausePending == 0 {
		if _, err := prepareForwardForRuntime(forward); err != nil {
			return nil, err
		}
	}
	return h.syncRealmForward(forward, realmRenderOptions{requiredForwardID: forward.ID})
}

// applyManualForwardStatusChange persists the target manual status before
// syncing nodes so any concurrent node render/redeploy observes the new status
// inside lockKernelApply; on failure, DB state is restored before rolling back
// already-applied nodes.
func (h *Handler) applyManualForwardStatusChange(forward *forwardRecord, targetStatus int, now int64) error {
	if h == nil || forward == nil {
		return errors.New("invalid forward control context")
	}
	if !h.beginForwardSave(forward.ID) {
		return errForwardSaveBusy
	}
	defer h.finishForwardSave(forward.ID)

	cur, err := h.getForwardRecord(forward.ID)
	if err != nil {
		return err
	}
	action := forwardActionPause
	if targetStatus == 1 {
		action = forwardActionResume
		tunnel, err := h.getTunnelRecord(cur.TunnelID)
		if err != nil {
			return err
		}
		if tunnel.Status != 1 {
			return errors.New("隧道已禁用，无法恢复转发")
		}
		if _, err := prepareForwardForRuntime(cur); err != nil {
			return err
		}
	}
	if err := h.repo.SetManualForwardStatus(cur.ID, targetStatus, now); err != nil {
		return err
	}
	appliedNodes, _, syncErr := h.syncRealmForwardControlNodes(cur, action, realmRenderOptions{requiredForwardID: cur.ID})
	if syncErr != nil {
		if rbErr := h.repo.RestoreForwardControlState(cur.ID, cur.Status, cur.PauseReason, cur.PausePending, time.Now().UnixMilli()); rbErr != nil {
			log.Printf("rollback forward status failed forward=%d err=%v", cur.ID, rbErr)
		}
		if len(appliedNodes) > 0 {
			if rbErr := h.syncRealmNodesBestEffort(appliedNodes, realmRenderOptions{}); rbErr != nil {
				log.Printf("rollback partial realm control forward=%d action=%s: %v", cur.ID, action, rbErr)
			}
		}
		return syncErr
	}
	return nil
}

// deleteForwardWithControl marks the forward inactive in DB before syncing
// entry nodes so concurrent redeploys cannot re-enable a forward being deleted.
func (h *Handler) deleteForwardWithControl(forward *forwardRecord) error {
	if h == nil || forward == nil {
		return errors.New("invalid forward control context")
	}
	if !h.beginForwardSave(forward.ID) {
		return errForwardSaveBusy
	}
	defer h.finishForwardSave(forward.ID)

	cur, err := h.getForwardRecord(forward.ID)
	if err != nil {
		return err
	}
	now := time.Now().UnixMilli()
	if err := h.repo.MarkForwardPausePending(cur.ID, model.ForwardPauseReasonManual, now); err != nil {
		return err
	}
	appliedNodes, settledNodes, syncErr := h.syncRealmForwardControlNodes(cur, forwardActionDelete, realmRenderOptions{
		requiredForwardID: cur.ID,
		snapshotCounters:  true,
	})
	if syncErr != nil {
		if rbErr := h.repo.RestoreForwardControlState(cur.ID, cur.Status, cur.PauseReason, cur.PausePending, time.Now().UnixMilli()); rbErr != nil {
			log.Printf("rollback forward delete marker failed forward=%d err=%v", cur.ID, rbErr)
		}
		if len(appliedNodes) > 0 {
			if rbErr := h.syncRealmNodesBestEffort(appliedNodes, realmRenderOptions{}); rbErr != nil {
				log.Printf("rollback partial realm delete forward=%d: %v", cur.ID, rbErr)
			}
		}
		return syncErr
	}
	if err := h.deleteForwardByIDSettled(cur.ID, settledNodes); err != nil {
		if rbErr := h.repo.RestoreForwardControlState(cur.ID, cur.Status, cur.PauseReason, cur.PausePending, time.Now().UnixMilli()); rbErr != nil {
			log.Printf("rollback forward delete marker after db error failed forward=%d err=%v", cur.ID, rbErr)
		}
		if len(appliedNodes) > 0 {
			if rbErr := h.syncRealmNodesBestEffort(appliedNodes, realmRenderOptions{}); rbErr != nil {
				log.Printf("rollback partial realm delete after db error forward=%d: %v", cur.ID, rbErr)
			}
		}
		return err
	}
	return nil
}

// reconcilePauseForwardsLocked persists intent for every candidate before
// issuing whole-node KernelApply RPCs and confirms each forward independently.
// Only a newly persisted pause of a running rule triggers; resuming is always
// an explicit administrator action.
func (h *Handler) reconcilePauseForwardsLocked(forwards []forwardRecord, forcedReason *string, requirePausePending bool) {
	if len(forwards) == 0 {
		return
	}
	now := time.Now().UnixMilli()
	plans := make([]autoForwardReconcilePlan, 0, len(forwards))
	allNodeIDs := make([]int64, 0, len(forwards))
	seenNodes := make(map[int64]struct{})

	for i := range forwards {
		cur, err := h.getForwardRecord(forwards[i].ID)
		if err != nil || cur == nil {
			continue
		}
		if requirePausePending && cur.PausePending == 0 {
			continue
		}
		if cur.PauseReason == model.ForwardPauseReasonManual {
			continue
		}
		var reason string
		if forcedReason != nil {
			reason = *forcedReason
		} else {
			tunnel, err := h.getTunnelRecord(cur.TunnelID)
			if err != nil {
				log.Printf("check forward eligibility id=%d: %v", cur.ID, err)
				continue
			}
			if tunnel == nil || tunnel.Status != 1 {
				reason = model.ForwardPauseReasonDisabled
			}
		}
		if reason == model.ForwardPauseReasonNone {
			continue
		}
		if cur.Status == 0 && cur.PausePending == 0 {
			continue
		}
		if cur.PausePending == 0 || reason != cur.PauseReason {
			if err := h.repo.MarkForwardPausePending(cur.ID, reason, now); err != nil {
				log.Printf("apply pause forward=%d: %v", cur.ID, err)
				continue
			}
		}
		ports, err := h.listForwardPorts(cur.ID)
		if err != nil {
			log.Printf("apply pause forward=%d: %v", cur.ID, err)
			continue
		}
		nodeIDs := forwardPortNodeIDs(ports)
		for _, nid := range nodeIDs {
			if _, ok := seenNodes[nid]; !ok {
				seenNodes[nid] = struct{}{}
				allNodeIDs = append(allNodeIDs, nid)
			}
		}
		plans = append(plans, autoForwardReconcilePlan{
			forward: cur,
			action:  forwardActionPause,
			status:  0,
			reason:  reason,
			nodeIDs: nodeIDs,
		})
	}
	if len(plans) == 0 {
		return
	}
	nodeErrors := make(map[int64]error, len(allNodeIDs))
	for _, nodeID := range allNodeIDs {
		warning, _, err := h.syncSingleRealmNode(nodeID, realmRenderOptions{})
		if err != nil {
			nodeErrors[nodeID] = err
		} else if warning != "" {
			nodeErrors[nodeID] = errors.New(warning)
		}
	}
	for _, plan := range plans {
		if plan.prepErr != nil {
			log.Printf("apply %s forward=%d: %v", plan.action, plan.forward.ID, plan.prepErr)
			continue
		}
		var failures []error
		for _, nid := range plan.nodeIDs {
			if err := nodeErrors[nid]; err != nil {
				failures = append(failures, err)
			}
		}
		if len(failures) > 0 {
			log.Printf("apply %s forward=%d: %v", plan.action, plan.forward.ID, errors.Join(failures...))
			continue
		}
		if err := h.repo.UpdateForwardStatusWithReason(plan.forward.ID, plan.status, plan.reason, now); err != nil {
			log.Printf("apply %s forward=%d: %v", plan.action, plan.forward.ID, err)
		}
	}
}

func (h *Handler) retryPendingPauseForwards() {
	if h == nil || h.repo == nil || h.wsServer == nil {
		return
	}
	pending, err := h.repo.ListPendingPauseForwards()
	if err != nil {
		log.Printf("list pending forwards: %v", err)
		return
	}
	if len(pending) == 0 {
		return
	}
	h.reconcilePauseForwardsLocked(pending, nil, true)
}

type autoForwardReconcilePlan struct {
	forward *forwardRecord
	action  forwardControlAction
	status  int
	reason  string
	nodeIDs []int64
	prepErr error
}

// isNodeOfflineError returns true only when the node had no active connection
// before a command was sent (so the agent could not have executed the command).
func isNodeOfflineError(err error) bool {
	if err == nil {
		return false
	}
	msg := err.Error()
	return strings.Contains(msg, "服务器不在线") || strings.Contains(msg, "节点不在线")
}

// isNodeTimeoutError returns true when a command was dispatched to an online
// node but timed out waiting for confirmation (execution outcome is unknown).
func isNodeTimeoutError(err error) bool {
	if err == nil {
		return false
	}
	msg := strings.ToLower(err.Error())
	return strings.Contains(msg, "timeout") || strings.Contains(msg, "超时")
}

// isNodeOfflineOrTimeoutError returns true when the error indicates a node
// is unreachable (offline or timed out).
func isNodeOfflineOrTimeoutError(err error) bool {
	return isNodeOfflineError(err) || isNodeTimeoutError(err)
}

func processServerAddress(serverAddr string) string {
	serverAddr = normalizeServerAddressInput(serverAddr)
	if serverAddr == "" {
		return serverAddr
	}
	if strings.HasPrefix(serverAddr, "[") {
		return serverAddr
	}
	// If the input is a bare IPv6 host (no port), bracket it.
	// IPv6-with-port must be provided in bracket form: [::1]:443.
	if looksLikeIPv6(serverAddr) {
		if ip := net.ParseIP(serverAddr); ip != nil && ip.To4() == nil {
			return "[" + serverAddr + "]"
		}
	}

	idx := strings.LastIndex(serverAddr, ":")
	if idx < 0 {
		return serverAddr
	}
	host := strings.TrimSpace(serverAddr[:idx])
	port := strings.TrimSpace(serverAddr[idx+1:])
	if host == "" || port == "" {
		return serverAddr
	}
	if looksLikeIPv6(host) {
		return "[" + host + "]:" + port
	}
	return serverAddr
}

func normalizeServerAddressInput(serverAddr string) string {
	serverAddr = strings.TrimSpace(serverAddr)
	if serverAddr == "" {
		return serverAddr
	}

	if idx := strings.Index(serverAddr, "://"); idx > 0 {
		if parsed, err := url.Parse(serverAddr); err == nil {
			if host := strings.TrimSpace(parsed.Host); host != "" {
				return host
			}
		}
		serverAddr = serverAddr[idx+3:]
	}

	if idx := strings.IndexAny(serverAddr, "/?#"); idx >= 0 {
		serverAddr = serverAddr[:idx]
	}
	return strings.TrimSpace(serverAddr)
}

func looksLikeIPv6(address string) bool {
	return strings.Count(address, ":") >= 2
}
