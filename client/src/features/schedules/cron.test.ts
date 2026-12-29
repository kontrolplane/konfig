import { afterEach, describe, expect, it } from 'vitest'
import * as cronModule from './cron'
import { cronNeverFires, cronPhrase, describeCron, ZONE_NOTE } from './cron'

// A schedule fires with nobody watching, so the sentence the console prints under
// it has to be right or silent. Anything this cannot phrase confidently returns
// null and the console falls back to the expression itself.
//
// The stakes are not symmetrical. Silence costs an operator one lookup of a cron
// expression they can already read. A confident sentence about an expression the
// controlplane rejects - or about a clock that is not the controlplane's - is the
// console inventing a timetable, and the automation is unattended, so nothing
// else on the page contradicts it.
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
      '0 0 * * 0,6': 'at weekends at 00:00',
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
    ]

    for (const expression of unphrasable) {
      expect(describeCron(expression), expression).toBeNull()
    }
  })

  it('reads 7 and 0 as the same sunday, the way the controlplane parser does', () => {
    expect(describeCron('0 3 * * 0')).toBe(describeCron('0 3 * * 7'))
  })

  // pkg/cron folds 7 onto 0 after parsing, so a field naming both is one day and
  // not two. Written out as a list it would have read "on sundays and sundays".
  it('folds a field that names sunday twice into one day', () => {
    expect(describeCron('0 3 * * 0,7')).toBe('on sundays at 03:00')
    expect(describeCron('0 3 * * 6-7')).toBe('at weekends at 03:00')
  })
})

