package handlers

import (
	"database/sql"
	"log/slog"
	"net/http"
	"strconv"
	"time"

	"github.com/google/uuid"
	"github.com/kontrolplane/konfig/pkg/queries"
)

// ListAudit returns the caller's organisation audit log, newest first.
//
// Manager-only. The log names who ran what across the fleet, which is a record of
// colleagues' actions rather than configuration, so it sits behind the same role
// gate as membership management rather than being readable by every member.
//
// Read-only by construction: there is no handler that writes or deletes an entry.
// The controlplane appends on the request path, and retention prunes by age; an
// operator who wants a longer horizon ships entries off the box rather than
// editing this table.
//
// Filters: ?action=run.command, ?actor=<user uuid>, ?since=<RFC3339>,
// ?limit / ?offset. Every read is org-scoped in SQL, so a filter cannot widen it.
//
// Out-of-range paging values are clamped by the query rather than rejected:
// a bad ?limit should not fail an incident review. The same args the list
// ran with, so the total describes the page rather than the organisation: a
// review narrowed to one action must not be told how many entries it is not
// looking at.
func ListAudit(db *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {

		user, ok := requireManager(db, w, r)
		if !ok {
			return
		}

		query := r.URL.Query()
		args := queries.ListAuditParams{
			OrganisationId: user.OrganisationId,
			Action:         query.Get("action"),
		}

		if raw := query.Get("actor"); raw != "" {
			actorId, err := uuid.Parse(raw)
			if err != nil {
				http.Error(w, "actor must be a uuid", http.StatusBadRequest)
				return
			}
			args.ActorId = &actorId
		}

		if raw := query.Get("since"); raw != "" {
			since, err := time.Parse(time.RFC3339, raw)
			if err != nil {
				http.Error(w, "since must be an RFC3339 timestamp", http.StatusBadRequest)
				return
			}
			args.Since = since
		}

		if raw := query.Get("limit"); raw != "" {
			if limit, err := strconv.Atoi(raw); err == nil {
				args.Limit = limit
			}
		}
		if raw := query.Get("offset"); raw != "" {
			if offset, err := strconv.Atoi(raw); err == nil {
				args.Offset = offset
			}
		}

		entries, err := queries.ListAudit(r.Context(), db, args)
		if err != nil {
			slog.Error("fetching audit entries unsuccessful", slog.Any("error", err))
			http.Error(w, "internal server error", http.StatusInternalServerError)
			return
		}

		total, err := queries.CountAudit(r.Context(), db, args)
		if err != nil {
			slog.Error("counting audit entries unsuccessful", slog.Any("error", err))
			http.Error(w, "internal server error", http.StatusInternalServerError)
			return
		}

		JSON(w, http.StatusOK, map[string]interface{}{
			"entries": entries,
			"total":   total,
		})
	}
}
