import { canvasMeasurer, estimateMeasurer } from '../../src/render/labels/metrics'
import { layoutCorrections, type CorrectionMark, type CorrectionShape } from '../../src/render/shared/corrections'
// @ts-expect-error The separate lab build compiles a copy with one extra obstacle-lookup argument.
import { layoutCorrections as compiled } from '../../src/render/shared/corrections.ts?indexed-review'
import type {
  Box,
  LabelBox,
  NoteGeometry,
  OccurrenceGeometry,
  OttavaGeometry,
  PreparedLayout,
} from '../../src/render/types'

type Nearby = Pick<PreparedLayout, 'notes' | 'labels' | 'occurrences' | 'ottavas'>
type Lookup = (system: number, x0: number, x1: number) => Nearby
type IndexedLayout = (...args: [...Parameters<typeof layoutCorrections>, Lookup]) => CorrectionShape[]
const layoutIndexed: IndexedLayout = compiled

/** Sorted left edges bound the last possible intersection. Prefix maxima of right
 * edges bound the first, including long obstacles that started many bars ago. */
function intervals<T>(items: T[], box: (item: T) => Box) {
  items.sort((a, b) => box(a).x - box(b).x)
  const left = new Float64Array(items.length)
  const right = new Float64Array(items.length)
  let furthest = -Infinity
  items.forEach((item, index) => {
    const b = box(item)
    left[index] = b.x
    right[index] = furthest = Math.max(furthest, b.x + b.w)
  })
  return (x0: number, x1: number) => {
    let lo = 0
    let hi = items.length
    while (lo < hi) {
      const mid = (lo + hi) >>> 1
      if (right[mid]! <= x0) lo = mid + 1
      else hi = mid
    }
    const first = lo
    hi = items.length
    while (lo < hi) {
      const mid = (lo + hi) >>> 1
      if (left[mid]! < x1) lo = mid + 1
      else hi = mid
    }
    return items.slice(first, lo)
  }
}

function buildIndex(layout: PreparedLayout) {
  const sources = Array.from({ length: layout.systems?.length || 1 }, () => ({
    notes: [] as NoteGeometry[],
    labels: [] as LabelBox[],
    occurrences: [] as OccurrenceGeometry[],
    ottavas: [] as OttavaGeometry[],
  }))
  const systemFor = (index?: number) => sources[layout.systems ? (index ?? 0) : 0]
  for (const n of layout.notes) if (n) systemFor(n.system)?.notes.push(n)
  for (const l of layout.labels) systemFor(layout.occurrences[l.occ]?.system)?.labels.push(l)
  for (const o of layout.occurrences) systemFor(o.system)?.occurrences.push(o)
  for (const o of layout.ottavas) {
    if (!o) continue
    // A continuous bracket can overlap several stacked systems. The shipping predicate
    // uses vertical extent for these spans, regardless of their starting occurrence.
    if (!layout.systems) sources[0]!.ottavas.push(o)
    else
      for (const [i, s] of layout.systems.entries())
        if (o.box.y < s.y1 && o.box.y + o.box.h > s.y0) sources[i]!.ottavas.push(o)
  }
  const groups = sources.map((source) => ({
    notes: intervals(source.notes, (n) => n.head),
    labels: intervals(source.labels, (l) => l.box),
    occurrences: intervals(source.occurrences, (o) => o.labelBox),
    ottavas: intervals(source.ottavas, (o) => o.box),
  }))
  const lookup: Lookup = (system, x0, x1) => {
    const group = groups[layout.systems ? system : 0]
    if (!group) return layout
    return {
      notes: group.notes(x0, x1),
      labels: group.labels(x0, x1),
      occurrences: group.occurrences(x0, x1),
      ottavas: group.ottavas(x0, x1),
    }
  }
  const entries = sources.reduce(
    (sum, s) => sum + s.notes.length + s.labels.length + s.occurrences.length + s.ottavas.length,
    0,
  )
  return { lookup, entries }
}

