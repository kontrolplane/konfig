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

// What went wrong, at the coarsest grain a caller can act on. The three are a
// closed set on purpose: every failure the console can suffer is either "the
// request never reached the controlplane", "the controlplane refused it" or
// "the controlplane broke", and those are three different things to tell an
// operator and three different retry decisions.
//
//   transport - fetch itself rejected: unreachable host, DNS, CORS, offline.
//               There is no status, because no HTTP exchange happened.
//   client    - a 4xx. The request was understood and refused; the body says
//               why and is the operator's answer.
//   server    - a 5xx, or a 2xx whose body was not JSON. The controlplane (or
//               something in front of it) failed to hold up its end.
export type ApiErrorKind = 'transport' | 'client' | 'server'

// The status an ApiError carries when there was no HTTP response at all.
// Zero rather than a made-up 5xx: a caller that branches on `status >= 500`
// must not mistake "never left the browser" for "the controlplane answered".
export const TRANSPORT_STATUS = 0

// A 5xx body leaks internal detail - a database error, a stack - so the user
// gets this line instead. Exported so a surface can recognise its own generic
// message rather than re-deriving one.
export const SERVER_ERROR_MESSAGE = 'Something went wrong on our end. Please try again.'

// fetch rejected. Names the controlplane and gives the operator the two things
// worth checking, because §1's whole error-vs-empty distinction exists to say
// *where to look* - and "TypeError: Failed to fetch", which is what this used
// to surface into a toast verbatim, points at nothing.
export const TRANSPORT_ERROR_MESSAGE =
  'Could not reach the controlplane. Check that it is running and that you are online.'

// A 2xx that did not carry JSON: a reverse proxy's HTML error page, a captive
// portal, an SSO redirect rendered as a body. JSON.parse threw a bare
// SyntaxError here, which no caller expects or handles.
export const UNREADABLE_RESPONSE_MESSAGE =
  'The controlplane sent a response the console could not read.'

export class ApiError extends Error {
  // What class of failure this is, and whether trying again could plausibly
  // help. Both are precomputed rather than left to each call site to infer
  // from `status`, because the transport case has no status to infer from and
  // every caller that tried got it wrong the same way.
  readonly kind: ApiErrorKind
  readonly retryable: boolean

  constructor(
    public status: number,
    message: string,
    // Additive: every existing `new ApiError(status, message)` keeps its
    // meaning, and `kind` is only passed where status alone cannot say
    // (transport, and an unreadable 2xx body).
    options?: { kind?: ApiErrorKind; cause?: unknown },
  ) {
    super(message, options?.cause !== undefined ? { cause: options.cause } : undefined)
    this.name = 'ApiError'
    this.kind =
      options?.kind ??
      (status === TRANSPORT_STATUS ? 'transport' : status >= 500 ? 'server' : 'client')
    // 408 and 429 are the two 4xx that are about timing rather than about the
    // request being wrong, so they retry; every other 4xx will fail the same
    // way forever and retrying it only delays the error the operator needs.
    this.retryable =
      this.kind === 'transport' || this.kind === 'server' || status === 408 || status === 429
  }
}

export function isApiError(error: unknown): error is ApiError {
  return error instanceof ApiError
}

// The two predicates a retry policy is written from. They take `unknown`
// because that is what TanStack Query hands a `retry` callback, and an error
// that is not an ApiError at all (a render throw, a bug in a `select`) is not
// something to retry.
export const isRetryable = (error: unknown) => isApiError(error) && error.retryable
export const isTransportError = (error: unknown) => isApiError(error) && error.kind === 'transport'

// Drop the session cookie client-side. The cookie is non-HttpOnly so the app
// can read/clear it; the server also clears it on logout.
export function clearAuthCookie() {
  document.cookie = 'Authorization=; Path=/; Max-Age=0; SameSite=Lax'
}

// Endpoints whose 401 is an answer rather than an expired session, and so must
// not clear the cookie or navigate.
//
// /invitations/ is the public preview: a signed-out visitor follows an invite
// link and must be able to read it. /authentication/login is a rejected
// sign-in - the login form renders that inline, and bouncing the page would
// throw away the typed email and the error with it. /authentication/methods is
// read before any session exists.
const PUBLIC_PATHS = ['/invitations/', '/authentication/login', '/authentication/methods']

