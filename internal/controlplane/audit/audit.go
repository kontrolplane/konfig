// Package audit records who ran what across a fleet, and authorises the
// requests that change one.
//
// The authentication middleware already puts the user, organisation, and email
// in the request context, so attributing an action needs no extra lookup: these
// helpers read the claims the caller arrived with.
//
// Every write is best-effort. An audit insert that fails must not turn a working
// converge into a failed one, so the error is logged loudly and the operation
// continues. That is the right trade for a fleet tool - refusing to converge
// because a history row would not write is a worse outage than a gap in the log -
// but it does mean the log is evidence rather than proof, and a monitored
// deployment should alert on the error line.
//
// Auditing is postgres-only, like authentication: with a nil database there are
// no organisations and no users to attribute to, so every method returns
// silently and RequireManager allows everything, which is the fully-open
// development mode checkAuthConfig guards.
package audit

import (
	"context"
	"database/sql"
	"fmt"
	"log/slog"
	"net/http"
	"strings"

	"github.com/google/uuid"

	"github.com/kontrolplane/konfig/pkg/middlewares"
	"github.com/kontrolplane/konfig/pkg/queries"
	"github.com/kontrolplane/konfig/pkg/types"
)

// Recorder appends audit entries and gates manager-only routes. A nil database
// disables both, which is what a test without a database runs with.
type Recorder struct {
	db *sql.DB
}

// NewRecorder returns a Recorder writing to db. A nil db is valid and means
// "auditing off": every method becomes a no-op and RequireManager allows the
// request, matching the open development mode.
func NewRecorder(db *sql.DB) Recorder {
	return Recorder{db: db}
}

// Record appends one entry, logging and swallowing any failure.
//
// Request and Machine below cover the two attributed shapes and are what most
// call sites want. This stays exported for the cases neither fits: system work
// that has to record a failure outcome, which Machine cannot express.
//
// The context belongs to whatever is being audited - the request that ran the
// command, the loop that fired the schedule - so an entry is written on the same
// terms as the work it describes, and an abandoned request does not leave a
// query behind to record something nobody is waiting for.
func (a Recorder) Record(ctx context.Context, args queries.RecordAuditParams) {

	if a.db == nil || args.OrganisationId == uuid.Nil {
		return
	}

	if err := queries.RecordAudit(ctx, a.db, args); err != nil {
		slog.Error("recording audit entry failed",
			slog.String("action", args.Action),
			slog.String("target", args.Target),
			slog.Any("error", err))
	}
}

// Request records an action attributed to the caller of r. Used on the
// fleet-mutating routes, where the question after an incident is which person
// aimed which function at which hosts.
// An authenticated route always carries a user claim, but it is guarded anyway
// so a route later moved outside the middleware records as system rather than
// silently attributing to the nil user.
func (a Recorder) Request(r *http.Request, action, target string, outcome types.AuditOutcome, detail map[string]interface{}) {

	if a.db == nil {
		return
	}

	organisationId := middlewares.GetOrganisationIdentifier(r.Context())
	if organisationId == uuid.Nil {
		return
	}

	kind := types.ActorSystem
	var actorId *uuid.UUID
	if id := middlewares.GetUserIdentifier(r.Context()); id != uuid.Nil {
		kind = types.ActorUser
		actorId = &id
	}

	a.Record(r.Context(), queries.RecordAuditParams{
		OrganisationId: organisationId,
		ActorKind:      kind,
		ActorId:        actorId,
		ActorLabel:     middlewares.GetEmail(r.Context()),
		Action:         action,
		Target:         target,
		Detail:         detail,
		Outcome:        outcome,
	})
}

// Machine records an action konfig took on its own: a schedule firing, a
// reactor answering a beacon, a forge webhook starting a sync. label names the
// rule so the entry reads as "schedule nightly_converge" rather than an
// anonymous system event.
func (a Recorder) Machine(ctx context.Context, organisationId uuid.UUID, kind types.ActorKind, label, action, target string, detail map[string]interface{}) {

	a.Record(ctx, queries.RecordAuditParams{
		OrganisationId: organisationId,
		ActorKind:      kind,
		ActorLabel:     label,
		Action:         action,
		Target:         target,
		Detail:         detail,
		Outcome:        types.AuditSuccess,
	})
}

// RequireManager authorises a fleet-mutating request: only an owner or admin may
// change what runs on a host.
//
// These four routes (`POST /run`, `POST /agents/{id}/apply`,
// `POST /orchestrations/{id}/run`, `DELETE /agents/{id}`) needed only a valid
// session, so the role model was inverted where it mattered most: a `member`
// could not upload a file-store artifact or change the git source, both of which
// are manager-gated, but could run an arbitrary root command on every host in the
// organisation, push desired state to any one of them, or deregister them. A
// member reads the fleet now; changing it is a manager's.
//
// The role is read from the database rather than from a JWT claim, following the
// same path `pkg/handlers.requireManager` takes. That is deliberate: a role
// revoked in the console then applies to the next request, instead of when the
// holder's token happens to expire.
// Authentication is off without a database, where there is no user to have a
// role and every route is open by design (see checkAuthConfig). A refusal is
// recorded as denied, which the audit log keeps distinct from failed: a rejected
// attempt at a fleet-wide command is the more interesting entry.
func (a Recorder) RequireManager(w http.ResponseWriter, r *http.Request, action, target string) bool {

	if a.db == nil {
		return true
	}

	user, err := queries.GetUser(r.Context(), a.db, middlewares.GetUserIdentifier(r.Context()))
	if err != nil {
		http.Error(w, "Unauthorized", http.StatusUnauthorized)
		return false
	}

	if !types.IsOrgManager(user.Role) {
		a.Request(r, action, target, types.AuditDenied, map[string]interface{}{"role": user.Role})
		http.Error(w, "forbidden", http.StatusForbidden)
		return false
	}

	return true
}

// ActionFor maps a fan-out function to its audit action. `command` gets its own
// action because running arbitrary shell as root across a fleet is the thing an
// incident review looks for first, and it should be filterable on its own rather
// than buried among pings.
func ActionFor(function string) string {
	switch function {
	case "command":
		return types.AuditRunCommand
	case "converge":
		return types.AuditAgentConverge
	default:
		return types.AuditRunFunction
	}
}

// SelectorSummary renders a selector as the one-line target an operator would
// recognise ("role=web, environment in [prod,staging]"). An empty selector is the
// whole fleet, which is worth saying in words rather than leaving blank.
func SelectorSummary(selector types.Selector) string {

	if len(selector.Requirements) == 0 {
		return "all agents"
	}

	parts := make([]string, 0, len(selector.Requirements))
	for _, requirement := range selector.Requirements {
		switch {
		case len(requirement.Values) > 0:
			parts = append(parts, fmt.Sprintf("%s %s [%s]",
				requirement.Fact, requirement.Operator, strings.Join(requirement.Values, ",")))
		case requirement.Value != "":
			parts = append(parts, fmt.Sprintf("%s %s %s",
				requirement.Fact, requirement.Operator, requirement.Value))
		default:
			parts = append(parts, fmt.Sprintf("%s %s", requirement.Fact, requirement.Operator))
		}
	}
	return strings.Join(parts, ", ")
}
