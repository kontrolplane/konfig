import * as React from 'react'
import { Link, useLocation } from '@tanstack/react-router'
import {
  ActivityIcon,
  HistoryIcon,
  ZapIcon,
  BookOpenIcon,
  BracesIcon,
  Building2Icon,
  FileBracesCornerIcon,
  FolderGit2Icon,
  LayersIcon,
  LayoutPanelLeftIcon,
  PackageIcon,
  ServerIcon,
  ShieldAlertIcon,
  ScrollTextIcon,
  SettingsIcon,
  UserIcon,
  WorkflowIcon,
} from 'lucide-react'

import { usePatchFeature } from '@/features/patch/enabled'
import { pageTrail } from '@/lib/navigation'
import { Logo } from '@/components/Logo'
import { NavUser } from '@/components/nav-user'
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebar,
} from '@/components/ui/sidebar'

const overview = [{ title: 'dashboard', to: '/', icon: LayoutPanelLeftIcon }] as const
// What an operator *does*, as opposed to what the fleet is declared to be.
//
// The sidebar split fleet from configuration, which maps the data model cleanly
// and left every action homeless: orchestration runs hid inside the automation
// hub and were filed under configuration even though a run is history, and jobs
// had nowhere to live at all. Everything that happened *to* the fleet lives
// here; everything declared *about* it stays under configuration.
const fleet = [
  { title: 'agents', to: '/agents', icon: ServerIcon },
  // Beside agents rather than under configuration: what a host is waiting on is
  // something that happened to it, not something declared about it.
  { title: 'patch', to: '/patch', icon: ShieldAlertIcon },
  { title: 'jobs', to: '/jobs', icon: ZapIcon },
  { title: 'runs', to: '/orchestration-runs', icon: HistoryIcon },
  { title: 'events', to: '/events', icon: ActivityIcon },
] as const
const configuration = [
  { title: 'source', to: '/source', icon: FolderGit2Icon },
  { title: 'profiles', to: '/profiles', icon: LayersIcon },
  { title: 'values', to: '/values', icon: BracesIcon },
  { title: 'modules', to: '/modules', icon: PackageIcon },
  { title: 'files', to: '/files', icon: FileBracesCornerIcon },
  { title: 'automation', to: '/automation', icon: WorkflowIcon },
] as const
const access = [
  { title: 'organisation', to: '/access/organisation', icon: Building2Icon },
  { title: 'users', to: '/access/users', icon: UserIcon },
  // Under access rather than fleet, because the log records *colleagues'*
  // actions rather than the fleet's history: it is manager-gated for the same
  // reason membership management is, and it is read beside the people it names.
  { title: 'audit', to: '/access/audit', icon: ScrollTextIcon },
] as const
const secondary = [
  { title: 'settings', to: '/settings', icon: SettingsIcon },
  { title: 'documentation', to: '/documentation', icon: BookOpenIcon },
] as const

// One nav entry, whichever group it came from. Named so NavList can take a
// group that has been filtered - a `.filter()` over a literal tuple is an array,
// not the tuple, and the feature switch below needs to pass one.
type NavItem = (
  typeof overview | typeof fleet | typeof configuration | typeof access | typeof secondary
)[number]

// The router's own active state is unusable here, and it is wrong in both
// directions at once.
//
// It is too wide: `<Link>` adds `aria-current="page"` by itself whenever its
// target is active, matching is prefix-based, and `to="/"` is a prefix of every
// route in the console - so the dashboard entry *and* the logo above it both
// told a screen reader they were the current page, on every page. On /agents
// that is three links claiming to be the one current page, with no visual
// symptom at all, which is the same bug features/automation/nav-counts.test.tsx
// was written for one screen down.
//
// It is also too narrow: a reactor, an orchestration and a schedule each have a
// top-level detail route (/reactors/$id and friends), and no sidebar entry
// points at those, so an operator reading one got no highlight anywhere while
// the header's trail said "configuration › automation › reactors".
//
// `pageTrail` already answers "which section is this route in", and it is the
// map the header reads, so deriving the highlight from it is what keeps the two
// from disagreeing - every entry's title is exactly the trail segment of the
// routes that belong to it, which Layout.test.tsx pins. `activeOptions`
// then has to be exact on every link, because the router spreads its own active
// props last and would otherwise put a second aria-current back.
const EXACT_MATCH = { exact: true } as const

function NavList({
  items,
  trail,
  labelledBy,
}: {
  items: readonly NavItem[]
  trail: readonly string[]
  labelledBy?: string
}) {
  return (
    <SidebarMenu aria-labelledby={labelledBy}>
      {items.map((item) => {
        const current = trail.includes(item.title)
        return (
          <SidebarMenuItem key={item.to}>
            {/* The `before` bar is the active state's second carrier: data-active
                also tints the row, and a tint is a colour, which §2 does not let
                stand on its own. The cva variant adds font-medium on top, so the
                current entry is marked by a rule, a weight and a ground. */}
            <SidebarMenuButton
              asChild
              isActive={current}
              tooltip={item.title}
              className="relative data-active:before:absolute data-active:before:left-0 data-active:before:top-1/2 data-active:before:h-4 data-active:before:w-0.5 data-active:before:-translate-y-1/2 data-active:before:rounded-full data-active:before:bg-sidebar-foreground"
            >
              <Link
                to={item.to}
                activeOptions={EXACT_MATCH}
                aria-current={current ? 'page' : undefined}
              >
                <item.icon />
                <span>{item.title}</span>
              </Link>
            </SidebarMenuButton>
          </SidebarMenuItem>
        )
      })}
    </SidebarMenu>
  )
}

