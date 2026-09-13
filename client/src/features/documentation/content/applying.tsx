import { CodeBlock } from '@/components/CodeBlock'
import { Callout } from '../components/Callout'
import type { Section } from './types'

export const applying: Section = {
  id: 'applying',
  title: 'applying configuration',
  body: (
    <>
      <p>
        everything an agent converges to is a declarative <strong>hcl</strong> document listing
        resources as docker-bake-style blocks. host-specific values are filled in with hcl's native{' '}
        <code>${'{...}'}</code> interpolation before parsing. apply one to a single agent by id:
      </p>
      <CodeBlock
        code={`package "traefik" {
  ensure = "present"
}

file "traefik_config" {
  path    = "/etc/traefik/traefik.yml"
  content = <<-EOT
    entryPoints:
      web:
        address: ":80"
  EOT
  mode    = "0644"
  require = [package.traefik]
}

service "traefik" {
  ensure = "running"
  watch  = [file.traefik_config]   # restart when the config changes
}`}
      />
      <Callout>
        multiline file content uses an hcl heredoc: <code>&lt;&lt;-EOT ... EOT</code>. the{' '}
        <code>&lt;&lt;-</code> form strips leading indentation, and <code>${'{...}'}</code>{' '}
        interpolation still applies inside it.
      </Callout>
      <p>
        an applied document becomes the agent's <strong>desired state</strong>: persisted, re-issued
        on reconnect, and re-converged every five minutes to repair drift (the cadence is{' '}
        <a href="#deployment">
          <code>DRIFT_INTERVAL</code>
        </a>
        ). every resource is idempotent: the agent reports <code>changed</code> the first time and{' '}
        <code>unchanged</code> after.
      </p>
      <p>
        resources reference each other to order a converge and react to change: with{' '}
        <code>require</code>, <code>watch</code>, and <code>on_changes</code> requisites, covered{' '}
        <a href="#requisites">below</a>.
      </p>
      <Callout>
        preview a converge without writing anything: <strong>test</strong> reports what{' '}
        <em>would</em> change, per resource, for one agent or every matching agent in a profile.
      </Callout>
    </>
  ),
}
