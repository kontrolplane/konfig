// /access/organisation and /access/users share the members + invitations view.
// The organisation page additionally shows the org's agent enrolment token; the
// users page does not.
import { View as AccessView } from '@/pages/access/users/View'
import { AgentTokenSection } from '@/components/AgentTokenSection'

export function View() {
  return <AccessView extra={<AgentTokenSection />} />
}
