import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { RouterProvider } from '@tanstack/react-router'
import { QueryClientProvider } from '@tanstack/react-query'
import { AuthProvider } from '@/lib/auth'
import { TooltipProvider } from '@/components/ui/tooltip'
import { Toaster } from '@/components/ui/sonner'
import { router } from '@/router'
import { queryClient } from '@/app/query-client'
import { applyTheme, getTheme } from '@/lib/theme'
import './index.css'

// index.html already put the `dark` class on <html> at parse time, so this
// cannot flash: it re-applies the same preference from the same localStorage
// key. It stays because it is the only version of those three lines that is
// typed and tested, and it is what keeps the app correct if the inline script
// ever stops running (a stricter CSP, a different host page).
applyTheme(getTheme())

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
