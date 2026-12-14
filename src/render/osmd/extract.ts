import { substituteScoreFonts } from './scoreFonts'
import { msg } from '../../i18n/messages'
/**
 * Reads geometry out of one OSMD engraving: graphical notes (for mapping), measure and staff
 * geometry, ottava brackets, clef/key/meter glyph groups, and obstacle boxes for label layout.
 * Coordinates are layout px (OSMD unit × 10 at zoom 1, equal to the SVG user space).
 */
import { rat, type Rational } from '../../core/music/rational'
import { inflate, intersects, type Obstacle, round, unionAll } from '../geom'
import type { GraphicNote } from '../mapping'
import type { Box, StaffGeometry } from '../types'
import type { OsmdFraction, OsmdInstance, OsmdMeasure, OsmdStaffLine } from './osmd-types'

/** OSMD unit → layout px at zoom 1. */
export const UNIT = 10

export interface RawMeasure {
  readonly occ: number
  readonly x0: number
  readonly x1: number
  /** Distinct staff-entry onsets `[positionInMeasure, x]` over all staves (incl. rests), sorted. */
  readonly entries: readonly (readonly [number, number])[]
  /** x where notation content starts (after begin-of-measure clef/key/meter). */
  readonly contentX: number
}

export interface RawOttava {
  readonly staff: number
  readonly startX: number
  readonly stopX: number
  readonly text: string
  readonly box: Box
  readonly labelBox: Box
  readonly elements: readonly Element[]
}

export interface MeasureGlyphs {
  /** First clef group (the opening clef in measure 0). */
  readonly clef?: Element
  /** Every clef group in the measure, in document order (change clefs included). */
  readonly clefs: readonly Element[]
  readonly key?: Element
  readonly time?: Element
}

export interface Extraction {
  readonly svg: SVGSVGElement
  readonly svgNodes: number
  readonly staves: readonly StaffGeometry[]
  readonly graphics: readonly GraphicNote[]
  /** By graphic id. */
  readonly headEls: readonly Element[]
  readonly noteGroupEls: readonly (Element | null)[]
  readonly measures: readonly RawMeasure[]
  readonly ottavas: readonly RawOttava[]
  /** [staff][occ] → `g.vf-measure` element. */
  readonly measureEls: readonly (readonly (Element | undefined)[])[]
  /** [staff][occ] glyph groups found inside that staff's measure group. */
  readonly glyphs: readonly (readonly MeasureGlyphs[])[]
  readonly obstacles: readonly Obstacle[]
  /** Union of all drawn marks. */
  readonly content: Box
}

export function fractionToRational(f: OsmdFraction): Rational {
  const expanded = (f as { GetExpandedNumerator?: () => number }).GetExpandedNumerator?.()
  const n = expanded ?? f.WholeValue * f.Denominator + f.Numerator
  return Number.isInteger(n) && Number.isInteger(f.Denominator) && f.Denominator > 0
    ? rat(n, f.Denominator)
    : rat(Math.round(f.RealValue * 1e6), 1e6)
}

/** getBBox in root user space; OSMD's SVG uses absolute coordinates without transforms. */
function bbox(el: Element): Box {
  const b = (el as SVGGraphicsElement).getBBox()
  return { x: b.x, y: b.y, w: b.width, h: b.height }
}

export function extract(osmd: OsmdInstance, host: HTMLElement, occurrenceCount: number): Extraction {
  const svg = host.querySelector('svg')
  if (!svg) throw new Error(msg('OSMD produced no SVG'))
  substituteScoreFonts(svg)
  const sheet = osmd.GraphicSheet
  const systems = sheet.MusicPages.flatMap((p) => p.MusicSystems)
  const system = systems[0]
  if (!system) throw new Error(msg('OSMD produced no music system'))
  if (systems.length !== 1)
    throw new Error(msg('OSMD laid the score out in {0} systems instead of one horizontal staffline', systems.length))
  if (sheet.MeasureList.length !== occurrenceCount) {
    throw new Error(msg('Engraved {0} measures for {1} occurrences', sheet.MeasureList.length, occurrenceCount))
  }

  const staves = staffGeometry(system.StaffLines)
  const { graphics, headEls, noteGroupEls, measures } = readMeasures(sheet)

  const stafflineEls = [...svg.children].filter((c) => c.classList.contains('staffline'))
  const measureEls = stafflineEls.map((sl) => [...sl.children].filter((c) => c.classList.contains('vf-measure')))
  const glyphs = measureEls.map((list) => list.map(measureGlyphs))

  const ottavas: RawOttava[] = []
  system.StaffLines.forEach((sl, staff) => readOttavas(sl, staff, stafflineEls[staff], ottavas))

  const { obstacles, content, nodes } = collectObstacles(svg)
  return {
    svg,
    svgNodes: nodes,
    staves,
    graphics,
    headEls,
    noteGroupEls,
    measures,
    ottavas,
    measureEls,
    glyphs,
    obstacles,
    content,
  }
}

