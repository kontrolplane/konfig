// The console's view of the API's wire shapes.
//
// The domain types are generated from pkg/types by `make types` and re-exported
// here, so the Go structs the API actually serialises are the one definition of
// the shape. This file used to hand-maintain all of them under a comment asking
// the next person to keep them in sync; nothing made that true, and a renamed
// json tag reached the console as an undefined field rendered on the page rather
// than as a compile error.
//
// Renamed on the way through where the console's vocabulary differs from Go's:
// a `file` block is a FileResource here because `File` in a React codebase is
// the DOM's. The alias is the only place that mapping lives.
//
// What stays hand-written is below the re-exports, and only two kinds of thing
// qualify: envelope shapes that belong to a handler rather than to a domain type,
// and the string unions Go models as a bare `string`.

import type {
  TaskStatus,
  DesiredState as DesiredStateResources,
  Job as JobRecord,
  User as UserRecord,
  TeamMember as TeamMemberRecord,
  Invitation as InvitationRecord,
  ResourceSource,
  OrphanedResource,
} from './generated'

export type {
  // Fleet.
  Agent,
  AgentStatus,
  Task,
  TaskStatus,

  // The package inventory a `query packages` collected, and what advisory data
  // says about it. The two are separate types on purpose: the first is a fact
  // konfig collected and can vouch for, the second is a relay of somebody
  // else's opinion.
  InstalledPackage,
  Vulnerability,
  VulnerabilityReport,

  // Desired state and its resources.
  Requisites,
  ResourceResult,
  ResourceSource,
  StateReport as StateReportData,
  Change as ResourceChange,
  Verdict as ResourceVerdict,
  File as FileResource,
  Package as PackageResource,
  Service as ServiceResource,
  Command as CommandResource,
  UserAccount as UserResource,
  Group as GroupResource,
  Cron as CronResource,
  Git as GitResource,
  Archive as ArchiveResource,
  Sysctl as SysctlResource,
  Mount as MountResource,
  KernelModule as KernelModuleResource,
  LineInFile as LineResource,
  BlockInFile as BlockResource,
  PkgRepo as PkgRepoResource,
  SystemdUnit as SystemdUnitResource,
  Beacon as BeaconResource,

  // Config objects, declared in the git source and read-only over the API.
  Selector,
  SelectorOperator,
  Requirement,
  Include,
  Profile,
  Value,
  Module,
  ModuleParameter,
  Reactor,
  Orchestration,
  OrchestrationRun,
  Step,
  StepResult,
  StepStatus,
  OrchestrationRunStatus,
  Schedule,
  ScheduleTarget,
  GitSource,
  Artifact,

  // People and organisations.

  // Audit and events.
  AuditEntry,
  ActorKind,
  AuditOutcome,
  Event as FleetEvent,

  // What a host holds that nothing declares any more.
  OrphanedResource,
} from './generated'

// Two fields in generated.ts are optional where the wire is nullable, because
// tygo renders a Go pointer as `field?: T` and has nowhere to put the `null` a
// `*T` with no `omitempty` actually serialises to:
//
//   types.Invitation.TeamId    `json:"team_id"`        -> team_id?: string
//   types.GitSource.LastSyncedAt `json:"last_synced_at"` -> last_synced_at?: string
//
// Both are sent as `null`, never absent. Nothing in the console breaks on it
// today - the one reader of each is a truthiness check, and `api.invitations
// .create` already takes `team_id: string | null` on the way in - so they are
// not re-declared here: widening them would be a type change landing on files
// other agents hold, for no behaviour. The fix belongs upstream, as
// `json:"...,omitempty"` on both tags (making the generated optional honest) or
// a tygo mapping that emits `T | null` for a non-omitempty pointer.

// The envelopes below wrap a generated type with fields the endpoint adds.
//
// Each is an anonymous or unexported struct in the controlplane - the agent-state
// response is built inline in getAgentState, and jobReport is package-private -
// so there is no Go type to generate them from. Extending the generated record
// is what keeps the shared half honest: rename a field in pkg/types and these
// break with it.
//
// The upstream fix is to lift both into a package the API's response shapes live
// in, the way pkg/types holds the domain ones. Until then they are here, and
// each names the handler it describes.

// GET /agents/{id}/state: the agent's merged desired state, plus where each
// resource came from and how it last converged.
export interface DesiredState extends DesiredStateResources {
  sources?: Record<string, ResourceSource>
  outcomes?: Record<string, ResourceOutcome>
  converged_at?: string | null
  // What this host still holds that the configuration no longer declares. The
  // negative of everything else in this response, and the reason it rides along
  // with it rather than a route of its own.
  orphans?: OrphanedResource[]
  // The commit this host's last successful converge was rendered from, and the
  // one the organisation has synced now. Both, so the page comparing them cannot
  // compare against a different organisation's answer.
  converged_sha?: string
  source_sha?: string
}

// One agent's result within a job (controlplane jobAgentResult).
export interface JobAgentResult {
  agent_id: string
  task_id: string
  status: TaskStatus
  result?: string
  error?: string
}

