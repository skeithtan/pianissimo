/**
 * Collision-aware note-label layout (spec "Persistent score labels", layout paragraph; "Mistake
 * feedback and hints": chord labels never cover noteheads, ledger lines or accidentals).
 *
 * Every label unit (one per graphical notehead) receives a reserved box of the worst-case label
 * size, so revealing labels never reflows the music (DECISIONS R3). Every free position has a cost
 * (`SPOTS`, `faultCost`) and the cheapest wins. From cheap to dear:
 *  1. beside its own notehead, vertically centered (right, then left; small x nudges past dots or
 *     ledger lines) — `right` / `left`;
 *  2. a half-height stagger above/below that still reads as belonging to that notehead —
 *     `stagger`;
 *  3. for a note alone at its onset, directly above or below it; else slightly further out with a
 *     short leader line — `stack`;
 *  4. only when nothing else is free: a callout above/below the staff with a leader (always
 *     succeeds; adds vertical label space) — `callout`. Callouts count as failures that ask the
 *     adapter to widen spacing.
 * A name that would mislead pays more than an ordinary move: level with another note of its chord,
 * nearer a neighboring note than its own, across a barline, or among the other hand's notes.
 *
 * A chord whose names do not all sit cleanly beside their notes is placed as a whole (DECISIONS
 * R21): split between its two sides (`chordSides`), or, when every split misleads, as one stack in
 * pitch order above or below the chord (`chordStack`). Read from the top, the names of a chord keep
 * the order of its notes across both sides.
 * Labels are never omitted or shrunk. Such a chord also gets other places for each name, for when only
 * some of the bar's names show (`partialChords`, DECISIONS R22).
 *
 * With `room: 'hints'` (Labels Off: a tight engraving, DECISIONS R3 revised) only one group's
 * labels show at a time, as temporary hints: a label avoids engraved marks and the labels of its
 * own group (same bar and onset) but not other groups' labels, and its callout or stack searches
 * only near the staff before it settles where it may sit over a neighboring mark, never over the
 * noteheads it names. Tie continuations have no hint, so they never take a played note's place.
 */
import { BoxGrid, type Obstacle, ObstacleGrid, bottom, centerX, centerY, intersects, right } from '../geom'
import type { Box, LabelBox, LabelPlacement, LabelRoom, LabelSpot, PartialChord, StaffGeometry } from '../types'
import type { Hand } from '../../core/model/score'

export interface LabelUnitInput {
  readonly notes: readonly number[]
  readonly occ: number
  readonly staff: number
  readonly hand: Hand
  /** Notehead box (union for a shared notehead). */
  readonly head: Box
  /** Onset x (staff-entry x): heads of one staff with the same x form a column. */
  readonly x: number
  /** Notes sounding together (bar + onset): one hint shows them all. Default: the column. */
  readonly group?: string
  /** Left and right barline x of its measure: a name across one reads as the neighboring bar's. */
  readonly bar?: readonly [number, number]
  /** Held over from a tie: never named by a hint. */
  readonly tied?: boolean
}

export interface LabelLayoutInput {
  readonly units: readonly LabelUnitInput[]
  /** Every engraved mark labels must not cover (noteheads, accidentals, stems, …; not staff lines). */
  readonly obstacles: readonly Obstacle[]
  readonly staves: readonly StaffGeometry[]
  readonly labelW: number
  readonly labelH: number
  readonly fontPx: number
  /** Gap between notehead and label (default 2). */
  readonly gap?: number
  /** 'all' (default): room for every label at once; 'hints': one group at a time (see above). */
  readonly room?: LabelRoom
}

export type LabelDraft = Omit<LabelBox, 'id'>

export interface LabelLayoutResult {
  /** Same order as `units`. */
  readonly labels: readonly LabelDraft[]
  /** Units that needed a callout. */
  readonly failures: readonly number[]
  /**
   * Suggested horizontal spacing factor (≥ 1) that would let failed labels sit beside their
   * notes: the 90th percentile of required / available column gaps. 1 when nothing failed.
   */
  readonly spacingDemand: number
  readonly placements: Readonly<Record<LabelPlacement, number>>
  /** Room 'all': other places for the names of crowded chords, by unit index (`PartialChord`). */
  readonly partial: readonly PartialChord[]
}

interface Candidate {
  readonly box: Box
  readonly placement: LabelPlacement
  readonly anchor: 'start' | 'end' | 'middle'
  readonly leader: boolean
  /** Where the leader starts, when not at the label's own notehead (a stack has one leader). */
  readonly from?: Box
}

/** A notehead and the column it belongs to. */
interface Head extends Box {
  readonly column: string
  readonly staff: number
}

