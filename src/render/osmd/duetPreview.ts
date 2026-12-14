/** Engrave the first line of a short passage at one scale for both pianos. */
import { positionToX } from '../strip/scroll'
import { createOsmd, discardOsmd, measureAnchors, OSMD_OPTIONS } from './adapter'
import { extractPage, readPageMeasures, type RawSystem } from './extract'
import { drawWavyGlissandos } from './glissando'
import { loadOsmd } from './load'
import { loadEngravingScore } from './loadScore'
import { sanitizeSvgTree } from '../sanitize'
import type { OsmdInstance } from './osmd-types'

/** Only the normalized, unfolded render XML enters this path. Its measures
 * are numbered 1…N independently of the printed numbers and repeat passes. */
export function previewSource(renderXml: string) {
  const doc = new DOMParser().parseFromString(renderXml, 'application/xml')
  const root = doc.documentElement
  const parts = Array.from(doc.getElementsByTagName('part'), (part) => ({
    part,
    bars: Array.from(part.children),
    changes: Array.from(part.querySelectorAll('measure > attributes, octave-shift')),
  }))
  return (occ: number, count: number) => {
    const score = root.cloneNode(false) as Element
    for (const el of root.querySelectorAll(':scope > defaults, :scope > part-list')) score.append(el.cloneNode(true))
    for (const { part, bars, changes } of parts) {
      const excerpt = part.cloneNode(false) as Element
      const passage = bars.slice(occ, occ + count).map((bar, i) => {
        const copy = bar.cloneNode(true) as Element
        copy.setAttribute('number', String(i + 1))
        return copy
      })
      const first = passage[0]!
      const attributes = new Map<string, Element>()
      const shifts = new Map<string, Element>()
      const remember = (el: Element) => {
        for (const item of el.children) {
          if (['divisions', 'key', 'time', 'staves', 'clef', 'transpose', 'staff-details'].includes(item.localName))
            attributes.set(item.localName + (item.getAttribute('number') ?? '1'), item)
        }
      }
      const shiftKey = (shift: Element) =>
        (shift.closest('direction')?.querySelector('staff')?.textContent ?? '1') +
        ':' +
        (shift.getAttribute('number') ?? '1')
      const track = (shift: Element) => {
        if (shift.getAttribute('type') === 'stop') shifts.delete(shiftKey(shift))
        else if (shift.getAttribute('type') !== 'continue') shifts.set(shiftKey(shift), shift)
      }
      for (const change of changes) {
        if (Number(change.closest('measure')!.getAttribute('number')) > occ) break
        if (change.localName === 'attributes') remember(change)
        else track(change)
      }
      // Leading attributes override the previous bar. Mid-bar changes stay in place.
      while (first.firstElementChild?.localName === 'attributes') {
        remember(first.firstElementChild)
        first.firstElementChild.remove()
      }
      const start = doc.createElement('attributes')
      for (const item of attributes.values()) start.append(item.cloneNode(true))
      const held = Array.from(shifts.values(), (shift) => shift.closest('direction')!.cloneNode(true))
      for (const bar of passage) {
        for (const shift of bar.querySelectorAll('octave-shift')) track(shift)
      }
      first.prepend(start, ...held)
      // Clip an octave line crossing either edge to the notes of this excerpt.
      for (const shift of shifts.values()) {
        const stop = shift.closest('direction')!.cloneNode(true) as Element
        stop.querySelector('octave-shift')!.setAttribute('type', 'stop')
        passage.at(-1)!.append(stop)
      }
      excerpt.append(...passage)
      score.append(excerpt)
    }
    // OSMD interprets a short string without the XML declaration as a URL.
    return '<?xml version="1.0" encoding="UTF-8"?>\n' + new XMLSerializer().serializeToString(score)
  }
}

export interface PianoPreview {
  readonly top: number
  readonly height: number
  readonly xAt: (position: number) => number
  readonly viewBox: string
  readonly marks: readonly Element[]
}

