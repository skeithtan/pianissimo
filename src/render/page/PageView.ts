/**
 * Portrait page mode (DECISIONS "Portrait page mode"): the score as an engraved page — systems
 * wrapped to the width and stacked, scrolling vertically — with the cursor moving along the
 * music instead of the music moving under a fixed cursor. Framework-free DOM; the same contract
 * the practice session drives on the strip (`StripSink` + the view's `StripHandle`).
 *
 * - Systems are segments mounted for the visible range ± one viewport (bounded detached LRU).
 * - The cursor is the strip's translucent bar (R13 look), spanning the current system's staves
 *   plus 96 px faded at each end, at the x of the musical position along that system's cursor
 *   path; the round repeat button rides on it. Within a system it glides (180 ms per seek,
 *   per-frame while following); at a system boundary it jumps to the next system.
 * - A `fitWidth` page is never wider than the viewport (`pn-page-fit`): it is shown at the fitted
 *   scale and cannot scroll sideways. Only a page without `fitWidth`, or one magnified with
 *   `imageZoom`, is wider: it can be browsed horizontally and pans to keep the cursor readable
 *   during playback. Pages that fit stay still while a line is played. When the current
 *   system changes (and on a seek, wrap or return), the page scrolls (300 ms `--ease-standard`, instant with reduced
 *   motion) so that system's top sits a quarter down the viewport, unless the learner browses
 *   (a manual scroll while browsing is enabled; "Return to current position").
 * - A scroll the learner drives (touch, wheel, mouse on the scrollbar) keeps its native momentum
 *   and bounce: from its first event until it settles, the view writes no scroll position and
 *   changes neither the scroller's overflow nor the sheet's size; what it owes is done once the
 *   scroll has settled (`scrollend`, or a quiet period where that event does not exist).
 * - Note states, labels, ottava emphasis, loop band, corrections: the strip's classes and
 *   semantics (strip.css styles them; page.css adds the page structure).
 * - Zoom changes the page width: a pinch / ctrl-wheel / `setZoom` previews the scale at once (with
 *   `fitWidth`, never past the fit: a zoom-in waits for the narrower page) and, 250 ms after it
 *   settles, reports `onZoomChange(scale)`; the owner re-prepares the layout at
 *   `pageWidthFor(stage, scale)` and opens a new view at that zoom. With `imageZoom` (a phone
 *   upright, U83) they magnify the page as engraved instead, like a photo: nothing is reported.
 * - A new engraving with other spacing (Labels Off ↔ on) keeps the cursor's line where it was on
 *   screen and glides the notes in from the previous view's columns (`respaceFrom`).
 */
import { BAND_CLEARANCE } from '../shared/cursorReach'
import type { TimingDirection } from '../../core/model/practice'
import type { Rational } from '../../core/music/rational'
import { toNumber } from '../../core/music/rational'
import { loadLabelFont } from '../labels/metrics'
import { MemoryCover } from '../shared/memoryCover'
import { sameRange, tapSelect, type LoopRange } from '../strip/loop'
import { barTranslate, occAtPosition } from '../strip/scroll'
import {
  buildLoopKnots,
  edgeLimits,
  firstKnotAtOrAfter,
  knotAtPosition,
  knotInBar,
  nearestKnot,
  passagePositions,
  type CursorKnots,
  type LoopKnots,
} from '../strip/snap'
import type { StripOptions, StripStats } from '../strip/StripView'
import { bindScoreLanguage } from '../shared/scoreLanguage'
import { FOLLOW_MAX_STEP, ScoreView, TAP_SLOP, div, r2 } from '../shared/ScoreView'
import { ACTION_RADIUS, staffGap } from '../shared/cursorAction'
import { TimingCue } from '../shared/timingCue'
import {
  CountInDots,
  CountInSpot,
  SPOT_MIN_WIDTH,
  SPOT_PAD,
  enterRunUp,
  firstBarX,
  runUp,
  type CountInShown,
} from '../shared/countIn'
import { collectPieces, lineOf, startRespace, wider, type RespaceSnapshot, type ScreenFrame } from '../shared/respace'
import type { OccurrenceGeometry, PreparedLayout } from '../types'
import { PAGE_GUTTER, PageGeometry, type Band } from './geometry'
import { PageSegmentStore } from './segments'
import '../strip/strip.css'
import './page.css'

export interface PageOptions extends StripOptions {
  /** Debounce before a zoom change is reported (`onZoomChange`), ms (default 250). */
  readonly zoomDebounceMs?: number
  /**
   * Fit the page to the host's width (R17): the shown scale never exceeds what puts the whole
   * canvas between the side gutters, on every path (zoom, pinch, ctrl-wheel, resize, a layout
   * wider than asked), and the sheet is exactly as wide as the host, clipped, with sideways
   * scrolling off: the page never scrolls, drags or bounces sideways (only an `imageZoom`
   * magnification does). The zoom asked for is kept (and reported) as the preference; a wider
   * host shows it again.
   */
  readonly fitWidth?: boolean
  /**
   * Zoom like an image (U83): a pinch / ctrl-wheel / `setZoom` magnifies the page as engraved,
   * from the fitted size (1×) up to `MAX_MAGNIFY`, keeping the point under the fingers in place
   * (two fingers also pan), and never reports `onZoomChange`: nothing is re-engraved.
   */
  readonly imageZoom?: boolean
  /** The magnification to open at with `imageZoom` (a replaced view passes its predecessor's). */
  readonly initialMagnify?: number
  /** Reports the magnification after an `imageZoom` change (the owner hands it to the next view). */
  readonly onMagnify?: (magnify: number) => void
}

/** The largest `imageZoom` magnification over the fitted page. */
export const MAX_MAGNIFY = 4

export type PageStats = StripStats

/** Touch events exist (iOS, Android): touch pinches of an image-zoomed page come from them. */
const TOUCH_EVENTS = typeof window !== 'undefined' && 'ontouchstart' in window
const clampMagnify = (m: number): number => Math.max(1, Math.min(MAX_MAGNIFY, Number.isFinite(m) ? m : 1))
/** Space above the first system (screen px). */
export const PAGE_PAD_TOP = 16
/** A smaller change of the floating controls' height is one frame of a slide (screen px). */
const INSET_STEP = 24
/** Kept clear over the current system for the timing cue (strip.css `--pn-timing-lane-height`). */
export const CUE_ROOM = 40
/** The page's follow scroll (`--dur-slow`), ms. */
const SCROLL_MS = 300
/** `--ease-standard` (global.css); read from the theme when available. */
const EASE_STANDARD = 'cubic-bezier(0.4, 0, 0.2, 1)'
/** A held loop handle scrolls within this distance of a viewport edge. */
const HANDLE_SCROLL_ZONE = 48
const HANDLE_SCROLL_SPEED = 600
/**
 * A learner's scroll has settled after this long without a scroll, wheel or touch move event
 * (the fallback for browsers without `scrollend`, Safari 16.4 among them), ms.
 */
const SCROLL_SETTLE_MS = 200
/** A contact whose end never arrives (its target was detached meanwhile) is let go after, ms. */
const CONTACT_LOST_MS = 1000
/** The ottava reminder's distance from the cursor (screen px). */
const REMINDER_GAP = 18

export class PageView extends ScoreView<PageOptions> {
  private readonly geo: PageGeometry
  private readonly scroller: HTMLDivElement
  private readonly sheet: HTMLDivElement
  private readonly loopLayer: HTMLDivElement
  private readonly overlay: HTMLDivElement
  protected readonly timingCue: TimingCue
  private readonly countDots: CountInDots
  /** Keep time's spotlight: in the overlay under the cursor, so it rides the sheet. */
  private readonly countSpot: CountInSpot
  protected readonly store: PageSegmentStore

  /** Musical position of the cursor and where it is drawn (system, layout x). */
  private cursorPos: number
  private cursor: { system: number; x: number }
  private followPos: number | null = null
  private following = false
  /** Keep time's count-in (`setCountIn`, see the strip's): the run-up is drawn instead. */
  private countIn: { startX: number; after: number; from: number; t0: number } | null = null
  /** The first bar the spotlight leaves lit: its system and layout x. */
  private spotBar: { system: number; x0: number; x1: number } | null = null
  /** The page should bring the current system to its resting place in the next frame. */
  private followRequest: 'smooth' | 'instant' | null = 'instant'
  private followXRequest = true
  private lastSystem = -1
  private readonly ease: string

  /** The zoom asked for (option, `setZoom`, pinch, ctrl-wheel), the one reported and saved. */
  private requestedZoom: number
  private hostW = 0
  private hostH = 0
  /** Screen px at the top and bottom where controls float over the page (`setReviewInset`). */
  private insetTop = 0
  private insetBottom = 0
  /** The part of `insetTop` that is always there: the header. */
  private insetHeader = 0
  /** What a change of `insetTop` moved the music by on the sheet, until a scroll takes it up. */
  private padShift = 0
  /** Last scroll offset read or written (scroll events update it; no reads in the frame). */
  private scrollY = 0
  private scrollX = 0
  /** The offset this view last wrote; a scroll event elsewhere is the learner's. */
  private writtenY = 0
  private writtenX = 0
  /** A follow scroll gliding (Web Animations FLIP on the sheet) until `until`. */
  private glide: { dx: number; dy: number; until: number } | null = null
  private glideAnim: Animation | null = null
  private instant = true
  private applied = {
    cursor: '',
    cursorH: NaN,
    sheetH: NaN,
    /** The sheet's inline width: px, or '' (the scroller's width) for a fitted page. */
    sheetW: 'unset',
    position: NaN,
    transform: '',
    gx: NaN,
    actionTop: NaN,
  }
  private browseEnabled = false
  /** Browsing was disabled during a learner's scroll: the lock waits until it settles. */
  private lockPending = false
  /**
   * A scroll the learner drives, from its first touch / wheel / mouse press until it settles:
   * nothing writes the scroll position, the scroller's overflow or the sheet's size meanwhile.
   */
  private scrollHold = false
  /** A finger (touch events) or a mouse button (pointer events) is down on the scroller. */
  private touching = false
  private pressed = false
  /** The scroll moved since the contact began: a release then waits for the momentum to end. */
  private scrollMoved = false
  /** Follow (U197): the bar being played when the learner's last scroll began or settled. */
  private browsedFrom: OccurrenceGeometry | null = null
  /** When the hold last saw activity (performance.now()). */
  private holdAt = 0
  private settleTimer: ReturnType<typeof setTimeout> | null = null
  /** The ottava reminder pill's width (px), measured when its text changes. */
  private reminderW = 0
  private readonly ottavaBoxes = new Map<number, HTMLDivElement>()
  private readonly reminders = new Map<number, HTMLDivElement>()

  private loopShown: { r: LoopRange | null; show: boolean; scale: number; pad: number } = {
    r: null,
    show: false,
    scale: NaN,
    pad: 0,
  }
  private readonly bandEls: HTMLDivElement[] = []
  private snapSource: readonly Rational[] | null = null
  private readonly cursorKnotCache = new Map<number, CursorKnots>()
  private readonly loopKnotCache = new Map<number, LoopKnots>()