/** What the names of one column are placed against. */
interface Field {
  readonly w: number
  readonly h: number
  readonly gap: number
  readonly hints: boolean
  readonly staves: readonly StaffGeometry[]
  readonly column: string
  readonly staff: number
  /** Every notehead of the column, tied ones included. */
  readonly chord: readonly LabelUnitInput[]
  readonly heads: BoxGrid<Head>
  /** Top and bottom of the music itself: names past it take height from the notes on screen. */
  readonly extent: readonly [number, number]
  /** Engraved marks and the labels already placed that this one may not meet. */
  readonly blocked: (b: Box) => boolean
  /** Labels only: a hint out of room may cover a mark, never another name shown with it. */
  readonly taken: (b: Box) => boolean
}

export function layoutLabels(input: LabelLayoutInput): LabelLayoutResult {
  const { labelW: w, labelH: h, fontPx } = input
  const gap = input.gap ?? 2
  const hints = input.room === 'hints'
  const grid = new ObstacleGrid()
  for (const o of input.obstacles) grid.add(o)
  const heads = new BoxGrid<Head>()
  // Room for every name at once: the labels placed so far.
  const names = new BoxGrid<Placed>()
  for (const u of input.units) heads.add({ ...u.head, column: columnKey(u), staff: u.staff })
  const extent: [number, number] = [Infinity, -Infinity]
  for (const b of [...input.obstacles, ...input.staves.map((s) => ({ y: s.top, h: s.bottom - s.top }))]) {
    extent[0] = Math.min(extent[0], b.y)
    extent[1] = Math.max(extent[1], b.y + b.h)
  }
  // Hints: the labels placed so far in each group (a few boxes each).
  const groups = new Map<string, Box[]>()

  const order = input.units
    .map((_, i) => i)
    .sort((a, b) => {
      const ua = input.units[a]!
      const ub = input.units[b]!
      return ua.x - ub.x || ua.staff - ub.staff || ua.head.y - ub.head.y
    })
  const columnXs = staffColumnXs(input.units)
  const out: (LabelDraft | undefined)[] = new Array(input.units.length)
  const failures: number[] = []
  const ratios: number[] = []
  const placements: Record<LabelPlacement, number> = { right: 0, stagger: 0, left: 0, stack: 0, callout: 0 }
  const crowded: CrowdedColumn[] = []

  for (const [key, all] of columnIndex(input.units, order)) {
    const chord = all.map((i) => input.units[i]!)
    // Hints never name a tied note: its reserved box goes wherever is left.
    const parts = hints ? [all.filter((i) => !input.units[i]!.tied), all.filter((i) => input.units[i]!.tied)] : [all]
    for (const column of parts) {
      if (!column.length) continue
      const units = column.map((i) => input.units[i]!)
      const own = hints ? groupOf(groups, units[0]!.group ?? key) : []
      const taken = (b: Box): boolean => own.some((o) => intersects(o, b))
      const blocked = (b: Box): boolean => grid.hit(b) || !!names.hit(b) || taken(b)
      const field: Field = {
        w,
        h,
        gap,
        hints,
        staves: input.staves,
        column: key,
        staff: chord[0]!.staff,
        chord,
        heads,
        extent,
        blocked,
        taken,
      }
      const placed = placeColumn(units, field)
      // A note alone reads well right above or below too; only a leader line is worth moving it for.
      if (!hints && placed.some((c, k) => (chord.length > 1 ? !levelWith(c.box, units[k]!.head) : c.leader))) {
        const { occ } = units[0]!
        const other = (b: Box): boolean => grid.hit(b) || !!names.hit(b, (o) => o.occ !== occ)
        crowded.push({ column, occ, units, placed, field: { ...field, blocked: other } })
      }
      placed.forEach((c, k) => {
        const i = column[k]!
        const u = units[k]!
        if (c.placement === 'callout') {
          failures.push(i)
          ratios.push(widthRatio(u, columnXs, w, gap))
        }
        if (hints) own.push(c.box)
        else names.add({ ...c.box, occ: u.occ })
        placements[c.placement]++
        out[i] = draft(u, c, fontPx, h)
      })
    }
  }

  // The height the music and all its names take: other places never make the score any taller.
  const reach: [number, number] = [extent[0], extent[1]]
  for (const l of out) {
    reach[0] = Math.min(reach[0], l!.box.y)
    reach[1] = Math.max(reach[1], bottom(l!.box))
  }

  return {
    labels: out as LabelDraft[],
    failures,
    spacingDemand: ratios.length ? Math.max(1, percentile(ratios, 0.9)) : 1,
    placements,
    partial: partialChords(crowded, fontPx, reach),
  }
}

function columnKey(u: LabelUnitInput): string {
  return `${u.staff}|${Math.round(u.x * 2)}`
}

