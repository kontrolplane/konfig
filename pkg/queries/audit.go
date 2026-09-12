package queries

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"time"

	"github.com/google/uuid"
	"github.com/kontrolplane/konfig/pkg/types"
)

// RecordAuditParams carries one audited action. Actor is split into kind, id, and
// label so machine-triggered work (a schedule, a reactor) records as cleanly as a
// person: only ActorKind is mandatory.
type RecordAuditParams struct {
	OrganisationId uuid.UUID
	ActorKind      types.ActorKind
	ActorId        *uuid.UUID
	ActorLabel     string
	Action         string
	Target         string
	Detail         map[string]interface{}
	Outcome        types.AuditOutcome
}

const recordAuditQuery = `
INSERT INTO audit_log (organisation_id, actor_kind, actor_id, actor_label, action, target, detail, outcome)
VALUES ($1, $2, $3, $4, $5, $6, $7, $8);
`

// RecordAudit appends one entry to the organisation's audit log.
//
// An audit write must never turn a working operation into a failed one, so the
// caller is expected to log and continue rather than abort on error (see
// auditAction in the controlplane). It is written on the request path rather than
// asynchronously so that a denied attempt is recorded before the response is
// returned: a queue that drops on shutdown would lose exactly the entries an
// incident review wants.
func RecordAudit(ctx context.Context, db *sql.DB, args RecordAuditParams) error {

	if args.OrganisationId == uuid.Nil {
		return fmt.Errorf("audit entry needs an organisation")
	}
	if args.ActorKind == "" {
		return fmt.Errorf("audit entry needs an actor kind")
	}
	if args.Action == "" {
		return fmt.Errorf("audit entry needs an action")
	}

	detail := []byte("{}")
	if len(args.Detail) > 0 {
		encoded, err := json.Marshal(args.Detail)
		if err != nil {
			return fmt.Errorf("encoding audit detail: %w", err)
		}
		detail = encoded
	}

	outcome := args.Outcome
	if outcome == "" {
		outcome = types.AuditSuccess
	}

	_, err := db.ExecContext(ctx, recordAuditQuery,
		args.OrganisationId, string(args.ActorKind), args.ActorId, args.ActorLabel,
		args.Action, args.Target, detail, string(outcome))
	if err != nil {
		return fmt.Errorf("recording audit entry: %w", err)
	}
	return nil
}

// ListAuditParams filters a read of the log. Zero values mean "no filter", so the
// bare call returns the organisation's most recent entries.
type ListAuditParams struct {
	OrganisationId uuid.UUID
	Action         string
	ActorId        *uuid.UUID
	Since          time.Time
	Limit          int
	Offset         int
}

const (
	auditPageDefault = 100
	auditPageMax     = 1000
)

const listAuditQuery = `
SELECT id, organisation_id, actor_kind, actor_id, actor_label, action, target, detail, outcome, created_at
FROM audit_log
WHERE` + auditFilterPredicate + `
ORDER BY created_at DESC
LIMIT $5 OFFSET $6;
`

// ListAudit returns an organisation's audit entries, newest first. Always
// org-scoped in SQL rather than filtered afterwards, so a caller cannot read
// another organisation's history by omitting a check.
//
// A malformed detail blob must not hide the entry: the actor and action are
// the parts that matter, so decode best-effort. A read that ends early on a
// connection reset would otherwise return a short log with no error, which
// is the one thing an audit trail must not do.
func ListAudit(ctx context.Context, db *sql.DB, args ListAuditParams) ([]types.AuditEntry, error) {

	limit := args.Limit
	if limit <= 0 {
		limit = auditPageDefault
	}
	if limit > auditPageMax {
		limit = auditPageMax
	}
	offset := args.Offset
	if offset < 0 {
		offset = 0
	}

	rows, err := db.QueryContext(ctx, listAuditQuery,
		args.OrganisationId, args.Action, args.ActorId, nullableTime(args.Since), limit, offset)
	if err != nil {
		return nil, fmt.Errorf("listing audit entries: %w", err)
	}
	defer rows.Close()

	entries := []types.AuditEntry{}
	for rows.Next() {
		var (
			entry  types.AuditEntry
			kind   string
			out    string
			detail []byte
		)
		if err := rows.Scan(&entry.Id, &entry.OrganisationId, &kind, &entry.ActorId, &entry.ActorLabel,
			&entry.Action, &entry.Target, &detail, &out, &entry.CreatedAt); err != nil {
			return nil, fmt.Errorf("scanning audit entry: %w", err)
		}
		entry.ActorKind = types.ActorKind(kind)
		entry.Outcome = types.AuditOutcome(out)
		if len(detail) > 0 {
			_ = json.Unmarshal(detail, &entry.Detail)
		}
		entries = append(entries, entry)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("reading audit entries: %w", err)
	}

	return entries, nil
}

// The predicate is written out once and shared by the list and the count, which
// is the only way the two cannot disagree.
const auditFilterPredicate = `
  organisation_id = $1
  AND ($2 = '' OR action = $2)
  AND ($3::uuid IS NULL OR actor_id = $3)
  AND ($4::timestamptz IS NULL OR created_at >= $4)`

const countAuditQuery = `SELECT count(*) FROM audit_log WHERE` + auditFilterPredicate + `;`

// CountAudit returns how many entries match the same filters ListAudit applies,
// so a paged read can report a total that describes the page it is paging
// through.
//
// It counted the whole organisation before, ignoring every filter: a review
// narrowed to `run.command` got a page of command entries under a total counting
// pings, syncs and reveals as well, so the pager offered pages that came back
// empty and the number on the screen answered a question nobody had asked. The
// same mistake the job list made and fixed - filtering has to happen in the
// query, not after it.
func CountAudit(ctx context.Context, db *sql.DB, args ListAuditParams) (int, error) {

	var total int
	if err := db.QueryRowContext(ctx, countAuditQuery,
		args.OrganisationId, args.Action, args.ActorId, nullableTime(args.Since)).Scan(&total); err != nil {
		return 0, fmt.Errorf("counting audit entries: %w", err)
	}
	return total, nil
}

// nullableTime renders a zero time as SQL NULL, which is what makes the
// `$n::timestamptz IS NULL OR ...` guard in the predicate mean "no filter".
func nullableTime(at time.Time) interface{} {
	if at.IsZero() {
		return nil
	}
	return at
}
