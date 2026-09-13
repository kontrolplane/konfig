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

const DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday']

// How many hours or weekdays are spelled out before a list stops being easier to
// read than the expression it describes.
const MAX_LISTED = 3

const MINUTE = 60_000

type Field = {
  values: number[]
  // Whether the field was written as a bare `*`: "no constraint", which reads
  // differently from a list that happens to cover the whole range.
  star: boolean
  // The n of a `*/n` over the full range, which is a rate ("every 15 minutes")
  // rather than a set of moments.
  step: number | null
}

// A cron field is a decimal integer to the controlplane's parser, which reads it
// with strconv.Atoi. JS `Number()` is far more generous: it takes `0x10`, `1e1`,
// `Infinity` and surrounding whitespace, so `0x10 * * * *` read back as "every
// hour at :16" and `1e1 * * * *` as "every hour at :10" - confident sentences
// about expressions pkg/cron rejects outright, which means the schedule is
// logged as invalid, skipped forever, and never fires at all. Anything that is
// not a plain run of digits is NaN here, and the `Number.isInteger` guards below
// already turn that into "no reading".
function int(raw: string): number {
  return /^\d+$/.test(raw) ? Number(raw) : NaN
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
      every = int(part.slice(slash + 1))
      if (!Number.isInteger(every) || every <= 0) return null
      range = part.slice(0, slash)
    }

    let lo: number
    let hi: number
    if (range === '*') {
      lo = min
      hi = max
      if (slash >= 0 && raw === part && every > 1) step = every
    } else if (range.includes('-')) {
      const dash = range.indexOf('-')
      lo = int(range.slice(0, dash))
      hi = int(range.slice(dash + 1))
    } else {
      lo = int(range)
      hi = lo
    }

    if (!Number.isInteger(lo) || !Number.isInteger(hi)) return null
    if (lo < min || hi > max || lo > hi) return null
    for (let value = lo; value <= hi; value += every) values.add(value)
  }

  return { values: [...values].sort((a, b) => a - b), star: raw === '*', step }
}

type Fields = { minute: Field; hour: Field; dom: Field; month: Field; dow: Field }

