package handler

import (
	"errors"
	"log"
	"net/http"
	"strings"
	"time"

	"go-backend/internal/http/response"
	"go-backend/internal/security"
	"go-backend/internal/store/model"
	"go-backend/internal/store/repo"
)

func (h *Handler) checkForwardCreateAllowed(userID int64, roleID int, tunnelID int64) error {
	if roleID == 0 {
		return nil
	}
	u, err := h.repo.GetUserByID(userID)
	if err != nil {
		return err
	}
	if u == nil || u.Status != 1 {
		return newForwardActionDeniedError("账号已停用，无法创建转发")
	}
	return h.checkTunnelGrant(h.repo, userID, roleID, tunnelID, "创建")
}

func (h *Handler) checkForwardResumeAllowed(userID int64, roleID int, tunnelID int64) error {
	u, err := h.repo.GetUserByID(userID)
	if err != nil {
		return err
	}
	if u == nil || u.Status != 1 {
		return newForwardActionDeniedError("账号已停用，无法恢复转发")
	}
	return h.checkTunnelGrant(h.repo, userID, u.RoleID, tunnelID, "恢复")
}

var errForwardActionDenied = errors.New("forward action denied")

type forwardActionDeniedError struct {
	msg string
}

func (e forwardActionDeniedError) Error() string { return e.msg }
func (e forwardActionDeniedError) Unwrap() error { return errForwardActionDenied }

func newForwardActionDeniedError(msg string) error {
	return forwardActionDeniedError{msg: msg}
}

func (h *Handler) pauseUserActiveForwardsWithReason(userID int64, reason string) {
	h.pauseUserForwardsOnTunnelWithReason(userID, 0, reason)
}

// tunnelID zero applies the user-wide limit, including partially paused rules.
// All callers hold quotaControlMu while checking eligibility and applying it.
func (h *Handler) pauseUserForwardsOnTunnelWithReason(userID, tunnelID int64, reason string) {
	if h == nil || h.repo == nil || userID <= 0 {
		return
	}
	forwards, err := h.repo.ListActiveForwardsByUserTunnel(userID, tunnelID)
	if err != nil {
		log.Printf("list active forwards user=%d tunnel=%d: %v", userID, tunnelID, err)
		return
	}
	h.reconcilePauseForwardsLocked(forwards, &reason, false)
}

func (h *Handler) currentAutoPauseReasonForForward(f *forwardRecord, now int64) (string, error) {
	u, err := h.repo.GetUserByID(f.UserID)
	if err != nil {
		return "", err
	}
	if u == nil || u.Status != 1 {
		return model.ForwardPauseReasonDisabled, nil
	}
	if u.RoleID != 0 {
		ut, err := h.repo.GetUserTunnelByUserAndTunnel(f.UserID, f.TunnelID)
		if err != nil {
			return "", err
		}
		if ut == nil || ut.Status != 1 {
			return model.ForwardPauseReasonDisabled, nil
		}
	}
	tunnel, err := h.repo.GetTunnelRecord(f.TunnelID)
	if err != nil {
		return "", err
	}
	if tunnel == nil || tunnel.Status != 1 {
		return model.ForwardPauseReasonDisabled, nil
	}
	return model.ForwardPauseReasonNone, nil
}

type autoForwardReconcilePlan struct {
	forward *forwardRecord
	action  forwardControlAction
	status  int
	reason  string
	nodeIDs []int64
	prepErr error
}

// Persist intent for every candidate before issuing whole-node KernelApply RPCs,
// sync each affected node once with the combined desired state, and confirm each
// forward independently once all of its entry nodes have acknowledged the change.
// All callers hold quotaControlMu. Only a newly persisted disabled pause of a
// running rule triggers; resuming is always an explicit administrator action.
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
			reason, err = h.currentAutoPauseReasonForForward(cur, now)
			if err != nil {
				log.Printf("check forward eligibility id=%d: %v", cur.ID, err)
				continue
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
				log.Printf("apply pause forward=%d user=%d: %v", cur.ID, cur.UserID, err)
				continue
			}
		}

		ports, err := h.listForwardPorts(cur.ID)
		if err != nil {
			log.Printf("apply pause forward=%d user=%d: %v", cur.ID, cur.UserID, err)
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
			log.Printf("apply %s forward=%d user=%d: %v", plan.action, plan.forward.ID, plan.forward.UserID, plan.prepErr)
			continue
		}
		var failures []error
		for _, nid := range plan.nodeIDs {
			if err := nodeErrors[nid]; err != nil {
				failures = append(failures, err)
			}
		}
		if len(failures) > 0 {
			log.Printf("apply %s forward=%d user=%d: %v", plan.action, plan.forward.ID, plan.forward.UserID, errors.Join(failures...))
			continue
		}
		if err := h.repo.UpdateForwardStatusWithReason(plan.forward.ID, plan.status, plan.reason, now); err != nil {
			log.Printf("apply %s forward=%d user=%d: %v", plan.action, plan.forward.ID, plan.forward.UserID, err)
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
	h.quotaControlMu.Lock()
	defer h.quotaControlMu.Unlock()
	h.reconcilePauseForwardsLocked(pending, nil, true)
}

