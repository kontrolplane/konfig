import type { ComponentProps } from 'react'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Logo } from '@/components/Logo'
import { api } from '@/lib/api'

// GitHub OAuth is konfig's only auth method: a full-page redirect to the server,
// which bounces to GitHub and back, setting the Authorization cookie.
export function LoginForm({ className, ...props }: ComponentProps<'div'>) {
  return (
    <div className={cn('flex flex-col gap-12', className)} {...props}>
      <div className="flex justify-center pt-2">
        <Logo className="text-3xl" />
      </div>
      <Card>
        <CardHeader className="gap-4 text-left">
          <CardTitle className="text-2xl tracking-tight">welcome back</CardTitle>
          <CardDescription className="text-balance leading-relaxed">
            one control plane for your fleet of agents. declare desired state, dispatch tasks, and
            keep an eye on every host, all from a single place.
          </CardDescription>
        </CardHeader>
        <CardContent className="pt-4">
          <Button asChild variant="outline" className="w-full">
            <a href={api.authentication.githubLoginUrl}>
              <svg viewBox="0 0 16 16" aria-hidden="true" className="fill-current">
                <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0016 8c0-4.42-3.58-8-8-8z" />
              </svg>
              continue with github
            </a>
          </Button>
        </CardContent>
      </Card>
      <p className="px-6 text-left text-[13px] leading-relaxed text-muted-foreground [&_a]:underline">
        by continuing, you agree to our <a href="/legal/terms">terms of service</a> and{' '}
        <a href="/legal/privacy">privacy policy</a>.
      </p>
    </div>
  )
}
