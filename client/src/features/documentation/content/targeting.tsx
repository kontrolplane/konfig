import { CodeBlock } from '@/components/CodeBlock'
import { Callout } from '../components/Callout'
import type { Section } from './types'

export const targeting: Section = {
  id: 'targeting',
  title: 'profiles, values & modules',
  body: (
    <>
      <p>
        applying by agent id is a per-machine override. to manage a fleet, target agents by the
        facts they report.
      </p>
      <ul>
        <li>
          <strong>profiles</strong>: a document with a <strong>selector</strong> that matches agents
          by their facts. at converge time the controlplane renders and merges every matching
          profile in priority order, then layers the agent's manual <code>apply</code> on top.
        </li>
        <li>
          <strong>values</strong>: org data targeted by a selector like a profile, but carrying a
          key/value <code>data</code> map instead of resources. merged data is exposed to documents
          as <code>value.&lt;key&gt;</code>, keeping the data a machine renders with separate from
          the config.
        </li>
        <li>
          <strong>modules</strong>: reusable, parameterised documents. a profile <em>includes</em> a
          module with <code>args</code>; it renders with the agent's facts, <code>value</code>, and
          a <code>params.&lt;name&gt;</code> map, expanding before the profile's own document.
        </li>
      </ul>
      <p>
        a selector is a list of <code>requirement</code>s that must all hold (an empty selector
        targets every agent). operators are <code>equals</code>/<code>not_equals</code>,{' '}
        <code>matches</code> (glob), <code>in</code> (with <code>values</code>), and{' '}
        <code>exists</code>:
      </p>
      <CodeBlock
        code={`requirement {
  fact     = "role"
  operator = "equals"
  value    = "web"
}`}
      />
      <Callout>
        profiles, values, modules, the file store, and git sources are all{' '}
        <strong>org-scoped</strong> and available only when authentication is enabled. an agent
        joins an organisation by enrolling with that org's <strong>agent token</strong>, shown on
        the organisation page.
      </Callout>
    </>
  ),
}