// Set once the redirect to /login has been handed to the browser.
//
// `window.location.pathname` does not change until the navigation commits, so
// the pathname guard alone does not stop the second, third and fourth queries
// of a page that all 401 together from each calling assign() - which on some
// browsers restarts the navigation and, on a slow load, can be seen as a
// flicker. The latch is never cleared: the document it belongs to is leaving.
let redirectingToLogin = false

// Whether a rejection is a cancellation rather than a failure. Matched on
// `name` and not with `instanceof DOMException`, because the abort reason is a
// DOMException in the browser and a plain Error under node's fetch, and this
// module is imported by tests that run there.
const isAbort = (error: unknown) => error instanceof Error && error.name === 'AbortError'

// request performs one API call and decodes the response.
//
// An expired or invalid session clears the cookie and sends the user to login,
// skipping the public paths above so a signed-out visitor can still read an
// invitation and a rejected sign-in can render inline. A 5xx body leaks
// internal detail such as database errors, so users get a generic message,
// while 4xx messages - an apply parse error, say - are meaningful and are kept.
// An empty body decodes to undefined.
//
// Every way out of here is an ApiError. That is the contract the error panels
// and the retry policy are written against: a caller never has to ask whether
// it was handed a TypeError from fetch, a SyntaxError from JSON.parse, or
// something it can read a status off.
async function request<T>(path: string, init?: RequestInit): Promise<T> {
  // Built with Headers rather than object spread so a caller passing a
  // `Headers` instance (or an entries array) is not silently dropped - spread
  // over a Headers yields {} and the request would go out without them.
  const headers = new Headers({ 'Content-Type': 'application/json' })
  if (init?.headers) new Headers(init.headers).forEach((value, key) => headers.set(key, value))

  let response: Response
  try {
    response = await fetch(`${BASE_URL}${path}`, { ...init, credentials: 'include', headers })
  } catch (cause) {
    // fetch rejects - it does not return a response - when the request never
    // completed, so this never reaches the !response.ok branch below. The
    // cause is kept for the console, not for the user: the browser's own
    // wording ("Failed to fetch", "NetworkError") names nothing an operator
    // can check.
    //
    // An abort is the exception and passes through untouched. A caller that
    // forwards TanStack Query's `signal` cancelled this request on purpose,
    // and Query recognises its own AbortError to drop the result quietly;
    // wrapped in an ApiError it would instead render "could not reach the
    // controlplane" on a page the operator had simply navigated away from.
    if (isAbort(cause)) throw cause
    throw new ApiError(TRANSPORT_STATUS, TRANSPORT_ERROR_MESSAGE, { kind: 'transport', cause })
  }

  if (!response.ok) {
    if (response.status === 401 && !PUBLIC_PATHS.some((prefix) => path.startsWith(prefix))) {
      clearAuthCookie()
      if (!redirectingToLogin && window.location.pathname !== '/login') {
        redirectingToLogin = true
        window.location.assign('/login')
      }
    }
    throw new ApiError(response.status, await errorMessage(response))
  }

  // Reading the body can itself fail (a connection dropped mid-response), and
  // that is a transport failure like any other rather than a bad payload.
  let text: string
  try {
    text = await response.text()
  } catch (cause) {
    if (isAbort(cause)) throw cause
    throw new ApiError(TRANSPORT_STATUS, TRANSPORT_ERROR_MESSAGE, { kind: 'transport', cause })
  }

  if (!text) return undefined as T

  try {
    return JSON.parse(text) as T
  } catch (cause) {
    // Classed as `server`, not `client`: a 200 carrying a proxy's HTML page is
    // the infrastructure failing, and the status it came with (200) would
    // otherwise class it as the caller's fault and mark it unretryable.
    throw new ApiError(response.status, UNREADABLE_RESPONSE_MESSAGE, { kind: 'server', cause })
  }
}

// The message an operator sees for a failed response.
//
// 5xx is replaced wholesale. 4xx is the API's own sentence and is kept
// verbatim, minus the trailing newline Go's http.Error appends - every error
// body this API sends is text/plain from http.Error, so there is no envelope to
// unwrap and nothing to reword.
//
// The one 4xx body that is not kept is markup: a 404 or 413 answered by a
// reverse proxy rather than by the controlplane returns an HTML page, and
// pasting a document into a toast tells the operator nothing while hiding the
// status that would have. That is not the API's message being reworded, it is
// the API not having sent one.
async function errorMessage(response: Response): Promise<string> {
  let detail = ''
  try {
    detail = (await response.text()).trim()
  } catch {
    // A 5xx whose body cannot even be read is still a 5xx; fall through to the
    // generic line rather than losing the status.
  }

  if (response.status >= 500) return SERVER_ERROR_MESSAGE
  if (!detail || detail.startsWith('<')) return response.statusText || UNREADABLE_RESPONSE_MESSAGE
  return detail
}

