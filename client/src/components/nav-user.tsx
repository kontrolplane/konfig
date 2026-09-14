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
  // Every part of this is optional in the JWT: auth.tsx defaults first_name and
  // last_name to '', and a token minted without an email claim leaves that
  // undefined too. The footer used to render whatever that produced, which for
  // such an account was an empty button - a control with no accessible name at
  // all, sitting where the signed-in person's name goes. The fallback is our own
  // copy rather than the account id, because an id identifies the row and not
  // the person, and this slot is read as "who am I signed in as".
  const displayName = fullName || account.email || 'signed-in account'
  // Only when there is a name above it, and only when there is an address to
  // show: the address is the primary line otherwise, and an account with neither
  // used to get a second line that rendered as a blank strip of nothing.
  const secondLine = fullName && account.email ? account.email : undefined
  // '' is not an email, and UserAvatar's initials fall back with ?? rather than
  // ||, so an empty string got through and drew an avatar with no letters in it.
  const email = account.email || undefined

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
                email={email}
                avatar={user?.avatar}
                color={user?.avatar_color}
              />
              {/* A name and an address are the person's, not our copy: the
                  sidebar button is chrome, so without this the shell lowercases
                  both - "Levi van Noort" reads back as "levi van noort", which
                  is the exact misreporting index.css names as the reason the
                  rule exists. min-w-0 so the truncate below has something to
                  truncate in. */}
              <div data-verbatim className="grid min-w-0 flex-1 text-left text-sm leading-tight">
                <span className="truncate font-medium">{displayName}</span>
                {secondLine && (
                  <span className="truncate text-ui text-muted-foreground">{secondLine}</span>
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
                  email={email}
                  avatar={user?.avatar}
                  color={user?.avatar_color}
                />
                <div data-verbatim className="grid min-w-0 flex-1 text-left text-sm leading-tight">
                  <span className="truncate font-medium">{displayName}</span>
                  {secondLine && (
                    <span className="truncate text-ui text-muted-foreground">{secondLine}</span>
                  )}
                </div>
              </div>
            </DropdownMenuLabel>
            <DropdownMenuSeparator />
            {/* A real anchor rather than a menu item that navigates from its
                onClick: this is a link, so it should be openable in a new tab and
                report its destination in the status bar. Radix keeps the
                menuitem role and the keyboard handling either way. */}
            <DropdownMenuItem asChild>
              <Link to="/account">
                <CircleUserRoundIcon />
                account
              </Link>
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            {/* onSelect rather than onClick, and preventDefault so the menu stays
                open while /logout is in flight. Radix closes on select, which
                unmounted the item mid-request: the disabled state and the
                "signing out…" label below were unreachable, so a slow or hanging
                controlplane looked exactly like a click that did nothing, and a
                second press fired a second request. */}
            <DropdownMenuItem
              disabled={loggingOut}
              aria-busy={loggingOut}
              onSelect={(event) => {
                event.preventDefault()
                void handleLogout()
              }}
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
