// Auth is the server's `Authorization` cookie (set by the GitHub OAuth callback,
// HttpOnly:false). We treat that cookie as the single source of truth: decode
// its JWT for the account, and let credentials:'include' carry it on API calls.
//
// The reading half of that - the cookie parsing, the JWT decoding, and the note
// on what may and may not be trusted out of an unverified payload - lives in
// ./auth-session, so it can be exercised without standing up a provider. It is
// re-exported here because `@/lib/auth` is the import path the console already
// uses everywhere and it stays the only one.

import { useCallback, useMemo, useState } from 'react'
import type { ReactNode } from 'react'
import { api, clearAuthCookie } from '@/lib/api'
import type { Account } from '@/lib/api/types'
import { AuthContext, currentAccount, type AuthState } from './auth-session'

// Re-exported rather than moved: `@/lib/auth` is the path eight files already
// import these from, and it stays the one to use.
//
// eslint-plugin-react-refresh flags the value re-export below, once per name,
// and it is not wrong to. The rule is about what a module exports, not where
// the code
// was written, so this module still offers a component next to two functions -
// which means editing it in development costs a full reload rather than a
// refresh, exactly as it did before the split. Clearing the warning means
// pointing those eight call sites at ./auth-session, after which this file
// exports only AuthProvider. Worth doing, but not on its own: the cost it
// describes is paid by whoever edits this file, and nobody does.
export { currentAccount, useAuth } from './auth-session'
export type { AuthState } from './auth-session'

export function AuthProvider({ children }: { children: ReactNode }) {
  // Read once per mount rather than on every render, and via an initialiser so
  // the first render already knows who is signed in - a provider that starts at
  // `null` and corrects itself in an effect flashes the login page over a valid
  // session. The read is pure, so StrictMode calling this twice costs one extra
  // cookie parse and changes nothing.
  const [account, setAccount] = useState<Account | null>(() => currentAccount())

  const logout = useCallback(async () => {
    try {
      await api.authentication.logout() // server clears the cookie
    } finally {
      clearAuthCookie() // clear client-side too, in case the request failed
      setAccount(null)
    }
  }, [])

  const refresh = useCallback(() => setAccount(currentAccount()), [])

  // Memoised so the context value changes only when the account does. An inline
  // object literal is a new value on every render of the provider, and every
  // useAuth consumer - the sidebar's user menu, the manager-gated controls on
  // each page - re-rendered with it whether or not anyone had signed in or out.
  const value = useMemo<AuthState>(
    () => ({ account, isAuthenticated: !!account, logout, refresh }),
    [account, logout, refresh],
  )

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}