  private readonly pointers = new Map<number, { x: number; y: number }>()
  private gesture: {
    startX: number
    startY: number
    scrollX: number
    mouse: boolean
    moved: boolean
  } | null = null
  /** A pointer pinch: the distance, requested zoom and shown scale when it began. */
  private pinch: { dist: number; zoom: number; scale: number } | null = null
  /** `imageZoom`: the magnification over the fitted scale (1 = fitted). */
  private magnify = 1
  /** `imageZoom`: a two-finger touch pinch, anchored at the page point under its first center. */
  private touchPinch: { dist: number; magnify: number; px: number; py: number } | null = null
  private handleDrag: {
    pointerId: number
    which: 'start' | 'end'
    range: LoopRange
    system: number
    knot: number
    lo: number
    hi: number
    left: number
    top: number
    width: number
    height: number
    startX: number
    clientX: number
    clientY: number
    wrappedSystem: number | null
    wrappedY: number
    edge: -1 | 0 | 1
    scrolled: boolean
  } | null = null
  private handleScrollFrame = 0
  private handleScrollAt = 0
  private handleScrollSpeed = 0
  private handleScrollSpeedX = 0
  private cursorDrag: {
    pointerId: number
    startX: number
    startY: number
    left: number
    moved: boolean
    knot: number
    system: number
    knots: CursorKnots
    restore: number
    clientX: number
    viewLeft: number
    scrollX: number
  } | null = null
  private cursorScrollFrame = 0
  private cursorScrollAt = 0
  private cursorScrollSpeed = 0
  private zoomTimer: ReturnType<typeof setTimeout> | null = null

  private cursorRespace: {
    readonly geo: PageGeometry
    readonly prev: ScreenFrame
    readonly next: ScreenFrame
  } | null = null

  constructor(host: HTMLElement, layout: PreparedLayout, opts: PageOptions = {}) {
    super(host, layout, opts, { root: 'pn-strip pn-page pn-instant', content: 'pn-page-content' })
    this.geo = new PageGeometry(layout)
    this.requestedZoom = this.clampZoom(opts.initialZoom ?? 1)
    this.magnify = opts.imageZoom ? clampMagnify(opts.initialMagnify ?? 1) : 1
    this.scale = this.requestedZoom * this.magnify
    this.cursorPos = layout.occurrences[0]?.start ?? 0
    this.cursor = this.geo.cursorAt(this.cursorPos)
    const doc = host.ownerDocument
    this.scroller = div(doc, 'pn-page-scroll pn-page-locked')
    this.scroller.setAttribute('data-testid', 'page-scroll')
    this.sheet = div(doc, 'pn-page-sheet')
    this.loopLayer = div(doc, 'pn-page-loops')
    this.content.append(this.loopLayer, this.reminderLayer, this.segLayer, this.corrLayer)

    // Screen-px overlay riding with the page: cursor and loop handles keep their size at any zoom.
    this.overlay = div(doc, 'pn-page-over')
    for (const el of [this.startHandle, this.endHandle]) el.style.display = 'none'
    this.overlay.append(this.cursorEl, this.startHandle, this.endHandle)
    this.countSpot = new CountInSpot(this.overlay, this.cursorEl)

    this.sheet.append(this.content, this.overlay)
    this.scroller.append(this.sheet)
    this.root.append(this.scroller)
    this.addReturnButton()
    this.cleanup.push(bindScoreLanguage(this.root, opts))
    this.timingCue = new TimingCue(host, this.root, this.cursorBar)
    this.countDots = new CountInDots(this.timingCue.layer)

    this.store = new PageSegmentStore(
      layout,
      this.segLayer,
      { attached: (seg) => this.onAttached(seg), detaching: (seg) => this.onDetaching(seg) },
      opts.cacheSegments ?? 4,
    )
    let ease = ''
    try {
      ease = getComputedStyle(host).getPropertyValue('--ease-standard').trim()
    } catch {
      // No computed style (tests): the token's value.
    }
    this.ease = ease || EASE_STANDARD

    this.bindEvents()
    this.measureHost()
    if (typeof ResizeObserver !== 'undefined') {
      this.resize = new ResizeObserver(() => {
        const width = this.hostW
        const height = this.hostH
        this.measureHost()
        // The observer's initial notification often repeats the size measured above. It must
        // not overwrite a respacing handoff's scroll anchor with a fresh follow request.
        if (width === this.hostW && height === this.hostH) return
        // A pending smooth or rewind follow keeps its glide. A new width relayouts the page at
        // once, before this frame is painted (a fitted page never shows its old scale in the new
        // width); a new height alone (the cue row opening or closing) glides to the new resting place.
        if (width !== this.hostW) {
          this.instant = true
          this.followXRequest = true
          this.followRequest ??= 'instant'
          this.flushNow()
          return
        }
        this.followRequest ??= 'smooth'
        this.schedule()
      })
      this.resize.observe(this.root)
    }
    this.root.style.setProperty('--pn-label-px', `${layout.params.labelFontPx}px`)
    void loadLabelFont(doc, layout.params.labelFontPx)
    this.root.style.setProperty('--pn-zoom', String(this.scale))
    this.schedule()
  }

  // ---------------------------------------------------------------- public API (StripSink)

  /** Moves the cursor (see the module doc); `smooth: false` steps that keep advancing follow. */
  setCursor(position: number, opts: { smooth?: boolean } = {}): void {
    const instant = opts.smooth === false
    const prev = this.followPos
    const follow = instant && prev !== null && position >= prev - 1e-9 && position - prev <= FOLLOW_MAX_STEP
    this.followPos = instant ? position : null
    if (this.cursorDrag?.moved) {
      this.cursorDrag.restore = position
      return
    }
    if (this.countIn) {
      this.countIn.after = position
      return
    }
    // Repeated samples at a stopped position must leave its rewind animation running.
    if (position === this.cursorPos) return
    if (follow !== this.following) {
      this.following = follow
      this.root.classList.toggle('pn-follow', follow)
    }
    this.cursorPos = position
    this.cursor = this.geo.cursorAt(position)
    if (instant) this.instant = true
    // A seek (anything but continuous following) brings its system to the resting place.
    if (!follow) {
      this.followRequest = 'smooth'
      this.followXRequest = true
    }
    this.schedule()
  }

  /** Glide back to the start. On a single system a whole-piece rewind glides the cursor. */
  wrapTo(position: number, opts: { rewind?: boolean } = {}): void {
    this.followPos = position
    if (this.cursorDrag?.moved) {
      this.cursorDrag.restore = position
      return
    }
    this.cursorPos = position
    this.cursor = this.geo.cursorAt(position)
    if (opts.rewind) {
      this.following = false
      this.root.classList.remove('pn-follow')
    }
    this.instant = !opts.rewind || this.reducedMotion
    this.followRequest = 'smooth'
    this.followXRequest = true
    this.schedule()
  }

  protected buildMemory(): MemoryCover {
    const L = this.layout
    const occs = L.occurrences
    const m = new MemoryCover(
      this.root.ownerDocument,
      L,
      // Each system's band reaches half way into the gaps beside it: a correction's label placed
      // beyond the system's content (after a pass) is covered with its notes.
      this.geo.systems.map((sys, i, all) => {
        const y0 = i > 0 ? (all[i - 1]!.y1 + sys.y0) / 2 : sys.y0
        const y1 = i < all.length - 1 ? (sys.y1 + all[i + 1]!.y0) / 2 : Math.max(sys.y1, L.top + L.height)
        return {
          occStart: sys.occStart,
          occEnd: sys.occEnd,
          y0,
          height: y1 - y0,
          staves: sys.staves,
          x0: occs[sys.occStart]?.x0 ?? 0,
          x1: occs[sys.occEnd - 1]?.x1 ?? L.width,
          // The page numbers the bar opening each system only.
          numbered: (occ: number) => occ === sys.occStart,
        }
      }),
      (occ) => occs[occ]?.system ?? 0,
      { reducedMotion: this.reducedMotion },
    )
    this.content.insertBefore(m.el, this.corrLayer.nextSibling)
    return m
  }

  protected raiseLoop(raised: boolean): void {
    if (raised) this.content.append(this.loopLayer)
    else this.content.insertBefore(this.loopLayer, this.content.firstChild)
  }

  setTimingCue(direction: TimingDirection | null, enabled = direction !== null): void {
    const room = this.topRoom()
    if (!this.timingCue.set(direction, enabled)) return
    this.moveRoom(room, 'smooth')
    this.schedule()
  }

  /**
   * Keep time's count-in (see `StripView.setCountIn`). On the page the run-up stays on the first
   * note's system: through the bars before it there, or from the system's left edge.
   */
  setCountIn(c: CountInShown | null): void {
    const dots = this.countDots.set(c)
    const cur = this.countIn
    if (!c) {
      if (cur) {
        this.countIn = null
        this.root.classList.remove('pn-counting')
        this.cursorPos = cur.after
        this.cursor = this.geo.cursorAt(cur.after)
        this.followPos = cur.after
        this.instant = true
      }
      const spot = this.countSpot.set(false)
      if (cur || dots || spot) this.schedule()
      return
    }
    const system = this.geo.systemAt(c.start)
    const path = this.geo.path(system)
    const first = this.geo.systems[system]?.occStart ?? 0
    const runX = runUp(path, c, this.layout.occurrences[first]?.x0 ?? 0)
    const now = performance.now()
    // From where the cursor was on the same system; another system's cursor jumps with the scroll.
    const from = cur ? cur.from : this.reducedMotion || this.cursor.system !== system ? NaN : this.cursor.x
    const t0 = cur ? cur.t0 : now
    this.countIn = { startX: path.smoothAt(c.start), after: cur?.after ?? c.start, from, t0 }
    if (!cur) {
      // The loop's handles step aside: nothing covers the cursor or the first bar.
      this.root.classList.add('pn-counting')
      const occs = this.layout.occurrences
      const end = this.loop ? passagePositions(occs, this.loop).end : null
      this.spotBar = { system, ...firstBarX(occs, c.start, end) }
      this.countSpot.set(true)
    }
    this.followPos = c.start - c.span * (1 - Math.min(1, Math.max(0, c.progress)))
    if (!this.following) {
      this.following = true
      this.root.classList.add('pn-follow')
    }
    this.cursorPos = c.start
    this.cursor = { system, x: enterRunUp(from, runX, now - t0) }
    this.instant = true
    this.schedule()
  }

  /**
   * The review after a completed pass (U97): the page does not zoom (its systems already show the
   * passage); it only lets the passage read clean, hiding the loop handles (`pn-review`,
   * the strip's CSS) until the next pass begins.
   */
  setReview(on: boolean): void {
    this.root.classList.toggle('pn-review', on)
  }

  setSnapPositions(onsets: readonly Rational[]): void {
    if (onsets === this.snapSource) return
    this.endHandleDrag()
    this.snapSource = onsets
    this.cursorKnotCache.clear()
    this.loopKnotCache.clear()
    this.loopKnots = buildLoopKnots(this.layout.occurrences, onsets)
    if (this.cursorDrag?.moved) this.cancelCursorDrag()
  }