/** Unit indices per column, both in layout order (left to right, then top to bottom). */
function columnIndex(units: readonly LabelUnitInput[], order: readonly number[]): Map<string, number[]> {
  const m = new Map<string, number[]>()
  for (const i of order) {
    const k = columnKey(units[i]!)
    const list = m.get(k)
    if (list) list.push(i)
    else m.set(k, [i])
  }
  for (const list of m.values()) list.sort((a, b) => units[a]!.head.y - units[b]!.head.y)
  return m
}

/** One position relative to a notehead, for either side. */
interface Spot {
  readonly onRight: boolean
  readonly off: number
  /** In label heights. */
  readonly dy: number
  readonly placement: LabelPlacement
  /** Cost of the position itself, before what it would mislead about. */
  readonly cost: number
}

/** Positions beside a notehead, cheapest first (see module doc). */
const SPOTS: readonly Spot[] = [
  ...[0, 3, 6, 10].map((off) => ({ off, dy: 0, cost: off })),
  ...[0, 4].flatMap((off) => [-0.5, 0.5].map((dy) => ({ off, dy, cost: 12 + off }))),
  ...[6, 12, 18, 26].flatMap((off) =>
    [-1, 1, -1.5, 1.5, -2, 2].map((dy) => ({ off, dy, cost: 30 + off + Math.abs(dy) * 14 })),
  ),
]
  .flatMap(({ off, dy, cost }): Spot[] => {
    const placement = dy === 0 ? undefined : Math.abs(dy) < 1 ? 'stagger' : 'stack'
    return [
      { onRight: true, off, dy, placement: placement ?? 'right', cost },
      { onRight: false, off, dy, placement: placement ?? 'left', cost: cost + 1 },
    ]
  })
  .sort((a, b) => a.cost - b.cost)

/** Directly above or below a note alone at its onset: dearer than a stagger, cheaper than a leader line. */
const OVER_COST = 20
/** Past a slur or beam, up to this many label heights away, it needs a leader line. */
const OVER_REACH = 2
const OVER_LEADER_COST = 12
/** A leader line drawn through a mark. */
const CROSSING_COST = 12

/** A name level with another note, out of order, or on a neighbor's note: dearer than any move beside its own. */
const MISLEADING_COST = 64
/** Under this a box only grazes the barline: the reserved box is wider than most names. */
const BAR_SLACK = 4
/** A stack above or below the chord: dearer than an ordinary spread beside it, cheaper than misleading. */
const STACK_COST = 52
/** A name this much nearer another note of its chord than its own is plainly on the wrong note. */
const STRAY_PX = 6
/** One hand's names among the other hand's notes. */
const OTHER_STAFF_COST = 200
/** Names out of pitch order: only when there is truly no other way. */
const DISORDER_COST = 1000
/** Two names this close in height read as level, on opposite sides. */
const LEVEL_PX = 3

function placeColumn(units: readonly LabelUnitInput[], field: Field): Candidate[] {
  const each = placeEach(units, field)
  if (units.length === 1) return each
  const cost = chordCost(units, each, field)
  if (each.every((c) => !c.leader) && !misleads(units, each, field)) return each
  let best = { cost, placed: each }
  const boxedIn = each.some((c) => c.placement === 'callout')
  const sides = chordSides(units, field)
  if (sides && (boxedIn || sides.cost < best.cost)) best = sides
  if (best.cost <= STACK_COST) return best.placed
  const stack = chordStack(units, field, boxedIn && !sides)
  // Separate callouts cannot keep a chord's order, so the stack replaces them whatever it costs.
  return (boxedIn && !sides) || stack.cost < best.cost ? stack.placed : best.placed
}

/** Each name by itself, top note first, in the cheapest free position beside its notehead. */
function placeEach(units: readonly LabelUnitInput[], field: Field): Candidate[] {
  const { w, h, gap } = field
  const mine: Box[] = []
  return units.map((u) => {
    const y0 = centerY(u.head) - h / 2
    let best: Candidate | undefined
    let bestCost = Infinity
    for (const s of SPOTS) {
      if (s.cost >= bestCost) break
      const x = s.onRight ? right(u.head) + gap + s.off : u.head.x - gap - w - s.off
      const b = { x, y: y0 + s.dy * h, w, h }
      if (s.placement === 'stagger' && !nearestOwnHead(b, u, field.chord)) continue
      const cost = s.cost + faultCost(b, u, field)
      if (cost >= bestCost || mine.some((o) => intersects(o, b)) || field.blocked(b)) continue
      best = { box: b, placement: s.placement, anchor: s.onRight ? 'start' : 'end', leader: s.placement === 'stack' }
      bestCost = cost
    }
    // Nothing beside the note is free: wherever the name goes, it asks for wider spacing.
    const placement = best ? 'stack' : 'callout'
    if (field.chord.length === 1) {
      for (let away = 0; away <= OVER_REACH * h; away += h / 2) {
        const base = OVER_COST + away + (away ? OVER_LEADER_COST : 0)
        if (base >= bestCost) break
        for (const y of [u.head.y - gap - h - away, bottom(u.head) + gap + away]) {
          const b = { x: centerX(u.head) - w / 2, y, w, h }
          const line = { x: centerX(u.head) - 1, y: Math.min(bottom(b), bottom(u.head)) + 1, w: 2, h: gap + away - 2 }
          const crosses = away > 0 && field.blocked(line) ? CROSSING_COST : 0
          const cost = base + crosses + faultCost(b, u, field)
          if (cost >= bestCost || field.blocked(b)) continue
          best = { box: b, placement, anchor: 'middle', leader: away > 0 }
          bestCost = cost
        }
      }
    }
    best ??= callout(u, field, mine)
    mine.push(best.box)
    return best
  })
}

