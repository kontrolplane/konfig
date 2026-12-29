// A plain-english reading of a 5-field cron expression, for the console's
// schedule views. `*/15 * * * *` is unambiguous to anyone who writes crontabs
// and opaque to everyone else, and a schedule is the one object in konfig that
// fires with nobody watching, so the console says when in words and keeps the
// expression beside it.
//
// Deliberately conservative: anything this cannot phrase confidently returns
// null and the caller falls back to showing the expression alone. A wrong
// sentence about when a fleet-wide converge runs is worse than no sentence.
//
// Field semantics mirror pkg/cron (the controlplane's own parser): `*`, `a`,
// `a-b`, `*/n`, `a-b/n`, comma lists, and day-of-week 0-7 with both 0 and 7
// meaning sunday.
//
// What this file deliberately does NOT do is compute a next-fire time, and that
// is the most important decision in it. The controlplane computes it instead
// and sends `next_run_at` as an instant (pkg/handlers/schedule.go), because it
// is the one side that knows its own zone; the reasoning below is why it cannot
// be done here. pkg/cron's Match reads t.Minute(),
// t.Hour(), t.Day(), t.Month() and t.Weekday() off whatever time.Time it is
// handed, and internal/controlplane/schedule.go hands it `time.Now()` - the
// controlplane host's *local* zone. That zone is not on the wire: types.Schedule
// carries id, name, cron, kind, target and timestamps, and nothing else. So the
// browser cannot know what "02:00" means, and a "next run in 4 hours" computed
// from the laptop's own zone would be wrong by the offset between the two - up
// to 13 hours, and silently. An operator planning a maintenance window around a
// number the console guessed is worse off than one reading the expression. The
// zone is named at every display site instead (see ZONE_NOTE).
//
// Two consequences of that same wall-clock matching are worth knowing and are
// pinned in cron.test.ts, because they are properties of the controlplane rather
// than of this file: on a spring-forward day a daily `0 2 * * *` has no 02:00 in
// the controlplane's zone, so it does not fire at all; on a fall-back day 02:00
// arrives twice an hour apart, and the 45s dedupe window in schedule.go is far
// too short to suppress the second, so it fires twice. Neither is something the
// console can fix, and both are things a wall-clock schedule's owner has to be
// told.

const DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday']

const MONTHS = [
  '',
  'january',
  'february',
  'march',
  'april',
  'may',
  'june',
  'july',
  'august',
  'september',
  'october',
  'november',
  'december',
]

// 1-indexed to match cron's own month numbering, with a dead slot at 0. Cron
// months are 1-12 and Date months are 0-11, and the off-by-one between them is
// the classic bug in this area - so nothing here ever converts between the two:
// this table is indexed by the cron number directly.
//
// February is 29 because a leap year is a year this schedule will reach. Using
// 28 would make `0 0 29 2 *` read as "never fires", when in fact it fires every
// four years - and "never" is a claim the console should only make when it is
// certain.
const DAYS_IN_MONTH = [0, 31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]

// How many hours or weekdays are spelled out before a list stops being easier to
// read than the expression it describes.
const MAX_LISTED = 3

// What every clock time on these pages is relative to. The cron is matched
// against the controlplane host's local time (see the note at the top of this
// file), which is routinely not the reader's - so "at 02:00" on its own is an
// ambiguous instant on the one page where the whole point is knowing when
// something happens. Exported as one string so the list and the detail page
// cannot drift into naming two different clocks.
export const ZONE_NOTE = 'controlplane time'

type Field = {
  values: number[]
  // Whether the field was written as a bare `*`: "no constraint", which reads
  // differently from a list that happens to cover the whole range.
  //
  // It is the literal spelling and not "covers the whole range" on purpose,
  // because pkg/cron's domStar/dowStar are the literal spelling too, and the
  // vixie or-rule turns on them: `0 0 */1 * 1` is dom-restricted to the
  // controlplane (domStar is false for `*/1`) and so fires every day by the
  // or-rule, where `0 0 * * 1` fires only on mondays. Normalising `*/1` to `*`
  // here would make the console describe the second when the schedule is the
  // first.
  star: boolean
  // The n of a `*/n` over the full range, which is a rate ("every 15 minutes")
  // rather than a set of moments.
  step: number | null
}