// Every field form pkg/cron accepts, and - the half that matters more - every
// form it rejects. A rejected expression is one the controlplane logs as invalid
// on every thirty-second sweep and never fires, so the console describing it
// would be describing an automation that is not running at all.
describe('field grammar, mirroring pkg/cron.parseField', () => {
  it('accepts a range with a step', () => {
    // 1-5/2 is monday, wednesday, friday - not "every second weekday" starting
    // from wherever the field happens to begin.
    expect(describeCron('0 3 * * 1-5/2')).toBe('on mondays, wednesdays and fridays at 03:00')
    expect(describeCron('0 8-14/3 * * *')).toBe('every day at 08:00, 11:00 and 14:00')
  })

  it('accepts comma lists, and a step on a single value', () => {
    expect(describeCron('0 0 * * 1,3,5')).toBe('on mondays, wednesdays and fridays at 00:00')
    // 5/2 is the single value 5: the step has nothing above it to walk to. Go
    // does the same, because lo and hi are both 5.
    expect(describeCron('5/2 * * * *')).toBe('every hour at :05')
  })

  // strconv.Atoi accepts a leading sign, so this is accepted server-side and has
  // to be accepted here. It is in the suite as the boundary of the strict
  // integer rule below - the rule must not be tightened past what Go does.
  it('accepts a leading plus, as strconv.Atoi does', () => {
    expect(describeCron('+5 * * * *')).toBe('every hour at :05')
  })

  it('rejects a value outside its field range', () => {
    for (const expression of [
      '60 * * * *',
      '0 24 * * *',
      '0 0 0 * *',
      '0 0 32 * *',
      '0 0 * 0 *',
      '0 0 * 13 *',
      '0 0 * * 8',
    ]) {
      expect(describeCron(expression), expression).toBeNull()
    }
  })

  it('rejects a reversed range and a non-positive step', () => {
    for (const expression of ['0 5-3 * * *', '*/0 * * * *', '*/-1 * * * *', '*/ * * * *']) {
      expect(describeCron(expression), expression).toBeNull()
    }
  })

  // The regression this whole audit turned on. parseField read its numbers with
  // Number(), and Number() is a much more forgiving grammar than strconv.Atoi:
  // '' is 0, hex and exponent literals parse, and '5.0' is an integer as far as
  // Number.isInteger is concerned. So each of these rendered a confident,
  // plausible sentence for an expression the controlplane rejects outright -
  // '/5 * * * *' read back as "every hour at :00", '0 0x3 * * *' as "every day
  // at 03:00". The console was publishing a timetable for a schedule that had
  // never fired and never would.
  it('rejects everything strconv.Atoi rejects, rather than inventing a time', () => {
    const notIntegers = [
      '/5 * * * *', // an empty range: Number('') is 0
      '0 / * * *',
      '-0 * * * *', // an empty low half of a range
      '- * * * *',
      '0x3 * * * *', // hex
      '0 0x3 * * *',
      '0b11 * * * *', // binary
      '1e1 * * * *', // exponent
      '5.0 * * * *', // a trailing-zero decimal that Number.isInteger accepts
      '5.5 * * * *',
      '1_0 * * * *', // an underscore separator
      '*/0x2 * * * *', // the step half has the same grammar
      '*/1e1 * * * *',
      '0 3 * * -0',
      'Infinity * * * *',
      'NaN * * * *',
    ]

    for (const expression of notIntegers) {
      expect(describeCron(expression), expression).toBeNull()
      // And no other reading of the same expression may quietly claim it works.
      expect(cronPhrase(expression), expression).toBeNull()
    }
  })

  // pkg/cron parses with strconv.Atoi alone, so month and weekday names are not
  // a supported syntax: a schedule written `0 3 * * MON` is logged as an invalid
  // cron on every sweep and never fires. Reading it as monday here - which is
  // what most cron libraries do - would be the console describing a schedule
  // that does not exist.
  it('rejects month and weekday names, which the controlplane does not accept', () => {
    for (const expression of [
      '0 3 * * MON',
      '0 3 * * mon',
      '0 3 * * mon-fri',
      '0 0 1 JAN *',
      '0 0 1 jan *',
    ]) {
      expect(describeCron(expression), expression).toBeNull()
    }
  })

  // Same reasoning for the macros and the 6-field (seconds) form: pkg/cron uses
  // strings.Fields and demands exactly five, so all of these are invalid crons
  // server-side.
  it('rejects @macros and the 6-field seconds form', () => {
    for (const expression of [
      '@daily',
      '@hourly',
      '@weekly',
      '@reboot',
      '@every 5m',
      '0 0 3 * * *',
      '* * * * * *',
      '',
      '   ',
    ]) {
      expect(describeCron(expression), expression).toBeNull()
    }
  })

  // The quartz extensions. None of them is in pkg/cron's grammar, and each of
  // them has a shape that could plausibly slip through a loose numeric parse.
  it('rejects the quartz extensions L, W, # and ?', () => {
    for (const expression of [
      '0 0 L * *',
      '0 0 LW * *',
      '0 0 ? * *',
      '0 0 * * ?',
      '0 0 * * 5#3',
      '0 0 * * 5L',
    ]) {
      expect(describeCron(expression), expression).toBeNull()
    }
  })

  // `*/1` is not `*`, and the difference is not cosmetic. pkg/cron's domStar and
  // dowStar are the literal spelling of the field, and the vixie or-rule turns
  // on them: with both day fields restricted, either one matching fires the
  // schedule. So `0 0 */1 * 1` fires every day and `0 0 * * 1` fires only on
  // mondays. Normalising `*/1` to `*` here - the obvious tidy-up - would make
  // the console describe mondays for a schedule that runs daily.
  it('does not read */1 as a bare star in the day fields', () => {
    expect(describeCron('0 0 * * 1')).toBe('on mondays at 00:00')
    expect(describeCron('0 0 */1 * 1')).toBeNull()
  })

  // Where the list stops being easier to read than the expression. Three is
  // phrased, four falls back.
  it('stops listing past three moments', () => {
    expect(describeCron('0 0,6,12 * * *')).toBe('every day at 00:00, 06:00 and 12:00')
    expect(describeCron('0 0,6,12,18 * * *')).toBeNull()
  })

  // Both day fields restricted is the or-rule, and no short phrase carries it:
  // "on the 1st of the month on mondays" reads as an intersection and means a
  // union. Dropping the sentence is the honest answer.
  it('says nothing when the vixie or-rule is in play', () => {
    expect(describeCron('0 0 1 * 1')).toBeNull()
    expect(describeCron('0 0 1,15 * 1-5')).toBeNull()
  })
})