  setLoopEditable(editable: boolean): void {
    this.loopEditable = editable
    this.root.classList.toggle('pn-loop-locked', !editable)
    if (!editable) this.endHandleDrag()
    this.schedule()
  }

  /**
   * Manual scrolling (browsing) is possible while enabled. Playback goes on while the page is
   * browsed (its cursor moves with the notation, U52, U95); the page stops following until
   * "Return to current position" or the next Start.
   */
  setBrowseEnabled(enabled: boolean): void {
    this.browseEnabled = enabled
    this.root.classList.toggle('pn-browse-enabled', enabled)
    // Locking the scroller mid-scroll would stop its momentum: the lock waits until it settles.
    this.lockPending = !enabled && this.userScrolling()
    if (this.lockPending) return
    this.scroller.classList.toggle('pn-page-locked', !enabled)
    if (!enabled && this.browsing) this.endBrowse()
  }

  /**
   * Previews `scale` at once (the prepared page scaled) and reports it after the debounce: the
   * owner re-prepares the page at the new width (zoom in = fewer bars per system).
   */
  setZoom(scale: number): void {
    if (this.opts.imageZoom) this.magnifyTo(scale / this.fitted(this.requestedZoom))
    else this.userZoom(scale)
  }

  /** Asked for (the Return button, a Start, a seek): it also ends a learner's scroll still gliding. */
  returnToCurrent(): void {
    if (!this.browsing) return
    this.settleScroll()
    this.endBrowse()
  }

  /**
   * The bar being played counts as in sight while the middle of it is. Otherwise the line nearest the middle
   * is being read: from its first bar, or on a magnified page from the bar in the middle.
   */
  override browsedBar(): number | null {
    if (!this.barView || !this.browsing) return null
    const s = this.scale
    const left = this.scroller.scrollLeft - this.gutter()
    const top = this.scroller.scrollTop - this.padTop()
    const lineAt = (k: number): number => {
      const span = this.geo.staffSpan(k)
      return ((span.top + span.bottom) / 2 - this.layout.top) * s - top
    }
    const y = lineAt(this.cursor.system)
    const bar = this.currentBar()
    const x = ((bar.x0 + bar.x1) / 2) * s - left
    const wide = this.wide()
    // What floats over the page's edges hides the music under it.
    const [from, to] = [this.topRoom(), this.hostH - this.insetBottom]
    if (y >= from && y <= to && (!wide || (x >= 0 && x <= this.hostW))) return null
    const off = this.geo.systems.map((sys) => Math.abs(lineAt(sys.index) - (from + to) / 2))
    const line = this.geo.systems[off.indexOf(Math.min(...off))]
    if (!line) return null
    if (!wide) return line.occStart
    const { top: y0, bottom: y1 } = this.geo.staffSpan(line.index)
    return this.geo.occAtPoint((left + this.hostW / 2) / s, (y0 + y1) / 2)
  }

  private endBrowse(): void {
    if (!this.browsing) return
    this.browsing = false
    this.root.classList.remove('pn-browsing')
    this.followRequest = 'smooth'
    this.followXRequest = true
    this.opts.onBrowse?.(false)
    this.schedule()
  }

  /**
   * Bar under a viewport point. With one argument (the strip's contract) the point is on the
   * current system's line, or while browsing on the system at the page's reading position.
   */
  occAt(clientX: number, clientY?: number): number {
    const rect = this.sheet.getBoundingClientRect()
    const gx = this.gutter()
    const x = (clientX - rect.left - gx) / this.scale
    let y: number
    if (clientY !== undefined) y = (clientY - rect.top - this.padTop()) / this.scale + this.layout.top
    else if (this.browsing) {
      const sr = this.scroller.getBoundingClientRect()
      // The opening systems never reach the middle: at the top of the page the first one reads.
      const reading = rect.top >= sr.top ? 0 : this.topRoom() + this.clearH() / 2
      y = (sr.top + reading - rect.top - this.padTop()) / this.scale + this.layout.top
    } else {
      const span = this.geo.staffSpan(this.cursor.system)
      y = (span.top + span.bottom) / 2
    }
    return this.geo.occAtPoint(x, y)
  }

  /** Viewport x of the cursor (the screen reveals the chrome near it). */
  cursorClientX(): number {
    const rect = this.sheet.getBoundingClientRect()
    return rect.left + this.gutter() + this.cursor.x * this.scale
  }

  /** The current system index (tests, diagnostics). */
  currentSystem(): number {
    return this.cursor.system
  }

  flushNow(): void {
    if (this.frame) cancelAnimationFrame(this.frame)
    this.frame = 0
    const instant = this.instant
    this.flush()
    if (instant) void getComputedStyle(this.cursorEl).transform
  }

  // ---------------------------------------------------------------- respacing (R3 revised)

  /** See `StripView.respaceSnapshot`. A follow glide is captured at its visible frame. */
  respaceSnapshot(next: PreparedLayout): RespaceSnapshot | null {
    if (this.destroyed || this.browsing || this.handleDrag || this.cursorDrag?.moved) return null
    // Memorize: the gliding copies of the notes would show what the cover hides.
    if (this.reducedMotion || !(this.hostW > 0) || !(this.hostH > 0) || this.memory?.on) return null
    this.respace?.cancel()
    return {
      layout: this.layout,
      frame: this.screenFrame(),
      pieces: wider(this.layout, next) === 'prev' ? collectPieces(this.store.mounted.values()) : null,
    }
  }

  /**
   * Scrolls so the cursor's line sits where `prev` drew it, then glides the notes from their old
   * places (other lines included) to their places here. Labels fade in after.
   */
  respaceFrom(prev: RespaceSnapshot | null): void {
    if (!prev || this.destroyed || this.reducedMotion || !(this.hostH > 0) || this.memory?.on) return
    this.flushNow()
    const L = this.layout
    const s = this.scale
    const occ = Math.max(0, occAtPosition(L.occurrences, this.cursorPos))
    const prevGeo = new PageGeometry(prev.layout)
    const wasX = prev.frame.dx + prevGeo.cursorAt(this.cursorPos).x * prev.frame.scale
    const x = this.clampScrollX(this.gutter() + this.cursor.x * s - wasX)
    const was = prev.frame.dy + lineOf(prev.layout, occ).top * prev.frame.scale
    const y = this.padTop() + (lineOf(L, occ).top - L.top) * s - was
    // Attaching at the current position may have started this new view's own follow glide.
    // The old view's visible position owns this handoff, even when its target scroll is equal.
    this.glideAnim?.cancel()
    this.glideAnim = null
    this.glide = null
    this.scrollTo(Math.max(0, Math.min(this.sheetHeight() - this.hostH, y)), false, x)
    this.followRequest = null
    this.followXRequest = false
    this.flushNow()
    // Everything the glide may show is cut now: mount the page ± one viewport at once.
    const toY = (sy: number): number => (sy - this.padTop()) / s + L.top
    const over = this.hostH / s
    const vy0 = toY(this.scrollY)
    const vy1 = toY(this.scrollY + this.hostH)
    const wanted = this.store.wanted(vy0 - over, vy1 + over, (vy0 + vy1) / 2)
    this.store.sync(wanted, new Set(wanted), 0)
    this.applyNotes()
    this.root.classList.add('pn-respacing')
    const systemOf = (layout: PreparedLayout) => (o: number) => layout.occurrences[o]?.system ?? -1
    const nextFrame = this.screenFrame()
    this.cursorRespace = { geo: prevGeo, prev: prev.frame, next: nextFrame }
    this.respace = startRespace({
      prev,
      next: { layout: L, frame: nextFrame },
      nextPieces: () => collectPieces(this.store.mounted.values()),
      segmentOf: { prev: systemOf(prev.layout), next: systemOf(L) },
      parent: this.root,
      before: this.scroller.nextElementSibling,
      width: this.hostW,
      height: this.hostH,
      easing: this.ease,
      onDone: () => {
        this.respace = null
        this.cursorRespace = null
        if (!this.destroyed) {
          this.applyCursor(this.applied.gx)
          this.root.classList.remove('pn-respacing')
        }
      },
    })
    if (!this.respace) {
      this.cursorRespace = null
      this.root.classList.remove('pn-respacing')
    } else {
      // Place the new cursor at the old layout's visible musical position before the first paint.
      this.applyCursor(this.applied.gx)
      this.schedule()
    }
  }

  /** Layout px → root px as last applied (the scroller fills the root). */
  private screenFrame(): ScreenFrame {
    const s = this.scale
    // A follow scroll sets scrollY to its destination immediately, then the sheet's compositor
    // animation carries the visible music there. Keep respacing on that visible frame too.
    const progress = this.glide ? this.glideAnim?.effect?.getComputedTiming().progress : null
    const remaining = progress == null ? 0 : 1 - progress
    const offset = (this.glide?.dy ?? 0) * remaining
    const offsetX = (this.glide?.dx ?? 0) * remaining
    return {
      scale: s,
      dx: this.applied.gx - this.scrollX + offsetX,
      dy: this.padTop() - this.layout.top * s - this.scrollY + offset,
    }
  }

  override destroy(): void {
    super.destroy()
    this.stopHandleScroll()
    this.stopCursorScroll()
    if (this.zoomTimer) clearTimeout(this.zoomTimer)
    if (this.settleTimer) clearTimeout(this.settleTimer)
    this.glideAnim?.cancel()
  }

  // ---------------------------------------------------------------- state helpers

  private clampZoom(s: number): number {
    const min = this.opts.minZoom ?? 0.5
    const max = this.opts.maxZoom ?? 2.5
    return Math.max(min, Math.min(max, Number.isFinite(s) && s > 0 ? s : 1))
  }

  /** The scale shown for a requested zoom: capped to the host's width with `fitWidth` (R17). */
  private fitted(zoom: number): number {
    if (!this.opts.fitWidth || !(this.hostW > 0) || !(this.layout.width > 0)) return zoom
    return Math.min(zoom, Math.max(0.05, (this.hostW - 2 * PAGE_GUTTER) / this.layout.width))
  }

  /**
   * A `fitWidth` page that is not magnified: exactly as wide as its host, so it never scrolls,
   * drags or bounces sideways (`pn-page-fit`), and the horizontal follow, pan and edge scrolling
   * are inert.
   */
  private fitLocked(): boolean {
    return !!this.opts.fitWidth && this.magnify === 1
  }

  /** The page is wider than its host and pans sideways (never while fit-locked). */
  private wide(): boolean {
    return !this.fitLocked() && this.sheetWidth() > this.hostW
  }

  /**
   * A zoom the user (or the owner) asked for: remembered, shown fitted, and reported after the
   * debounce so the owner re-prepares the page at the width that zoom means. A request beyond
   * the fit changes nothing on screen until that narrower page arrives (a scaled preview would
   * be wider than the host), so it is still reported.
   */
  private userZoom(scale: number): void {
    const z = this.clampZoom(scale)
    const shown = this.fitted(z)
    const changed = z !== this.requestedZoom || shown !== this.scale
    this.requestedZoom = z
    this.applyZoom(shown)
    if (!changed || !this.opts.onZoomChange) return
    if (this.zoomTimer) clearTimeout(this.zoomTimer)
    this.zoomTimer = setTimeout(() => {
      this.zoomTimer = null
      if (!this.destroyed) this.opts.onZoomChange?.(this.requestedZoom)
    }, this.opts.zoomDebounceMs ?? 250)
  }