// strconv.Atoi, not Number(). This is the correction that matters most in this
// file, because the difference between them is a malformed expression rendering
// a plausible sentence - the single worst outcome available on this page.
//
// `Number('')` is 0, and Number.isInteger(0) is true, so every place a cron
// field can be empty parsed as the value zero: `'/5 * * * *'` (a typo for
// `'*/5'`) left an empty range and read back as "every hour at :00", and
// `'-0 * * * *'` did the same through the range branch. `Number` also accepts
// three grammars Go's parser rejects outright - hex (`'0x3'` -> 3), exponents
// (`'1e1'` -> 10) and trailing-zero decimals (`'5.0'` -> 5, and
// Number.isInteger agrees) - so `'0 0x3 * * *'` read back as "every day at
// 03:00" while the controlplane, whose Atoi rejects it, logged an invalid cron
// and never fired the schedule at all. The console was inventing a timetable for
// an automation that was not running.
//
// The regexp is the whole of Atoi's grammar for these ranges: an optional sign
// and ASCII digits. Anything longer than the field's range is caught by the
// bounds check that follows, which is where Atoi's overflow error would land too.
function atoi(text: string): number | null {
  if (!/^[+-]?\d+$/.test(text)) return null
  return Number(text)
}

// Only a lone `*/n` is a rate; `*/n,3` is a set, and phrasing it as one would
// drop the second half of the field.
function parseField(raw: string, min: number, max: number): Field | null {
  const values = new Set<number>()
  let step: number | null = null

  for (const part of raw.split(',')) {
    let range = part
    let every = 1

    const slash = part.indexOf('/')
    if (slash >= 0) {
      const parsed = atoi(part.slice(slash + 1))
      if (parsed === null || parsed <= 0) return null
      every = parsed
      range = part.slice(0, slash)
    }

    let lo: number | null
    let hi: number | null
    if (range === '*') {
      lo = min
      hi = max
      if (slash >= 0 && raw === part && every > 1) step = every
    } else if (range.includes('-')) {
      const dash = range.indexOf('-')
      lo = atoi(range.slice(0, dash))
      hi = atoi(range.slice(dash + 1))
    } else {
      lo = atoi(range)
      hi = lo
    }

    if (lo === null || hi === null) return null
    if (lo < min || hi > max || lo > hi) return null
    for (let value = lo; value <= hi; value += every) values.add(value)
  }

  return { values: [...values].sort((a, b) => a - b), star: raw === '*', step }
}

// Every exported reading here is a pure function of the expression string, and
// the pages call them far more often than there are expressions: the schedules
// list asks for the phrase and the never-fires check once per row per render,
// and again per row per keystroke in its search haystack, while the detail page
// asks for the same phrase from its header, its chain and its body. A konfig
// repo declares a handful of distinct crons, so the answers are memoised by the
// spec and each one is parsed once per session rather than on every render.
//
// Bounded rather than open-ended, because the spec is wire data and a
// long-lived tab should not grow a map without limit if something upstream
// churns through generated expressions. Clearing wholesale at the cap instead of
// tracking recency: a real repo never reaches it, so the eviction policy only
// has to be safe, not clever.
const CACHE_LIMIT = 256

function memoBySpec<T>(fn: (spec: string) => T): (spec: string) => T {
  const cache = new Map<string, T>()
  return (spec) => {
    if (cache.has(spec)) return cache.get(spec) as T
    const value = fn(spec)
    if (cache.size >= CACHE_LIMIT) cache.clear()
    cache.set(spec, value)
    return value
  }
}