func (h *Handler) deleteUserAndForwards(userID int64) ([]int64, error) {
	h.quotaControlMu.Lock()
	defer h.quotaControlMu.Unlock()
	h.forwardPortMu.Lock()
	defer h.forwardPortMu.Unlock()

	// Block creation between the access check and insert. Reserve existing
	// rules so a concurrent edit cannot put ports back after the deletion.
	ids, err := h.repo.ListForwardIDsByUser(userID)
	if err != nil {
		return nil, err
	}
	for _, id := range ids {
		if !h.beginForwardSave(id) {
			return nil, errForwardSaveBusy
		}
		defer h.finishForwardSave(id)
	}
	return h.repo.DeleteUserCascade(userID)
}

// Cleanup is durable at this point. Give healthy nodes a chance to ACK now
// without making the HTTP response wait through multiple agent timeouts.
func (h *Handler) flushDeletedUserNodes(nodeIDs []int64) bool {
	if len(nodeIDs) == 0 {
		return true
	}
	done := make(chan bool, 1)
	go func() {
		complete := true
		for _, nodeID := range nodeIDs {
			if err := h.flushForwardCleanups(nodeID); err != nil {
				complete = false
				log.Printf("user deletion cleanup pending node=%d err=%v", nodeID, err)
			}
		}
		done <- complete
	}()
	select {
	case complete := <-done:
		return complete
	case <-time.After(5 * time.Second):
		return false
	}
}

// ─── Admin User Management APIs ──────────────────────────────────────

type userView struct {
	ID           int64   `json:"id"`
	User         string  `json:"user"`
	RoleID       int     `json:"roleId"`
	Status       int     `json:"status"`
	InFlow       int64   `json:"inFlow"`
	OutFlow      int64   `json:"outFlow"`
	ForwardCount int     `json:"forwardCount"`
	TunnelIDs    []int64 `json:"tunnelIds"`
	CreatedTime  int64   `json:"createdTime"`
}

func buildUserView(u *model.User, forwardCount int, tunnelIDs []int64) userView {
	if tunnelIDs == nil {
		tunnelIDs = []int64{}
	}
	return userView{
		ID:           u.ID,
		User:         u.User,
		RoleID:       u.RoleID,
		Status:       u.Status,
		InFlow:       u.InFlow,
		OutFlow:      u.OutFlow,
		ForwardCount: forwardCount,
		TunnelIDs:    tunnelIDs,
		CreatedTime:  u.CreatedTime,
	}
}

func (h *Handler) userList(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		response.WriteJSON(w, response.ErrDefault("请求失败"))
		return
	}
	users, err := h.repo.ListUsers()
	if err != nil {
		response.WriteJSON(w, response.Err(-2, err.Error()))
		return
	}
	fwdCounts, err := h.repo.CountForwardsByUserMap()
	if err != nil {
		response.WriteJSON(w, response.Err(-2, err.Error()))
		return
	}
	tunnelMap, err := h.repo.ListUserTunnelIDsMap()
	if err != nil {
		response.WriteJSON(w, response.Err(-2, err.Error()))
		return
	}
	items := make([]userView, 0, len(users))
	for i := range users {
		u := &users[i]
		if u.RoleID == 0 {
			continue
		}
		items = append(items, buildUserView(u, fwdCounts[u.ID], tunnelMap[u.ID]))
	}
	response.WriteJSON(w, response.OK(items))
}

type userMutationRequest struct {
	ID        int64    `json:"id"`
	User      string   `json:"user"`
	Pwd       string   `json:"pwd"`
	Status    *int     `json:"status"`
	TunnelIDs *[]int64 `json:"tunnelIds"`
}