function cluster(layout: PreparedLayout, firstOcc: number): CorrectionMark[] {
  const kinds = ['wrong', 'missed', 'early', 'late'] as const
  const words = ['Wrong note', 'Missed', 'Too early', 'Too late']
  return layout.notes
    .filter((n) => n && n.occ >= firstOcc && n.occ < firstOcc + 12)
    .slice(0, 96)
    .map((n, i) => ({ notes: [n!.index], kind: kinds[i % 4]!, text: words[i % 4]! }))
}

function mixed(layout: PreparedLayout): CorrectionMark[] {
  const notes = layout.notes.filter((n): n is NoteGeometry => n !== null)
  const marks: CorrectionMark[] = []
  for (const firstOcc of [0, Math.floor(layout.occurrences.length / 2), layout.occurrences.length - 2]) {
    const bar = notes.filter((n) => n.occ === firstOcc)
    const upper = bar[0]
    const lower = upper && bar.find((n) => n.staff !== upper.staff)
    if (upper && lower) marks.push({ notes: [upper.index, lower.index], kind: 'spread', text: 'Together' })
  }
  const systems = layout.systems ?? []
  for (const o of layout.ottavas) {
    if (!o) continue
    const n = notes.find((n) => {
      const s = systems[n.system ?? 0]
      return (
        n.staff === o.staff &&
        n.x >= o.box.x &&
        n.x <= o.box.x + o.box.w &&
        (!s || (o.box.y < s.y1 && o.box.y + o.box.h > s.y0))
      )
    })
    if (n) marks.push({ notes: [n.index], kind: 'octave', text: 'Wrong octave' })
  }
  if (!marks.some((m) => m.kind === 'spread')) throw new Error('Missing a cross-staff comparison')
  if (layout.ottavas.some(Boolean) && !marks.some((m) => m.kind === 'octave'))
    throw new Error('Missing an ottava comparison')
  return marks
}

const median = (data: number[]) => [...data].sort((a, b) => a - b)[Math.floor(data.length / 2)]!

/** Times only geometry; deep comparison, fixture selection and label-width prewarming
 * sit outside the timers. Use a fresh index for every call. */
export function compareCorrectionIndex(layout: PreparedLayout) {
  const measurer = canvasMeasurer(document) ?? estimateMeasurer
  const marks = cluster(layout, 0)
  if (marks.length !== 96) throw new Error('Expected the same dense 96-mark workload as the renderer matrix')
  layoutCorrections(layout, marks.slice(0, 4), measurer)
  const start = performance.now()
  const index = buildIndex(layout)
  const built = performance.now()
  const first = layoutIndexed(layout, marks, measurer, index.lookup)
  const finished = performance.now()
  const baseline = () => layoutCorrections(layout, marks, measurer)
  const indexed = () => layoutIndexed(layout, marks, measurer, index.lookup)
  const same = (a: CorrectionShape[], b: CorrectionShape[]) => {
    if (JSON.stringify(a) !== JSON.stringify(b))
      throw new Error('Indexed geometry differs from the original correction layout')
  }
  same(first, baseline())
  const baselineSamples: number[] = []
  const warmSamples: number[] = []
  for (let i = 0; i < 9; i++) {
    const samples =
      i % 2
        ? ([
            [indexed, warmSamples],
            [baseline, baselineSamples],
          ] as const)
        : ([
            [baseline, baselineSamples],
            [indexed, warmSamples],
          ] as const)
    for (const [run, times] of samples) {
      const t = performance.now()
      const shapes = run()
      times.push(performance.now() - t)
      if (shapes.length !== marks.length) throw new Error('Incorrect correction count')
    }
  }
  const cases = [
    cluster(layout, Math.floor(layout.occurrences.length / 2)),
    cluster(layout, Math.max(0, layout.occurrences.length - 12)),
    mixed(layout),
  ]
  let verified = first.length
  for (const batch of cases) {
    same(layoutCorrections(layout, batch, measurer), layoutIndexed(layout, batch, measurer, index.lookup))
    verified += batch.length
  }
  return {
    marks: marks.length,
    entries: index.entries,
    groups: layout.systems?.length ?? 1,
    verified,
    exactParity: true,
    buildMs: built - start,
    firstUseMs: finished - start,
    firstLayoutMs: finished - built,
    baselineMs: median(baselineSamples),
    warmMs: median(warmSamples),
    baselineSamples,
    warmSamples,
  }
}
