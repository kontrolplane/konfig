import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'

import type { Agent } from '@/lib/api/types'
import { PatchBadge, PatchFlag } from './PatchBadge'
import { toRow } from '../posture'

// The fleet list badges hosts that need patching, and the judgement worth pinning
// is what it stays quiet about. A badge on every row buries the two that matter;
// a badge that calls a silent host "up to date" is the console vouching for a
// machine that never answered.

function flag(facts: Record<string, string>): string {
  const agent = { id: 'h', name: 'h', status: 'online', last_seen: '', facts } as Agent
  return renderToStaticMarkup(<PatchFlag agent={agent} />)
}

// The one that matters: silence here means "nothing to flag", and a host that
// has reported nothing must not be dressed as one that reported clean.
describe('the fleet-list patch flag', () => {
  it('flags a host with security updates', () => {
    expect(flag({ pending_updates: '9', security_updates: '2' })).toContain('security updates')
  })

  it('flags a host waiting on a reboot', () => {
    expect(flag({ pending_updates: '0', reboot_required: 'true' })).toContain('reboot pending')
  })

  // Real, but not worth interrupting a fleet scan for: the patch page is where
  // that is worked through.
  it('says nothing about a host with only ordinary updates', () => {
    expect(flag({ pending_updates: '4', reboot_required: 'false' })).toBe('')
  })

  it('says nothing about an up-to-date host', () => {
    expect(flag({ pending_updates: '0', security_updates: '0', reboot_required: 'false' })).toBe('')
  })

  it('says nothing about a host that has reported nothing', () => {
    expect(flag({ role: 'web' })).toBe('')
  })
})

// The full badge, which is the patch page's and the agent overview's reading
// rather than the fleet list's: it speaks for every state, including the two the
// flag above stays quiet about.
function badge(facts: Record<string, string>): string {
  const agent = { id: 'h', name: 'h', status: 'online', last_seen: '', facts } as Agent
  return renderToStaticMarkup(<PatchBadge row={toRow(agent)} />)
}

describe('the patch posture badge', () => {
  // Every state has a word, so the reading never depends on the colour (§2), and
  // the five words are five different words - "not reported" and "up to date"
  // collapsing into each other is the failure this whole feature guards against.
  it('gives every state its own word', () => {
    const words = {
      security: 'security updates',
      reboot: 'reboot pending',
      pending: 'updates pending',
      clean: 'up to date',
      unknown: 'not reported',
    }

    expect(new Set(Object.values(words)).size).toBe(5)
    expect(badge({ pending_updates: '9', security_updates: '2' })).toContain(words.security)
    expect(badge({ pending_updates: '0', reboot_required: 'true' })).toContain(words.reboot)
    expect(badge({ pending_updates: '3', reboot_required: 'false' })).toContain(words.pending)
    expect(
      badge({ pending_updates: '0', security_updates: '0', reboot_required: 'false' }),
    ).toContain(words.clean)
    expect(badge({ role: 'web' })).toContain(words.unknown)
  })

  // A host that said nothing is neither an alarm nor an all-clear, and the two
  // must not share a variant: `secondary` is the console's "no outcome to
  // report", `success` is "converged clean". This is the assertion that fails if
  // somebody decides silence looks tidier in green.
  it('does not dress a host that reported nothing as one that reported clean', () => {
    const silent = badge({ role: 'web' })
    const clean = badge({ pending_updates: '0', security_updates: '0', reboot_required: 'false' })

    expect(silent).toContain('data-variant="secondary"')
    expect(clean).toContain('data-variant="success"')
    expect(silent).not.toEqual(clean)
  })

  // Through Badge's token-backed variants, never a palette class. index.css
  // records what the hand-written version cost: a warning colour measured at
  // 2.93:1, on the pills reporting whether the fleet was healthy. A raw
  // `text-amber-600` also needs a hand-written dark half, which is how these
  // drift apart from the pages either side of them.
  it('carries no raw palette class in any state', () => {
    const states: Record<string, string>[] = [
      { pending_updates: '9', security_updates: '2' },
      { pending_updates: '0', reboot_required: 'true' },
      { pending_updates: '3', reboot_required: 'false' },
      { pending_updates: '0', security_updates: '0', reboot_required: 'false' },
      { role: 'web' },
    ]

    for (const facts of states) {
      expect(badge(facts)).not.toMatch(
        /(text|bg|border)-(amber|green|red|emerald|yellow|orange|blue|slate|gray|grey)-\d/,
      )
    }
  })
})
