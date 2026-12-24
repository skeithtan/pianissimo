import { drawWavyGlissandos } from './glissando'
import { loadEngravingScore } from './loadScore'
import { cachePageTextWidths } from './scoreFonts'
/**
 * Page-mode preparation (portrait; DECISIONS "Portrait page mode"). The same pipeline as the
 * strip's `OsmdRenderer.prepare`, for an engraving wrapped into systems of `pageWidth`:
 *  1. OSMD engraves a normal endless page (`renderSingleHorizontalStaffline: false`) in a hidden
 *     container of the page width.
 *  2. `readPageMeasures` reads the noteheads and the bar range of each system for onset spacing.
 *  3. When spacing allows, `extractPage` reads the remaining marks for collision checks. Only
 *     the opening bar on each system gets a number (R6). Place labels against that system's
 *     marks and widen the spacing if too many need callouts.
 *  4. The systems are restacked with a fixed gap (`page/stack.ts`) so reserved labels never meet
 *     the next system, every coordinate moves to page y, and each system becomes one segment.
 */
import { round, roundBox, unionAll } from '../geom'
import { layoutLabels, type LabelLayoutResult, type LabelUnitInput } from '../labels/layout'
import { labelSpacingDemand } from '../labels/spacing'
import {
  NUMBER_BOX_H,
  canvasMeasurer,
  estimateMeasurer,
  LABEL_FONT_FAMILY,
  LABEL_FONT_PX,
  loadLabelFont,
  numberBoxWidth,
  uiFontFamily,
} from '../labels/metrics'
import { NUMBER_OFFSET_Y, placeMeasureNumbers } from '../labels/numbers'
import { layoutKey } from '../cache'
import { mapNotes } from '../mapping'
import { DEFAULT_SEGMENT_WIDTH, partitionPage } from '../partition'
import {
  PAGE_SYSTEM_GAP,
  nearestSystem,
  shiftLabel,
  shiftNote,
  shiftOccurrence,
  shiftOttava,
  shiftPartial,
  shiftStaves,
  stackSystems,
} from '../page/stack'
import { sanitizeSvgTree } from '../sanitize'
import {
  PREPARED_LAYOUT_FORMAT,
  type Box,
  type LabelBox,
  type LabelPlacement,
  type LabelRoom,
  type LayoutStats,
  type OccurrenceGeometry,
  type OttavaGeometry,
  type PartialChord,
  type PreparedLayout,
  type PrepareOptions,
  type PrepareStage,
  type RenderInput,
  type SystemGeometry,
} from '../types'
import { toNumber } from '../../core/music/rational'
import {
  Aborted,
  CALLOUT_TOLERANCE,
  createOsmd,
  defaultSpacing,
  discardOsmd,
  OSMD_OPTIONS,
  defaultMeasureLabel,
  labelIndexByOcc,
  labelMetrics,
  inBar,
  labelUnits,
  measureAnchors,
  noteGeometry,
  partialGeometry,
  ottavaGeometry,
  tagElements,
} from './adapter'
import { stageBoundary } from './boundary'
import { extractPage, readPageMeasures, type PageExtraction } from './extract'
import { loadOsmd } from './load'
import type { OsmdInstance } from './osmd-types'

/** Page width when the caller gives none (layout px). */
export const DEFAULT_PAGE_WIDTH = 800
/** Narrowest page engraved (layout px): a bar with labels still fits. */
export const MIN_PAGE_WIDTH = 240
/**
 * OSMD page margins in OSMD units (10 layout px): a little room left of the system's opening
 * barline, and room right of its last notes for their reserved labels.
 */
const PAGE_MARGIN_LEFT = 1
const PAGE_MARGIN_RIGHT = 2.5
/** Padding around each system's content extent (layout px), as the strip pads its content. */
const PAD = 6

/** The preferred page width (and cache-key width) for these options. */
export function pageWidthOf(options: Pick<PrepareOptions, 'pageWidth'>): number {
  return Math.max(MIN_PAGE_WIDTH, Math.round(options.pageWidth ?? DEFAULT_PAGE_WIDTH))
}