// Which zone the expression is matched in, and whether the console says so.
//
// pkg/cron.Match reads t.Minute()/t.Hour()/t.Day()/t.Month()/t.Weekday() off
// whatever time.Time it is given, and internal/controlplane/schedule.go gives it
// `time.Now()` - the controlplane host's local zone. That zone is not on the
// wire (types.Schedule has id, name, cron, kind, target and timestamps), so the
// browser cannot compute anything from it. The console's answer is to name the
// clock rather than to guess at it.
describe('whose clock', () => {
  it('flags the phrasings that mean something different in another zone', () => {
    // A named hour, an hour anchored by a step, and a day boundary: all three
    // land somewhere else for a reader in another zone.
    for (const expression of [
      '0 2 * * *',
      '30 2 * * 0',
      '0 */6 * * *',
      '0 6 * * 1-5',
      '0 0 1 * *',
      '*/15 * * * 1-5',
    ]) {
      expect(cronPhrase(expression)?.anchored, expression).toBe(true)
    }
  })

  it('does not flag a rate, which is the same interval in every zone', () => {
    for (const expression of ['* * * * *', '*/5 * * * *', '0 * * * *', '30 * * * *']) {
      expect(cronPhrase(expression)?.anchored, expression).toBe(false)
    }
  })

  it('names one clock, so the two views cannot drift into naming two', () => {
    expect(ZONE_NOTE).toBe('controlplane time')
  })

  // The decision documented at the top of cron.ts, pinned so it cannot be
  // quietly undone. A next-fire time computed in the browser would be computed
  // in the browser's zone, and would be wrong by the offset to the
  // controlplane's - up to thirteen hours, with nothing on the page to
  // contradict it. An operator planning a maintenance window around "next run
  // in 4 hours" when the truth is four days is the worst outcome this feature
  // can produce, and the only safe way to not produce it is to not have the
  // function.
  it('exposes no next-fire calculation at all', () => {
    expect(Object.keys(cronModule).sort()).toEqual([
      'ZONE_NOTE',
      'cronNeverFires',
      'cronPhrase',
      'describeCron',
    ])
  })
})