/** A place taken in a bar. */
interface Placed extends Box {
  readonly occ: number
}

/** A chord with names away from their notes, and what its other places must avoid. */
interface CrowdedColumn {
  readonly column: readonly number[]
  readonly occ: number
  readonly units: readonly LabelUnitInput[]
  readonly placed: readonly Candidate[]
  readonly field: Field
}

/** How far above or below its chord a name may go, in label heights. */
const PARTIAL_REACH = 5
/** Other places kept for one name, besides its place among all the names. */
const PARTIAL_SPOTS = 6

function levelWith(b: Box, head: Box): boolean {
  return Math.abs(centerY(b) - centerY(head)) <= 1
}

/**
 * Places for the names of crowded chords when only some of them show (DECISIONS R22). A stack
 * reads by its order, which says nothing once names are missing from it, so each name has its own
 * places beside its note, as if the rest of the bar had no names. `partialPlaces` keeps the shown
 * ones apart. None reaches a name or a spot of another bar, so a bar can be settled by itself.
 */
function partialChords(
  crowded: readonly CrowdedColumn[],
  fontPx: number,
  reach: readonly [number, number],
): PartialChord[] {
  const reserved = new BoxGrid<Placed>()
  const names = crowded.flatMap((c) =>
    c.units.map((u) => ({ c, u, free: ownSpots(u, c.field, reach), kept: [] as { spot: Candidate; cost: number }[] })),
  )
  for (let round = 0; round < PARTIAL_SPOTS; round++) {
    for (const n of names) {
      const { occ } = n.c
      for (let next = n.free.shift(); next; next = n.free.shift()) {
        if (reserved.hit(next.spot.box, (o) => o.occ !== occ)) continue
        reserved.add({ ...next.spot.box, occ })
        n.kept.push(next)
        break
      }
    }
  }
  let at = 0
  return crowded.map(({ column, units, placed, field }) => ({
    labels: column,
    ys: units.map((u) => centerY(u.head)),
    spots: units.map((u, k) => {
      // Its place among all the names, with a leader of its own: the last resort.
      const all = placed[k]!
      const level = levelWith(all.box, u.head)
      const home: Candidate = { box: all.box, placement: all.placement, anchor: all.anchor, leader: !level }
      const away = Math.max(0, sideGap(all.box, u.head) - field.gap)
      const cost = besideCost(all.box, u, away, field) + (level ? 0 : 20)
      return [...names[at++]!.kept, { spot: home, cost }].map(({ spot, cost }): LabelSpot => {
        const { box, tx, ty, anchor, leader } = draft(u, spot, fontPx, field.h)
        return { box, tx, ty, anchor, ...(leader ? { leader } : {}), cost }
      })
    }),
  }))
}

