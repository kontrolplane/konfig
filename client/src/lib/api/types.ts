// Mirrors pkg/types (Go). Field names track the Go JSON tags, so keep them in
// sync when a model changes.

// Sign-in methods a controlplane offers (GET /authentication/methods). enabled
// is false when the controlplane runs without a database: authentication is off
// and the console needs no sign-in.
export interface AuthenticationMethods {
  enabled: boolean
  github: boolean
  basic: boolean
}

export type AgentStatus = 'online' | 'offline' | 'unreachable'

export interface Agent {
  id: string
  // Which organisation the agent enrolled into; empty when it carries the global
  // token and is unassigned.
  organisation_id?: string
  name: string
  status: AgentStatus
  last_seen: string
  // Facts the agent reports about its host: hostname, os, arch.
  facts?: Record<string, string>
}

export type TaskStatus = 'pending' | 'running' | 'completed' | 'failed'

export interface Task {
  id: string
  agent_id: string
  // The fan-out job this task belongs to, when it came from one.
  job_id?: string
  task_type: string
  payload: Record<string, unknown>
  status: TaskStatus
  result?: string
  error?: string
  // The structured converge report a state task produces: a verdict, the fields
  // that moved, a diff and a duration per resource. `result` stays the flat text
  // derived from it, so a reader of either keeps working.
  report?: StateReportData
  created_at: string
}

// One field a resource moved. Neither side ever carries file content: that is
// what `diff` is for, and content can be a secret a report may not repeat.
export interface ResourceChange {
  field: string
  from?: string
  to?: string
}

export type ResourceVerdict = 'changed' | 'unchanged' | 'skipped' | 'failed'

export interface ResourceResult {
  // "<kind>.<name>", the id requisites and provenance use.
  id: string
  verdict: ResourceVerdict
  // The detail a verdict alone cannot carry: a failure's message, the requisite
  // that caused a skip, or what a change did.
  reason?: string
  changes?: ResourceChange[]
  diff?: string
  duration_ms: number
}

// A whole converge. The four counts are stored rather than derived, so a
// filtered view still reports the run's real shape, and they add up to the
// resources in the run.
export interface StateReportData {
  results: ResourceResult[]
  changed: number
  failed: number
  skipped: number
  unchanged: number
  text?: string
}

// Ordering and refresh relationships, embedded in every resource the way
// types.Requisites is in Go. The console does not render these yet, but the API
// sends them, and a field the client cannot name is a field it can never show.
export interface Requisites {
  require?: string[]
  watch?: string[]
  on_changes?: string[]
  // The mirror of on_changes against the failed set: run this resource only when
  // a named resource *failed*. What lets a converge roll back or raise an alarm
  // itself rather than leaving an operator to notice.
  on_fail?: string[]
  // Guards, on every resource rather than only on `command`: skip when this path
  // exists, when this command succeeds, or unless it does. A satisfied guard is
  // an unchanged no-op, never a skip.
  creates?: string
  unless?: string
  only_if?: string
}

// One file in an agent's desired state.
export interface FileResource extends Requisites {
  name: string
  path: string
  content: string
  mode?: string
  owner?: string
  group?: string
  // file (default) | directory | symlink | absent. A `file` resource is not only
  // inline content, and the state tab cannot say which kind it is without this.
  ensure?: 'file' | 'directory' | 'symlink' | 'absent'
  // Content pulled from the file store (`konfig://name`) instead of inlined, and
  // the hash it was dispatched as.
  source?: string
  source_hash?: string
  // Renders the sourced content with the agent's facts and values.
  render?: boolean
  // Applies mode and ownership to a directory's contents.
  recurse?: boolean
  // A command run against the candidate file before it is moved into place, with
  // %s replaced by the temporary path (`sshd -t -f %s`). A non-zero exit fails
  // the resource and the destination is never touched.
  validate?: string
}

// One package in an agent's desired state.
export interface PackageResource extends Requisites {
  name: string
  ensure: 'present' | 'absent'
  // A pinned version, spelled the way the host's package manager spells it.
  // Absent means any version, which is what an unpinned package converges to.
  version?: string
}

// One service in an agent's desired state.
export interface ServiceResource extends Requisites {
  name: string
  ensure: 'running' | 'stopped'
  // Boot persistence, converged separately from whether the service is running.
  // Undefined means it is derived from `ensure` rather than declared, so the
  // console shows a chip only when a document asked for it explicitly.
  enabled?: boolean
}

