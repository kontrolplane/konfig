import { afterEach, describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'

import { AuthProvider, currentAccount, useAuth } from './auth'
import { decodeAccount } from './auth-session'

// auth.tsx sits above the router: `currentAccount` runs in `app/routes.tsx`'s
// `beforeLoad` and in the provider's `useState` initialiser, both of which are
// outside every error boundary the console has. So each case below is not
// "does it return the right thing" so much as "does the whole console survive
// a cookie nobody expected" - a throw in here is a white page, and a white page
// has no login link on it.
//
// The other half is the opposite failure: a payload this code cannot really
// read must not come back as a *truthy* account, because `isAuthenticated` is
// `!!account` and the gate is `if (!currentAccount())`. An Account of undefined
// fields passes both and renders the shell as nobody.
//
// There is no jsdom here, so `document` is stood up by hand the way
// features/list-failure.test.tsx does it.

function withCookie<T>(cookie: string | null, run: () => T): T {
  const had = 'document' in globalThis
  const previous = had ? Reflect.get(globalThis, 'document') : undefined

  if (cookie === null) {
    if (had) Reflect.deleteProperty(globalThis as never, 'document')
  } else {
    Object.defineProperty(globalThis, 'document', { value: { cookie }, configurable: true })
  }

  try {
    return run()
  } finally {
    if (had) Object.defineProperty(globalThis, 'document', { value: previous, configurable: true })
    else Reflect.deleteProperty(globalThis as never, 'document')
  }
}

// base64url of UTF-8 bytes, which is what a JWT segment actually is. `btoa`
// alone would throw on any character above U+00FF, and silently mis-encode the
// ones between U+0080 and U+00FF - the exact range a European surname lives in,
// and the bug the TextDecoder in auth-session fixes.
function segment(text: string): string {
  const bytes = new TextEncoder().encode(text)
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

const HEADER = segment(JSON.stringify({ alg: 'HS256', typ: 'JWT' }))
const HOUR_AWAY = Math.floor(Date.now() / 1000) + 3600

// A token shaped like the one pkg/handlers/authentication.go mints. The
// signature is a stand-in on purpose: the client never verifies it, which is
// the whole reason nothing decoded out of here is allowed to be a permission.
function token(claims: Record<string, unknown>): string {
  return `${HEADER}.${segment(JSON.stringify(claims))}.not-a-real-signature`
}

// A payload with one claim taken out: `delete` rather than a destructured
// rest, so the omitted name does not sit in the file as an unused binding.
function without(claim: keyof typeof VALID): Record<string, unknown> {
  const claims: Record<string, unknown> = { ...VALID }
  delete claims[claim]
  return claims
}

const VALID = {
  user_id: 'u-1',
  organisation_id: 'org-1',
  email: 'operator@example.com',
  role: 'owner',
  first_name: 'Ada',
  last_name: 'Lovelace',
  exp: HOUR_AWAY,
}

describe('decodeAccount', () => {
  it('reads the claims the controlplane mints', () => {
    expect(decodeAccount(token(VALID))).toEqual({
      id: 'u-1',
      organisation_id: 'org-1',
      email: 'operator@example.com',
      role: 'owner',
      first_name: 'Ada',
      last_name: 'Lovelace',
      avatar: '',
      avatar_color: '',
    })
  })

  // §4: a name off the JWT is data somebody else owns and is shown verbatim.
  // `atob` answers one character per byte, so without decoding those bytes as
  // UTF-8 this read "MÃ¼ller" - and rendering a colleague's name wrong is the
  // kind of thing nobody files a bug about and everybody notices.
  it('reads a non-ASCII name as UTF-8 rather than as bytes', () => {
    const account = decodeAccount(token({ ...VALID, last_name: 'Müller-Đặng' }))
    expect(account?.last_name).toBe('Müller-Đặng')
  })

  // Every one of these used to be either a throw or - worse - a truthy account.
  const unreadable: [string, string][] = [
    ['an empty string', ''],
    ['a value that is not a token at all', 'hello'],
    ['a single segment', segment(JSON.stringify(VALID))],
    ['two segments', `${HEADER}.${segment(JSON.stringify(VALID))}`],
    ['four segments', `${HEADER}.${segment(JSON.stringify(VALID))}.sig.extra`],
    ['a payload that is not base64', `${HEADER}.***.sig`],
    ['a payload that is not JSON', `${HEADER}.${segment('not json at all')}.sig`],
    ['a payload that is JSON null', `${HEADER}.${segment('null')}.sig`],
    ['a payload that is a JSON number', `${HEADER}.${segment('5')}.sig`],
    ['a payload that is a JSON string', `${HEADER}.${segment('"owner"')}.sig`],
    ['a payload that is a JSON array', `${HEADER}.${segment('[1,2,3]')}.sig`],
    ['a payload with no claims', `${HEADER}.${segment('{}')}.sig`],
  ]

  it.each(unreadable)('answers null for %s', (_label, value) => {
    expect(decodeAccount(value)).toBeNull()
  })

  it('answers null when user_id is missing, rather than an account with no id', () => {
    const rest = without('user_id')
    expect(decodeAccount(token(rest))).toBeNull()
    // The reading that mattered: it is not merely falsy-ish, it is null, so
    // `!!account` and `if (!currentAccount())` both agree there is no session.
    expect(decodeAccount(token({ ...rest, user_id: 42 }))).toBeNull()
    expect(decodeAccount(token({ ...rest, user_id: '' }))).toBeNull()
  })

  describe('expiry', () => {
    it('rejects a token that has already expired', () => {
      expect(decodeAccount(token({ ...VALID, exp: Math.floor(Date.now() / 1000) - 1 }))).toBeNull()
    })

    it('accepts one that has not', () => {
      expect(decodeAccount(token({ ...VALID, exp: HOUR_AWAY }))?.id).toBe('u-1')
    })

    // `'later' * 1000` is NaN and every comparison against NaN is false, so an
    // expiry this code cannot read used to mean a session that never ends.
    it('rejects an expiry it cannot read', () => {
      expect(decodeAccount(token({ ...VALID, exp: 'later' }))).toBeNull()
      expect(decodeAccount(token({ ...VALID, exp: null }))).toBeNull()
      expect(decodeAccount(token({ ...VALID, exp: Number.NaN }))).toBeNull()
    })

    // Kept as it was: the controlplane always sets `exp`, and a payload without
    // one is still checked against the signing key on every request, so this
    // client is not the place to start refusing it.
    it('accepts a token with no expiry claim at all', () => {
      expect(decodeAccount(token(without('exp')))?.id).toBe('u-1')
    })
  })

  // The role is a UI hint and nothing more (auth-session documents why), but an
  // unrecognised one must still land on the least privileged reading: `Role` is
  // narrower than the server's column, and `isManager` must not be handed a
  // string it has never heard of.
  it('falls back to member for a role it does not recognise', () => {
    expect(decodeAccount(token({ ...VALID, role: 'superuser' }))?.role).toBe('member')
    expect(decodeAccount(token({ ...VALID, role: 42 }))?.role).toBe('member')
    expect(decodeAccount(token({ ...VALID, role: undefined }))?.role).toBe('member')
    expect(decodeAccount(token({ ...VALID, role: 'admin' }))?.role).toBe('admin')
  })
})

describe('currentAccount', () => {
  it('answers null with no document at all', () => {
    expect(withCookie(null, currentAccount)).toBeNull()
  })

  it('answers null for an empty cookie jar', () => {
    expect(withCookie('', currentAccount)).toBeNull()
  })

  // What `clearAuthCookie` leaves behind for the rest of the tick.
  it('answers null for a present but empty Authorization cookie', () => {
    expect(withCookie('Authorization=', currentAccount)).toBeNull()
    expect(withCookie('theme=dark; Authorization=; other=1', currentAccount)).toBeNull()
  })

  it('finds the cookie wherever it sits in the jar', () => {
    const jar = token(VALID)
    expect(withCookie(`Authorization=${jar}`, currentAccount)?.id).toBe('u-1')
    expect(withCookie(`theme=dark; Authorization=${jar}`, currentAccount)?.id).toBe('u-1')
    expect(withCookie(`theme=dark;Authorization=${jar}`, currentAccount)?.id).toBe('u-1')
    expect(withCookie(`Authorization=${jar}; theme=dark`, currentAccount)?.id).toBe('u-1')
    expect(withCookie(`a=1; Authorization=${jar}; b=2`, currentAccount)?.id).toBe('u-1')
  })

  // A `split('=')` parser hands back the first fragment and loses the rest, and
  // base64 padding is '='. This is also why the value is read to the next ';'
  // and not to the next '='.
  it('keeps a value that contains =', () => {
    const padded = `${HEADER}.${btoa(JSON.stringify(VALID))}.sig`
    expect(padded).toContain('=')
    expect(withCookie(`Authorization=${padded}`, currentAccount)?.id).toBe('u-1')
  })

  // A name that merely starts with ours is a different cookie. Without the
  // `(?:^|;\s*)` anchor, `AuthorizationFoo=` matches and the console signs in
  // as whatever that cookie happens to hold.
  it('does not mistake a cookie whose name only starts with Authorization', () => {
    const jar = token(VALID)
    expect(withCookie(`AuthorizationFoo=${jar}`, currentAccount)).toBeNull()
    expect(withCookie(`AuthorizationFoo=${jar}; x=1`, currentAccount)).toBeNull()
    // And it still finds the real one sitting next to the impostor.
    expect(withCookie(`AuthorizationFoo=nonsense; Authorization=${jar}`, currentAccount)?.id).toBe(
      'u-1',
    )
  })

  it('reads a percent-encoded value', () => {
    const jar = token(VALID)
    expect(withCookie(`Authorization=${encodeURIComponent(jar)}`, currentAccount)?.id).toBe('u-1')
  })

  // `decodeURIComponent('100%')` throws a URIError, and a bare '%' is a legal
  // cookie octet. This is the case that took the console down rather than
  // logging anyone out.
  it('does not throw on a value that is not valid percent-encoding', () => {
    expect(() => withCookie('Authorization=100%', currentAccount)).not.toThrow()
    expect(withCookie('Authorization=100%', currentAccount)).toBeNull()
    expect(() => withCookie('Authorization=%E0%A4%A', currentAccount)).not.toThrow()
  })

  it('does not throw on any cookie shape at all', () => {
    const shapes = [
      'Authorization',
      '=',
      ';;;',
      'Authorization==',
      `Authorization=${HEADER}.${'x'.repeat(999)}.sig`,
      'Authorization=null',
      'Authorization=undefined',
    ]
    for (const shape of shapes) {
      expect(() => withCookie(shape, currentAccount), shape).not.toThrow()
      expect(withCookie(shape, currentAccount), shape).toBeNull()
    }
  })
})

// currentAccount memoises the decode by token, so `beforeLoad` on every
// navigation is a cookie read and not a base64 + JSON parse. The memo is only
// worth having if it can never answer for a token other than the one in the jar,
// and never outlives the token's expiry.
describe('currentAccount across repeated reads', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  // The same object, not merely an equal one: the provider's `refresh` sets
  // state to this, and React only skips the re-render on identity.
  it('answers the same account object while the cookie is unchanged', () => {
    const jar = `Authorization=${token(VALID)}`
    const first = withCookie(jar, currentAccount)
    const second = withCookie(jar, currentAccount)
    expect(first?.id).toBe('u-1')
    expect(second).toBe(first)
  })

  it('follows the cookie when it changes, in both directions', () => {
    const ada = `Authorization=${token(VALID)}`
    const grace = `Authorization=${token({ ...VALID, user_id: 'u-2', first_name: 'Grace' })}`

    expect(withCookie(ada, currentAccount)?.id).toBe('u-1')
    expect(withCookie(grace, currentAccount)?.id).toBe('u-2')
    // A logout between two reads of the same token.
    expect(withCookie('', currentAccount)).toBeNull()
    expect(withCookie(ada, currentAccount)?.id).toBe('u-1')
  })

  // The decode is cached; the clock is not. A token that was valid on the first
  // read and has lapsed by the second must read as signed out.
  it('stops answering once the memoised token expires', () => {
    vi.useFakeTimers()
    const now = Date.now()
    vi.setSystemTime(now)
    const jar = `Authorization=${token({ ...VALID, exp: Math.floor(now / 1000) + 60 })}`

    expect(withCookie(jar, currentAccount)?.id).toBe('u-1')
    vi.setSystemTime(now + 61_000)
    expect(withCookie(jar, currentAccount)).toBeNull()
  })
})

function Probe() {
  const { account, isAuthenticated } = useAuth()
  return (
    <p>{`authenticated:${isAuthenticated} id:${account?.id ?? 'none'} role:${account?.role ?? 'none'}`}</p>
  )
}

function render(cookie: string | null): string {
  return withCookie(cookie, () =>
    renderToStaticMarkup(
      <AuthProvider>
        <Probe />
      </AuthProvider>,
    ),
  )
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

describe('AuthProvider', () => {
  // The first render already knows: a provider that starts at null and corrects
  // itself in an effect shows the login page over a perfectly good session.
  it('publishes the account on the very first render', () => {
    expect(render(`Authorization=${token(VALID)}`)).toBe('authenticated:true id:u-1 role:owner')
  })

  it('publishes no account for an unreadable cookie', () => {
    expect(render('Authorization=nonsense')).toBe('authenticated:false id:none role:none')
  })

  // Distinct readings, not just an absent string: a provider that threw would
  // fail the render outright rather than quietly satisfying both assertions
  // above, which is what §10 is about.
  it('reads differently signed in and signed out', () => {
    expect(render(`Authorization=${token(VALID)}`)).not.toBe(render(''))
  })

  // Each of these reaches the provider through the same `useState` initialiser
  // that `beforeLoad` reaches through `currentAccount`, so a throw here is the
  // whole console and not one page.
  it.each([
    ['no document', null],
    ['an empty jar', ''],
    ['a cleared cookie', 'Authorization='],
    ['a non-token', 'Authorization=hello'],
    ['broken percent-encoding', 'Authorization=100%'],
    ['a non-JSON payload', `Authorization=${HEADER}.${segment('nope')}.sig`],
    ['a JSON-null payload', `Authorization=${HEADER}.${segment('null')}.sig`],
    ['an expired token', `Authorization=${token({ ...VALID, exp: 1 })}`],
  ])('renders the signed-out reading for %s rather than throwing', (_label, cookie) => {
    expect(render(cookie)).toBe('authenticated:false id:none role:none')
  })
})

describe('useAuth', () => {
  // Loud on purpose: a component reading auth outside the provider would
  // otherwise see `null` and quietly render as signed out, which looks exactly
  // like a logged-out user and is impossible to find.
  it('refuses to answer outside a provider', () => {
    expect(() => withCookie('', () => renderToStaticMarkup(<Probe />))).toThrow(
      /useAuth must be used within AuthProvider/,
    )
  })
})
