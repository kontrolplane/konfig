import { useState } from 'react'
import { Link, useNavigate } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { toast } from 'sonner'
import { CircleUserRoundIcon, EllipsisVerticalIcon, LogOutIcon } from 'lucide-react'

import { useAuth } from '@/lib/auth'
import { userQuery } from '@/features/account/queries'
import { UserAvatar } from '@/components/UserAvatar'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import {
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebar,
} from '@/components/ui/sidebar'

// Name comes from the JWT (account); the /user query is only for the avatar,
// which is too large to carry in the cookie.
export function NavUser() {
  const { isMobile } = useSidebar()
  const { account, logout } = useAuth()
  const navigate = useNavigate()
  const { data: user } = useQuery({ ...userQuery(), enabled: !!account })
  const [loggingOut, setLoggingOut] = useState(false)

  if (!account) return null

  const fullName = [account.first_name, account.last_name].filter(Boolean).join(' ')
  const displayName = fullName || account.email

  // AuthProvider.logout clears the client cookie in a `finally` but does not
  // catch: a failing /logout request rethrows, so `navigate` never ran, nothing
  // was said, and the operator was left sitting in a console whose session had
  // already been torn out from under them. Navigating regardless is the honest
  // outcome - the local session is gone either way - and the toast is what tells
  // them the controlplane may still consider them signed in elsewhere.
  async function handleLogout() {
    setLoggingOut(true)
    try {
      await logout()
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : 'could not reach the controlplane to sign out',
      )
    } finally {
      setLoggingOut(false)
      navigate({ to: '/login' })
    }
  }

  return (
    <SidebarMenu>
      <SidebarMenuItem>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <SidebarMenuButton
              size="lg"
              className="data-[state=open]:bg-sidebar-accent data-[state=open]:text-sidebar-accent-foreground"
            >
              <UserAvatar
                name={fullName}
                email={account.email}
                avatar={user?.avatar}
                color={user?.avatar_color}
              />
              {/* A name and an address are the person's, not our copy: the
                  sidebar button is chrome, so without this the shell lowercases
                  both. */}
              <div data-verbatim className="grid flex-1 text-left text-sm leading-tight">
                <span className="truncate font-medium">{displayName}</span>
                {fullName && (
                  <span className="truncate text-ui text-muted-foreground">{account.email}</span>
                )}
              </div>
              <EllipsisVerticalIcon className="ml-auto size-4" />
            </SidebarMenuButton>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            className="w-(--radix-dropdown-menu-trigger-width) min-w-56 rounded-lg"
            side={isMobile ? 'bottom' : 'right'}
            align="end"
            sideOffset={4}
          >
            <DropdownMenuLabel className="p-0 font-normal">
              <div className="flex items-center gap-2 px-1 py-1.5 text-left text-sm">
                <UserAvatar
                  name={fullName}
                  email={account.email}
                  avatar={user?.avatar}
                  color={user?.avatar_color}
                />
                <div data-verbatim className="grid flex-1 text-left text-sm leading-tight">
                  <span className="truncate font-medium">{displayName}</span>
                  {fullName && (
                    <span className="truncate text-ui text-muted-foreground">{account.email}</span>
                  )}
                </div>
              </div>
            </DropdownMenuLabel>
            <DropdownMenuSeparator />
            {/* A link, not a div with a click handler: the item used to
                navigate() from a plain DropdownMenuItem, which renders a div -
                so middle-click, cmd-click and "copy link address" all did
                nothing, and nothing announced it as a link. */}
            <DropdownMenuItem asChild>
              <Link to="/account">
                <CircleUserRoundIcon />
                account
              </Link>
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            {/* preventDefault keeps the menu mounted while /logout is in
                flight. Without it Radix closed the menu in the same tick as
                setLoggingOut(true), which unmounted the content and made both
                the disabled state and the 'signing out…' label unreachable:
                against a slow controlplane the operator clicked and then got
                several seconds of nothing. */}
            <DropdownMenuItem
              disabled={loggingOut}
              onSelect={(event) => event.preventDefault()}
              onClick={handleLogout}
            >
              <LogOutIcon />
              {loggingOut ? 'signing out…' : 'log out'}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </SidebarMenuItem>
    </SidebarMenu>
  )
}