// Precomputed rather than filtered per render: the sidebar renders on every
// navigation, and the answer only ever has two values.
const fleetWithoutPatch = fleet.filter((item) => item.to !== '/patch')

// Only the pathname, selected, rather than the whole location: the trail is a
// function of the path alone, and the full location object changes on every
// search-param write - which list pages do per keystroke in their filter box.
// Reading all of it re-rendered the whole sidebar (seventeen links, each with a
// tooltip root) on every character typed into a search field.
const selectPathname = (location: { pathname: string }) => location.pathname

// On a phone the sidebar is a modal sheet, and ui/sidebar only closes it from
// its own overlay, Escape or the trigger. Choosing an entry navigated *behind*
// it: the page changed under a sheet that still covered it, so every trip
// through the nav cost a second tap to see where it went, and focus stayed
// trapped in a menu the operator had finished with. Closing it once the path
// changes is the answer the sheet should have given itself.
//
// Its own component, rendering nothing, because useSidebar is a context read
// that changes on every open and close: read in AppSidebar it would re-render
// the whole memoised nav on each desktop toggle to serve a phone-only effect.
// On the path rather than on a link's click, so the back button, a breadcrumb
// and the logo all close it too.
//
// Compared against the last path it saw rather than run on mount, so nothing
// about it depends on where it happens to be mounted.
function CloseMobileSidebarOnNavigate({ pathname }: { pathname: string }) {
  const { setOpenMobile } = useSidebar()
  const seen = React.useRef(pathname)
  React.useEffect(() => {
    if (seen.current === pathname) return
    seen.current = pathname
    setOpenMobile(false)
  }, [pathname, setOpenMobile])
  return null
}

// The patch feature is off unless the deployment turned it on, and an entry
// pointing at a page that answers "not found" is worse than no entry: it reads
// as a broken console rather than as a feature nobody enabled. Hidden until the
// controlplane says otherwise, which is also what an unresolved answer should
// look like.
//
// Memoised because Layout re-renders twice per navigation for the loading
// hairline alone (isLoading on, then off), and the sidebar has nothing to do
// with either: its own route and feature subscriptions above are what should
// re-render it.
export const AppSidebar = React.memo(function AppSidebar({
  ...props
}: React.ComponentProps<typeof Sidebar>) {
  const pathname = useLocation({ select: selectPathname })
  const trail = React.useMemo(() => pageTrail(pathname), [pathname])

  const { enabled: patchEnabled } = usePatchFeature()
  const fleetItems = patchEnabled ? fleet : fleetWithoutPatch

  return (
    <>
      {/* Beside the Sidebar, not inside it: on a phone the Sidebar's children
          live in the sheet's content, which Radix unmounts while it is closed,
          so in there this would mount on every open - and close the sheet the
          moment it appeared. */}
      <CloseMobileSidebarOnNavigate pathname={pathname} />
      <Sidebar collapsible="offcanvas" {...props}>
        <SidebarHeader>
          <SidebarMenu>
            <SidebarMenuItem>
              <SidebarMenuButton asChild className="data-[slot=sidebar-menu-button]:p-1.5!">
                {/* Exact, for the same reason the nav entries are: the brand link
                  points at the dashboard, and left to itself the router would
                  have it announce "current page" from every route in the app. */}
                <Link to="/" activeOptions={EXACT_MATCH}>
                  <Logo className="text-base font-semibold" />
                </Link>
              </SidebarMenuButton>
            </SidebarMenuItem>
          </SidebarMenu>
        </SidebarHeader>
        <SidebarContent>
          {/* ui/sidebar builds the whole shell out of divs, so until this wrapper
            the console's primary navigation was not a landmark: a screen-reader
            user had no way to jump to it, and no way to tell it from the page
            content around it. Named rather than bare, because the header's
            breadcrumb is a <nav> too ("breadcrumb") and two unnamed navigation
            landmarks are indistinguishable in a landmark list.
            flex-1 rather than contents so the access group's mt-auto still has a
            flex column to push against. */}
          <nav aria-label="console" className="flex flex-1 flex-col">
            <SidebarGroup>
              <SidebarGroupContent>
                <NavList items={overview} trail={trail} />
              </SidebarGroupContent>
            </SidebarGroup>
            {/* The group labels are plain divs; without aria-labelledby they are
              text that happens to sit above a list rather than its name, and the
              nav reads as 17 undifferentiated links. */}
            <SidebarGroup>
              <SidebarGroupLabel id="nav-group-fleet">fleet</SidebarGroupLabel>
              <SidebarGroupContent>
                <NavList items={fleetItems} trail={trail} labelledBy="nav-group-fleet" />
              </SidebarGroupContent>
            </SidebarGroup>
            <SidebarGroup>
              <SidebarGroupLabel id="nav-group-configuration">configuration</SidebarGroupLabel>
              <SidebarGroupContent>
                <NavList items={configuration} trail={trail} labelledBy="nav-group-configuration" />
              </SidebarGroupContent>
            </SidebarGroup>
            <SidebarGroup className="mt-auto">
              <SidebarGroupLabel id="nav-group-access">access</SidebarGroupLabel>
              <SidebarGroupContent>
                <NavList items={access} trail={trail} labelledBy="nav-group-access" />
              </SidebarGroupContent>
            </SidebarGroup>
            <SidebarGroup>
              <SidebarGroupContent>
                <NavList items={secondary} trail={trail} />
              </SidebarGroupContent>
            </SidebarGroup>
          </nav>
        </SidebarContent>
        <SidebarFooter>
          <NavUser />
        </SidebarFooter>
      </Sidebar>
    </>
  )
})