  private applyZoom(scale: number): void {
    if (scale === this.scale) return
    this.scale = scale
    this.instant = true
    this.followRequest = this.browsing ? null : 'instant'
    this.followXRequest = !this.browsing
    this.root.style.setProperty('--pn-zoom', String(scale))
    this.schedule()
  }

  /** Measures the host and re-fits the shown scale from the requested zoom (`fitWidth`). */
  private measureHost(): void {
    const r = this.root.getBoundingClientRect()
    this.hostW = r.width || this.root.clientWidth || 0
    this.hostH = r.height || this.root.clientHeight || 0
    this.applyZoom(this.fitted(this.requestedZoom) * this.magnify)
  }

  /**
   * `imageZoom`: magnifies the page as engraved, keeping the page point under (`fx`, `fy`)
   * (viewport px relative to the view; default its center) at that spot, or at (`tx`, `ty`) when
   * given (two fingers pan while they pinch). The scroll is this view's own write: not browsing.
   */
  private magnifyTo(m: number, fx?: number, fy?: number, anchor?: { px: number; py: number }): void {
    const next = clampMagnify(m)
    const fxv = fx ?? this.hostW / 2
    const fyv = fy ?? this.hostH / 2
    const p = anchor ?? this.pagePointAt(fxv, fyv)
    if (next !== this.magnify || anchor) {
      this.magnify = next
      const scale = this.fitted(this.requestedZoom) * next
      if (scale !== this.scale) {
        this.scale = scale
        this.instant = true
        this.root.style.setProperty('--pn-zoom', String(scale))
      }
      // No follow jump: the page stays where the fingers hold it.
      this.followRequest = null
      this.followXRequest = false
      this.glideAnim?.cancel()
      this.glideAnim = null
      this.glide = null
      this.flushNow()
      const x = this.clampScrollX(this.gutter() + p.px * this.scale - fxv)
      const y = Math.max(
        0,
        Math.min(this.sheetHeight() - this.hostH, this.padTop() + (p.py - this.layout.top) * this.scale - fyv),
      )
      this.scrollTo(y, false, x)
      this.schedule()
    }
    if (this.zoomTimer) clearTimeout(this.zoomTimer)
    this.zoomTimer = setTimeout(() => {
      this.zoomTimer = null
      if (!this.destroyed) this.opts.onMagnify?.(this.magnify)
    }, this.opts.zoomDebounceMs ?? 250)
  }

  /** The page point (layout units) under a viewport point relative to the view. */
  private pagePointAt(fx: number, fy: number): { px: number; py: number } {
    return {
      px: (this.scrollX + fx - this.gutter()) / this.scale,
      py: (this.scrollY + fy - this.padTop()) / this.scale + this.layout.top,
    }
  }

  /** Left gutter (screen px): the page centered, at least `PAGE_GUTTER` when it fits. */
  private gutter(): number {
    const free = this.hostW - this.layout.width * this.scale
    return Math.max(Math.min(PAGE_GUTTER, free / 2), free / 2, 0)
  }

  private sheetWidth(): number {
    if (this.fitLocked()) return this.hostW
    return Math.max(this.hostW, Math.ceil(this.layout.width * this.scale))
  }

  private clampScrollX(x: number): number {
    if (this.fitLocked()) return 0
    return Math.max(0, Math.min(this.sheetWidth() - this.hostW, x))
  }

  /** Keep read-ahead room while following. A seek or a new line starts near the left third. */
  private followScrollX(reset: boolean): number {
    // Follow: the whole bar, in the middle (U197).
    if (this.barView) {
      const { x0, x1 } = this.currentBar()
      const view = { x0, x1, x: this.cursor.x, pinned: 0, viewportWidth: this.hostW, scale: this.scale }
      return this.clampScrollX(this.gutter() - barTranslate(view))
    }
    const x = this.gutter() + this.cursor.x * this.scale
    if (reset) return this.clampScrollX(x - this.hostW / 3)
    const left = Math.min(96, this.hostW * 0.2)
    const right = (this.hostW * 2) / 3
    return this.clampScrollX(Math.max(x - right, Math.min(this.scrollX, x - left)))
  }

  /** Where the bar the position is in begins and ends (layout px). */
  private currentBar(): OccurrenceGeometry {
    const occs = this.layout.occurrences
    return occs[Math.max(0, occAtPosition(occs, this.cursorPos))]!
  }

  /** From the sheet's top to the music: clear of what floats over the page's top while unscrolled. */
  private padTop(): number {
    return PAGE_PAD_TOP + this.topRoom()
  }

  /** Kept clear at the top: the header, and the control under it or, when that goes in play, the timing cue. */
  private topRoom(): number {
    return Math.max(this.insetTop, this.insetHeader + (this.timingCue.active ? CUE_ROOM : 0))
  }

  /** The height between the controls floating over the page, where the music comes to rest. */
  private clearH(): number {
    return Math.max(0, this.hostH - this.topRoom() - this.insetBottom)
  }

  /**
   * Glass floats over the page's edges (U193): the music scrolls under it, and rests in the middle of
   * what it leaves clear. `header` is the part of `top` that never goes.
   */
  setReviewInset(bottom: number, top = 0, header = 0): void {
    if (this.destroyed || (bottom === this.insetBottom && top === this.insetTop && header === this.insetHeader)) return
    const by = Math.max(Math.abs(bottom - this.insetBottom), Math.abs(top - this.insetTop))
    const was = this.topRoom()
    this.insetTop = top
    this.insetHeader = header
    this.insetBottom = bottom
    // A panel that slides open is followed frame by frame, one that is suddenly there with a glide.
    this.moveRoom(was, by < INSET_STEP ? 'instant' : 'smooth')
    this.schedule()
  }

  /** The room at the page's top was `was`: the sheet's music moved with it, and the scroll follows. */
  private moveRoom(was: number, follow: 'smooth' | 'instant'): void {
    const by = this.topRoom() - was
    if (!this.browsing) {
      this.padShift += by
      this.followRequest ??= follow
    } else if (by && !this.userScrolling()) {
      // The learner's place stays put: only what lies over it changed.
      this.flushNow()
      this.scrollTo(Math.max(0, Math.min(this.sheetHeight() - this.hostH, this.scrollY + by)), false)
    }
  }

  /** The room under the music lets the last system reach the middle too. */
  private sheetHeight(): number {
    const content = this.padTop() + this.layout.height * this.scale
    return Math.ceil(content + Math.max(PAGE_PAD_TOP, this.clearH() * 0.5) + this.insetBottom)
  }

  // ---------------------------------------------------------------- frame

  protected flush(): void {
    if (this.destroyed) return
    const L = this.layout
    const s = this.scale
    const gx = this.gutter()
    const fit = this.fitLocked()
    // A learner's scroll keeps its momentum and bounce: no scroll position or sheet size is
    // written until it settles (`settleScroll` schedules the frame that catches up).
    const held = this.userScrolling()
    // Follow (U197): playing into another bar brings the page back, with no hand off the keys.
    if (this.barView && !held && this.browsing && this.currentBar() !== this.browsedFrom) this.endBrowse()
    const sheetW = this.sheetWidth()
    // Fitted: the scroller's own width (CSS 100%, clipped in page.css), never a px width that a
    // resize or a scrollbar could leave wider than the scroller.
    this.root.classList.toggle('pn-page-fit', fit)
    this.root.classList.toggle('pn-page-wide', !fit && sheetW > this.hostW)
    const sheetH = this.sheetHeight()
    if (!held) {
      const width = fit ? '' : `${sheetW}px`
      if (width !== this.applied.sheetW) {
        this.sheet.style.width = width
        this.applied.sheetW = width
      }
      if (sheetH !== this.applied.sheetH) {
        this.sheet.style.height = `${sheetH}px`
        this.applied.sheetH = sheetH
      }
    }
    const transform = `translate3d(${r2(gx)}px, ${this.padTop()}px, 0) scale(${s})`
    if (transform !== this.applied.transform) {
      this.content.style.transform = transform
      this.applied.transform = transform
    }
    this.applied.gx = gx

    // Follow: bring the current system to its resting place (never during a line).
    const system = this.cursor.system
    const changed = system !== this.lastSystem
    const request = this.followRequest
    const requestX = this.followXRequest
    this.followRequest = null
    this.followXRequest = false
    const instantCursor = this.instant || changed || this.following
    this.root.classList.toggle('pn-instant', instantCursor)
    this.instant = false
    if (held) {
      // Nothing scrolls under the learner's finger or momentum. What the follow owes (the
      // request, or the new system's resting place) is done once the scroll settles.
      if (changed || request) {
        this.followRequest = request ?? 'smooth'
        this.followXRequest = requestX || changed
      }
    } else this.follow(system, changed, request, requestX, sheetH)
    this.applied.position = this.cursorPos
    this.lastSystem = system

    // Keep overscan around the destination. The glide uses that same window, and its
    // entire path is required even if overscan or the optional mount budget is zero.
    const toY = (sy: number): number => (sy - this.padTop()) / s + L.top
    const vy0 = toY(this.scrollY)
    const vy1 = toY(this.scrollY + this.hostH)
    if (this.glide && performance.now() < this.glide.until) this.schedule()
    else this.glide = null
    // The animation moves with the sheet if the learner scrolls before it ends.
    const travel = (this.glide?.dy ?? 0) / s
    const start = vy0 - Math.max(0, travel)
    const end = vy1 - Math.min(0, travel)
    this.respace?.follow(this.screenFrame())
    const over = (this.opts.overscan ?? 1) * (this.hostH / s)
    const focus = (vy0 + vy1) / 2
    const required = new Set(this.store.wanted(start, end, focus))
    const wanted = this.store.wanted(Math.min(start, vy0 - over), Math.max(end, vy1 + over), focus)
    const done = this.store.sync(wanted, required, this.opts.mountBudget ?? 1)

    this.applyNotes()
    this.applyLabels()
    if (this.memory?.dirty) this.memory.flush()
    this.applyCursor(gx)
    this.applyLoop(gx)
    if (this.pendingReminders) this.applyReminders()
    if (this.pendingCorrections) this.applyCorrections()
    this.applyOttava(gx, vy0, vy1)
    this.reportVisibleLabels()
    this.labelsChanged = false
    if (!done || this.respace) this.schedule()
  }

