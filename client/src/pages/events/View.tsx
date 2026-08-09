import { useEffect, useRef, useState } from 'react'
import { Radio } from 'lucide-react'
import { api } from '@/lib/api'
import type { FleetEvent } from '@/lib/api/types'
import { Badge } from '@/components/ui/badge'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'

// The tail keeps only the most recent events in memory; a live view is not a log.
const MAX_EVENTS = 200

// summarise renders the notable bits of an event's data payload for the list.
function summarise(event: FleetEvent): string {
  const data = event.data ?? {}
  const parts: string[] = []
  for (const key of ['service', 'path', 'mountpoint', 'used_percent', 'status', 'beacon']) {
    if (data[key] !== undefined && data[key] !== '') parts.push(`${key}=${String(data[key])}`)
  }
  return parts.join('  ')
}

export function View() {
  const [events, setEvents] = useState<FleetEvent[]>([])
  const [connected, setConnected] = useState(false)
  const sourceRef = useRef<EventSource | null>(null)

  useEffect(() => {
    // withCredentials sends the Authorization cookie so the stream is org-scoped.
    const source = new EventSource(api.events.historyUrl(MAX_EVENTS), { withCredentials: true })
    sourceRef.current = source

    source.onopen = () => setConnected(true)
    source.onerror = () => setConnected(false)
    source.onmessage = (message) => {
      try {
        const event = JSON.parse(message.data) as FleetEvent
        setEvents((current) => [event, ...current].slice(0, MAX_EVENTS))
      } catch {
        // Ignore keepalive comments and malformed frames.
      }
    }

    return () => source.close()
  }, [])

  return (
    <div>
      <div className="mb-4 flex items-center justify-between">
        <h1 className="text-xl font-semibold">events</h1>
        <Badge variant={connected ? 'default' : 'secondary'} className="gap-1.5">
          <Radio className="size-3" />
          {connected ? 'live' : 'connecting…'}
        </Badge>
      </div>

      <div className="overflow-hidden rounded-xl border bg-card">
        <Table>
          <TableHeader>
            <TableRow className="hover:bg-transparent border-b border-border">
              <TableHead className="w-28">time</TableHead>
              <TableHead className="w-56">event</TableHead>
              <TableHead>agent</TableHead>
              <TableHead>detail</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {events.length === 0 && (
              <TableRow className="hover:bg-transparent">
                <TableCell colSpan={4} className="px-4 py-12">
                  <div className="flex flex-col items-center gap-3 text-center">
                    <div className="flex size-10 items-center justify-center rounded-full bg-muted text-muted-foreground">
                      <Radio className="size-5" />
                    </div>
                    <div className="space-y-1">
                      <p className="font-medium">waiting for events</p>
                      <p className="text-sm text-muted-foreground">
                        agent lifecycle, job returns, state results, and beacons appear here as they
                        happen.
                      </p>
                    </div>
                  </div>
                </TableCell>
              </TableRow>
            )}

            {events.map((event) => (
              <TableRow key={event.id}>
                <TableCell className="px-4 py-2.5 text-muted-foreground tabular-nums">
                  {new Date(event.timestamp).toLocaleTimeString()}
                </TableCell>
                <TableCell className="px-4 py-2.5">
                  <Badge variant="secondary">
                    {event.category}.{event.name}
                  </Badge>
                </TableCell>
                <TableCell className="px-4 py-2.5 font-medium">{event.agent_id ?? ''}</TableCell>
                <TableCell className="px-4 py-2.5 text-muted-foreground">
                  <span className="font-mono text-xs">{summarise(event)}</span>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </div>
  )
}