// One service in an agent's desired state.
export interface CommandResource extends Requisites {
  name: string
  run: string
  creates?: string
  unless?: string
  // only_if, not onlyif: the Go tag was renamed and this mirror was not, so the
  // guard chip never rendered and a guarded command looked unguarded here.
  only_if?: string
}

export interface UserResource extends Requisites {
  name: string
  ensure: 'present' | 'absent'
  uid?: string
  gid?: string
  shell?: string
  home?: string
  authorized_keys?: string[]
}

export interface GroupResource extends Requisites {
  name: string
  ensure: 'present' | 'absent'
  gid?: string
}

export interface CronResource extends Requisites {
  name: string
  ensure: 'present' | 'absent'
  command: string
  schedule: string
  user?: string
}

export interface GitResource extends Requisites {
  name: string
  repository: string
  path: string
  revision?: string
  // Discards local modifications before checking out. Off by default, because it
  // destroys work; worth showing precisely because of that.
  force_reset?: boolean
}

export interface ArchiveResource extends Requisites {
  name: string
  source: string
  path: string
  sha256?: string
  creates?: string
}

export interface SysctlResource extends Requisites {
  name: string
  value: string
}

export interface MountResource extends Requisites {
  name: string
  device: string
  fs_type?: string
  options?: string
  ensure: 'mounted' | 'unmounted'
}

export interface KernelModuleResource extends Requisites {
  name: string
  ensure: 'present' | 'absent'
}

export interface LineResource extends Requisites {
  name: string
  path: string
  line: string
  ensure: 'present' | 'absent'
  // The fields that decide whether a directive is replaced in place or appended:
  // without them the state tab cannot show why one line_in_file rewrites and
  // another adds a second directive.
  regexp?: string
  after?: string
  before?: string
}

export interface BlockResource extends Requisites {
  name: string
  path: string
  block: string
  marker?: string
  ensure: 'present' | 'absent'
}

// A third-party package repository. The apt-only coordinates (suites,
// components, architectures) sit beside the shared ones because one declaration
// converges on every distro: the agent renders whichever fields its host's
// package manager understands.
export interface PkgRepoResource extends Requisites {
  name: string
  ensure: 'present' | 'absent'
  uri?: string
  description?: string
  suites?: string[]
  components?: string[]
  architectures?: string[]
  // The signing key, inline or fetched. The key itself is never rendered — it is
  // long, it is not what an operator is checking, and `key_url` vs inline is the
  // distinction worth seeing, since one is reviewed in the repository and the
  // other is whatever the fetch returned.
  key?: string
  key_url?: string
  // All three default to true when the document omits them, so the console must
  // read an absent field as on rather than off.
  gpg_check?: boolean
  enabled?: boolean
  refresh?: boolean
}

// A systemd unit: the file, the daemon-reload, and the enablement and run state.
// `enabled` and `state` are both optional and mean "leave this half alone" when
// absent, which is what a .timer paired with a oneshot .service needs.
export interface SystemdUnitResource extends Requisites {
  name: string
  ensure: 'present' | 'absent'
  content?: string
  path?: string
  enabled?: boolean
  state?: 'started' | 'stopped'
  daemon_reload?: boolean
}

// The full set of resources an agent should converge to. Field names track the
// Go JSON tags on types.DesiredState.
export interface DesiredState {
  files: FileResource[]
  packages: PackageResource[]
  services: ServiceResource[]
  commands: CommandResource[]
  users: UserResource[]
  groups: GroupResource[]
  crons: CronResource[]
  gits: GitResource[]
  archives: ArchiveResource[]
  sysctls: SysctlResource[]
  mounts: MountResource[]
  kernel_modules: KernelModuleResource[]
  lines: LineResource[]
  blocks: BlockResource[]
  pkgrepos?: PkgRepoResource[]
  systemd_units?: SystemdUnitResource[]
  // Agent-side watchers. A beacon is not converged like the resources above: it
  // arms a poll on the host that emits a fleet event when the condition it
  // watches changes, which is what a reactor answers.
  beacons?: BeaconResource[]
  // Maps a resource id ("<type>.<name>", e.g. "package.nginx", "cmd.deploy") to
  // the layer that contributed it, so the UI can link back to the profile or
  // module responsible.
  sources: Record<string, ResourceSource>
  // Maps the same resource id to the outcome of the last converge: 'applied',
  // 'unchanged', 'failed', or 'skipped'. Empty until the agent has converged.
  outcomes: Record<string, ResourceOutcome>
  // When that converge ran; absent until the agent has converged once.
  converged_at?: string
}

export type ResourceOutcome = 'applied' | 'unchanged' | 'failed' | 'skipped'

