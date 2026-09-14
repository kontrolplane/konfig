import type { Include, Module, TaskStatus } from '@/lib/api/types'

// What is wrong with one `include` block, checked against the module it names.
// The controlplane renders a module with the args a profile passes plus each
// parameter's default, so an arg that is not a parameter is silently ignored and
// a required parameter with no arg renders empty. Both are typos the console
// can catch by reading what is already on screen.
export interface IncludeIssue {
  kind: 'unknown-module' | 'unknown-arg' | 'missing-arg'
  detail: string
}

export function includeIssues(include: Include, module?: Module): IncludeIssue[] {
  if (!module) {
    return [
      {
        kind: 'unknown-module',
        detail: `no module named ${include.module} in this organisation`,
      },
    ]
  }

  const parameters = module.parameters ?? []
  const names = new Set(parameters.map((parameter) => parameter.name))
  const args = include.args ?? {}
  const issues: IncludeIssue[] = []

  for (const arg of Object.keys(args)) {
    if (!names.has(arg)) {
      issues.push({ kind: 'unknown-arg', detail: `${arg} is not a parameter of ${module.name}` })
    }
  }

  for (const parameter of parameters) {
    // Object.hasOwn rather than `parameter.name in args`, which was wrong for a
    // real parameter name: `'toString' in {}` is true, and so is `valueOf`,
    // `constructor` and `hasOwnProperty`, because `in` walks the prototype
    // chain. So a module declaring a required parameter called any of those was
    // read as already supplied by every include in the repo, and the one
    // warning an operator gets before that parameter renders empty on the host
    // was silently withheld. `features/values/values.ts` fixed the same bug in
    // the same shape on value keys; json parsing makes `__proto__` an own
    // property, so it reaches this loop like any other name.
    if (parameter.default == null && !Object.hasOwn(args, parameter.name)) {
      issues.push({ kind: 'missing-arg', detail: `${parameter.name} is required and unset` })
    }
  }

  return issues
}

// One include argument, reduced to something a row can render without lying.
//
// The bug this exists for: the page rendered `{value}` straight into a `<code>`,
// and an argument an operator *deliberately set to nothing* then appeared as a
// key with blank space beside it - indistinguishable from a key whose value the
// console failed to read, and read by everybody as "unset, so the parameter's
// default applies". The machine gets the empty string. An override that
// disappears because it is falsy is the worst thing this page can do, because
// the whole page exists to say what a host will actually get.
//
// `unknown`, not `string`, for the reason `valueKind` in features/values takes
// `unknown`: `Include.args` is typed `{[key: string]: string}`, and that is a
// promise about the wire rather than a guarantee. A nil Go map already arrives
// as `null` (which is why every reader says `?? {}`), and `Args` is already
// `map[string]interface{}` on jobs, reactors, schedules and orchestration steps
// - so the day includes are widened to match, an operator's `enabled = false`
// arrives here as a json `false`, which React renders as *nothing at all*. The
// same for `null`. `0` renders, `false` does not, and neither of those is a
// distinction anybody chose.
export interface ArgDisplay {
  // What to render. Never the empty string, so a row can never come out blank.
  text: string
  // Whether `text` is the argument itself rather than the console describing it.
  // False for "(empty)" and friends, so a view can set them apart instead of
  // letting a description read as something the operator wrote.
  quoted: boolean
}

