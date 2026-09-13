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
  // The resources this one is ordered against, spelled out. The badges carry
  // counts; this carries what they count, so a `skipped` verdict has something
  // to point at.
  requisites?: string[]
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

// The ordering graph, as chips.
//
// Every resource kind extends Requisites, and this read only `creates`/`unless`/
// `only_if`, and only for commands - so the require/watch/on_changes/on_fail
// edges that make a desired state a program rather than a list were not rendered
// anywhere in the console. That mattered most for the one outcome that has no
// explanation without them: a resource is badged `skipped` precisely *because* a
// requisite failed, and an operator looking at that badge had nowhere to look.
//
// Counted rather than listed, because a resource can require a dozen others and
// twelve ids inline would bury the resource's own name; the ids themselves ride
// along in the row's hint.
const requisiteChips = (r: Requisites): string[] =>
  chips(
    r.require?.length ? `requires ${r.require.length}` : undefined,
    r.watch?.length ? `watches ${r.watch.length}` : undefined,
    r.on_changes?.length ? `on_changes ${r.on_changes.length}` : undefined,
    r.on_fail?.length ? `on_fail ${r.on_fail.length}` : undefined,
  )

// The ids behind those counts, for the row's tooltip. Undefined when the
// resource has no requisites at all, so a row with nothing to say carries no
// hint rather than an empty one.
const requisiteIds = (r: Requisites): string[] | undefined => {
  const ids = [
    ...(r.require ?? []).map((id) => `requires ${id}`),
    ...(r.watch ?? []).map((id) => `watches ${id}`),
    ...(r.on_changes ?? []).map((id) => `on changes of ${id}`),
    ...(r.on_fail ?? []).map((id) => `on failure of ${id}`),
  ]
  return ids.length > 0 ? ids : undefined
}

// Boot persistence reads as words, not as "enabled: false": the interesting case
// is a service that runs now and will not come back after a reboot, and that has
// to be legible at a glance in a list of chips.
const enabledChip = (enabled: boolean) => (enabled ? 'enabled at boot' : 'not enabled at boot')

// Declares one resource-kind list. `kind` is the prefix the agent reports
// provenance and outcomes under ("file", "cmd", …); naming it once per section is
// what stops a section from pairing one kind's source with another's outcome, and
// keeps the fourteen sections below to their differences.
//
// `items` is optional because this reads both an API response, where every kind
// is an array, and a dispatched task's payload, where a kind with no resources
// arrives as JSON null.
function section<T extends { name: string }>(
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
      // Requisites are common to every kind, so they are appended here once
      // rather than in fourteen `fields` functions - which is also what keeps
      // them from being remembered for some kinds and forgotten for others.
      // After the kind's own chips: what a resource *is* reads before what it
      // waits on.
      return {
        id: `${kind}.${item.name}`,
        name: item.name,
        ...row,
        badges: [...row.badges, ...requisiteChips(item as T & Requisites)],
        requisites: requisiteIds(item as T & Requisites),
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
    section(Terminal, 'commands', 'cmd', state.commands, (c) => ({
      badges: chips(
        c.creates && `creates ${c.creates}`,
        c.unless && 'unless',
        c.only_if && 'only_if',
      ),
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