/** One engraved system (line) of a page-mode engraving. */
export interface RawSystem {
  readonly index: number
  /** Half-open bar range [occStart, occEnd). */
  readonly occStart: number
  readonly occEnd: number
  /** Engraved staff lines of this system (engraved y). */
  readonly staves: readonly StaffGeometry[]
  /** The system's `g.staffline` groups (one per staff) plus the other root marks drawn for it. */
  readonly elements: readonly Element[]
  /** Label obstacles drawn by this system's elements (engraved y). */
  readonly obstacles: readonly Obstacle[]
  /** Union of the system's drawn marks (engraved y). */
  readonly content: Box
}

export interface PageExtraction extends Extraction {
  readonly systems: readonly RawSystem[]
  /** System index by occurrence. */
  readonly systemOfOcc: readonly number[]
}

/** Only noteheads and the bar ranges of systems are needed to decide whether to widen the page. */
export function readPageMeasures(osmd: OsmdInstance, host: HTMLElement, occurrenceCount: number) {
  const svg = host.querySelector('svg')
  if (!svg) throw new Error(msg('OSMD produced no SVG'))
  substituteScoreFonts(svg)
  const sheet = osmd.GraphicSheet
  const systems = sheet.MusicPages.flatMap((p) => p.MusicSystems)
  if (!systems[0]) throw new Error(msg('OSMD produced no music system'))
  if (sheet.MeasureList.length !== occurrenceCount) {
    throw new Error(msg('Engraved {0} measures for {1} occurrences', sheet.MeasureList.length, occurrenceCount))
  }
  const staffCount = systems[0].StaffLines.length
  if (systems.some((s) => s.StaffLines.length !== staffCount))
    throw new Error(msg('OSMD systems do not all have the same staves'))

  const systemOf = new Map<OsmdMeasure, number>()
  systems.forEach((sys, k) => {
    for (const sl of sys.StaffLines) for (const m of sl.Measures ?? []) systemOf.set(m, k)
  })
  const systemOfOcc = sheet.MeasureList.map((row, occ) => {
    for (const m of row) {
      const k = m ? systemOf.get(m) : undefined
      if (k !== undefined) return k
    }
    throw new Error(msg('Measure {0} is in no system', occ))
  })
  for (let o = 1; o < systemOfOcc.length; o++) {
    if (systemOfOcc[o]! < systemOfOcc[o - 1]!) throw new Error(msg('OSMD systems are not in bar order'))
  }

  let end = 0
  const ranges = systems.map((_, index) => {
    const occStart = end
    while (systemOfOcc[end] === index) end++
    return { index, occStart, occEnd: end }
  })
  return { svg, ...readMeasures(sheet), systems, ranges, systemOfOcc }
}

/**
 * Finish the page only when it needs labels. Keep the strip's [staff][occ] shape by
 * concatenating measure groups. Root marks (braces) go to the nearest system.
 */
