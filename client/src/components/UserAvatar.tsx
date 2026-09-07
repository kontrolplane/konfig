import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar'
import { readableTextColor } from '@/lib/image'
import { cn } from '@/lib/utils'

// The signed-in person's avatar: their uploaded picture, or their initials on
// the background colour they picked on /account.
//
// It exists because the identical nineteen lines - the same style object, the
// same fallback, the same colour/border conditional - were written four times:
// twice in nav-user.tsx alone (trigger and dropdown label), again on the account
// page, and again in MemberAvatar. Each copy had its own take on the border, and
// one of them concatenated the class string by hand rather than using cn(), so
// the same avatar was subtly four avatars.
//
// The border only appears when a colour is set: a white background against a
// light surface is otherwise an invisible circle, and without the swatch's edge
// an operator cannot tell they picked anything.
export function UserAvatar({
  name,
  email,
  avatar,
  color,
  className,
  fallbackClassName,
}: {
  // The person's full name, if known; initials fall back to the email.
  name?: string
  email?: string
  avatar?: string
  color?: string
  className?: string
  fallbackClassName?: string
}) {
  const initials = (name ? initialsOf(name) : (email ?? '?').slice(0, 2)).slice(0, 2).toUpperCase()

  return (
    <Avatar
      className={cn('size-8 shrink-0 rounded-lg', className)}
      style={color ? { backgroundColor: color } : undefined}
    >
      <AvatarImage src={avatar || undefined} alt="" />
      <AvatarFallback
        className={cn('rounded-lg', color && 'border border-border', fallbackClassName)}
        style={color ? { backgroundColor: color, color: readableTextColor(color) } : undefined}
      >
        {initials}
      </AvatarFallback>
    </Avatar>
  )
}

function initialsOf(name: string): string {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .map((part) => part[0])
    .join('')
}
