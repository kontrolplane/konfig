import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'

import { StreamBadge } from './StreamStatus'

const badge = (props: Parameters<typeof StreamBadge>[0]) =>
  renderToStaticMarkup(<StreamBadge {...props} />)

describe('the stream badge', () => {
  // Green, like the dashboard's stream badges for the same stream: the solid
  // primary pill it used to wear made one connection two colours a click apart.
  it('reads live in the success colour', () => {
    const live = badge({ status: 'live', everOpened: true, paused: false })

    expect(live).toContain('live')
    expect(live).toContain('text-success')
  })

  // The pulse is a second signal for a tail that is actually moving, so it is
  // withheld while paused - an open but frozen tail - and under reduced motion.
  it('pulses only while the tail is moving, and only under motion-safe', () => {
    const live = badge({ status: 'live', everOpened: true, paused: false })
    const paused = badge({ status: 'live', everOpened: true, paused: true })
    const dropped = badge({ status: 'reconnecting', everOpened: true, paused: false })

    expect(live).toContain('motion-safe:animate-pulse')
    expect(paused).toContain('paused')
    expect(paused).not.toContain('animate-pulse')
    expect(dropped).not.toContain('animate-pulse')
  })
})
