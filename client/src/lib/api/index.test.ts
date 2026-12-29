import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  ApiError,
  BASE_URL,
  SERVER_ERROR_MESSAGE,
  TRANSPORT_ERROR_MESSAGE,
  TRANSPORT_STATUS,
  UNREADABLE_RESPONSE_MESSAGE,
  api,
  isRetryable,
  isTransportError,
  qs,
} from './index'

// This module is the boundary every error state in the console is rendered
// from: §1's error-vs-empty distinction is only as good as what `request`
// throws, and §7's "report the message off ApiError" is only honest while that
// message is something an operator can act on.
//
// Pure logic, so it is tested directly with a stubbed `fetch` - there is no
// jsdom here and nothing to render.

// respond builds the narrow slice of Response that `request` touches. A real
// Response is not used because constructing one with a 204 and a body is
// illegal, and because `text()` has to be able to reject.
function respond(init: {
  status?: number
  statusText?: string
  body?: string
  textRejects?: unknown
}) {
  const status = init.status ?? 200
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: init.statusText ?? '',
    text: () =>
      init.textRejects !== undefined
        ? Promise.reject(init.textRejects)
        : Promise.resolve(init.body ?? ''),
  } as unknown as Response
}

function stubFetch(handler: (url: string, init?: RequestInit) => Response | Promise<Response>) {
  const spy = vi.fn(handler)
  vi.stubGlobal('fetch', spy)
  return spy
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('request error mapping', () => {
  it('keeps a 4xx body verbatim, because that message is the operator answer', async () => {
    stubFetch(() => respond({ status: 400, body: 'apply: parsing konfig.hcl: line 12\n' }))

    const error = await api.agents.list().catch((thrown: unknown) => thrown)

    expect(error).toBeInstanceOf(ApiError)
    // Only the trailing newline Go's http.Error appends is removed; the
    // sentence itself is untouched.
    expect((error as ApiError).message).toBe('apply: parsing konfig.hcl: line 12')
    expect((error as ApiError).status).toBe(400)
    expect((error as ApiError).kind).toBe('client')
    // A malformed apply will be malformed on the next attempt too, and retrying
    // only delays the error the operator needs to read.
    expect(isRetryable(error)).toBe(false)
  })

  it('replaces a 5xx body but keeps the status, so a retry policy can see it', async () => {
    stubFetch(() =>
      respond({ status: 503, body: 'pq: duplicate key value violates unique constraint' }),
    )

    const error = (await api.agents.list().catch((thrown: unknown) => thrown)) as ApiError

    // The database error must not reach the page.
    expect(error.message).toBe(SERVER_ERROR_MESSAGE)
    expect(error.message).not.toContain('pq:')
    // But the status has to survive the replacement: this is the whole reason
    // the generic message lives on the message and not on the status.
    expect(error.status).toBe(503)
    expect(error.kind).toBe('server')
    expect(isRetryable(error)).toBe(true)
    expect(isTransportError(error)).toBe(false)
  })

  it('turns a transport rejection into an ApiError naming the controlplane', async () => {
    // What the browser actually rejects with when the host is unreachable.
    const cause = new TypeError('Failed to fetch')
    stubFetch(() => Promise.reject(cause))

    const error = (await api.agents.list().catch((thrown: unknown) => thrown)) as ApiError

    // The regression this holds: "TypeError: Failed to fetch" used to be the
    // string an operator read in a toast, and it names nothing to check.
    expect(error).toBeInstanceOf(ApiError)
    expect(error.message).toBe(TRANSPORT_ERROR_MESSAGE)
    expect(error.message).toContain('controlplane')
    expect(error.message).not.toContain('Failed to fetch')
    // Zero, not a made-up 5xx: nothing was answered, and a caller branching on
    // `status >= 500` must not read this as the controlplane having replied.
    expect(error.status).toBe(TRANSPORT_STATUS)
    expect(error.kind).toBe('transport')
    expect(isTransportError(error)).toBe(true)
    expect(isRetryable(error)).toBe(true)
    // Kept for the console, so the browser's own wording is not lost.
    expect(error.cause).toBe(cause)
  })

  it('lets an abort through untouched, because a cancellation is not a failure', async () => {
    const abort = new Error('The operation was aborted')
    abort.name = 'AbortError'
    stubFetch(() => Promise.reject(abort))

    const error = await api.agents.list().catch((thrown: unknown) => thrown)

    // TanStack Query recognises its own AbortError and drops the result
    // quietly. Wrapped in an ApiError it would render "could not reach the
    // controlplane" on a page the operator had navigated away from.
    expect(error).toBe(abort)
    expect(error).not.toBeInstanceOf(ApiError)
  })

  it('does not leak a SyntaxError when a 200 carries a proxy HTML page', async () => {
    stubFetch(() => respond({ status: 200, body: '<!doctype html><title>502 Bad Gateway</title>' }))

    const error = (await api.agents.list().catch((thrown: unknown) => thrown)) as ApiError

    // JSON.parse threw straight out of the data layer here, and no caller
    // anywhere expects a SyntaxError.
    expect(error).toBeInstanceOf(ApiError)
    expect(error).not.toBeInstanceOf(SyntaxError)
    expect(error.message).toBe(UNREADABLE_RESPONSE_MESSAGE)
    // A 200 that is really infrastructure failing. Classed by the failure and
    // not by the status, or the 200 would mark it a client error and so
    // unretryable.
    expect(error.kind).toBe('server')
    expect(isRetryable(error)).toBe(true)
  })

  it('falls back to the status line when a 4xx body is markup rather than a sentence', async () => {
    stubFetch(() =>
      respond({ status: 404, statusText: 'Not Found', body: '<html><body>404</body></html>' }),
    )

    const error = (await api.agents.list().catch((thrown: unknown) => thrown)) as ApiError

    // Pasting a document into a toast tells the operator nothing while hiding
    // the status that would have.
    expect(error.message).toBe('Not Found')
    expect(error.message).not.toContain('<html>')
    expect(error.status).toBe(404)
  })

  it('treats a body that cannot be read as a transport failure', async () => {
    stubFetch(() => respond({ status: 200, textRejects: new TypeError('network error') }))

    const error = (await api.agents.list().catch((thrown: unknown) => thrown)) as ApiError

    expect(error.kind).toBe('transport')
    expect(error.status).toBe(TRANSPORT_STATUS)
  })

  it('still reports the status when a 5xx body cannot be read', async () => {
    stubFetch(() => respond({ status: 500, textRejects: new TypeError('network error') }))

    const error = (await api.agents.list().catch((thrown: unknown) => thrown)) as ApiError

    expect(error.status).toBe(500)
    expect(error.message).toBe(SERVER_ERROR_MESSAGE)
  })

  it('decodes an empty body to undefined rather than throwing', async () => {
    stubFetch(() => respond({ status: 204 }))

    // 204 from DELETE /agents/{id}: there is no body to parse, and
    // `JSON.parse('')` would throw.
    await expect(api.agents.remove('web-01')).resolves.toBeUndefined()
  })

  it('decodes a JSON body', async () => {
    stubFetch(() => respond({ status: 200, body: '[{"id":"web-01"}]' }))

    await expect(api.agents.list()).resolves.toEqual([{ id: 'web-01' }])
  })
})

describe('ApiError classification', () => {
  it('classes a 4xx as client and a 5xx as server from the status alone', () => {
    // The two-argument constructor is what 25 call sites use; it must keep
    // classifying correctly without being told the kind.
    expect(new ApiError(403, 'forbidden').kind).toBe('client')
    expect(new ApiError(500, 'boom').kind).toBe('server')
    expect(new ApiError(TRANSPORT_STATUS, 'unreachable').kind).toBe('transport')
  })

  it('retries the 4xx that are about timing and no others', () => {
    expect(new ApiError(408, 'timeout').retryable).toBe(true)
    expect(new ApiError(429, 'slow down').retryable).toBe(true)
    expect(new ApiError(401, 'unauthorised').retryable).toBe(false)
    expect(new ApiError(404, 'not found').retryable).toBe(false)
    expect(new ApiError(409, 'conflict').retryable).toBe(false)
  })

  it('says no to anything that is not an ApiError', () => {
    // A render throw or a bug in a `select` is not a request to try again.
    expect(isRetryable(new Error('boom'))).toBe(false)
    expect(isRetryable(undefined)).toBe(false)
    expect(isTransportError(new TypeError('Failed to fetch'))).toBe(false)
  })
})

describe('request headers', () => {
  it('lets a caller override Content-Type and survives a Headers instance', async () => {
    const spy = stubFetch(() => respond({ status: 200, body: '{}' }))

    await api.agents.converge('web-01')
    const sent = (spy.mock.calls[0][1] as RequestInit).headers as Headers
    // The converge endpoint is the one that posts text/plain.
    expect(sent.get('content-type')).toBe('text/plain')

    await api.authentication.login('grace', 'hopper')
    const authed = (spy.mock.calls[1][1] as RequestInit).headers as Headers
    expect(authed.get('authorization')).toMatch(/^Basic /)
    expect(authed.get('content-type')).toBe('application/json')
  })
})

// A read takes an optional trailing `{ signal }` so a queryFn can hand Query's
// AbortSignal to fetch. It has to reach fetch untouched - a signal dropped on
// the way is a request Query believes it cancelled and the browser keeps
// downloading - and leaving it out must send exactly what was sent before.
describe('abort signal propagation', () => {
  it('hands the signal to fetch, alongside the arguments the read already took', async () => {
    const spy = stubFetch(() => respond({ status: 200, body: '{"items":[],"total":0}' }))
    const controller = new AbortController()

    await api.agents.list({ signal: controller.signal })
    await api.agents.tasks('web-01', { page: 2 }, { signal: controller.signal })
    await api.audit.list({ limit: 25 }, { signal: controller.signal })

    for (const [, init] of spy.mock.calls) {
      expect((init as RequestInit).signal).toBe(controller.signal)
    }
    expect(spy.mock.calls[1][0]).toBe(`${BASE_URL}/agents/web-01/tasks?page=2`)
  })

  it('sends no signal when the caller passes none', async () => {
    const spy = stubFetch(() => respond({ status: 200, body: '[]' }))

    await api.agents.list()
    expect((spy.mock.calls[0][1] as RequestInit).signal).toBeUndefined()
    expect((spy.mock.calls[0][1] as RequestInit).credentials).toBe('include')
  })
})

describe('qs', () => {
  it('encodes the separators an operator-supplied filter contains', () => {
    // Every one of these is a real value: a fact selector, a search term with
    // spaces, a fragment-looking build tag. A hand-built `?q=${value}` truncated
    // each of them at the first separator and filtered on the wrong string.
    expect(qs({ query: 'a&b' })).toBe('?query=a%26b')
    expect(qs({ query: 'os=debian' })).toBe('?query=os%3Ddebian')
    expect(qs({ query: 'build#7' })).toBe('?query=build%237')
    expect(qs({ query: 'web 01' })).toBe('?query=web+01')
    expect(qs({ query: 'a?b' })).toBe('?query=a%3Fb')
    expect(qs({ query: 'a+b' })).toBe('?query=a%2Bb')
    expect(qs({ query: 'a/b' })).toBe('?query=a%2Fb')
  })

  it('encodes a unicode hostname as utf-8 percent escapes', () => {
    expect(qs({ query: 'münchen-01' })).toBe('?query=m%C3%BCnchen-01')
    expect(qs({ query: '日本' })).toBe('?query=%E6%97%A5%E6%9C%AC')
  })

  it('cannot be made to inject a second parameter or a fragment', () => {
    // The attack the encoding exists to stop: a search term that adds a
    // parameter of its own, or ends the query and starts a fragment.
    expect(qs({ query: 'x&limit=9999' })).toBe('?query=x%26limit%3D9999')
    expect(qs({ query: 'x#/other' })).toBe('?query=x%23%2Fother')
  })

  it('drops undefined and empty values, and returns nothing for no params', () => {
    // An empty search box means "no filter"; `&query=` would have the server
    // filter on the empty string.
    expect(qs({})).toBe('')
    expect(qs({ query: undefined, page: undefined })).toBe('')
    expect(qs({ query: '', page: 2 })).toBe('?page=2')
  })

  it('keeps a zero, which is a page number and not an absent value', () => {
    expect(qs({ offset: 0 })).toBe('?offset=0')
  })

  it('is applied by the endpoints that take operator-driven filters', async () => {
    const spy = stubFetch(() => respond({ status: 200, body: '{}' }))

    await api.organisation.members({ query: 'grace hopper&admin' })
    await api.audit.list({ action: 'agent.apply', actor: 'a&b' })
    await api.vulnerabilities.list({ id: 'web/01' })

    const urls = spy.mock.calls.map((call) => String(call[0]))
    expect(urls[0]).toContain('?query=grace+hopper%26admin')
    expect(urls[1]).toContain('actor=a%26b')
    expect(urls[2]).toContain('?id=web%2F01')
    expect(urls.some((url) => url.includes('&limit=9999'))).toBe(false)
  })

  it('encodes path segments too, so an id holding a slash stays one segment', async () => {
    const spy = stubFetch(() => respond({ status: 200, body: '{}' }))

    await api.agents.get('web/01?x=1')

    expect(String(spy.mock.calls[0][0])).toBe(`${BASE_URL}/agents/web%2F01%3Fx%3D1`)
  })
})

describe('the 401 redirect', () => {
  it('clears the cookie and navigates once, however many queries 401 together', async () => {
    const assign = vi.fn()
    let cookie = 'Authorization=token'
    vi.stubGlobal('window', { location: { pathname: '/agents', assign } })
    vi.stubGlobal('document', {
      get cookie() {
        return cookie
      },
      set cookie(value: string) {
        cookie = value
      },
    })
    stubFetch(() => respond({ status: 401, body: 'token expired' }))

    // A dashboard 401s on every query it has in flight. `assign` does not
    // change `window.location.pathname` synchronously, so the pathname guard
    // alone does not stop the second and third call from re-navigating.
    await Promise.allSettled([api.agents.list(), api.jobs.list(), api.user.get()])

    expect(assign).toHaveBeenCalledTimes(1)
    expect(assign).toHaveBeenCalledWith('/login')
    expect(cookie).toContain('Max-Age=0')
  })

  it('leaves a rejected sign-in and a public invitation alone', async () => {
    // Ordered after the test above on purpose: the redirect latch is set for
    // the life of the module (the document it belongs to is leaving), so this
    // asserts the exemptions by the cookie instead of by `assign`.
    let cookie = 'Authorization=token'
    vi.stubGlobal('window', { location: { pathname: '/login', assign: vi.fn() } })
    vi.stubGlobal('document', {
      get cookie() {
        return cookie
      },
      set cookie(value: string) {
        cookie = value
      },
    })
    stubFetch(() => respond({ status: 401, body: 'invalid credentials' }))

    // A wrong password renders inline under the form. Clearing the session of
    // whoever is signed in, or bouncing the page and losing the typed email,
    // would both be wrong answers to it.
    await api.authentication.login('grace', 'wrong').catch(() => {})
    expect(cookie).toBe('Authorization=token')

    // And a signed-out visitor must be able to read the invitation they were
    // sent rather than being sent to a login they have no account for.
    await api.invitations.preview('tok').catch(() => {})
    expect(cookie).toBe('Authorization=token')
  })
})
