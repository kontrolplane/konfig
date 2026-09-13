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

import { pageTrail, type Crumb } from '@/lib/navigation'
import { usePatchFeature } from '@/features/patch/enabled'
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
  SidebarRail,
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

function NavList({
  items,
  trail,
  label,
  labelledBy,
}: {
  items: readonly NavItem[]
  trail: Crumb[]
  label?: string
  labelledBy?: string
}) {
  return (
    // Each list is named by the label above it, or by its own when it has none:
    // five unnamed menus in one nav tell a screen-reader user nothing about
    // which part of the console they are in.
    <SidebarMenu aria-label={label} aria-labelledby={labelledBy}>
      {items.map((item) => {
        // Active state comes off the trail rather than from `pathname.startsWith`,
        // because the entry an operator is "in" is not always a prefix of where
        // they are: reactors, orchestrations and schedules have top-level detail
        // routes (/reactors/$reactorId and friends), so opening one from the
        // automation hub used to leave the whole sidebar with nothing selected
        // even while the header breadcrumb correctly read
        // "configuration › automation › reactors". lib/navigation already knows
        // that mapping, and a trail carries the route of every section it passes
        // through - so the entry that leads somewhere on the trail is the entry
        // the page belongs to. The dashboard needs no special case any more
        // either: '/' is only ever on its own trail.
        const isActive = trail.some(([, to]) => to === item.to)
        return (
          <SidebarMenuItem key={item.to}>
            <SidebarMenuButton
              asChild
              isActive={isActive}
              tooltip={item.title}
              className="relative data-active:before:absolute data-active:before:left-0 data-active:before:top-1/2 data-active:before:h-4 data-active:before:w-1 data-active:before:-translate-y-1/2 data-active:before:rounded-full data-active:before:bg-sidebar-foreground"
            >
              {/* Neither prop is the visual state; both are the announcement.
                  Link sets aria-current="page" on itself whenever it considers
                  itself active, and its matching is prefix-based by default -
                  which is how the automation hub ended up with two cards each
                  announcing itself as the current page
                  (features/automation/views/Layout.tsx argues that one at
                  length). Here the two answers now have one source: `exact`
                  pins Link's own matching for the dashboard, where a prefix
                  would be the whole console, and the explicit "false" is a real
                  aria-current token rather than an absent attribute for the
                  entries that are not it. The one case Link decides alone is an
                  entry it considers active - it forces "page" over anything
                  passed in - and that is the case this agrees with. */}
              <Link
                to={item.to}
                activeOptions={{ exact: item.to === '/' }}
                aria-current={isActive ? 'page' : 'false'}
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

// The patch feature is off unless the deployment turned it on, and an entry
// pointing at a page that answers "not found" is worse than no entry: it reads
// as a broken console rather than as a feature nobody enabled. Hidden until the
// controlplane says otherwise, which is also what an unresolved answer should
// look like.
export function AppSidebar({ ...props }: React.ComponentProps<typeof Sidebar>) {
  const { pathname } = useLocation()
  const trail = pageTrail(pathname)

  const { enabled: patchEnabled } = usePatchFeature()
  const fleetItems = patchEnabled ? fleet : fleet.filter((item) => item.to !== '/patch')

  return (
    // collapsible="icon" rather than "offcanvas": everything in this file and in
    // the primitive is written for the icon rail - the `tooltip` on every menu
    // button only renders while the sidebar is collapsed *and still on screen*,
    // and the header carries a group-has-data-[collapsible=icon] rule - so under
    // offcanvas none of it could ever fire, and ⌘B slid the console's only
    // navigation away entirely with no rail left to bring it back.
    <Sidebar collapsible="icon" {...props}>
      <SidebarHeader>
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton asChild className="data-[slot=sidebar-menu-button]:p-1.5!">
              <Link to="/">
                <Logo className="text-base font-semibold" />
              </Link>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarHeader>
      {/* The primary navigation is a landmark here rather than five anonymous
          divs, so it can be jumped to. SidebarContent and not Sidebar itself:
          the footer's account menu is not navigation, and the header's logo is
          already reachable as the first tab stop after the skip link. */}
      <SidebarContent role="navigation" aria-label="console">
        <SidebarGroup>
          <SidebarGroupContent>
            <NavList items={overview} trail={trail} label="overview" />
          </SidebarGroupContent>
        </SidebarGroup>
        <SidebarGroup>
          <SidebarGroupLabel id="nav-fleet">fleet</SidebarGroupLabel>
          <SidebarGroupContent>
            <NavList items={fleetItems} trail={trail} labelledBy="nav-fleet" />
          </SidebarGroupContent>
        </SidebarGroup>
        <SidebarGroup>
          <SidebarGroupLabel id="nav-configuration">configuration</SidebarGroupLabel>
          <SidebarGroupContent>
            <NavList items={configuration} trail={trail} labelledBy="nav-configuration" />
          </SidebarGroupContent>
        </SidebarGroup>
        <SidebarGroup className="mt-auto">
          <SidebarGroupLabel id="nav-access">access</SidebarGroupLabel>
          <SidebarGroupContent>
            <NavList items={access} trail={trail} labelledBy="nav-access" />
          </SidebarGroupContent>
        </SidebarGroup>
        <SidebarGroup>
          <SidebarGroupContent>
            <NavList items={secondary} trail={trail} label="console settings" />
          </SidebarGroupContent>
        </SidebarGroup>
      </SidebarContent>
      <SidebarFooter>
        <NavUser />
      </SidebarFooter>
      <SidebarRail />
    </Sidebar>
  )
}
