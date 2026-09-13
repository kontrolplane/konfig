import { CodeBlock } from '@/components/CodeBlock'
import { Callout } from '../components/Callout'
import type { Section } from './types'

export const events: Section = {
  id: 'events',
  title: 'events & reactors',
  body: (
    <>
      <p>
        the fleet emits <strong>events</strong>: agent lifecycle changes, job and state-run results,
        and <strong>beacon</strong> firings. a <code>beacon</code> resource watches one local
        condition and emits an event only when it <em>changes</em>: edge-triggered, not on every
        poll:
      </p>
      <CodeBlock
        code={`beacon "root_disk" {
  type        = "disk"     # file · service · disk
  mount_point = "/"
  threshold   = 85         # emit disk_high above 85% used
  interval    = 60         # seconds; default 10
}`}
      />
      <p>
        tail the live stream with <code>konfig events</code>. a <strong>reactor</strong> turns an
        event into an action: declared in <a href="#config-repo">the manifest</a>, it matches events
        by <code>category</code> and <code>event</code> (empty matches any) and fires{' '}
        <code>converge</code> (re-apply the agent), <code>run</code> (a fleet <code>function</code>
        ), or <code>webhook</code> (post the event json) against the agent the event names,
        debounced per agent.
      </p>
      <CodeBlock
        code={`reactor "restart-nginx-when-down" {
  category = "beacon"
  event    = "service_down"
  action   = "run"
  function = "service"
  args     = { name = "nginx", action = "restart" }
}`}
      />
      <h3>consuming the stream yourself</h3>
      <p>
        konfig has no returner plugin system, deliberately: the event bus is something you can point
        a consumer at, so shipping results into elasticsearch, paging on a failed converge, or
        writing your own audit trail is a subscription rather than an in-tree plugin and an agent
        redeploy. every event is published on nats as{' '}
        <code>events.&lt;org&gt;.&lt;category&gt;.&lt;name&gt;</code>, and the subject <em>is</em>{' '}
        the filter:
      </p>
      <CodeBlock
        language="bash"
        code={`events.>                        every event, every organisation
events.<org-uuid>.>             one organisation
events.*.beacon.>               every beacon firing
events.*.state.result           every converge result
events.*.config.sync_failed     the one an on-call channel wants`}
      />
      <p>
        a runnable consumer lives at <code>examples/event-consumer</code>, with the connection
        handling already correct (unlimited reconnects, jittered backoff, manual ack after the work
        rather than before). <code>-durable</code> makes it a jetstream consumer that resumes where
        it stopped:
      </p>
      <CodeBlock
        language="bash"
        code={`go run ./examples/event-consumer \\
  -subject 'events.*.state.result' -durable my-sink`}
      />
      <Callout>
        the stream is <strong>bounded and in memory</strong>: 10,000 messages or 24 hours, whichever
        comes first, and a controlplane restart empties it. a durable consumer resumes where it
        stopped, but one that was down longer than that has missed events. that is the right trade
        for a notification stream and the wrong one for a ledger: if what you are building must not
        miss anything, the <a href="#access">audit log</a> in postgres is the durable record. events
        are also <strong>dropped rather than queued</strong> when a consumer falls behind, because
        backpressure on notifications must never become backpressure on the fleet's ingest.
      </Callout>
    </>
  ),
}
