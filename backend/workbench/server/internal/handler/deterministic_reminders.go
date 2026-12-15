package handler

import (
	"context"
	"time"
)

func (h *Handler) RunDeterministicReminders(ctx context.Context) {
	h.runPatrolCheck(ctx, "system-reminders", 25*time.Second, func(ctx context.Context) error {
		if _, err := h.DB.Exec(ctx, "SELECT reconcile_team_mcp_confirmations()"); err != nil {
			return err
		}
		if _, err := h.DB.Exec(ctx, "SELECT reconcile_team_mcp_sends()"); err != nil {
			return err
		}
		if _, err := h.DB.Exec(ctx, "SELECT reconcile_blueprint_missing_delivery()"); err != nil {
			return err
		}
		const firstDelay = 24 * time.Hour
		const escalationDelay = 48 * time.Hour
		_, err := h.DB.Exec(ctx, "SELECT reconcile_issue_review_reminders(make_interval(hours => $1),make_interval(hours => $2))",
			int(firstDelay/time.Hour), int(escalationDelay/time.Hour))
		if err != nil {
			return err
		}
		const blueprintStartDelayHours = 24
		_, err = h.DB.Exec(ctx, "SELECT reconcile_blueprint_start_reminders(make_interval(hours => $1))", blueprintStartDelayHours)
		if err != nil {
			return err
		}
		_, err = h.DB.Exec(ctx, "SELECT reconcile_issue_time_reminders()")
		return err
	})
}
