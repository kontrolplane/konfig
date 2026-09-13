import { UserAvatar } from '@/components/UserAvatar'

// Avatar for a person in a directory list: the uploaded picture if there is one,
// otherwise neutral initials (no per-user colour - passing no `color` is what
// makes it neutral).
//
// The body used to be a fourth hand-rolled copy of the same avatar: its own
// split/slice for the initials (a near-duplicate of UserAvatar's initialsOf,
// minus the .filter(Boolean), so a double space produced an empty initial) and a
// fallback that restated the bg-muted/text-muted-foreground AvatarFallback
// already sets. UserAvatar's own header comment names this file as one of the
// four copies it was written to absorb; this is that absorption. The wrapper
// survives only to keep the first_name/last_name shape the member and invitation
// rows actually hold.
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
  return (
    <UserAvatar
      name={[firstName, lastName].filter(Boolean).join(' ')}
      email={email}
      avatar={avatar}
      className={className}
      fallbackClassName="text-2xs font-medium"
    />
  )
}
