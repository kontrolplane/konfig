import {
  Archive,
  Boxes,
  Clock,
  FileText,
  FolderGit2,
  HardDrive,
  Layers,
  type LucideIcon,
  Puzzle,
  Radar,
  SlidersHorizontal,
  Terminal,
  Users,
} from 'lucide-react'
import type { DesiredState, Requisites } from '@/lib/api/types'
import type { CodeLanguage } from '@/lib/highlight'

// Reading a desired state for display: one section per resource kind, each row a
// resource with the fields worth showing beside its name.
//
// Shared because the same document appears in two places that dress it
// differently: the agent's state tab, which decorates every row with the layer it
// came from and its last converge outcome, and the payload of a dispatched state
// task, which is that same document with no history attached. Keeping the reading
// of it here is what stops the two from drifting into disagreeing about what a
// resource says.

export interface StateRow {
  // "<kind>.<name>": how the agent reports provenance and outcomes for the
  // resource, and a stable key for the row.
  id: string
  name: string
  detail?: string
  badges: string[]
  body?: string
  // Highlights the body with the shared tokeniser, the same one the docs and the
  // config documents use. Omitted for bodies that are a bare url or path, where
  // colouring adds nothing.
  language?: CodeLanguage
}

export interface StateSection {
  icon: LucideIcon
  label: string
  rows: StateRow[]
}

// The fields a section supplies per item; the rest of the row is derived from the
// resource's kind and name.
type RowFields = Omit<StateRow, 'id' | 'name'>

// Only truthy values become chips, so optional fields stay out of the way.
const chips = (...values: (string | undefined)[]) => values.filter((v): v is string => !!v)

// Boot persistence reads as words, not as "enabled: false": the interesting case
// is a service that runs now and will not come back after a reboot, and that has
// to be legible at a glance in a list of chips.
const enabledChip = (enabled: boolean) => (enabled ? 'enabled at boot' : 'not enabled at boot')

// What decides whether a resource acts at all, and what orders it against the
// rest of the run. Read here rather than per section because pkg/types embeds
// Requisites in every resource kind, not only in `command` - expressing "only on
// the host holding the VIP" on a plain file is the whole reason it was lifted out
// of `command` - and a section that chipped its own guards got them for one kind
// and silently dropped them for the other fifteen.
//
// It is the guards that make a converge outcome explicable. The agent reports a
// satisfied guard as `unchanged (only_if)` and never as a skip
// (pkg/types/resource.go is explicit: a satisfied guard is an unchanged no-op,
// and `skipped` is reserved for a resource blocked by a failed requisite). So a
// file that reads "managed" on a host it was never written to is only honest if
// the row also says a guard is on it; without these chips the page shows the
// healthy word with nothing to explain it. The same for the other direction:
// `require` is what turns one failure into a column of resources that never ran,
// and the skip line names the requisite without ever saying this row declared it.
const orderingChips = (item: Partial<Requisites>) =>
  chips(
    item.creates && `creates ${item.creates}`,
    item.unless && 'unless',
    item.only_if && 'only_if',
    item.require?.length ? `requires ${item.require.join(' ')}` : undefined,
    item.watch?.length ? `watches ${item.watch.join(' ')}` : undefined,
    item.on_changes?.length ? `on_changes ${item.on_changes.join(' ')}` : undefined,
    item.on_fail?.length ? `on_fail ${item.on_fail.join(' ')}` : undefined,
  )

// Declares one resource-kind list. `kind` is the prefix the agent reports
// provenance and outcomes under ("file", "cmd", …); naming it once per section is
// what stops a section from pairing one kind's source with another's outcome, and
// keeps the seventeen sections below to their differences.
//
// `items` is optional because this reads both an API response, where every kind
// is an array, and a dispatched task's payload, where a kind with no resources
// arrives as JSON null.
function section<T extends { name: string } & Partial<Requisites>>(
  icon: LucideIcon,
  label: string,
  kind: string,
  items: T[] | undefined,
  fields: (item: T) => RowFields,
): StateSection {
  return {
    icon,
    label,
    rows: (items ?? []).map((item) => {
      const row = fields(item)
      return {
        id: `${kind}.${item.name}`,
        name: item.name,
        ...row,
        // After the kind's own fields, so a row still leads with what it is and
        // ends with what gates it.
        badges: [...row.badges, ...orderingChips(item)],
      }
    }),
  }
}

