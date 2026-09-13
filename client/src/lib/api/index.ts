// Thin typed wrapper over fetch. Requests carry the Authorization cookie
// (credentials: 'include'); a 401 clears it and bounces to /login.

import { runtimeConfig } from '@/lib/runtime-config'
import type { BuildInfo } from '@/features/settings/version'
import type {
  AuditEntry,
  Agent,
  Artifact,
  AuthenticationMethods,
  ConvergeSummary,
  DesiredState,
  GitSource,
  InstalledPackage,
  Module,
  Reactor,
  Orchestration,
  OrchestrationRun,
  Schedule,
  Invitation,
  Job,
  Member,
  Page,
  PlanReport,
  Value,
  Profile,
  Role,
  Task,
  User,
  VulnerabilityReport,
} from './types'

export const BASE_URL = runtimeConfig().apiUrl

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message)
    this.name = 'ApiError'
  }
}

// Drop the session cookie client-side. The cookie is non-HttpOnly so the app
// can read/clear it; the server also clears it on logout.
export function clearAuthCookie() {
  document.cookie = 'Authorization=; Path=/; Max-Age=0; SameSite=Lax'
}

// request performs one API call and decodes the response.
//
// An expired or invalid session clears the cookie and sends the user to login,
// skipping the public invitation preview so a signed-out visitor can still view
// it. A 5xx body leaks internal detail such as database errors, so users get a
// generic message, while 4xx messages - an apply parse error, say - are
// meaningful and are kept. An empty body decodes to undefined.
async function send(path: string, init?: RequestInit): Promise<Response> {
  const response = await fetch(`${BASE_URL}${path}`, {
    ...init,
    credentials: 'include',
    headers: { 'Content-Type': 'application/json', ...init?.headers },
  })

  if (!response.ok) {
    if (response.status === 401 && !path.startsWith('/invitations/')) {
      clearAuthCookie()
      if (window.location.pathname !== '/login') window.location.assign('/login')
    }
    const detail = (await response.text()) || response.statusText
    const message =
      response.status >= 500 ? 'Something went wrong on our end. Please try again.' : detail
    throw new ApiError(response.status, message)
  }

  return response
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await send(path, init)
  const text = await response.text()
  return (text ? JSON.parse(text) : undefined) as T
}

// The same call, without the JSON decode.
//
// A handful of routes answer with bytes rather than a document - `GET
// /files/{name}` returns the artifact itself, an nginx.conf or a certificate -
// and putting those through `request` throws on the way in, because it parses
// every body. This shares `send`, so the session handling, the 5xx message
// scrubbing and the ApiError shape are identical; only the decode differs.
// Here rather than in a feature, so there stays one place that knows how this
// console talks to the controlplane.
export async function requestText(path: string, init?: RequestInit): Promise<string> {
  const response = await send(path, init)
  return response.text()
}

const qs = (params: Record<string, string | number | undefined>) => {
  const search = new URLSearchParams()
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== '') search.set(key, String(value))
  }
  const s = search.toString()
  return s ? `?${s}` : ''
}

