import type { Agent, Include, Module, Profile } from '@/lib/api/types'
import { agentsMatching } from '@/lib/selector'
import { layerOrder, winsOver } from '@/features/profiles/layering'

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
    if (parameter.default == null && !(parameter.name in args)) {
      issues.push({ kind: 'missing-arg', detail: `${parameter.name} is required and unset` })
    }
  }

  return issues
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

// The resources a document declares, as the `<kind>.<name>` ids the converge
// report and the dry run already speak in ("file.motd", "package.nginx").
//
// A real HCL parse is the controlplane's job; this reads the block headers, and
// only the ones at column 0. The indentation rule is what keeps a `content`
// heredoc that happens to contain `service "x" {` from being reported as a
// resource this profile declares - a false clash is worse than a missed one,
// because the page would be naming a conflict that does not exist.
//
// The kinds are pkg/config's hclRoot blocks. An unknown kind is skipped rather
// than guessed at, so a block type added server-side shows up as one less note
// on this card rather than as a wrong one.
const RESOURCE_KINDS = new Set([
  'file',
  'package',
  'service',
  'command',
  'user',
  'group',
  'cron',
  'git',
  'archive',
  'sysctl',
  'mount',
  'kernel_module',
  'line_in_file',
  'block_in_file',
  'pkgrepo',
  'systemd_unit',
  'beacon',
])

const BLOCK = /^([a-z_]+)\s+"([^"]+)"\s*\{/

export function declaredResources(document: string): string[] {
  const found = new Set<string>()

  for (const line of (document ?? '').split('\n')) {
    const match = BLOCK.exec(line)
    if (match && RESOURCE_KINDS.has(match[1])) found.add(`${match[1]}.${match[2]}`)
  }

  return [...found].sort()
}

// One profile in the stack applied to the agents this profile matches.
export interface MergeLayer {
  profile: Profile
  // The agents this layer shares with the subject: a layer covering only some of
  // them is not part of one shared stack, and the row says where it applies.
  shared: Agent[]
  // The subject itself, which is in its own stack.
  current: boolean
  // Applied after the subject, so it wins anything they both declare. The stack
  // is drawn in order and an operator still has to be told which end wins.
  after: boolean
  // Equal priorities, ordered by name - the tie-break layering.ts calls "worth
  // saying out loud rather than leaving an operator to guess".
  tie: boolean
  // Resources both documents declare, so one of them is overwritten on every
  // agent the two share. Named, because "who wins" is only actionable once the
  // page says what is being won.
  clashes: string[]
}

// mergeStack is the layer stack for one profile: every profile sharing an agent
// with it, in the order the controlplane applies them (priority ascending, then
// name), annotated with what each one means for the subject.
//
// The values detail page has answered this for keys since it was written
// (clashesFor / winsOver); this is the same answer for a profile's resources.
export function mergeStack(profile: Profile, all: Profile[], agents: Agent[]): MergeLayer[] {
  const mine = agentsMatching(profile.selector, agents)
  const declared = new Set(declaredResources(profile.document ?? ''))

  return all
    .map((other) => ({ other, shared: agentsMatching(other.selector, mine) }))
    .filter(({ other, shared }) => other.id === profile.id || shared.length > 0)
    .sort((a, b) => layerOrder(a.other, b.other))
    .map(({ other, shared }) => ({
      profile: other,
      shared,
      current: other.id === profile.id,
      after: winsOver(other, profile),
      tie: other.id !== profile.id && other.priority === profile.priority,
      clashes:
        other.id === profile.id
          ? []
          : declaredResources(other.document ?? '').filter((resource) => declared.has(resource)),
    }))
}