// What triggered an audited action. Most fleet work is not a person clicking
// something — a schedule fires on cron, a reactor answers a beacon, a forge
// webhook starts a sync — so the kind is recorded rather than pretending a user
// asked.
export type ActorKind = 'user' | 'schedule' | 'reactor' | 'webhook' | 'system'

// What became of the attempt. `denied` is separate from `failure` deliberately:
// a rejected attempt is the more interesting one to review.
export type AuditOutcome = 'success' | 'failure' | 'denied'

// One append-only record of who did what to which hosts.
//
// `detail` carries structured context — a selector, a job id, a target count —
// and deliberately never carries the arguments themselves: a command line or a
// rendered value can hold a secret, and this log is readable by every manager in
// the organisation.
export interface AuditEntry {
  id: string
  organisation_id: string
  actor_kind: ActorKind
  // Absent for a machine actor: a schedule has no user id.
  actor_id?: string
  // Captured at the time, so an entry still reads after a rename or a departure.
  actor_label?: string
  action: string
  target?: string
  detail?: Record<string, unknown>
  outcome: AuditOutcome
  created_at: string
}

// An agent's last real converge, counted by outcome. `changed` and `managed` are
// both in the desired state; keeping them apart is what lets a run that touched
// nothing read as "unchanged" instead of as work the agent did not do.
export interface ConvergeSummary {
  changed: number
  managed: number
  not_applied: number
  converged_at: string | null
}

// Where a merged resource came from. `origin` is 'manual' (a per-agent apply),
// 'profile' (a matching profile's own document), or 'module' (a module a
// matching profile includes); the profile/module fields are set accordingly.
export interface ResourceSource {
  origin: 'manual' | 'profile' | 'module'
  profile_id?: string
  profile_name?: string
  module_id?: string
  module_name?: string
}

// A profile is a named, org-scoped config document with a selector that targets
// agents by their facts. Field names track the Go JSON tags.
export type SelectorOperator = 'equals' | 'not_equals' | 'matches' | 'in' | 'exists'

export interface Requirement {
  fact: string
  operator: SelectorOperator
  // `in` carries multiple values; the other value operators use `value`;
  // `exists` uses neither.
  value?: string
  values?: string[]
}

// An empty requirements list matches all agents.
export interface Selector {
  requirements: Requirement[]
}

// A module included into a profile, referenced by the module's NAME, with the
// args passed to its parameters (exposed to the module's document as params.<name>).
export interface Include {
  module: string
  args: Record<string, string>
}

export interface Profile {
  id: string
  // Where this profile is declared in the config repo ("profiles/web.hcl").
  // The read-only rule is the product's argument rather than a limitation, and
  // it only reads that way if the page answers "where do I change this".
  document_path?: string
  name: string
  selector: Selector
  document: string
  priority: number
  includes: Include[]
  created_at: string
  updated_at: string
}

// A value is org-scoped key/value data targeted at agents by a selector. Its
// data is merged (highest priority wins) and exposed to config templates as
// `value.<key>`. Mirrors the profile shape.
export interface Value {
  id: string
  name: string
  selector: Selector
  data: Record<string, string>
  priority: number
  created_at: string
  updated_at: string
}

// One named parameter of a module, with an optional default value.
export interface ModuleParameter {
  name: string
  default?: string
}

// A module is a reusable, parameterized config bundle. Its document is rendered
// with the agent's facts + value plus a `params.<name>` map.
export interface Module {
  id: string
  // Where this module is declared in the config repo ("modules/nginx.hcl").
  document_path?: string
  name: string
  document: string
  parameters: ModuleParameter[]
  created_at: string
  updated_at: string
}

// Auth + access. Field names track the Go JSON tags (kontrolplane's surface).

export type Role = 'owner' | 'admin' | 'member'

// managers can change roles, remove members, manage teams and invitations.
export const isManager = (role: Role | undefined) => role === 'owner' || role === 'admin'

export interface User {
  id: string
  organisation_id: string
  email: string
  role: Role
  first_name: string
  last_name: string
  avatar: string
  avatar_color: string
  provider: string
  provider_user_id: string
  created_at: string
  updated_at: string
}

// The JWT payload decoded from the Authorization cookie. Only the fields the
// client reads to render the current account; the server owns the rest.
export interface Account {
  id: string
  organisation_id: string
  email: string
  role: Role
  first_name: string
  last_name: string
  avatar: string
  avatar_color: string
}

export interface Member {
  user_id: string
  email: string
  first_name: string
  last_name: string
  role: Role
  avatar: string
}

