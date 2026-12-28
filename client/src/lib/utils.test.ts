import { describe, expect, it } from 'vitest'

import { cn, relativeTime, relativeUntil } from './utils'
import { subtextClass } from '@/components/typography'

// `cn` is called by every component in the console, and the whole reason it is
// twMerge rather than clsx alone is that the shared components take a caller
// class meant to *override* their own. If the merge stopped happening, a caller
// passing `p-0` to something that ships `p-4` would get both and lose - silently,
// on every surface at once.

describe('cn', () => {
  it('lets a caller class win over the component’s own', () => {
    expect(cn('p-4', 'p-0')).toBe('p-0')
    expect(cn('text-sm text-muted-foreground', 'text-foreground')).toBe('text-sm text-foreground')
  })

  it('keeps classes that do not conflict', () => {
    expect(cn('rounded-xl border', 'mt-4')).toBe('rounded-xl border mt-4')
  })

  // Call sites build class lists with `&&` and ternaries - `tone === 'error' &&
  // '…'` is the idiom throughout List.tsx and SettingsSection.tsx - so falsy
  // entries are the normal case, not an error.
  it('drops the falsy entries conditional call sites produce', () => {
    expect(cn('border', false, undefined, null, '', 'mt-4')).toBe('border mt-4')
  })

  // The two steps index.css adds to the type scale. Unregistered, tailwind-merge
  // took them for colours, and a small primary button's `text-ui` dropped its
  // `text-primary-foreground` - leaving the label the colour of its own fill.
  it('treats the console’s own type steps as sizes, not colours', () => {
    expect(cn('text-primary-foreground', 'text-ui')).toBe('text-primary-foreground text-ui')
    expect(cn('text-muted-foreground', 'text-2xs')).toBe('text-muted-foreground text-2xs')
    expect(cn('text-sm', 'text-ui')).toBe('text-ui')
  })

  it('flattens arrays and objects, which is what clsx is here for', () => {
    expect(cn(['border', 'mt-4'], { 'text-destructive': true, 'text-success': false })).toBe(
      'border mt-4 text-destructive',
    )
  })
})

// The relative time is paired with a full timestamp everywhere it is used (see
// DateTooltip), so its job is to be scannable rather than precise. The
// boundaries are what matter: a converge two minutes ago must not read as "just
// now", one from last year must not read as "400d ago", and a field that never
// arrived must not read as arithmetic.
describe('relativeTime', () => {
  const ago = (ms: number) => relativeTime(new Date(Date.now() - ms).toISOString())

  const SECOND = 1000
  const MINUTE = 60 * SECOND
  const HOUR = 60 * MINUTE
  const DAY = 24 * HOUR

  it('says "just now" for anything inside the last minute', () => {
    expect(ago(0)).toBe('just now')
    expect(ago(20 * SECOND)).toBe('just now')
  })

  it('steps up through minutes, hours and days', () => {
    expect(ago(5 * MINUTE)).toBe('5m ago')
    expect(ago(3 * HOUR)).toBe('3h ago')
    expect(ago(4 * DAY)).toBe('4d ago')
  })

  it('switches to months and years rather than counting days forever', () => {
    expect(ago(60 * DAY)).toBe('2mo ago')
    expect(ago(400 * DAY)).toBe('1y ago')
  })

  // A clock skewed a few seconds into the future is ordinary in a fleet, and an
  // agent that "last reported in -1m" reads as a bug in the console rather than
  // as a clock.
  it('does not read as negative for a slightly future timestamp', () => {
    expect(ago(-30 * SECOND)).toBe('just now')
  })

  // Skew is not always seconds. An agent whose clock is minutes or hours ahead
  // of the controlplane still has to render as something, and "just now" is the
  // only honest reading of an instant that has not happened yet. A deliberately
  // future date cannot be phrased by this function at all - that is why
  // access/invite/View.tsx renders an invitation's expiry as an absolute date.
  it('does not read as negative for a badly skewed clock either', () => {
    expect(ago(-5 * MINUTE)).toBe('just now')
    expect(ago(-3 * HOUR)).toBe('just now')
    expect(ago(-400 * DAY)).toBe('just now')
  })

  // Every unit boundary, in both directions. These are on screen constantly -
  // the fleet list, the agent header and the dashboard all poll - so each one is
  // crossed thousands of times a day, and the reading either side of it has to
  // be the one an operator expects.
  it('crosses every unit boundary where the unit actually changes', () => {
    expect(ago(59 * SECOND)).toBe('just now')
    expect(ago(MINUTE)).toBe('1m ago')

    expect(ago(59 * MINUTE + 59 * SECOND)).toBe('59m ago')
    expect(ago(HOUR)).toBe('1h ago')

    expect(ago(23 * HOUR + 59 * MINUTE)).toBe('23h ago')
    expect(ago(DAY)).toBe('1d ago')

    expect(ago(29 * DAY + 23 * HOUR)).toBe('29d ago')
    expect(ago(30 * DAY)).toBe('1mo ago')

    expect(ago(359 * DAY)).toBe('11mo ago')
    // A month here is 30 days, so a "year" arrives at 360 of them. The
    // approximation is deliberate and harmless because every call site pairs
    // this with the exact instant; what matters is that the unit changes once
    // and stays changed.
    expect(ago(360 * DAY)).toBe('1y ago')
    expect(ago(730 * DAY)).toBe('2y ago')
  })

  // Floors rather than rounds. Rounding overstated age at every boundary at
  // once, and the overstatement crossed into the wrong *unit*: 90 seconds read
  // "2m", 23h40m read "1d", and 345 days read "1y". Reporting a converge as a
  // whole unit older than it is, on a page that refreshes every five seconds, is
  // how an operator comes to distrust the column.
  it('floors to elapsed whole units rather than rounding up into the next one', () => {
    expect(ago(90 * SECOND)).toBe('1m ago')
    expect(ago(31 * SECOND)).toBe('just now')
    expect(ago(23 * HOUR + 40 * MINUTE)).toBe('23h ago')
    expect(ago(29 * DAY + 12 * HOUR)).toBe('29d ago')
    expect(ago(345 * DAY)).toBe('11mo ago')
  })

  // The wire hands this function timestamps that do not exist. `last_run_at`,
  // `last_synced_at` and `orphaned_at` are optional in the generated types and
  // `converged_at` is nullable, so a schedule that has never run, a source that
  // has never synced and an agent that has never converged are all ordinary
  // states - and dashboard/views/View.tsx guards one of them by hand while
  // schedules/views/View.tsx does not. Every one of these used to render
  // arithmetic: "NaNy ago" for an unparseable string, "56y ago" for the epoch,
  // "2025y ago" for Go's zero time. That reads as a broken console rather than
  // as a field nobody filled in.
  it('says "unknown" rather than printing arithmetic for a date it cannot read', () => {
    expect(relativeTime('')).toBe('unknown')
    expect(relativeTime('not a date')).toBe('unknown')
    expect(relativeTime('0001-01-01T00:00:00Z')).toBe('unknown')
    expect(relativeTime('1970-01-01T00:00:00Z')).toBe('unknown')
    expect(relativeTime(null)).toBe('unknown')
    expect(relativeTime(undefined)).toBe('unknown')

    // The shape a JSON null actually arrives in, past a type that claims it
    // cannot: the cast is the point, the same way selector.test.ts casts a null
    // requirement list.
    expect(relativeTime(undefined as unknown as string)).toBe('unknown')
  })

  it('never returns NaN, on any input', () => {
    for (const input of ['', ' ', 'not a date', '2026-13-45T99:99:99Z', '0', 'Infinity']) {
      expect(relativeTime(input)).not.toContain('NaN')
    }
  })

  // §4: index.css lowercases chrome - headings, labels, badges, table heads - and
  // deliberately does not lowercase data. These strings are ours, so they have
  // to be written lowercase to survive landing on either side of that line, and
  // the unit ("m", "h", "mo") must never be a capital that a lowercasing
  // selector would silently rewrite into something else.
  it('speaks in the console’s own voice, so no call site can mangle it', () => {
    const outputs = [
      relativeTime(''),
      ago(0),
      ago(5 * MINUTE),
      ago(3 * HOUR),
      ago(4 * DAY),
      ago(60 * DAY),
      ago(400 * DAY),
    ]

    for (const output of outputs) {
      expect(output).toBe(output.toLowerCase())
      expect(output).toMatch(/^[a-z0-9 ]+$/)
      expect(output).not.toContain('!')
    }
  })
})

