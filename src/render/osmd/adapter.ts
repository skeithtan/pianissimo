import { drawWavyGlissandos } from './glissando'
import { SCORE_SERIF } from './scoreFonts'
import { loadEngravingScore } from './loadScore'
import { pianoForStaff } from '../../core/model/score'
import { msg } from '../../i18n/messages'
/**
 * OSMD 2.2.1 renderer adapter (spec "MusicXML engraving" row, "Execution and rendering
 * architecture"; DECISIONS R1–R3). One `prepare` call:
 *  1. loads OSMD lazily and engraves `renderXml` as one horizontal staffline in an attached,
 *     hidden container;
 *  2. extracts note, measure, staff, ottava and glyph geometry and maps every notehead to its
 *     `PerformedNote.index`;
 *  3. places the app-drawn measure numbers clear of engraved marks (R6), then reserves a
 *     worst-case label box beside every notehead (all-notes layout, R3), avoiding notation and
 *     numbers; box widths come from the strip's real font (`labels/metrics.ts`); when too many
 *     labels would need a callout it widens spacing for both staves together and engraves again
 *     (bounded iterations);
 *  4. tags notehead / hand / ottava elements, sanitizes the SVG, partitions it into measure-range
 *     segments and discards the complete tree and the OSMD instance.
 */
import { add, toNumber } from '../../core/music/rational'
import { layoutKey } from '../cache'
import { pianoView } from '../duet'
import { buildContexts } from '../context'
import { round, roundBox, unionAll } from '../geom'
import { layoutLabels, type LabelUnitInput } from '../labels/layout'
import {
  type TextMeasurer,
  NUMBER_BOX_H,
  canvasMeasurer,
  estimateMeasurer,
  labelBoxSize,
  LABEL_FONT_FAMILY,
  LABEL_FONT_PX,
  loadLabelFont,
  numberBoxWidth,
  uiFontFamily,
} from '../labels/metrics'
import { placeMeasureNumbers } from '../labels/numbers'
import { mapNotes, type NoteMapping } from '../mapping'
import { DEFAULT_SEGMENT_WIDTH, partitionSvg, segmentBounds } from '../partition'
import { sanitizeSvgTree } from '../sanitize'
import {
  PREPARED_LAYOUT_FORMAT,
  type Box,
  type LabelBox,
  type LabelRoom,
  type LayoutStats,
  type NoteGeometry,
  type OccurrenceGeometry,
  type OttavaGeometry,
  type PartialChord,
  type PreparedLayout,
  type PrepareOptions,
  type PrepareStage,
  type RenderInput,
  type RendererAdapter,
  type SpacingParams,
  type StaffGeometry,
} from '../types'
import { stageBoundary } from './boundary'
import { extract, type Extraction, type RawMeasure, type RawOttava } from './extract'
import { loadOsmd } from './load'
import { preparePage } from './page'
import type { OsmdInstance, OsmdModule } from './osmd-types'

export const OSMD_VERSION = '2.2.1'
/**
 * Bump when extraction, label layout or segment output changes (part of the cache key).
 * pn-3: label and measure-number widths from font metrics; numbers placed clear of notation.
 * pn-4: label boxes measured in the self-hosted label font (R14).
 * pn-5: default label size 13.5 px (was 12): wider and taller reserved label boxes.
 * pn-6: measure-sized segments without the neighboring measures copied in (PF6).
 * pn-7: a mid-bar clef change switches the sticky clef where its change clef is drawn.
 * pn-8: label rooms ('hints': tight spacing, hint callouts, R3 revised).
 * pn-9: labels in Inter Bold (wider boxes), SF Compact dropped (R14 revised).
 * pn-10: portrait note-name spacing reserves room before stacking labels (U65).
 * pn-11: local ink bounds for the timing cue (U114).
 * pn-12: opening clef, key and meter tagged for the strip's pinned layer (U125).
 * pn-13: authored fingerings follow their source notes in strip and page views.
 * pn-14: repeated tuplet numbers and wavy glissandos follow the score.
 * Still pn-14: on-demand curve sampling (same layouts) and the combined spacing retry (PF11).
 * pn-15: duet piano identity and single-piano views.
 */
export const ADAPTER_VERSION = 'pn-18'
export const RENDERER_NAME = 'osmd'
export const RENDERER_VERSION = `${OSMD_VERSION}+${ADAPTER_VERSION}`