/** Free places for one name of a chord by itself, cheapest first. */
function ownSpots(
  u: LabelUnitInput,
  field: Field,
  reach: readonly [number, number],
): { spot: Candidate; cost: number }[] {
  const { w, h, gap, chord } = field
  const y0 = centerY(u.head) - h / 2
  const out: { spot: Candidate; cost: number }[] = []
  const add = (spot: Candidate, base: number): boolean => {
    if (u.bar && Math.max(u.bar[0] - spot.box.x, right(spot.box) - u.bar[1]) > BAR_SLACK) return false
    if (spot.box.y < reach[0] || bottom(spot.box) > reach[1] || field.blocked(spot.box)) return false
    const fault = faultCost(spot.box, u, field)
    if (fault >= MISLEADING_COST) return false
    out.push({ spot, cost: base + fault })
    return true
  }
  // One per side and height: the same place a few pixels further out is no other choice.
  const rows = new Set<number>()
  for (const s of SPOTS) {
    const row = s.onRight ? s.dy : s.dy + 100
    if (rows.size === PARTIAL_SPOTS - 1) break
    if (rows.has(row)) continue
    const x = s.onRight ? right(u.head) + gap + s.off : u.head.x - gap - w - s.off
    const spot = { box: { x, y: y0 + s.dy * h, w, h }, placement: s.placement }
    const free = add({ ...spot, anchor: s.onRight ? 'start' : 'end', leader: s.placement === 'stack' }, s.cost)
    if (free) rows.add(row)
  }
  // Above the top note, or below the bottom one, a name can only be that note's, even past a beam.
  const x = centerX(u.head) - w / 2
  const over = (yAt: (away: number) => number): void => {
    for (let away = 0, found = false; away <= PARTIAL_REACH * h && !found; away += h / 2) {
      const spot = { box: { x, y: yAt(away), w, h }, placement: 'stack', anchor: 'middle', leader: away > 0 } as const
      if (add(spot, OVER_COST + away + (away ? OVER_LEADER_COST : 0))) found = true
    }
  }
  if (chord.every((o) => o.head.y >= u.head.y)) over((away) => u.head.y - gap - h - away)
  if (chord.every((o) => o.head.y <= u.head.y)) over((away) => bottom(u.head) + gap + away)
  return out.sort((a, b) => a.cost - b.cost)
}

/** What a name at `b` would mislead about, by itself: 0 beside its own note, inside its own bar. */
function faultCost(b: Box, u: LabelUnitInput, field: Field): number {
  let cost = 0
  if (u.bar) {
    const over = Math.max(u.bar[0] - b.x, right(b) - u.bar[1])
    if (over > BAR_SLACK) cost += 6 + over
  }
  // By a hair it still reads right, with its leader; by most of a staff space it names another note.
  const stray = strayPx(b, u, field.chord)
  if (stray >= 0) cost += MISLEADING_COST * Math.min(1, (stray + 1) / STRAY_PX)
  if (readsAsOtherStaff(b, u.head, field)) cost += OTHER_STAFF_COST
  if (readsAsNeighbor(b, u, field)) cost += MISLEADING_COST
  return cost
}

/** Whether a name is nearer its own notehead than any other head in its column. */
function nearestOwnHead(b: Box, self: LabelUnitInput, chord: readonly LabelUnitInput[]): boolean {
  return strayPx(b, self, chord) < 0
}

/** How much nearer a name is, in height, to another head of its column than to its own; negative when it is not. */
function strayPx(b: Box, self: LabelUnitInput, chord: readonly LabelUnitInput[]): number {
  const cy = centerY(b)
  const own = Math.abs(centerY(self.head) - cy)
  return chord.reduce((px, u) => (u === self ? px : Math.max(px, own - Math.abs(centerY(u.head) - cy))), -Infinity)
}

/** Whether names at `b` for a note at `from` sit on another staff, or nearer a notehead of it than to `from`. */
function readsAsOtherStaff(b: Box, from: Box, field: Field): boolean {
  const on = (q: Box, s: StaffGeometry): boolean => q.y < s.bottom && bottom(q) > s.top
  if (field.staves.some((s) => s.index !== field.staff && on(b, s) && !on(from, s))) return true
  const own = heightGap(b, from)
  if (own <= 0) return false
  const near = { x: b.x, y: b.y - own, w: b.w, h: b.h + 2 * own }
  return !!field.heads.hit(near, (head) => head.staff !== field.staff && heightGap(b, head) < own)
}

function heightGap(a: Box, b: Box): number {
  return Math.max(0, b.y - bottom(a), a.y - bottom(b))
}

/** Whether another onset's notehead is level with a name and closer to it than its own notehead. */
function readsAsNeighbor(b: Box, u: LabelUnitInput, field: Field): boolean {
  const own = sideGap(b, u.head)
  if (own <= 0) return false
  const cy = centerY(b)
  const reach = Math.max(6, Math.abs(cy - centerY(u.head)))
  const near = { x: b.x - own, y: cy - reach, w: b.w + 2 * own, h: 2 * reach }
  return !!field.heads.hit(
    near,
    (head) => head.column !== field.column && Math.abs(centerY(head) - cy) <= reach && sideGap(b, head) < own - 0.5,
  )
}

function sideGap(a: Box, b: Box): number {
  return Math.max(0, b.x - right(a), a.x - right(b))
}

/** Pairs of names that read in the opposite order of their notes, on either side of the chord. */
function outOfOrder(units: readonly LabelUnitInput[], boxOf: (i: number) => Box | undefined): number {
  let n = 0
  for (let i = 0; i < units.length; i++) {
    const upper = boxOf(i)
    if (!upper) continue
    for (let j = i + 1; j < units.length; j++) {
      const lower = boxOf(j)
      if (!lower || centerY(units[j]!.head) - centerY(units[i]!.head) < 1) continue
      if (centerY(upper) > centerY(lower) + LEVEL_PX) n++
    }
  }
  return n
}