// The five fields, or null for an expression the controlplane's parser would
// reject. Split out from describeCron because the next-run walk needs the same
// answer and must not re-implement (or drift from) the parse that phrases it.
function parseFields(spec: string): Fields | null {
  const fields = spec.trim().split(/\s+/)
  if (fields.length !== 5) return null

  const minute = parseField(fields[0], 0, 59)
  const hour = parseField(fields[1], 0, 23)
  const dom = parseField(fields[2], 1, 31)
  const month = parseField(fields[3], 1, 12)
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

// Whether `*/n` is honestly a rate.
//
// A step only repeats evenly if it divides the field's range: `*/7` on minutes
// fires at :00 through :56 and then waits four minutes across the hour
// boundary, and `*/45` fires twice an hour, not every forty-five minutes. Both
// were being phrased as rates, so the console confidently described a schedule
// that was not the one that would run - the worst kind of wrong for a sentence
// whose entire job is to save the reader from parsing the expression.
//
// When it does not divide, there is no short honest phrase, so we return null
// and the caller falls back to showing the raw expression.
function divides(step: number, range: number): boolean {
  return range % step === 0
}

// Past this point the minute must be a single moment: "at 03:00 and 03:30" is a
// list of times the expression writes more clearly itself.
function describeTime(minute: Field, hour: Field): Time | null {
  if (minute.star && hour.star) return { text: 'every minute', kind: 'rate' }
  if (minute.step && hour.star) {
    if (!divides(minute.step, 60)) return null
    return { text: `every ${minute.step} minutes`, kind: 'rate' }
  }

  if (minute.values.length !== 1) return null
  const at = minute.values[0]

  if (hour.star) return { text: `every hour at :${pad(at)}`, kind: 'rate' }
  if (hour.step) {
    if (!divides(hour.step, 24)) return null
    return { text: `every ${hour.step} hours at :${pad(at)}`, kind: 'rate' }
  }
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
// no short phrase carries honestly. It is still perfectly computable, which is
// why nextRun below answers for expressions this refuses to phrase.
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
  // "on weekends", not "at weekends": the clause is composed with a clock time
  // as `${days} ${time}`, and "at weekends at 00:00" doubled the preposition on
  // every saturday-and-sunday schedule in the console. Its weekday sibling one
  // line above always read "on".
  if (key === '0,6') return 'on weekends'
  if (days.length > MAX_LISTED) return null
  return `on ${list(days.map((d) => `${DAYS[d]}s`))}`
}

// What the console can say about an expression: whether the controlplane would
// accept it at all, and the sentence for it if there is one.
//
// These are two different answers, and returning a bare null for both collapsed
// them into one. "valid but too unusual to phrase" (`0 0,6,12,18,23 * * *`) and
// "this is not a cron expression" (`bad`, `0 60 * * *`) rendered identically -
// the raw expression in an ordinary-looking row - while the controlplane logs
// the invalid one and then skips that schedule forever. So the second case is a
// schedule that will never fire again, and the console's only clue was a `last
// run` of em dash, which is also what a schedule declared this morning shows.
export type CronReading = {
  // Whether pkg/cron would parse it. False means this schedule never fires.
  valid: boolean
  // The sentence, or null when it is valid but too unusual to phrase.
  description: string | null
}

export function parseCron(spec: string): CronReading {
  const fields = parseFields(spec)
  if (!fields) return { valid: false, description: null }

  const time = describeTime(fields.minute, fields.hour)
  const days = describeDays(fields.dom, fields.month, fields.dow)
  if (!time || days === null) return { valid: true, description: null }

  if (days === '') {
    return {
      valid: true,
      description: time.kind === 'clock' ? `every day ${time.text}` : time.text,
    }
  }

  return {
    valid: true,
    description: time.kind === 'clock' ? `${days} ${time.text}` : `${time.text} ${days}`,
  }
}

// describeCron reads a 5-field cron expression back as a sentence fragment
// ("every 15 minutes", "on weekdays at 06:30"), or null when it cannot be
// phrased without guessing - including when it cannot be parsed at all. Callers
// that need to tell those two apart use parseCron.
export function describeCron(spec: string): string | null {
  return parseCron(spec).description
}

// Whether a date is a day this expression fires on.
//
// The day-of-month and day-of-week fields are vixie-cron's or-rule: with both
// restricted, *either* matching fires the schedule (`0 0 1 * 1` is the 1st and
// every monday, not the 1st when it is a monday). describeDays refuses to phrase
// that because no short sentence carries it; the arithmetic has no such problem,
// so this is the one place the console answers for those expressions.
function dayMatches(at: Date, { dom, month, dow }: Fields): boolean {
  if (!month.values.includes(at.getMonth() + 1)) return false

  const byDate = dom.values.includes(at.getDate())
  // getDay() is 0-6; the parser also accepts 7 for sunday.
  const weekday = at.getDay()
  const byWeekday = dow.values.includes(weekday) || (weekday === 0 && dow.values.includes(7))

  if (dom.star && dow.star) return true
  if (dom.star) return byWeekday
  if (dow.star) return byDate
  return byDate || byWeekday
}

// Every branch of the walk has to move the clock forward, and normally does.
// The exception is a local calendar with no midnight (Brazil's spring-forward
// used to be at 00:00): `setHours(0, 0, 0, 0)` there lands an hour *before* the
// day it was asked for, and two such days in a row would trade the walk back and
// forth forever. Falling back to a single minute keeps it monotonic.
function forward(at: Date, was: number): void {
  if (at.getTime() <= was) at.setTime(was + MINUTE)
}

// nextRun is the next moment this expression matches, from `from` onwards, or
// null when the expression is invalid or never comes round (see the bound
// below).
//
// The whole point of the schedule views: "last run 9h ago" on `0 3 * * *` asks
// the reader to do cron arithmetic in their head to learn the answer is 15 hours
// away, on the one page whose subject is work that happens unattended.
//
// Two things to know about the clock this returns. It is the *reader's* - the
// controlplane matches cron in its own local time and does not report which zone
// that is (there is no timezone on GET /version yet), so this is exact only
// where the two agree, and every surface that prints it has to say so. And it is
// walked rather than solved: a minute-by-minute scan of a year is 525,600 steps
// per schedule per render, so a day that does not match skips a day and an hour
// that does not match skips an hour, which puts the common cases in tens of
// steps and the worst case (a leap day, or an expression that never matches) in
// about fifteen hundred.
export function nextRun(spec: string, from: Date): Date | null {
  const fields = parseFields(spec)
  if (!fields) return null

  const minutes = new Set(fields.minute.values)
  const hours = new Set(fields.hour.values)

  // Start at the next whole minute: cron matches to the minute, and a match in
  // the minute we are standing in has already happened.
  const at = new Date(from)
  at.setSeconds(0, 0)
  at.setMinutes(at.getMinutes() + 1)

  // Four years bounds every 5-field expression: the longest honest wait one can
  // ask for is `0 0 29 2 *`, a leap day. Past that it never fires at all -
  // `0 0 30 2 *` is the shape that hangs a walk which trusts the expression to
  // come round, and the console has to render "no next run" for it rather than
  // spin.
  const limit = new Date(at)
  limit.setFullYear(limit.getFullYear() + 4)

  while (at.getTime() <= limit.getTime()) {
    const was = at.getTime()

    if (!dayMatches(at, fields)) {
      at.setDate(at.getDate() + 1)
      at.setHours(0, 0, 0, 0)
      forward(at, was)
      continue
    }

    if (!hours.has(at.getHours())) {
      at.setHours(at.getHours() + 1, 0, 0, 0)
      forward(at, was)
      continue
    }

    if (!minutes.has(at.getMinutes())) {
      at.setMinutes(at.getMinutes() + 1, 0, 0)
      forward(at, was)
      continue
    }

    return at
  }

  return null
}

// "in 18h": the distance to a moment ahead, in the shape relativeTime() (see
// lib/utils) prints for one behind, so "next run in 18h" and "last run 3h ago"
// read as the pair they are rather than as two formats that happen to sit in
// neighbouring rows.
export function timeUntil(target: Date, from: Date): string {
  const min = Math.round((target.getTime() - from.getTime()) / MINUTE)
  if (min < 1) return 'any moment'
  if (min < 60) return `in ${min}m`
  const hr = Math.round(min / 60)
  if (hr < 24) return `in ${hr}h`
  const d = Math.round(hr / 24)
  if (d < 30) return `in ${d}d`
  const mo = Math.round(d / 30)
  if (mo < 12) return `in ${mo}mo`
  return `in ${Math.round(mo / 12)}y`
}