/** Label-aware default: OSMD 0.85 × ~1.65 leaves room for a label beside nearly every notehead. */
export const DEFAULT_SPACING: SpacingParams = { voiceSpacingMultiplier: 1.4, voiceSpacingAddend: 3 }
/** Room 'hints' (Labels Off): tight, no room reserved for names (OSMD's own default is 0.85). */
export const HINTS_SPACING: SpacingParams = { voiceSpacingMultiplier: 1, voiceSpacingAddend: 3 }

/** The first engraving's spacing for a label room. */
export function defaultSpacing(room: LabelRoom = 'all'): SpacingParams {
  return room === 'hints' ? HINTS_SPACING : DEFAULT_SPACING
}
/** Width limit for the one horizontal system (layout px); far beyond any practical score. */
const MAX_SHEET_WIDTH = 50_000_000
/** Widen spacing when more than this share of labels would need a callout. */
export const CALLOUT_TOLERANCE = 0.005
/**
 * From this many labels the strip's first retry combines two minimum increases (PF11). Below it
 * another engraving costs about a tenth of a second, so the retry widens only as far as measured.
 */
const COMBINED_RETRY_LABELS = 500

export const OSMD_OPTIONS = {
  defaultFontFamily: SCORE_SERIF,
  autoResize: false,
  backend: 'svg',
  renderSingleHorizontalStaffline: true,
  pageFormat: 'Endless',
  drawTitle: false,
  drawSubtitle: false,
  drawComposer: false,
  drawLyricist: false,
  drawCredits: false,
  drawPartNames: false,
  drawPartAbbreviations: false,
  drawMeasureNumbers: false,
  newSystemFromXML: false,
  newPageFromXML: false,
  newSystemFromNewPageInXML: false,
  autoGenerateMultipleRestMeasuresFromRestMeasures: false,
  disableCursor: true,
  stretchLastSystemLine: false,
} as const

export function defaultMeasureLabel(number: string, pass: number): string {
  return pass > 1 ? msg('{0} (pass {1})', number, pass) : number
}

/**
 * Reserved label box for `maxChars` at `fontPx`. With a measurer (the adapter passes the canvas
 * one) the width is the widest label of that naming family in the strip's font; without, the
 * deterministic 0.62 em estimate.
 */
export function labelMetrics(
  maxChars: number,
  fontPx: number,
  measure: TextMeasurer = estimateMeasurer,
  family?: string,
): { w: number; h: number } {
  return labelBoxSize(maxChars, fontPx, measure, family)
}

export class Aborted extends Error {
  constructor() {
    super(msg('Layout preparation was canceled'))
    this.name = 'AbortError'
  }
}

const now = (): number => performance.now()

export class OsmdRenderer implements RendererAdapter {
  readonly name = RENDERER_NAME
  readonly version = RENDERER_VERSION

