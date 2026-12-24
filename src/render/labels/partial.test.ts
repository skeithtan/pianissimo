import { describe, expect, it } from 'vitest'
import { centerY, intersects } from '../geom'
import type { Box, LabelBox } from '../types'
import { layoutLabels, type LabelUnitInput } from './layout'
import { partialBars, partialPlaces } from './partial'

const W = 24
const H = 14
const staves = [
  { index: 0, top: 100, bottom: 140 },
  { index: 1, top: 260, bottom: 300 },
]

/** A chord of noteheads at these heights, top note first. */
function chord(first: number, x: number, ys: readonly number[], occ = 0): LabelUnitInput[] {
  const bar = [occ * 400, (occ + 1) * 400] as const
  return ys.map((y, i) => ({
    notes: [first + i],
    occ,
    staff: 0,
    hand: 'R',
    head: { x, y: y - 5, w: 12, h: 10 },
    x: x + 6,
    bar: [bar[0], bar[1]],
  }))
}

function prepare(units: LabelUnitInput[], marks: Box[] = []) {
  const obstacles = [...units.map((u) => u.head), ...marks]
  const { labels, partial } = layoutLabels({ units, obstacles, staves, labelW: W, labelH: H, fontPx: 12 })
  const layout = { labels: labels.map((l, id): LabelBox => ({ ...l, id })), partial }
  const bars = partialBars(layout)
  /** Where each shown name is. */
  const show = (ids: readonly number[]): Map<number, Box> => {
    const places = new Map([...bars.values()].flatMap((bar) => [...partialPlaces(bar, (id) => ids.includes(id))]))
    return new Map(ids.map((id) => [id, (places.get(id) ?? layout.labels[id]!).box]))
  }
  return { units, obstacles, layout, bars, show }
}

/** The note of the chord whose height a name at `b` is nearest to: beside, above or below, that is how it reads. */
function readsAs(b: Box, units: readonly LabelUnitInput[]): number {
  const off = units.map((u) => Math.abs(centerY(b) - centerY(u.head)))
  return off.indexOf(Math.min(...off))
}

const accidentals = (units: readonly LabelUnitInput[]): Box[] =>
  units.map((u) => ({ x: u.head.x - 10, y: u.head.y - 3, w: 8, h: 16 }))
/** Marks along the right of the chord, with room for one name around `y`. */
const wall = (y: number): Box[] => [
  { x: 113, y: 60, w: 60, h: y - 8 - 60 },
  { x: 113, y: y + 8, w: 60, h: 200 - y },
]
const thirds = [90, 100, 110, 120, 130]

const crowded: [string, LabelUnitInput[], Box[]][] = [
  ['three notes, room for one name by the top', chord(0, 100, [90, 100, 110]), wall(90)],
  ['four notes, room for one name by the bottom', chord(0, 100, [90, 100, 110, 120]), wall(120)],
  ['five notes, room for one name by the bottom', chord(0, 100, thirds), wall(130)],
  ['five notes, room for one name in the middle', chord(0, 100, thirds), wall(110)],
  ['a cluster of seconds', chord(0, 100, [100, 105, 110, 115]), []],
]

describe('partialPlaces', () => {
  it.each(crowded)('keeps any names of %s apart and in pitch order', (_, units, marks) => {
    const { obstacles, bars, show } = prepare(units, [...accidentals(units), ...marks])
    expect(bars.size).toBe(1)
    for (let mask = 1; mask < 2 ** units.length; mask++) {
      const ids = units.map((_, i) => i).filter((i) => mask & (1 << i))
      const boxes = show(ids)
      ids.forEach((id, k) => {
        const b = boxes.get(id)!
        for (const o of obstacles) expect(intersects(b, o), `names ${ids}: ${id} covers a mark`).toBe(false)
        for (const lower of ids.slice(k + 1)) {
          const c = boxes.get(lower)!
          expect(intersects(b, c), `names ${ids}: ${id} and ${lower} meet`).toBe(false)
          expect(centerY(b), `names ${ids}: ${id} above ${lower}`).toBeLessThanOrEqual(centerY(c) + 3)
        }
      })
    }
  })

  it.each([
    ['the top note, beside it', 0, wall(90), 3],
    ['the bottom note, beside it', 4, wall(130), 3],
    ['the top note, right above it', 0, wall(130), H + 1],
  ])('puts the only name of a stacked chord on its own note: %s', (_, only, marks, reach) => {
    const units = chord(0, 100, thirds)
    const { layout, show } = prepare(units, [...accidentals(units), ...marks])
    const off = (b: Box): number => Math.abs(centerY(b) - centerY(units[only]!.head))
    // Among all the names it is in a stack, on another note or far from its own.
    const stacked = layout.labels[only]!.box
    expect(readsAs(stacked, units) !== only || off(stacked) > 2 * H).toBe(true)
    const b = show([only]).get(only)!
    expect(readsAs(b, units)).toBe(only)
    expect(off(b)).toBeLessThanOrEqual(reach)
  })

  it('leaves the chord alone while all its names show', () => {
    const [, units, marks] = crowded[3]!
    const { layout, show } = prepare(units, [...accidentals(units), ...marks])
    const boxes = show(units.map((_, i) => i))
    layout.labels.forEach((l) => expect(boxes.get(l.id)).toEqual(l.box))
  })

  it('takes the room of hidden names beside it', () => {
    // The first chord's names fill the only room beside the second one.
    const ys = [90, 100, 110]
    const units = [...chord(0, 100, ys), ...chord(3, 150, ys)]
    const { layout, show } = prepare(units, [{ x: 163, y: 60, w: 60, h: 120 }])
    const off = (id: number, b: Box): number => Math.abs(centerY(b) - centerY(units[id]!.head))
    expect(off(4, layout.labels[4]!.box)).toBeGreaterThan(H)
    expect(off(4, show([4]).get(4)!)).toBeLessThanOrEqual(1)
    // Shown, they keep it.
    const both = show([0, 1, 2, 4])
    for (const id of [0, 1, 2]) expect(intersects(both.get(id)!, both.get(4)!)).toBe(false)
  })

  it('settles each bar by itself', () => {
    const ys = [90, 100, 110]
    const units = [...chord(0, 370, ys, 0), ...chord(3, 404, ys, 1)]
    const { bars, show } = prepare(units, accidentals(units))
    expect(bars.size).toBeGreaterThan(0)
    for (const ids of [[0], [1], [2], [0, 1], [0, 2], [1, 2]]) {
      const alone = show(ids)
      for (const next of [[3], [4, 5], [3, 4, 5]]) {
        const both = show([...ids, ...next])
        for (const id of ids) {
          expect(both.get(id)).toEqual(alone.get(id))
          for (const other of next) expect(intersects(both.get(id)!, both.get(other)!)).toBe(false)
        }
      }
    }
  })
})
