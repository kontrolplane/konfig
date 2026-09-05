import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'

import type { Agent } from '@/lib/api/types'
import { PatchFlag } from './PatchBadge'

// The fleet list badges hosts that need patching, and the judgement worth pinning
// is what it stays quiet about. A badge on every row buries the two that matter;
// a badge that calls a silent host "up to date" is the console vouching for a
// machine that never answered.

function flag(facts: Record<string, string>): string {
  const agent = { id: 'h', name: 'h', status: 'online', last_seen: '', facts } as Agent
  return renderToStaticMarkup(<PatchFlag agent={agent} />)
}

describe('the fleet-list patch flag', () => {
  it('flags a host with security updates', () => {
    expect(flag({ pending_updates: '9', security_updates: '2' })).toContain('security updates')
  })

  it('flags a host waiting on a reboot', () => {
    expect(flag({ pending_updates: '0', reboot_required: 'true' })).toContain('reboot pending')
  })

  it('says nothing about a host with only ordinary updates', () => {
    // Real, but not worth interrupting a fleet scan for: the patch page is where
    // that is worked through.
    expect(flag({ pending_updates: '4', reboot_required: 'false' })).toBe('')
  })

  it('says nothing about an up-to-date host', () => {
    expect(flag({ pending_updates: '0', security_updates: '0', reboot_required: 'false' })).toBe('')
  })

  // The one that matters: silence here means "nothing to flag", and a host that
  // has reported nothing must not be dressed as one that reported clean.
  it('says nothing about a host that has reported nothing', () => {
    expect(flag({ role: 'web' })).toBe('')
  })
})
