import { UserAvatar } from '@/components/UserAvatar'

// Avatar for a person in a directory list: the uploaded picture if there is one,
// otherwise neutral initials.
//
// It delegates to UserAvatar rather than deriving initials itself, which is the
// duplication UserAvatar's own comment names ("again in MemberAvatar"). The
// copy here was not merely a copy, it was a worse one: `p[0]` and
// `email.slice(0, 2)` cut UTF-16 units rather than code points, so a display
// name starting outside the BMP rendered half a character in the one place on
// the page that identifies a person, and a name of only whitespace produced an
// empty circle. UserAvatar fixed all three and is tested for them.
//
// No colour is passed because there is none to pass: `types.TeamMember` carries
// `avatar` but no `avatar_color`, so the member list cannot show the swatch an
// operator picked on /account. That is a gap in the endpoint, not a design
// choice here.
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
      fallbackClassName="bg-muted text-2xs font-medium text-muted-foreground"
    />
  )
}
