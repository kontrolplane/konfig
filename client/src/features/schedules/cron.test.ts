import { describe, expect, it } from 'vitest'
import { describeCron, nextRun, parseCron, timeUntil } from './cron'

// A schedule fires with nobody watching, so the sentence the console prints under
// it has to be right or silent. Anything this cannot phrase confidently returns
// null and the console falls back to the expression itself.
describe('describeCron', () => {
  it('reads the common shapes back as English', () => {
    const cases: Record<string, string> = {
      '* * * * *': 'every minute',
      '*/5 * * * *': 'every 5 minutes',
      '0 * * * *': 'every hour at :00',
      '30 * * * *': 'every hour at :30',
      '0 */6 * * *': 'every 6 hours at :00',
      '0 3 * * *': 'every day at 03:00',
      '0 3,15 * * *': 'every day at 03:00 and 15:00',
      '0 6 * * 1-5': 'on weekdays at 06:00',
      '0 9 * * 1': 'on mondays at 09:00',
      '30 2 * * 0': 'on sundays at 02:30',
      '0 3 * * 7': 'on sundays at 03:00',
      '0 0 1 * *': 'on the 1st of the month at 00:00',
      '15 4 1,15 * *': 'on the 1st and 15th of the month at 04:15',
      '*/15 * * * 1-5': 'every 15 minutes on weekdays',
      '0 0 * * 0,6': 'on weekends at 00:00',
    }

    for (const [expression, want] of Object.entries(cases)) {
      expect(describeCron(expression), expression).toBe(want)
    }
  })

  it('says nothing rather than guessing', () => {
    const unphrasable = [
      'bad',
      '1 2 3',
      '* * * * * *',
      '0 60 * * *',
      '0 3 32 * *',
      '*/0 * * * *',
      '5-10 * * * *',
      '0 0 * 1 *',
      '0 0 1 * 1',
      '0 0,6,12,18,23 * * *',
      // Number() takes these; the controlplane's strconv.Atoi does not, so an
      // expression the controlplane refuses to schedule must not read back as
      // "every hour at :16".
      '0x10 * * * *',
      '1e1 * * * *',
      '+3 * * * *',
    ]

    for (const expression of unphrasable) {
      expect(describeCron(expression), expression).toBeNull()
    }
  })

  it('reads 7 and 0 as the same sunday, the way the controlplane parser does', () => {
    expect(describeCron('0 3 * * 0')).toBe(describeCron('0 3 * * 7'))
  })
})

// A `*/n` step is only a rate if it divides its field's range. These three all
// used to be phrased as rates, each describing a schedule that is not the one
// that runs: */7 waits four minutes across the hour boundary, */45 fires twice
// an hour rather than every 45 minutes, and 0 */5 * * * waits four hours across
// midnight. A sentence whose whole job is to spare the reader the expression has
// to be right or absent.
describe('describeCron and uneven steps', () => {
  it('does not phrase a minute step that does not divide 60 as a rate', () => {
    expect(describeCron('*/7 * * * *')).toBeNull()
    expect(describeCron('*/45 * * * *')).toBeNull()
  })

  it('does not phrase an hour step that does not divide 24 as a rate', () => {
    expect(describeCron('0 */5 * * *')).toBeNull()
    expect(describeCron('0 */7 * * *')).toBeNull()
  })

  it('still phrases the steps that do divide evenly', () => {
    expect(describeCron('*/15 * * * *')).toBe('every 15 minutes')
    expect(describeCron('*/30 * * * *')).toBe('every 30 minutes')
    expect(describeCron('0 */6 * * *')).toBe('every 6 hours at :00')
  })
})

// "valid but too unusual to phrase" and "this is not a cron expression" are the
// same null to a caller that only asks for a sentence, and they are not the same
// thing at all: the controlplane logs an invalid expression and then skips that
// schedule forever, so it never fires again and the console's only clue used to
// be a `last run` of em dash - which is also what a schedule declared this
// morning shows.
describe('parseCron', () => {
  it('separates an unphrasable expression from an invalid one', () => {
    expect(parseCron('0 0,6,12,18,23 * * *')).toEqual({ valid: true, description: null })
    expect(parseCron('0 0 1 * 1')).toEqual({ valid: true, description: null })
    expect(parseCron('*/7 * * * *')).toEqual({ valid: true, description: null })

    for (const spec of ['bad', '1 2 3', '* * * * * *', '0 60 * * *', '0 3 32 * *', '0x10 * * * *'])
      expect(parseCron(spec), spec).toEqual({ valid: false, description: null })
  })

  it('carries the sentence for the expressions that have one', () => {
    expect(parseCron('0 3 * * *')).toEqual({ valid: true, description: 'every day at 03:00' })
  })
})

