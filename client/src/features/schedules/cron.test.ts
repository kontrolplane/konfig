import { describe, expect, it } from 'vitest'
import { describeCron } from './cron'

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
