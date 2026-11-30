/**
 * Memorize's cover (`setMemoryCover`), shared by the strip and the page: empty manuscript in the
 * score's paper color over everything but the stretch just played. No glyph is hidden one by one
 * (a note the mapping left unmapped would leak) and nothing is re-engraved: the cover is drawn from
 * the layout (staves, bars, noteheads) and placed by onset column, in score coordinates, so browsing,
 * dragging, zooming or the review never slide hidden music into view.
 *
 * - `CoverColumns`: every onset column of the engraving (the bars' onset anchors) with the x where
 *   its region begins: right of the previous column's noteheads (with room for their dots and
 *   flags when there is room), left of its own noteheads by the room an accidental takes. A covered
 *   column is hidden whole, accidentals included; slurs, beams and hairpins crossing the edge are cut.
 * - `manuscriptMarkup`: staff lines, barlines and bar numbers for some bars, as SVG markup.
 * - `MemoryCover`: the cover itself over one band (the strip) or one band per system (the page):
 *   a clip before the shown stretch, one after it with a short feather at its edge, whole bands
 *   covered beyond them, and a filled notehead-sized mark for each accepted note still covered. An
 *   edge moving on writes transforms (and a clip's width) only, in the view's frame; a stretch
 *   covered again (a peek ending) fades in over `RECOVER_MS`.
 */
import { barLabel } from './scoreLanguage'
import type { OccurrenceGeometry, PreparedLayout, StaffGeometry } from '../types'

/** Room kept left of a column's noteheads for its accidentals (layout px; a staff space is 10). */
export const ACCIDENTAL_ROOM = 16
/** When there is room, the edge stays this far right of the previous noteheads (dots, flags). */
const TRAIL_ROOM = 12
/** A column with only rests: how far right of its entry its glyph reaches. */
const REST_WIDTH = 12
/** The soft edge at the cursor (layout px), narrower where the previous noteheads are closer. */
export const FEATHER = 10
/** A stretch covered again (a peek ending) fades in over this long (ms). */
export const RECOVER_MS = 300
/** Position tolerance (float whole notes). */
const EPS = 1e-6
const SVG_NS = 'http://www.w3.org/2000/svg'

/** What `setMemoryCover` shows: notation with an onset in [shownFrom, shownTo). */
export interface MemoryCoverWindow {
  readonly shownFrom: number
  readonly shownTo: number
}

export interface ColumnEdge {
  /** Layout x where the column's region begins: the cover's edge in front of it. */
  readonly x: number
  /** Room for the feather left of `x` that reaches neither the previous noteheads nor a barline. */
  readonly feather: number
  /** The bar holding the column. */
  readonly occ: number
}

interface Column {
  readonly position: number
  readonly occ: number
  readonly x: number
  readonly first: boolean
  left: number
  right: number
}

/** Where the cover's edges fall: one entry per onset column, in performance order. */
export class CoverColumns {
  readonly #positions: Float64Array
  readonly #edges: readonly ColumnEdge[]
  readonly #end: ColumnEdge
  /** The first column of each bar (its index in `#edges`). */
  readonly #firstOfOcc: Int32Array

  /** `opening`: layout x where the strip's opening signatures end (never covered). */
  constructor(layout: Pick<PreparedLayout, 'occurrences' | 'notes' | 'width'>, opening = -Infinity) {
    const occs = layout.occurrences
    const cols: Column[] = []
    const byOcc: number[][] = occs.map(() => [])
    this.#firstOfOcc = new Int32Array(occs.length)
    occs.forEach((o, i) => {
      this.#firstOfOcc[i] = cols.length
      const anchors = o.anchors.length > 1 ? o.anchors.slice(0, -1) : [[0, o.x0] as const]
      anchors.forEach(([at, x], k) => {
        byOcc[i]!.push(cols.length)
        cols.push({ position: o.start + at, occ: i, x, first: k === 0, left: Infinity, right: -Infinity })
      })
    })
    for (const g of layout.notes) {
      const list = g ? byOcc[g.occ] : undefined
      if (!g || !list?.length) continue
      let best = list[0]!
      for (const c of list) if (Math.abs(cols[c]!.x - g.x) < Math.abs(cols[best]!.x - g.x)) best = c
      const col = cols[best]!
      col.left = Math.min(col.left, g.head.x)
      col.right = Math.max(col.right, g.head.x + g.head.w)
    }
    this.#positions = Float64Array.from(cols, (c) => c.position)
    this.#edges = cols.map((c, i) => edgeOf(c, cols[i - 1], occs[c.occ]!, opening))
    this.#end = { x: layout.width, feather: 0, occ: Math.max(0, occs.length - 1) }
  }