// The five fields, or null when any of them is something pkg/cron would reject.
// Split out from describeCron because three exported readings now need it, and
// each of them re-parsing was three chances for one to accept an expression the
// others rejected.
type Cron = { minute: Field; hour: Field; dom: Field; month: Field; dow: Field }

const parse = memoBySpec(parseUncached)

function parseUncached(spec: string): Cron | null {
  const fields = spec.trim().split(/\s+/)
  // 5 exactly. pkg/cron uses strings.Fields and demands five, so the 6-field
  // (seconds) form and the `@daily`/`@hourly` macros are both rejected there -
  // a schedule written either way is logged as an invalid cron on every sweep
  // and never fires. Accepting them here to be helpful would describe a
  // timetable that does not exist.
  if (fields.length !== 5) return null

  const minute = parseField(fields[0], 0, 59)
  const hour = parseField(fields[1], 0, 23)
  const dom = parseField(fields[2], 1, 31)
  const month = parseField(fields[3], 1, 12)
  // 0-7, and pkg/cron folds 7 onto 0 after parsing; describeDays does the same.
  const dow = parseField(fields[4], 0, 7)
  if (!minute || !hour || !dom || !month || !dow) return null

  return { minute, hour, dom, month, dow }
}

function pad(value: number): string {
  return String(value).padStart(2, '0')
}

function ordinal(value: number): string {
  const rest = value % 100
  if (rest >= 11 && rest <= 13) return `${value}th`
  if (value % 10 === 1) return `${value}st`
  if (value % 10 === 2) return `${value}nd`
  if (value % 10 === 3) return `${value}rd`
  return `${value}th`
}

// The English for a list, so "mondays and thursdays" reads as a sentence would.
function list(parts: string[]): string {
  if (parts.length <= 1) return parts[0] ?? ''
  return `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`
}

// `rate` phrasings ("every 5 minutes") take the day clause after them; `clock`
// phrasings ("at 03:00") take it before, so both compose into one sentence.
type Time = { text: string; kind: 'rate' | 'clock' }

// Past this point the minute must be a single moment: "at 03:00 and 03:30" is a
// list of times the expression writes more clearly itself.
function describeTime(minute: Field, hour: Field): Time | null {
  if (minute.star && hour.star) return { text: 'every minute', kind: 'rate' }
  if (minute.step && hour.star) return { text: `every ${minute.step} minutes`, kind: 'rate' }

  if (minute.values.length !== 1) return null
  const at = minute.values[0]

  if (hour.star) return { text: `every hour at :${pad(at)}`, kind: 'rate' }
  if (hour.step) return { text: `every ${hour.step} hours at :${pad(at)}`, kind: 'rate' }
  if (hour.values.length > MAX_LISTED) return null

  return {
    text: `at ${list(hour.values.map((h) => `${pad(h)}:${pad(at)}`))}`,
    kind: 'clock',
  }
}

// The day clause, or an empty string for "every day". Null means "not worth
// phrasing" (a month restriction, a long list of dates) and drops the whole
// description rather than describing half of it.
//
// Both restricted is vixie-cron's or-rule (either day matching fires it), which
// no short phrase carries honestly.
//
// 7 and 0 are both sunday to the controlplane's parser.
function describeDays(dom: Field, month: Field, dow: Field): string | null {
  if (!month.star) return null

  if (dow.star && dom.star) return ''

  if (dow.star) {
    if (dom.values.length > MAX_LISTED) return null
    return `on the ${list(dom.values.map(ordinal))} of the month`
  }

  if (!dom.star) return null

  const days = [...new Set(dow.values.map((d) => (d === 7 ? 0 : d)))].sort((a, b) => a - b)
  const key = days.join(',')
  if (key === '1,2,3,4,5') return 'on weekdays'
  if (key === '0,6') return 'at weekends'
  if (days.length > MAX_LISTED) return null
  return `on ${list(days.map((d) => `${DAYS[d]}s`))}`
}

