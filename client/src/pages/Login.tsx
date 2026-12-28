import { useEffect } from 'react'
import { getRouteApi } from '@tanstack/react-router'
import { LoginForm } from '@/components/login-form'

// By id rather than by importing loginRoute: app/public-routes lazy-loads this
// file, and importing back into it would make the sign-in chunk depend on the
// module that loads it.
const loginRouteApi = getRouteApi('/login')

// Sign-in renders outside the app shell, so there is no sidebar <main> landmark
// and no account context to read from; the page owns its own container. The theme
// is written onto <html> at boot in main.tsx, so nothing here needs a provider
// above it either, so a signed-out visitor gets the right colours on first paint.
export function Login() {
  // Already validated by loginRoute's validateSearch, so this is a same-origin
  // path or nothing - see safeRedirect.
  const { redirect } = loginRouteApi.useSearch()

  // SiteHeader names the tab for every page inside the shell, and this one is
  // outside it. Signing out used to leave the tab reading "agents · konfig" over
  // a sign-in form, and an expired session in a background tab looked like a
  // live one in the tab strip until it was clicked.
  useEffect(() => {
    document.title = 'sign in · konfig'
  }, [])

  return (
    <main className="flex min-h-svh items-center justify-center p-4 md:p-6">
      <div className="w-full max-w-sm">
        {/* The card's visible "welcome back" title is a div, not a heading, so
            without this the first screen anyone reaches has no h1 to land on. */}
        <h1 className="sr-only">sign in to konfig</h1>
        <LoginForm redirectTo={redirect} />
      </div>
    </main>
  )
}
