/** Ornament notes are accepted, never required (DECISIONS M6). */
import { describe, expect, it } from 'vitest'
import { rat } from '../music/rational'
import type { Ornament } from '../model/score'
import type { NoteSpec } from './testkit'
import { EngineDriver, buildScore } from './testkit'
import { buildTimeline } from './timeline'

const [B4, C5, D5, E5, G5] = [71, 72, 74, 76, 79]

function timeline(notes: readonly NoteSpec[], ornament: (index: (midi: number) => number) => Ornament) {
  const model = buildScore({ notes })
  const index = (midi: number) => model.notes.findIndex((n) => n.midi === midi)
  return buildTimeline({ ...model, ornaments: [ornament(index)] }, { hands: 'both', range: null, multiplier: 1 })
}

const reading = (...args: Parameters<typeof timeline>) =>
  new EngineDriver(timeline(...args), { mode: 'reading', pieceId: 'p', transport: 'free' })

/** Taps `[pitch, ms since the previous tap]`. */
function play(d: EngineDriver, ...taps: readonly (readonly [number, number])[]): void {
  for (const [pitch, after] of taps) d.wait(after).tap(pitch)
}

const TRILL_THEN = (next: number): NoteSpec[] => [
  { at: 0, dur: 1, midi: C5 },
  { at: 1, dur: 1, midi: next },
  { at: 2, dur: 1, midi: G5 },
]
const trill = (index: (midi: number) => number): Ornament => ({
  kind: 'trill',
  note: index(C5),
  pitches: [D5],
  upper: D5,
})
const strokes = Array.from({ length: 6 }, (_, i) => [i % 2 === 0 ? D5 : C5, 110] as const)

describe('ornaments in practice', () => {
  it('a trill of any length, or none, reaches the next note without a mistake', () => {
    for (const taps of [[], strokes]) {
      const d = reading(TRILL_THEN(E5), trill)
      play(d, [C5, 0], ...taps, [E5, 250])
      expect(d.of('wrong')).toEqual([])
      expect(d.state.groupIndex).toBe(2)
    }
  })

  it('a trill on the pitch of the next note does not play that note early', () => {
    const d = reading(TRILL_THEN(D5), trill)
    play(d, [C5, 0], ...strokes)
    expect(d.state.groupIndex).toBe(1)
    play(d, [D5, 340])
    expect(d.state.groupIndex).toBe(2)
    expect(d.of('wrong')).toEqual([])
  })

  it('a trill slower than written is never marked wrong', () => {
    const d = reading(TRILL_THEN(D5), trill)
    play(d, [C5, 0], ...strokes, ...strokes, ...strokes)
    expect(d.of('wrong')).toEqual([])
  })

  it('any other key during the ornament is still wrong', () => {
    const d = reading(TRILL_THEN(E5), trill)
    play(d, [C5, 0], [D5, 110], [B4, 110])
    expect(d.of('wrong').map((e) => e.pitch)).toEqual([B4])
  })

  const GRACE: NoteSpec[] = [
    { at: 0, midi: G5 },
    { at: 1, midi: B4, grace: true },
    { at: 1, midi: C5 },
    { at: 2, midi: B4 },
    { at: 3, midi: G5 },
  ]
  const grace = (index: (midi: number) => number): Ornament => ({
    kind: 'grace',
    note: index(C5),
    chord: [index(C5)],
    pitches: [B4],
    strokes: [[index(B4)]],
    placement: 'on',
    length: rat(1, 16),
  })

  it('a grace note may be played or left out, and never stands in for the next note', () => {
    for (const taps of [[], [[B4, 500] as const]]) {
      const d = reading(GRACE, grace)
      play(d, [G5, 0], ...taps, [C5, 80])
      expect(d.state.groupIndex).toBe(2)
      play(d, [B4, 500])
      expect(d.state.groupIndex).toBe(3)
      expect(d.of('wrong')).toEqual([])
    }
  })

  it('Keep time gives the main note the time its grace note takes', () => {
    const t = timeline(GRACE, grace)
    expect(t.groups[1]!.ornamentLeadSec).toBeCloseTo(0.25)
    const d = new EngineDriver(t, {
      mode: 'scored',
      pieceId: 'p',
      transport: 'strict',
      rhythm: { toleranceMs: 100 },
      prepared: true,
      transportEta: (group, at) => 1000 + group * 1000 - at,
    })
    d.engine.startRunning(d.now)
    d.engine.transportArrived(0, d.now)
    d.tap(G5)
    d.wait(1000)
    d.engine.transportArrived(1, d.now)
    play(d, [B4, 0], [C5, 300])
    expect(d.of('missed')).toEqual([])
    expect(d.of('input-complete')[1]).toMatchObject({ group: 1, onsetOffsetMs: 50 })
  })
})