export type InvitationStatus = 'pending' | 'accepted' | 'revoked' | 'expired'

export interface Invitation {
  id: string
  organisation_name: string
  email: string
  role: Role
  team_id: string | null
  team_name: string | null
  token: string
  status: InvitationStatus
  created_at: string
  expires_at: string
}

// An artifact in the org file store, referenced by `source = "konfig://<name>"`.
export interface Artifact {
  id: string
  name: string
  hash: string
  size: number
  created_at: string
  updated_at: string
}

// A git repo the org file store syncs from.
export interface GitSource {
  id: string
  repo: string
  branch: string
  // The GitHub App installation cloned with for a private repo; 0 means none
  // (public repo or local path).
  github_installation_id: number
  last_sha: string
  last_synced_at: string | null
  last_error: string
  created_at: string
  updated_at: string
}

// A reactor action kind.
export type ReactorAction = 'converge' | 'run' | 'webhook'

// A reactor: an org-scoped rule that fires an action when a fleet event matches
// its pattern. An empty category or event is a wildcard for that field.
export interface Reactor {
  id: string
  name: string
  category: string
  event: string
  action: ReactorAction
  function?: string
  args?: Record<string, unknown>
  webhook_url?: string
  created_at: string
  updated_at: string
}

// A fleet event as delivered over the events stream.
export interface FleetEvent {
  id: string
  org_id?: string
  category: string
  name: string
  agent_id?: string
  data?: Record<string, unknown>
  timestamp: string
}

// One step of an orchestration: a function fanned out to the agents a selector
// matches, optionally batched and gated behind earlier steps.
export interface Step {
  name: string
  selector: Selector
  function: string
  args?: Record<string, unknown>
  batch?: string
  require?: string[]
  continue_on_failure?: boolean
}

// An orchestration: an ordered, multi-agent workflow.
export interface Orchestration {
  id: string
  name: string
  steps: Step[]
  created_at: string
  updated_at: string
}

export type StepStatus = 'pending' | 'running' | 'succeeded' | 'failed' | 'skipped'
export type OrchestrationRunStatus = 'running' | 'succeeded' | 'failed'

// One step's progress within a run.
export interface StepResult {
  name: string
  job_id?: string
  status: StepStatus
  returned: number
  total: number
}

// One execution of an orchestration.
export interface OrchestrationRun {
  id: string
  orchestration_id: string
  name: string
  status: OrchestrationRunStatus
  steps: StepResult[]
  created_at: string
  updated_at: string
}

export type ScheduleKind = 'run' | 'orchestration'

// What a schedule runs when it fires.
export interface ScheduleTarget {
  selector?: Selector
  function?: string
  args?: Record<string, unknown>
  batch?: string
  orchestration_id?: string
}

// A cron-triggered run or orchestration.
export interface Schedule {
  id: string
  name: string
  cron: string
  kind: ScheduleKind
  target: ScheduleTarget
  last_run_at?: string | null
  created_at: string
  updated_at: string
}

// A beacon watches one local condition and emits an event when it *changes*:
// edge-triggered, not on every poll. It carries no requisites, since nothing
// orders a watcher against the resources around it.
export interface BeaconResource {
  name: string
  // file | service | disk
  type: string
  // file: the watched path
  path?: string
  // service: the watched service
  service?: string
  // disk: the watched mount point
  mount_point?: string
  // disk: the percent-used that fires it
  threshold?: number
  // seconds between polls (default 10)
  interval?: number
}

// One agent's return within a fleet job.
export interface JobAgentResult {
  agent_id: string
  task_id: string
  status: TaskStatus
  result?: string
  error?: string
}

// A fleet fan-out: one function dispatched to every agent a selector matched.
//
// The console had no notion of this at all, so a colleague's `konfig run` was
// invisible, a reactor that converged forty hosts left only forty loose
// `state.result` events, and an orchestration step rendered `job <uuid>` as dead
// text. Reading them costs nothing against the git thesis: a job is history, not
// configuration.
export interface Job {
  id: string
  // What caused this fan-out when it was not a person: "reactor restart_nginx",
  // "schedule nightly_converge". Empty for an operator's own run.
  trigger?: string
  function: string
  args?: Record<string, unknown>
  targets: number
  created_at: string
  // The report half, present on the job endpoints.
  agents: JobAgentResult[]
  returned: number
  total: number
  complete: boolean
}


// A page of results from a paginated list endpoint.
export interface Page<T> {
  items: T[]
  total: number
  page: number
  limit: number
}