function splitPianos(system: RawSystem, xAt: PianoPreview['xAt']): [PianoPreview, PianoPreview] {
  const elements = system.elements.filter((el): el is SVGGraphicsElement => el instanceof SVGGraphicsElement)
  const lines = elements.filter((el) => el.classList.contains('staffline'))
  if (lines.length !== 4) throw new Error('Expected four engraved staves')
  const divider = (system.staves[1]!.bottom + system.staves[2]!.top) / 2
  // The system's left barline lives inside the last staff. Keeping it would
  // make the lower excerpt as tall as both pianos together.
  for (const line of lines) {
    for (const mark of line.querySelectorAll<SVGGraphicsElement>('.vf-connector, .vf-brace')) {
      const box = mark.getBBox()
      if (box.y < divider && box.y + box.height > divider) mark.remove()
    }
  }
  // Braces and barlines can be root siblings of the staff lines. Omit a
  // connector spanning both pianos, and keep the individual braces.
  const halves = [lines.slice(0, 2), lines.slice(2)]
  for (const el of elements) {
    if (lines.includes(el)) continue
    const box = el.getBBox()
    if (!box.height && !box.width) continue
    if (box.y + box.height <= divider) halves[0]!.push(el)
    else if (box.y >= divider) halves[1]!.push(el)
  }
  const bounds = halves.map((group) => {
    const boxes = group.map((el) => el.getBBox())
    return {
      left: Math.min(...boxes.map((b) => b.x)),
      right: Math.max(...boxes.map((b) => b.x + b.width)),
      top: Math.min(...boxes.map((b) => b.y)),
      bottom: Math.max(...boxes.map((b) => b.y + b.height)),
    }
  })
  const x = Math.min(...bounds.map((b) => b.left)) - 5
  const width = Math.max(...bounds.map((b) => b.right)) - x + 5
  const height = Math.max(...bounds.map((b) => b.bottom - b.top)) + 12
  const piano = (index: number) => {
    const b = bounds[index]!
    const top = (b.top + b.bottom - height) / 2
    const viewBox = [x, top, width, height].join(' ')
    const marks = halves[index]!.map((el) => el.cloneNode(true) as Element)
    return { top, height, viewBox, marks, xAt }
  }
  return [piano(0), piano(1)]
}

/** Engrave a few bars as a page. OSMD wraps on barlines using the actual
 * width of both parts, including keys, chords and changes of clef. */
export async function engraveExcerpt(
  xml: string,
  measures: readonly { start: number; duration: number }[],
  width: number,
  signal: AbortSignal,
) {
  const count = measures.length
  const mod = await loadOsmd()
  signal.throwIfAborted()
  const host = document.createElement('div')
  host.setAttribute('aria-hidden', 'true')
  host.style.cssText =
    'position:absolute;left:-20000px;top:0;visibility:hidden;pointer-events:none;contain:layout style'
  // OSMD uses 10 px between staff lines. Budget 6.5 px on wide rows so the
  // playback control doesn't cost a bar. Keep 7 px on smaller screens.
  const scale = width > 620 ? 0.65 : 0.7
  host.style.width = Math.round(width / scale + 100) + 'px'
  document.body.append(host)
  let osmd: OsmdInstance | undefined
  try {
    osmd = createOsmd(mod, host, {
      ...OSMD_OPTIONS,
      renderSingleHorizontalStaffline: false,
      stretchLastSystemLine: count > 1,
    })
    await loadEngravingScore(osmd, xml, mod)
    signal.throwIfAborted()
    osmd.render()
    drawWavyGlissandos(osmd)
    const page = readPageMeasures(osmd, host, count)
    sanitizeSvgTree(page.svg)
    const first = extractPage(page).systems[0]!
    // Retain the same onset anchors as the practice cursor, never the OSMD instance.
    const bars = page.measures.slice(0, first.occEnd).map((measure, i) => {
      const { start, duration } = measures[i]!
      return { start, duration, x1: measure.x1, anchors: measureAnchors(measure, duration) }
    })
    return { count: first.occEnd, pair: splitPianos(first, (position) => positionToX(bars, position)) }
  } finally {
    if (osmd) discardOsmd(mod, osmd)
    host.remove()
  }
}
