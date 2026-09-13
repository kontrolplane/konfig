import { CodeBlock } from '@/components/CodeBlock'
import { Callout } from '../components/Callout'
import type { Section } from './types'

export const templating: Section = {
  id: 'templating',
  title: 'facts & templating',
  body: (
    <>
      <p>
        every agent reports a set of facts about its host automatically: <code>hostname</code>,{' '}
        <code>fqdn</code>, <code>os</code>, <code>arch</code>, <code>cpus</code>,{' '}
        <code>memory</code>, <code>ip</code> and <code>ips</code> (every non-loopback address, comma
        separated), <code>distro</code>, <code>distro_version</code>, <code>kernel</code>,{' '}
        <code>virtual</code> (the hypervisor or container runtime, or <code>physical</code>),{' '}
        <code>package_manager</code>, and <code>init</code>. on a cloud instance it also reports{' '}
        <code>cloud</code>, <code>instance_id</code>, <code>instance_type</code>,{' '}
        <code>region</code> and <code>availability_zone</code> - the provider is identified from
        local dmi first, so a host that is not in a cloud makes no network request to find that out.
      </p>
      <h3>patch facts</h3>
      <p>
        an agent that was asked for it also reports its patch posture: <code>pending_updates</code>,{' '}
        <code>security_updates</code> and <code>reboot_required</code>, read from the package
        metadata the host already has - konfig never refreshes an index to answer a fact. a host
        whose package manager cannot classify a security update omits that fact rather than
        reporting zero, because "none" and "nobody could tell" are different answers and only one
        means the host is clean.
      </p>
      <p>
        the three facts are their own opt-in, per host: set{' '}
        <code>KONFIG_PATCH_FACTS_ENABLED=true</code> on the agent, since they are the one fact
        collection that forks a package manager and a fleet that never asks the patch question
        should not pay for it. with it on they target like any other fact -{' '}
        <code>konfig run converge --fact security_updates!=0</code> - whether or not the
        controlplane has the advisory half turned on.
      </p>
      <p>
        the console's <strong>patch</strong> page reads all three, beside the installed-package
        inventory a <code>query packages</code> collects and whatever advisory data says about it.
        that page, the per-host <strong>packages</strong> tab and{' '}
        <code>konfig vulnerabilities</code> are one feature, and the whole of it is off unless the
        controlplane sets <code>KONFIG_ADVISORIES_ENABLED=true</code>: opting in is the same
        decision as agreeing to the lookup, since asking sends the fleet's package names and
        versions to the advisory service. konfig reports exposure from what hosts said they hold; it
        relays advisory data and is not a scanner.
      </p>
      <p>
        operators add custom facts - <code>role</code>, <code>env</code>, <code>datacenter</code> -
        through the <code>AGENT_FACTS</code> environment variable, an <code>/etc/konfig/facts</code>{' '}
        file, or an executable in <code>/etc/konfig/facts.d/</code> that prints{' '}
        <code>key=value</code> lines. that is how a host reports something konfig has no way to
        know, like a rack position or a licence tier. built-in facts always win, so they cannot be
        spoofed.
      </p>
      <Callout>
        the probed facts are cached for five minutes, so a heartbeat every ten seconds does not
        re-fork <code>uname</code> and re-walk <code>PATH</code> six times a minute. custom facts
        are re-read every time, because they are the channel through which a fact is meant to change
        while the agent runs. <code>KONFIG_FACTS_TTL</code> changes the interval on a host where
        something genuinely moves faster.
      </Callout>
      <p>
        facts are both the targeting input and the interpolation context. every agent exposes{' '}
        <code>hostname</code>, <code>os</code>, <code>arch</code>, <code>agent_id</code>, and{' '}
        <code>name</code> as hcl variables, alongside matched <a href="#targeting">value</a> data as{' '}
        <code>value.&lt;key&gt;</code>. reference them inline with <code>${'{...}'}</code> and they
        are resolved before the document is parsed:
      </p>
      <CodeBlock
        code={`file "motd" {
  path    = "/etc/motd"
  content = "konfig: \${hostname} (\${os}/\${arch}) env \${value.env}\\n"
}`}
      />
      <Callout>
        referencing a name that is not set - an unknown fact or an absent <code>value</code> key -
        is an error, so a document never silently converges with a blank where a real value was
        meant to go.
      </Callout>
      <p>
        because <code>${'{...}'}</code> is hcl interpolation, a <strong>literal</strong>{' '}
        <code>${'{'}</code> in file content, such as a shell <code>${'{VAR}'}</code> or a systemd{' '}
        <code>${'{X}'}</code>, must be escaped as <code>$${'{'}</code>:
      </p>
      <CodeBlock
        code={`file "env" {
  path    = "/etc/profile.d/app.sh"
  # a literal \${...}, not interpolated
  content = "export CACHE=$\${XDG_CACHE_HOME}/app"
}`}
      />
    </>
  ),
}
