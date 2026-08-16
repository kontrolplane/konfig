import { useNavigate } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { CircleUserRoundIcon, EllipsisVerticalIcon, LogOutIcon } from 'lucide-react'

import { useAuth } from '@/lib/auth'
import { userQuery } from '@/features/account/queries'
import { readableTextColor } from '@/lib/image'
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar'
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

export function NavUser() {
  const { isMobile } = useSidebar()
  const { account, logout } = useAuth()
  const navigate = useNavigate()
  // Name comes from the JWT (account); the /user query is only for the avatar,
  // which is too large to carry in the cookie.
  const { data: user } = useQuery({ ...userQuery(), enabled: !!account })

  if (!account) return null

  const fullName = [account.first_name, account.last_name].filter(Boolean).join(' ')
  const displayName = fullName || account.email
  const initials = (
    fullName
      ? fullName
          .split(/\s+/)
          .map((p) => p[0])
          .join('')
      : account.email.slice(0, 2)
  )
    .slice(0, 2)
    .toUpperCase()

  async function handleLogout() {
    await logout()
    navigate({ to: '/login' })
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
              <Avatar
                className="h-8 w-8 rounded-lg"
                style={user?.avatar_color ? { backgroundColor: user.avatar_color } : undefined}
              >
                <AvatarImage src={user?.avatar || undefined} alt="" />
                <AvatarFallback
                  className={`rounded-lg${user?.avatar_color ? ' border border-border' : ''}`}
                  style={
                    user?.avatar_color
                      ? {
                          backgroundColor: user.avatar_color,
                          color: readableTextColor(user.avatar_color),
                        }
                      : undefined
                  }
                >
                  {initials}
                </AvatarFallback>
              </Avatar>
              <div className="grid flex-1 text-left text-sm leading-tight">
                <span className="truncate font-medium">{displayName}</span>
                {fullName && (
                  <span className="truncate text-xs text-muted-foreground">{account.email}</span>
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
                <Avatar
                  className="h-8 w-8 rounded-lg"
                  style={user?.avatar_color ? { backgroundColor: user.avatar_color } : undefined}
                >
                  <AvatarImage src={user?.avatar || undefined} alt="" />
                  <AvatarFallback
                    className={`rounded-lg${user?.avatar_color ? ' border border-border' : ''}`}
                    style={
                      user?.avatar_color
                        ? {
                            backgroundColor: user.avatar_color,
                            color: readableTextColor(user.avatar_color),
                          }
                        : undefined
                    }
                  >
                    {initials}
                  </AvatarFallback>
                </Avatar>
                <div className="grid flex-1 text-left text-sm leading-tight">
                  <span className="truncate font-medium">{displayName}</span>
                  {fullName && (
                    <span className="truncate text-xs text-muted-foreground">{account.email}</span>
                  )}
                </div>
              </div>
            </DropdownMenuLabel>
            <DropdownMenuSeparator />
            <DropdownMenuItem onClick={() => navigate({ to: '/account' })}>
              <CircleUserRoundIcon />
              account
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem onClick={handleLogout}>
              <LogOutIcon />
              log out
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </SidebarMenuItem>
    </SidebarMenu>
  )
}
