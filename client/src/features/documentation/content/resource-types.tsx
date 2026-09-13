import { CodeBlock } from '@/components/CodeBlock'
import { Callout } from '../components/Callout'
import type { Section } from './types'

export const resourceTypes: Section = {
  id: 'resource-types',
  title: 'resource types',
  body: (
    <>
      <p>
        each resource is labelled by name and converged idempotently; <code>ensure</code> selects
        the target state where applicable. the core types are:
      </p>
      <ul>
        <li>
          <strong>file</strong>: manage a file, directory, symlink, or absence. inline{' '}
          <code>content</code>, or pull from the <a href="#file-store">file store</a> with{' '}
          <code>source</code>.
        </li>
        <li>
          <strong>package</strong>: present or absent via the host's package manager
          (apk/apt/dnf/yum, auto-detected), optionally pinned to a <code>version</code> so an
          out-of-band upgrade is drift.
        </li>
        <li>
          <strong>service</strong>: running or stopped via the host's init system
          (systemd/openrc/sysv), plus <code>enabled</code> for boot persistence, converged
          separately so a hand-disabled unit is drift rather than silence.
        </li>
        <li>
          <strong>command</strong>: the escape hatch: run a command, made idempotent with a{' '}
          <code>creates</code>, <code>unless</code>, or <code>only_if</code> guard.
        </li>
        <li>
          <strong>user / group</strong>: accounts, ownership, and authorised keys.
        </li>
        <li>
          <strong>cron</strong>: a managed crontab entry keyed by name.
        </li>
        <li>
          <strong>git / archive</strong>: clone a repo at a revision, or fetch, checksum, and
          extract a tarball.
        </li>
        <li>
          <strong>sysctl / mount / kernel_module</strong>: kernel and mount state.{' '}
          <code>persist = true</code> on a <code>sysctl</code> or a <code>mount</code> converges the
          drop-in under <code>/etc/sysctl.d</code> or the <code>/etc/fstab</code> entry alongside
          the running value, so a reboot does not undo it. without it the resource manages the
          running system only.
        </li>
        <li>
          <strong>line_in_file / block_in_file</strong>: manage a single line or a marked block
          inside an existing file, in place.
        </li>
        <li>
          <strong>pkgrepo</strong>: a third-party package repository, with its signing key. one
          declaration renders as a <code>deb822</code> stanza on apt hosts, a <code>.repo</code>{' '}
          section on rpm hosts, and a line in <code>/etc/apk/repositories</code> on alpine, so a
          repository is declared once rather than per distribution. the key belongs inline in the
          document, where it is reviewed in the pull request that adds the repository.
        </li>
        <li>
          <strong>systemd_unit</strong>: a unit file, the <code>daemon-reload</code> that makes
          systemd see a change to it, and the enablement and run state that follow. a name with no
          suffix is a <code>.service</code>; timers are units like any other, so{' '}
          <code>systemd_unit "backup.timer"</code> is how a timer is declared.
        </li>
        <li>
          <strong>beacon</strong>: watch a local condition and emit a fleet{' '}
          <a href="#events">event</a> when it changes.
        </li>
      </ul>
      <Callout>
        <strong>naming</strong>: a name konfig owns uses underscores:{' '}
        <code>file "traefik_config"</code>, <code>command "bootstrap_app"</code>. a name the{' '}
        <em>host</em> owns keeps the host's own spelling, because it has to match what the system
        calls it: a <code>package</code>, <code>service</code>, <code>user</code>,{' '}
        <code>group</code>, <code>kernel_module</code>, <code>sysctl</code>, <code>mount</code>,{' '}
        <code>pkgrepo</code> or <code>systemd_unit</code> label is <code>ca-certificates</code>,{' '}
        <code>systemd-resolved</code> or <code>my-app.service</code> if that is what the host calls
        it. <code>konfig validate</code> warns on a dashed konfig-owned name and says nothing about
        the rest.
      </Callout>
      <p>a few examples across the catalogue:</p>
      <CodeBlock
        code={`file "app_dir" {
  path   = "/opt/app"
  ensure = "directory"
  mode   = "0755"
}

user "deploy" {
  ensure          = "present"
  shell           = "/bin/bash"
  authorized_keys = ["ssh-ed25519 AAAA... deploy@konfig"]
}

git "app" {
  repository = "https://github.com/acme/app.git"
  path       = "/opt/app/src"
  revision   = "v1.4.0"   # branch, tag, or sha
}`}
      />
      <CodeBlock
        code={`command "bootstrap" {
  run     = "/opt/bootstrap.sh"
  creates = "/opt/.bootstrapped"
}

cron "backup" {
  ensure   = "present"
  command  = "/usr/local/bin/backup.sh"
  schedule = "0 3 * * *"
  user     = "root"
}`}
      />
    </>
  ),
}
