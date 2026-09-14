import type { AgentStatus, OrchestrationRunStatus, StepStatus, TaskStatus } from '@/lib/api/types'

// The console's one answer to "what colour is this outcome".
//
// It lives beside StatusBadge rather than inside it because a module that
// exports both a component and a function loses fast refresh for the whole file
// (react-refresh/only-export-components): editing the badge's markup then
// full-reloads the page instead of swapping the component, which on a polling
// console means losing the fleet you were looking at. StatusBadge re-exports
// `outcomeVariant`, so every existing `from '@/components/StatusBadge'` import
// keeps resolving - the split is invisible to call sites.
//
// The tinted outcome variants are one design that differs only by hue, so the
// set reads as a family, and they carry the --success / --warning / --info
// tokens rather than a hand-written colour, which is what keeps a status
// legible in both themes.
//
// `outline` is not an outcome. It is the reading for a status word this console
// has never heard of, and it is deliberately the one variant with no tint: see
// UNKNOWN below.
export type StatusVariant = 'success' | 'warning' | 'error' | 'info' | 'secondary' | 'outline'

// Every status word any part of the controlplane can put on the wire, as one
// union. Three of the four are generated from pkg/types, so adding a status
// there is a compile error in the table below rather than a pill that renders
// as the solid default and means nothing.
//
// `converged` is the odd one out and is not a status field: it is a gate's
// wait-for target (generated.ts WaitForConverged) and the word the events feed
// prints for a converge that reported nothing to say. It is here because the
// free-form path below is fed the events feed's `data.status`, and an outcome
// this console names itself must not read as one it does not recognise.
export type OutcomeStatus =
  AgentStatus | TaskStatus | StepStatus | OrchestrationRunStatus | 'converged'

// One map, one answer.
//
// This mapping used to exist five times: inline on the orchestrations page, the
// orchestration-runs page and the events feed, plus two typed copies in
// StatusBadge itself. Two of the three inline ones reached for `destructive`
// where the others used `error`. The two variants render near-identically
// today, which is exactly what made the drift invisible: retune either one and
// half the console's failures change colour.
//
// Keyed by the union rather than split per-union on purpose. The four unions
// overlap on `pending`, `running`, `failed` and `succeeded`, and they agree on
// all four - so splitting the table is the thing that would let a step's
// `pending` and a task's `pending` drift into two colours for one word. If a
// status ever has to mean different things in two contexts, that is the day
// this splits, and it should be a deliberate edit rather than the default.
const OUTCOME: Record<OutcomeStatus, StatusVariant> = {
  // agent statuses
  online: 'success',
  // Not connected, but desired state is persisted and re-issued on reconnect,
  // so there is nothing for an operator to do: neutral, not a warning.
  offline: 'secondary',
  // Enrolled, so it is expected to answer over nats and isn't. The one agent
  // state that wants someone to look.
  unreachable: 'warning',
  // task statuses
  pending: 'secondary',
  // `info` was byte-identical to `secondary` until index.css gave it a hue, so
  // anything mapped to it - a running job, a would-change resource - rendered
  // as neutral grey and said nothing. It carries its own hue now.
  running: 'info',
  completed: 'success',
  failed: 'error',
  // run and step statuses. The controlplane says `succeeded` where a task says
  // `completed`; both are a clean finish and read the same.
  succeeded: 'success',
  // A step that was skipped had nothing to do; it is not an outcome to chase,
  // so it reads neutral rather than as a warning.
  skipped: 'secondary',
  // A converge that matched desired state already. Clean, not quiet-and-unknown.
  converged: 'success',
}

// Looked up through a Map rather than by indexing the record: a bare object
// literal carries Object.prototype, so `OUTCOME['toString']` off the wire
// answers with a function instead of undefined and the fallback never runs. The
// record above is still where the mapping is written, so the exhaustiveness
// check against the generated unions stays.
const BY_STATUS = new Map<string, StatusVariant>(Object.entries(OUTCOME))

// What a status this console does not recognise reads as.
//
// Not `success`, and not `secondary` either. `success` would report a broken
// machine as fine, which is the worst thing this component can do. `secondary`
// is the same grey `pending`, `offline` and `skipped` already use - all three
// are statements ("nothing is wrong, nothing is wanted"), and borrowing their
// pill for a word the console cannot read makes an unrecognised status
// indistinguishable from a deliberate all-clear.
//
// `outline` is the only variant in badge.tsx with no tint at all: a bordered,
// uncoloured pill carrying whatever word arrived. It says "here is what the
// controlplane told me, and I have no reading for it", which is the honest
// answer and is visibly not one of the four outcome hues. The status word is
// still rendered by every call site, so the operator loses the colour cue and
// keeps the fact.
const UNKNOWN: StatusVariant = 'outline'

// The total lookup, for the statuses the type system can vouch for. Every typed
// badge goes through this, so the badges and the free-form path below cannot
// disagree about a word they both know.
export function knownOutcomeVariant(status: OutcomeStatus): StatusVariant {
  return OUTCOME[status]
}

// The same mapping for a status that arrived as a free-form string off the wire
// (the events feed's `data.status`), where the typed badges cannot be used.
//
// `failed` is the controlplane's own verdict and it wins over the word: a step
// that reports "succeeded" alongside an error string is a failure, and reading
// it as a success is the one mistake this function must not make.
//
// An empty status is not special-cased. "nothing was said" and "something was
// said that I cannot read" are the same claim on the console's part, and
// inventing a second neutral for the first would only make the distinction
// look like a reading.
export function outcomeVariant(status: string, failed: boolean): StatusVariant {
  if (failed) return 'error'
  return BY_STATUS.get(status) ?? UNKNOWN
}
