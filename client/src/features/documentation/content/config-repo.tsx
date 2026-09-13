import { CodeBlock } from '@/components/CodeBlock'
import { Callout } from '../components/Callout'
import type { Section } from './types'

export const configRepo: Section = {
  id: 'config-repo',
  title: 'the config repo',
  body: (
    <>
      <p>
        profiles, values, modules, and the automation below are declared as code in a git repository
        and synced to an org: konfig's <strong>gitops</strong> model. a repo has two parts: a{' '}
        <code>konfig.hcl</code> <strong>manifest</strong> at the root, and a <code>files/</code>{' '}
        directory of artifacts for the <a href="#file-store">file store</a>.
      </p>
      <CodeBlock
        language="bash"
        code={`config-repo/
  # profiles, values, modules, reactors,
  # orchestrations, schedules, ssh_hosts
  konfig.hcl
  profiles/web.hcl    # a profile's resource document
  modules/nginx.hcl   # a module's resource document
  files/traefik.yml   # an artifact, referenced as konfig://traefik.yml`}
      />
      <p>
        the manifest declares seven block types: <code>profile</code>, <code>value</code>,{' '}
        <code>module</code>, <code>reactor</code>, <code>orchestration</code>, <code>schedule</code>
        , and <code>ssh_host</code>. a <code>profile</code> or <code>module</code> points at its
        resource document by path; that file's body is the hcl converged onto agents.
      </p>
      <CodeBlock
        code={`module "nginx" {
  document = "modules/nginx.hcl"
  parameter "port" { default = "80" }
  parameter "server_name" {}
}

profile "web-servers" {
  document = "profiles/web.hcl"
  priority = 100
  requirement {
    fact     = "role"
    operator = "equals"
    value    = "web"
  }
  include "nginx" {
    args = { port = "443", server_name = "example.com" }
  }
}`}
      />
      <Callout>
        a <code>parameter</code> with a <code>default</code> is optional, and{' '}
        <code>default = ""</code> is a real declaration: optional, and empty unless an include
        passes it. a parameter with no default at all is <strong>required</strong>. nothing fails at
        converge if an include omits one: it renders as an empty string on the host, which is why{' '}
        <code>konfig validate</code> and the profile page both flag it.
      </Callout>
      <Callout>
        <strong>the format is additive-only</strong>. a repository that parses against one konfig
        release parses against every later release before the next major: block types and attributes
        are added, never removed or renamed, and an optional attribute never becomes required. so
        upgrading konfig is not something your config repository has to be migrated for. this is
        enforced rather than intended: the hcl structs are snapshotted and a test fails the build on
        any removal, so it cannot be broken by a tidy-up that looked harmless.
      </Callout>
      <CodeBlock
        language="bash"
        code={`konfig git-source set https://github.com/acme/config.git main
konfig git-source sync     # trigger now, or wait for the poll
konfig git-source          # status: last sha, last sync, errors`}
      />
      <Callout>
        sync is <strong>authoritative</strong>: it upserts what the manifest declares and{' '}
        <strong>prunes</strong> anything it no longer does, so git is the single source of truth,
        and a changed sync re-converges online agents. a repo with no <code>konfig.hcl</code> syncs
        its <code>files/</code> only.
      </Callout>
      <p>
        rather than waiting out the poll, let the forge say when: <code>konfig git-source</code>{' '}
        prints the org's <code>webhook_secret</code>, and a push webhook pointed at{' '}
        <code>&lt;controlplane&gt;/git-source/webhook/&lt;secret&gt;</code> syncs on merge. the
        secret is the whole credential, carried in the path, so the forge needs no account here;
        treat the url as one.
      </p>
      <p>
        two commands check a repo locally, with no controlplane, so they run as ci on config prs.{' '}
        <code>konfig validate -d .</code> parses the manifest and every document, resolves{' '}
        <code>include</code> and <code>konfig://</code> references, and fails on duplicate names,
        bad cron expressions, or dangling references. <code>konfig fmt</code> rewrites the same tree
        to canonical hcl:
      </p>
      <CodeBlock
        language="bash"
        code={`konfig validate -d .
konfig fmt -d . -diff   # show what would change
konfig fmt -d .         # write it

# ci: write nothing, name what needs formatting, exit non-zero
konfig fmt -d . -check`}
      />
    </>
  ),
}