  /** The edge in front of the first column at or after `position`; past the last one, the layout's end. */
  edgeAt(position: number): ColumnEdge {
    const p = this.#positions
    let lo = 0
    let hi = p.length
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      if (p[mid]! < position - EPS) lo = mid + 1
      else hi = mid
    }
    return this.#edges[lo] ?? this.#end
  }

  /** The edge in front of a bar's first column (where a covered line's notation begins). */
  firstEdge(occ: number): ColumnEdge {
    return this.#edges[this.#firstOfOcc[occ] ?? -1] ?? this.#end
  }
}

function edgeOf(c: Column, prev: Column | undefined, o: OccurrenceGeometry, opening: number): ColumnEdge {
  const left = c.left === Infinity ? c.x : c.left
  let lo: number
  if (c.first || !prev) {
    // After the barline and any clef, key or meter that opens the bar (its content starts at the
    // first anchor), but never into the room of the first note's accidentals.
    lo = Math.max(o.x0 + 1, Math.min(o.anchors[0]?.[1] ?? o.x0, left - ACCIDENTAL_ROOM) - 1)
    if (c.occ === 0) lo = Math.max(lo, opening + 1)
  } else {
    lo = (prev.right === -Infinity ? prev.x + REST_WIDTH : prev.right) + 1
  }
  const hi = left - ACCIDENTAL_ROOM
  // Never right of the column's own noteheads: covering them comes first.
  const x = Math.min(hi > lo ? Math.min(lo + TRAIL_ROOM, hi) : lo, left - 2)
  return { x, feather: Math.max(0, Math.min(FEATHER, x - lo)), occ: c.occ }
}

const escape = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
const r1 = (v: number): number => Math.round(v * 10) / 10
const r2 = (v: number): number => Math.round(v * 100) / 100

/** The five lines of each staff from `x0` to `x1` (layout coordinates). */
export function staffLinesPath(staves: readonly StaffGeometry[], x0: number, x1: number): string {
  let d = ''
  for (const st of staves) {
    for (let i = 0; i < 5; i++) d += `M${r1(x0)} ${r1(st.top + ((st.bottom - st.top) * i) / 4)}H${r1(x1)}`
  }
  return d
}

/**
 * Empty manuscript for bars [occStart, occEnd): staff lines from `x0` to `x1`, a barline at each
 * bar's right edge (and the first bar's left edge) through all staves, and the bar numbers of
 * `numbered` bars as the views draw them (`.pn-mnum`, a later pass translatable).
 */
export function manuscriptMarkup(
  layout: Pick<PreparedLayout, 'occurrences'>,
  staves: readonly StaffGeometry[],
  bars: { readonly occStart: number; readonly occEnd: number; readonly x0: number; readonly x1: number },
  numbered: (occ: number) => boolean,
): string {
  const top = staves[0]?.top ?? 0
  const bottom = staves[staves.length - 1]?.bottom ?? top
  let bar = ''
  let numbers = ''
  for (let i = bars.occStart; i < bars.occEnd; i++) {
    const o = layout.occurrences[i]
    if (!o) continue
    if (i === bars.occStart) bar += `M${r1(o.x0 + 0.5)} ${r1(top)}V${r1(bottom)}`
    bar += `M${r1(o.x1 - 0.5)} ${r1(top)}V${r1(bottom)}`
    if (!numbered(i)) continue
    const pass =
      o.number !== undefined && (o.pass ?? 1) > 1 ? ` data-number="${escape(o.number)}" data-pass="${o.pass}"` : ''
    numbers += `<text class="pn-mnum" x="${o.labelBox.x + 1}" y="${o.labelBox.y + 10}"${pass}>${escape(barLabel(o))}</text>`
  }
  return (
    `<path class="pn-mem-staff" d="${staffLinesPath(staves, bars.x0, bars.x1)}"/>` +
    `<path class="pn-mem-bar" d="${bar}"/>` +
    numbers
  )
}

