import * as React from 'react'
import { Link, useLocation } from '@tanstack/react-router'
import {
  BlocksIcon,
  BookOpenIcon,
  Building2Icon,
  DatabaseIcon,
  CalendarClockIcon,
  FilesIcon,
  LayoutPanelLeftIcon,
  RadioIcon,
  ScaleIcon,
  ScrollTextIcon,
  ServerIcon,
  SettingsIcon,
  UserIcon,
  UsersRoundIcon,
  WorkflowIcon,
  ZapIcon,
} from 'lucide-react'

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
const fleet = [
  { title: 'agents', to: '/agents', icon: ServerIcon },
  { title: 'events', to: '/events', icon: RadioIcon },
] as const
const configuration = [
  { title: 'profiles', to: '/profiles', icon: ScrollTextIcon },
  { title: 'values', to: '/values', icon: DatabaseIcon },
  { title: 'modules', to: '/modules', icon: BlocksIcon },
  { title: 'reactors', to: '/reactors', icon: ZapIcon },
  { title: 'orchestrations', to: '/orchestrations', icon: WorkflowIcon },
  { title: 'schedules', to: '/schedules', icon: CalendarClockIcon },
  { title: 'files', to: '/files', icon: FilesIcon },
] as const
const access = [
  { title: 'organisation', to: '/access/organisation', icon: Building2Icon },
  { title: 'teams', to: '/access/teams', icon: UsersRoundIcon },
  { title: 'users', to: '/access/users', icon: UserIcon },
] as const
const secondary = [
  { title: 'settings', to: '/settings', icon: SettingsIcon },
  { title: 'documentation', to: '/documentation', icon: BookOpenIcon },
  { title: 'terms & privacy', to: '/legal', icon: ScaleIcon },
] as const

function NavList({
  items,
  pathname,
}: {
  items: typeof overview | typeof fleet | typeof configuration | typeof access | typeof secondary
  pathname: string
}) {
  return (
    <SidebarMenu>
      {items.map((item) => (
        <SidebarMenuItem key={item.to}>
          <SidebarMenuButton
            asChild
            isActive={item.to === '/' ? pathname === '/' : pathname.startsWith(item.to)}
            tooltip={item.title}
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
            <NavList items={fleet} pathname={pathname} />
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