export const api = {
  authentication: {
    // Full-page redirect: the server bounces to GitHub and back, setting the cookie.
    githubLoginUrl: `${BASE_URL}/authentication/github`,
    // Which sign-in methods this controlplane offers, so the login page renders
    // only what works here. Public: read before a session exists.
    methods: () => request<AuthenticationMethods>('/authentication/methods'),
    // Username/password sign-in (BASIC_AUTH_USER/PASSWORD on the controlplane).
    // The server sets the Authorization cookie and returns the same token, which
    // is what `konfig login` stores.
    login: (user: string, password: string) =>
      request<{ token: string }>('/authentication/login', {
        method: 'POST',
        headers: { Authorization: `Basic ${btoa(`${user}:${password}`)}` },
      }),
    logout: () => request<void>('/authentication/logout', { method: 'POST' }),
  },

  agents: {
    // No pagination on the server; lists are filtered client-side.
    list: () => request<Agent[]>('/agents'),
    get: (id: string) => request<Agent>(`/agents/${encodeURIComponent(id)}`),
    // Task history, newest first. Paged: an agent converging every five minutes
    // for a month holds thousands of rows, each carrying its full result text,
    // so the endpoint serves a page and says how much is behind it.
    tasks: (id: string, params: { page?: number; limit?: number } = {}) =>
      request<Page<Task>>(`/agents/${encodeURIComponent(id)}/tasks${qs(params)}`),
    // The latest converge (state) task per agent, for fleet convergence health.
    latestStateTasks: () => request<Task[]>('/agents/tasks/latest'),
    // Per-agent applied/not-applied resource counts from each agent's last real
    // converge, keyed by agent id.
    convergeSummary: () => request<Record<string, ConvergeSummary>>('/agents/converge-summary'),
    // The desired state currently applied to the agent.
    state: (id: string) => request<DesiredState>(`/agents/${encodeURIComponent(id)}/state`),
    // Dry-run the agent's current effective desired state; returns a task whose
    // result/error is a per-resource "would change"/"unchanged" report.
    test: (id: string) =>
      request<Task>(`/agents/${encodeURIComponent(id)}/test`, { method: 'POST' }),
    // Converge the agent now: re-apply its merged desired state without waiting
    // out the drift interval. Writes no configuration - the state is whatever
    // the git source already declared - so it does not cross the read-only rule
    // that keeps profiles, values and modules in git. Manager-only.
    converge: (id: string) =>
      request<Task>(`/agents/${encodeURIComponent(id)}/apply`, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain' },
        body: '',
      }),
    // Profiles currently applying to this agent.
    profiles: (id: string) => request<Profile[]>(`/agents/${encodeURIComponent(id)}/profiles`),
    // The packages this agent reported installed, from its last
    // `query packages`. Empty for an agent that has never run one, which is not
    // the same as an agent with nothing installed.
    inventory: (id: string) =>
      request<InstalledPackage[]>(`/agents/${encodeURIComponent(id)}/inventory`),
    remove: (id: string) =>
      request<void>(`/agents/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  },

  tasks: {
    get: (id: string) => request<Task>(`/tasks/${encodeURIComponent(id)}`),
  },

  // What advisory data says about the packages the fleet reported holding.
  //
  // Always a report, never a bare list: three different things read as "no
  // vulnerabilities" - lookup not configured, no inventory collected, and a
  // fleet with nothing known against it - and only the last is good news.
  vulnerabilities: {
    list: (params: { id?: string } = {}) =>
      request<VulnerabilityReport>(`/vulnerabilities${qs(params)}`),
  },

  // Fleet jobs: every fan-out, whoever or whatever triggered it. Read-only, so
  // it costs nothing against the git thesis - a job is history, not config - and
  // it is what turns a colleague's CLI run, a schedule, a reactor and an
  // orchestration step into one auditable surface instead of four.
  jobs: {
    // `status` and `trigger` are the controlplane's own filters (listJobs reads
    // both), so the jobs list can narrow server-side rather than filtering the
    // page in hand the way it does today.
    list: (params: { page?: number; limit?: number; status?: string; trigger?: string } = {}) =>
      request<Page<Job>>(`/jobs${qs(params)}`),
    get: (id: string) => request<Job>(`/jobs/${encodeURIComponent(id)}`),
    // Per-agent results as they land, then a final done event. An EventSource
    // consumes it, so only the URL lives here.
    streamUrl: (id: string) => `${BASE_URL}/jobs/${encodeURIComponent(id)}/stream`,
    // Stops the waves that have not gone out yet. Deliberately not called
    // "cancelled" anywhere it surfaces: the handler answers `already_dispatched`
    // and a note saying the hosts already sent this job will still run it, and
    // an operator acts on that difference. Manager-gated.
    cancel: (id: string) =>
      request<{
        job_id: string
        status: string
        already_dispatched: number
        note: string
      }>(`/jobs/${encodeURIComponent(id)}/cancel`, { method: 'POST' }),
    // Re-dispatches only the agents that failed, and answers the new job plus
    // the agent ids it went to. Manager-gated.
    rerun: (id: string) =>
      request<{ job: Job; agents: string[] }>(`/jobs/${encodeURIComponent(id)}/rerun`, {
        method: 'POST',
      }),
  },

  // Who ran what across the fleet. Manager-gated on the controlplane, read-only
  // by construction: there is no route that writes or deletes an entry, and the
  // console offers none either.
  // What this controlplane build is. Public, like /health and /metrics: it names
  // a build and never a fleet, so the console can read it before a session
  // exists and warn about skew on the login page.
  version: {
    get: () => request<BuildInfo>('/version'),
  },

  audit: {
    list: (
      params: {
        action?: string
        actor?: string
        since?: string
        limit?: number
        offset?: number
      } = {},
    ) => request<{ entries: AuditEntry[]; total: number }>(`/audit${qs(params)}`),
  },

  user: {
    get: () => request<User>('/user'),
    update: (patch: Partial<Pick<User, 'first_name' | 'last_name' | 'avatar' | 'avatar_color'>>) =>
      request<User>('/user', { method: 'PATCH', body: JSON.stringify(patch) }),
  },

  organisation: {
    members: (params: { page?: number; limit?: number; query?: string } = {}) =>
      request<Page<Member>>(`/organisation/members${qs(params)}`),
    setMemberRole: (userId: string, role: Role) =>
      request<void>(`/organisation/members/${encodeURIComponent(userId)}`, {
        method: 'PATCH',
        body: JSON.stringify({ role }),
      }),
    removeMember: (userId: string) =>
      request<void>(`/organisation/members/${encodeURIComponent(userId)}`, { method: 'DELETE' }),
    // The token an agent sets as AGENT_TOKEN to enrol in this organisation.
    agentToken: () => request<{ agent_token: string }>('/organisation/agent-token'),
    regenerateAgentToken: () =>
      request<{ agent_token: string }>('/organisation/agent-token', { method: 'POST' }),
  },

  // Profiles: named, org-scoped config documents applied to agents by a
  // selector. Read-only over the API. Managed as code in a git source.
  profiles: {
    list: () => request<Profile[]>('/profiles'),
    // Converge every online agent the profile matches, now. Like the agent-level
    // converge, this writes no config: it re-applies what git already declared,
    // which is why a git-driven console can offer it without a second source of
    // truth. Manager-only.
    converge: (id: string) =>
      request<{ converged: number }>(`/profiles/${encodeURIComponent(id)}/converge`, {
        method: 'POST',
      }),
    // Dry-run the profile across every matching agent; returns agentId -> taskId
    // so each report can be polled.
    test: (id: string) =>
      request<Record<string, string>>(`/profiles/${encodeURIComponent(id)}/test`, {
        method: 'POST',
      }),
  },

  // What a git ref would change across the fleet, before it merges. Nothing is
  // dispatched and no agent is contacted: the controlplane clones the ref,
  // renders each agent's would-be state with the same code a converge uses, and
  // diffs it against the state that agent was last sent.
  plan: {
    ref: (ref: string) =>
      request<PlanReport>('/plan', { method: 'POST', body: JSON.stringify({ ref }) }),
  },

  // Values: org-scoped key/value data targeted at agents by a selector, merged
  // (highest priority wins) and exposed to config templates as value.<key>.
  // Read-only over the API. Managed as code in a git source.
  values: {
    list: () => request<Value[]>('/values'),
  },

  // Reactors: event-to-action rules. Read-only over the API. Managed as code
  // in a git source.
  reactors: {
    list: () => request<Reactor[]>('/reactors'),
  },

  // The event stream is consumed with an EventSource (see the events page), so
  // only its URL lives here. history=N replays the last N stored events before
  // the live tail (needs JetStream on the server; a no-op without it).
  events: {
    streamUrl: `${BASE_URL}/events/stream`,
    historyUrl: (n: number) => `${BASE_URL}/events/stream?history=${n}`,
  },

  // Orchestrations: multi-agent workflows. Definitions are read-only over the
  // API (managed as code in a git source); running one remains an API action.
  orchestrations: {
    list: () => request<Orchestration[]>('/orchestrations'),
    run: (id: string) =>
      request<OrchestrationRun>(`/orchestrations/${encodeURIComponent(id)}/run`, {
        method: 'POST',
      }),
    runs: () => request<OrchestrationRun[]>('/orchestration-runs'),
    getRun: (id: string) =>
      request<OrchestrationRun>(`/orchestration-runs/${encodeURIComponent(id)}`),
  },

  // Schedules: cron-triggered runs. Read-only over the API. Managed as code in
  // a git source.
  schedules: {
    list: () => request<Schedule[]>('/schedules'),
  },

  // Modules: reusable, parameterized config bundles included into profiles.
  // Read-only over the API. Managed as code in a git source.
  modules: {
    list: () => request<Module[]>('/modules'),
  },

  // Files: the org file store. A `file` resource references an artifact with
  // source = "konfig://<name>".
  files: {
    list: () => request<Artifact[]>('/files'),
    // Content is the raw body (not JSON); returns { name, hash, size }.
    put: (name: string, content: string) =>
      request<{ id: string; name: string; hash: string; size: number }>(
        `/files/${encodeURIComponent(name)}`,
        { method: 'PUT', headers: { 'Content-Type': 'text/plain' }, body: content },
      ),
    remove: (name: string) =>
      request<{ status: string }>(`/files/${encodeURIComponent(name)}`, { method: 'DELETE' }),
  },

  // Git source: sync the org file store from a git repo's files/ directory.
  gitSource: {
    get: () => request<GitSource>('/git-source'),
    // Full-page redirect: install the GitHub App so the controlplane can clone a
    // private repo, then GitHub returns to the setup callback which records it.
    githubInstallUrl: `${BASE_URL}/git-source/github/install`,
    set: (repo: string, branch: string) =>
      request<{ status: string }>('/git-source', {
        method: 'PUT',
        body: JSON.stringify({ repo, branch }),
      }),
    sync: () => request<{ status: string; sha: string }>('/git-source/sync', { method: 'POST' }),
    remove: () => request<{ status: string }>('/git-source', { method: 'DELETE' }),
  },

  invitations: {
    list: (params: { page?: number; limit?: number } = {}) =>
      request<Page<Invitation>>(`/invitations${qs(params)}`),
    create: (body: { email: string; role: Role; team_id: string | null }) =>
      request<Invitation>('/invitations', { method: 'POST', body: JSON.stringify(body) }),
    remove: (invitationId: string) =>
      request<void>(`/invitations/${encodeURIComponent(invitationId)}`, { method: 'DELETE' }),
    // Public: preview an invitation by its token (no session required).
    preview: (token: string) => request<Invitation>(`/invitations/${encodeURIComponent(token)}`),
    accept: (token: string) =>
      request<Invitation>(`/invitations/${encodeURIComponent(token)}/accept`, { method: 'POST' }),
  },
}
