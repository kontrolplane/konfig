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
  task_type: string
  payload: Record<string, unknown>
  status: TaskStatus
  result?: string
  error?: string
  created_at: string
}

// One file in an agent's desired state.
export interface FileResource {
  name: string
  path: string
  content: string
  mode?: string
  owner?: string
  group?: string
}

// One package in an agent's desired state.
export interface PackageResource {
  name: string
  ensure: 'present' | 'absent'
}

// One service in an agent's desired state.
export interface ServiceResource {
  name: string
  ensure: 'running' | 'stopped'
}

// One service in an agent's desired state.
export interface CommandResource {
  name: string
  run: string
  creates?: string
  unless?: string
  onlyif?: string
}

export interface UserResource {
  name: string
  ensure: 'present' | 'absent'
  uid?: string
  gid?: string
  shell?: string
  home?: string
  authorized_keys?: string[]
}

export interface GroupResource {
  name: string
  ensure: 'present' | 'absent'
  gid?: string
}

export interface CronResource {
  name: string
  ensure: 'present' | 'absent'
  command: string
  schedule: string
  user?: string
}

export interface GitResource {
  name: string
  repo: string
  path: string
  rev?: string
}

export interface ArchiveResource {
  name: string
  source: string
  path: string
  sha256?: string
  creates?: string
}

export interface SysctlResource {
  name: string
  value: string
}

export interface MountResource {
  name: string
  device: string
  fstype?: string
  options?: string
  ensure: 'mounted' | 'unmounted'
}

export interface KernelModuleResource {
  name: string
  ensure: 'present' | 'absent'
}

export interface LineResource {
  name: string
  path: string
  line: string
  ensure: 'present' | 'absent'
}

export interface BlockResource {
  name: string
  path: string
  block: string
  marker?: string
  ensure: 'present' | 'absent'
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

// An agent's applied vs not-applied resource counts from its last real converge.
export interface ConvergeSummary {
  applied: number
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

// A page of results from a paginated list endpoint.
export interface Page<T> {
  items: T[]
  total: number
  page: number
  limit: number
}
