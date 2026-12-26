/**
 * The bars a run outside Repeat went worst in, for its result's Loop action (DECISIONS U142). Pure;
 * apart from `ranking.ts`, which loads with the expanded card: the pill needs this at once.
 */
import type { Timeline } from '../../core/engine'
import { MAX_CORE_BARS, adjacentRuns, withContextBars } from '../../core/history'
import type { GroupOutcome, PassageRange } from '../../core/model/practice'
import { toNumber } from '../../core/music/rational'
import type { MistakePlace } from './types'

/** A group's wrong attacks, and one if it was missed (`strict`: Keep time, where a right key pressed too early is a timing slip). */
function mistakesOf(g: GroupOutcome, strict: boolean): number {
  return (strict ? Math.max(0, g.wrongAttacks - g.earlyAttacks) : g.wrongAttacks) + (g.missed ? 1 : 0)
}

/** The first wrong or missed group of each bar of a pass, in the piece's order (U227): what the overview marks. */
export function mistakePlaces(
  outcomes: readonly GroupOutcome[],
  timeline: Pick<Timeline, 'groups'>,
  strict: boolean,
): MistakePlace[] {
  const places = new Map<number, MistakePlace>()
  for (const g of outcomes) {
    const group = timeline.groups[g.group]
    if (!group || mistakesOf(g, strict) === 0) continue
    const position = toNumber(group.position)
    const known = places.get(group.occ)
    if (!known || position < known.position) places.set(group.occ, { occ: group.occ, position })
  }
  return [...places.values()].sort((a, b) => a.occ - b.occ)
}

/**
 * The roughest passage of a run: each bar weighs its mistakes (`mistakesOf`), and in Memorize one
 * for each group a peek showed (`peeked`); of the runs of
 * adjacent bars with a weight the heaviest (the earlier of equals), cut to its heaviest
 * `MAX_CORE_BARS`, with a context bar on each side where the piece has one. Null when no bar has a
 * weight, or when it would cover every bar of the run anyway.
 */
export function roughPassage(
  outcomes: readonly GroupOutcome[],
  timeline: Pick<Timeline, 'groups'>,
  occurrenceCount: number,
  strict: boolean,
  peeked: ReadonlySet<number> = new Set(),
): PassageRange | null {
  const weights = new Map<number, number>()
  let first = Infinity
  let last = -Infinity
  for (const g of outcomes) {
    const occ = timeline.groups[g.group]?.occ
    if (occ === undefined) continue
    first = Math.min(first, occ)
    last = Math.max(last, occ)
    const weight = mistakesOf(g, strict) + (peeked.has(g.group) ? 1 : 0)
    if (weight > 0) weights.set(occ, (weights.get(occ) ?? 0) + weight)
  }
  let core: PassageRange | null = null
  let heaviest = 0
  for (const bars of adjacentRuns(weights.keys())) {
    const weight = bars.reduce((sum, occ) => sum + weights.get(occ)!, 0)
    if (weight <= heaviest) continue
    heaviest = weight
    core = heaviestWindow(bars, weights)
  }
  if (!core) return null
  const passage = withContextBars(core, occurrenceCount)
  return passage.fromOcc <= first && passage.toOcc >= last ? null : passage
}

/** The heaviest `MAX_CORE_BARS` of adjacent bars (the earliest of equals); all of them when fewer. */
function heaviestWindow(bars: readonly number[], weights: ReadonlyMap<number, number>): PassageRange {
  const size = Math.min(bars.length, MAX_CORE_BARS)
  let best = 0
  let bestWeight = -1
  for (let i = 0; i + size <= bars.length; i++) {
    let weight = 0
    for (let k = i; k < i + size; k++) weight += weights.get(bars[k]!)!
    if (weight > bestWeight) {
      best = i
      bestWeight = weight
    }
  }
  return { fromOcc: bars[best]!, toOcc: bars[best + size - 1]! }
}