export function extractPage(page: ReturnType<typeof readPageMeasures>): PageExtraction {
  const { svg, graphics, headEls, noteGroupEls, measures, systems, ranges, systemOfOcc } = page
  const staffCount = systems[0]!.StaffLines.length
  const stafflineEls = [...svg.children].filter((c) => c.classList.contains('staffline'))
  if (stafflineEls.length !== systems.length * staffCount)
    throw new Error(msg('Expected {0} stafflines, found {1}', systems.length * staffCount, stafflineEls.length))

  const measureEls: Element[][] = []
  for (let staff = 0; staff < staffCount; staff++) {
    const list: Element[] = []
    for (let k = 0; k < systems.length; k++) {
      const group = stafflineEls[k * staffCount + staff]!
      for (const c of group.children) if (c.classList.contains('vf-measure')) list.push(c)
    }
    measureEls.push(list)
  }
  const glyphs = measureEls.map((list) => list.map(measureGlyphs))

  const ottavas: RawOttava[] = []
  const raw = systems.map((sys, k) => {
    sys.StaffLines.forEach((sl, staff) => readOttavas(sl, staff, stafflineEls[k * staffCount + staff], ottavas))
    return {
      ...ranges[k]!,
      staves: staffGeometry(sys.StaffLines),
      elements: stafflineEls.slice(k * staffCount, (k + 1) * staffCount),
    }
  })
  for (const el of svg.children) {
    if (el.classList.contains('staffline')) continue
    const b = bbox(el)
    const cy = b.y + b.h / 2
    let best = raw[0]!
    let bestD = Infinity
    for (const sys of raw) {
      const top = sys.staves[0]?.top ?? 0
      const bottom = sys.staves[sys.staves.length - 1]?.bottom ?? top
      const d = cy < top ? top - cy : cy > bottom ? cy - bottom : 0
      if (d < bestD) {
        bestD = d
        best = sys
      }
    }
    best.elements.push(el)
  }

  const systemsOut: RawSystem[] = raw.map((sys) => {
    const obstacles: Obstacle[] = []
    const all: Box[] = []
    for (const el of sys.elements) {
      const c = collectObstacles(el)
      for (const o of c.obstacles) obstacles.push(o)
      if (c.content.w > 0 || c.content.h > 0) all.push(c.content)
    }
    return { ...sys, obstacles, content: unionAll(all) ?? { x: 0, y: sys.staves[0]?.top ?? 0, w: 0, h: 0 } }
  })
  const obstacles = systemsOut.flatMap((s) => s.obstacles)
  const content = unionAll(systemsOut.map((s) => s.content)) ?? { x: 0, y: 0, w: 0, h: 0 }
  return {
    svg,
    svgNodes: svg.getElementsByTagName('*').length,
    staves: raw[0]!.staves,
    graphics,
    headEls,
    noteGroupEls,
    measures,
    ottavas,
    measureEls,
    glyphs,
    obstacles,
    content,
    systems: systemsOut,
    systemOfOcc,
  }
}

function staffGeometry(lines: readonly OsmdStaffLine[]): StaffGeometry[] {
  return lines.map((sl, index) => {
    const top = sl.PositionAndShape.AbsolutePosition.y * UNIT
    return { index, top: round(top), bottom: round(top + sl.StaffHeight * UNIT) }
  })
}

/** Graphical notes (for mapping) and measure geometry, in occurrence order. */
function readMeasures(sheet: OsmdInstance['GraphicSheet']): {
  graphics: GraphicNote[]
  headEls: Element[]
  noteGroupEls: (Element | null)[]
  measures: RawMeasure[]
} {
  const graphics: GraphicNote[] = []
  const headEls: Element[] = []
  const noteGroupEls: (Element | null)[] = []
  const measures: RawMeasure[] = []

  sheet.MeasureList.forEach((row, occ) => {
    const entries = new Map<number, [number, number]>()
    const first = row.find((m): m is OsmdMeasure => m !== undefined)
    if (!first) throw new Error(msg('Measure {0} has no graphical staves', occ))
    const x0 = first.PositionAndShape.AbsolutePosition.x * UNIT
    const x1 = x0 + first.PositionAndShape.Size.width * UNIT
    row.forEach((gm, staff) => {
      if (!gm) return
      for (const se of gm.staffEntries) {
        const onset = fractionToRational(se.relInMeasureTimestamp)
        const pos = se.relInMeasureTimestamp.RealValue
        const x = se.PositionAndShape.AbsolutePosition.x * UNIT
        const k = Math.round(pos * 1e6)
        const prev = entries.get(k)
        if (!prev || x < prev[1]) entries.set(k, [pos, x])
        for (const gve of se.graphicalVoiceEntries) {
          const voice = String(gve.parentVoiceEntry.ParentVoice.VoiceId)
          for (const gn of gve.notes) {
            const sn = gn.sourceNote
            if (sn.isRest()) continue
            const heads = gn.getNoteheadSVGs?.() ?? []
            const el = heads[gn.vfnote?.[1] ?? 0] ?? heads[0]
            if (!el) continue
            const id = graphics.length
            graphics.push({
              id,
              occ,
              staff,
              voice,
              onset,
              midi: sn.halfTone + 12,
              grace: sn.IsGraceNote,
              head: bbox(el),
              x,
              graphic: gn.getSVGId?.() ?? '',
            })
            headEls.push(el)
            noteGroupEls.push(gn.getSVGGElement?.() ?? null)
          }
        }
      }
    })
    const sorted = [...entries.values()].sort((a, b) => a[0] - b[0])
    const contentX = x0 + first.beginInstructionsWidth * UNIT
    measures.push({ occ, x0, x1, entries: sorted, contentX })
  })
  return { graphics, headEls, noteGroupEls, measures }
}