  /** The frame's scroll writes: clamp a browsed offset, then follow the cursor unless browsing. */
  private follow(
    system: number,
    changed: boolean,
    request: 'smooth' | 'instant' | null,
    requestX: boolean,
    sheetH: number,
  ): void {
    this.panTo(this.clampScrollX(this.scrollX))
    if (this.browsing || this.handleDrag || this.cursorDrag?.moved) return
    if (changed || request) {
      const target = this.geo.followScroll(system, {
        scale: this.scale,
        padTop: PAGE_PAD_TOP,
        viewport: this.clearH(),
        max: sheetH - this.hostH,
      })
      const animate = this.lastSystem >= 0 && request !== 'instant' && !this.reducedMotion
      const targetX = changed || requestX ? this.followScrollX(true) : this.scrollX
      // The cursor already belongs to the next system. Panning from the previous system's
      // right edge would carry that new cursor offscreen, so only the vertical axis glides.
      this.scrollTo(target, animate, targetX, !changed || this.barView)
    } else if (this.barView) {
      if (this.cursorPos !== this.applied.position) {
        this.scrollTo(this.scrollY, !this.reducedMotion, this.followScrollX(false))
      }
    } else if (this.cursorPos !== this.applied.position) {
      // Per-frame playback advances the scroll directly, alongside the cursor, without a
      // delayed animation that would trail it. An existing vertical glide remains intact.
      this.panTo(this.followScrollX(false))
    }
  }

  /** Writes horizontal following without restarting an active system-scroll animation. */
  private panTo(x: number): void {
    if (x === this.scrollX) return
    this.writtenX = x
    this.scrollX = x
    this.scroller.scrollLeft = x
  }

  /** Scrolls the page in both axes, animated as a FLIP glide of the sheet. */
  private scrollTo(y: number, animate: boolean, x = this.scrollX, animateX = true): void {
    const shift = this.padShift
    this.padShift = 0
    if (Math.abs(y - this.scrollY) < 1 && Math.abs(x - this.scrollX) < 1 && !shift) return
    const frame = this.screenFrame()
    const visibleY = this.padTop() - this.layout.top * this.scale - frame.dy
    // A long seek or loop wrap glides through the last viewport in the direction of travel.
    const dy = Math.max(-this.hostH, Math.min(y - visibleY - shift, this.hostH))
    const dx = animateX ? x - (this.applied.gx - frame.dx) : 0
    this.panTo(x)
    this.writtenY = y
    this.scrollY = y
    this.scroller.scrollTop = y
    this.glideAnim?.cancel()
    this.glideAnim = null
    if (!animate || typeof this.sheet.animate !== 'function') {
      this.glide = null
      return
    }
    this.glide = { dx, dy, until: performance.now() + SCROLL_MS + 40 }
    this.glideAnim = this.sheet.animate(
      [{ transform: `translate3d(${r2(dx)}px, ${r2(dy)}px, 0)` }, { transform: 'translate3d(0, 0, 0)' }],
      { duration: SCROLL_MS, easing: this.ease },
    )
    // A canceled glide rejects `finished`; nothing waits for it.
    this.glideAnim.finished?.catch(() => undefined)
  }

  /**
   * Cursor pill on the current system, at the position's x (U176): a fixed height over the
   * system's staves and notes, never into a neighboring system (`PageGeometry.cursorSpan`). While
   * Memorize hides what is ahead it only spans the staves, so its size gives away no hidden pitch.
   */
  private applyCursor(gx: number): void {
    const L = this.layout
    const s = this.scale
    const notes = !this.memory?.on
    const span = this.geo.cursorSpan(this.cursor.system, notes)
    let sx = gx + this.cursor.x * s
    let sy = this.padTop() + (span.top - L.top) * s
    let h = (span.bottom - span.top) * s
    const handoff = this.cursorRespace
    if (handoff && this.respace) {
      const frame = this.screenFrame()
      const oldCursor = handoff.geo.cursorAt(this.cursorPos)
      const oldSpan = handoff.geo.cursorSpan(oldCursor.system, notes)
      const k = frame.scale / handoff.next.scale
      const dx = frame.dx - handoff.next.dx * k
      const dy = frame.dy - handoff.next.dy * k
      const p = this.respace.progress()
      const mix = (from: number, to: number) => from + (to - from) * p
      const oldY = (y: number) => (handoff.prev.dy + y * handoff.prev.scale) * k + dy
      const top = mix(oldY(oldSpan.top), frame.dy + span.top * s)
      const bottom = mix(oldY(oldSpan.bottom), frame.dy + span.bottom * s)
      sx =
        mix((handoff.prev.dx + oldCursor.x * handoff.prev.scale) * k + dx, frame.dx + this.cursor.x * s) - frame.dx + gx
      // The cursor rides the sheet, whereas the notation's glide is in viewport coordinates.
      sy = top - (frame.dy - this.padTop() + L.top * s)
      h = bottom - top
    }
    sx = r2(sx)
    sy = r2(sy)
    h = r2(h)
    const t = `translate3d(${sx}px, ${sy}px, 0)`
    if (t !== this.applied.cursor) {
      this.cursorEl.style.transform = t
      this.applied.cursor = t
    }
    if (h !== this.applied.cursorH) {
      this.cursorEl.style.height = `${h}px`
      this.applied.cursorH = h
    }
    // Placed while hidden too (with the row reserved), so the next cue appears in place.
    if (this.timingCue.active || this.timingCue.visible || this.countIn) {
      const frame = this.screenFrame()
      const sys = this.geo.systems[this.cursor.system]
      const prev = this.geo.systems[this.cursor.system - 1]
      const top = frame.dy + (sys?.y0 ?? L.top) * s
      const room = prev && sys ? (sys.y0 - prev.y1) * s : Infinity
      const bar = this.barView ? this.currentBar() : null
      const cueX = bar ? ((bar.x0 + bar.x1) / 2) * s : sx - gx
      this.timingCue.place(cueX + frame.dx, this.hostW, top, room, this.hostH, this.insetHeader + 2)
      if (this.countIn)
        this.countDots.place(frame.dx + this.countIn.startX * s, this.hostW, this.hostH, this.timingCue.rowY)
    }
    const spot = this.spotBar
    if (spot) {
      // The first bar, at least SPOT_MIN_WIDTH wide, over its system's cursor reach (sheet px).
      const reach = this.geo.cursorSpan(spot.system, notes)
      const x0 = gx + spot.x0 * s
      const x1 = Math.max(gx + spot.x1 * s, x0 + SPOT_MIN_WIDTH)
      const y0 = this.padTop() + (reach.top - L.top) * s
      const y1 = this.padTop() + (reach.bottom - L.top) * s
      this.countSpot.place(x0 - SPOT_PAD, y0 - SPOT_PAD, x1 + SPOT_PAD, y1 + SPOT_PAD)
    }
    this.placeActionButton(span.top, h)
  }

  /**
   * The cursor's button sits dead center in the gap between the current system's staves (U14
   * addendum, user); without a gap (one staff), at the cursor pill's middle. Only while it shows.
   * `barTop`: where the pill starts (layout px); `h`: the cursor element's height (px).
   */
  private placeActionButton(barTop: number, h: number): void {
    if (!this.cursorAction) return
    const sys = this.geo.systems[this.cursor.system]
    if (!sys) return
    const gap = staffGap(sys.staves)
    const c = gap ? ((gap.top + gap.bottom) / 2 - barTop) * this.scale : h / 2
    const top = r2(c - ACTION_RADIUS)
    if (top === this.applied.actionTop) return
    this.cursorBtn.style.top = `${top}px`
    this.applied.actionTop = top
  }

  // ---------------------------------------------------------------- labels

  /** Labels intersecting the viewport count as seen (assistance tracking). */
  private reportVisibleLabels(): void {
    const frame = this.screenFrame()
    const key = `${frame.scale}|${frame.dx}|${frame.dy}|${this.hostW}|${this.hostH}`
    if (!this.labelsChanged && key === this.reportedAt) return
    this.reportedAt = key
    const x0 = -frame.dx / this.scale
    const x1 = (this.hostW - frame.dx) / this.scale
    const y0 = -frame.dy / this.scale
    const y1 = (this.hostH - frame.dy) / this.scale
    const next = new Set<number>()
    for (const seg of this.store.mounted.values()) {
      if ((seg.data.y1 ?? 0) < y0 || (seg.data.y0 ?? 0) > y1) continue
      for (let id = seg.data.labelStart; id < seg.data.labelEnd; id++) {
        const node = this.labelNodes.get(id)
        if (!node || node.opacity <= 0) continue
        const b = this.layout.labels[id]!.box
        if (b.y + b.h > y0 && b.y < y1 && b.x + b.w > x0 && b.x < x1) next.add(id)
      }
    }
    this.labelsInView(next)
  }
  private reportedAt = ''

  // ---------------------------------------------------------------- overlays

  /** Emphasized ottava brackets; a bracket label out of view gets a reminder at the cursor. */
  private applyOttava(gx: number, y0: number, y1: number): void {
    const L = this.layout
    const doc = this.root.ownerDocument
    const active = new Set(this.ottavaSpans)
    for (const [s, el] of this.ottavaBoxes) if (!active.has(s)) el.classList.remove('pn-on')
    let remind = ''
    for (const s of this.ottavaSpans) {
      const g = L.ottavas[s]!
      let box = this.ottavaBoxes.get(s)
      if (!box) {
        box = doc.createElement('div')
        box.className = 'pn-ott-box'
        box.style.left = `${g.box.x - 5}px`
        box.style.top = `${g.box.y - L.top - 4}px`
        box.style.width = `${g.box.w + 10}px`
        box.style.height = `${g.box.h + 8}px`
        this.content.append(box)
        this.ottavaBoxes.set(s, box)
        void box.offsetWidth
      }
      box.classList.add('pn-on')
      const lb = g.labelBox
      const left = gx + lb.x * this.scale - this.scrollX
      if (!remind && (lb.y < y0 || lb.y + lb.h > y1 || left < 0 || left + lb.w * this.scale > this.hostW)) {
        remind = g.text
      }
    }
    let el = this.reminders.get(0)
    if (!remind) {
      el?.classList.remove('pn-on')
      return
    }
    if (!el) {
      el = doc.createElement('div')
      el.className = 'pn-ott-rem'
      el.setAttribute('role', 'status')
      const pill = doc.createElement('div')
      pill.className = 'pn-ott-rem-pill'
      el.append(pill)
      this.overlay.append(el)
      this.reminders.set(0, el)
      void el.offsetWidth
    }
    const pill = el.firstElementChild as HTMLDivElement
    if (pill.textContent !== remind) {
      pill.textContent = remind
      this.reminderW = el.offsetWidth
    }
    const span = this.geo.staffSpan(this.cursor.system)
    const cx = gx + this.cursor.x * this.scale
    // Right of the cursor, or left of it where the page's edge would cut the pill off.
    const right = cx + REMINDER_GAP
    const x = right + this.reminderW > this.sheetWidth() ? cx - REMINDER_GAP - this.reminderW : right
    const y = this.padTop() + (span.top - L.top) * this.scale - 22
    el.style.transform = `translate(${r2(x)}px, ${r2(y)}px) translateY(-50%)`
    el.classList.add('pn-on')
  }

