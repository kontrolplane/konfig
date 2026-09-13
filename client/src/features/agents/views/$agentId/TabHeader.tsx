import { labelClass } from '@/components/typography'

// The heading every agent tab leads with.
//
// The four tabs each led with a different shape. State had an h2 plus a
// description; packages had a bare `<p>` and no heading at all, so its content
// hung directly off the layout's h1 with an h2-sized hole in the outline; tasks
// had an h2 and no description; settings had nothing above its card, so its only
// heading was "danger zone" and the tab read as though the whole page was one.
// Four tabs, four shapes, one click apart - and one of them broken for anyone
// navigating by headings.
//
// The description is optional in the type only so a caller can pass a node; every
// tab has one, because a tab that cannot say in one line what it shows is a tab
// whose name is doing work it cannot do.
export function TabHeader({ title, description }: { title: string; description: React.ReactNode }) {
  return (
    <div className="mb-4 space-y-1">
      <h2 className={labelClass}>{title}</h2>
      <p className="max-w-3xl text-ui text-muted-foreground">{description}</p>
    </div>
  )
}