// A phrasing plus whether it is anchored to a clock, which decides whether the
// reader needs to be told whose clock.
export type CronPhrase = {
  text: string
  // True when the phrase names an hour or a day, and so means something
  // different in the controlplane's zone than in the reader's. "every 15
  // minutes" is the same fifteen minutes everywhere and needs no qualifier;
  // "at 03:00", "every 6 hours at :00" (anchored on hour 0) and "on weekdays"
  // (a day boundary) all do.
  //
  // `every hour at :30` is deliberately not anchored: the minute-of-hour is the
  // same in every zone anybody runs a controlplane in, and qualifying it would
  // spend the operator's attention on the one phrasing that does not need it.
  anchored: boolean
}

// cronPhrase reads a 5-field cron expression back as a sentence fragment
// ("every 15 minutes", "on weekdays at 06:30"), or null when it cannot be
// phrased without guessing.
//
// The returned object is shared between every caller asking about the same
// spec (see memoBySpec), so it is frozen: one call site mutating it would
// otherwise rewrite the sentence on every other surface that reads it.
export const cronPhrase: (spec: string) => Readonly<CronPhrase> | null = memoBySpec(phraseUncached)

function phraseUncached(spec: string): Readonly<CronPhrase> | null {
  const cron = parse(spec)
  if (!cron) return null

  const time = describeTime(cron.minute, cron.hour)
  const days = describeDays(cron.dom, cron.month, cron.dow)
  if (!time || days === null) return null

  const anchored = !cron.hour.star || days !== ''
  const text =
    days === ''
      ? time.kind === 'clock'
        ? `every day ${time.text}`
        : time.text
      : time.kind === 'clock'
        ? `${days} ${time.text}`
        : `${time.text} ${days}`

  return Object.freeze({ text, anchored })
}

// describeCron is cronPhrase's text alone, for the callers that only need the
// sentence.
export function describeCron(spec: string): string | null {
  return cronPhrase(spec)?.text ?? null
}

// Why this expression can never match, or null when it can (or when the console
// cannot tell). A schedule that never fires parses, syncs, and reports nothing:
// `0 0 30 2 *` is a valid cron expression for february 30th, so the controlplane
// accepts it, sweeps past it every thirty seconds forever, and no surface in the
// console says the automation an operator is relying on is not running.
//
// A closed-form check rather than a search forward through candidate dates,
// which is what this function was going to be. The search is the shape that has
// to answer "how long before I give up?", and every answer to that is wrong in
// one direction: too short and a legitimate `0 0 29 2 *` (four years out) reads
// as never, too long and the page hangs on the one expression that has no
// answer. Whether a day-of-month can occur in a month is a table lookup, so
// there is nothing to search.
export const cronNeverFires: (spec: string) => string | null = memoBySpec(neverFiresUncached)

function neverFiresUncached(spec: string): string | null {
  const cron = parse(spec)
  // An expression pkg/cron would reject is already not firing, but that is a
  // different fact with a different fix, and the views say it separately. This
  // function's claim is about a well-formed expression with no matching date.
  if (!cron) return null

  const { dom, month, dow } = cron

  // A `*` day-of-month allows every day the month has, so no date is excluded.
  if (dom.star) return null
  // The vixie or-rule: with both day fields restricted, a day-of-week match
  // fires the schedule on its own, so an unreachable day-of-month costs nothing.
  // pkg/cron.Match implements exactly this, and forgetting it here would report
  // `0 0 30 2 5` - which fires every friday in february - as never firing.
  if (!dow.star) return null

  const reachable = month.values.some((m) => dom.values.some((d) => d <= DAYS_IN_MONTH[m]))
  if (reachable) return null

  // The specific sentence where there is one pair to name, because "february has
  // no 30th day" is the line that tells an operator what to change. A list of
  // months and days would need reading twice to get the same thing.
  if (month.values.length === 1 && dom.values.length === 1) {
    return `${MONTHS[month.values[0]]} has no ${ordinal(dom.values[0])} day`
  }
  return 'no month it is restricted to has any of these days'
}
