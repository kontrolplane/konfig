// /access/organisation and /access/users share the members + invitations view.
// The organisation page additionally shows the org's agent enrolment token; the
// users page does not.
//
// The two routes pass their own title and description, because with the same
// heading-less lead paragraph on both, only the breadcrumb said which of them
// you had landed on.
import { View as AccessView } from '@/features/access/views/users/View'
import { AgentTokenSection } from '@/features/access/components/AgentTokenSection'

export function View() {
  return (
    <AccessView
      title="organisation"
      description="your organisation's members, invitations and agent enrolment token."
      extra={<AgentTokenSection />}
    />
  )
}
