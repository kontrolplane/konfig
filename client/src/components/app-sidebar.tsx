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

function NavList({ items, pathname }: { items: readonly NavItem[]; pathname: string }) {
  return (
    <SidebarMenu>
      {items.map((item) => (
        <SidebarMenuItem key={item.to}>
          <SidebarMenuButton
            asChild
            isActive={item.to === '/' ? pathname === '/' : pathname.startsWith(item.to)}
            tooltip={item.title}
            className="relative data-active:before:absolute data-active:before:left-0 data-active:before:top-1/2 data-active:before:h-4 data-active:before:w-[3px] data-active:before:-translate-y-1/2 data-active:before:rounded-full data-active:before:bg-sidebar-foreground"
          >
            <Link to={item.to}>
              <item.icon />
              <span>{item.title}</span>
            </Link>
          </SidebarMenuButton>
        </SidebarMenuItem>
      ))}
    </SidebarMenu>
  )
}

export function AppSidebar({ ...props }: React.ComponentProps<typeof Sidebar>) {
  const { pathname } = useLocation()

  // The patch feature is off unless the deployment turned it on, and an entry
  // pointing at a page that answers "not found" is worse than no entry: it reads
  // as a broken console rather than as a feature nobody enabled. Hidden until
  // the controlplane says otherwise, which is also what an unresolved answer
  // should look like.
  const { enabled: patchEnabled } = usePatchFeature()
  const fleetItems = patchEnabled ? fleet : fleet.filter((item) => item.to !== '/patch')

  return (
    <Sidebar collapsible="offcanvas" {...props}>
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
      <SidebarContent>
        <SidebarGroup>
          <SidebarGroupContent>
            <NavList items={overview} pathname={pathname} />
          </SidebarGroupContent>
        </SidebarGroup>
        <SidebarGroup>
          <SidebarGroupLabel>fleet</SidebarGroupLabel>
          <SidebarGroupContent>
            <NavList items={fleetItems} pathname={pathname} />
          </SidebarGroupContent>
        </SidebarGroup>
        <SidebarGroup>
          <SidebarGroupLabel>configuration</SidebarGroupLabel>
          <SidebarGroupContent>
            <NavList items={configuration} pathname={pathname} />
          </SidebarGroupContent>
        </SidebarGroup>
        <SidebarGroup className="mt-auto">
          <SidebarGroupLabel>access</SidebarGroupLabel>
          <SidebarGroupContent>
            <NavList items={access} pathname={pathname} />
          </SidebarGroupContent>
        </SidebarGroup>
        <SidebarGroup>
          <SidebarGroupContent>
            <NavList items={secondary} pathname={pathname} />
          </SidebarGroupContent>
        </SidebarGroup>
      </SidebarContent>
      <SidebarFooter>
        <NavUser />
      </SidebarFooter>
    </Sidebar>
  )
}