/** The canvas cap for the cache key: `{ pageMaxWidth }` when the options set one, else nothing. */
export function pageMaxWidthOf(
  options: Pick<PrepareOptions, 'pageWidth' | 'pageMaxWidth'>,
): { pageMaxWidth: number } | Record<never, never> {
  if (options.pageMaxWidth === undefined || !Number.isFinite(options.pageMaxWidth)) return {}
  return { pageMaxWidth: Math.max(pageWidthOf(options), Math.round(options.pageMaxWidth)) }
}

const now = (): number => performance.now()

export async function preparePage(
  renderer: { readonly name: string; readonly version: string },
  input: RenderInput,
  options: PrepareOptions,
): Promise<PreparedLayout> {
  const t0 = now()
  const signal = options.signal
  const check = (): void => {
    if (signal?.aborted) throw new Aborted()
  }
  /**
   * Lets pending input, a frame and timers run (`stageBoundary`), then stops if the caller canceled
   * meanwhile. Every await is followed by a check, so a canceled run stops at the next stage
   * boundary and returns nothing to cache.
   */
  const pause = async (): Promise<void> => {
    await stageBoundary()
    check()
  }
  const progress = (stage: PrepareStage, f: number): void => options.onProgress?.(stage, f)
  const fontPx = options.labels.fontPx ?? LABEL_FONT_PX
  const host = options.host ?? document.body
  const family = uiFontFamily(host)
  await loadLabelFont(document, fontPx)
  try {
    await document.fonts?.ready
  } catch {
    // Measuring with the fallback metrics of a font still loading is only slightly off.
  }
  check()
  const measure = options.textMeasurer ?? canvasMeasurer(document) ?? estimateMeasurer
  const label = labelMetrics(options.labels.maxChars, fontPx, measure, LABEL_FONT_FAMILY)
  const segmentWidth = options.segmentWidth ?? DEFAULT_SEGMENT_WIDTH
  const room = options.labels.room ?? 'all'
  const maxIterations = room === 'hints' ? 1 : Math.max(1, options.maxIterations ?? 3)
  const measureLabel = options.measureLabel ?? defaultMeasureLabel
  const requestedWidth = pageWidthOf(options)
  const maxWidth = pageMaxWidthOf(options)
  const widthCap = 'pageMaxWidth' in maxWidth ? maxWidth.pageMaxWidth : Infinity
  let pageWidth = requestedWidth

  progress('loading', 0)
  const tl = now()
  const mod = await loadOsmd()
  const loadMs = now() - tl
  check()

  const container = document.createElement('div')
  container.setAttribute('aria-hidden', 'true')
  container.style.cssText = `position:absolute;left:-200000px;top:0;width:${pageWidth}px;visibility:hidden;pointer-events:none;contain:layout style`
  host.append(container)
  let osmd: OsmdInstance | undefined = createOsmd(mod, container, {
    ...OSMD_OPTIONS,
    renderSingleHorizontalStaffline: false,
  })
  try {
    cachePageTextWidths(osmd)
    progress('engraving', 0)
    const te = now()
    await loadEngravingScore(osmd, input.renderXml, mod)
    check()
    let engraveMs = now() - te
    let extractMs = 0
    let labelMs = 0
    let spacing = options.spacing ?? defaultSpacing(room)
    const failuresPerIteration: (number | null)[] = []

    for (let iteration = 1; ; iteration++) {
      check()
      const rules = osmd.EngravingRules
      rules['PageLeftMargin'] = PAGE_MARGIN_LEFT
      rules['PageRightMargin'] = PAGE_MARGIN_RIGHT
      rules['SystemLeftMargin'] = 0
      rules['SystemRightMargin'] = 0
      rules.VoiceSpacingMultiplierVexflow = spacing.voiceSpacingMultiplier
      rules.VoiceSpacingAddendVexflow = spacing.voiceSpacingAddend
      await pause()
      const tr = now()
      osmd.render()
      drawWavyGlissandos(osmd)
      engraveMs += now() - tr
      check()

      progress('extracting', 0)
      await pause()
      const tx = now()
      const page = readPageMeasures(osmd, container, input.occurrences.length)
      const mapping = mapNotes(input.notes, page.graphics, options.onlyPiano)
      const units = labelUnits(input, page, mapping)
      // The onset gaps alone can force another engraving. Skip the remaining SVG
      // measurements and label placement on a page we already know we will discard.
      let canRetry = iteration < maxIterations
      if (canRetry) {
        const { factor, requiredWidth } = pageSpacing(units, page, label, pageWidth)
        // A single bar wider than the canvas cap cannot be helped by wider spacing (R17).
        canRetry = requiredWidth <= widthCap + 1
        if (canRetry && factor > 1 + 1 / pageWidth) {
          if (requiredWidth > pageWidth + 1) {
            pageWidth = Math.ceil(Math.min(widthCap, pageWidth * 3, pageWidth + (requiredWidth - pageWidth) * 1.25))
            container.style.width = `${pageWidth}px`
          }
          const growth = Math.min(3, 1 + (factor - 1) * 1.25)
          spacing = { ...spacing, voiceSpacingMultiplier: round(spacing.voiceSpacingMultiplier * growth, 3) }
          failuresPerIteration.push(null)
          extractMs += now() - tx
          continue
        }
      }
      const ex = extractPage(page)
      const occurrences = pageOccurrences(input, ex, measureLabel, (text) => numberBoxWidth(text, measure, family))
      extractMs += now() - tx
      check()

      progress('labels', 0)
      await pause()
      const tlab = now()
      const result = layoutSystemLabels(units, ex, occurrences, label.w, label.h, fontPx, room)
      labelMs += now() - tlab
      failuresPerIteration.push(result.failures.length)

      if (canRetry && result.failures.length > units.length * CALLOUT_TOLERANCE) {
        const factor = Math.min(2, Math.max(1.15, result.spacingDemand))
        spacing = { ...spacing, voiceSpacingMultiplier: round(spacing.voiceSpacingMultiplier * factor, 3) }
        continue
      }

      progress('partitioning', 0)
      await pause()
      const tp = now()
      const order = result.labels
        .map((l, unit) => ({ l, unit }))
        .sort((a, b) => a.l.occ - b.l.occ || a.l.box.x - b.l.box.x || a.l.box.y - b.l.box.y)
      const engravedLabels: LabelBox[] = order.map(({ l }, id) => ({
        ...l,
        id,
        box: roundBox(l.box),
        tx: round(l.tx),
        ty: round(l.ty),
      }))
      const labelOfUnit = new Map(order.map(({ unit }, id) => [unit, id]))
      const engravedPartial = partialGeometry(result.partial, labelOfUnit)
      const engravedNotes = noteGeometry(input, ex, mapping, labelOfUnit)
      const systemOf = (occ: number): number => ex.systemOfOcc[Math.max(0, Math.min(ex.systemOfOcc.length - 1, occ))]!
      const ottavas = ottavaGeometry(input, ex.ottavas, occurrences, ex.staves, {
        stavesOf: (occ) => ex.systems[systemOf(occ)]!.staves,
        inSystem: (r, occ) => nearestSystem(ex.systems, r.box.y + r.box.h / 2) === systemOf(occ),
      })

      tagElements(input, ex, mapping, ottavas.raw)
      const svgNodes = ex.svgNodes
      sanitizeSvgTree(ex.svg)
      await pause()

      // Each system's content extent (engraved y): its marks, labels, number, ottava brackets.
      const startOccOfSpan = new Map(input.ottavas.map((o) => [o.index, o.startOcc]))
      const extras: Box[][] = ex.systems.map((s) => [s.content, occurrences[s.occStart]!.labelBox])
      for (const l of engravedLabels) extras[systemOf(l.occ)]!.push(l.box)
      const occOf = (c: PartialChord): number => engravedLabels[c.labels[0]!]!.occ
      ottavas.geometry.forEach((g) => {
        if (g) extras[systemOf(startOccOfSpan.get(g.span) ?? 0)]!.push(g.box)
      })
      const extents = extras.map((boxes) => unionAll(boxes)!)
      const stacked = stackSystems(
        extents.map((e) => [e.y - PAD, e.y + e.h + PAD] as const),
        PAGE_SYSTEM_GAP,
      )
      const right = Math.max(...extents.map((e) => e.x + e.w), occurrences.at(-1)?.x1 ?? 0)
      const width = Math.ceil(Math.max(pageWidth, right + PAD))
      const firstLabelOfOcc = labelIndexByOcc(engravedLabels, occurrences.length)
      const segments = partitionPage(
        ex.systems.map((s, k) => ({
          occStart: s.occStart,
          occEnd: s.occEnd,
          elements: s.elements,
          y0: stacked[k]!.y0,
          y1: stacked[k]!.y1,
          dy: stacked[k]!.dy,
          labelStart: firstLabelOfOcc[s.occStart]!,
          labelEnd: firstLabelOfOcc[s.occEnd]!,
        })),
        width,
      )

      // Every coordinate to page y.
      const dyOf = (occ: number): number => stacked[systemOf(occ)]!.dy
      const systems: SystemGeometry[] = ex.systems.map((s, k) => ({
        index: k,
        occStart: s.occStart,
        occEnd: s.occEnd,
        y0: stacked[k]!.y0,
        y1: stacked[k]!.y1,
        staves: shiftStaves(s.staves, stacked[k]!.dy),
      }))
      const pageOccurrencesOut = occurrences.map((o) => shiftOccurrence(o, dyOf(o.occ), systemOf(o.occ)))
      const notes = engravedNotes.map((n) => (n ? shiftNote(n, dyOf(n.occ), systemOf(n.occ)) : null))
      const labels = engravedLabels.map((l) => shiftLabel(l, dyOf(l.occ)))
      const partial = engravedPartial.map((c) => shiftPartial(c, dyOf(occOf(c))))
      const ottavaGeometryOut = ottavas.geometry.map((g): OttavaGeometry | null =>
        g ? shiftOttava(g, dyOf(startOccOfSpan.get(g.span) ?? 0)) : null,
      )
      const partitionMs = now() - tp

      const stats: LayoutStats = {
        loadMs,
        engraveMs,
        extractMs,
        labelMs,
        partitionMs,
        totalMs: now() - t0,
        svgNodes,
        segmentBytes: segments.reduce((n, s) => n + s.svg.length, 0),
        labelFailuresPerIteration: failuresPerIteration,
        placements: result.placements,
      }
      const layout: PreparedLayout = {
        format: PREPARED_LAYOUT_FORMAT,
        key: layoutKey({
          ...(options.onlyPiano ? { onlyPiano: options.onlyPiano } : {}),
          scoreVersionId: input.scoreVersionId,
          renderer,
          labelChars: options.labels.maxChars,
          labelFontPx: fontPx,
          labelRoom: room,
          segmentWidth,
          mode: 'page',
          pageWidth: requestedWidth,
          ...maxWidth,
        }),
        scoreVersionId: input.scoreVersionId,
        renderer: { name: renderer.name, version: renderer.version },
        params: {
          labelChars: options.labels.maxChars,
          labelFontPx: fontPx,
          labelRoom: room,
          labelW: label.w,
          labelH: label.h,
          segmentWidth,
          spacing,
          iterations: iteration,
          pageWidth,
        },
        width,
        top: 0,
        height: stacked.at(-1)?.y1 ?? 0,
        staves: systems[0]?.staves ?? [],
        occurrences: pageOccurrencesOut,
        notes,
        labels,
        partial,
        ottavas: ottavaGeometryOut,
        contexts: [],
        contextChanges: [],
        segments,
        report: {
          ...mapping.report,
          ottavasMapped: ottavas.geometry.filter((g) => g?.engraved).length,
          ottavasUnmapped: ottavas.unmapped,
        },
        stats,
        mode: 'page',
        systems,
      }
      progress('done', 1)
      return layout
    }
  } finally {
    if (osmd) discardOsmd(mod, osmd)
    osmd = undefined
    container.remove()
  }
}