function measureGlyphs(m: Element): MeasureGlyphs {
  const clefs = [...m.querySelectorAll('g.vf-clef')]
  const out: { clef?: Element; clefs: Element[]; key?: Element; time?: Element } = { clefs }
  const clef = clefs[0]
  const key = m.querySelector('g.vf-keysignature')
  const time = m.querySelector('g.vf-timesignature')
  if (clef) out.clef = clef
  if (key) out.key = key
  if (time) out.time = time
  return out
}

function readOttavas(sl: OsmdStaffLine, staff: number, group: Element | undefined, out: RawOttava[]): void {
  if (!group) return
  for (const os of sl.OctaveShifts ?? []) {
    const start = os.startNote?.getAbsoluteX()
    const stopNote = os.endNote
    if (start === undefined || !stopNote || !os.text) continue
    const stopX = stopNote.getAbsoluteX() + (stopNote.getGlyph?.().getWidth() ?? 10)
    const raw = findBracket(group, os.text, start, stopX)
    if (raw) out.push({ staff, startX: start, stopX, text: os.text + (os.supscript ?? ''), ...raw })
  }
}

/**
 * VexFlow draws an ottava as loose siblings in the staffline group: the number text, the
 * suffix text, dashes and the end hook. Collect that run starting at the number at `startX`.
 */
function findBracket(
  group: Element,
  number: string,
  startX: number,
  stopX: number,
): Pick<RawOttava, 'box' | 'labelBox' | 'elements'> | undefined {
  const kids = [...group.children]
  const at = kids.findIndex(
    (c) =>
      c.tagName === 'text' && !c.getAttribute('class') && c.textContent === number && Math.abs(bbox(c).x - startX) < 4,
  )
  if (at < 0) return undefined
  const numberBox = bbox(kids[at]!)
  const cy = numberBox.y + numberBox.h / 2
  const elements: Element[] = [kids[at]!]
  const labelParts: Box[] = [numberBox]
  for (let i = at + 1; i < kids.length; i++) {
    const c = kids[i]!
    if (c.getAttribute('class')) break
    const b = bbox(c)
    const inX = b.x >= startX - 4 && b.x <= stopX + 16
    const inY = b.y + b.h / 2 > cy - 24 && b.y + b.h / 2 < cy + 24
    if (!inX || !inY) break
    if (c.tagName === 'text') {
      if (labelParts.length > 1) break
      labelParts.push(b)
    }
    elements.push(c)
  }
  const box = unionAll(elements.map(bbox))!
  return { box, labelBox: unionAll(labelParts)!, elements }
}

const LEAF = 'path,rect,text,line,circle,ellipse,polygon,polyline'

/**
 * Obstacles for label layout: every drawn leaf except staff lines. Long curves and beams are
 * sampled along their outline so the empty area under a slur or a slanted beam stays usable.
 */
export function collectObstacles(svg: Element): { obstacles: Obstacle[]; content: Box; nodes: number } {
  const obstacles: Obstacle[] = []
  const all: Box[] = []
  const leaves = svg.querySelectorAll(LEAF)
  for (const el of leaves) {
    const b = bbox(el)
    if (b.w === 0 && b.h === 0) continue
    all.push(b)
    if (isStaffLine(el, b)) continue
    if (el.tagName === 'path' && b.w > 24 && b.h > 6) {
      sampleOutline(el as SVGPathElement, b, obstacles)
    } else {
      obstacles.push(b)
    }
  }
  return {
    obstacles,
    content: unionAll(all) ?? { x: 0, y: 0, w: 0, h: 0 },
    nodes: svg.getElementsByTagName('*').length,
  }
}

function isStaffLine(el: Element, b: Box): boolean {
  return el.tagName === 'path' && b.h < 0.6 && b.w > 20 && el.parentElement?.classList.contains('vf-measure') === true
}

interface SampleRange {
  readonly bounds: Box
  readonly from: number
  readonly to: number
}

/**
 * A clef can jump between strokes without adding any length. Bound each drawn segment
 * separately. A cubic stays within its control points' box and its length lies between
 * the chord and the control polygon lengths. Allow for rounding at every segment.
 * Only recognize VexFlow's explicit absolute M, L and C commands. Other paths keep
 * the complete native sampling pass.
 */
