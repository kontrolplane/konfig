import { useEffect } from 'react'
import { useLocation } from '@tanstack/react-router'
import { pageTitle } from '@/lib/navigation'

const selectPathname = (location: { pathname: string }) => location.pathname

// Puts the entity's own name in front of the section title on a detail page:
// "kontrolplane-postgresql-01 · agents · konfig" rather than "agents · konfig".
//
// SiteHeader titles every page from its path, which on a detail route can only
// name the section - so an operator with three hosts open in three tabs had
// three tabs called "agents", and the browser history was a column of
// identical entries. The name is only known once the page's query lands, so it
// is set here, by the page, rather than in the header.
//
// SiteHeader renders before the page in the shell, so its effect runs first
// and this one has the last word (NotFound relies on the same order). Keyed on
// the pathname as well as the name, so switching tabs on one agent - which
// re-runs the header's effect - does not drop the name.
export function useDetailTitle(name: string | undefined) {
  const pathname = useLocation({ select: selectPathname })
  useEffect(() => {
    if (!name) return
    document.title = `${name} · ${pageTitle(pathname)}`
  }, [name, pathname])
}
