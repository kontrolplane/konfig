import type { ReactNode } from 'react'

// Shared settings-card shell (AGENTS.md pattern): title/description, separator,
// body, optional footer for an update button.
export function SettingsSection({
  title,
  description,
  children,
  footer,
}: {
  title: string
  description?: string
  children: ReactNode
  footer?: ReactNode
}) {
  return (
    <div className="overflow-hidden rounded-xl border border-border bg-card/50">
      <div className="px-6 py-4">
        <h3 className="text-[15px] font-semibold text-foreground">{title}</h3>
        {description && <p className="mt-2 text-[13px] text-muted-foreground">{description}</p>}
      </div>
      <div className="border-t border-border" />
      <div className="px-6 py-4">{children}</div>
      {footer && <div className="border-t border-border bg-muted/30 px-6 py-4">{footer}</div>}
    </div>
  )
}
