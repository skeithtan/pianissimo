import { describe, expect, it } from 'vitest'
import { intersects } from '../geom'
import type { Box } from '../types'
import { HINT_CALLOUT_STEPS, countCollisions, layoutLabels, type LabelUnitInput } from './layout'

const staves = [
  { index: 0, top: 100, bottom: 140 },
  { index: 1, top: 200, bottom: 240 },
]
const W = 24
const H = 14

function head(x: number, y: number): Box {
  return { x, y: y - 5, w: 12, h: 10 }
}

function unit(i: number, x: number, y: number, staff = 0): LabelUnitInput {
  return { notes: [i], occ: 0, staff, hand: staff === 0 ? 'R' : 'L', head: head(x, y), x: x + 6 }
}

function run(units: LabelUnitInput[], extra: Box[] = []) {
  const obstacles = [...units.map((u) => u.head), ...extra]
  const res = layoutLabels({ units, obstacles, staves, labelW: W, labelH: H, fontPx: 12 })
  return { res, obstacles }
}

describe('layoutLabels', () => {
  it('places a lone label right of its notehead, vertically centered', () => {
    const { res } = run([unit(0, 100, 120)])
    const l = res.labels[0]!
    expect(l.placement).toBe('right')
    expect(l.box.x).toBe(114)
    expect(l.box.y + l.box.h / 2).toBe(120)
    expect(l.anchor).toBe('start')
    expect(res.failures).toEqual([])
    expect(res.spacingDemand).toBe(1)
  })

  it('never overlaps noteheads, obstacles or other labels in a dense chord', () => {
    const chord = [unit(0, 100, 100), unit(1, 100, 110), unit(2, 100, 120), unit(3, 100, 130), unit(4, 100, 140)]
    const accidentals = chord.map((u) => ({ x: u.head.x - 10, y: u.head.y - 3, w: 8, h: 16 }))
    const { res, obstacles } = run(chord, accidentals)
    expect(res.labels).toHaveLength(5)
    expect(countCollisions(res.labels, obstacles)).toBe(0)
    for (const l of res.labels) for (const o of obstacles) expect(intersects(l.box, o)).toBe(false)
  })

  it('labels each note of a fast run without covering the next notehead', () => {
    const run16 = Array.from({ length: 8 }, (_, i) => unit(i, 100 + i * 18, 120 - (i % 3) * 5))
    const { res, obstacles } = run(run16)
    expect(countCollisions(res.labels, obstacles)).toBe(0)
    expect(res.labels.every((l) => l.notes.length === 1)).toBe(true)
  })

  it('falls back to a callout with a leader and asks for wider spacing when boxed in', () => {
    const u = unit(0, 100, 120)
    const walls: Box[] = [
      { x: 60, y: 60, w: 100, h: 54 },
      { x: 60, y: 126, w: 100, h: 54 },
      { x: 60, y: 114, w: 39, h: 12 },
      { x: 113, y: 114, w: 47, h: 12 },
    ]
    const { res, obstacles } = run([u, unit(1, 140, 120)], walls)
    const l = res.labels[0]!
    expect(l.placement).toBe('callout')
    expect(l.leader).toBeDefined()
    expect(res.failures).toContain(0)
    expect(res.spacingDemand).toBeGreaterThan(1)
    expect(countCollisions(res.labels, obstacles)).toBe(0)
  })

  it('keeps staggered labels nearer their own notehead than a neighbor', () => {
    const chord = [unit(0, 100, 110), unit(1, 100, 120)]
    const { res } = run(chord, [{ x: 70, y: 90, w: 29, h: 50 }])
    for (const [i, l] of res.labels.entries()) {
      if (l.placement !== 'stagger') continue
      const cy = l.box.y + l.box.h / 2
      const own = Math.abs(cy - (chord[i]!.head.y + 5))
      const other = Math.abs(cy - (chord[1 - i]!.head.y + 5))
      expect(own).toBeLessThan(other)
    }
  })

  describe('crowded chords read in pitch order', () => {
    /** Heads at these heights (top first), one staff step = 5 px; `flipped` heads sit left of the stem. */
    const chordAt = (ys: number[], flipped: number[] = []): LabelUnitInput[] =>
      ys.map((y, i) => ({ ...unit(i, flipped.includes(i) ? 88 : 100, y), x: 106 }))
    const dots = (units: LabelUnitInput[]): Box[] => units.map((u) => ({ x: 115, y: u.head.y + 1, w: 3, h: 3 }))
    const accidentals = (units: LabelUnitInput[]): Box[] =>
      units.map((u, i) => ({ x: 76 - (i % 3) * 9, y: u.head.y - 3, w: 8, h: 16 }))
    const roll = (x: number): Box => ({ x, y: 55, w: 4, h: 100 })
    const tempoWord: Box = { x: 85, y: 40, w: 60, h: 19 }

    const opening = chordAt([65, 80, 85, 100], [2])
    const third = chordAt([70, 85, 95, 105])
    const thirds = chordAt([80, 90, 100, 110, 120])
    const cluster = chordAt([100, 105, 110, 115, 120], [1, 3])
    const seconds = chordAt([80, 85, 100, 105, 120], [1, 3])
    const lowCluster = chordAt([90, 115, 120, 125, 130], [2, 4])
    // `own`: there is room for every name to stay nearest its own note.
    const cases: { name: string; units: LabelUnitInput[]; marks: Box[]; own?: boolean }[] = [
      {
        name: 'rolled, dotted, with a second, under a tempo word',
        units: opening,
        marks: [...dots(opening), roll(83), tempoWord],
        own: true,
      },
      { name: 'rolled and dotted, close thirds below', units: third, marks: [...dots(third), roll(94)], own: true },
      { name: 'five notes in thirds', units: thirds, marks: [], own: true },
      { name: 'five notes in thirds, dotted and rolled', units: thirds, marks: [...dots(thirds), roll(94)], own: true },
      { name: 'five-note cluster', units: cluster, marks: [] },
      {
        name: 'five-note cluster with dots, accidentals and a roll',
        units: cluster,
        marks: [...dots(cluster), ...accidentals(cluster), roll(50)],
      },
      { name: 'two seconds and a third, accidentals', units: seconds, marks: accidentals(seconds) },
      { name: 'low cluster with no room on the left', units: lowCluster, marks: [{ x: 0, y: 0, w: 84, h: 300 }] },
      {
        name: 'five notes with no room on either side',
        units: thirds,
        marks: [
          { x: 0, y: 60, w: 98, h: 80 },
          { x: 114, y: 60, w: 100, h: 80 },
        ],
      },
    ]

    const rooms = (['all', 'hints'] as const).flatMap((room) => cases.map((c) => ({ ...c, room })))
    it.each(rooms)('$room: $name', ({ units, marks, own, room }) => {
      const obstacles = [...units.map((u) => u.head), ...marks]
      // The score's notes may arrive in any order.
      const shuffled = [...units.slice(2), ...units.slice(0, 2)].reverse()
      const { labels } = layoutLabels({ units: shuffled, obstacles, staves, labelW: W, labelH: H, fontPx: 12, room })
      const sorted = [...labels].sort((a, b) => a.notes[0]! - b.notes[0]!)
      expect(sorted).toHaveLength(units.length)
      // A hint out of room may cover a neighboring mark, never the notes it names.
      const heads = units.map((u) => u.head)
      expect(countCollisions(sorted, room === 'all' ? obstacles : heads)).toBe(0)
      // From the top, names follow the notes whichever side they are on (3 px reads as level).
      sorted.forEach((l, i) => {
        for (const lower of sorted.slice(i + 1)) {
          expect(l.box.y, `names ${l.notes[0]} and ${lower.notes[0]}`).toBeLessThanOrEqual(lower.box.y + 3)
        }
      })
      if (!own) return
      sorted.forEach((l, i) => {
        const distances = units.map((u) => Math.abs(l.box.y + H / 2 - (u.head.y + 5)))
        expect(distances.indexOf(Math.min(...distances)), `name ${i}`).toBe(i)
        // Beside the chord, not across a barline.
        const outward = l.anchor === 'end' ? Math.min(...units.map((u) => u.head.x)) - (l.box.x + W) : l.box.x - 112
        expect(outward, `name ${i}`).toBeLessThanOrEqual(16)
      })
    })
  })

  it('stacks a boxed-in chord between the staves rather than above all of the music', () => {
    const chord = [105, 115, 125, 135].map((y, i) => unit(i, 100, y))
    const { res } = run(chord, [
      { x: 0, y: 90, w: 98, h: 50 },
      { x: 114, y: 90, w: 100, h: 50 },
    ])
    for (const l of res.labels) {
      expect(l.box.y).toBeGreaterThanOrEqual(140)
      expect(l.box.y + H).toBeLessThanOrEqual(200)
    }
    expect(res.labels.filter((l) => l.leader)).toHaveLength(1)
  })

  it("keeps one hand's stack off the other hand's staff", () => {
    // Five names do not fit between the staves, and the lower staff has a free gap in front of its notes.
    const chord = [100, 110, 120, 130, 140].map((y, i) => unit(i, 100, y))
    const { res } = run(
      [...chord, unit(5, 160, 220, 1)],
      [
        { x: 0, y: 85, w: 98, h: 60 },
        { x: 114, y: 85, w: 100, h: 60 },
      ],
    )
    for (const l of res.labels.slice(0, 5)) expect(l.box.y + H).toBeLessThanOrEqual(200)
  })

  it('keeps a name inside its own bar', () => {
    // The next note's accidental leaves no room on the right; the barline is just left of the note.
    const first: LabelUnitInput = { ...unit(0, 100, 120), bar: [90, 300] }
    const { res } = run([first], [{ x: 118, y: 108, w: 8, h: 24 }])
    expect(res.labels[0]!.box.x).toBeGreaterThanOrEqual(86)
  })

  it('never sets a name closer to the next note than to its own', () => {
    // An accidental takes the left; a dot pushes the name out until it touches the next notehead.
    const { res } = run(
      [unit(0, 100, 120), unit(1, 150, 120)],
      [
        { x: 114, y: 117, w: 9, h: 5 },
        { x: 88, y: 108, w: 8, h: 24 },
      ],
    )
    const name = res.labels[0]!.box
    const level = Math.abs(name.y + H / 2 - 120) < 6
    expect(level && 150 - (name.x + W) < name.x - 112).toBe(false)
  })

  describe("room 'hints' (Labels Off)", () => {
    const hints = (units: LabelUnitInput[], extra: Box[] = []) => {
      const obstacles = [...units.map((u) => u.head), ...extra]
      return {
        res: layoutLabels({ units, obstacles, staves, labelW: W, labelH: H, fontPx: 12, room: 'hints' }),
        obstacles,
      }
    }

    it('lets labels of different groups share space, never within a group', () => {
      // Walls outside leave both chords only the 28 px between them, enough for one group's labels.
      const a = [0, 1, 2].map((i) => ({ ...unit(i, 100, 105 + i * 10), group: 'a' }))
      const b = [3, 4, 5].map((i) => ({ ...unit(i, 140, 105 + (i - 3) * 10), group: 'b' }))
      const { res, obstacles } = hints(
        [...a, ...b],
        [
          { x: 0, y: 0, w: 99, h: 300 },
          { x: 153, y: 0, w: 99, h: 300 },
        ],
      )
      for (const group of [res.labels.slice(0, 3), res.labels.slice(3)]) {
        expect(countCollisions(group, [])).toBe(0)
        for (const l of group) for (const o of obstacles) expect(intersects(l.box, o)).toBe(false)
      }
      expect(countCollisions(res.labels, [])).toBeGreaterThan(0)
    })

    it('gives a played note the place beside it before a held one, which no hint names', () => {
      const held = { ...unit(0, 100, 112), tied: true }
      const { res } = hints([held, unit(1, 100, 120)])
      expect(res.labels[1]!.placement).toBe('right')
    })

    it('puts a boxed-in hint in a callout near the staff, over a mark if it must', () => {
      const u = unit(0, 100, 120)
      // Notation everywhere above and below the staff, as far as the callout searches clear of marks.
      const marks: Box[] = [{ x: 0, y: 0, w: 300, h: 400 }]
      const { res } = hints([u], marks)
      const l = res.labels[0]!
      expect(l.placement).toBe('callout')
      expect(l.leader).toBeDefined()
      // Settles at the first step (just above the staff), not hundreds of px away.
      expect(l.box.y + l.box.h).toBeLessThanOrEqual(100)
      expect(l.box.y).toBeGreaterThan(100 - 2 * H)
    })

    it('searches a few steps clear of marks before covering one', () => {
      const u = unit(0, 100, 120)
      // Everything from 2.5 label heights above the staff down is notation: beside the head, the
      // stacks and the first callout steps are taken; the third step above is free.
      const walls: Box[] = [{ x: 0, y: 100 - 2 - H - H / 2, w: 300, h: 400 }]
      const { res } = hints([u], walls)
      const l = res.labels[0]!
      expect(l.placement).toBe('callout')
      for (const w of walls) expect(intersects(l.box, w)).toBe(false)
      expect(100 - (l.box.y + l.box.h)).toBeLessThanOrEqual(2 + (HINT_CALLOUT_STEPS * H) / 2)
    })
  })
})
