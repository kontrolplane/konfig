import { Callout } from '../components/Callout'
import { StatusRow } from '../components/StatusRow'
import type { Section } from './types'

export const statuses: Section = {
  id: 'statuses',
  title: 'agent status',
  body: (
    <>
      <p>each agent reports one status, surfaced on the agents list and detail pages:</p>
      <dl className="space-y-2.5">
        <StatusRow status="online">connected to the controlplane and converging.</StatusRow>
        <StatusRow status="unreachable">enrolled but not currently answering over nats.</StatusRow>
        <StatusRow status="offline">
          not connected; desired state is re-issued on reconnect.
        </StatusRow>
      </dl>
      {/* A note, not a security callout: it was marked `security` when that
          variant was a hairline rule nobody could see, and it says nothing about
          safety. Now that the variant carries a "security" heading, the label
          would be wrong out loud. */}
      <Callout>
        desired state is persisted server-side, so an agent that drops offline re-converges to the
        same state as soon as it reconnects: no re-apply needed.
      </Callout>
    </>
  ),
}