export function argDisplay(raw: unknown): ArgDisplay {
  if (raw === null || raw === undefined) return { text: '(no value)', quoted: false }

  if (typeof raw === 'string') {
    if (raw === '') return { text: '(empty)', quoted: false }
    // Whitespace-only is the same bug wearing a disguise: `<code>` collapses
    // runs of spaces and drops a leading one, so `indent = "  "` also rendered
    // as a blank cell. Described rather than quoted, with the length, because
    // the one thing an operator needs to know is that the value is there.
    if (raw.trim() === '')
      return {
        text: `(${raw.length} whitespace character${raw.length === 1 ? '' : 's'})`,
        quoted: false,
      }
    return { text: raw, quoted: true }
  }

  // A boolean or a number is quoted, not described: HCL coerces both into the
  // `map[string]string` the module's params are rendered with, so `false` really
  // is the four characters the host will template in.
  if (typeof raw === 'boolean' || typeof raw === 'number')
    return { text: String(raw), quoted: true }

  // Anything else is not an argument value, and saying so beats `String(raw)`,
  // which renders an object as "[object Object]" - a string that reads as
  // something the operator wrote. JSON.stringify can throw (a cycle, a BigInt);
  // nothing off this API can be cyclic, but this is not the place that knows it,
  // and a throw here is a blank page rather than an honest cell.
  try {
    const json = JSON.stringify(raw)
    return json == null || json === ''
      ? { text: '(not text)', quoted: false }
      : { text: json, quoted: false }
  } catch {
    return { text: '(could not be read)', quoted: false }
  }
}

// Whether a dry-run task is still on its way, as a total map over TaskStatus
// rather than "anything that is not completed or failed".
//
// It was written the other way round, and that is the same totality bug
// `features/agents/dryrun.ts` documents at length, pointed at this component's
// polling instead of its counting: a status this build has never heard of read
// as "still running", so the dialog re-asked the controlplane every second
// forever on a run that had already finished. A Record keyed on TaskStatus means
// a status added to pkg/types breaks the build here instead.
//
// The index is `string` because the value being tested came off the wire: an
// unknown status lands on `undefined`, which is not `true`, so the poll stops
// and the report is read - the same choice dryrun.ts's IN_FLIGHT set makes.
const IN_FLIGHT: Record<TaskStatus, boolean> = {
  pending: true,
  running: true,
  completed: false,
  failed: false,
}

export const taskInFlight = (status: string) => IN_FLIGHT[status as TaskStatus] === true

// Which of the five readings a fleet dry run is showing, decided in one place
// because the order of the branches is the whole correctness story.
//
// `failed` used to come *after* the agent count, and a failed `POST /test`
// answers with no agents - so a dry run the controlplane refused rendered "no
// online agent matches this profile, so there is nothing to preview", which is
// a claim about the fleet made on the strength of a request that never landed.
// The operator's toast said otherwise and the dialog stayed on screen
// contradicting it.
export type DryRunPhase = 'starting' | 'failed' | 'nothing-matches' | 'running' | 'results'

export function dryRunPhase(run: {
  // The POST that fans the run out is in flight.
  starting: boolean
  // ...and it rejected.
  failed: boolean
  // Agents the controlplane dispatched to.
  agents: number
  // ...of which this many have answered.
  returned: number
}): DryRunPhase {
  if (run.starting) return 'starting'
  if (run.failed) return 'failed'
  if (run.agents === 0) return 'nothing-matches'
  if (run.returned === 0) return 'running'
  return 'results'
}

// Where an artifact is referenced from. A `file` resource pulls an artifact with
// `source = "konfig://<name>"`, so the documents that mention it are exactly the
// profiles and modules that use it, found by reading the documents already on
// hand rather than parsing HCL.
export interface ArtifactUse {
  kind: 'profile' | 'module'
  id: string
  name: string
}

export function artifactUses(
  artifact: string,
  profiles: { id: string; name: string; document: string }[],
  modules: { id: string; name: string; document: string }[],
): ArtifactUse[] {
  const reference = `konfig://${artifact}`
  // A longer artifact name must not count as a use of a shorter one it starts
  // with, so the next character has to end the reference.
  const mentions = (document: string) => {
    let from = 0
    for (;;) {
      const at = (document ?? '').indexOf(reference, from)
      if (at === -1) return false
      const next = document[at + reference.length]
      if (next === undefined || !/[\w.-]/.test(next)) return true
      from = at + reference.length
    }
  }

  return [
    ...profiles
      .filter((p) => mentions(p.document))
      .map((p) => ({ kind: 'profile' as const, id: p.id, name: p.name })),
    ...modules
      .filter((m) => mentions(m.document))
      .map((m) => ({ kind: 'module' as const, id: m.id, name: m.name })),
  ]
}
