package repo

import (
	"strconv"
	"strings"

	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"go-backend/internal/store/model"
)

// ─── Config Queries ──────────────────────────────────────────────────

func (r *Repository) GetConfigByName(name string) (*model.ViteConfig, error) {
	if err := r.ensureReady(); err != nil {
		return nil, err
	}
	return firstOrNil[model.ViteConfig](r.db.Where("name = ?", name))
}

// GetLatencySettings returns the persisted global latency detection settings,
// applying defaults for missing or unreadable stored values.
func (r *Repository) GetLatencySettings() (bool, int, error) {
	if err := r.ensureReady(); err != nil {
		return false, 0, err
	}
	auto := DefaultLatencyAutoEnabled
	interval := DefaultLatencyCheckIntervalSeconds

	autoConfig, err := r.GetConfigByName(LatencyAutoEnabledConfigKey)
	if err != nil {
		return false, 0, err
	}
	if autoConfig != nil {
		switch strings.ToLower(strings.TrimSpace(autoConfig.Value)) {
		case "true":
			auto = true
		case "false":
			auto = false
		}
	}

	intervalConfig, err := r.GetConfigByName(LatencyCheckIntervalConfigKey)
	if err != nil {
		return false, 0, err
	}
	if intervalConfig != nil {
		if parsed, parseErr := strconv.Atoi(strings.TrimSpace(intervalConfig.Value)); parseErr == nil && parsed >= MinLatencyCheckIntervalSeconds && parsed <= MaxLatencyCheckIntervalSeconds {
			interval = parsed
		}
	}
	return auto, interval, nil
}

func (r *Repository) ListConfigs() (map[string]string, error) {
	if err := r.ensureReady(); err != nil {
		return nil, err
	}
	var configs []model.ViteConfig
	if err := r.db.Find(&configs).Error; err != nil {
		return nil, err
	}
	result := make(map[string]string)
	for _, c := range configs {
		result[c.Name] = c.Value
	}
	return result, nil
}

func (r *Repository) UpsertConfig(name, value string, now int64) error {
	if err := r.ensureReady(); err != nil {
		return err
	}
	return r.db.Clauses(clause.OnConflict{
		Columns:   []clause.Column{{Name: "name"}},
		DoUpdates: clause.AssignmentColumns([]string{"value", "time"}),
	}).Create(&model.ViteConfig{Name: name, Value: value, Time: now}).Error
}

func (r *Repository) UpsertConfigs(values map[string]string, now int64) error {
	if err := r.ensureReady(); err != nil {
		return err
	}
	return r.db.Transaction(func(tx *gorm.DB) error {
		for name, value := range values {
			if err := tx.Clauses(clause.OnConflict{
				Columns:   []clause.Column{{Name: "name"}},
				DoUpdates: clause.AssignmentColumns([]string{"value", "time"}),
			}).Create(&model.ViteConfig{Name: name, Value: value, Time: now}).Error; err != nil {
				return err
			}
		}
		return nil
	})
}