function misleads(units: readonly LabelUnitInput[], placed: readonly Candidate[], field: Field): boolean {
  return outOfOrder(units, (i) => placed[i]!.box) > 0 || placed.some((c, i) => faultCost(c.box, units[i]!, field) > 0)
}

/** Cost of one name beside its chord: how far from level, how far out, and what it misleads about. */
function besideCost(b: Box, u: LabelUnitInput, off: number, field: Field): number {
  return Math.abs(centerY(b) - centerY(u.head)) + off + faultCost(b, u, field)
}

function chordCost(units: readonly LabelUnitInput[], placed: readonly Candidate[], field: Field): number {
  let cost = DISORDER_COST * outOfOrder(units, (i) => placed[i]!.box)
  placed.forEach((c, i) => {
    const u = units[i]!
    cost += besideCost(c.box, u, Math.max(0, sideGap(c.box, u.head) - field.gap), field) + (c.leader ? 20 : 0)
  })
  return cost
}

/** Chords up to this size try every split of their labels between the two sides. */
const MAX_SPLIT_NOTES = 5
/** Kept short: a name further out can cross the barline and read as the neighboring bar. */
const CHORD_OFFSETS = [0, 3, 6, 10, 14]
/** Vertical nudges of one side's labels together, in label heights, nearest first. */
const CHORD_NUDGES = [0, 0.25, -0.25, 0.5, -0.5, 0.75, -0.75, 1, -1, 1.5, -1.5, 2, -2]

interface ChordSide {
  readonly cost: number
  readonly boxes: ReadonlyMap<number, Box>
}

/**
 * Names of a chord beside it: the split between right and left, and the height of each side, that
 * cost least. Each side is one column in pitch order. Undefined when no split is free of marks.
 */
function chordSides(units: readonly LabelUnitInput[], field: Field): { cost: number; placed: Candidate[] } | undefined {
  const all = 2 ** units.length - 1
  const alternate = units.reduce((mask, _, i) => (i % 2 ? mask : mask | (1 << i)), 0)
  const masks =
    units.length <= MAX_SPLIT_NOTES
      ? Array.from({ length: all + 1 }, (_, i) => all - i)
      : [all, 0, alternate, all - alternate]
  let best: { cost: number; right: ChordSide; left: ChordSide } | undefined
  for (const mask of masks) {
    const rights = chordSide(units, mask, true, field, best?.cost ?? Infinity)
    if (!rights.length) continue
    const lefts = chordSide(units, all - mask, false, field, (best?.cost ?? Infinity) - rights[0]!.cost)
    for (const r of rights) {
      for (const l of lefts) {
        const cost = r.cost + l.cost
        if (best && cost >= best.cost) break
        const crossed = outOfOrder(units, (i) => r.boxes.get(i) ?? l.boxes.get(i)) * DISORDER_COST
        if (!best || cost + crossed < best.cost) best = { cost: cost + crossed, right: r, left: l }
      }
    }
  }
  if (!best) return undefined
  const { cost, right: r, left: l } = best
  const placed = units.map((u, i) => {
    const onRight = r.boxes.has(i)
    return chordCandidate((onRight ? r : l).boxes.get(i)!, u, field, onRight)
  })
  return { cost, placed }
}

/** The free heights, cheapest first and under `limit`, for the names in `mask` on one side of a chord. */
function chordSide(
  units: readonly LabelUnitInput[],
  mask: number,
  onRight: boolean,
  field: Field,
  limit: number,
): ChordSide[] {
  const { w, h, gap, chord } = field
  const members = units.map((_, i) => i).filter((i) => mask & (1 << i))
  if (!members.length) return limit > 0 ? [{ cost: 0, boxes: new Map() }] : []
  const edge = onRight
    ? Math.max(...chord.map((u) => right(u.head))) + gap
    : Math.min(...chord.map((u) => u.head.x)) - gap - w
  const centers = spread(
    members.map((i) => centerY(units[i]!.head)),
    h,
  )
  const apart = (nudge: number): number =>
    members.reduce((sum, i, k) => sum + Math.abs(centers[k]! + nudge * h - centerY(units[i]!.head)), 0)
  const out: ChordSide[] = []
  for (const nudge of CHORD_NUDGES) {
    let best: ChordSide | undefined
    for (const off of CHORD_OFFSETS) {
      const least = Math.min(limit, best?.cost ?? Infinity)
      if (apart(nudge) + off * members.length >= least) continue
      const boxes = centers.map((cy) => ({ x: onRight ? edge + off : edge - off, y: cy + nudge * h - h / 2, w, h }))
      const cost = members.reduce((sum, i, k) => sum + besideCost(boxes[k]!, units[i]!, off, field), 0)
      if (cost >= least || boxes.some(field.blocked)) continue
      best = { cost, boxes: new Map(members.map((i, k) => [i, boxes[k]!])) }
    }
    if (best) out.push(best)
  }
  return out.sort((a, b) => a.cost - b.cost)
}