  /** One band per system the passage crosses; handles at its two edges. */
  private applyLoop(gx: number): void {
    const L = this.layout
    const r = this.handleDrag?.range ?? this.loop
    const show = !!r && this.loopEditable
    const last = this.loopShown
    const pad = this.padTop()
    if (last.r === r && last.show === show && last.scale === this.scale && last.pad === pad) return
    const entering = !last.r && !!r
    this.loopShown = { r, show, scale: this.scale, pad }
    const bands: Band[] = r ? this.geo.loopBands(r) : []
    const doc = this.root.ownerDocument
    while (this.bandEls.length < bands.length) {
      const el = doc.createElement('div')
      el.className = 'pn-loop'
      this.loopLayer.append(el)
      this.bandEls.push(el)
    }
    this.bandEls.forEach((el, i) => {
      const b = bands[i]
      el.classList.toggle('pn-on', !!b)
      if (!b) return
      const sys = this.geo.systems[b.system]!
      el.style.left = `${r2(b.x0)}px`
      el.style.width = `${r2(b.x1 - b.x0)}px`
      // The system's own ink, and always the whole cursor (U195).
      const cursor = this.geo.cursorSpan(b.system, true)
      const y0 = Math.min(sys.y0, cursor.top - BAND_CLEARANCE)
      const y1 = Math.max(sys.y1, cursor.bottom + BAND_CLEARANCE)
      el.style.top = `${r2(y0 - L.top)}px`
      el.style.height = `${r2(y1 - y0)}px`
      el.dataset['system'] = String(b.system)
      const last = bands.length - 1
      el.dataset['part'] = last === 0 ? 'only' : i === 0 ? 'first' : i === last ? 'last' : 'middle'
      if (entering && !this.reducedMotion) {
        el.classList.remove('pn-loop-enter')
        void el.offsetWidth
        el.classList.add('pn-loop-enter')
      }
    })
    const ctls = [this.startHandle, this.endHandle]
    const first = bands[0]
    const lastBand = bands[bands.length - 1]
    if (!show || !first || !lastBand) {
      for (const el of ctls) el.style.display = 'none'
      return
    }
    for (const el of ctls) el.style.display = ''
    const s = this.scale
    const midY = (k: number): number => {
      const span = this.geo.staffSpan(k)
      return this.padTop() + ((span.top + span.bottom) / 2 - L.top) * s
    }
    this.place(this.startHandle, gx + first.x0 * s, midY(first.system))
    this.place(this.endHandle, gx + lastBand.x1 * s, midY(lastBand.system))
  }

  private place(el: HTMLElement, x: number, y: number): void {
    el.style.left = `${r2(x)}px`
    el.style.top = `${r2(y)}px`
  }

  // ---------------------------------------------------------------- input

  private bindEvents(): void {
    this.on(this.scroller, 'scroll', () => this.onScroll(), { passive: true })
    // Where it exists, `scrollend` settles a learner's scroll as soon as its momentum ends.
    this.on(this.scroller, 'scrollend', () => {
      if (!this.touching && !this.pressed) this.settleScroll()
    })
    // None of these cancel anything: passive, so a touch scroll never waits for the main thread.
    this.on(this.scroller, 'pointerdown', (e) => this.pointerDown(e), { passive: true })
    this.on(this.scroller, 'pointermove', (e) => this.pointerMove(e), { passive: true })
    this.on(this.scroller, 'pointerup', (e) => this.pointerUp(e), { passive: true })
    this.on(this.scroller, 'pointercancel', (e) => this.pointerUp(e, true), { passive: true })
    // Touch events say when a finger is down: iOS cancels the pointer once its native scroll
    // takes over, but still reports the finger lifting.
    const contact = (e: TouchEvent): void => {
      this.touching = e.touches.length > 0
      if (this.touching) this.holdScroll()
      else this.releaseContact()
    }
    this.on(
      this.scroller,
      'touchstart',
      (e) => {
        this.scrollMoved = false
        contact(e)
      },
      { passive: true },
    )
    this.on(this.scroller, 'touchmove', contact, { passive: true })
    this.on(this.scroller, 'touchend', contact, { passive: true })
    this.on(this.scroller, 'touchcancel', contact, { passive: true })
    // Not passive: a ctrl-wheel (a trackpad pinch) zooms the score instead of the app.
    this.on(this.scroller, 'wheel', (e) => this.wheel(e), { passive: false })
    if (this.opts.imageZoom && TOUCH_EVENTS) {
      this.on(this.scroller, 'touchstart', (e) => this.touchPinchStart(e), { passive: true })
      this.on(this.scroller, 'touchmove', (e) => this.touchPinchMove(e), { passive: false })
      this.on(this.scroller, 'touchend', (e) => this.touchPinchEnd(e))
      this.on(this.scroller, 'touchcancel', (e) => this.touchPinchEnd(e))
    }
    for (const [el, which] of [
      [this.startHandle, 'start'],
      [this.endHandle, 'end'],
    ] as const) {
      this.on(el, 'pointerdown', (e) => this.handleDown(e, which))
      this.on(el, 'pointermove', (e) => this.handleMove(e))
      this.on(el, 'pointerup', (e) => this.handleUp(e))
      this.on(el, 'pointercancel', (e) => this.handleUp(e, true))
      this.on(el, 'lostpointercapture', (e) => this.handleUp(e, true))
      this.on(el, 'keydown', (e) => this.handleKey(e, which))
    }
    this.on(this.cursorGrip, 'keydown', (e) => this.cursorKey(e))
    this.on(this.cursorBtn, 'pointerdown', (e) => e.stopPropagation())
    this.on(this.cursorBtn, 'click', (e) => {
      e.stopPropagation()
      if (this.cursorAction) this.opts.onCursorAction?.()
    })
    this.on(this.corrLayer, 'animationend', (e) => {
      const el = e.target as Element | null
      if (el?.parentNode === this.corrLayer && el.classList.contains('pn-corr-leave')) el.remove()
    })
    this.on(this.reminderLayer, 'animationend', (e) => {
      const el = e.target as Element | null
      if (el?.parentNode === this.reminderLayer && el.classList.contains('pn-reminder-leave')) el.remove()
    })
  }

  /** A scroll this view did not write is the learner browsing (when allowed). */
  private onScroll(): void {
    const y = this.scroller.scrollTop
    const x = this.scroller.scrollLeft
    this.scrollY = y
    this.scrollX = x
    if (this.scrollHold) {
      this.scrollMoved = true
      this.holdScroll()
    }
    if (Math.abs(y - this.writtenY) > 2 || Math.abs(x - this.writtenX) > 2) {
      this.writtenY = y
      this.writtenX = x
      this.beginBrowse()
    }
    this.schedule()
  }

  /**
   * The learner drives the scroll (or may at once: a finger or a mouse button is down). iOS
   * stops a scroll's momentum and bounce on any script write to its position, so `flush` writes
   * none until the scroll settles.
   */
  private holdScroll(): void {
    this.scrollHold = true
    this.holdAt = performance.now()
    if (this.settleTimer) clearTimeout(this.settleTimer)
    this.settleTimer = setTimeout(this.settleCheck, SCROLL_SETTLE_MS)
  }

  /** Quiet for `SCROLL_SETTLE_MS`: settled, unless a finger or button is still down. */
  private readonly settleCheck = (): void => {
    this.settleTimer = null
    if ((this.touching || this.pressed) && performance.now() - this.holdAt < CONTACT_LOST_MS) {
      this.settleTimer = setTimeout(this.settleCheck, SCROLL_SETTLE_MS)
      return
    }
    this.settleScroll()
    if (this.barView && this.browsing) {
      this.browsedFrom = this.currentBar()
      this.opts.onBrowseRelease?.()
    }
  }

  /** A finger or button lifted: a tap settles at once, a scroll waits for its momentum to end. */
  private releaseContact(): void {
    if (this.touching || this.pressed || !this.scrollHold) return
    if (this.scrollMoved) this.holdScroll()
    else this.settleScroll()
  }

  /** The learner's scroll is over: catch up on what was held (the lock, the follow, the sheet). */
  private settleScroll(): void {
    if (this.settleTimer) clearTimeout(this.settleTimer)
    this.settleTimer = null
    this.touching = false
    this.pressed = false
    this.scrollMoved = false
    if (!this.scrollHold) return
    this.scrollHold = false
    if (this.lockPending) this.setBrowseEnabled(this.browseEnabled)
    this.schedule()
  }

  /** The hold, except during an image-zoom touch pinch: the view's own gesture places the page. */
  private userScrolling(): boolean {
    return this.scrollHold && !this.touchPinch
  }

  private beginBrowse(): void {
    if (!this.browseEnabled || this.browsing) return
    this.browsing = true
    this.browsedFrom = this.currentBar()
    this.root.classList.add('pn-browsing')
    this.opts.onBrowse?.(true)
  }

