// Thin typed wrapper over fetch. Requests carry the Authorization cookie
// (credentials: 'include'); a 401 clears it and bounces to /login.

import type {
  Agent,
  ApplyFormat,
  Artifact,
  DesiredState,
  GitSource,
  Module,
  ModuleParameter,
  Include,
  Reactor,
  ReactorAction,
  Orchestration,
  OrchestrationRun,
  Step,
  Schedule,
  ScheduleKind,
  ScheduleTarget,
  Invitation,
  Member,
  Page,
  Value,
  Profile,
  Role,
  Selector,
  Task,
  Team,
  TeamRef,
  User,
} from './types'

export const BASE_URL = import.meta.env.VITE_API_URL ?? 'http://localhost:10720'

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

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${BASE_URL}${path}`, {
    ...init,
    credentials: 'include',
    headers: { 'Content-Type': 'application/json', ...init?.headers },
  })

  if (!response.ok) {
    // An expired/invalid session: clear the cookie and send the user to login.
    // Skip the public invitation preview so a signed-out visitor can still view it.
    if (response.status === 401 && !path.startsWith('/invitations/')) {
      clearAuthCookie()
      if (window.location.pathname !== '/login') window.location.assign('/login')
    }
    const detail = (await response.text()) || response.statusText
    // 5xx bodies leak internal detail (DB errors, etc.); show users a generic message.
    // 4xx messages (e.g. an apply parse error) are meaningful, keep them.
    const message =
      response.status >= 500 ? 'Something went wrong on our end. Please try again.' : detail
    throw new ApiError(response.status, message)
  }

  // Empty body decodes to undefined.
  const text = await response.text()
  return (text ? JSON.parse(text) : undefined) as T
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
    logout: () => request<void>('/authentication/logout', { method: 'POST' }),
  },

  agents: {
    // No pagination on the server; lists are filtered client-side.
    list: () => request<Agent[]>('/agents'),
    get: (id: string) => request<Agent>(`/agents/${encodeURIComponent(id)}`),
    // Task history, newest first.
    tasks: (id: string) => request<Task[]>(`/agents/${encodeURIComponent(id)}/tasks`),
    // The latest converge (state) task per agent, for fleet convergence health.
    latestStateTasks: () => request<Task[]>('/agents/tasks/latest'),
    // The desired state currently applied to the agent.
    state: (id: string) => request<DesiredState>(`/agents/${encodeURIComponent(id)}/state`),
    // Apply takes the raw config document (not JSON) and returns the tasks it
    // dispatched; a 400 carries the parser's plain-text error.
    apply: (id: string, format: ApplyFormat, config: string) =>
      request<Task[]>(`/agents/${encodeURIComponent(id)}/apply?format=${format}`, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain' },
        body: config,
      }),
    // Dispatch a one-off shell task; returns the created task.
    createTask: (id: string, command: string) =>
      request<Task>(`/agents/${encodeURIComponent(id)}/tasks`, {
        method: 'POST',
        body: JSON.stringify({ task_type: 'shell', payload: { command } }),
      }),
    // Dry-run the agent's current effective desired state; returns a task whose
    // result/error is a per-resource "would change"/"unchanged" report.
    test: (id: string) =>
      request<Task>(`/agents/${encodeURIComponent(id)}/test`, { method: 'POST' }),
    // Teams this agent is assigned to.
    teams: (id: string) => request<TeamRef[]>(`/agents/${encodeURIComponent(id)}/teams`),
    setTeams: (id: string, teamIds: string[]) =>
      request<void>(`/agents/${encodeURIComponent(id)}/teams`, {
        method: 'PUT',
        body: JSON.stringify({ team_ids: teamIds }),
      }),
    // Profiles currently applying to this agent.
    profiles: (id: string) => request<Profile[]>(`/agents/${encodeURIComponent(id)}/profiles`),
    remove: (id: string) =>
      request<void>(`/agents/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  },

  tasks: {
    get: (id: string) => request<Task>(`/tasks/${encodeURIComponent(id)}`),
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

  // Profiles: named, org-scoped config documents applied to agents by a selector.
  profiles: {
    list: () => request<Profile[]>('/profiles'),
    get: (id: string) => request<Profile>(`/profiles/${encodeURIComponent(id)}`),
    create: (body: {
      name: string
      selector: Selector
      format: ApplyFormat
      document: string
      priority: number
      includes: Include[]
    }) => request<{ id: string }>('/profiles', { method: 'POST', body: JSON.stringify(body) }),
    update: (
      id: string,
      body: {
        name: string
        selector: Selector
        format: ApplyFormat
        document: string
        priority: number
        includes: Include[]
      },
    ) =>
      request<{ status: string }>(`/profiles/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: JSON.stringify(body),
      }),
    remove: (id: string) =>
      request<{ status: string }>(`/profiles/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    // Agents currently matching this profile (for an impact count).
    agents: (id: string) => request<Agent[]>(`/profiles/${encodeURIComponent(id)}/agents`),
    // Apply the profile to matching agents immediately.
    converge: (id: string) =>
      request<{ converged: number }>(`/profiles/${encodeURIComponent(id)}/converge`, {
        method: 'POST',
      }),
    // Dry-run the profile on every matching online agent; returns a map of
    // agent id -> the dispatched task id, each polled like any other task.
    test: (id: string) =>
      request<Record<string, string>>(`/profiles/${encodeURIComponent(id)}/test`, {
        method: 'POST',
      }),
  },

  // Values: org-scoped key/value data targeted at agents by a selector, merged
  // (highest priority wins) and exposed to config templates as value.<key>.
  values: {
    list: () => request<Value[]>('/values'),
    get: (id: string) => request<Value>(`/values/${encodeURIComponent(id)}`),
    create: (body: {
      name: string
      selector: Selector
      data: Record<string, string>
      priority: number
    }) => request<{ id: string }>('/values', { method: 'POST', body: JSON.stringify(body) }),
    update: (
      id: string,
      body: {
        name: string
        selector: Selector
        data: Record<string, string>
        priority: number
      },
    ) =>
      request<{ status: string }>(`/values/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: JSON.stringify(body),
      }),
    remove: (id: string) =>
      request<{ status: string }>(`/values/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    // Agents currently matching this value's selector (impact list on the edit page).
    agents: (id: string) => request<Agent[]>(`/values/${encodeURIComponent(id)}/agents`),
  },

  // Modules: reusable, parameterized config bundles included into profiles.
  reactors: {
    list: () => request<Reactor[]>('/reactors'),
    get: (id: string) => request<Reactor>(`/reactors/${encodeURIComponent(id)}`),
    create: (body: {
      name: string
      category: string
      event: string
      action: ReactorAction
      function?: string
      args?: Record<string, unknown>
      webhook_url?: string
    }) => request<{ id: string }>('/reactors', { method: 'POST', body: JSON.stringify(body) }),
    update: (
      id: string,
      body: {
        name: string
        category: string
        event: string
        action: ReactorAction
        function?: string
        args?: Record<string, unknown>
        webhook_url?: string
      },
    ) =>
      request<{ status: string }>(`/reactors/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: JSON.stringify(body),
      }),
    remove: (id: string) =>
      request<{ status: string }>(`/reactors/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  },

  // The event stream is consumed with an EventSource (see the events page), so
  // only its URL lives here.
  events: {
    streamUrl: `${BASE_URL}/events/stream`,
  },

  orchestrations: {
    list: () => request<Orchestration[]>('/orchestrations'),
    get: (id: string) => request<Orchestration>(`/orchestrations/${encodeURIComponent(id)}`),
    create: (body: { name: string; steps: Step[] }) =>
      request<{ id: string }>('/orchestrations', { method: 'POST', body: JSON.stringify(body) }),
    update: (id: string, body: { name: string; steps: Step[] }) =>
      request<{ status: string }>(`/orchestrations/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: JSON.stringify(body),
      }),
    remove: (id: string) =>
      request<{ status: string }>(`/orchestrations/${encodeURIComponent(id)}`, {
        method: 'DELETE',
      }),
    run: (id: string) =>
      request<OrchestrationRun>(`/orchestrations/${encodeURIComponent(id)}/run`, {
        method: 'POST',
      }),
    runs: () => request<OrchestrationRun[]>('/orchestration-runs'),
    getRun: (id: string) =>
      request<OrchestrationRun>(`/orchestration-runs/${encodeURIComponent(id)}`),
  },

  schedules: {
    list: () => request<Schedule[]>('/schedules'),
    get: (id: string) => request<Schedule>(`/schedules/${encodeURIComponent(id)}`),
    create: (body: { name: string; cron: string; kind: ScheduleKind; target: ScheduleTarget }) =>
      request<{ id: string }>('/schedules', { method: 'POST', body: JSON.stringify(body) }),
    update: (
      id: string,
      body: { name: string; cron: string; kind: ScheduleKind; target: ScheduleTarget },
    ) =>
      request<{ status: string }>(`/schedules/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: JSON.stringify(body),
      }),
    remove: (id: string) =>
      request<{ status: string }>(`/schedules/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  },

  modules: {
    list: () => request<Module[]>('/modules'),
    get: (id: string) => request<Module>(`/modules/${encodeURIComponent(id)}`),
    create: (body: {
      name: string
      format: ApplyFormat
      document: string
      parameters: ModuleParameter[]
    }) => request<{ id: string }>('/modules', { method: 'POST', body: JSON.stringify(body) }),
    update: (
      id: string,
      body: {
        name: string
        format: ApplyFormat
        document: string
        parameters: ModuleParameter[]
      },
    ) =>
      request<{ status: string }>(`/modules/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: JSON.stringify(body),
      }),
    remove: (id: string) =>
      request<{ status: string }>(`/modules/${encodeURIComponent(id)}`, { method: 'DELETE' }),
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
    set: (repo: string, branch: string) =>
      request<{ status: string }>('/git-source', {
        method: 'PUT',
        body: JSON.stringify({ repo, branch }),
      }),
    sync: () => request<{ status: string; sha: string }>('/git-source/sync', { method: 'POST' }),
    remove: () => request<{ status: string }>('/git-source', { method: 'DELETE' }),
  },

  teams: {
    list: (params: { page?: number; limit?: number } = {}) =>
      request<Page<Team>>(`/teams${qs(params)}`),
    create: (name: string) =>
      request<{ team_id: string }>('/teams', { method: 'POST', body: JSON.stringify({ name }) }),
    rename: (teamId: string, name: string) =>
      request<void>(`/teams/${encodeURIComponent(teamId)}`, {
        method: 'PATCH',
        body: JSON.stringify({ name }),
      }),
    remove: (teamId: string) =>
      request<void>(`/teams/${encodeURIComponent(teamId)}`, { method: 'DELETE' }),
    members: (teamId: string) => request<Member[]>(`/teams/${encodeURIComponent(teamId)}/members`),
    agents: (teamId: string) => request<Agent[]>(`/teams/${encodeURIComponent(teamId)}/agents`),
    addMember: (teamId: string, userId: string) =>
      request<void>(`/teams/${encodeURIComponent(teamId)}/members`, {
        method: 'POST',
        body: JSON.stringify({ user_id: userId }),
      }),
    removeMember: (teamId: string, userId: string) =>
      request<void>(`/teams/${encodeURIComponent(teamId)}/members/${encodeURIComponent(userId)}`, {
        method: 'DELETE',
      }),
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