function chordCandidate(b: Box, u: LabelUnitInput, field: Field, onRight: boolean): Candidate {
  const level = Math.abs(centerY(b) - centerY(u.head)) <= 1
  const leader = !level && !nearestOwnHead(b, u, field.chord)
  return {
    box: b,
    placement: level ? (onRight ? 'right' : 'left') : leader ? 'stack' : 'stagger',
    anchor: onRight ? 'start' : 'end',
    leader,
  }
}

/** Centers at least `gap` apart, in order, moved as little as possible from `ys` (ascending). */
function spread(ys: readonly number[], gap: number): number[] {
  // Runs that would touch merge into one, centered on what its members want.
  const runs: { sum: number; n: number }[] = []
  ys.forEach((y, i) => {
    let run = { sum: y - i * gap, n: 1 }
    for (let last = runs.at(-1); last && last.sum / last.n > run.sum / run.n; last = runs.at(-1)) {
      runs.pop()
      run = { sum: last.sum + run.sum, n: last.n + run.n }
    }
    runs.push(run)
  })
  return runs.flatMap((r) => Array.from({ length: r.n }, () => r.sum / r.n)).map((y, i) => y + i * gap)
}

/** Hints: a stack looks this far from its chord, in label heights, for a place clear of marks. */
const HINT_STACK_REACH = 5
/** Cost of each px a stack rises above, or drops below, all of the music. */
const PAST_WEIGHT = 1

/**
 * The names of a chord in one stack above or below it, in pitch order, with one leader to the
 * chord: nothing in it is level with a note, so its order alone says which name is which. It takes
 * the nearest clear place. A hint that finds none nearby may cover a mark, then a neighboring
 * note, never a note it names. `callouts`: nothing beside the chord was free.
 */
function chordStack(
  units: readonly LabelUnitInput[],
  field: Field,
  callouts: boolean,
): { cost: number; placed: Candidate[] } {
  const { w, h, gap, chord } = field
  const top = chord.reduce((a, u) => (u.head.y < a.head.y ? u : a))
  const low = chord.reduce((a, u) => (bottom(u.head) > bottom(a.head) ? u : a))
  const tall = units.length * h
  const at = (up: boolean, away: number, dx: number): Box => {
    const head = (up ? top : low).head
    return { x: centerX(head) - w / 2 + dx, y: up ? head.y - gap - tall - away : bottom(head) + gap + away, w, h: tall }
  }
  const find = (reach: number, blocked: (b: Box) => boolean): { box: Box; up: boolean; cost: number } | undefined => {
    let best: { box: Box; up: boolean; cost: number } | undefined
    for (let away = 0; away <= reach && away / 2 < (best?.cost ?? Infinity); away += h / 4) {
      for (const up of [true, false]) {
        for (const dx of [0, -w / 4, w / 4, -w / 2, w / 2]) {
          const b = at(up, away, dx)
          const bar = units[0]!.bar
          const over = bar ? Math.max(0, bar[0] - b.x - BAR_SLACK, right(b) - bar[1] - BAR_SLACK) : 0
          const past = Math.max(0, field.extent[0] - b.y, bottom(b) - field.extent[1])
          const near = away / 2 + Math.abs(dx) / 2 + over + past * PAST_WEIGHT
          if (near >= (best?.cost ?? Infinity)) continue
          const cost = near + (readsAsOtherStaff(b, (up ? top : low).head, field) ? OTHER_STAFF_COST : 0)
          if (cost < (best?.cost ?? Infinity) && !blocked(b)) best = { box: b, up, cost }
        }
      }
    }
    return best
  }
  const found =
    find(field.hints ? HINT_STACK_REACH * h : 200 * h, field.blocked) ??
    find(HINT_STACK_REACH * h, (b) => field.taken(b) || !!field.heads.hit(b)) ??
    find(200 * h, field.taken)!
  const nearest = found.up ? units.length - 1 : 0
  const from = (found.up ? top : low).head
  const placed = units.map((_, i): Candidate => ({
    box: { x: found.box.x, y: found.box.y + i * h, w, h },
    placement: callouts ? 'callout' : 'stack',
    anchor: 'middle',
    leader: i === nearest,
    from,
  }))
  return { cost: STACK_COST + found.cost, placed }
}

/** Hint callouts search this many half-label steps clear of engraved marks, then may cover them. */
export const HINT_CALLOUT_STEPS = 4

/**
 * Callout above (upper half of the staff) or below the staff, searching outward until free. A
 * hint's looks only `HINT_CALLOUT_STEPS` steps out; past that it takes the nearest place clear of
 * its own group's labels, even over a neighboring mark (the paper halo keeps it legible).
 */
