import { CodeBlock } from '@/components/CodeBlock'
import type { Section } from './types'

export const requisites: Section = {
  id: 'requisites',
  title: 'requisites & ordering',
  body: (
    <>
      <p>
        resources reference each other by id (<code>&lt;type&gt;.&lt;name&gt;</code>) to order a
        converge and react to change. a converge runs as a single ordered state run, topologically
        sorted so a referenced resource is applied first.
      </p>
      <ul>
        <li>
          <strong>require</strong>: run this resource after the named ones, and skip it if any of
          them failed.
        </li>
        <li>
          <strong>watch</strong>: order like <code>require</code>, and additionally refresh a
          service (restart it) when a watched resource changed.
        </li>
        <li>
          <strong>on_changes</strong>: run this resource only when a named resource changed.
        </li>
      </ul>
      <CodeBlock
        code={`package "traefik" { ensure = "present" }

file "traefik_config" {
  path    = "/etc/traefik/traefik.yml"
  content = <<-EOT
    log:
      level: INFO
  EOT
  # write the config after the package is present
  require = [package.traefik]
}

service "traefik" {
  ensure = "running"
  # restart traefik when its config changed
  watch  = [file.traefik_config]
}`}
      />
      <p>
        a requisite names the resource it depends on, as above. quoting the id (
        <code>require = ["package.traefik"]</code>) means the same thing, but a reference is checked
        as the document is parsed, so a typo fails there instead of at converge. a name that is not
        a bare identifier (a <code>mount</code> is labelled by its mount point) is reached with{' '}
        <code>mount["/srv/backups"]</code>.
      </p>
      <p>
        the converge report names each resource's outcome, for example{' '}
        <code>file.traefik_config: changed</code> and{' '}
        <code>service.traefik: restarted (watch)</code>.
      </p>
    </>
  ),
}
