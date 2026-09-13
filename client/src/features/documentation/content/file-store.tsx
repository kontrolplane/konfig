import { CodeBlock } from '@/components/CodeBlock'
import type { Section } from './types'

export const fileStore: Section = {
  id: 'file-store',
  title: 'file store',
  body: (
    <>
      <p>
        instead of pasting a file's body into a <code>file</code> resource, put it in the org{' '}
        <strong>file store</strong> - uploaded directly, or synced from a{' '}
        <a href="#config-repo">config repo</a>'s <code>files/</code> directory - and reference it by
        name with <code>source = "konfig://&lt;name&gt;"</code>:
      </p>
      <CodeBlock
        code={`file "traefik_config" {
  path   = "/etc/traefik/traefik.yml"
  source = "konfig://traefik.yml"       # content comes from the store
}`}
      />
      <p>
        a source is dispatched to the agent as a content <strong>hash</strong>, not the bytes. the
        agent fetches the content over its existing nats connection, verifies the sha256, and caches
        it: an unchanged converge transfers nothing.
      </p>
      <p>
        sourced files are served <strong>verbatim</strong> by default. add{' '}
        <code>render = true</code> to template the content first: the controlplane renders it as a
        go template with the agent's facts and <code>value</code>, then inlines the result. tags
        look like <code>{'{{ .hostname }}'}</code>, so they never clash with a literal shell{' '}
        <code>${'{VAR}'}</code> in the file, and an unknown name is an error, never a blank:
      </p>
      <CodeBlock
        code={`file "motd" {
  path   = "/etc/motd"
  source = "konfig://motd.tmpl"
  render = true                    # template before writing
}

# files/motd.tmpl
welcome to {{ .hostname }} ({{ .os }}/{{ .arch }}), env {{ .value.env }}`}
      />
    </>
  ),
}
