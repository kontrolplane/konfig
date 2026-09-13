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

type Field = {
  values: number[]
  // Whether the field was written as a bare `*`: "no constraint", which reads
  // differently from a list that happens to cover the whole range.
  star: boolean
  // The n of a `*/n` over the full range, which is a rate ("every 15 minutes")
  // rather than a set of moments.
  step: number | null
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
      every = Number(part.slice(slash + 1))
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
      lo = Number(range.slice(0, dash))
      hi = Number(range.slice(dash + 1))
    } else {
      lo = Number(range)
      hi = lo
    }

    if (!Number.isInteger(lo) || !Number.isInteger(hi)) return null
    if (lo < min || hi > max || lo > hi) return null
    for (let value = lo; value <= hi; value += every) values.add(value)
  }

  return { values: [...values].sort((a, b) => a - b), star: raw === '*', step }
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

// describeCron reads a 5-field cron expression back as a sentence fragment
// ("every 15 minutes", "on weekdays at 06:30"), or null when it cannot be
// phrased without guessing.
export function describeCron(spec: string): string | null {
  const fields = spec.trim().split(/\s+/)
  if (fields.length !== 5) return null

  const minute = parseField(fields[0], 0, 59)
  const hour = parseField(fields[1], 0, 23)
  const dom = parseField(fields[2], 1, 31)
  const month = parseField(fields[3], 1, 12)
  const dow = parseField(fields[4], 0, 7)
  if (!minute || !hour || !dom || !month || !dow) return null

  const time = describeTime(minute, hour)
  const days = describeDays(dom, month, dow)
  if (!time || days === null) return null

  if (days === '') return time.kind === 'clock' ? `every day ${time.text}` : time.text
  return time.kind === 'clock' ? `${days} ${time.text}` : `${time.text} ${days}`
}