function callout(u: LabelUnitInput, field: Field, mine: readonly Box[]): Candidate {
  const { w, h, gap, hints } = field
  const staff = field.staves.find((s) => s.index === u.staff)
  const above = staff ? centerY(u.head) <= (staff.top + staff.bottom) / 2 : true
  const start = above
    ? Math.min(u.head.y, staff?.top ?? u.head.y) - gap - h
    : Math.max(bottom(u.head), staff?.bottom ?? 0) + gap
  const at = (step: number, dx: number): Box => ({
    x: centerX(u.head) - w / 2 + dx,
    y: above ? start - step * (h / 2) : start + step * (h / 2),
    w,
    h,
  })
  const own = (b: Box): boolean => mine.some((o) => intersects(o, b))
  const result = (box: Box): Candidate => ({ box, placement: 'callout', anchor: 'middle', leader: true })
  for (let step = 0; step <= (hints ? HINT_CALLOUT_STEPS : 400); step++) {
    for (const dx of hints ? [0, -w / 2, w / 2] : [0, -w / 2, w / 2, -w, w]) {
      const b = at(step, dx)
      if (!own(b) && !field.blocked(b)) return result(b)
    }
  }
  if (!hints) return result(at(400, 0))
  let step = 0
  while ((own(at(step, 0)) || field.taken(at(step, 0))) && step < 400) step++
  return result(at(step, 0))
}

function groupOf(groups: Map<string, Box[]>, key: string): Box[] {
  let list = groups.get(key)
  if (!list) {
    list = []
    groups.set(key, list)
  }
  return list
}

function draft(u: LabelUnitInput, c: Candidate, fontPx: number, h: number): LabelDraft {
  const b = c.box
  const baseline = b.y + (h + fontPx * 0.7) / 2
  const tx = c.anchor === 'start' ? b.x + 1 : c.anchor === 'end' ? b.x + b.w - 1 : b.x + b.w / 2
  const base = {
    notes: u.notes,
    occ: u.occ,
    staff: u.staff,
    hand: u.hand,
    box: b,
    tx,
    ty: baseline,
    placement: c.placement,
    anchor: c.anchor,
  }
  return c.leader ? { ...base, leader: leaderLine(c.from ?? u.head, b, c) } : base
}

/** Leader from the notehead edge to the nearest label edge. */
function leaderLine(head: Box, b: Box, c: Candidate): readonly [number, number, number, number] {
  const hy = centerY(head)
  if (c.anchor === 'middle') {
    const hx = head.x + head.w / 2
    const above = b.y + b.h <= head.y
    return above ? [hx, head.y - 1, b.x + b.w / 2, b.y + b.h] : [hx, head.y + head.h + 1, b.x + b.w / 2, b.y]
  }
  if (c.anchor === 'start') return [head.x + head.w + 0.5, hy, b.x, centerY(b)]
  return [head.x - 0.5, hy, b.x + b.w, centerY(b)]
}

/** Sorted distinct column x per staff. */
function staffColumnXs(units: readonly LabelUnitInput[]): Map<number, number[]> {
  const m = new Map<number, Set<number>>()
  for (const u of units) {
    let set = m.get(u.staff)
    if (!set) {
      set = new Set()
      m.set(u.staff, set)
    }
    set.add(Math.round(u.x * 2) / 2)
  }
  return new Map([...m].map(([k, v]) => [k, [...v].sort((a, b) => a - b)]))
}

/** Column gap needed for a right label divided by the gap available to the next column on the staff. */
function widthRatio(u: LabelUnitInput, columnXs: Map<number, number[]>, w: number, gap: number): number {
  const xs = columnXs.get(u.staff) ?? []
  let lo = 0
  let hi = xs.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (xs[mid]! <= u.x + 0.5) lo = mid + 1
    else hi = mid
  }
  const next = xs[lo]
  if (next === undefined) return 1.25
  const needed = u.head.w + 2 * gap + w + u.head.w / 2
  return Math.min(3, needed / Math.max(1, next - u.x))
}

function percentile(values: readonly number[], p: number): number {
  const s = [...values].sort((a, b) => a - b)
  return s[Math.min(s.length - 1, Math.floor(p * (s.length - 1)))] ?? 1
}

/** Count of label boxes overlapping each other or an obstacle (0 for a valid layout). */
export function countCollisions(labels: readonly Pick<LabelBox, 'box'>[], obstacles: readonly Obstacle[]): number {
  const grid = new ObstacleGrid()
  for (const o of obstacles) grid.add(o)
  let n = 0
  for (const l of labels) {
    if (grid.hit(l.box)) n++
    grid.add(l.box)
  }
  return n
}