  private pointerDown(e: PointerEvent): void {
    // A mouse button down may drag the scrollbar (touch contacts come from touch events).
    if (e.pointerType === 'mouse') {
      this.pressed = true
      this.scrollMoved = false
      this.holdScroll()
    }
    if ((e.target as Element).closest?.('button')) return
    if (this.cursorDrag) return
    const onGrip =
      this.cursorDraggable && this.pointers.size === 0 && !!(e.target as Element).closest?.('.pn-cursor-grip')
    this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY })
    if (onGrip) {
      try {
        this.scroller.setPointerCapture(e.pointerId)
      } catch {
        // Synthetic events in tests have no active pointer.
      }
      const system = this.cursor.system
      if (this.wide()) this.freezeScroll()
      this.cursorDrag = {
        pointerId: e.pointerId,
        startX: e.clientX,
        startY: e.clientY,
        left: this.sheet.getBoundingClientRect().left + this.gutter(),
        moved: false,
        knot: -1,
        system,
        knots: this.cursorKnotsOf(system),
        restore: this.cursorPos,
        clientX: e.clientX,
        viewLeft: this.root.getBoundingClientRect().left,
        scrollX: this.scrollX,
      }
      return
    }
    if (this.pointers.size === 2) {
      this.gesture = null
      // Touch pinches of an image-zoomed page come from touch events (`touchPinchStart`): iOS
      // cancels the pointers once the native scroll takes them.
      if (this.opts.imageZoom && e.pointerType === 'touch' && TOUCH_EVENTS) return
      const [a, b] = [...this.pointers.values()] as [{ x: number; y: number }, { x: number; y: number }]
      this.pinch = { dist: Math.hypot(a.x - b.x, a.y - b.y) || 1, zoom: this.requestedZoom, scale: this.scale }
      return
    }
    if (this.pointers.size === 1) {
      const mouse = e.pointerType === 'mouse' && this.wide()
      this.gesture = { startX: e.clientX, startY: e.clientY, scrollX: this.scrollX, mouse, moved: false }
      if (mouse) {
        try {
          this.scroller.setPointerCapture(e.pointerId)
        } catch {
          /* Synthetic pointer. */
        }
      }
    }
  }

  private pointerMove(e: PointerEvent): void {
    const p = this.pointers.get(e.pointerId)
    if (!p) return
    p.x = e.clientX
    p.y = e.clientY
    const d = this.cursorDrag
    if (d && d.pointerId === e.pointerId) {
      if (!d.moved) {
        if (Math.hypot(e.clientX - d.startX, e.clientY - d.startY) <= TAP_SLOP) return
        d.moved = true
        this.root.classList.add('pn-cursor-dragging')
      }
      d.clientX = e.clientX
      this.dragCursorTo(e.clientX)
      this.updateCursorScroll()
      return
    }
    if (this.pinch && this.pointers.size >= 2) {
      const [a, b] = [...this.pointers.values()] as [{ x: number; y: number }, { x: number; y: number }]
      const k = Math.hypot(a.x - b.x, a.y - b.y) / this.pinch.dist
      if (this.opts.imageZoom) {
        const r = this.root.getBoundingClientRect()
        this.magnifyTo(
          (this.pinch.scale * k) / this.fitted(this.requestedZoom),
          (a.x + b.x) / 2 - r.left,
          (a.y + b.y) / 2 - r.top,
        )
      } else this.userZoom(zoomBase(k, this.pinch.zoom, this.pinch.scale) * k)
      return
    }
    if (this.touchPinch) return
    const g = this.gesture
    if (g && !g.moved && Math.hypot(e.clientX - g.startX, e.clientY - g.startY) > TAP_SLOP) g.moved = true
    if (g?.mouse && g.moved && this.browseEnabled) {
      const x = this.clampScrollX(g.scrollX + g.startX - e.clientX)
      if (x !== this.scrollX) {
        this.beginBrowse()
        this.panTo(x)
        this.schedule()
      }
    }
  }

  private pointerUp(e: PointerEvent, canceled = false): void {
    if (e.pointerType === 'mouse' && this.pressed) {
      this.pressed = false
      this.releaseContact()
    }
    const d = this.cursorDrag
    if (d && d.pointerId === e.pointerId) {
      this.pointers.delete(e.pointerId)
      this.endCursorDrag(e.clientX, e.clientY, canceled)
      return
    }
    if (!this.pointers.delete(e.pointerId)) return
    if (this.pinch) {
      if (this.pointers.size < 2) this.pinch = null
      return
    }
    const g = this.gesture
    this.gesture = null
    if (!g || g.moved || canceled) return
    this.tap(e.clientX, e.clientY)
  }

  private cursorKnotsOf(system: number): CursorKnots {
    let k = this.cursorKnotCache.get(system)
    if (!k) {
      k = this.geo.cursorKnots(system, this.snapSource ?? [])
      this.cursorKnotCache.set(system, k)
    }
    return k
  }

  private loopKnotsOf(system: number): LoopKnots {
    let k = this.loopKnotCache.get(system)
    if (!k) {
      k = this.geo.loopKnots(system, this.snapSource)
      this.loopKnotCache.set(system, k)
    }
    return k
  }

  /** Scrubs the playhead along its own system (crossing systems is not supported). */
  private dragCursorTo(clientX: number): void {
    const d = this.cursorDrag
    if (!d || d.knots.pos.length === 0) return
    const x = (clientX - d.left + this.scrollX - d.scrollX) / this.scale
    const k = nearestKnot(d.knots.x, x)
    if (k === d.knot) return
    d.knot = k
    this.cursor = { system: d.system, x: d.knots.x[k]! }
    const text = this.opts.cursorDragLabel?.(d.knots.exact[k]!) ?? ''
    if (this.readoutEl.textContent !== text) this.readoutEl.textContent = text
    this.instant = true
    this.schedule()
  }

  /** A held playhead reaches offscreen notes on its current system without changing its size. */
  private updateCursorScroll(): void {
    const d = this.cursorDrag
    if (!d?.moved || !this.wide()) {
      this.stopCursorScroll()
      return
    }
    const x = d.clientX - d.viewLeft
    const depth =
      x < HANDLE_SCROLL_ZONE
        ? -(HANDLE_SCROLL_ZONE - Math.max(0, x)) / HANDLE_SCROLL_ZONE
        : x > this.hostW - HANDLE_SCROLL_ZONE
          ? (HANDLE_SCROLL_ZONE - Math.max(0, this.hostW - x)) / HANDLE_SCROLL_ZONE
          : 0
    this.cursorScrollSpeed = depth * HANDLE_SCROLL_SPEED
    if (!depth) this.stopCursorScroll()
    else if (!this.cursorScrollFrame) this.cursorScrollFrame = requestAnimationFrame(this.cursorScrollTick)
  }

  private readonly cursorScrollTick = (now: number): void => {
    this.cursorScrollFrame = 0
    const d = this.cursorDrag
    if (!d || this.destroyed || !this.cursorScrollSpeed) return
    const ms = this.cursorScrollAt ? Math.min(32, now - this.cursorScrollAt) : 16
    this.cursorScrollAt = now
    const x = this.clampScrollX(this.scrollX + (this.cursorScrollSpeed * ms) / 1000)
    if (x === this.scrollX) return
    this.panTo(x)
    this.dragCursorTo(d.clientX)
    this.flushNow()
    this.cursorScrollFrame = requestAnimationFrame(this.cursorScrollTick)
  }

  private stopCursorScroll(): void {
    if (this.cursorScrollFrame) cancelAnimationFrame(this.cursorScrollFrame)
    this.cursorScrollFrame = 0
    this.cursorScrollAt = 0
    this.cursorScrollSpeed = 0
  }

  private endCursorDrag(clientX: number, clientY: number, canceled: boolean): void {
    const d = this.cursorDrag
    if (!d) return
    this.cursorDrag = null
    this.stopCursorScroll()
    this.root.classList.remove('pn-cursor-dragging')
    if (!d.moved) {
      if (!canceled) this.tap(clientX, clientY)
      return
    }
    const exact = d.knot >= 0 ? d.knots.exact[d.knot] : undefined
    const seek = this.opts.onCursorSeek
    if (canceled || !exact || !seek || seek(exact) === false) {
      this.cursorPos = d.restore
      this.cursor = this.geo.cursorAt(d.restore)
      this.panTo(this.clampScrollX(d.scrollX))
    } else {
      this.cursorPos = toNumber(exact)
      this.cursor = this.geo.cursorAt(this.cursorPos)
      this.returnToCurrent()
    }
    this.schedule()
  }

  protected cancelCursorDrag(): void {
    const d = this.cursorDrag
    if (!d) return
    this.pointers.delete(d.pointerId)
    this.endCursorDrag(d.startX, d.startY, true)
  }

  private tap(clientX: number, clientY: number): void {
    const occ = this.occAt(clientX, clientY)
    if (occ < 0) return
    if (this.selectMode === 'tap') {
      const res = tapSelect(this.tapAnchor, occ)
      this.tapAnchor = res.anchor
      this.loop = res.range
      this.schedule()
      this.opts.onLoopChange?.(res.range)
      if (res.done) this.setLoopSelectMode('off')
      return
    }
    // While paused, a tap lands on the tapped note.
    if (this.noteTaps && this.tapNote(clientX, clientY, occ)) return
    // A tap is a seek the learner chose, often on a system found by scrolling: browsing ends
    // and the page brings that system to its resting place.
    if (this.browsing) {
      this.browsing = false
      this.root.classList.remove('pn-browsing')
      this.followRequest = 'smooth'
      this.followXRequest = true
      this.opts.onBrowse?.(false)
      this.schedule()
    }
    this.opts.onSeekRequest?.(occ)
  }

  /**
   * A tap while paused: the cursor glides to the tapped bar's note nearest the finger, as a drag
   * of the playhead there would land (U23). False when the bar has no note of the hands: the tap
   * seeks to the bar.
   */
  private tapNote(clientX: number, clientY: number, occ: number): boolean {
    const bar = this.layout.occurrences[occ]
    const seek = this.opts.onCursorSeek
    if (!bar || !seek) return false
    const rect = this.sheet.getBoundingClientRect()
    const x = (clientX - rect.left - this.gutter()) / this.scale
    const system = this.geo.systemAtY((clientY - rect.top - this.padTop()) / this.scale + this.layout.top)
    const K = this.cursorKnotsOf(system)
    const k = knotInBar(K, bar, x)
    if (k < 0) return false
    // The session's echo of the seek (`setCursor`, `smooth: false` with an accompaniment) is not
    // taken for following, which would jump. A refused seek may still have moved the cursor (to a
    // Repeat loop's start): the echo places it either way.
    this.followPos = null
    if (seek(K.exact[k]!) !== false) {
      this.cursorPos = K.pos[k]!
      this.cursor = this.geo.cursorAt(this.cursorPos)
    }
    this.instant = false
    this.returnToCurrent()
    this.followRequest = 'smooth'
    this.followXRequest = true
    this.schedule()
    return true
  }

  private wheel(e: WheelEvent): void {
    if (!(e.ctrlKey || e.metaKey)) {
      // A wheel or trackpad scroll, momentum included, is the learner's.
      this.holdScroll()
      return
    }
    e.preventDefault()
    const k = Math.exp(-e.deltaY * 0.004)
    if (this.opts.imageZoom) {
      const r = this.root.getBoundingClientRect()
      this.magnifyTo((this.scale * k) / this.fitted(this.requestedZoom), e.clientX - r.left, e.clientY - r.top)
    } else this.userZoom(zoomBase(k, this.requestedZoom, this.scale) * k)
  }

  /** `imageZoom`: two fingers down start a pinch anchored at the page point under their center. */
  private touchPinchStart(e: TouchEvent): void {
    if (!this.opts.imageZoom || e.touches.length !== 2) return
    const [a, b] = [e.touches[0]!, e.touches[1]!]
    const r = this.root.getBoundingClientRect()
    const p = this.pagePointAt((a.clientX + b.clientX) / 2 - r.left, (a.clientY + b.clientY) / 2 - r.top)
    this.touchPinch = {
      dist: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY) || 1,
      magnify: this.magnify,
      ...p,
    }
    this.gesture = null
    this.pinch = null
  }

  /** Two fingers move: magnify, and keep the anchored page point under their center (a pan). */
  private touchPinchMove(e: TouchEvent): void {
    const t = this.touchPinch
    if (!t || e.touches.length < 2) return
    if (e.cancelable) e.preventDefault()
    const [a, b] = [e.touches[0]!, e.touches[1]!]
    const r = this.root.getBoundingClientRect()
    const dist = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY)
    this.magnifyTo(
      (t.magnify * dist) / t.dist,
      (a.clientX + b.clientX) / 2 - r.left,
      (a.clientY + b.clientY) / 2 - r.top,
      t,
    )
  }

  private touchPinchEnd(e: TouchEvent): void {
    if (this.touchPinch && e.touches.length < 2) this.touchPinch = null
  }

  /** Freeze a follow glide at its visible position before starting a direct-manipulation drag. */
  private freezeScroll(): void {
    if (!this.glideAnim) return
    const rect = this.root.getBoundingClientRect()
    const sheetRect = this.sheet.getBoundingClientRect()
    const visibleY = rect.top - sheetRect.top
    const visibleX = this.clampScrollX(rect.left - sheetRect.left)
    this.scrollTo(Math.max(0, Math.min(this.sheetHeight() - this.hostH, visibleY)), false, visibleX)
    this.glideAnim?.cancel()
    this.glideAnim = null
    this.glide = null
  }

  /** Capture a handle while keeping the other edge fixed in the whole piece's snap limits. */
  private handleDown(e: PointerEvent, which: 'start' | 'end'): void {
    e.stopPropagation()
    if (!this.loop || !this.loopEditable || this.handleDrag) return
    const { start, end } = passagePositions(this.layout.occurrences, this.loop)
    const system = this.geo.systemOfOcc[which === 'start' ? this.loop.fromOcc : this.loop.toOcc] ?? 0
    const limits = edgeLimits(this.loopKnots, which, which === 'start' ? end : start)
    if (!limits) return
    try {
      ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
    } catch {
      // Synthetic events in tests have no active pointer.
    }
    ;(e.currentTarget as HTMLElement).classList.add('pn-grab')
    const rect = this.root.getBoundingClientRect()
    this.freezeScroll()
    this.handleDrag = {
      pointerId: e.pointerId,
      which,
      range: this.loop,
      system,
      knot: knotAtPosition(this.loopKnots.pos, which === 'start' ? start : end),
      ...limits,
      left: rect.left,
      top: rect.top,
      width: rect.width || this.hostW,
      height: rect.height || this.hostH,
      startX: e.clientX,
      clientX: e.clientX,
      clientY: e.clientY,
      wrappedSystem: null,
      wrappedY: e.clientY,
      edge: 0,
      scrolled: false,
    }
  }

  private handleMove(e: PointerEvent): void {
    const d = this.handleDrag
    if (!d || e.pointerId !== d.pointerId || !this.loop) return
    e.stopPropagation()
    d.clientX = e.clientX
    d.clientY = e.clientY
    this.dragHandleTo(true)
    this.updateHandleScroll()
  }

  /** Pick a system vertically, then its nearest knot, constrained by the other loop edge. */
  private dragHandleTo(allowWrap = false): void {
    const d = this.handleDrag
    if (!d || !this.loop) return
    if (d.wrappedSystem !== null && Math.abs(d.clientY - d.wrappedY) > TAP_SLOP) d.wrappedSystem = null
    const y = (d.clientY - d.top + this.scrollY - this.padTop()) / this.scale + this.layout.top
    let system = d.wrappedSystem ?? this.geo.systemAtY(y)
    let knots = this.loopKnotsOf(system)
    const x = (d.clientX - d.left + this.scrollX - this.gutter()) / this.scale
    const first = knots.x[0] ?? 0
    const last = knots.x[knots.x.length - 1] ?? first
    // Reach the page edge even when the handle's outer half is clipped by the viewport.
    const origin = d.left + this.gutter() - this.scrollX
    const atLeft = d.clientX <= origin + first * this.scale - TAP_SLOP || (this.scrollX <= 1 && d.clientX <= d.left + 4)
    const atRight =
      d.clientX >= origin + last * this.scale + TAP_SLOP ||
      (this.scrollX >= this.clampScrollX(Infinity) - 1 && d.clientX >= d.left + d.width - 4)
    const edge = atLeft ? -1 : atRight ? 1 : 0
    if (!edge) d.edge = 0
    // A diagonal move onto another line selects that line first; it must re-enter the page
    // before a horizontal edge gesture can wrap again.
    const crossedVertically = d.wrappedSystem === null && system !== d.system
    if (crossedVertically) d.edge = edge
    const direction = Math.sign(d.clientX - d.startX)
    const wrap = allowWrap && !crossedVertically && edge && edge !== d.edge && direction === edge
    const fromSystem = system
    let didWrap = false
    let local: number
    if (wrap && system + edge >= 0 && system + edge < this.geo.systems.length) {
      system += edge
      knots = this.loopKnotsOf(system)
      // End edges are exclusive: move at least one knot into the new line.
      local = edge > 0 ? (d.which === 'end' ? 1 : 0) : knots.pos.length - (d.which === 'start' ? 2 : 1)
      didWrap = true
    } else {
      if (edge && d.edge === edge && d.wrappedSystem !== null) return
      local = nearestKnot(knots.x, x)
    }
    const candidate = knotAtPosition(this.loopKnots.pos, knots.pos[Math.max(0, local)] ?? 0)
    const k = Math.max(d.lo, Math.min(d.hi, candidate))
    if (didWrap) d.edge = edge
    if (k === d.knot) return
    d.knot = k
    const next = this.withEdge(this.loop, d.which, k)
    d.system = this.geo.systemOfOcc[d.which === 'start' ? next.fromOcc : next.toOcc] ?? system
    if (didWrap && d.system !== fromSystem) {
      d.wrappedSystem = d.system
      d.wrappedY = d.clientY
      // Keep the new line near the held finger. At the piece ends, the sticky system still
      // permits horizontal editing until the finger deliberately moves up or down.
      const span = this.geo.staffSpan(d.system)
      const target = this.padTop() + ((span.top + span.bottom) / 2 - this.layout.top) * this.scale
      this.scrollHandleTo(target - (d.clientY - d.top), edge > 0 ? 0 : this.clampScrollX(Infinity))
    }
    if (!sameRange(next, d.range)) {
      d.range = next
      this.schedule()
    }
  }

  private scrollHandleTo(y: number, x = this.scrollX): void {
    const d = this.handleDrag
    if (!d) return
    const next = Math.max(0, Math.min(Math.max(0, this.sheetHeight() - this.hostH), y))
    if (Math.abs(next - this.scrollY) < 1 && Math.abs(x - this.scrollX) < 1) return
    d.scrolled = true
    this.scrollTo(next, false, x)
    this.schedule()
  }

  /** Reveal the rest of a wide system or more systems while a held edge nears the viewport. */
  private updateHandleScroll(): void {
    const d = this.handleDrag
    if (!d || d.wrappedSystem !== null) {
      this.stopHandleScroll()
      return
    }
    const rel = d.clientY - d.top - this.topRoom()
    const height = d.height - this.topRoom() - this.insetBottom
    const depth =
      rel < HANDLE_SCROLL_ZONE
        ? -(HANDLE_SCROLL_ZONE - Math.max(0, rel)) / HANDLE_SCROLL_ZONE
        : rel > height - HANDLE_SCROLL_ZONE
          ? (HANDLE_SCROLL_ZONE - Math.max(0, height - rel)) / HANDLE_SCROLL_ZONE
          : 0
    this.handleScrollSpeed = depth * HANDLE_SCROLL_SPEED
    const horizontal = d.clientX - d.left
    const depthX =
      horizontal < HANDLE_SCROLL_ZONE
        ? -(HANDLE_SCROLL_ZONE - Math.max(0, horizontal)) / HANDLE_SCROLL_ZONE
        : horizontal > d.width - HANDLE_SCROLL_ZONE
          ? (HANDLE_SCROLL_ZONE - Math.max(0, d.width - horizontal)) / HANDLE_SCROLL_ZONE
          : 0
    this.handleScrollSpeedX = this.wide() ? depthX * HANDLE_SCROLL_SPEED : 0
    if (!depth && !this.handleScrollSpeedX) this.stopHandleScroll()
    else if (!this.handleScrollFrame) this.handleScrollFrame = requestAnimationFrame(this.handleScrollTick)
  }

  private readonly handleScrollTick = (now: number): void => {
    this.handleScrollFrame = 0
    if (!this.handleDrag || this.destroyed || (!this.handleScrollSpeed && !this.handleScrollSpeedX)) return
    if (!this.handleScrollAt) this.handleScrollAt = now - 16
    const ms = Math.min(32, now - this.handleScrollAt)
    const dy = (this.handleScrollSpeed * ms) / 1000
    const dx = (this.handleScrollSpeedX * ms) / 1000
    if (Math.abs(dy) < 1 && Math.abs(dx) < 1) {
      // Not a pixel yet (two frames close together, or a slow zone): the time adds up.
      this.handleScrollFrame = requestAnimationFrame(this.handleScrollTick)
      return
    }
    this.handleScrollAt = now
    const before = this.scrollY
    const beforeX = this.scrollX
    this.scrollHandleTo(before + dy, this.clampScrollX(beforeX + dx))
    if (this.scrollY === before && this.scrollX === beforeX) return
    this.dragHandleTo(true)
    this.flushNow()
    this.updateHandleScroll()
  }

  private stopHandleScroll(): void {
    if (this.handleScrollFrame) cancelAnimationFrame(this.handleScrollFrame)
    this.handleScrollFrame = 0
    this.handleScrollAt = 0
    this.handleScrollSpeed = 0
    this.handleScrollSpeedX = 0
  }

  private handleUp(e: PointerEvent, canceled = false): void {
    const d = this.handleDrag
    if (!d || e.pointerId !== d.pointerId) return
    e.stopPropagation()
    this.endHandleDrag()
    if (!canceled && this.loop && this.loopEditable && !sameRange(d.range, this.loop)) {
      this.loop = d.range
      this.opts.onLoopChange?.(d.range)
    }
    this.schedule()
  }

  /** End without committing (the release caller commits), retaining any edge-scroll position. */
  protected endHandleDrag(): void {
    const d = this.handleDrag
    if (!d) return
    this.handleDrag = null
    this.stopHandleScroll()
    this.startHandle.classList.remove('pn-grab')
    this.endHandle.classList.remove('pn-grab')
    if (d.scrolled && this.browseEnabled && !this.browsing) {
      this.browsing = true
      this.root.classList.add('pn-browsing')
      this.opts.onBrowse?.(true)
    }
    this.schedule()
  }

  /** Keyboard playhead (U25): ← / → onsets, Shift bars, Home / End; across systems. */
  private cursorKey(e: KeyboardEvent): void {
    if (!this.cursorDraggable || this.cursorDrag) return
    const exactAll = this.snapSource ?? []
    const n = exactAll.length
    if (n === 0) return
    const pos = exactAll.map(toNumber)
    const step = e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : 0
    const P = Float64Array.from(pos)
    const at = knotAtPosition(P, this.cursorPos)
    let k: number
    if (e.key === 'Home') k = 0
    else if (e.key === 'End') k = n - 1
    else if (step !== 0) {
      if (!e.shiftKey) k = at + step
      else {
        const occs = this.layout.occurrences
        const i = occAtPosition(occs, P[at]!)
        if (step > 0) k = firstKnotAtOrAfter(P, occs[i + 1]?.start ?? Infinity)
        else {
          k = firstKnotAtOrAfter(P, occs[i]?.start ?? 0)
          if (k >= at) k = firstKnotAtOrAfter(P, occs[i - 1]?.start ?? 0)
        }
      }
      k = Math.max(0, Math.min(n - 1, k))
    } else return
    e.preventDefault()
    if (k === at) return
    const exact = exactAll[k]!
    const seek = this.opts.onCursorSeek
    if (!seek || seek(exact) === false) return
    this.cursorPos = P[k]!
    this.cursor = this.geo.cursorAt(this.cursorPos)
    this.returnToCurrent()
    this.followRequest = 'smooth'
    this.followXRequest = true
    const text = this.opts.cursorDragLabel?.(exact) ?? ''
    if (text) this.cursorGrip.setAttribute('aria-valuetext', text)
    if (this.readoutEl.textContent !== text) this.readoutEl.textContent = text
    this.schedule()
  }
}

/**
 * What a pinch or ctrl-wheel by `k` scales: zooming in, the zoom already asked for (`zoom`: a
 * fitted page shows less until the narrower page arrives, and a trackpad's many small steps add
 * up); zooming out, the scale shown, so the page shrinks at once.
 */
function zoomBase(k: number, zoom: number, scale: number): number {
  return k >= 1 ? Math.max(zoom, scale) : scale
}
