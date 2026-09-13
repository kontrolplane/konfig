import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { RouterProvider } from '@tanstack/react-router'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { ApiError } from '@/lib/api'
import { AuthProvider } from '@/lib/auth'
import { TooltipProvider } from '@/components/ui/tooltip'
import { Toaster } from '@/components/ui/sonner'
import { router } from '@/router'
import { applyTheme, getTheme } from '@/lib/theme'
import './index.css'

applyTheme(getTheme())

// TanStack's defaults are staleTime 0 and refetchOnWindowFocus, which for a
// console this size means alt-tabbing back refires every mounted query -
// including the vulnerability read the sidebar holds open on every route. Thirty
// seconds is short enough that a page opened from a link is still current and
// long enough that moving between two tabs of the same agent does not re-ask
// the controlplane for what it just answered. The live views set their own
// refetchInterval, which still wins.
//
// A client error is the query's answer, not a hiccup: 401 after a session
// expires, 403 on a manager-gated read, 404 on an object a merged PR deleted.
// Retrying those three times only delayed the page that says so - and in the
// 401 case delayed the redirect to login that lib/api already triggers.
const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      retry: (count, error) =>
        !(error instanceof ApiError && error.status >= 400 && error.status < 500) && count < 2,
    },
  },
})

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <TooltipProvider>
          <RouterProvider router={router} />
          <Toaster />
        </TooltipProvider>
      </AuthProvider>
    </QueryClientProvider>
  </StrictMode>,
)
