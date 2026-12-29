// The session the console reads out of the server's `Authorization` cookie.
//
// Split out of auth.tsx so the cookie parsing and the JWT decoding are ordinary
// functions - importable and testable without React, and without dragging a
// provider into a test that only wants to know what a malformed cookie does.
// auth.tsx re-exports everything public here, because `@/lib/auth` is the
// import path the whole console already uses and it stays the only one.
//
// ---------------------------------------------------------------------------
// What may and may not be trusted out of this payload
// ---------------------------------------------------------------------------
//
// Nothing decoded below is verified. The cookie is non-HttpOnly by design -
// lib/api/index.ts explains why: the app has to be able to clear it - so the
// payload is editable by anyone with the devtools console open. Every claim
// here is therefore a *display* value, and the console is built that way:
//
//   - `role` decides whether a control is rendered (`isManager(account?.role)`
//     in the files, source and agent views). The controlplane re-derives it:
//     pkg/handlers/user.go's `requireManager` loads the caller's row from the
//     database and tests `user.Role`, and never reads the role claim at all.
//     A forged role buys the operator a button that answers 403.
//   - the gate in app/routes.tsx is a *redirect*, not a permission. Everything
//     behind it reads through lib/api with the same cookie, and
//     pkg/middlewares/authentication.go verifies the HS256 signature and the
//     expiry before answering anything. A forged cookie renders the shell over
//     a page of error panels and no data.
//   - the audit page is the reference for the stricter pattern: it gates on the
//     role in the server's own `/user` response, not on the claim here, because
//     there the reading *is* the page.
//
// So: never add a client-side decision here that the controlplane does not also
// make, and never treat "this decoded" as "this is authentic".
//
// The other half of this file's job is that it must not throw. `currentAccount`
// is called from `app/routes.tsx`'s `beforeLoad` and from the provider's
// `useState` initialiser - both above the router's error boundary - so a
// cookie this code cannot read has to come back as "no account". A throw here
// is a white console, not a login page.

import { createContext, useContext } from 'react'
import type { Account, Role } from '@/lib/api/types'

const COOKIE_NAME = 'Authorization'

// Not `document.cookie.split('=')`: a cookie value may legitimately contain
// '=' (base64 padding does), so the name has to be matched as a whole token and
// the value taken up to the next ';' rather than to the next '='. Anchoring on
// `^` or `;` is also what keeps `AuthorizationFoo=...` from being read as ours
// - a bare /Authorization=/ would match inside that name.
const COOKIE_PATTERN = new RegExp(`(?:^|;\\s*)${COOKIE_NAME}=([^;]*)`)

function readCookie(): string | null {
  // Rendered with no DOM at all in the tests (there is no jsdom here), and
  // `document` is genuinely absent then. No document is no session, which is
  // the least privileged reading and the only one that cannot throw.
  if (typeof document === 'undefined' || typeof document.cookie !== 'string') return null

  const match = COOKIE_PATTERN.exec(document.cookie)
  if (!match) return null

  const raw = match[1]
  // `Authorization=` with nothing after it is what a cleared cookie can look
  // like for the rest of the tick; it is not a token.
  if (!raw) return null

  try {
    return decodeURIComponent(raw)
  } catch {
    // A lone '%' is a valid cookie octet and an invalid escape sequence, so
    // decodeURIComponent answers a URIError rather than a string. The raw value
    // is still the best guess at the token - a real JWT is percent-encoding's
    // identity anyway - and the decode below will reject it if it is not one.
    return raw
  }
}

// decodeClaims reads the payload segment of a JWS, with no signature check (see
// the note at the top of this file).
function decodeClaims(token: string): Record<string, unknown> | null {
  const segments = token.split('.')
  // A JWS is exactly three segments. Anything else - a session id, a truncated
  // paste, a cookie that was never a token - used to reach `segments[1]` as
  // `undefined` and throw on the first method call, which only stayed harmless
  // because a `try` happened to be wrapped around the whole function.
  if (segments.length !== 3) return null

  let json: string
  try {
    // base64url -> base64. `atob` is forgiving about absent '=' padding but not
    // about '-' and '_', so those are translated rather than hoped over.
    const binary = atob(segments[1].replace(/-/g, '+').replace(/_/g, '/'))
    // `atob` answers one character per byte, so a non-ASCII claim - the 'ü' in
    // a colleague's surname - arrives as two mojibake characters unless the
    // bytes are read back as UTF-8. §4 keeps names off the JWT verbatim; this
    // is what makes them worth keeping verbatim.
    json = new TextDecoder().decode(Uint8Array.from(binary, (c) => c.charCodeAt(0)))
  } catch {
    return null
  }

  let claims: unknown
  try {
    claims = JSON.parse(json)
  } catch {
    return null
  }

  // JSON.parse is happy with `null`, `5` and `[]`. The first throws on a
  // property read; the other two do not - they answer `undefined` for every
  // claim, which produced an Account of undefineds that is still a truthy
  // object, i.e. a console that believes it is signed in as nobody.
  if (typeof claims !== 'object' || claims === null || Array.isArray(claims)) return null
  return claims as Record<string, unknown>
}

