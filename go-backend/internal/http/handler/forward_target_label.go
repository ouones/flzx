package handler

import (
	"net/http"
	"strings"
	"time"

	"go-backend/internal/http/response"
	"go-backend/internal/network"
	"go-backend/internal/store/model"
	"go-backend/internal/store/repo"
)

func (h *Handler) forwardTargetLabelSet(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		response.WriteJSON(w, response.ErrDefault("请求失败"))
		return
	}
	var req struct {
		ForwardID int64  `json:"forwardId"`
		Target    string `json:"target"`
		IXEntry   *bool  `json:"ixEntry"`
	}
	if err := decodeJSON(r.Body, &req); err != nil {
		response.WriteJSON(w, response.ErrDefault("请求参数错误"))
		return
	}
	actorID, roleID, err := userRoleFromRequest(r)
	if err != nil {
		response.WriteJSON(w, response.Err(401, "无效的token或token已过期"))
		return
	}
	if req.ForwardID <= 0 || strings.TrimSpace(req.Target) == "" || req.IXEntry == nil {
		response.WriteJSON(w, response.ErrDefault("请选择目标并指定标签状态"))
		return
	}
	parsed, parseErr := network.ParseTargetAddress(req.Target)
	if parseErr != nil {
		response.WriteJSON(w, response.ErrDefault(parseErr.Error()))
		return
	}
	spec := network.TargetSpec{Index: 0, Raw: parsed.Normalized, Host: parsed.Host, Port: parsed.Port}
	host := normalizeForwardTargetHost(parsed.Host)

	if _, allowed, accessErr := portLinkForwardAccess(h.repo, actorID, roleID, req.ForwardID); accessErr != nil {
		writeInternalError(w, "forward.target-label.access", accessErr)
		return
	} else if !allowed {
		response.WriteJSON(w, response.Err(http.StatusForbidden, "无权操作该转发规则"))
		return
	}

	err = h.withPortLinkWriteLock([]int64{req.ForwardID}, func() error {
		return h.repo.Transaction(func(tx *repo.Repository) error {
			forward, ok, err := portLinkForwardAccess(tx, actorID, roleID, req.ForwardID)
			if err != nil {
				return err
			}
			if !ok || forward == nil {
				return newPortLinkHTTPError(http.StatusForbidden, "无权操作该转发规则")
			}
			configured := false
			for _, item := range network.ParseTargetSpecs(forward.RemoteAddr) {
				if item.Port > 0 && normalizeForwardTargetHost(item.Host) == host && item.Port == spec.Port {
					configured = true
					break
				}
			}
			if !configured {
				return newPortLinkRequestError("当前目标不存在或已变更")
			}
			existing, err := tx.FindForwardTargetLabel(req.ForwardID, host, spec.Port)
			if err != nil {
				return err
			}
			if *req.IXEntry {
				if existing != nil {
					return nil
				}
				return tx.CreateForwardTargetLabel(&model.ForwardTargetLabel{
					ForwardID:   req.ForwardID,
					TargetHost:  host,
					TargetPort:  spec.Port,
					CreatedBy:   actorID,
					CreatedTime: time.Now().UnixMilli(),
				})
			}
			if existing == nil {
				return nil
			}
			return tx.DeleteForwardTargetLabel(existing.ID)
		})
	})
	if err != nil {
		writePortLinkHTTPError(w, "forward.target-label.set", err)
		return
	}
	response.WriteJSON(w, response.OK(map[string]interface{}{
		"forwardId": req.ForwardID,
		"target":    formatForwardHostPort(host, spec.Port),
		"host":      host,
		"port":      spec.Port,
		"ixEntry":   *req.IXEntry,
	}))
}