function sampleRanges(commands: string, length: number, step: number, pad: number): SampleRange[] | null {
  const ranges: SampleRange[] = []
  let x = 0
  let y = 0
  let lower = 0
  let upper = 0
  for (const command of commands.split(/(?=[a-zA-Z])/)) {
    const kind = command[0]
    if (kind !== 'M' && kind !== 'L' && kind !== 'C') return null
    const values = command
      .slice(1)
      .split(/[ ,]/)
      .map((token) => (token ? Number(token) : NaN))
    if (values.length !== (kind === 'C' ? 6 : 2) || !values.every(Number.isFinite)) return null
    if (kind === 'M') {
      x = values[0]!
      y = values[1]!
      continue
    }
    const from = lower
    lower += Math.hypot(values.at(-2)! - x, values.at(-1)! - y) - pad
    const points = [{ x, y, w: 0, h: 0 }]
    for (let i = 0; i < values.length; i += 2) {
      const px = values[i]!
      const py = values[i + 1]!
      upper += Math.hypot(px - x, py - y)
      x = px
      y = py
      points.push({ x, y, w: 0, h: 0 })
    }
    upper += pad
    ranges.push({ bounds: inflate(unionAll(points)!, step / 2 + pad), from, to: upper })
  }
  return length >= lower && length <= upper ? ranges : null
}

function sampleOutline(path: SVGPathElement, bounds: Box, out: Obstacle[]): void {
  const step = 4
  const commands = path.getAttribute('d') ?? ''
  const sample = (distance: number): Box => {
    // VexFlow's absolute move gives the first point of the cubic in SVGPoint precision.
    // Even getPointAtLength(0) can walk a whole clef in WebKit.
    const move = distance === 0 && /^M(-?\d+(?:\.\d+)?) (-?\d+(?:\.\d+)?)C/.exec(commands)
    const p = move
      ? { x: Math.fround(Number(move[1])), y: Math.fround(Number(move[2])) }
      : path.getPointAtLength(distance)
    return { x: p.x - step / 2, y: p.y - step / 2, w: step, h: step }
  }
  if (!commands.includes('C')) {
    const len = path.getTotalLength()
    const n = Math.max(2, Math.ceil(len / step))
    for (let i = 0; i <= n; i++) out.push(sample((len * i) / n))
    return
  }
  const cache: (Box | undefined)[] = []
  let length: number | undefined
  // Geometry APIs return single-precision coordinates. Allow for rounding far along the score.
  const pad = Math.max(0.1, (Math.abs(bounds.x) + Math.abs(bounds.y) + bounds.w + bounds.h) * 1e-6)
  const continuous = commands.lastIndexOf('M') === 0 && !commands.includes('m')
  let ranges: SampleRange[] | null | undefined
  out.push({
    ...inflate(bounds, step / 2 + pad),
    sampleHit(query, accept) {
      const hit = (b: Box): boolean => intersects(b, query) && (!accept || accept(b))
      // The top of a treble clef is its first sample. Many bar numbers hit it immediately.
      // Even measuring the rest of the curve is expensive on long pages in WebKit.
      const start = (cache[0] ??= sample(0))
      if (hit(start)) return true
      const len = (length ??= path.getTotalLength())
      const n = Math.max(2, Math.ceil(len / step))
      const at = (i: number): Box => (cache[i] ??= sample((len * i) / n))
      if (!continuous) {
        if (ranges === undefined) ranges = sampleRanges(commands, len, step, pad)
        const candidates = ranges?.filter((r) => intersects(r.bounds, query))
        if (candidates?.length === 0) return false
        for (let i = 1; i <= n; i++) {
          const distance = (len * i) / n
          if (candidates && !candidates.some((r) => r.from <= distance && distance <= r.to)) continue
          if (hit(at(i))) return true
        }
        return false
      }
      const visit = (first: number, last: number): boolean => {
        if (first > last) return false
        const mid = Math.floor((first + last) / 2)
        const box = at(mid)
        if (hit(box)) return true
        if (first === last) return false
        // Every remaining center is at most the intervening arc length from the midpoint.
        const radius = ((last - mid) * len) / n + pad
        if (!intersects(inflate(box, radius), query)) return false
        return visit(first, mid - 1) || visit(mid + 1, last)
      }
      return visit(1, n)
    },
  })
}
