package types

import (
	"time"

	"github.com/google/uuid"
)

// ActorKind says what triggered an audited action. Most fleet work is not a
// person clicking something: a schedule fires on cron, a reactor answers a
// beacon, a forge webhook starts a sync. Recording the kind keeps those
// attributable without pretending a user asked.
type ActorKind string

const (
	ActorUser     ActorKind = "user"
	ActorSchedule ActorKind = "schedule"
	ActorReactor  ActorKind = "reactor"
	ActorWebhook  ActorKind = "webhook"
	ActorSystem   ActorKind = "system"
)

// AuditOutcome is what became of the attempt. Denied is separate from failure on
// purpose: a rejected attempt is the more interesting one to review.
type AuditOutcome string

const (
	AuditSuccess AuditOutcome = "success"
	AuditFailure AuditOutcome = "failure"
	AuditDenied  AuditOutcome = "denied"
)

// Audit actions. Named "<subject>.<verb>" so the log groups by subject when
// sorted, and so a filter on a prefix ("run.") is meaningful.
const (
	AuditRunCommand      = "run.command"
	AuditRunFunction     = "run.function"
	AuditAgentConverge   = "agent.converge"
	AuditAgentApply      = "agent.apply"
	AuditAgentDelete     = "agent.delete"
	AuditProfileConverge = "profile.converge"
	AuditGitSourceSet    = "gitsource.set"
	AuditGitSourceSync   = "gitsource.sync"
	AuditSecretsReveal   = "secrets.reveal"
	AuditOrchestrateRun  = "orchestration.run"
)

// AuditEntry is one append-only record of who did what to which hosts. Detail
// carries structured context (a selector, a job id, a target count) and
// deliberately never carries the arguments themselves: a command line or a
// rendered value can hold a secret, and this table is read by anyone who can read
// the organisation.
type AuditEntry struct {
	Id             uuid.UUID              `json:"id"`
	OrganisationId uuid.UUID              `json:"organisation_id"`
	ActorKind      ActorKind              `json:"actor_kind"`
	ActorId        *uuid.UUID             `json:"actor_id,omitempty"`
	ActorLabel     string                 `json:"actor_label,omitempty"`
	Action         string                 `json:"action"`
	Target         string                 `json:"target,omitempty"`
	Detail         map[string]interface{} `json:"detail,omitempty"`
	Outcome        AuditOutcome           `json:"outcome"`
	CreatedAt      time.Time              `json:"created_at"`
}
