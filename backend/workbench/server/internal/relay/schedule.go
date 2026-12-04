package relay

import (
	"fmt"
	"strconv"
	"strings"
	"time"

	"github.com/robfig/cron/v3"
)

const (
	FactScheduleAt    = "schedule.at"
	FactScheduleEvery = "schedule.every"
	FactScheduleCron  = "schedule.cron"

	MinEverySeconds = 60
)

var scheduleCronParser = cron.NewParser(cron.Minute | cron.Hour | cron.Dom | cron.Month | cron.Dow)

func IsScheduleEvent(event string) bool {
	switch event {
	case FactScheduleAt, FactScheduleEvery, FactScheduleCron:
		return true
	default:
		return false
	}
}

func validateScheduleConfig(cfg map[string]any) error {
	event := str(cfg["event"])
	tzName := strings.TrimSpace(str(cfg["timezone"]))
	if tzName == "" {
		tzName = "UTC"
	}
	if _, err := time.LoadLocation(tzName); err != nil {
		return fmt.Errorf("时区无效: %s", tzName)
	}
	switch event {
	case FactScheduleAt:
		at := strings.TrimSpace(str(cfg["at"]))
		if at == "" {
			return fmt.Errorf("定时触发需要 at（RFC3339）")
		}
		if _, err := time.Parse(time.RFC3339, at); err != nil {
			return fmt.Errorf("at 须为 RFC3339 时间: %w", err)
		}
	case FactScheduleEvery:
		sec := intFrom(cfg["every_seconds"])
		if sec < MinEverySeconds {
			return fmt.Errorf("周期触发至少 %d 秒", MinEverySeconds)
		}
	case FactScheduleCron:
		expr := strings.TrimSpace(str(cfg["cron"]))
		if expr == "" {
			return fmt.Errorf("cron 触发需要表达式")
		}
		if strings.Contains(expr, "CRON_TZ=") {
			return fmt.Errorf("请用 timezone 字段，不要写在 cron 表达式里")
		}
		if _, err := scheduleCronParser.Parse(expr); err != nil {
			return fmt.Errorf("cron 表达式无效（需五段）: %w", err)
		}
	}
	return nil
}

// NextFire returns the next fire time for a schedule trigger node after `after`.
// For one-shot `at`, returns zero Time when already consumed (after >= at).
func NextFire(cfg map[string]any, after time.Time) (time.Time, error) {
	event := str(cfg["event"])
	tzName := strings.TrimSpace(str(cfg["timezone"]))
	if tzName == "" {
		tzName = "UTC"
	}
	loc, err := time.LoadLocation(tzName)
	if err != nil {
		return time.Time{}, err
	}
	after = after.In(loc)
	switch event {
	case FactScheduleAt:
		at, err := time.Parse(time.RFC3339, strings.TrimSpace(str(cfg["at"])))
		if err != nil {
			return time.Time{}, err
		}
		at = at.In(loc)
		if !after.Before(at) {
			return time.Time{}, nil
		}
		return at.UTC(), nil
	case FactScheduleEvery:
		sec := intFrom(cfg["every_seconds"])
		if sec < MinEverySeconds {
			return time.Time{}, fmt.Errorf("every_seconds too small")
		}
		return after.Add(time.Duration(sec) * time.Second).UTC(), nil
	case FactScheduleCron:
		sched, err := scheduleCronParser.Parse(strings.TrimSpace(str(cfg["cron"])))
		if err != nil {
			return time.Time{}, err
		}
		return sched.Next(after).UTC(), nil
	default:
		return time.Time{}, fmt.Errorf("not a schedule event")
	}
}

func intFrom(v any) int {
	switch t := v.(type) {
	case int:
		return t
	case int64:
		return int(t)
	case float64:
		return int(t)
	case string:
		n, _ := strconv.Atoi(strings.TrimSpace(t))
		return n
	default:
		return 0
	}
}