func (h *Handler) userCreate(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		response.WriteJSON(w, response.ErrDefault("请求失败"))
		return
	}
	var req userMutationRequest
	if err := decodeJSONLenient(r.Body, &req); err != nil {
		response.WriteJSON(w, response.ErrDefault("请求参数错误"))
		return
	}
	username := strings.TrimSpace(req.User)
	if !security.ValidUsername(username) {
		response.WriteJSON(w, response.ErrDefault("用户名不能为空且不超过 100 个字符"))
		return
	}
	if err := security.ValidateNewPassword(req.Pwd); err != nil {
		response.WriteJSON(w, response.ErrDefault(err.Error()))
		return
	}
	existing, err := h.repo.GetUserByUsername(username)
	if err != nil {
		writeInternalError(w, "user/create:query", err)
		return
	}
	if existing != nil {
		response.WriteJSON(w, response.ErrDefault("用户名已存在"))
		return
	}
	pwdHash, err := security.HashPassword(req.Pwd)
	if err != nil {
		writeInternalError(w, "user/create:hash", err)
		return
	}
	status := 1
	if req.Status != nil && *req.Status == 0 {
		status = 0
	}
	now := time.Now().UnixMilli()
	var (
		userID      int64
		businessErr error
	)
	txErr := h.repo.Transaction(func(tx *repo.Repository) error {
		dup, err := tx.GetUserByUsername(username)
		if err != nil {
			return err
		}
		if dup != nil {
			businessErr = errors.New("用户名已存在")
			return businessErr
		}
		id, err := tx.CreateUser(username, pwdHash, 1, status, now)
		if err != nil {
			return err
		}
		if req.TunnelIDs != nil {
			if err := tx.ReplaceUserTunnels(id, *req.TunnelIDs); err != nil {
				if errors.Is(err, repo.ErrTunnelNotFound) {
					businessErr = err
				}
				return err
			}
		}
		userID = id
		return nil
	})
	if txErr != nil {
		if businessErr != nil {
			response.WriteJSON(w, response.ErrDefault(businessErr.Error()))
			return
		}
		writeInternalError(w, "user/create:tx", txErr)
		return
	}
	response.WriteJSON(w, response.OK(map[string]interface{}{"id": userID}))
}

func updatedLimitStatus(current int, requested *int) int {
	if requested == nil {
		return current
	}
	if *requested == 0 {
		return 0
	}
	return 1
}

func (h *Handler) userUpdate(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		response.WriteJSON(w, response.ErrDefault("请求失败"))
		return
	}
	var req userMutationRequest
	if err := decodeJSONLenient(r.Body, &req); err != nil {
		response.WriteJSON(w, response.ErrDefault("请求参数错误"))
		return
	}
	if req.ID <= 0 {
		response.WriteJSON(w, response.ErrDefault("用户 ID 不能为空"))
		return
	}
	existing, err := h.repo.GetUserByID(req.ID)
	if err != nil {
		writeInternalError(w, "user/update:get", err)
		return
	}
	if existing == nil {
		response.WriteJSON(w, response.ErrDefault("用户不存在"))
		return
	}
	if existing.RoleID == 0 {
		response.WriteJSON(w, response.ErrDefault("不能在此修改管理员账号"))
		return
	}
	username := strings.TrimSpace(req.User)
	if !security.ValidUsername(username) {
		response.WriteJSON(w, response.ErrDefault("用户名不能为空且不超过 100 个字符"))
		return
	}
	taken, err := h.repo.UsernameExistsExceptID(username, existing.ID)
	if err != nil {
		writeInternalError(w, "user/update:exists", err)
		return
	}
	if taken {
		response.WriteJSON(w, response.ErrDefault("用户名已存在"))
		return
	}
	var pwdHash string
	if req.Pwd != "" {
		if err := security.ValidateNewPassword(req.Pwd); err != nil {
			response.WriteJSON(w, response.ErrDefault(err.Error()))
			return
		}
		pwdHash, err = security.HashPassword(req.Pwd)
		if err != nil {
			writeInternalError(w, "user/update:hash", err)
			return
		}
	}
	var (
		previousStatus int
		statusChanged  bool
		businessErr    error
		txErr          error
	)
	func() {
		h.quotaControlMu.Lock()
		defer h.quotaControlMu.Unlock()
		h.forwardPortMu.Lock()
		now := time.Now().UnixMilli()

		txErr = h.repo.Transaction(func(tx *repo.Repository) error {
			cur, err := tx.GetUserByID(req.ID)
			if err != nil {
				return err
			}
			if cur == nil {
				businessErr = errors.New("用户不存在")
				return businessErr
			}
			if cur.RoleID == 0 {
				businessErr = errors.New("不能在此修改管理员账号")
				return businessErr
			}
			dup, err := tx.UsernameExistsExceptID(username, cur.ID)
			if err != nil {
				return err
			}
			if dup {
				businessErr = errors.New("用户名已存在")
				return businessErr
			}
			nextStatus := updatedLimitStatus(cur.Status, req.Status)
			previousStatus = cur.Status
			if err := tx.UpdateUser(cur.ID, username, pwdHash, nextStatus, now); err != nil {
				return err
			}
			if req.TunnelIDs != nil {
				if err := tx.ReplaceUserTunnels(cur.ID, *req.TunnelIDs); err != nil {
					if errors.Is(err, repo.ErrTunnelNotFound) {
						businessErr = err
					}
					return err
				}
			}
			statusChanged = previousStatus != nextStatus
			return nil
		})
		h.forwardPortMu.Unlock()
		if txErr != nil {
			return
		}
		if statusChanged && updatedLimitStatus(previousStatus, req.Status) == 0 {
			h.pauseUserActiveForwardsWithReason(req.ID, model.ForwardPauseReasonDisabled)
		} else {
			// Grant removals already mark affected rules paused in ReplaceUserTunnels.
			// Reconcile inactive grants and disabled tunnels without resuming anything.
			u, err := h.repo.GetUserByID(req.ID)
			if err == nil && u != nil {
				active, lerr := h.repo.ListActiveForwardsByUserTunnel(req.ID, 0)
				if lerr == nil && len(active) > 0 {
					h.reconcilePauseForwardsLocked(active, nil, false)
				}
			}
		}
	}()
	if txErr != nil {
		if businessErr != nil {
			response.WriteJSON(w, response.ErrDefault(businessErr.Error()))
			return
		}
		writeInternalError(w, "user/update:tx", txErr)
		return
	}

	if req.TunnelIDs != nil {
		h.retryForwardCleanups()
	}
	response.WriteJSON(w, response.OKEmpty())
}

