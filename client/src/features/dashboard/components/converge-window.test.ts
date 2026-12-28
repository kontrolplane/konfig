import { describe, expect, it } from 'vitest'
import type { ConvergeMark } from '@/components/ConvergeTimeline'
import { admit } from './converge-window'

function mark(id: string, time: string): ConvergeMark {
  return { id, agent: 'a-1', time, changed: 0, failed: 0, skipped: 0, unchanged: 1 }
}

const at = (minute: number) => `2026-08-26T08:${String(minute).padStart(2, '0')}:00Z`

// What the converge panel used to do on every frame, kept as the oracle: push,
// re-sort everything, render the last `max`. The window has to render exactly
// what that did, from a fraction of the memory and work.
function oracle(marks: ConvergeMark[], max: number): string[] {
  const seen = new Set<string>()
  const all: ConvergeMark[] = []
  for (const next of marks) {
    if (seen.has(next.id)) continue
    seen.add(next.id)
    all.push(next)
    all.sort((a, b) => a.time.localeCompare(b.time))
  }
  return all.slice(-max).map((m) => m.id)
}

describe('admit', () => {
  it('keeps marks in time order whatever order they arrive in', () => {
    const marks: ConvergeMark[] = []
    const seen = new Set<string>()
    for (const [id, minute] of [
      ['c', 3],
      ['a', 1],
      ['b', 2],
    ] as const) {
      expect(admit(marks, seen, mark(id, at(minute)), 10)).toBe(true)
    }
    expect(marks.map((m) => m.id)).toEqual(['a', 'b', 'c'])
  })

  it('keeps arrival order among marks with the same time, as the stable sort did', () => {
    const marks: ConvergeMark[] = []
    const seen = new Set<string>()
    admit(marks, seen, mark('first', at(5)), 10)
    admit(marks, seen, mark('second', at(5)), 10)
    admit(marks, seen, mark('earlier', at(1)), 10)
    expect(marks.map((m) => m.id)).toEqual(['earlier', 'first', 'second'])
  })

  it('ignores a replayed event', () => {
    const marks: ConvergeMark[] = []
    const seen = new Set<string>()
    expect(admit(marks, seen, mark('a', at(1)), 10)).toBe(true)
    expect(admit(marks, seen, mark('a', at(1)), 10)).toBe(false)
    expect(marks).toHaveLength(1)
  })

  // The leak this replaces: the array and the set both grew for as long as the
  // tab stayed open.
  it('holds no more than the window, in the array or the set', () => {
    const marks: ConvergeMark[] = []
    const seen = new Set<string>()
    for (let minute = 0; minute < 50; minute++)
      admit(marks, seen, mark(`m${minute}`, at(minute)), 5)
    expect(marks.map((m) => m.id)).toEqual(['m45', 'm46', 'm47', 'm48', 'm49'])
    expect([...seen].sort()).toEqual(['m45', 'm46', 'm47', 'm48', 'm49'])
  })

  it('reports no change for a mark older than a full window, and drops it', () => {
    const marks: ConvergeMark[] = []
    const seen = new Set<string>()
    for (let minute = 10; minute < 15; minute++)
      admit(marks, seen, mark(`m${minute}`, at(minute)), 5)
    // A reconnect replaying an event that was evicted long ago.
    expect(admit(marks, seen, mark('old', at(1)), 5)).toBe(false)
    expect(marks.map((m) => m.id)).toEqual(['m10', 'm11', 'm12', 'm13', 'm14'])
    expect(seen.has('old')).toBe(false)
  })

  it('renders what push, sort and slice rendered', () => {
    // A deterministic shuffle with replays, standing in for a history replay
    // followed by a live tail and a reconnect. An event id always carries the
    // same timestamp, as it does from the controlplane, and no two events share
    // one: with exact ties at the window's edge, a replay of an evicted event
    // can displace an equal-time neighbour where the unbounded set would have
    // ignored it - either is a correct newest-N window, but only one matches
    // this oracle.
    const input: ConvergeMark[] = []
    let seed = 7
    for (let index = 0; index < 400; index++) {
      seed = (seed * 1103515245 + 12345) % 2 ** 31
      const event = seed % 300
      const time = `2026-08-26T08:${String(Math.floor(event / 60)).padStart(2, '0')}:${String(event % 60).padStart(2, '0')}Z`
      input.push(mark(`e${event}`, time))
    }

    const marks: ConvergeMark[] = []
    const seen = new Set<string>()
    for (const next of input) admit(marks, seen, next, 40)
    expect(marks.map((m) => m.id)).toEqual(oracle(input, 40))
  })
})