  async prepare(input: RenderInput, options: PrepareOptions): Promise<PreparedLayout> {
    if (options.onlyPiano) input = pianoView(input, options.onlyPiano)
    // Portrait page mode: wrapped systems (osmd/page.ts); everything below is the strip.
    if (options.mode === 'page') return preparePage(this, input, options)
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
    // Label boxes are measured in the label web font: load it first (R14).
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
    // Hints never widen the music: a hint without room beside its note is a callout.
    const maxIterations = room === 'hints' ? 1 : Math.max(1, options.maxIterations ?? 3)
    const measureLabel = options.measureLabel ?? defaultMeasureLabel

    progress('loading', 0)
    const tl = now()
    const mod = await loadOsmd()
    const loadMs = now() - tl
    check()

    const container = document.createElement('div')
    container.setAttribute('aria-hidden', 'true')
    container.style.cssText =
      'position:absolute;left:-200000px;top:0;width:1600px;visibility:hidden;pointer-events:none;contain:layout style'
    host.append(container)
    let osmd: OsmdInstance | undefined = createOsmd(mod, container, { ...OSMD_OPTIONS })
    try {
      progress('engraving', 0)
      const te = now()
      await loadEngravingScore(osmd, input.renderXml, mod)
      check()
      let engraveMs = now() - te
      let extractMs = 0
      let labelMs = 0
      let spacing = options.spacing ?? defaultSpacing(room)
      const failuresPerIteration: number[] = []

      for (let iteration = 1; ; iteration++) {
        check()
        // OSMD wraps a "single" staffline into new systems beyond SheetMaximumWidth (32767 px).
        osmd.EngravingRules.SheetMaximumWidth = MAX_SHEET_WIDTH
        osmd.EngravingRules.VoiceSpacingMultiplierVexflow = spacing.voiceSpacingMultiplier
        osmd.EngravingRules.VoiceSpacingAddendVexflow = spacing.voiceSpacingAddend
        await pause()
        const tr = now()
        osmd.render()
        drawWavyGlissandos(osmd)
        engraveMs += now() - tr
        check()

        progress('extracting', 0)
        await pause()
        const tx = now()
        const ex = extract(osmd, container, input.occurrences.length)
        const mapping = mapNotes(input.notes, ex.graphics, options.onlyPiano)
        const occurrences = occurrenceGeometry(input, ex, measureLabel, (text) => numberBoxWidth(text, measure, family))
        extractMs += now() - tx
        check()

        progress('labels', 0)
        await pause()
        const tlab = now()
        const units = labelUnits(input, ex, mapping).map((u) => inBar(u, occurrences))
        const obstacles = [...ex.obstacles, ...occurrences.map((o) => o.labelBox)]
        const result = layoutLabels({
          units,
          obstacles,
          staves: ex.staves,
          labelW: label.w,
          labelH: label.h,
          fontPx,
          room,
        })
        labelMs += now() - tlab
        failuresPerIteration.push(result.failures.length)

        const tooMany = result.failures.length > Math.max(0, units.length * CALLOUT_TOLERANCE)
        if (tooMany && iteration < maxIterations) {
          // A notehead or accidental occupies part of the measured gap at every spacing. On a long
          // score with two retries left, try their combined minimum increase (1.15 × 1.15).
          const combine = iteration === 1 && maxIterations >= 3 && units.length >= COMBINED_RETRY_LABELS
          const minimumFactor = combine ? 1.3225 : 1.15
          const factor = Math.min(2, Math.max(minimumFactor, result.spacingDemand))
          spacing = {
            voiceSpacingMultiplier: round(spacing.voiceSpacingMultiplier * factor, 3),
            voiceSpacingAddend: spacing.voiceSpacingAddend,
          }
          continue
        }

        progress('partitioning', 0)
        await pause()
        const tp = now()
        const order = result.labels
          .map((l, unit) => ({ l, unit }))
          .sort((a, b) => a.l.occ - b.l.occ || a.l.box.x - b.l.box.x || a.l.box.y - b.l.box.y)
        const labels: LabelBox[] = order.map(({ l }, id) => ({
          ...l,
          id,
          box: roundBox(l.box),
          tx: round(l.tx),
          ty: round(l.ty),
        }))
        const labelOfUnit = new Map(order.map(({ unit }, id) => [unit, id]))
        const partial = partialGeometry(result.partial, labelOfUnit)
        const notes = noteGeometry(input, ex, mapping, labelOfUnit)
        const ottavas = ottavaGeometry(input, ex.ottavas, occurrences, ex.staves)

        tagElements(input, ex, mapping, ottavas.raw)
        const svgNodes = ex.svgNodes
        sanitizeSvgTree(ex.svg)
        await pause()

        const bboxOf = (el: Element): Box => {
          const b = (el as SVGGraphicsElement).getBBox()
          return { x: b.x, y: b.y, w: b.width, h: b.height }
        }
        const { contexts, changes } = buildContexts({
          staves: ex.staves,
          glyphs: ex.glyphs,
          occX: occurrences.map((o) => o.x0),
          occStart: occurrences.map((o) => o.start),
          xAt: (occ, offset) => positionX(occurrences, occ, offset),
          clefs: input.clefs,
          keys: input.keys,
          meters: input.meters,
          bbox: bboxOf,
        })
        // The strip draws these glyphs in its own layer so they can stop at the viewport edge.
        // Keep the tagged originals in the segments for first-bar excerpts.
        if (changes[0]?.openingX !== undefined) {
          for (const staff of ex.glyphs) {
            const opening = staff[0]
            opening?.clef?.classList.add('pn-opening-signature')
            opening?.key?.classList.add('pn-opening-signature')
            opening?.time?.classList.add('pn-opening-signature')
          }
        }

        const extraInk = [
          ...labels.map((l) => l.box),
          ...occurrences.map((o) => o.labelBox),
          ...ottavas.geometry.filter((g): g is OttavaGeometry => g !== null).map((g) => g.box),
        ]
        const extent = unionAll([ex.content, ...extraInk])!
        const pad = 6
        const top = Math.floor(extent.y - pad)
        const height = Math.ceil(extent.y + extent.h + pad) - top
        const width = Math.ceil(Math.max(extent.x + extent.w, occurrences.at(-1)?.x1 ?? 0) + pad)
        const bounds = segmentBounds(occurrences, width, segmentWidth)
        await pause()
        const firstLabelOfOcc = labelIndexByOcc(labels, occurrences.length)
        const segments = partitionSvg(ex.svg, bounds, top, height, (b) => [
          firstLabelOfOcc[b.occStart]!,
          firstLabelOfOcc[b.occEnd]!,
        ])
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
        const renderer = { name: this.name, version: this.version }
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
          }),
          scoreVersionId: input.scoreVersionId,
          renderer,
          params: {
            labelChars: options.labels.maxChars,
            labelFontPx: fontPx,
            labelRoom: room,
            labelW: label.w,
            labelH: label.h,
            segmentWidth,
            spacing,
            iterations: iteration,
          },
          width,
          top,
          height,
          staves: ex.staves,
          occurrences,
          notes,
          labels,
          partial,
          ottavas: ottavas.geometry,
          contexts,
          contextChanges: changes,
          segments,
          report: {
            ...mapping.report,
            ottavasMapped: ottavas.geometry.filter((g) => g?.engraved).length,
            ottavasUnmapped: ottavas.unmapped,
          },
          stats,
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
}

/** Engravings in flight: they share OSMD's calculator statics. */
let engravings = 0

/** A new OSMD instance for one engraving; give it back with `discardOsmd`. */
export function createOsmd(mod: OsmdModule, container: HTMLElement, options: Record<string, unknown>): OsmdInstance {
  const osmd = new mod.OpenSheetMusicDisplay(container, options)
  osmd.EngravingRules.VexFlowTextFontFamily = SCORE_SERIF
  // Keep the number on every tuplet unless the score explicitly hides it.
  osmd.EngravingRules.TupletNumberLimitConsecutiveRepetitions = false
  engravings++
  return osmd
}

/**
 * Lets go of everything an engraving made. `clear()` alone is not enough: OSMD's calculator
 * statics (`MusicSheetCalculator.TextMeasurer`, `.stafflineNoteCalculator`) keep the last
 * instance's `EngravingRules` reachable, and its `NoteToGraphicalNoteMap` holds every graphical
 * note and, through VexFlow, the engraved SVG tree, until the next engraving replaces them. The
 * map is emptied here, and the statics are unset once no other engraving is using them (every
 * new instance sets them again).
 */
export function discardOsmd(mod: OsmdModule, osmd: OsmdInstance): void {
  engravings--
  try {
    osmd.clear()
  } catch {
    // The instance is discarded either way.
  }
  try {
    osmd.EngravingRules.clearMusicSheetObjects?.()
  } catch {
    // As above.
  }
  const statics = mod.MusicSheetCalculator
  if (engravings > 0 || !statics) return
  statics.TextMeasurer = undefined
  statics.stafflineNoteCalculator = undefined
}

export function labelIndexByOcc(labels: readonly LabelBox[], occCount: number): number[] {
  const first = new Array<number>(occCount + 1).fill(labels.length)
  for (let i = labels.length - 1; i >= 0; i--) first[labels[i]!.occ] = i
  for (let o = occCount - 1; o >= 0; o--) first[o] = Math.min(first[o]!, first[o + 1]!)
  return first
}

function occurrenceGeometry(
  input: RenderInput,
  ex: Pick<Extraction, 'measures' | 'staves' | 'obstacles'>,
  measureLabel: (number: string, pass: number) => string,
  numberWidth: (text: string) => number,
): OccurrenceGeometry[] {
  const measures: readonly RawMeasure[] = ex.measures
  const texts = input.occurrences.map((o) => measureLabel(o.number, o.pass))
  // The default text is formatted again where it is drawn, in the language of the moment.
  const localized = measureLabel === defaultMeasureLabel
  const numberBoxes = placeMeasureNumbers(
    input.occurrences.map((_, i) => ({ x0: measures[i]!.x0, w: numberWidth(texts[i]!) })),
    ex.obstacles,
    ex.staves[0]?.top ?? 0,
    NUMBER_BOX_H,
  )
  return input.occurrences.map((o, i) => {
    const m = measures[i]!
    const duration = toNumber(o.duration)
    const anchors = measureAnchors(m, duration)
    const text = texts[i]!
    const labelBox = roundBox(numberBoxes[i]!)
    return {
      occ: i,
      x0: round(m.x0),
      x1: round(m.x1),
      start: toNumber(o.start),
      duration,
      anchors,
      label: text,
      ...(localized ? { number: o.number, pass: o.pass } : {}),
      labelBox,
    }
  })
}

/** Onset anchors of one engraved measure (see `OccurrenceGeometry.anchors`). */
export function measureAnchors(m: RawMeasure, duration: number): [number, number][] {
  const anchors: [number, number][] = []
  for (const [pos, x] of m.entries) {
    if (pos >= duration - 1e-9) continue
    const prev = anchors.at(-1)
    anchors.push([pos, round(prev ? Math.max(prev[1], x) : x)])
  }
  if (!anchors.length || anchors[0]![0] > 1e-9)
    anchors.unshift([0, round(Math.min(m.contentX, anchors[0]?.[1] ?? m.contentX))])
  anchors.push([duration, round(m.x1)])
  return anchors
}

export function labelUnits(
  input: RenderInput,
  ex: Pick<Extraction, 'graphics'>,
  mapping: NoteMapping,
): LabelUnitInput[] {
  return mapping.units.map((notes) => {
    const graphics = notes.map((n) => ex.graphics[mapping.graphicOf[n]!]!)
    const first = input.notes[notes[0]!]!
    const g0 = graphics[0]!
    return {
      notes,
      occ: g0.occ,
      staff: g0.staff,
      hand: first.hand,
      head: unionAll(graphics.map((g) => g.head))!,
      x: g0.x,
      group: `${first.occ}|${toNumber(first.onsetInMeasure)}${first.grace ? '|g' : ''}`,
      tied: notes.every((n) => input.notes[n]!.tieContinuation === true),
    }
  })
}

/** The unit with its measure's barlines, which its name should not cross. */
export function inBar(unit: LabelUnitInput, occurrences: readonly OccurrenceGeometry[]): LabelUnitInput {
  const o = occurrences[unit.occ]
  return o ? { ...unit, bar: [o.x0, o.x1] } : unit
}

export function noteGeometry(
  input: RenderInput,
  ex: Extraction,
  mapping: NoteMapping,
  labelOfUnit: ReadonlyMap<number, number>,
): (NoteGeometry | null)[] {
  return input.notes.map((n) => {
    const gid = mapping.graphicOf[n.index]!
    if (gid < 0) return null
    const g = ex.graphics[gid]!
    return {
      index: n.index,
      occ: n.occ,
      staff: g.staff,
      hand: n.hand,
      head: roundBox(g.head),
      x: round(g.x),
      label: labelOfUnit.get(mapping.unitOf[n.index]!) ?? -1,
      graphic: g.graphic,
    }
  })
}

/** Partly named chords by label id instead of unit index, rounded like the labels. */
export function partialGeometry(
  partial: readonly PartialChord[],
  labelOfUnit: ReadonlyMap<number, number>,
): PartialChord[] {
  return partial.map((c) => ({
    labels: c.labels.map((unit) => labelOfUnit.get(unit)!),
    ys: c.ys.map((y) => round(y)),
    spots: c.spots.map((list) =>
      list.map((s) => ({ ...s, box: roundBox(s.box), tx: round(s.tx), ty: round(s.ty), cost: round(s.cost) })),
    ),
  }))
}

const OTTAVA_TEXT: Record<string, string> = { '8up': '8va', '8down': '8vb', '15up': '15ma', '15down': '15mb' }

/** x of a performance position on the strip (linear between onset anchors). */
export function positionX(occurrences: readonly OccurrenceGeometry[], occ: number, offset: number): number {
  const o = occurrences[occ]
  if (!o) return occurrences.at(-1)?.x1 ?? 0
  const a = o.anchors
  for (let i = 1; i < a.length; i++) {
    const [p1, x1] = a[i]!
    if (offset <= p1) {
      const [p0, x0] = a[i - 1]!
      return p1 === p0 ? x0 : x0 + ((offset - p0) / (p1 - p0)) * (x1 - x0)
    }
  }
  return o.x1
}

export function ottavaGeometry(
  input: RenderInput,
  raw: readonly RawOttava[],
  occurrences: readonly OccurrenceGeometry[],
  staves: readonly StaffGeometry[],
  page?: {
    /** The staves of the system holding bar `occ` (fallback brackets). */
    readonly stavesOf: (occ: number) => readonly StaffGeometry[]
    /** Whether an engraved bracket lies in the system holding bar `occ`. */
    readonly inSystem: (r: RawOttava, occ: number) => boolean
  },
): { geometry: (OttavaGeometry | null)[]; unmapped: number[]; raw: Map<number, RawOttava> } {
  const used = new Set<RawOttava>()
  const byIndex = new Map<number, RawOttava>()
  const geometry: (OttavaGeometry | null)[] = []
  const unmapped: number[] = []
  for (const span of input.ottavas) {
    const text = OTTAVA_TEXT[`${span.size}${span.sounds}`] ?? `${span.size}`
    const occStart = input.occurrences[span.startOcc]?.start
    const startX = occStart ? positionX(occurrences, span.startOcc, toNumber(span.start) - toNumber(occStart)) : 0
    let best: RawOttava | undefined
    for (const r of raw) {
      if (used.has(r) || r.staff !== span.staff || r.text !== text) continue
      if (Math.abs(r.startX - startX) > 80) continue
      if (page && !page.inSystem(r, span.startOcc)) continue
      if (!best || Math.abs(r.startX - startX) < Math.abs(best.startX - startX)) best = r
    }
    if (best) {
      used.add(best)
      byIndex.set(span.index, best)
      geometry[span.index] = {
        span: span.index,
        staff: span.staff,
        box: roundBox(best.box),
        labelBox: roundBox(best.labelBox),
        text,
        engraved: true,
      }
      continue
    }
    unmapped.push(span.index)
    const endOccStart =
      input.occurrences[span.endOcc]?.start ?? add(input.occurrences.at(-1)!.start, input.occurrences.at(-1)!.duration)
    const endX = positionX(occurrences, span.endOcc, toNumber(span.end) - toNumber(endOccStart))
    const staff = (page ? page.stavesOf(span.startOcc) : staves).find((s) => s.index === span.staff)
    const y = span.sounds === 'up' ? (staff?.top ?? 0) - 34 : (staff?.bottom ?? 0) + 14
    const labelBox: Box = { x: round(startX - 6), y: round(y), w: text.length * 8, h: 18 }
    geometry[span.index] = {
      span: span.index,
      staff: span.staff,
      box: roundBox({ x: labelBox.x, y: labelBox.y, w: Math.max(labelBox.w, endX - labelBox.x), h: labelBox.h }),
      labelBox,
      text,
      engraved: false,
    }
  }
  for (let i = 0; i < geometry.length; i++) geometry[i] ??= null
  return { geometry, unmapped, raw: byIndex }
}

/** Adds `data-n` (notes), `data-h` (hand) and `data-o` (ottava span) before sanitizing strips ids. */
export function tagElements(
  input: RenderInput,
  ex: Extraction,
  mapping: NoteMapping,
  ottavas: ReadonlyMap<number, RawOttava>,
): void {
  const notesOfGraphic = new Map<number, number[]>()
  input.notes.forEach((n) => {
    const gid = mapping.graphicOf[n.index]!
    if (gid < 0) return
    const list = notesOfGraphic.get(gid)
    if (list) list.push(n.index)
    else notesOfGraphic.set(gid, [n.index])
  })
  const handOfNoteId = new Map<string, string>()
  for (const [gid, notes] of notesOfGraphic) {
    ex.headEls[gid]!.setAttribute('data-n', notes.join(' '))
    const hand = input.notes[notes[0]!]!.hand
    const group = ex.noteGroupEls[gid]
    group?.setAttribute('data-h', hand)
    if (input.staves.length === 4)
      group?.setAttribute('data-piano', String(pianoForStaff(input.notes[notes[0]!]!.staff)))
    const sid = ex.graphics[gid]!.graphic
    if (sid) handOfNoteId.set(sid, hand)
  }
  for (const el of ex.svg.querySelectorAll('[id^="vf-auto"]')) {
    const m = /^vf-(auto\d+)/.exec(el.id)
    const hand = m ? handOfNoteId.get(m[1]!) : undefined
    if (hand && !el.hasAttribute('data-h')) el.setAttribute('data-h', hand)
  }
  for (const [span, raw] of ottavas) for (const el of raw.elements) el.setAttribute('data-o', String(span))
}