// Every resource kind the server can return, in the order the console shows them.
export function buildStateSections(state: DesiredState): StateSection[] {
  return [
    section(FileText, 'files', 'file', state.files, (f) => ({
      detail: f.path,
      badges: chips([f.owner, f.group].filter(Boolean).join(':') || undefined, f.mode),
      body: f.content || undefined,
      language: 'conf',
    })),
    section(Boxes, 'packages', 'package', state.packages, (p) => ({
      badges: chips(p.ensure, p.version && `pinned ${p.version}`),
    })),
    // `enabled` is only chipped when the document declared it: derived boot
    // persistence is not a fact about this resource, it is a default.
    section(Layers, 'services', 'service', state.services, (s) => ({
      badges: chips(s.ensure, s.enabled === undefined ? undefined : enabledChip(s.enabled)),
    })),
    // No guard chips here any more: they were this section's alone and are now
    // every section's, in orderingChips above. A `command` is where guards are
    // most often written, which is exactly why having them only here hid them
    // everywhere else.
    section(Terminal, 'commands', 'cmd', state.commands, (c) => ({
      badges: [],
      body: c.run,
      language: 'bash',
    })),
    section(Users, 'users', 'user', state.users, (u) => ({
      badges: chips(u.ensure, u.uid && `uid ${u.uid}`, u.shell),
    })),
    section(Users, 'groups', 'group', state.groups, (g) => ({
      badges: chips(g.ensure, g.gid && `gid ${g.gid}`),
    })),
    section(Clock, 'crons', 'cron', state.crons, (c) => ({
      badges: chips(c.ensure, c.schedule, c.user),
      body: c.command,
      language: 'bash',
    })),
    section(FolderGit2, 'git', 'git', state.gits, (g) => ({
      badges: chips(g.path, g.revision, g.force_reset ? 'force reset' : undefined),
      body: g.repository,
    })),
    section(Archive, 'archives', 'archive', state.archives, (a) => ({
      detail: a.path,
      badges: [],
      body: a.source,
    })),
    // `persist` is the difference between a parameter that survives a reboot and
    // one that quietly does not, which is not something a value alone can say.
    section(SlidersHorizontal, 'sysctls', 'sysctl', state.sysctls, (s) => ({
      badges: chips(s.value, s.persist ? 'persisted' : undefined),
    })),
    section(HardDrive, 'mounts', 'mount', state.mounts, (m) => ({
      // Same reason as sysctl above: whether the entry is in fstab is the
      // difference between a mount that comes back after a reboot and one that
      // does not, and the device and type cannot say which.
      badges: chips(m.ensure, m.device, m.fs_type, m.persist ? 'persisted' : undefined),
    })),
    section(Puzzle, 'kernel modules', 'kernel_module', state.kernel_modules, (k) => ({
      badges: [k.ensure],
    })),
    section(FileText, 'lines in file', 'line_in_file', state.lines, (l) => ({
      detail: l.path,
      // A matched line is rewritten in place; an unmatched one is appended at the
      // anchor. Which of the two happens is the whole behaviour of the resource.
      badges: chips(
        l.ensure,
        l.regexp && `matches ${l.regexp}`,
        l.after && `after ${l.after}`,
        l.before && `before ${l.before}`,
      ),
      body: l.line,
      language: 'conf',
    })),
    section(FileText, 'blocks in file', 'block_in_file', state.blocks, (b) => ({
      detail: b.path,
      badges: chips(b.ensure),
      body: b.block,
      language: 'conf',
    })),
    // The uri is the body rather than a chip: it is the one field long enough to
    // wrap, and it is what an operator checks against the vendor's instructions.
    // gpg_check and enabled are chipped only when they are *off*, since both
    // default to on — a chip on every row saying "verified" would bury the one
    // repository that is not.
    section(Boxes, 'package repositories', 'pkgrepo', state.pkgrepos, (r) => ({
      badges: chips(
        r.ensure,
        r.suites?.join(' '),
        r.components?.join(' '),
        r.architectures?.length ? r.architectures.join(' ') : undefined,
        r.key ? 'key inline' : r.key_url ? 'key fetched' : undefined,
        r.gpg_check === false ? 'unverified' : undefined,
        r.enabled === false ? 'disabled' : undefined,
      ),
      body: r.uri,
    })),
    // The unit file is the body, highlighted as conf: a unit is ini-shaped and is
    // read here the way a file resource's content is.
    section(Layers, 'systemd units', 'systemd_unit', state.systemd_units, (u) => ({
      detail: u.path,
      badges: chips(
        u.ensure,
        u.state,
        u.enabled === undefined ? undefined : enabledChip(u.enabled),
        // Only when turned off: a reload is what makes systemd see a changed unit,
        // so a document that has opted out of it is the case worth surfacing.
        u.daemon_reload === false ? 'no daemon-reload' : undefined,
      ),
      body: u.content || undefined,
      language: 'conf',
    })),
    // Beacons are not converged like the rest: a beacon arms a poll on the host
    // that emits a fleet event when its condition *changes*. They rode the state
    // response with no client field to land in, so the console could not answer
    // "what is watching this host, and is it armed" - the least visible thing in
    // it, and half of what a salt shop says is hardest to leave.
    section(Radar, 'beacons', 'beacon', state.beacons, (b) => ({
      // What it watches: the field that means something differs per type, so the
      // row names the subject rather than printing every empty one.
      detail: b.path ?? b.service ?? b.mount_point,
      badges: chips(
        b.type,
        b.threshold !== undefined ? `above ${b.threshold}%` : undefined,
        // The poll interval decides how fast a reactor can answer, so it is worth
        // a chip; 10s is the agent's default when a document omits it.
        `every ${b.interval ?? 10}s`,
      ),
    })),
  ]
}

