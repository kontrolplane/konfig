// Auth is the server's `Authorization` cookie (set by the GitHub OAuth callback,
// HttpOnly:false). We treat that cookie as the single source of truth: decode
// its JWT for the account, and let credentials:'include' carry it on API calls.

import { createContext, useCallback, useContext, useState } from 'react'
import type { ReactNode } from 'react'
import { api, clearAuthCookie } from '@/lib/api'
import type { Account, Role } from '@/lib/api/types'

function readCookie(): string | null {
  const match = document.cookie.match(/(?:^|;\s*)Authorization=([^;]+)/)
  return match ? decodeURIComponent(match[1]) : null
}

function decodeAccount(token: string): Account | null {
  try {
    const base64 = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')
    const claims = JSON.parse(atob(base64))
    if (claims.exp && claims.exp * 1000 < Date.now()) return null
    return {
      id: claims.user_id,
      organisation_id: claims.organisation_id,
      email: claims.email,
      role: (claims.role ?? 'member') as Role,
      first_name: claims.first_name ?? '',
      last_name: claims.last_name ?? '',
      avatar: claims.avatar ?? '',
      avatar_color: claims.avatar_color ?? '',
    }
  } catch {
    return null
  }
}

export function currentAccount(): Account | null {
  const token = readCookie()
  return token ? decodeAccount(token) : null
}

interface AuthState {
  account: Account | null
  isAuthenticated: boolean
  logout: () => Promise<void>
  // Re-read the account from the cookie (the server re-mints it on profile save).
  refresh: () => void
}

const AuthContext = createContext<AuthState | null>(null)

export function AuthProvider({ children }: { children: ReactNode }) {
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

  return (
    <AuthContext.Provider value={{ account, isAuthenticated: !!account, logout, refresh }}>
      {children}
    </AuthContext.Provider>
  )
}

export function useAuth(): AuthState {
  const ctx = useContext(AuthContext)
  if (!ctx) throw new Error('useAuth must be used within AuthProvider')
  return ctx
}
