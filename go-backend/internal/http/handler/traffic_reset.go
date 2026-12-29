package handler

import (
	"errors"
	"net/http"
	"time"

	"go-backend/internal/http/response"
	"go-backend/internal/store/model"
)

// resetFlowObject handles the manual reset shared by servers and tunnels.
// It never changes running status or unrelated objects; history buckets stay.
func (h *Handler) resetFlowObject(w http.ResponseWriter, r *http.Request, kind string) {
	if r.Method != http.MethodPost || !isAdminRequest(r) {
		response.WriteJSON(w, response.ErrDefault("请求失败"))
		return
	}
	id := idFromBody(r, w)
	if id <= 0 {
		return
	}
	now := time.Now().UnixMilli()
	var err error
	switch kind {
	case "node":
		var node *model.Node
		if node, err = h.repo.GetNodeByID(id); err == nil && node == nil {
			err = errors.New("服务器不存在")
		}
		if err == nil {
			err = h.repo.ResetNodeFlow(id, now)
		}
	case "tunnel":
		var tunnel *model.Tunnel
		if tunnel, err = h.repo.GetTunnelModel(id); err == nil && tunnel == nil {
			err = errors.New("隧道不存在")
		}
		if err == nil {
			err = h.repo.ResetTunnelFlow(id, now)
		}
	default:
		err = errors.New("不支持的流量重置对象")
	}
	if err != nil {
		response.WriteJSON(w, response.Err(-2, err.Error()))
		return
	}
	response.WriteJSON(w, response.OKEmpty())
}

func (h *Handler) nodeResetFlow(w http.ResponseWriter, r *http.Request) {
	h.resetFlowObject(w, r, "node")
}

func (h *Handler) tunnelResetFlow(w http.ResponseWriter, r *http.Request) {
	h.resetFlowObject(w, r, "tunnel")
}
