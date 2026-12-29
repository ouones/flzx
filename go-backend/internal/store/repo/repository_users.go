package repo

import (
	"errors"

	"gorm.io/gorm"

	"go-backend/internal/store/model"
)

// ─── Single Administrator Account ────────────────────────────────────

func (r *Repository) GetUserByUsername(username string) (*model.User, error) {
	if err := r.ensureReady(); err != nil {
		return nil, err
	}
	return firstOrNil[model.User](r.db.Where(`"user" = ? AND id = 1`, username))
}

func (r *Repository) GetUserByID(id int64) (*model.User, error) {
	if err := r.ensureReady(); err != nil {
		return nil, err
	}
	return firstOrNil[model.User](r.db.Where("id = ?", id))
}

func (r *Repository) UsernameExistsExceptID(username string, exceptID int64) (bool, error) {
	if err := r.ensureReady(); err != nil {
		return false, err
	}
	var count int64
	err := r.db.Model(&model.User{}).Where(`"user" = ? AND id != ?`, username, exceptID).Count(&count).Error
	if err != nil {
		return false, err
	}
	return count > 0, nil
}

var ErrCredentialsChanged = errors.New("账号凭据已更新，请重新登录")

// Keep the millisecond timestamp for existing sessions, advancing even on a
// same-millisecond write or a backwards clock adjustment.
func nextCredentialVersion(now int64) any {
	return gorm.Expr("MAX(COALESCE(password_changed_at, 0) + 1, ?)", now)
}

func (r *Repository) UpdateUserNameAndPassword(userID int64, username, passwordHash string, now, expectedVersion int64) error {
	if err := r.ensureReady(); err != nil {
		return err
	}
	if err := r.db.Transaction(func(tx *gorm.DB) error {
		res := tx.Model(&model.User{}).Where("id = ? AND COALESCE(password_changed_at, 0) = ?", userID, expectedVersion).Updates(map[string]interface{}{
			"user":                 username,
			"pwd":                  passwordHash,
			"password_changed_at":  nextCredentialVersion(now),
			"must_change_password": 0,
			"updated_time":         now,
		})
		if res.Error != nil {
			return res.Error
		}
		if res.RowsAffected != 1 {
			return ErrCredentialsChanged
		}
		return tx.Where("user_id = ?", userID).Delete(&model.BrowserSession{}).Error
	}); err != nil {
		return err
	}
	if userID == 1 {
		r.ClearInitialAdminCredentialsFile()
	}
	return nil
}

func (r *Repository) RequirePasswordChangeAtVersion(userID, expectedVersion int64) error {
	if err := r.ensureReady(); err != nil {
		return err
	}
	res := r.db.Model(&model.User{}).Where("id = ? AND COALESCE(password_changed_at, 0) = ?", userID, expectedVersion).Update("must_change_password", 1)
	if res.Error != nil {
		return res.Error
	}
	if res.RowsAffected != 1 {
		return ErrCredentialsChanged
	}
	return nil
}

func (r *Repository) SetUserMustChangePassword(userID int64, mustChange bool) error {
	if err := r.ensureReady(); err != nil {
		return err
	}
	val := 0
	if mustChange {
		val = 1
	}
	return r.db.Model(&model.User{}).Where("id = ?", userID).Update("must_change_password", val).Error
}

func (r *Repository) ListPendingPauseForwards() ([]model.ForwardRecord, error) {
	if err := r.ensureReady(); err != nil {
		return nil, err
	}
	var rows []model.Forward
	if err := r.db.Where("pause_pending = 1").Order("id ASC").Find(&rows).Error; err != nil {
		return nil, err
	}
	return forwardRecordsFromModels(rows), nil
}

func forwardRecordsFromModels(forwards []model.Forward) []model.ForwardRecord {
	rows := make([]model.ForwardRecord, len(forwards))
	for i := range forwards {
		rows[i] = mapForwardToRecord(forwards[i])
	}
	return rows
}

func mapForwardToRecord(f model.Forward) model.ForwardRecord {
	proxyProtocolReceive, proxyProtocolSend := NormalizeForwardProxyProtocol(f.ProxyProtocol, f.ProxyProtocolReceive, f.ProxyProtocolSend)
	return model.ForwardRecord{
		ID:                   f.ID,
		Name:                 f.Name,
		TunnelID:             f.TunnelID,
		RemoteAddr:           f.RemoteAddr,
		Strategy:             defaultString(f.Strategy, "round"),
		UpdatedTime:          f.UpdatedTime,
		Status:               f.Status,
		PauseReason:          f.PauseReason,
		PausePending:         f.PausePending,
		ProxyProtocol:        f.ProxyProtocol,
		ProxyProtocolReceive: proxyProtocolReceive,
		ProxyProtocolSend:    proxyProtocolSend,
	}
}
