// Where to send someone back to after they sign in.
//
// A signed-out visitor on /invite/$token - the entire audience of that page -
// could only be offered "sign in", and that link carried no return path: both
// sign-in doors land on the root (the password form assigns '/', the github
// button hands off to a fixed callback url), so the visitor signed in, arrived
// on the dashboard of whatever organisation they were already in, and had to dig
// the invitation link back out of wherever it had been handed to them.
//
// sessionStorage rather than a `?next=` param, because the github door leaves the
// app entirely and comes back through the controlplane's callback: a query
// param would have to survive a round trip nothing in that chain forwards, while
// this survives it without touching the Go side. It is scoped to the tab and
// read exactly once, so a stale entry cannot hijack a later sign-in.
//
// A leaf module with no imports on purpose: app/routes.tsx consumes it from the
// layout route's beforeLoad, and everything under that route is a feature, so
// anything heavier here would be a cycle waiting to happen.

const AFTER_LOGIN_KEY = 'konfig:after_login'

// Only paths inside this app are worth remembering. An absolute or
// scheme-relative url in here would turn the sign-in flow into an open redirect,
// so anything that is not a single-slash-rooted path is dropped.
function isInternalPath(path: string): boolean {
  return path.startsWith('/') && !path.startsWith('//')
}

export function rememberAfterLogin(path: string) {
  if (!isInternalPath(path)) return
  try {
    sessionStorage.setItem(AFTER_LOGIN_KEY, path)
  } catch {
    // Private-mode storage failures cost the return path, not the sign-in.
  }
}

// Reads and clears in one go: the return path is spent on the first navigation
// after signing in, so a later visit to the app cannot be bounced by it.
export function takeAfterLogin(): string | null {
  try {
    const path = sessionStorage.getItem(AFTER_LOGIN_KEY)
    sessionStorage.removeItem(AFTER_LOGIN_KEY)
    return path && isInternalPath(path) ? path : null
  } catch {
    return null
  }
}
