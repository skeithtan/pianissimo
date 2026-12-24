/**
 * Where a bar's names go when only some of them show (Conditional, tied notes left unnamed, a hint
 * beside them; DECISIONS R22). A stack of names reads by its order, which says nothing once names are
 * missing from it, so the shown names of a crowded chord move beside their own notes, into room that
 * the hidden names of the bar would have taken. The places are part of the prepared layout: a new
 * range moves names without any engraving, and one bar never matters to another.
 */
import { centerY, intersects } from '../geom'
import type { Box, LabelBox, LabelSpot, PartialChord, PreparedLayout } from '../types'

/** One bar's labels, and the chords among them whose names have other places. */
export interface PartialBar {
  readonly labels: readonly LabelBox[]
  readonly chords: readonly PartialChord[]
}

/** The bars of a layout with such chords, by occurrence. */
export function partialBars(layout: Pick<PreparedLayout, 'labels' | 'partial'>): Map<number, PartialBar> {
  const bars = new Map<number, { labels: LabelBox[]; chords: PartialChord[] }>()
  for (const chord of layout.partial ?? []) {
    const { occ } = layout.labels[chord.labels[0]!]!
    const bar = bars.get(occ)
    if (bar) bar.chords.push(chord)
    else bars.set(occ, { labels: [], chords: [chord] })
  }
  if (bars.size) for (const label of layout.labels) bars.get(label.occ)?.labels.push(label)
  return bars
}

/** Two names this close in height read as level. */
const LEVEL_PX = 3
/** Bound on the search; a chord this large keeps the best places found. */
const MAX_STEPS = 2000

/** The places of the shown names that move, by label id; the others stay where the layout has them. */
export function partialPlaces(bar: PartialBar, shown: (label: number) => boolean): Map<number, LabelSpot> {
  const moved = new Map<number, LabelSpot>()
  const visible = bar.labels.filter((l) => shown(l.id))
  if (visible.length === bar.labels.length) return moved
  // Everything starts in its usual place, where nothing meets. Each move keeps that true.
  const boxes = new Map<number, Box>(visible.map((l) => [l.id, l.box]))
  const chords = bar.chords.map((chord) => ({ chord, names: chord.labels.flatMap((id, i) => (shown(id) ? [i] : [])) }))
  const partly = chords.filter(({ chord, names }) => names.length && names.length < chord.labels.length)
  // A note alone reads well above or below too, so it chooses last. A chord with all its names keeps them.
  const alone = chords.filter(({ chord, names }) => names.length === 1 && chord.labels.length === 1)
  for (const { chord, names } of [...partly, ...alone]) {
    const others = [...boxes].filter(([id]) => !chord.labels.includes(id)).map(([, box]) => box)
    const places = cheapest(chord, names, others)
    const usual = (k: number): boolean => places[k] === chord.spots[names[k]!]!.at(-1)
    // Names left together keep the stack as it was: a line from each would cross the others.
    const stacked = names.filter((_, k) => usual(k)).length > 1
    places.forEach((spot, k) => {
      if (stacked && usual(k)) return
      const id = chord.labels[names[k]!]!
      moved.set(id, spot)
      boxes.set(id, spot.box)
    })
  }
  return moved
}

/** The cheapest places for these names of a chord, in pitch order and clear of each other and `others`. */
function cheapest(chord: PartialChord, names: readonly number[], others: readonly Box[]): LabelSpot[] {
  const free = names.map((i) => {
    const spots = chord.spots[i]!
    // The last is its usual place, which is always free.
    return spots.filter((s, k) => k === spots.length - 1 || !others.some((o) => intersects(o, s.box)))
  })
  let best = free.map((spots) => spots.at(-1)!)
  let bestCost = best.reduce((sum, s) => sum + s.cost, 0)
  const picked: LabelSpot[] = []
  let steps = 0
  const visit = (cost: number): void => {
    if (cost >= bestCost || steps++ > MAX_STEPS) return
    const k = picked.length
    if (k === names.length) {
      best = [...picked]
      bestCost = cost
      return
    }
    for (const spot of free[k]!) {
      if (picked.some((p, j) => clash(p, spot, chord.ys[names[k]!]! - chord.ys[names[j]!]!))) continue
      picked.push(spot)
      visit(cost + spot.cost)
      picked.pop()
    }
  }
  visit(0)
  return best
}

/** Whether a lower note's name covers a higher one's, or reads above it. */
function clash(upper: LabelSpot, lower: LabelSpot, below: number): boolean {
  return intersects(upper.box, lower.box) || (below >= 1 && centerY(upper.box) > centerY(lower.box) + LEVEL_PX)
}
