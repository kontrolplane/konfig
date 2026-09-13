import type { ReactNode } from 'react'
import { cn } from '@/lib/utils'
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'

// Shared settings-card shell (AGENTS.md pattern): title/description, separator,
// body, optional footer for an update button.
//
// Composed from Card rather than rebuilt on a div. It used to carry
// `rounded-xl border border-border bg-card/50` plus an arbitrary text-[15px] -
// a translucent surface with a hairline border and an off-scale heading, in a
// console where every other surface (Card, Dialog, Select, DropdownMenu,
// PayloadView) is `bg-card` + `ring-1 ring-foreground/10`. Five pages consume
// this, so the fork was five pages' worth of drift.
//
// `tone` carries the danger-zone treatment, which the agent settings tab was
// hand-building because this component could not express it.
export function SettingsSection({
  title,
  description,
  children,
  footer,
  tone = 'default',
  titleAs: TitleTag = 'h2',
}: {
  title: string
  description?: string
  children: ReactNode
  footer?: ReactNode
  tone?: 'default' | 'destructive'
  // The heading level, so a section can sit correctly in the page's outline
  // instead of nesting an h2 inside a styled div and inheriting its type.
  //
  // h2 by default because the top-level case is the common one: settings,
  // account and the users page are built entirely from a PageHeader h1 and
  // these sections, and with an h3 default all three went h1 -> h3 with nothing
  // at level 2 - a gap a screen-reader user navigating by heading falls
  // straight through. The nested case (the agent settings tab, which sits under
  // the agent detail page's own h1 and tab nav) says h3 explicitly.
  titleAs?: 'h2' | 'h3'
}) {
  return (
    <Card className={cn('gap-0 p-0', tone === 'destructive' && 'ring-destructive/30')}>
      <CardHeader className="px-6 py-4">
        <CardTitle asChild>
          <TitleTag className={cn(tone === 'destructive' && 'text-destructive')}>{title}</TitleTag>
        </CardTitle>
        {description && <CardDescription className="mt-2 text-ui">{description}</CardDescription>}
      </CardHeader>
      <div className="border-t border-border" />
      <CardContent className="px-6 py-4">{children}</CardContent>
      {footer && <CardFooter className="px-6 py-4">{footer}</CardFooter>}
    </Card>
  )
}
