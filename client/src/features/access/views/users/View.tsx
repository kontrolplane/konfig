import { type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import { isManager } from '@/lib/api/types'
import { userQuery } from '@/features/account/queries'
import { PageHeader } from '@/components/PageHeader'
import { InviteSection } from '@/features/access/components/InviteSection'
import { MembersSection } from '@/features/access/components/MembersSection'
import { InvitationsSection } from '@/features/access/components/InvitationsSection'

// /access/users and /access/organisation both render this view; only the extra
// token card differs. They used to be indistinguishable on screen - same lead
// paragraph, no heading, and the breadcrumb as the sole clue to which of the two
// you were on - so each route now names itself.
//
// The three cards were 450 lines in this file: the invite form, the member
// table and the invitation table, each with its own query, its own mutations
// and its own hand-written state branches. They are three sections of one page
// but not one component, and keeping them here is what let the members list
// ship with no empty state and the invitations list ship with no state at all.
// Each now owns its reads and its writes, and this file is the page's outline.
export function View({
  extra,
  title = 'users',
  description = 'people in your organisation and their access.',
}: {
  extra?: ReactNode
  title?: string
  description?: string
} = {}) {
  const { data: me } = useQuery(userQuery())

  return (
    <div className="space-y-6">
      <PageHeader title={title} description={description} />

      {/* Creating an invitation is manager-only at the controlplane
          (handlers.CreateInvitation), so a member is not offered a form whose
          submit can only ever be refused. */}
      {isManager(me?.role) && <InviteSection />}

      <MembersSection />
      <InvitationsSection />

      {extra}
    </div>
  )
}
