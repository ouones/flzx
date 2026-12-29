package handler

import (
	"fmt"
	"net/http"

	"go-backend/internal/http/response"
	"go-backend/internal/store/model"
	"go-backend/internal/store/repo"
)

func (h *Handler) checkForwardActionAllowed(userID int64, roleID int, tunnelID int64, actionVerb string) error {
	if roleID == 0 {
		return nil
	}
	u, err := h.repo.GetUserByID(userID)
	if err != nil {
		return err
	}
	if u == nil || u.Status != 1 {
		return newForwardActionDeniedError("账号已停用，无法" + actionVerb + "转发")
	}
	return h.checkTunnelGrant(h.repo, userID, u.RoleID, tunnelID, actionVerb)
}

func (h *Handler) checkForwardMigrationOwner(r *repo.Repository, f *forwardRecord, target int64) error {
	owner, err := r.GetUserByID(f.UserID)
	if err != nil {
		return err
	}
	if owner == nil {
		return newForwardActionDeniedError("转发所属用户不存在")
	}
	if owner.Status != 1 {
		return newForwardActionDeniedError("转发所属账号已停用或不存在")
	}
	return h.checkTunnelGrant(r, f.UserID, owner.RoleID, target, "迁移")
}

func newForwardActionDeniedErrorf(format string, args ...any) error {
	return forwardActionDeniedError{msg: fmt.Sprintf(format, args...)}
}

func (h *Handler) checkTunnelGrant(r *repo.Repository, userID int64, roleID int, tunnelID int64, actionVerb string) error {
	if roleID == 0 {
		return nil
	}
	ut, err := r.GetUserTunnelByUserAndTunnel(userID, tunnelID)
	if err != nil {
		return err
	}
	if ut == nil {
		return newForwardActionDeniedError("你没有该隧道的权限")
	}
	if ut.Status != 1 {
		return newForwardActionDeniedErrorf("该隧道权限已禁用，无法%s转发", actionVerb)
	}
	return nil
}

type userTunnelPermissionView struct {
	ID           int64  `json:"id"`
	UserID       int64  `json:"userId"`
	TunnelID     int64  `json:"tunnelId"`
	TunnelName   string `json:"tunnelName"`
	Status       int    `json:"status"`
	ForwardCount int64  `json:"forwardCount"`
}

func buildUserTunnelPermissionViews(rows []model.UserTunnelDetail, fwdCounts map[int64]int64) []userTunnelPermissionView {
	items := make([]userTunnelPermissionView, 0, len(rows))
	for i := range rows {
		row := &rows[i]
		items = append(items, userTunnelPermissionView{
			ID:           row.ID,
			UserID:       row.UserID,
			TunnelID:     row.TunnelID,
			TunnelName:   row.TunnelName,
			Status:       row.Status,
			ForwardCount: fwdCounts[row.TunnelID],
		})
	}
	return items
}

type userTunnelListRequest struct {
	UserID int64 `json:"userId"`
}

type userTunnelAssignRequest struct {
	UserID   int64 `json:"userId"`
	TunnelID int64 `json:"tunnelId"`
	Status   *int  `json:"status"`
}

type userTunnelUpdateRequest struct {
	ID     int64 `json:"id"`
	Status *int  `json:"status"`
}

type userTunnelRemoveRequest struct {
	ID       int64 `json:"id"`
	UserID   int64 `json:"userId"`
	TunnelID int64 `json:"tunnelId"`
}

func (h *Handler) userTunnelList(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		response.WriteJSON(w, response.ErrDefault("请求失败"))
		return
	}
	var req userTunnelListRequest
	if err := decodeJSON(r.Body, &req); err != nil || req.UserID <= 0 {
		response.WriteJSON(w, response.ErrDefault("用户 ID 不能为空"))
		return
	}
	rows, err := h.repo.GetUserPackageTunnels(req.UserID)
	if err != nil {
		response.WriteJSON(w, response.Err(-2, err.Error()))
		return
	}
	fwdCounts, err := h.repo.CountForwardsByUserTunnelMap(req.UserID)
	if err != nil {
		response.WriteJSON(w, response.Err(-2, err.Error()))
		return
	}
	response.WriteJSON(w, response.OK(buildUserTunnelPermissionViews(rows, fwdCounts)))
}

