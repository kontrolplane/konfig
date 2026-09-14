import { describe, it } from 'vitest'
import { writePage, type PageCase } from './harness'
import { FleetFlow } from '@/components/FleetFlow'
import { FlowPanel } from '@/components/Flow'
import { Webhook, Zap } from 'lucide-react'

// Flow's stage strip, which the fleet-list audit reported as clipping the
// console's own short labels ("agent" -> "age…"). Rendered on its own so the
// chain is the only thing in the frame.
const OUT = process.env.AUDIT_OUT ?? '/tmp/konfig-audit'

const base: Omit<PageCase, 'name' | 'width'> = {
  path: '/agents',
  component: () => <FleetFlow subject="agents" />,
  destinations: ['/documentation', '/agents', '/events', '/jobs', '/source'],
}

// The pathological label: reactors really passes `webhook <url>` as a stage
// label, which is what broke the nowrap version.
const longLabel = () => (
  <FlowPanel
    label="a fleet event reaches a reactor"
    stages={[
      { label: 'any fleet event', hint: 'event', icon: Zap },
      { label: 'ratelimit-breach-notifier-eu-central-1', icon: Zap, subject: true },
      {
        // The shipped shape: short noun as the label, the url as the hint that
        // wraps. Passing the url as the *label* overran the panel, which is what
        // reactors used to do and what Flow's label comment now rules out.
        label: 'webhook',
        hint: 'https://hooks.internal.kontrolplane.example/services/T0A1B2C3/B4D5E6F7/ratelimit-breach-eu-central-1',
        icon: Webhook,
      },
    ]}
  >
    a reactor turns one fleet event into one action.
  </FlowPanel>
)

describe('flow stage strip', () => {
  it.each([
    ['flow-desktop', undefined],
    ['flow-560', 560],
    ['flow-400', 400],
    ['flow-340', 340],
  ])('writes %s', async (name, width) => {
    await writePage({ ...base, name: name as string, width: width as number | undefined }, OUT)
  })

  it.each([
    ['flow-long-desktop', undefined],
    ['flow-long-560', 560],
  ])('writes %s', async (name, width) => {
    await writePage(
      {
        name: name as string,
        path: '/agents',
        component: longLabel,
        destinations: ['/documentation', '/agents', '/events'],
        width: width as number | undefined,
      },
      OUT,
    )
  })
})
