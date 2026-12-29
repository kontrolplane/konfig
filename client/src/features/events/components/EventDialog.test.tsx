import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'

import { Dialog } from '@/components/ui/dialog'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { FleetEvent } from '@/lib/api/types'

import { EventDetail } from './EventDialog'

const EVENT = {
  id: '6f1c2a4e-1b2d-4c3e-9f8a-0123456789ab',
  category: 'agent',
  name: 'registered',
  agent_id: 'web-01',
  timestamp: '2026-08-26T08:00:00Z',
  data: {},
} as FleetEvent

// EventDetail rather than EventDialog: DialogContent portals, and a portal does
// not render under renderToStaticMarkup. The Dialog root is context only.
function render(): string {
  return renderToStaticMarkup(
    <TooltipProvider>
      <Dialog open>
        <EventDetail event={EVENT} />
      </Dialog>
    </TooltipProvider>,
  )
}

describe('the event dialog header', () => {
  it('offers to copy the event id, by name', () => {
    expect(render()).toContain('aria-label="copy the event id"')
  })

  // Radix points aria-describedby at DialogDescription, so a button inside it
  // would have its name read into the description every time the dialog opens.
  it('keeps the copy control out of the dialog description', () => {
    const markup = render()
    const start = markup.indexOf('data-slot="dialog-description"')
    expect(start).toBeGreaterThan(-1)
    const description = markup.slice(start, markup.indexOf('</p>', start))

    expect(description).toContain(EVENT.id)
    expect(description).not.toContain('copy the event id')
  })
})