// `cn` has to preserve `text-ui`, and the reason is in utils.ts: tailwind-merge
// classifies a `text-*` class by its value, `ui` is not a t-shirt size, so
// without the extension it is filed as a colour and loses the conflict to the
// colour beside it. `subtextClass` is that exact pair, composed through `cn` at
// 62 call sites, so the failure is "the whole console's secondary text renders
// at the wrong size" rather than anything local.
describe('cn and the custom font-size steps', () => {
  it('keeps text-ui when a text colour is composed with it', () => {
    expect(cn('text-ui', 'text-muted-foreground')).toContain('text-ui')
    expect(cn('text-ui', 'text-muted-foreground')).toContain('text-muted-foreground')
    expect(cn(subtextClass)).toContain('text-ui')
    expect(cn(subtextClass, 'text-foreground')).toContain('text-ui')
  })

  // The other half: registering it as a font-size must not stop it conflicting
  // with the other font-size steps, or `cn(subtextClass, 'text-2xs')` would
  // emit two sizes and leave the cascade to decide.
  it('still resolves text-ui against the other size steps, last one winning', () => {
    expect(cn('text-ui', 'text-2xs')).toBe('text-2xs')
    expect(cn('text-2xs', 'text-ui')).toBe('text-ui')
    expect(cn('text-sm', 'text-ui')).toBe('text-ui')
  })

  // The steps that always worked, pinned so a future rename cannot quietly move
  // one of them into the colour group the way `ui` was.
  it('leaves the t-shirt-sized steps alone', () => {
    expect(cn('text-2xs', 'text-muted-foreground')).toContain('text-2xs')
    expect(cn('text-xs', 'text-muted-foreground')).toContain('text-xs')
  })
})

// The future-facing reading for a schedule's next run. Its whole difference from
// relativeTime is direction, so the boundaries are pinned the same way.
describe('relativeUntil', () => {
  const ahead = (ms: number) => relativeUntil(new Date(Date.now() + ms).toISOString())

  it('counts forward in the same steps relativeTime counts back', () => {
    expect(ahead(5 * 60_000)).toBe('in 5m')
    expect(ahead(59 * 60_000)).toBe('in 59m')
    expect(ahead(8 * 3_600_000 + 60_000)).toBe('in 8h')
    expect(ahead(6 * 86_400_000 + 60_000)).toBe('in 6d')
    expect(ahead(400 * 86_400_000)).toBe('in 1y')
  })

  it('rounds a part-minute up rather than saying in 0m', () => {
    expect(ahead(20_000)).toBe('in 1m')
  })

  it('reads an instant already passed as due, and garbage as unknown', () => {
    expect(ahead(-30_000)).toBe('due now')
    expect(relativeUntil(undefined)).toBe('unknown')
    expect(relativeUntil('not a date')).toBe('unknown')
  })
})