// The `Role` annotation is what makes this list fail to compile if the union in
// lib/api/types.ts grows a member this file has not been told about.
const ROLES: readonly Role[] = ['owner', 'admin', 'member']

// Claims are `unknown` until proven otherwise: a number where a name was
// expected would otherwise reach a component that calls `.toUpperCase()` on it.
function asString(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

// A decoded token, before the clock is consulted: the account it names and the
// instant (ms) it stops being one. Split from decodeAccount so the decoding -
// the only part that is a pure function of the token - can be memoised by
// currentAccount, while expiry is still judged against the clock on every read.
interface Session {
  account: Account
  expiresAt: number
}

// decodeAccount turns one token into the account the console displays, or null
// if it cannot read one it would be honest to display.
export function decodeAccount(token: string): Account | null {
  return liveAccount(decodeSession(token))
}

// Expiry is checked here as well as on the controlplane, because this is what
// decides whether the app renders at all: an expired token that still decodes
// renders the whole shell and then answers every panel with a 401-driven
// redirect. Rejecting it sends the operator to /login once instead.
function liveAccount(session: Session | null): Account | null {
  if (!session || session.expiresAt <= Date.now()) return null
  return session.account
}

function decodeSession(token: string): Session | null {
  const claims = decodeClaims(token)
  if (!claims) return null

  // No `exp` claim is a session with no expiry, which Infinity says without a
  // special case at the comparison.
  let expiresAt = Infinity
  if (claims.exp !== undefined) {
    // A non-numeric `exp` is not "no expiry". `'later' * 1000` is NaN and every
    // comparison against NaN is false, so an unreadable expiry used to read as
    // a session that never ends.
    if (typeof claims.exp !== 'number' || !Number.isFinite(claims.exp)) return null
    expiresAt = claims.exp * 1000
  }

  // `user_id` is the one claim the controlplane also insists on
  // (pkg/middlewares/authentication.go 401s without it), so a payload without
  // it is not a session this console can act as. Without the check the id lands
  // as `undefined` and the first request keyed on it asks for `/agents/undefined`.
  const id = asString(claims.user_id)
  if (!id) return null

  const account: Account = {
    id,
    organisation_id: asString(claims.organisation_id),
    email: asString(claims.email),
    // An unrecognised role reads as the least privileged one. `Role` is
    // deliberately narrower than the server's string column (see
    // lib/api/types.ts), and a role this build has never heard of must not fall
    // through `isManager` as a manager on the strength of being non-empty.
    role: ROLES.includes(claims.role as Role) ? (claims.role as Role) : 'member',
    first_name: asString(claims.first_name),
    last_name: asString(claims.last_name),
    avatar: asString(claims.avatar),
    avatar_color: asString(claims.avatar_color),
  }
  return { account, expiresAt }
}

// currentAccount re-reads the cookie on every call, deliberately. It is not
// memoised at module scope: app/routes.tsx calls it in `beforeLoad` on every
// navigation, and a value captured when the module was first evaluated would
// still say "signed in" after a logout and "signed out" after a login, for as
// long as the document lived.
//
// What is memoised is the *decode*, keyed on the token string itself. The
// cookie is still read every time, so a logout, a login or a re-minted token is
// a different key and is decoded afresh; only an unchanged token skips the
// base64, UTF-8 and JSON work that `beforeLoad` otherwise repeated on every
// click. Expiry is judged against the clock on every call, never cached, so a
// token that lapses mid-session still reads as signed out.
//
// The second thing the memo buys is identity. The provider's `refresh` sets
// state to whatever this returns, and an unchanged cookie now answers the same
// Account object - which React bails out on - instead of a structurally equal
// new one that re-rendered every useAuth consumer for nothing.
let memo: { token: string; session: Session | null } | null = null

export function currentAccount(): Account | null {
  const token = readCookie()
  if (!token) return null
  if (memo?.token !== token) memo = { token, session: decodeSession(token) }
  return liveAccount(memo.session)
}

export interface AuthState {
  account: Account | null
  isAuthenticated: boolean
  logout: () => Promise<void>
  // Re-read the account from the cookie (the server re-mints it on profile save).
  refresh: () => void
}

// Exported for auth.tsx's provider only - it is the one thing here that is not
// part of `@/lib/auth`'s public surface, and it is not re-exported from there,
// because a second provider over the same context is a second answer to "who is
// signed in".
export const AuthContext = createContext<AuthState | null>(null)

export function useAuth(): AuthState {
  const ctx = useContext(AuthContext)
  if (!ctx) throw new Error('useAuth must be used within AuthProvider')
  return ctx
}