// How many resources a state declares, across every kind. The count a payload
// header leads with, so a dispatched state says how big it is before it is read.
export function countStateResources(sections: StateSection[]): number {
  return sections.reduce((total, s) => total + s.rows.length, 0)
}

// Every field a desired-state document carries, marked as a resource kind
// buildStateSections lays out above or as envelope the state tab decorates those
// sections with.
//
// A total map over `keyof DesiredState` rather than a `Set<string>`, and this is
// the one place the choice earns its keystrokes: when the generated types gain a
// resource kind this object stops compiling, and whoever regenerated them is
// told that buildStateSections needs a section for it. A `Set<string>` accepts a
// new key silently, which is the same failure as having no check at all - one
// found later, by an operator, on a machine.
const STATE_FIELDS: Record<keyof DesiredState, 'kind' | 'envelope'> = {
  files: 'kind',
  packages: 'kind',
  services: 'kind',
  commands: 'kind',
  users: 'kind',
  groups: 'kind',
  crons: 'kind',
  gits: 'kind',
  archives: 'kind',
  sysctls: 'kind',
  mounts: 'kind',
  kernel_modules: 'kind',
  lines: 'kind',
  blocks: 'kind',
  pkgrepos: 'kind',
  systemd_units: 'kind',
  beacons: 'kind',
  // Provenance, outcomes and commit metadata: known, so they are never reported
  // as an unreadable resource kind, and not kinds, so they are never counted as
  // resources either.
  sources: 'envelope',
  outcomes: 'envelope',
  converged_at: 'envelope',
  orphans: 'envelope',
  converged_sha: 'envelope',
  source_sha: 'envelope',
}

// A resource kind in a state document that this console has no section for.
export interface UnknownStateKind {
  kind: string
  // How many resources arrived under it, when it arrived as an array. Left
  // undefined for anything else: a newer agent is free to change a field's shape
  // as well as add one, and a count guessed off an object is a number the console
  // made up about a machine.
  count?: number
}

// The kinds in a state document this console cannot read.
//
// Agents upgrade independently of the console, so an agent one release ahead
// converges kinds that were not in `DesiredState` when this bundle was built.
// buildStateSections reads named fields, so such a kind produces no section,
// contributes nothing to countStateResources, and simply vanishes - the page
// reports a smaller desired state than the one the host is being held to. On a
// tab whose whole job is saying what a machine is told to hold, quietly showing
// less is the worst answer available: worse than "this console cannot read
// these", which at least sends the operator to the console's version instead of
// to a config repo that is not what is behind.
//
// Empty and null kinds are left out. A newer agent sending `zfs_datasets: null`
// for a kind this host declares nothing of is not news, and reporting it would
// train operators to ignore the one that matters.
//
// components/PayloadView.tsx holds a second copy of this reading for the
// dispatched-payload pane. It belongs here, beside the reading it is the
// complement of; the duplicate is left standing only because that file is owned
// elsewhere this pass, and should be replaced by this export.
export function unknownStateKinds(state: DesiredState): UnknownStateKind[] {
  // `DesiredState` has no index signature, which is the point of it - so the
  // widening happens once, here, rather than at each read.
  const bag = state as unknown as Record<string, unknown>
  const unknown: UnknownStateKind[] = []
  for (const key of Object.keys(bag)) {
    if (key in STATE_FIELDS) continue
    const value = bag[key]
    if (value === null || value === undefined) continue
    if (Array.isArray(value)) {
      if (value.length === 0) continue
      unknown.push({ kind: key, count: value.length })
      continue
    }
    unknown.push({ kind: key })
  }
  return unknown
}
