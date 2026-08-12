import type { Include, Module } from '@/lib/api/types'

// What is wrong with one `include` block, checked against the module it names.
// The controlplane renders a module with the args a profile passes plus each
// parameter's default, so an arg that is not a parameter is silently ignored and
// a required parameter with no arg renders empty — both are typos the console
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
// profiles and modules that use it — found by reading the documents already on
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