// What a read accepts beyond its own arguments. Only `signal` for now: a
// queryFn that forwards TanStack Query's (`queryFn: ({ signal }) =>
// api.agents.list({ signal })`) lets Query abort the request when the last
// observer unmounts or the key moves on - a typed-past audit filter, a page the
// operator paged away from - instead of downloading and parsing a response
// nobody will read. Optional and trailing on every read, so existing call sites
// are untouched; request() above already hands a cancellation back to Query as
// the AbortError it recognises.
export type RequestOptions = Pick<RequestInit, 'signal'>

// qs builds a query string from the params that have a value.
//
// URLSearchParams does the encoding, which is the whole point of using it: the
// console filters by operator-supplied strings - a fact selector holding `=`,
// a search box holding `&` or a space, a unicode hostname - and a hand-built
// `?key=${value}` truncated every one of them at the first separator. Exported
// for the test that holds that.
//
// '' is dropped as well as undefined: an empty search box means "no filter",
// and sending `&query=` would have the server filter on the empty string.
export const qs = (params: Record<string, string | number | undefined>) => {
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
    methods: (opts?: RequestOptions) =>
      request<AuthenticationMethods>('/authentication/methods', opts),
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
    list: (opts?: RequestOptions) => request<Agent[]>('/agents', opts),
    get: (id: string, opts?: RequestOptions) =>
      request<Agent>(`/agents/${encodeURIComponent(id)}`, opts),
    // Task history, newest first. Paged: an agent converging every five minutes
    // for a month holds thousands of rows, each carrying its full result text,
    // so the endpoint serves a page and says how much is behind it.
    tasks: (id: string, params: { page?: number; limit?: number } = {}, opts?: RequestOptions) =>
      request<Page<Task>>(`/agents/${encodeURIComponent(id)}/tasks${qs(params)}`, opts),
    // The latest converge (state) task per agent, for fleet convergence health.
    latestStateTasks: (opts?: RequestOptions) => request<Task[]>('/agents/tasks/latest', opts),
    // Per-agent applied/not-applied resource counts from each agent's last real
    // converge, keyed by agent id.
    convergeSummary: (opts?: RequestOptions) =>
      request<Record<string, ConvergeSummary>>('/agents/converge-summary', opts),
    // The desired state currently applied to the agent.
    state: (id: string, opts?: RequestOptions) =>
      request<DesiredState>(`/agents/${encodeURIComponent(id)}/state`, opts),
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
    profiles: (id: string, opts?: RequestOptions) =>
      request<Profile[]>(`/agents/${encodeURIComponent(id)}/profiles`, opts),
    // The packages this agent reported installed, from its last
    // `query packages`. Empty for an agent that has never run one, which is not
    // the same as an agent with nothing installed.
    inventory: (id: string, opts?: RequestOptions) =>
      request<InstalledPackage[]>(`/agents/${encodeURIComponent(id)}/inventory`, opts),
    remove: (id: string) =>
      request<void>(`/agents/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  },

  tasks: {
    get: (id: string, opts?: RequestOptions) =>
      request<Task>(`/tasks/${encodeURIComponent(id)}`, opts),
  },

  // What advisory data says about the packages the fleet reported holding.
  //
  // Always a report, never a bare list: three different things read as "no
  // vulnerabilities" - lookup not configured, no inventory collected, and a
  // fleet with nothing known against it - and only the last is good news.
  vulnerabilities: {
    list: (params: { id?: string } = {}, opts?: RequestOptions) =>
      request<VulnerabilityReport>(`/vulnerabilities${qs(params)}`, opts),
  },

  // Fleet jobs: every fan-out, whoever or whatever triggered it. Read-only, so
  // it costs nothing against the git thesis - a job is history, not config - and
  // it is what turns a colleague's CLI run, a schedule, a reactor and an
  // orchestration step into one auditable surface instead of four.
  jobs: {
    list: (params: { page?: number; limit?: number } = {}, opts?: RequestOptions) =>
      request<Page<Job>>(`/jobs${qs(params)}`, opts),
    get: (id: string, opts?: RequestOptions) =>
      request<Job>(`/jobs/${encodeURIComponent(id)}`, opts),
    // Per-agent results as they land, then a final done event. An EventSource
    // consumes it, so only the URL lives here.
    streamUrl: (id: string) => `${BASE_URL}/jobs/${encodeURIComponent(id)}/stream`,
  },

  // Who ran what across the fleet. Manager-gated on the controlplane, read-only
  // by construction: there is no route that writes or deletes an entry, and the
  // console offers none either.
  // What this controlplane build is. Public, like /health and /metrics: it names
  // a build and never a fleet, so the console can read it before a session
  // exists and warn about skew on the login page.
  version: {
    get: (opts?: RequestOptions) => request<BuildInfo>('/version', opts),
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
      opts?: RequestOptions,
    ) => request<{ entries: AuditEntry[]; total: number }>(`/audit${qs(params)}`, opts),
  },

  user: {
    get: (opts?: RequestOptions) => request<User>('/user', opts),
    update: (patch: Partial<Pick<User, 'first_name' | 'last_name' | 'avatar' | 'avatar_color'>>) =>
      request<User>('/user', { method: 'PATCH', body: JSON.stringify(patch) }),
  },

  organisation: {
    members: (
      params: { page?: number; limit?: number; query?: string } = {},
      opts?: RequestOptions,
    ) => request<Page<Member>>(`/organisation/members${qs(params)}`, opts),
    setMemberRole: (userId: string, role: Role) =>
      request<void>(`/organisation/members/${encodeURIComponent(userId)}`, {
        method: 'PATCH',
        body: JSON.stringify({ role }),
      }),
    removeMember: (userId: string) =>
      request<void>(`/organisation/members/${encodeURIComponent(userId)}`, { method: 'DELETE' }),
    // The token an agent sets as AGENT_TOKEN to enrol in this organisation.
    agentToken: (opts?: RequestOptions) =>
      request<{ agent_token: string }>('/organisation/agent-token', opts),
    regenerateAgentToken: () =>
      request<{ agent_token: string }>('/organisation/agent-token', { method: 'POST' }),
  },

  // Profiles: named, org-scoped config documents applied to agents by a
  // selector. Read-only over the API. Managed as code in a git source.
  profiles: {
    list: (opts?: RequestOptions) => request<Profile[]>('/profiles', opts),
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
    list: (opts?: RequestOptions) => request<Value[]>('/values', opts),
  },

  // Reactors: event-to-action rules. Read-only over the API. Managed as code
  // in a git source.
  reactors: {
    list: (opts?: RequestOptions) => request<Reactor[]>('/reactors', opts),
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
    list: (opts?: RequestOptions) => request<Orchestration[]>('/orchestrations', opts),
    run: (id: string) =>
      request<OrchestrationRun>(`/orchestrations/${encodeURIComponent(id)}/run`, {
        method: 'POST',
      }),
    runs: (opts?: RequestOptions) => request<OrchestrationRun[]>('/orchestration-runs', opts),
    getRun: (id: string, opts?: RequestOptions) =>
      request<OrchestrationRun>(`/orchestration-runs/${encodeURIComponent(id)}`, opts),
  },

  // Schedules: cron-triggered runs. Read-only over the API. Managed as code in
  // a git source.
  schedules: {
    list: (opts?: RequestOptions) => request<Schedule[]>('/schedules', opts),
  },

  // Modules: reusable, parameterized config bundles included into profiles.
  // Read-only over the API. Managed as code in a git source.
  modules: {
    list: (opts?: RequestOptions) => request<Module[]>('/modules', opts),
  },

  // Files: the org file store. A `file` resource references an artifact with
  // source = "konfig://<name>".
  files: {
    list: (opts?: RequestOptions) => request<Artifact[]>('/files', opts),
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
    get: (opts?: RequestOptions) => request<GitSource>('/git-source', opts),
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
    list: (params: { page?: number; limit?: number } = {}, opts?: RequestOptions) =>
      request<Page<Invitation>>(`/invitations${qs(params)}`, opts),
    create: (body: { email: string; role: Role; team_id: string | null }) =>
      request<Invitation>('/invitations', { method: 'POST', body: JSON.stringify(body) }),
    remove: (invitationId: string) =>
      request<void>(`/invitations/${encodeURIComponent(invitationId)}`, { method: 'DELETE' }),
    // Public: preview an invitation by its token (no session required).
    preview: (token: string, opts?: RequestOptions) =>
      request<Invitation>(`/invitations/${encodeURIComponent(token)}`, opts),
    accept: (token: string) =>
      request<Invitation>(`/invitations/${encodeURIComponent(token)}/accept`, { method: 'POST' }),
  },
}
