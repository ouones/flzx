package repo

import (
	"time"

	"go-backend/internal/store/model"
	"gorm.io/gorm"
)

type TelegramRanking struct {
	Name  string
	Owner string
	Bytes int64
}

type TelegramTraffic struct {
	Yesterday, Today, Peak int64
	PeakStart              time.Time
	Tunnels, Forwards      []TelegramRanking
}

// TelegramTraffic reads one consistent snapshot. The hourly series records real
// upload/download bytes by date; cumulative rankings use real forward counters.
func (r *Repository) TelegramTraffic(now time.Time, report model.TelegramDailyReport) (TelegramTraffic, error) {
	var out TelegramTraffic
	if err := r.ensureReady(); err != nil {
		return out, err
	}
	today := time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, now.Location())
	start, split := today.AddDate(0, 0, -1).UnixMilli(), today.UnixMilli()
	err := r.db.Transaction(func(tx *gorm.DB) error {
		var hours []struct {
			CreatedTime int64
			Bytes       int64
		}
		if err := tx.Model(&model.TrafficFlow{}).
			Select("created_time, SUM(in_flow + out_flow) AS bytes").
			Where("scope = ? AND object_id = 0 AND created_time BETWEEN ? AND ? AND (in_flow + out_flow) > 0", TrafficFlowScopeGlobal, start, now.UnixMilli()).
			Group("created_time").Order("created_time").Scan(&hours).Error; err != nil {
			return err
		}
		for _, hour := range hours {
			if hour.CreatedTime >= split {
				out.Today += hour.Bytes
				continue
			}
			out.Yesterday += hour.Bytes
			if hour.Bytes > out.Peak {
				out.Peak = hour.Bytes
				out.PeakStart = time.UnixMilli(hour.CreatedTime).In(now.Location())
			}
		}

		rank := func(q *gorm.DB, order string, rows *[]TelegramRanking) error {
			if report.Limit > 0 {
				q = q.Limit(report.Limit)
			}
			return q.Order("bytes DESC, " + order).Scan(rows).Error
		}
		if report.Tunnels {
			q := tx.Model(&model.Tunnel{}).
				Select("name, in_flow + out_flow AS bytes").
				Where("in_flow + out_flow > 0")
			if err := rank(q, "id", &out.Tunnels); err != nil {
				return err
			}
		}
		if report.Forwards {
			q := tx.Model(&model.Forward{}).
				Select("name, in_flow + out_flow AS bytes").
				Where("in_flow + out_flow > 0")
			if err := rank(q, "id", &out.Forwards); err != nil {
				return err
			}
		}
		return nil
	})
	return out, err
}
