import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar'
import { cn } from '@/lib/utils'

// Avatar for a person in a directory list: the uploaded picture if there is one,
// otherwise neutral initials (no per-user colour).
export function MemberAvatar({
  firstName,
  lastName,
  email,
  avatar,
  className,
}: {
  firstName?: string
  lastName?: string
  email: string
  avatar?: string
  className?: string
}) {
  const fullName = [firstName, lastName].filter(Boolean).join(' ')
  const initials = (
    fullName
      ? fullName
          .split(/\s+/)
          .map((p) => p[0])
          .join('')
      : email.slice(0, 2)
  )
    .slice(0, 2)
    .toUpperCase()

  return (
    <Avatar className={cn('size-8 shrink-0 rounded-lg', className)}>
      <AvatarImage src={avatar || undefined} alt="" />
      <AvatarFallback className="rounded-lg bg-muted text-[11px] font-medium text-muted-foreground">
        {initials}
      </AvatarFallback>
    </Avatar>
  )
}
