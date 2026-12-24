/**
 * Collision-aware note-label layout (spec "Persistent score labels", layout paragraph; "Mistake
 * feedback and hints": chord labels never cover noteheads, ledger lines or accidentals).
 *
 * Every label unit (one per graphical notehead) receives a reserved box of the worst-case label
 * size, so revealing labels never reflows the music (DECISIONS R3). Preference order per unit:
 *  1. beside its own notehead, vertically centered (right, then left; small x nudges past dots or
 *     ledger lines) — `right` / `left`;
 *  2. a half-height stagger above/below that still reads as belonging to that notehead —
 *     `stagger`;
 *  3. a compact stack slightly further out with a short leader line — `stack`;
 *  4. a callout above/below the staff with a leader (always succeeds; adds vertical label
 *     space) — `callout`. Callouts count as failures that ask the adapter to widen spacing.
 * Labels are never omitted or shrunk.
 *
 * A chord where any note would need 3 or 4 is placed as a group instead (`chordLabels`): the labels
 * on each side keep the pitch order of their notes and stay as level with them as the marks allow.
 *
 * With `room: 'hints'` (Labels Off: a tight engraving, DECISIONS R3 revised) only one group's
 * labels show at a time, as temporary hints: a label avoids engraved marks and the labels of its
 * own group (same bar and onset) but not other groups' labels, and its callout searches only a
 * few steps clear of the marks before it settles where it may sit over a neighboring mark.
 */
import { type Obstacle, ObstacleGrid, bottom, centerY, intersects, right } from '../geom'
import type { Box, LabelBox, LabelPlacement, LabelRoom, StaffGeometry } from '../types'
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
}

interface Candidate {
  readonly box: Box
  readonly placement: LabelPlacement
  readonly anchor: 'start' | 'end' | 'middle'
  readonly leader: boolean
}