/** Let whole bars wrap first. Only a bar already alone on its system can widen the canvas. */
function pageSpacing(
  units: readonly LabelUnitInput[],
  ex: ReturnType<typeof readPageMeasures>,
  label: { w: number; h: number },
  width: number,
): { factor: number; requiredWidth: number } {
  const bySystem: LabelUnitInput[][] = ex.ranges.map(() => [])
  for (const unit of units) bySystem[ex.systemOfOcc[unit.occ] ?? 0]!.push(unit)
  let factor = 1
  let requiredWidth = width
  for (const system of ex.ranges) {
    const demand = labelSpacingDemand({ units: bySystem[system.index]!, labelW: label.w, labelH: label.h, width })
    factor = Math.max(factor, demand.factor)
    if (system.occEnd - system.occStart === 1) requiredWidth = Math.max(requiredWidth, demand.width)
  }
  return { factor, requiredWidth }
}

/**
 * Bar geometry in engraved coordinates: the strip's onset anchors, the system, and a measure
 * number box placed (R6) only for the bar opening each system; the other bars keep a nominal box
 * that is neither drawn nor an obstacle.
 */
function pageOccurrences(
  input: RenderInput,
  ex: PageExtraction,
  measureLabel: (number: string, pass: number) => string,
  numberWidth: (text: string) => number,
): OccurrenceGeometry[] {
  const starts = new Set(ex.systems.map((s) => s.occStart))
  // The default text is formatted again where it is drawn, in the language of the moment.
  const localized = measureLabel === defaultMeasureLabel
  return input.occurrences.map((o, i) => {
    const m = ex.measures[i]!
    const system = ex.systems[ex.systemOfOcc[i]!]!
    const duration = toNumber(o.duration)
    const text = measureLabel(o.number, o.pass)
    const w = numberWidth(text)
    const top = system.staves[0]?.top ?? 0
    const box = starts.has(i)
      ? placeMeasureNumbers([{ x0: m.x0, w }], system.obstacles, top, NUMBER_BOX_H)[0]!
      : { x: m.x0 + 2, y: top + NUMBER_OFFSET_Y, w, h: NUMBER_BOX_H }
    return {
      occ: i,
      x0: round(m.x0),
      x1: round(m.x1),
      start: toNumber(o.start),
      duration,
      anchors: measureAnchors(m, duration),
      label: text,
      ...(localized ? { number: o.number, pass: o.pass } : {}),
      labelBox: roundBox(box),
      system: system.index,
    }
  })
}