func (h *Handler) userTunnelAssign(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		response.WriteJSON(w, response.ErrDefault("请求失败"))
		return
	}
	var req userTunnelAssignRequest
	if err := decodeJSONLenient(r.Body, &req); err != nil {
		response.WriteJSON(w, response.ErrDefault("请求参数错误"))
		return
	}
	if req.UserID <= 0 || req.TunnelID <= 0 {
		response.WriteJSON(w, response.ErrDefault("用户 ID 和隧道 ID 不能为空"))
		return
	}
	user, err := h.repo.GetUserByID(req.UserID)
	if err != nil {
		response.WriteJSON(w, response.Err(-2, err.Error()))
		return
	}
	if user == nil {
		response.WriteJSON(w, response.ErrDefault("用户不存在"))
		return
	}
	if user.RoleID == 0 {
		response.WriteJSON(w, response.ErrDefault("不能为管理员配置隧道权限"))
		return
	}
	tunnelExists, err := h.repo.TunnelExists(req.TunnelID)
	if err != nil {
		response.WriteJSON(w, response.Err(-2, err.Error()))
		return
	}
	if !tunnelExists {
		response.WriteJSON(w, response.ErrDefault("隧道不存在"))
		return
	}
	dup, err := h.repo.GetUserTunnelByUserAndTunnel(req.UserID, req.TunnelID)
	if err != nil {
		response.WriteJSON(w, response.Err(-2, err.Error()))
		return
	}
	if dup != nil {
		response.WriteJSON(w, response.ErrDefault("该用户已拥有此隧道权限"))
		return
	}
	status := 1
	if req.Status != nil && *req.Status == 0 {
		status = 0
	}
	ut := &model.UserTunnel{
		UserID:   req.UserID,
		TunnelID: req.TunnelID,
		Status:   status,
	}
	id, err := h.repo.CreateUserTunnel(ut)
	if err != nil {
		response.WriteJSON(w, response.Err(-2, err.Error()))
		return
	}
	response.WriteJSON(w, response.OK(map[string]interface{}{"id": id}))
}

func (h *Handler) userTunnelUpdate(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		response.WriteJSON(w, response.ErrDefault("请求失败"))
		return
	}
	var req userTunnelUpdateRequest
	if err := decodeJSONLenient(r.Body, &req); err != nil {
		response.WriteJSON(w, response.ErrDefault("请求参数错误"))
		return
	}
	if req.ID <= 0 {
		response.WriteJSON(w, response.ErrDefault("隧道权限 ID 不能为空"))
		return
	}
	grant, err := h.repo.GetUserTunnelByID(req.ID)
	if err != nil {
		writeInternalError(w, "tunnel/user/update:get", err)
		return
	}
	if grant == nil {
		response.WriteJSON(w, response.ErrDefault("隧道权限不存在"))
		return
	}
	previousStatus := grant.Status
	grant.Status = updatedLimitStatus(grant.Status, req.Status)
	if err := h.repo.UpdateUserTunnel(grant); err != nil {
		writeInternalError(w, "tunnel/user/update:tx", err)
		return
	}
	if grant.Status == 0 && previousStatus != 0 {
		h.quotaControlMu.Lock()
		h.pauseUserForwardsOnTunnelWithReason(grant.UserID, grant.TunnelID, model.ForwardPauseReasonDisabled)
		h.quotaControlMu.Unlock()
	}
	response.WriteJSON(w, response.OKEmpty())
}

func (h *Handler) userTunnelRemove(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		response.WriteJSON(w, response.ErrDefault("请求失败"))
		return
	}
	var req userTunnelRemoveRequest
	if err := decodeJSON(r.Body, &req); err != nil {
		response.WriteJSON(w, response.ErrDefault("请求参数错误"))
		return
	}
	var existing *model.UserTunnel
	var err error
	if req.ID > 0 {
		existing, err = h.repo.GetUserTunnelByID(req.ID)
	} else if req.UserID > 0 && req.TunnelID > 0 {
		existing, err = h.repo.GetUserTunnelByUserAndTunnel(req.UserID, req.TunnelID)
	} else {
		response.WriteJSON(w, response.ErrDefault("隧道权限 ID 不能为空"))
		return
	}
	if err != nil {
		response.WriteJSON(w, response.Err(-2, err.Error()))
		return
	}
	if existing == nil {
		response.WriteJSON(w, response.ErrDefault("隧道权限不存在"))
		return
	}
	err = h.repo.DeleteUserTunnel(existing.ID)
	if err != nil {
		response.WriteJSON(w, response.Err(-2, err.Error()))
		return
	}
	h.retryForwardCleanups()
	response.WriteJSON(w, response.OKEmpty())
}
