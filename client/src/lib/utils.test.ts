import { describe, expect, it } from 'vitest'

import { cn, relativeTime } from './utils'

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

  it('flattens arrays and objects, which is what clsx is here for', () => {
    expect(cn(['border', 'mt-4'], { 'text-destructive': true, 'text-success': false })).toBe(
      'border mt-4 text-destructive',
    )
  })
})

// The relative time is paired with a full timestamp everywhere it is used (see
// DateTooltip), so its job is to be scannable rather than precise. The
// boundaries are what matter: a converge two minutes ago must not read as "just
// now", and one from last year must not read as "400d ago".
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
})