export function layoutLabels(input: LabelLayoutInput): LabelLayoutResult {
  const { labelW: w, labelH: h, fontPx } = input
  const gap = input.gap ?? 2
  const hints = input.room === 'hints'
  const grid = new ObstacleGrid()
  for (const o of input.obstacles) grid.add(o)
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

  for (const column of columnIndex(input.units, order).values()) {
    const units = column.map((i) => input.units[i]!)
    const first = units[0]!
    const own = hints ? groupOf(groups, first.group ?? columnKey(first)) : []
    const mine: Box[] = []
    const taken = (b: Box): boolean => own.some((o) => intersects(o, b)) || mine.some((o) => intersects(o, b))
    const blocked = (b: Box): boolean => grid.hit(b) || taken(b)
    let placed: Candidate[] = []
    for (const u of units) {
      let found: Candidate | undefined
      for (const c of candidates(u.head, w, h, gap)) {
        if (blocked(c.box)) continue
        if (c.placement === 'stagger' && !nearestOwnHead(c.box, u, units)) continue
        found = c
        break
      }
      found ??= hints
        ? hintCallout(u, input.staves, w, h, gap, grid, taken)
        : callout(u, input.staves, w, h, gap, blocked)
      placed.push(found)
      mine.push(found.box)
    }
    if (units.length > 1 && placed.some((c) => c.leader)) {
      mine.length = 0
      placed = chordLabels(units, w, h, gap, blocked) ?? inPitchOrder(units, placed)
    }
    placed.forEach((c, k) => {
      const i = column[k]!
      const u = units[k]!
      if (c.placement === 'callout') {
        failures.push(i)
        ratios.push(widthRatio(u, columnXs, w, gap))
      }
      if (hints) own.push(c.box)
      else grid.add(c.box)
      placements[c.placement]++
      out[i] = draft(u, c, fontPx, h)
    })
  }

  return {
    labels: out as LabelDraft[],
    failures,
    spacingDemand: ratios.length ? Math.max(1, percentile(ratios, 0.9)) : 1,
    placements,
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

/** Candidate boxes in preference order (see module doc). */
export function* candidates(head: Box, w: number, h: number, gap: number): Generator<Candidate> {
  const cy = centerY(head)
  const y0 = cy - h / 2
  const rx = right(head) + gap
  const lx = head.x - gap - w
  for (const off of [0, 3, 6, 10]) {
    yield { box: { x: rx + off, y: y0, w, h }, placement: 'right', anchor: 'start', leader: false }
    yield { box: { x: lx - off, y: y0, w, h }, placement: 'left', anchor: 'end', leader: false }
  }
  for (const dy of [-h / 2, h / 2]) {
    for (const off of [0, 4]) {
      yield { box: { x: rx + off, y: y0 + dy, w, h }, placement: 'stagger', anchor: 'start', leader: false }
      yield { box: { x: lx - off, y: y0 + dy, w, h }, placement: 'stagger', anchor: 'end', leader: false }
    }
  }
  for (const off of [6, 12, 18, 26]) {
    for (const dy of [-h, h, -1.5 * h, 1.5 * h, -2 * h, 2 * h]) {
      yield { box: { x: rx + off, y: y0 + dy, w, h }, placement: 'stack', anchor: 'start', leader: true }
      yield { box: { x: lx - off, y: y0 + dy, w, h }, placement: 'stack', anchor: 'end', leader: true }
    }
  }
}

/** Whether a label is nearer its own notehead than any other head in its column. */
function nearestOwnHead(b: Box, self: LabelUnitInput, column: readonly LabelUnitInput[]): boolean {
  const cy = centerY(b)
  const own = Math.abs(centerY(self.head) - cy)
  return column.every((u) => u === self || Math.abs(centerY(u.head) - cy) > own)
}

/** Chords up to this size try every split of their labels between the two sides. */
const MAX_SPLIT_NOTES = 5
/** Kept short: a name further out can cross the barline and read as the neighboring bar. */
const CHORD_OFFSETS = [0, 3, 6, 10, 14]
/** Vertical nudges of one side's labels together, in label heights, nearest first. */
const CHORD_NUDGES = [0, 0.25, -0.25, 0.5, -0.5, 0.75, -0.75, 1, -1, 1.5, -1.5, 2, -2]

interface ChordSide {
  readonly cost: number
  /** By index in the chord. */
  readonly placed: ReadonlyMap<number, Candidate>
}

/**
 * Labels of a crowded chord placed together: the split between right and left whose labels sit
 * most level with their own noteheads. Each side is one column in pitch order. A label level with
 * another note costs more than any small move. Undefined when no split is free of marks.
 */
function chordLabels(
  units: readonly LabelUnitInput[],
  w: number,
  h: number,
  gap: number,
  blocked: (b: Box) => boolean,
): Candidate[] | undefined {
  const all = 2 ** units.length - 1
  const alternate = units.reduce((mask, _, i) => (i % 2 ? mask : mask | (1 << i)), 0)
  const masks =
    units.length <= MAX_SPLIT_NOTES
      ? Array.from({ length: all + 1 }, (_, i) => all - i)
      : [all, 0, alternate, all - alternate]
  let best: { cost: number; right: ChordSide; left: ChordSide } | undefined
  for (const mask of masks) {
    const onRight = chordSide(units, mask, true, w, h, gap, blocked, best?.cost ?? Infinity)
    if (!onRight) continue
    const onLeft = chordSide(units, all - mask, false, w, h, gap, blocked, (best?.cost ?? Infinity) - onRight.cost)
    if (!onLeft) continue
    best = { cost: onRight.cost + onLeft.cost, right: onRight, left: onLeft }
  }
  if (!best) return undefined
  const { right: r, left: l } = best
  return units.map((_, i) => (r.placed.get(i) ?? l.placed.get(i))!)
}

/** The cheapest free position, under `limit`, for the labels in `mask` on one side of a chord. */
function chordSide(
  units: readonly LabelUnitInput[],
  mask: number,
  onRight: boolean,
  w: number,
  h: number,
  gap: number,
  blocked: (b: Box) => boolean,
  limit: number,
): ChordSide | undefined {
  const members = units.map((_, i) => i).filter((i) => mask & (1 << i))
  if (!members.length) return limit > 0 ? { cost: 0, placed: new Map() } : undefined
  const edge = onRight
    ? Math.max(...units.map((u) => right(u.head))) + gap
    : Math.min(...units.map((u) => u.head.x)) - gap - w
  const centers = spread(
    members.map((i) => centerY(units[i]!.head)),
    h,
  )
  let best: ChordSide | undefined
  for (const nudge of CHORD_NUDGES) {
    const boxes = centers.map((cy) => ({ x: edge, y: cy + nudge * h - h / 2, w, h }))
    let vertical = 0
    members.forEach((i, k) => {
      const b = boxes[k]!
      vertical += Math.abs(centerY(b) - centerY(units[i]!.head))
      if (!nearestOwnHead(b, units[i]!, units)) vertical += 4 * h
    })
    for (const off of CHORD_OFFSETS) {
      const cost = vertical + off * members.length
      if (cost >= Math.min(limit, best?.cost ?? Infinity)) break
      const moved = boxes.map((b) => ({ ...b, x: b.x + (onRight ? off : -off) }))
      if (moved.some(blocked)) continue
      best = {
        cost,
        placed: new Map(members.map((i, k) => [i, chordCandidate(moved[k]!, units[i]!, units, onRight)])),
      }
      break
    }
  }
  return best
}

function chordCandidate(b: Box, u: LabelUnitInput, units: readonly LabelUnitInput[], onRight: boolean): Candidate {
  const side = onRight ? 'right' : 'left'
  const level = Math.abs(centerY(b) - centerY(u.head)) <= 1
  const leader = !level && !nearestOwnHead(b, u, units)
  return {
    box: b,
    placement: level ? side : leader ? 'stack' : 'stagger',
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

/** The same boxes, handed out again so that each side reads in the pitch order of its notes. */
function inPitchOrder(units: readonly LabelUnitInput[], placed: readonly Candidate[]): Candidate[] {
  const out = [...placed]
  for (const anchor of ['start', 'end', 'middle'] as const) {
    const at = units.map((_, i) => i).filter((i) => placed[i]!.anchor === anchor)
    const sorted = at.map((i) => placed[i]!).sort((a, b) => a.box.y - b.box.y)
    at.forEach((i, k) => {
      const c = sorted[k]!
      out[i] = c === placed[i] ? c : { ...c, placement: anchor === 'middle' ? 'callout' : 'stack', leader: true }
    })
  }
  return out
}

/** Callout above (upper half of the staff) or below the staff, searching outward until free. */
function callout(
  u: LabelUnitInput,
  staves: readonly StaffGeometry[],
  w: number,
  h: number,
  gap: number,
  blocked: (b: Box) => boolean,
): Candidate {
  const staff = staves.find((s) => s.index === u.staff)
  const cx = u.head.x + u.head.w / 2
  const above = staff ? centerY(u.head) <= (staff.top + staff.bottom) / 2 : true
  const start = above
    ? Math.min(u.head.y, staff?.top ?? u.head.y) - gap - h
    : Math.max(bottom(u.head), staff?.bottom ?? 0) + gap
  for (let step = 0; step < 400; step++) {
    const y = above ? start - step * (h / 2) : start + step * (h / 2)
    for (const dx of [0, -w / 2, w / 2, -w, w]) {
      const b = { x: cx - w / 2 + dx, y, w, h }
      if (!blocked(b)) return { box: b, placement: 'callout', anchor: 'middle', leader: true }
    }
  }
  const y = above ? start - 400 * (h / 2) : start + 400 * (h / 2)
  return { box: { x: cx - w / 2, y, w, h }, placement: 'callout', anchor: 'middle', leader: true }
}

/** Hint callouts search this many half-label steps clear of engraved marks, then may cover them. */
export const HINT_CALLOUT_STEPS = 4

/**
 * A hint's callout (room 'hints'): where `callout` would put it, but only `HINT_CALLOUT_STEPS`
 * steps out looking for a place clear of engraved marks; past that, the nearest place clear of its
 * own group's labels, even over a neighboring mark (the paper halo keeps it legible).
 */
function hintCallout(
  u: LabelUnitInput,
  staves: readonly StaffGeometry[],
  w: number,
  h: number,
  gap: number,
  grid: ObstacleGrid,
  taken: (b: Box) => boolean,
): Candidate {
  const staff = staves.find((s) => s.index === u.staff)
  const cx = u.head.x + u.head.w / 2
  const above = staff ? centerY(u.head) <= (staff.top + staff.bottom) / 2 : true
  const start = above
    ? Math.min(u.head.y, staff?.top ?? u.head.y) - gap - h
    : Math.max(bottom(u.head), staff?.bottom ?? 0) + gap
  const at = (step: number, dx: number): Box => ({
    x: cx - w / 2 + dx,
    y: above ? start - step * (h / 2) : start + step * (h / 2),
    w,
    h,
  })
  for (let step = 0; step <= HINT_CALLOUT_STEPS; step++) {
    for (const dx of [0, -w / 2, w / 2]) {
      const b = at(step, dx)
      if (!grid.hit(b) && !taken(b)) return { box: b, placement: 'callout', anchor: 'middle', leader: true }
    }
  }
  let step = 0
  while (taken(at(step, 0)) && step < 400) step++
  return { box: at(step, 0), placement: 'callout', anchor: 'middle', leader: true }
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
  return c.leader ? { ...base, leader: leaderLine(u.head, b, c) } : base
}

/** Leader from the notehead edge to the nearest label edge. */
function leaderLine(head: Box, b: Box, c: Candidate): readonly [number, number, number, number] {
  const hy = centerY(head)
  if (c.placement === 'callout') {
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
