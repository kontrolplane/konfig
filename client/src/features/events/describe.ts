import type { FleetEvent } from '@/lib/api/types'
import { outcomeVariant } from '@/components/status-variant'

// Reading one fleet event as a sentence, and as an outcome.
//
// Extracted from views/View.tsx so it can be tested directly rather than
// through a rendered table: what a new event type renders as is the kind of
// thing that has to be pinned per category.name, and asserting twenty of those
// against a markup string is twenty renders of a page.

// The cell this string lands in, and the tooltip that reveals it, both hold the
// whole of it - and an event's data carries a whole command's stdout, which
// `konfig run` over a big host measures in megabytes. Cut at a length a table
// row can actually show. The rejected alternative was to leave it uncut and let
// `truncate` handle it: css truncation hides the text but the node is still in
// the document, twice per row and two hundred rows deep, and the layout cost of
// it is paid on every resize. The dialog beside it holds the payload uncut,
// which is where an operator goes for the rest.
const DETAIL_CHARS = 240

// One formatter for the "(N more)" count. Number#toLocaleString builds an
// Intl.NumberFormat on every call, and this runs once per clipped row; the
// default locale is what toLocaleString() with no arguments would have used.
const COUNT = new Intl.NumberFormat()

function clip(value: string): string {
  if (value.length <= DETAIL_CHARS) return value
  // Said rather than left as a silent cut: a sentence that simply stops is
  // indistinguishable from one the controlplane truncated.
  return `${value.slice(0, DETAIL_CHARS)}… (${COUNT.format(value.length - DETAIL_CHARS)} more)`
}

// A payload value as text.
//
// Objects and arrays go through JSON rather than String(): `String({})` is
// "[object Object]", which is the console reporting its own implementation
// instead of what the controlplane sent. The serialisation is guarded because
// this value is not ours - a cycle or a bigint throws, and a throw here is a
// blank page where the feed was.
export function text(value: unknown): string {
  if (value === undefined || value === null) return ''
  if (typeof value === 'object') {
    try {
      return JSON.stringify(value) ?? ''
    } catch {
      return ''
    }
  }
  return String(value)
}

// The one line of a report worth putting in a table cell. A converge report
// carries "summary: N changed, M failed, K unchanged"; prefer that wherever it
// sits, since a partial converge can open with a note line instead. Anything
// else (a command's output, an error) shows its first line.
//
// Walked line by line with indexOf rather than split into an array: the body
// is a command's whole stdout, which `konfig run` over a big host measures in
// megabytes, and splitting it allocated a string per line of it (and lowercased
// every one) to keep a single line. The summary usually opens the report, so
// the walk usually stops on its first line.
const SUMMARY_PREFIX = /^summary:\s*/i

export function reportLine(body: string): string {
  let first: string | undefined
  let start = 0
  while (start <= body.length) {
    const end = body.indexOf('\n', start)
    const line = body.slice(start, end === -1 ? body.length : end)
    if (line.trim() !== '') {
      if (line.slice(0, 8).toLowerCase() === 'summary:') return line.replace(SUMMARY_PREFIX, '')
      first ??= line
    }
    if (end === -1) break
    start = end + 1
  }
  return first ?? ''
}

// What an event this page has no sentence for says: its payload, and failing
// that the fact that it carried none.
//
// This is the branch that is not allowed to answer '', and the reason is that
// agents and the controlplane upgrade independently of this console. A new
// category.name pair from either side lands here, and an empty detail cell is
// an event the operator cannot see: the row is there, the column that says what
// happened is blank, and nothing on the page suggests the console simply did
// not recognise it. Keys alone are the last resort rather than the first,
// because "path, mode, owner" says less than "path=/etc/hosts".
function payload(event: FleetEvent): string {
  const data = event.data ?? {}
  const entries = Object.entries(data)
  const parts = entries
    .filter(([, value]) => text(value) !== '')
    .slice(0, 4)
    .map(([key, value]) => `${key}=${text(value)}`)
  if (parts.length > 0) return parts.join('  ')
  if (entries.length > 0) return entries.map(([key]) => key).join(', ')
  return 'no payload'
}