/** One line of music the cover lies on: the strip's only one, or a page system. */
export interface CoverBand {
  /** Its bars, [occStart, occEnd). */
  readonly occStart: number
  readonly occEnd: number
  /** Layout y of its top and its height (the content's y is layout y minus the layout's top). */
  readonly y0: number
  readonly height: number
  readonly staves: readonly StaffGeometry[]
  /** Where its staff lines run (layout x). */
  readonly x0: number
  readonly x1: number
  /** The bars whose numbers its manuscript shows. */
  readonly numbered: (occ: number) => boolean
}

interface Piece {
  readonly el: HTMLDivElement
  readonly sheet: HTMLDivElement
  band: number
  x0: number
  x1: number
}

/**
 * The cover over a layout's bands (see the module doc). The view puts `el` in its scaled content
 * above the notation, calls `set` / `setAccepted` from its public API and `flush` from its frame
 * while `dirty`.
 */
export class MemoryCover {
  readonly el: HTMLDivElement
  readonly #layout: PreparedLayout
  readonly #bands: readonly CoverBand[]
  readonly #bandOf: (occ: number) => number
  readonly #cols: CoverColumns
  readonly #reducedMotion: boolean
  readonly #markup: (string | undefined)[]
  readonly #left: Piece
  readonly #right: Piece
  /** Over a stretch being covered again while it fades in (`RECOVER_MS`). */
  readonly #back: Piece
  readonly #feather: HTMLDivElement
  #featherBand = -1
  #featherKey = ''
  readonly #full: (HTMLDivElement | undefined)[]
  readonly #fullOn: Uint8Array
  readonly #marks: HTMLDivElement
  /** Paper over the marks above the opening signatures (a tempo mark) while the first column is covered. */
  readonly #lead: HTMLDivElement
  #window: MemoryCoverWindow | null = null
  #accepted: readonly number[] = []
  /** What the last flush showed: the window's start, and the right edge's band and x. */
  #shown: { readonly from: number; readonly band: number; readonly x: number } | null = null
  #fade: Animation | null = null
  #marksKey = ''
  dirty = false

