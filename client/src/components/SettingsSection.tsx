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
import { Separator } from '@/components/ui/separator'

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
  titleAs: TitleTag = 'h3',
}: {
  title: string
  description?: string
  children: ReactNode
  footer?: ReactNode
  tone?: 'default' | 'destructive'
  // The heading level, so a section can sit correctly in the page's outline
  // instead of nesting an h2 inside a styled div and inheriting its type.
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
      {/* The Separator primitive rather than a bordered div: it is decorative
          by default, so it carries role="none" and a screen reader does not
          announce a separator between every settings section, and index.css
          styles by data-slot. The div it replaced was the same hairline
          hand-typed. */}
      <Separator />
      <CardContent className="px-6 py-4">{children}</CardContent>
      {footer && <CardFooter className="px-6 py-4">{footer}</CardFooter>}
    </Card>
  )
}