// GET /jobs/{id}: the job plus its per-agent results and roll-up. The extras are
// optional because the list endpoint serves the bare record with summaries.
//
// `agents` is `| null` and not merely optional, because the list endpoint sends
// the key with a null value rather than omitting it: controlplane jobReport
// declares `Agents []jobAgentResult` with no `omitempty`, GET /jobs sets it to
// nil, and encoding/json writes a nil slice as `null`. Typed as `?:` alone this
// was a lie that happened not to bite - every reader uses `?.` or `?? []`, both
// of which absorb null - and the first one to write `job.agents !== undefined`
// would have got an array-shaped nothing and mapped over it.
export interface Job extends JobRecord {
  agents?: JobAgentResult[] | null
  returned?: number
  total?: number
  complete?: boolean
  failed?: number
}

// A paged list. The envelope belongs to pkg/handlers.Paged rather than to any
// domain type, which is why it is not generated: it is the same four fields
// whatever it wraps.
export interface Page<T> {
  items: T[]
  total: number
  page: number
  limit: number
}

// What a git ref would change across the fleet (POST /plan).
//
// A handler-level shape rather than a domain type: the plan is computed per
// request and stored nowhere, so it has no Go struct in pkg/types to generate
// from. The field names are the contract with internal/controlplane/plan.go.
//
// A plan carries resource *ids* and never content - no diff bodies, no rendered
// values - which is what makes it safe to read beside a pull request even when a
// change touches a sealed value.
export interface PlanResource {
  // "<kind>.<name>", e.g. "file.app_config".
  id: string
  action: 'added' | 'removed' | 'changed'
}

export interface PlanAgent {
  agent_id: string
  changes: PlanResource[]
  unchanged: number
  // Set when the agent's state could not be rendered from the ref, which is
  // itself a finding: the ref would fail to converge on this host.
  error?: string
}

export interface PlanReport {
  ref: string
  sha: string
  // Agents with a difference, most to do first; agents with none are counted
  // rather than listed.
  agents: PlanAgent[]
  matched: number
  changed: number
  // Agents whose plan could not be computed. Counted apart from `changed`
  // because "we cannot tell" is not "nothing changes", and a reader must not
  // fold one into the other.
  no_baseline: number
}

// Which sign-in methods this deployment offers (GET /authentication/methods).
// `enabled` is false when the controlplane runs without a database:
// authentication is off and the console needs no sign-in. A handler-level
// response, assembled from configuration rather than from a stored type.
export interface AuthenticationMethods {
  enabled: boolean
  github: boolean
  basic: boolean
}

// Per-agent applied/not-applied counts from an agent's last real converge,
// tallied by the controlplane from a state task's report rather than stored.
export interface ConvergeSummary {
  changed: number
  managed: number
  not_applied: number
  converged_at: string | null
}

// The signed-in user plus the organisation context the session carries. The
// console composes it from the session and GET /user; there is no single Go
// struct with this shape.
export interface Account {
  id: string
  organisation_id: string
  email: string
  role: Role
  first_name: string
  last_name: string
  avatar?: string
  avatar_color?: string
}

// The unions below are stronger than their Go counterparts on purpose.
//
// Each is a plain `string` field in pkg/types, so tygo can only render it as
// `string` and generating them would lose the check that catches a misspelt
// comparison at build time. They are the console's own narrowing of a field it
// knows the range of, and each names the Go field it narrows so the two can be
// checked against each other by eye.
//
// The right fix is upstream - a named string type with a const block in
// pkg/types, the way AgentStatus and ActorKind already are, which would generate
// these automatically. Until then they live here.

// Narrows types.User.Role / types.TeamMember.Role.
export type Role = 'owner' | 'admin' | 'member'

// The two records carrying a role, with it narrowed. Everything else about them
// is generated, so a field added to types.User arrives here without an edit.
export interface User extends Omit<UserRecord, 'role'> {
  role: Role
}

export interface Member extends Omit<TeamMemberRecord, 'role'> {
  role: Role
}

export interface Invitation extends Omit<InvitationRecord, 'role' | 'status'> {
  role: Role
  status: InvitationStatus
}

// managers can change roles, remove members, manage teams and invitations.
export const isManager = (role: Role | undefined) => role === 'owner' || role === 'admin'

// Narrows types.Invitation.Status.
export type InvitationStatus = 'pending' | 'accepted' | 'revoked' | 'expired'

// Narrows types.Schedule.Kind.
export type ScheduleKind = 'run' | 'orchestration'

// Narrows types.Reactor.Action.
export type ReactorAction = 'converge' | 'run' | 'webhook'

// Narrows the per-resource outcome the controlplane derives from a converge
// report (see parseConvergeOutcomes).
export type ResourceOutcome = 'applied' | 'unchanged' | 'failed' | 'skipped'

// StepStatus and OrchestrationRunStatus are NOT here: pkg/types models both as
// named types with const blocks, so they generate. Hand-writing them is what put
// 'completed' in the union when the controlplane has always sent 'succeeded' -
// a value the console's own status maps then had to carry as a stray key the
// type said could not exist. Generating them turned that into a compile error.