// Daylight saving.
//
// Nothing in this module reads a clock, which is the property that makes it
// immune to DST - so the two tests here pin that property directly, and then
// demonstrate the hazard it is immune to, which is the controlplane's.
describe('daylight saving', () => {
  const RealDate = globalThis.Date

  afterEach(() => {
    globalThis.Date = RealDate
  })

  // The injected-clock requirement, in the only form a pure function can take
  // it: prove there is no clock to inject. If anything in cron.ts ever reaches
  // for `new Date()` or `Date.now()` - to resolve "the next 02:00", to pick a
  // month's length from the current year - this throws, and it throws before the
  // wrong answer can be rendered.
  it('reads no clock, so no answer here depends on when it was asked', () => {
    globalThis.Date = new Proxy(RealDate, {
      construct() {
        throw new Error('cron.ts must not read a clock')
      },
      get(target, property) {
        if (property === 'now') throw new Error('cron.ts must not read Date.now()')
        return Reflect.get(target, property)
      },
    })

    expect(describeCron('0 2 * * *')).toBe('every day at 02:00')
    expect(describeCron('0 2 * * 0')).toBe('on sundays at 02:00')
    expect(cronPhrase('0 2 * * *')?.anchored).toBe(true)
    expect(cronNeverFires('0 0 30 2 *')).toBe('february has no 30th day')
    expect(cronNeverFires('0 0 29 2 *')).toBeNull()
  })

  // Every wall-clock minute a zone passes through in a fixed 24 real hours,
  // as the controlplane's sweep would see them: Match reads the local hour and
  // minute, so what matters is which local (hour, minute) pairs occur, and how
  // often.
  //
  // Driven from explicit UTC instants rather than from Date.now(), so the answer
  // is the same on every machine and in every CI timezone.
  function wallClockMinutes(startUtc: string, zone: string): string[] {
    const format = new Intl.DateTimeFormat('en-GB', {
      timeZone: zone,
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    })
    const start = RealDate.parse(startUtc)
    const minutes: string[] = []
    for (let i = 0; i < 24 * 60; i++) minutes.push(format.format(new RealDate(start + i * 60_000)))
    return minutes
  }

  const occurrences = (minutes: string[], at: string) => minutes.filter((m) => m === at).length

  // 2026-03-29: the EU spring-forward, 01:00 UTC, where local 02:00 becomes
  // 03:00. A `0 2 * * *` schedule has no 02:00 to match that day, so it does not
  // fire at all - and nothing anywhere reports a schedule that did not run.
  //
  // 2026-10-25: the fall-back, where local 02:00 arrives twice, an hour of real
  // time apart. scheduleDedupeWindow in schedule.go is 45 seconds, so it cannot
  // suppress the second: the schedule fires twice, and a converge or an
  // orchestration run happens once more than the manifest asked for.
  it('skips a wall-clock schedule on the spring-forward day and doubles it on the fall-back', () => {
    const springEu = wallClockMinutes('2026-03-29T00:00:00Z', 'Europe/Amsterdam')
    const autumnEu = wallClockMinutes('2026-10-25T00:00:00Z', 'Europe/Amsterdam')
    const ordinaryEu = wallClockMinutes('2026-06-15T00:00:00Z', 'Europe/Amsterdam')

    expect(occurrences(ordinaryEu, '02:00')).toBe(1)
    expect(occurrences(springEu, '02:00')).toBe(0)
    expect(occurrences(autumnEu, '02:00')).toBe(2)

    // The same on the other side of the atlantic, at different dates and - the
    // part worth keeping in the suite - at a different hour. The EU shifts
    // 03:00 back to 02:00, so 02:00 repeats; the US shifts 02:00 back to 01:00,
    // so 01:00 repeats and 02:00 happens once. Which wall-clock hour a schedule
    // loses or gains depends on the controlplane host's jurisdiction, which is
    // one more thing the browser is not told, and one more reason the console
    // names the clock rather than doing this arithmetic for the operator.
    const springUs = wallClockMinutes('2026-03-08T05:00:00Z', 'America/New_York')
    const autumnUs = wallClockMinutes('2026-11-01T04:00:00Z', 'America/New_York')

    expect(occurrences(springUs, '02:00')).toBe(0)
    expect(occurrences(autumnUs, '01:00')).toBe(2)
    expect(occurrences(autumnUs, '02:00')).toBe(1)
  })

  // And the immunity, which is why the console flags one kind of expression and
  // not the other: a rate is the same number of firings in the same real time
  // whatever the wall clock does around it.
  it('leaves a rate schedule untouched across both transitions', () => {
    const quarterHours = (minutes: string[]) =>
      minutes.filter((m) => [0, 15, 30, 45].includes(Number(m.slice(3)))).length

    for (const day of ['2026-03-29T00:00:00Z', '2026-10-25T00:00:00Z', '2026-06-15T00:00:00Z']) {
      expect(quarterHours(wallClockMinutes(day, 'Europe/Amsterdam')), day).toBe(96)
    }
  })

  // The two findings above, joined to what the page does about them: the
  // expression exposed to the skip and the double is exactly the one the console
  // qualifies, and the one that is immune is exactly the one it leaves alone.
  it('qualifies exactly the expressions the transitions can move', () => {
    expect(cronPhrase('0 2 * * *')?.anchored).toBe(true)
    expect(cronPhrase('*/15 * * * *')?.anchored).toBe(false)
  })
})