// The sentence for a category.name this page knows, or '' when the payload did
// not carry what the sentence needs.
//
// Every case that interpolates a field guards on it. Without that the known
// cases had their own version of the empty-cell bug: a beacon whose `service`
// the agent stopped sending read as " stopped", and a schedule that fired read
// as " () triggered " - sentences made entirely of our own punctuation, which
// look like a rendering fault rather than like a payload this console could not
// read. Answering '' hands those to `payload` above instead.
function sentence(event: FleetEvent): string {
  const data = event.data ?? {}
  const body = text(data.error) || text(data.result)

  switch (`${event.category}.${event.name}`) {
    case 'agent.registered': {
      const facts = (data.facts ?? {}) as Record<string, string>
      const shown = ['role', 'environment', 'os', 'arch']
        .filter((key) => facts[key])
        .map((key) => `${key}=${facts[key]}`)
      return shown.length > 0 ? shown.join('  ') : 'registered with the controlplane'
    }
    case 'agent.online':
      return 'resumed heartbeating'
    case 'agent.offline':
      return 'missed heartbeats past the liveness cutoff'
    case 'agent.deregistered':
      return 'removed from the fleet'
    case 'state.result':
      return body ? reportLine(body) : 'converged'
    case 'job.returned':
      return body ? reportLine(body) : text(data.status)
    case 'beacon.agent_booted':
      return 'agent process started'
    case 'beacon.file_changed':
      return text(data.path)
    case 'beacon.service_down': {
      const service = text(data.service)
      return service ? `${service} stopped` : ''
    }
    case 'beacon.service_up': {
      const service = text(data.service)
      return service ? `${service} recovered` : ''
    }
    case 'beacon.disk_high': {
      const mount = text(data.mount_point)
      const used = text(data.used_percent)
      // Both halves or neither: "/ at %" is a reading of nothing, and a disk
      // beacon with no percentage is exactly the event an operator must not be
      // shown a confident sentence about.
      if (!mount || !used) return ''
      return `${mount} at ${used}% (threshold ${text(data.threshold)}%)`
    }

    // The controlplane's own events. These carry no agent, so the detail column is
    // the only place they say anything: without a case here they fall to the
    // key=value default, which reads as noise next to a converge report.
    case 'config.synced': {
      const counts = (data.counts ?? {}) as Record<string, Record<string, number>>
      const parts = Object.entries(counts)
        .map(([kind, tally]) => {
          const moved = Object.entries(tally)
            .filter(([, n]) => n > 0)
            .map(([verb, n]) => `${n} ${verb}`)
          return moved.length > 0 ? `${kind} ${moved.join('/')}` : ''
        })
        .filter(Boolean)
      const sha = text(data.sha).slice(0, 7)
      if (parts.length > 0) return sha ? `${sha}: ${parts.join(', ')}` : parts.join(', ')
      // No sha and nothing moved leaves only our own words, which would claim a
      // sync this console cannot point at a commit for.
      return sha ? `${sha}: synced, nothing changed` : ''
    }
    case 'config.sync_failed':
      // The event name is itself the fact, so the fallback line is a reading of
      // something rather than of nothing.
      return text(data.error) || 'sync failed'
    case 'schedule.fired': {
      const schedule = text(data.schedule)
      const cron = text(data.cron)
      const target = text(data.orchestration) || text(data.function)
      if (!schedule && !target) return ''
      return [schedule, cron && `(${cron})`, target && `triggered ${target}`]
        .filter(Boolean)
        .join(' ')
    }
    case 'schedule.failed': {
      const schedule = text(data.schedule)
      const error = text(data.error)
      if (!schedule && !error) return ''
      return schedule && error ? `${schedule}: ${error}` : schedule || error
    }
    case 'orchestration.started': {
      const name = text(data.orchestration)
      const steps = text(data.steps)
      if (!name) return ''
      return steps ? `${name} started, ${steps} step(s)` : `${name} started`
    }
    case 'orchestration.step': {
      const step = text(data.step)
      const status = text(data.status)
      if (!step && !status) return ''
      const progress = data.total ? ` (${text(data.returned)}/${text(data.total)})` : ''
      return `${step && status ? `${step}: ${status}` : step || status}${progress}`
    }
    case 'orchestration.completed': {
      const name = text(data.orchestration)
      if (!name) return ''
      const at = data.failed_step ? ` at ${text(data.failed_step)}` : ''
      const status = text(data.status)
      return `${name}${status ? ` ${status}` : ''}${at}`
    }
    case 'reactor.fired': {
      const reactor = text(data.reactor)
      if (!reactor) return ''
      const trigger = `${text(data.trigger_category)}.${text(data.trigger_event)}`
      return `${reactor} ran ${text(data.action)}${trigger === '.' ? '' : ` on ${trigger}`}`
    }
    default:
      return ''
  }
}

// describe renders each event as a sentence an operator can read at a glance.
// Without this the detail column is empty for lifecycle events and reads
// "status=completed" for a converge, which is the whole of what an event was
// showing before.
//
// An event type this page does not know yet: show its payload keys rather than
// an empty cell. That promise is kept here rather than in the switch, so it
// covers every way a sentence can come out empty and not only the unrecognised
// category.name - see `sentence` and `payload` above.
//
// Remembered per event object. An event off the wire is never mutated - the
// tail only ever replaces it - so its sentence is fixed the moment it arrives,
// and the work behind one (a scan of a converge report, a JSON.stringify of a
// payload) was being redone for every row each time the table remounted it:
// every category change, every hide-unchanged toggle, every dialog open. A
// WeakMap, so an event that falls off the tail takes its sentence with it.
const described = new WeakMap<FleetEvent, string>()

export function describe(event: FleetEvent): string {
  const cached = described.get(event)
  if (cached !== undefined) return cached
  const said = sentence(event)
  const line = clip(said.trim() !== '' ? said : payload(event))
  described.set(event, line)
  return line
}

// An event's outcome, when it carries one: a failed converge or job return is
// the thing an operator is scanning for.
//
// The status arrives as a free-form string, so it cannot go through the typed
// StatusBadge, but the variant comes from the shared outcomeVariant rather than
// a fourth copy of the mapping - the copy that lived here reached for
// `destructive` where the rest of the console uses `error`.
export function outcome(event: FleetEvent) {
  const data = event.data ?? {}
  const status = text(data.status)
  const failed = status === 'failed' || text(data.error) !== ''
  if (!status && !failed) return undefined
  return { label: failed ? 'failed' : status, variant: outcomeVariant(status, failed) }
}
