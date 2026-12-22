import { describe, expect, it } from 'vitest'
import { importFixture } from '../../../tests/unit/import/fixtures'
import { toNumber } from '../music/rational'
import { buildPerformance } from '../playback/performance'

describe('ornaments are resolved (DECISIONS M6)', async () => {
  const model = (await importFixture('ornaments.musicxml')).package.model
  const ornaments = [...(model.ornaments ?? [])].sort((a, b) => a.note - b.note)
  /** Right-hand attacks of bars `from`–`to` in quarters from the start of `from`. */
  const played = (from: number, to = from) => {
    const start = model.occurrences[from]!.start
    const last = model.occurrences[to]!
    const end = {
      n: last.start.n * last.duration.d + last.duration.n * last.start.d,
      d: last.start.d * last.duration.d,
    }
    return buildPerformance(model, { hands: 'none', listenFilter: 'right', sendPedals: false, range: { start, end } })
      .flatMap((e) => (e.kind === 'on' ? [[e.note, (toNumber(e.position) - toNumber(start)) * 4] as const] : []))
      .map(([note, at]) => [note, Math.round(at * 1000) / 1000])
  }

  it('leaves no bar unsupported', () => {
    expect(model.unsupported).toEqual([])
  })

  it('takes neighbors from the key, carried accidentals and printed accidental marks', () => {
    expect(ornaments.map((o) => [o.kind, model.notes[o.note]!.midi, o.pitches])).toEqual([
      ['grace', 72, [71]],
      ['trill', 76, [78]],
      ['mordent', 72, [70]],
      ['inverted-mordent', 72, [74]],
      ['turn', 81, [80, 83]],
      ['grace', 74, [72, 73]],
      ['trill', 71, [73]],
      ['trill', 79, [81]],
    ])
  })

  it('plays a slashed grace note before the beat, or on it at the start of the passage', () => {
    const whole = buildPerformance(model, { hands: 'none', listenFilter: 'right', sendPedals: false })
    expect(whole.flatMap((e) => (e.kind === 'on' ? [[e.note, toNumber(e.position)]] : [])).slice(0, 2)).toEqual([
      [71, 0],
      [72, expect.closeTo(0.0177, 3)],
    ])
    const later = { ...model, ornaments: [{ ...ornaments[0]!, note: ornaments[1]!.note, chord: [ornaments[1]!.note] }] }
    const moved = buildPerformance(later as typeof model, { hands: 'none', listenFilter: 'right', sendPedals: false })
    expect(toNumber(moved.find((e) => e.kind === 'on' && e.note === 71)!.position)).toBeCloseTo(1 - 0.0177, 3)
  })

  it('plays trills, mordents and turns from the main note, unless the file says otherwise', () => {
    const trill = played(1).slice(0, -1)
    expect(trill).toHaveLength(15)
    expect(trill.map(([n]) => n).slice(0, 3)).toEqual([76, 78, 76])
    expect(trill.at(-1)![0]).toBe(76)
    expect(played(2).map(([n]) => n)).toEqual([72, 70, 72, 72, 74, 72, 83, 81, 80, 81])
    expect(played(3)).toEqual([
      [72, 0],
      [73, 0.25],
      [74, 0.5],
      [73, 2],
      [71, 2.5],
      [73, 3],
      [71, 3.5],
    ])
  })

  it('carries a trill over a tie', () => {
    const strokes = played(4, 5)
    expect(strokes.at(-1)).toEqual([79, expect.any(Number)])
    expect(strokes.at(-1)![1]).toBeGreaterThan(7)
  })
})
