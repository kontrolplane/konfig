import { describe, it } from 'vitest'
import { writePage, type PageCase } from './harness'
import { reactorKeys } from '@/features/reactors/queries'
import { orchestrationKeys } from '@/features/orchestrations/queries'
import { scheduleKeys } from '@/features/schedules/queries'
import { Layout as Automation } from '@/features/automation/views/Layout'
import { View as Legal } from '@/features/legal/views/View'
import { Terms, Privacy } from '@/features/legal/views/public'
import { View as Documentation } from '@/features/documentation/views/View'

// Writes the console's three prose surfaces to .html for a WebKit render. Not
// an assertion test: the output is looked at. See harness.tsx for why.
//
// These three are grouped because they share one risk. components/Layout.tsx
// deliberately caps nothing, on the reasoning that the console's centre of
// gravity is wide tables - so every prose surface owes itself a measure, and
// these are the only surfaces in the console that are nothing but prose.
const OUT = process.env.AUDIT_OUT ?? '/tmp/konfig-audit'

// Only `.length` is read off these, so the shape is a plausible row rather than
// a full object: what is under audit is what a count does to a nav card, not
// what the list pages render.
const list = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `x-${i}`, name: `x-${i}` }))

const automationLinks = [
  '/automation/orchestrations',
  '/automation/schedules',
  '/events',
  '/orchestration-runs',
  '/documentation',
]

const automation: Omit<PageCase, 'name' | 'width'> = {
  path: '/automation',
  component: Automation,
  destinations: automationLinks,
  seed: (client) => {
    client.setQueryData(reactorKeys.all, list(12))
    client.setQueryData(orchestrationKeys.all, list(7))
    client.setQueryData(scheduleKeys.all, list(148))
  },
}

// The mixed reading: one card answered, one read failed, one never asked. All
// three cards must be the same height and the same shape, because the dash is a
// narrower glyph than a pill and the pill is the thing with padding.
const automationMixed: Omit<PageCase, 'name' | 'width'> = {
  ...automation,
  seed: async (client) => {
    client.setQueryData(reactorKeys.all, list(12))
    await client.prefetchQuery({
      queryKey: orchestrationKeys.all,
      queryFn: () => Promise.reject(new Error('the controlplane is unreachable')),
    })
    // schedules left unseeded: pending.
  },
}

const legal: Omit<PageCase, 'name' | 'width'> = {
  path: '/legal',
  component: Legal,
  // The in-app page renders both documents, so every cross-reference is an
  // in-page anchor rather than a route - but PlaceholderNotice and the header
  // are plain, so nothing else is linked.
  destinations: [],
}

const documentation: Omit<PageCase, 'name' | 'width'> = {
  path: '/documentation',
  component: Documentation,
  // Every link in content.tsx is an `#anchor` into this same page.
  destinations: [],
}

describe('prose page layout', () => {
  it.each([
    ['automation-desktop', automation, undefined],
    ['automation-narrow', automation, 560],
    ['automation-mixed-desktop', automationMixed, undefined],
    ['automation-mixed-narrow', automationMixed, 560],
    ['legal-desktop', legal, undefined],
    ['legal-narrow', legal, 560],
    ['legal-public-terms-desktop', { path: '/legal/terms', component: Terms }, undefined],
    ['legal-public-terms-narrow', { path: '/legal/terms', component: Terms }, 560],
    ['legal-public-privacy-desktop', { path: '/legal/privacy', component: Privacy }, undefined],
    ['documentation-desktop', documentation, undefined],
    ['documentation-narrow', documentation, 560],
  ] as const)('writes %s', async (name, page, width) => {
    await writePage({ ...(page as Omit<PageCase, 'name' | 'width'>), name, width }, OUT)
  })
})
