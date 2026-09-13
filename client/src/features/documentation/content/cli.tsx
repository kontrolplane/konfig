import { CodeBlock } from '@/components/CodeBlock'
import type { Section } from './types'

export const cli: Section = {
  id: 'cli',
  title: 'cli',
  body: (
    <>
      <p>
        <code>konfig</code> is a single static binary that wraps the controlplane api. connection
        settings come from flags, then <code>KONFIG_ENDPOINT</code>/<code>KONFIG_TOKEN</code>, then{' '}
        <code>~/.config/konfig/config.json</code>. add <code>-o json</code> for raw output.
      </p>
      <p>targeted fleet execution selects agents by their facts and fans out over nats:</p>
      <CodeBlock
        language="bash"
        code={`konfig run --fact role=web command 'systemctl reload traefik'
konfig run --fact role=web --fact env=prod package traefik
# in waves, not all at once
konfig run --fact role=web --batch 25% converge`}
      />
      <p>
        the functions are <code>ping</code>, <code>command</code>, <code>package</code>,{' '}
        <code>service</code>, <code>file</code>, <code>converge</code>, and <code>query</code>{' '}
        (read-only: <code>disk</code>, <code>memory</code>, <code>load</code>, <code>uptime</code>,{' '}
        <code>interfaces</code>, <code>packages</code>): the same set a{' '}
        <a href="#events">reactor</a>, a <a href="#orchestrations">schedule</a>, and an
        orchestration step call. <code>--fact key=value</code> is repeatable and ANDs; a glob value
        uses <code>matches</code>, otherwise <code>equals</code>. results stream live, and{' '}
        <code>--batch</code> (a count or a percent) paces the fan-out rather than reaching every
        matching agent at once. push and preview configuration with <code>apply</code> and{' '}
        <code>test</code>:
      </p>
      <CodeBlock
        language="bash"
        code={`# a per-machine override
konfig apply -f traefik.hcl --agent web-01
# resolve and converge a profile
konfig apply --profile "web servers"
# a dry run, per resource: "would change"
konfig test --agent web-01`}
      />
      <p>
        <code>test</code> previews what the controlplane already has. to preview a change that has
        not merged yet, <code>plan</code> takes a git ref instead:
      </p>
      <CodeBlock
        language="bash"
        code={`# what this branch would change, fleet-wide
konfig plan --ref my-branch
# for a pull request comment
konfig plan --ref $GITHUB_SHA -o json
# report without gating the merge
konfig plan --ref main --exit-zero`}
      />
      <p>
        the controlplane clones the ref, renders every agent's would-be state with the same code a
        converge uses, and diffs it against the state each one was last sent. nothing is dispatched
        and no agent is contacted, and the org's stored configuration is untouched: a plan reads. it
        exits <strong>1</strong> when the ref would change something, so a merge can be gated on
        somebody reading it - the opposite of <code>test</code>, whose 1 means the dry run failed. a
        host that has never converged has no baseline to compare against and is reported as such
        rather than counted as a change. the report names resources (
        <code>file.nginx_conf changed</code>) and never their contents, so it is safe to paste into
        a pull request even when the change touches a <a href="#secrets">sealed value</a>; use{' '}
        <code>test</code> when you want the bodies.
      </p>
      <p>
        the rest mirror the controlplane: <code>agents</code>, <code>state &lt;agent&gt;</code>, and{' '}
        <code>jobs</code> inspect the fleet; <code>events</code> tails the live stream;{' '}
        <code>reactors</code>, <code>orchestrations</code> (with <code>run</code> and{' '}
        <code>runs</code>), <code>schedules</code>, and <code>ssh-hosts</code> list{' '}
        <a href="#config-repo">config objects</a> and run workflows; <code>files</code> and{' '}
        <code>git-source</code> manage the store. three commands need no controlplane at all:{' '}
        <code>seal</code> encrypts a <a href="#secrets">secret</a>, and <code>validate</code> and{' '}
        <code>fmt</code> check and format a <a href="#config-repo">config repo</a>.{' '}
        <code>konfig version</code> prints the binary's version, commit, and build date, which is
        what a bug report needs and how a cli/controlplane skew is spotted (the controlplane answers
        the same at <code>/version</code>). run <code>konfig completion bash</code> for shell
        completion.
      </p>
    </>
  ),
}
