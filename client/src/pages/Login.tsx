import { useEffect } from 'react'

import { LoginForm } from '@/components/login-form'

// Sign-in renders outside the app shell, so there is no sidebar <main> landmark
// and no account context to read from; the page owns its own container. The theme
// is written onto <html> at boot in main.tsx, so nothing here needs a provider
// above it either, so a signed-out visitor gets the right colours on first paint.
export function Login() {
  // SiteHeader, which lives inside the shell, is the only thing in the console
  // that writes document.title - so the sign-in page kept the static "konfig"
  // from index.html and was indistinguishable from the dashboard in a tab strip
  // or a history list. Same "<page> · konfig" shape the in-app trail uses.
  useEffect(() => {
    document.title = 'sign in · konfig'
  }, [])

  return (
    <main className="flex min-h-svh items-center justify-center p-4 md:p-6">
      <div className="w-full max-w-sm">
        {/* No sr-only h1 here: the card's "welcome back" title is the h1 now
            (CardTitle asChild), so a hidden second one would be two headings
            saying the same thing, one of them invisible to everyone but a
            screen reader. */}
        <LoginForm />
      </div>
    </main>
  )
}