func (h *Handler) userDelete(w http.ResponseWriter, r *http.Request) {
	id := idFromBody(r, w)
	if id <= 0 {
		return
	}
	existing, err := h.repo.GetUserByID(id)
	if err != nil {
		response.WriteJSON(w, response.Err(-2, err.Error()))
		return
	}
	if existing == nil {
		response.WriteJSON(w, response.ErrDefault("用户不存在"))
		return
	}
	if existing.RoleID == 0 {
		response.WriteJSON(w, response.ErrDefault("不能删除管理员账号"))
		return
	}
	nodeIDs, err := h.deleteUserAndForwards(id)
	if err != nil {
		response.WriteJSON(w, response.Err(-2, err.Error()))
		return
	}
	if !h.flushDeletedUserNodes(nodeIDs) {
		response.WriteJSON(w, response.OK(map[string]any{
			"warnings": []string{"用户已删除，部分服务器的转发监听尚未清理，系统将自动重试。"},
		}))
		return
	}
	response.WriteJSON(w, response.OKEmpty())
}

// ─── User Self-Service APIs ──────────────────────────────────────────

func (h *Handler) userPackage(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		response.WriteJSON(w, response.ErrDefault("请求失败"))
		return
	}
	userID, roleID, err := userRoleFromRequest(r)
	if err != nil {
		response.WriteJSON(w, response.Err(401, "无效的token或token已过期"))
		return
	}
	u, err := h.repo.GetUserByID(userID)
	if err != nil {
		response.WriteJSON(w, response.Err(-2, err.Error()))
		return
	}
	if u == nil {
		response.WriteJSON(w, response.ErrDefault("用户不存在"))
		return
	}
	fwdCount, err := h.repo.CountForwardsByUser(userID)
	if err != nil {
		response.WriteJSON(w, response.Err(-2, err.Error()))
		return
	}
	var tunnels []map[string]interface{}
	if roleID == 0 {
		tunnels, err = h.repo.ListEnabledTunnelSummaries()
	} else {
		tunnels, err = h.repo.ListEnabledTunnelSummariesForUser(userID)
	}
	if err != nil {
		response.WriteJSON(w, response.Err(-2, err.Error()))
		return
	}
	if tunnels == nil {
		tunnels = []map[string]interface{}{}
	}
	utRows, err := h.repo.GetUserPackageTunnels(userID)
	if err != nil {
		response.WriteJSON(w, response.Err(-2, err.Error()))
		return
	}
	fwdCountsByTunnel, err := h.repo.CountForwardsByUserTunnelMap(userID)
	if err != nil {
		response.WriteJSON(w, response.Err(-2, err.Error()))
		return
	}
	now := time.Now()
	tunnelPermissions := buildUserTunnelPermissionViews(utRows, fwdCountsByTunnel)
	windowStart, _ := statisticsFlowWindow24h(now)
	flowRows, err := h.repo.ListStatisticsFlowsByUserSince(userID, windowStart.UnixMilli())
	if err != nil {
		response.WriteJSON(w, response.Err(-2, err.Error()))
		return
	}
	statisticsFlows := buildHourlyStatisticsFlowSeries(flowRows, userID, now)
	response.WriteJSON(w, response.OK(map[string]interface{}{
		"userInfo": map[string]interface{}{
			"id":           u.ID,
			"name":         u.User,
			"roleId":       u.RoleID,
			"status":       u.Status,
			"inFlow":       u.InFlow,
			"outFlow":      u.OutFlow,
			"forwardCount": fwdCount,
		},
		"tunnels":           tunnels,
		"tunnelPermissions": tunnelPermissions,
		"statisticsFlows":   statisticsFlows,
	}))
}