// An expression that parses, syncs, and can never match. `0 0 30 2 *` is a
// perfectly legal cron for february 30th: pkg/config validation accepts it,
// pkg/cron parses it, the sweep walks past it every thirty seconds, and no
// event, audit entry or job is ever produced. It is the one failure mode of a
// schedule that nothing in the system reports, which is why the console has to.
describe('cronNeverFires', () => {
  it('names the month and the day that do not exist', () => {
    expect(cronNeverFires('0 0 30 2 *')).toBe('february has no 30th day')
    expect(cronNeverFires('0 0 31 2 *')).toBe('february has no 31st day')
    expect(cronNeverFires('0 0 31 4 *')).toBe('april has no 31st day')
    expect(cronNeverFires('0 0 31 6 *')).toBe('june has no 31st day')
    expect(cronNeverFires('0 0 31 9 *')).toBe('september has no 31st day')
    expect(cronNeverFires('0 0 31 11 *')).toBe('november has no 31st day')
  })

  it('falls back to one sentence when several months and days are involved', () => {
    expect(cronNeverFires('0 0 31 2,4 *')).toBe(
      'no month it is restricted to has any of these days',
    )
    expect(cronNeverFires('0 0 30,31 2 *')).toBe(
      'no month it is restricted to has any of these days',
    )
  })

  // The months are indexed by the cron number directly, because a Date's months
  // are 0-11 and cron's are 1-12 and converting between them is the classic bug
  // in this area. These two cases are the ones that separate the tables: off by
  // one, february's 29 lands on january and january's 31 lands on february, so
  // `0 0 30 2 *` would read as firing and `0 0 31 1 *` as never.
  it('indexes months the way cron numbers them, not the way Date does', () => {
    expect(cronNeverFires('0 0 31 1 *')).toBeNull()
    expect(cronNeverFires('0 0 30 2 *')).not.toBeNull()
    expect(cronNeverFires('0 0 31 12 *')).toBeNull()
    expect(cronNeverFires('0 0 30 4 *')).toBeNull()
  })

  // February the 29th does fire - once every four years. Reporting it as "never"
  // would be the console telling an operator to change a schedule that works,
  // which is the mirror image of the bug this function exists for, and the reason
  // the month table holds 29 rather than 28.
  it('does not call a leap day never', () => {
    expect(cronNeverFires('0 0 29 2 *')).toBeNull()
  })

  // The vixie or-rule again: with both day fields restricted, a day-of-week
  // match fires the schedule on its own, so an impossible day-of-month costs
  // nothing. `0 0 30 2 5` fires on every friday in february.
  it('does not claim never when a day-of-week can fire it anyway', () => {
    expect(cronNeverFires('0 0 30 2 5')).toBeNull()
    expect(cronNeverFires('0 0 31 2 1-5')).toBeNull()
  })

  it('makes no claim about an ordinary schedule, or about one it cannot parse', () => {
    for (const expression of [
      '0 0 * * *',
      '*/15 * * * *',
      '0 0 31 * *',
      '0 0 1 2 *',
      'bad',
      '@daily',
      '0 0x3 * * *',
      '',
    ]) {
      expect(cronNeverFires(expression), expression).toBeNull()
    }
  })

  // The reason this is a table lookup and not a forward search over candidate
  // dates. A search has to answer "how long before giving up", and both answers
  // are wrong: short enough to stay responsive and a real four-yearly leap-day
  // schedule reads as never; long enough to find it and the one expression with
  // no answer is a loop the page waits on. Nothing here iterates over dates, so
  // the impossible case costs the same as any other.
  it('terminates immediately on the impossible case', () => {
    const started = performance.now()
    for (let i = 0; i < 1000; i++) cronNeverFires('0 0 30 2 *')
    expect(performance.now() - started).toBeLessThan(500)
  })
})

// The readings are memoised by the expression string (see memoBySpec), which
// is only safe while the answer is shared read-only and identical to a fresh
// computation. Pinned so a later edit cannot make one caller's mutation, or a
// stale entry, show up on another surface.
describe('memoised readings', () => {
  it('hands every caller the same frozen phrase for the same expression', () => {
    const first = cronPhrase('*/15 * * * *')
    expect(cronPhrase('*/15 * * * *')).toBe(first)
    expect(Object.isFrozen(first)).toBe(true)
  })

  it('keeps answering correctly past the cache bound', () => {
    for (let minute = 0; minute < 60; minute++)
      for (let hour = 0; hour < 6; hour++) cronPhrase(`${minute} ${hour} * * *`)
    expect(cronPhrase('0 2 * * *')).toEqual({ text: 'every day at 02:00', anchored: true })
    expect(cronNeverFires('0 0 30 2 *')).toBe('february has no 30th day')
    expect(cronPhrase('not a cron')).toBeNull()
  })
})