/**
 * `layoutLabels` per system, against that system's own marks and its measure number only: after
 * restacking no other system can meet its labels. Results are merged in unit order.
 */
function layoutSystemLabels(
  units: readonly LabelUnitInput[],
  ex: PageExtraction,
  occurrences: readonly OccurrenceGeometry[],
  labelW: number,
  labelH: number,
  fontPx: number,
  room: LabelRoom,
): LabelLayoutResult {
  const bySystem = ex.systems.map(() => [] as number[])
  units.forEach((u, i) => bySystem[ex.systemOfOcc[u.occ] ?? 0]!.push(i))
  const labels: LabelLayoutResult['labels'][number][] = new Array(units.length)
  const failures: number[] = []
  const placements: Record<LabelPlacement, number> = { right: 0, stagger: 0, left: 0, stack: 0, callout: 0 }
  const partial: PartialChord[] = []
  let spacingDemand = 1
  ex.systems.forEach((s, k) => {
    const ids = bySystem[k]!
    if (!ids.length) return
    const res = layoutLabels({
      units: ids.map((i) => inBar(units[i]!, occurrences)),
      obstacles: [...s.obstacles, occurrences[s.occStart]!.labelBox],
      staves: s.staves,
      labelW,
      labelH,
      fontPx,
      room,
    })
    res.labels.forEach((l, j) => (labels[ids[j]!] = l))
    for (const f of res.failures) failures.push(ids[f]!)
    for (const c of res.partial) partial.push({ ...c, labels: c.labels.map((j) => ids[j]!) })
    for (const key of Object.keys(placements) as LabelPlacement[]) placements[key] += res.placements[key]
    spacingDemand = Math.max(spacingDemand, res.spacingDemand)
  })
  return { labels, failures: failures.sort((a, b) => a - b), spacingDemand, placements, partial }
}