// The question an operator opens a timetable to answer. Every date here is built
// from local parts rather than parsed from an ISO string, because the walk runs
// on the reader's own clock - the controlplane matches cron in its local zone and
// does not report which one that is - and a test that hard-coded an offset would
// pass in one timezone and fail in the next.
describe('nextRun', () => {
  // Sunday, 13 september 2026, mid-morning.
  const sunday = new Date(2026, 8, 13, 10, 30, 12)

  it('walks forward to the next match', () => {
    expect(nextRun('0 3 * * *', sunday)).toEqual(new Date(2026, 8, 14, 3, 0))
    expect(nextRun('*/15 * * * *', sunday)).toEqual(new Date(2026, 8, 13, 10, 45))
    expect(nextRun('* * * * *', sunday)).toEqual(new Date(2026, 8, 13, 10, 31))
  })

  // Sunday is not a weekday and its weekend firing at 00:00 is already behind us,
  // so both of these have to skip days rather than hours.
  it('skips the days the expression does not fire on', () => {
    expect(nextRun('0 6 * * 1-5', sunday)).toEqual(new Date(2026, 8, 14, 6, 0))
    expect(nextRun('0 0 * * 0,6', sunday)).toEqual(new Date(2026, 8, 19, 0, 0))
  })

  // The minute we are standing in has already fired: cron matches to the minute,
  // and reporting "any moment" for a schedule that just ran is the one answer
  // worse than none.
  it('does not offer the match it is standing on', () => {
    expect(nextRun('0 3 * * *', new Date(2026, 8, 13, 3, 0, 0))).toEqual(
      new Date(2026, 8, 14, 3, 0),
    )
  })

  // Vixie's or-rule, which describeDays refuses to phrase and this can still
  // compute exactly: `0 0 1 * 1` is the 1st *and* every monday. 14 september 2026
  // is the monday; the 1st of october is further away.
  it('answers for the day expressions that have no sentence', () => {
    expect(nextRun('0 0 1 * 1', sunday)).toEqual(new Date(2026, 8, 14, 0, 0))
    expect(nextRun('*/7 * * * *', sunday)).toEqual(new Date(2026, 8, 13, 10, 35))
  })

  // A leap day is the longest wait a real expression can ask for, so the walk is
  // bounded past it rather than at a year.
  it('waits four years for a leap day', () => {
    expect(nextRun('0 0 29 2 *', new Date(2026, 2, 1, 0, 0))).toEqual(new Date(2028, 1, 29, 0, 0))
  })

  // The two shapes with no answer: a date that does not exist, and an expression
  // the controlplane would not have accepted. Both have to terminate rather than
  // walk to the heat death of the console.
  it('gives up rather than walking forever', () => {
    expect(nextRun('0 0 30 2 *', sunday)).toBeNull()
    expect(nextRun('bad', sunday)).toBeNull()
    expect(nextRun('0 60 * * *', sunday)).toBeNull()
  })
})

// The mirror of relativeTime()'s "3h ago", so the next-run and last-run rows of
// one card read as a pair.
describe('timeUntil', () => {
  const now = new Date(2026, 8, 13, 10, 30)

  it('reads the distance ahead the way relativeTime reads the one behind', () => {
    expect(timeUntil(new Date(2026, 8, 13, 10, 45), now)).toBe('in 15m')
    expect(timeUntil(new Date(2026, 8, 14, 3, 0), now)).toBe('in 17h')
    expect(timeUntil(new Date(2026, 8, 20, 10, 30), now)).toBe('in 7d')
    expect(timeUntil(new Date(2027, 8, 13, 10, 30), now)).toBe('in 1y')
  })

  // A match inside the current minute is not "in 0m", and it is not in the past
  // either: the sweep that fires it runs every 30 seconds.
  it('says any moment for a match that is upon us', () => {
    expect(timeUntil(new Date(2026, 8, 13, 10, 30, 20), now)).toBe('any moment')
  })
})