  constructor(
    doc: Document,
    layout: PreparedLayout,
    bands: readonly CoverBand[],
    bandOf: (occ: number) => number,
    opts: { readonly opening?: number; readonly reducedMotion?: boolean } = {},
  ) {
    this.#layout = layout
    this.#bands = bands
    this.#bandOf = bandOf
    this.#cols = new CoverColumns(layout, opts.opening)
    this.#reducedMotion = opts.reducedMotion ?? false
    this.#markup = bands.map(() => undefined)
    this.#full = bands.map(() => undefined)
    this.#fullOn = new Uint8Array(bands.length)
    const div = (cls: string): HTMLDivElement => {
      const d = doc.createElement('div')
      d.className = cls
      return d
    }
    this.el = div('pn-mem pn-mem-off')
    this.el.setAttribute('aria-hidden', 'true')
    this.el.style.width = `${layout.width}px`
    this.el.style.height = `${layout.height}px`
    const piece = (cls: string): Piece => {
      const el = div(`pn-mem-clip ${cls}`)
      const sheet = div('pn-mem-sheet')
      sheet.style.width = `${layout.width}px`
      el.append(sheet)
      el.classList.add('pn-mem-off')
      return { el, sheet, band: -1, x0: NaN, x1: NaN }
    }
    this.#left = piece('pn-mem-left')
    this.#right = piece('pn-mem-right')
    this.#back = piece('pn-mem-back')
    this.#feather = div('pn-mem-feather pn-mem-off')
    this.#feather.style.width = `${FEATHER}px`
    this.#marks = div('pn-mem-marks')
    this.#lead = div('pn-mem-lead pn-mem-off')
    const first = bands[0]
    const number = layout.occurrences[first?.occStart ?? 0]?.labelBox
    if (first && number) {
      // From the band's top down to its first bar number, which stays.
      this.#lead.style.top = `${r2(first.y0 - layout.top)}px`
      this.#lead.style.width = `${r2(Math.max(0, this.#start(0) + 1))}px`
      this.#lead.style.height = `${r2(Math.max(0, number.y - first.y0))}px`
    }
    this.el.append(this.#left.el, this.#right.el, this.#back.el, this.#feather, this.#lead, this.#marks)
  }

  /** The window shown, or null for no cover. */
  set(window: MemoryCoverWindow | null): void {
    const w = this.#window
    if (w === window || (w && window && w.shownFrom === window.shownFrom && w.shownTo === window.shownTo)) return
    this.#window = window ? { shownFrom: window.shownFrom, shownTo: window.shownTo } : null
    this.dirty = true
  }

  get on(): boolean {
    return this.#window !== null
  }

  /** The accepted notes of the current group: a mark on the cover for each one it hides. */
  setAccepted(notes: readonly number[]): void {
    if (notes.length === this.#accepted.length && notes.every((n, i) => n === this.#accepted[i])) return
    this.#accepted = notes.slice()
    if (this.#window) this.dirty = true
  }

  /** Applies the window: transforms and widths of a few pieces, O(1) as the cursor moves on. */
  flush(): void {
    this.dirty = false
    const w = this.#window
    this.el.classList.toggle('pn-mem-off', !w)
    if (!w) {
      this.#endFade()
      this.#shown = null
      return
    }
    const from = this.#cols.edgeAt(w.shownFrom)
    const to = this.#cols.edgeAt(w.shownTo)
    const bl = this.#bandOf(from.occ)
    const br = Math.max(bl, this.#bandOf(to.occ))
    const leftX = Math.max(this.#start(bl), from.x)
    const rightX = br === bl ? Math.max(leftX, to.x) : to.x
    const end = this.#layout.width
    for (let b = 0; b < this.#bands.length; b++) this.#setFull(b, b < bl || b > br)
    // Neighboring pieces overlap by a pixel: a seam between two layers would let a sliver of ink through.
    const leftStart = this.#start(bl)
    this.#place(this.#left, bl, leftStart, leftX > leftStart ? leftX + 1 : leftX)
    const last = this.#shown
    const recover =
      !this.#reducedMotion && last !== null && last.from === w.shownFrom && last.band === br && rightX < last.x
    this.#endFade()
    if (recover && typeof this.#back.el.animate === 'function') {
      // What showed until now is covered again (a peek ending): it fades in over the stretch.
      this.#place(this.#right, br, last.x, end)
      this.#place(this.#back, br, rightX, last.x + 1)
      const fade = this.#back.el.animate([{ opacity: 0 }, { opacity: 1 }], {
        duration: RECOVER_MS,
        easing: 'ease-out',
      })
      this.#fade = fade
      fade.onfinish = () => {
        if (this.#fade !== fade) return
        this.#fade = null
        this.#place(this.#right, br, rightX, end)
        this.#place(this.#back, br, 0, 0)
      }
    } else this.#place(this.#right, br, rightX, end)
    this.#shown = { from: w.shownFrom, band: br, x: rightX }
    const start = this.#start(0)
    this.#lead.classList.toggle('pn-mem-off', !(bl > 0 || leftX > start + 0.5 || (br === 0 && rightX <= start + 0.5)))
    this.#placeFeather(br, rightX, rightX === to.x ? to.feather : 0)
    this.#placeMarks(bl, leftX, br, rightX)
  }

  destroy(): void {
    this.#endFade()
    this.el.remove()
  }

  /** Where a band's covered notation begins: after its opening clef and key. */
  #start(band: number): number {
    const b = this.#bands[band]
    return b ? this.#cols.firstEdge(b.occStart).x : 0
  }

  #endFade(): void {
    const fade = this.#fade
    if (!fade) return
    this.#fade = null
    fade.cancel()
    this.#place(this.#back, this.#back.band, 0, 0)
  }

  #sheet(band: number): string {
    const b = this.#bands[band]!
    const L = this.#layout
    this.#markup[band] ??=
      `<svg xmlns="${SVG_NS}" width="${L.width}" height="${r2(b.height)}" viewBox="0 ${r2(b.y0)} ${L.width} ${r2(b.height)}">` +
      manuscriptMarkup(L, b.staves, b, b.numbered) +
      '</svg>'
    return this.#markup[band]
  }

  /** Covers layout x [x0, x1) of `band` (nothing when empty): transforms, and the width on a change. */
  #place(p: Piece, band: number, x0: number, x1: number): void {
    const b = this.#bands[band]
    const show = !!b && x1 > x0
    if (!show) {
      if (p.x1 > p.x0) p.el.classList.add('pn-mem-off')
      p.x0 = p.x1 = 0
      return
    }
    if (p.band !== band) {
      p.band = band
      p.sheet.innerHTML = this.#sheet(band)
      const h = `${r2(b.height)}px`
      p.el.style.height = p.sheet.style.height = h
      p.x0 = p.x1 = NaN
    }
    if (x0 === p.x0 && x1 === p.x1) return
    if (!(p.x1 > p.x0)) p.el.classList.remove('pn-mem-off')
    if (x1 - x0 !== p.x1 - p.x0) p.el.style.width = `${r2(x1 - x0)}px`
    p.el.style.transform = `translate3d(${r2(x0)}px, ${r2(b.y0 - this.#layout.top)}px, 0)`
    p.sheet.style.transform = `translate3d(${r2(-x0)}px, 0, 0)`
    p.x0 = x0
    p.x1 = x1
  }

  /** A whole band covered, from after its opening clef and key; built the first time. */
  #setFull(band: number, on: boolean): void {
    if (this.#fullOn[band] === (on ? 1 : 0)) return
    this.#fullOn[band] = on ? 1 : 0
    let el = this.#full[band]
    if (!el && on) {
      const b = this.#bands[band]!
      const x0 = this.#start(band)
      el = this.el.ownerDocument.createElement('div')
      el.className = 'pn-mem-full'
      el.style.left = `${r2(x0)}px`
      el.style.top = `${r2(b.y0 - this.#layout.top)}px`
      el.style.width = `${r2(this.#layout.width - x0)}px`
      el.style.height = `${r2(b.height)}px`
      const sheet = this.el.ownerDocument.createElement('div')
      sheet.className = 'pn-mem-sheet'
      sheet.style.width = `${this.#layout.width}px`
      sheet.style.height = `${r2(b.height)}px`
      sheet.style.transform = `translate3d(${r2(-x0)}px, 0, 0)`
      sheet.innerHTML = this.#sheet(band)
      el.append(sheet)
      this.el.insertBefore(el, this.#left.el)
      this.#full[band] = el
    }
    el?.classList.toggle('pn-mem-off', !on)
  }

  /** The soft edge in front of the covered stretch: `width` px left of `x` (scaled, never stretched). */
  #placeFeather(band: number, x: number, width: number): void {
    const b = this.#bands[band]
    const el = this.#feather
    const key = `${band}|${r2(x)}|${r2(width)}`
    if (key === this.#featherKey) return
    this.#featherKey = key
    const show = !!b && width > 0.5 && x < this.#layout.width
    el.classList.toggle('pn-mem-off', !show)
    if (!show || !b) return
    if (band !== this.#featherBand) {
      this.#featherBand = band
      const h = r2(b.height)
      el.style.height = `${h}px`
      el.innerHTML =
        `<svg xmlns="${SVG_NS}" width="${FEATHER}" height="${h}" viewBox="0 ${r2(b.y0)} ${FEATHER} ${h}" preserveAspectRatio="none">` +
        `<path class="pn-mem-staff" d="${staffLinesPath(b.staves, 0, FEATHER)}"/></svg>`
    }
    el.style.transform = `translate3d(${r2(x - width)}px, ${r2(b.y0 - this.#layout.top)}px, 0) scaleX(${r2(width / FEATHER)})`
  }

  /** A filled notehead-sized mark over each accepted note the cover hides (an unmapped note gets none). */
  #placeMarks(bl: number, leftX: number, br: number, rightX: number): void {
    const L = this.#layout
    const hidden: number[] = []
    for (const n of this.#accepted) {
      const g = L.notes[n]
      if (!g) continue
      const b = this.#bandOf(g.occ)
      const cx = g.head.x + g.head.w / 2
      if (b < bl || b > br || (b === bl && cx < leftX) || (b === br && cx >= rightX)) hidden.push(n)
    }
    const key = hidden.join(' ')
    if (key === this.#marksKey) return
    this.#marksKey = key
    const doc = this.el.ownerDocument
    this.#marks.replaceChildren(
      ...hidden.map((n) => {
        const h = L.notes[n]!.head
        const m = doc.createElement('div')
        m.className = 'pn-mem-mark'
        m.style.left = `${r2(h.x)}px`
        m.style.top = `${r2(h.y - L.top)}px`
        m.style.width = `${r2(h.w)}px`
        m.style.height = `${r2(h.h)}px`
        return m
      }),
    )
  }
}
