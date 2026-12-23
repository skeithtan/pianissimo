/**
 * The practice strip (spec "Practice screen", "Persistent score labels" layout, ottava paragraphs
 * of "Mistake feedback and hints", "Execution and rendering architecture"). Framework-free DOM:
 * the score's graphics stay outside Preact reconciliation.
 *
 * - Shows a `PreparedLayout` as mounted segments (viewport ± one viewport, bounded LRU).
 * - Cursor rests ~1/3 across the viewport; the music scrolls beneath it with transform-only
 *   updates, including at the first and final notes. The translucent cursor is above the music
 *   (its own layer: while the music scrolls it does not move at all), as tall as the staves plus a
 *   margin that fades out; position → x glides across barlines and is smoothed while following a
 *   continuously moving transport (R12). A loop wrap pans back quickly (`wrapTo`).
 * - Live updates to learner notes, ottava emphasis and label opacity write to mounted nodes,
 *   batched in one requestAnimationFrame and O(changed notes). Nothing is re-engraved.
 * - Pinch/ctrl-wheel zoom is a CSS scale (R2); a pinch coasts on release and gives a little past its limits; while
 *   browsing is enabled a finger swipes natively (`SwipeScroller`), a mouse drags;
 *   passage selection with handles (snapping to note onsets, U21), tap selection and a clear
 *   button; the playhead itself can be dragged onto a note while nothing plays (U23).
 * - A new engraving of the same score with other spacing (Labels Off ↔ on) glides in from the
 *   previous view's columns, the cursor note staying under the fixed line (`respaceFrom`).
 */
import type { TimingDirection } from '../../core/model/practice'
import type { Rational } from '../../core/music/rational'
import { loadLabelFont } from '../labels/metrics'
import { MemoryCover } from '../shared/memoryCover'
import { bindScoreLanguage } from '../shared/scoreLanguage'
import { FOLLOW_MAX_STEP, SVG_NS, ScoreView, TAP_SLOP, div, r2 } from '../shared/ScoreView'
import { ACTION_RADIUS, staffGap } from '../shared/cursorAction'
import { TimingCue } from '../shared/timingCue'
import {
  CountInDots,
  CountInSpot,
  SPOT_FADE_MS,
  SPOT_MIN_WIDTH,
  SPOT_PAD,
  enterRunUp,
  firstBarX,
  runUp,
  type CountInShown,
} from '../shared/countIn'
import {
  collectPieces,
  standardEasing,
  startRespace,
  wider,
  type RespaceSnapshot,
  type ScreenFrame,
} from '../shared/respace'
import type { PreparedLayout } from '../types'
import { sameRange, tapSelect, type LoopRange } from './loop'
import { CursorPath } from './cursorPath'
import { bandReach, cursorReach, type CursorReach } from '../shared/cursorReach'
import { cubicBezier, parseEasing, type Easing } from './glide'
import {
  clampTranslate,
  barTranslate,
  occAtPosition,
  occAtX,
  scrollTranslate,
  verticalTranslate,
  visibleRange,
  zoomAround,
} from './scroll'
import { clampReviewTranslate, reviewEase, reviewFrame } from './review'
import { PinchSpeed, stepZoom, stretchFor, stretchSlope, stretchSource, type ZoomMotion } from './stretch'
import { SwipeScroller } from './swipe'
import { StripSegmentStore } from './segments'
import {
  buildCursorKnots,
  buildLoopKnots,
  edgeLimits,
  firstKnotAtOrAfter,
  knotAtPosition,
  knotInBar,
  loopEdgeX,
  nearestKnot,
  passagePositions,
  type CursorKnots,
} from './snap'
import './strip.css'

export type { LoopRange } from './loop'

export type { CorrectionMark } from '../shared/corrections'
export type { ReminderMark } from '../shared/reminders'

export interface StripOptions {
  /** Fraction of the viewport where the cursor rests (default 1/3). */
  readonly cursorAnchor?: number
  readonly initialZoom?: number
  readonly minZoom?: number
  readonly maxZoom?: number
  /** Notation kept mounted beyond each side of the viewport, in viewports (default 1). */
  readonly overscan?: number
  /** New segment parses per frame outside the visible range (default 1). */
  readonly mountBudget?: number
  /** Detached segments kept for quick re-attachment (default 12: about three viewports of measure-sized segments). */
  readonly cacheSegments?: number
  /** Built-in "Return to current position" button while browsing (default true). */
  readonly returnButton?: boolean
  readonly returnLabel?: string
  /**
   * The circular button on the cursor bar was pressed (shown with `setCursorAction(true)`).
   * Accessible name `cursorActionLabel` (default "Repeat from here"). The cursor line is fixed on
   * screen, so while browsing the button sits over another bar than the position last set with
   * `setCursor`: `occ` is then the bar under the line (browsing ends with the press); otherwise
   * it is undefined and the action belongs to the cursor's own position.
   */
  readonly onCursorAction?: (occ?: number) => void
  readonly cursorActionLabel?: string
  /**
   * The playhead was dragged onto a note and released (U23; only while `setCursorDraggable(true)`),
   * or a note was tapped (U177; only while `setNoteTaps(true)`). Return `false` when the position
   * cannot be taken: the score returns to its prior position.
   */
  readonly onCursorSeek?: (position: Rational) => boolean | void
  /** Readout shown above the dragged playhead, e.g. "Bar 12, beat 3" (called when the note changes). */
  readonly cursorDragLabel?: (position: Rational) => string
  /** Accessible name of the keyboard-focusable playhead grip (default "Playhead: drag or use arrow keys"). */
  readonly cursorLabel?: string
  readonly onBrowse?: (browsing: boolean) => void
  /**
   * The browse gesture was released (U95): the last finger of a drag that browsed lifted or was
   * canceled, a wheel / trackpad browse went idle for `WHEEL_RELEASE_MS`, or a loop handle drag
   * that scrolled the music (and so started browsing) ended. Browsing itself goes on until the
   * owner returns to the cursor. Called after `onLoopChange` for a handle drag.
   */
  readonly onBrowseRelease?: () => void
  /**
   * Tap on a measure outside selection mode. While `setNoteTaps(true)`, a tap on a bar with a note
   * of the hands is `onCursorSeek` at its nearest note instead (U177).
   */
  readonly onSeekRequest?: (occ: number) => void
  /** Handle drag end, tap selection, keyboard nudge, or the clear button (null). */
  readonly onLoopChange?: (range: LoopRange | null) => void
  readonly onLoopSelectModeChange?: (mode: LoopSelectMode) => void
  /** Note indices whose labels became visible in the viewport (assistance tracking). */
  readonly onVisibleLabels?: (added: readonly number[]) => void
  readonly onZoomChange?: (scale: number) => void
  /**
   * The lowest zoom the review after a completed pass zooms out to (`setReview`, U97; default
   * `REVIEW_MIN_ZOOM`, never below `minZoom`): the notation and the teacher's marks stay legible.
   */
  readonly reviewMinZoom?: number
}

export type LoopSelectMode = 'off' | 'tap'

export interface StripStats {
  readonly segments: number
  readonly mountedSegments: number
  readonly mountedNodes: number
  readonly cachedSegments: number
  readonly cachedBytes: number
  readonly labelNodes: number
  readonly parsedSegments: number
  /** Elements in the strip root (everything this view put in the document). */
  readonly domNodes: number
}

/** A touch that has gone this far sideways, this long after it landed, without a native pan drags by itself. */
const TOUCH_DRAG_PX = 24
const TOUCH_DRAG_MS = 180
/** Wheel / trackpad browsing has no finger to lift: this long without a wheel event is the release (U95). */
export const WHEEL_RELEASE_MS = 250
/** Pointer distance from a strip edge where a drag scrolls the music (px). */
const EDGE_ZONE = 40
/** Fastest edge scroll while dragging the playhead or a loop handle (px per frame). */
const EDGE_SPEED = 18
/** Scroll jumps longer than this many viewports are applied without animation. */
const FAR_JUMP_VIEWPORTS = 1.5
/** A loop wrap (`wrapTo`) at most this many viewports long pans all the way; longer ones jump. */
const WRAP_PAN_VIEWPORTS = 2.5
/** A long wrap first lands this many viewports short of its target, then pans the rest. */
const WRAP_LEAD_VIEWPORTS = 1.5
/** The wrap pan's duration (strip.css `--pn-wrap-ms`); the wrap state ends a little after it. */
const WRAP_MS = 320
/** The wrap pan's easing (strip.css `.pn-wrap`). */
const WRAP_EASE = cubicBezier(0.22, 1, 0.36, 1)
/** Follow's glide to another bar (strip.css `.pn-bar-view`). */
const BAR_MS = 420
const BAR_EASE = cubicBezier(0.3, 0, 0.2, 1)
/** The spring that brings the music back to the cursor after browsing, per second (critically damped). */
const RETURN_RATE = 15
/** The cursor moved by more than this in a frame (px): a seek, taken into the return, not followed. */
const RETURN_SEEK_PX = 48
/** A seek's glide (strip.css `--pn-scroll-ms`). */
const SCROLL_MS = 180
/** Space kept above the top staff and below the bottom staff when fitting zoom (layout px). */
const STAFF_MARGIN = 28
/** Fade distance to the right of the fixed clef/key/meter, in layout px. */
const CONTEXT_FADE = 32
/** The review's lowest zoom by default (U97): 13 px correction labels stay about 8 px on screen. */
export const REVIEW_MIN_ZOOM = 0.6
/** Zooming out to the review, and back in when the next pass begins (ms). */
export const REVIEW_OUT_MS = 650
export const REVIEW_IN_MS = 420

interface Pointer {
  x: number
  y: number
}

export class StripView extends ScoreView {
  private readonly stage: HTMLDivElement
  private readonly swipe: SwipeScroller
  protected readonly timingCue: TimingCue
  private readonly countDots: CountInDots
  /** Keep time's spotlight: under the cursor, over the music. */
  private readonly countSpot: CountInSpot
  private readonly contextWidth: number
  private readonly path: CursorPath
  /** The cursor pill's fixed reach (U176). */
  private readonly reach: CursorReach
  private readonly stickyEl: HTMLDivElement
  private readonly stickyInner: HTMLDivElement
  private readonly stickyStaff: HTMLDivElement
  private readonly loopEl: HTMLDivElement
  /** The loop's handles, moving with the content but outside the stage: glass inside a masked layer
      has nothing to blur (U193). */
  private readonly controls: HTMLDivElement
  /** Ends the content's covers and boxes; the reminders come after it. */
  private readonly coversEnd: Comment
  /** Screen x where the stage's mask begins and ends to show the music, while something is pinned. */
  private pinFade: { from: number; to: number } | null = null
  protected readonly store: StripSegmentStore

  private cursorX: number
  /** The position last asked for (whole notes): its bar is Follow's view. */
  private cursorPos = 0
  /** The first cursor stop: the farthest back the browsed score can go (U96). */
  private readonly firstCursorX: number
  /** Last `smooth: false` position (follow detection) and where the current follow began. */
  private followPos: number | null = null
  /** `pn-follow` on the root while following a transport (no note fill transitions). */
  private following = false
  /**
   * Keep time's count-in (`setCountIn`): the run-up is drawn instead of the cursor's position.
   * `startX`: the first note's x; `after`: the position `setCursor` last asked for meanwhile.
   */
  private countIn: { startX: number; after: number; from: number; t0: number } | null = null
  /** The first bar the spotlight leaves lit (layout x), kept while the dimming lifts (`until`). */
  private spotBar: { x0: number; x1: number; until: number } | null = null
  /**
   * A loop wrap in progress (`wrapTo`): 'lead' places a long wrap short of its target without a
   * transition, 'pan' animates the content to the target under `pn-wrap`. `from` and `to` are the
   * translates the pan sweeps between (kept mounted).
   */
  private wrap: { phase: 'lead' | 'pan'; from: number; to: number } | null = null
  private wrapTimer: ReturnType<typeof setTimeout> | null = null
  /**
   * A glide drawn frame by frame (`glideTx`) from the translate `from`, starting at `t0`, toward
   * the live target (`tx`). `wrap`: a wrap's pan, which keeps its timing while the transport moves on.
   */
  private glide: { from: number; t0: number; dur: number; ease: Easing; wrap: boolean } | null = null
  /** The last glide left to a CSS transition: where it is on screen is estimated from it. */
  private cssGlide: { from: number; to: number; t0: number; dur: number; ease: Easing } | null = null
  /** The translate the last frame aimed at. */
  private glideTarget = NaN
  /** A seek's easing (strip.css `--pn-ease`, read once). */
  private readonly scrollEase: Easing
  /** Loop controls fading out (U14): hidden on `animationend`, or by this fallback timer. */
  private ctlLeaveTimer: ReturnType<typeof setTimeout> | null = null
  /** The zoom last asked for (option, `setZoom`, pinch, ctrl-wheel); resizes re-fit from it. */
  private requestedZoom: number
  private tx = 0
  private ty = 0
  private applied = {
    tx: NaN,
    ty: NaN,
    scale: NaN,
    cursorSx: NaN,
    barTop: NaN,
    barH: NaN,
    actionTop: NaN,
    cursorOpacity: 1,
  }
  private hostW = 0
  private hostH = 0
  private instant = true
  private browseTx = 0
  private browseEnabled = false
  /** The way back from browsing: how far the music still is from the cursor's frame (px), springing to 0. */
  private back: { x: number; v: number; t: number; target: number } | null = null

  private readonly ottavaBoxes = new Map<number, HTMLDivElement>()
  private readonly reminders = new Map<number, HTMLDivElement>()

  /**
   * Last applied loop band: range object, controls shown, zoom, band width and center (layout px;
   * the leaving band shrinks into the cursor from them).
   */
  private loopShown: { r: LoopRange | null; show: boolean; scale: number; width: number; mid: number } = {
    r: null,
    show: false,
    scale: NaN,
    width: 0,
    mid: 0,
  }
  /** Note onsets of the hands (exact) the playhead and loop edges snap to; null until set. */
  private snapSource: readonly Rational[] | null = null
  private cursorKnots: CursorKnots
  private stickyMask = ''
  private stickyShift = NaN
  private stickyTransform = ''
  private stickyContext = -1

  private readonly pointers = new Map<number, Pointer>()
  private gesture: {
    startX: number
    startY: number
    startTx: number
    t: number
    moved: boolean
    /** A finger or pen: its swipe is native (`swipe`), only its tap is handled here. */
    touch: boolean
  } | null = null
  private pinch: { dist: number; scale: number; speed: PinchSpeed } | null = null
  /**
   * What is drawn on top of the zoom, around screen x `stretchX` (1 at rest): a pinch past the
   * limits, and a released zoom while it coasts or bounces (`zoomMotion`). Display only: the zoom
   * is set (and reported) once the motion lands.
   */
  private stretch = 1
  private stretchX = 0
  private zoomMotion: (ZoomMotion & { t: number }) | null = null
  private zoomLanded = false
  private handleDrag: {
    pointerId: number
    which: 'start' | 'end'
    range: LoopRange
    knot: number
    lo: number
    hi: number
    rootLeft: number
    rootW: number
    clientX: number
  } | null = null
  /** Playhead drag (U23): starts on the cursor's grip, becomes a drag past the tap slop. */
  private cursorDrag: {
    pointerId: number
    startX: number
    startY: number
    rootLeft: number
    rootW: number
    clientX: number
    moved: boolean
    /** Begun while browsing: the cursor moves over the still music instead of the music under it. */
    free: boolean
    knot: number
    /** Where the cursor really is (restored on cancel or refusal; follows `setCursor` meanwhile). */
    restoreX: number
  } | null = null
  /** Content translate while a drag holds (and edge-scrolls) the music; null otherwise. */
  private dragTx: number | null = null
  private dragScrolled = false
  private edgeSpeed = 0
  private edgeFrame = 0
  /** A pointer drag browsed during the current touch: its last pointer up is the release (U95). */
  private browseDragged = false
  /** Pending wheel-idle release (`WHEEL_RELEASE_MS` after the last wheel browse); 0 when none. */
  private wheelRelease: ReturnType<typeof setTimeout> | 0 = 0

  /**
   * The review after a completed pass (`setReview`, U97): `reviewOn` is what the owner asked for;
   * `reviewP` blends the playing frame (0) into the review frame (1), animated by `reviewAnim`
   * (`t0` is taken at its first frame). `reviewManual` is a review frame the learner panned or
   * pinched; `reviewFrozen` holds the frame a zoom back in leaves from. `reviewInset` is the
   * screen height kept free at the bottom (the result card), `reviewTop` at the top (overlays).
   */
  private reviewOn = false
  private reviewP = 0
  private reviewAnim: { from: number; to: number; t0: number; dur: number } | null = null
  private reviewManual: { tx: number; scale: number } | null = null
  private reviewFrozen: { tx: number; ty: number; scale: number } | null = null
  private reviewInset = 0
  private reviewTop = 0
  /** The scale on screen (the zoom, or a blend toward the review's); `--pn-zoom` as last written. */
  private shown = 1
  private zoomProp = NaN

  constructor(host: HTMLElement, layout: PreparedLayout, opts: StripOptions = {}) {
    super(host, layout, opts, { root: 'pn-strip pn-instant', content: 'pn-content' })
    this.contextWidth = layout.contexts.reduce((width, ctx) => Math.max(width, ctx.width), 0)
    this.scale = this.clampZoom(opts.initialZoom ?? 1)
    this.requestedZoom = this.scale
    this.shown = this.scale
    this.path = new CursorPath(layout.occurrences)
    const staves = layout.staves
    const top = staves[0]?.top ?? 0
    const span = { top, bottom: staves[staves.length - 1]?.bottom ?? top }
    this.reach = cursorReach(span, layout.notes)
    this.cursorX = this.path.at(layout.occurrences[0]?.start ?? 0)
    this.firstCursorX = this.cursorX
    this.cursorKnots = buildCursorKnots(this.path, [])
    const doc = host.ownerDocument
    this.stage = div(doc, 'pn-stage')
    this.loopEl = div(doc, 'pn-loop')
    this.coversEnd = doc.createComment('')
    const band = bandReach(span, this.reach)
    this.loopEl.style.top = `${r2(band.top - layout.top)}px`
    this.loopEl.style.height = `${r2(band.bottom - band.top)}px`

    this.content.append(this.loopEl, this.reminderLayer, this.segLayer, this.corrLayer, this.coversEnd)
    this.controls = div(doc, 'pn-controls')
    this.controls.append(this.startHandle, this.endHandle)
    this.stickyEl = div(doc, 'pn-sticky')
    this.stickyEl.setAttribute('aria-hidden', 'true')
    this.stickyInner = div(doc, 'pn-sticky-inner')
    this.stickyStaff = div(doc, 'pn-sticky-staff')
    this.stickyEl.append(this.stickyStaff, this.stickyInner)
    this.root.classList.toggle('pn-pin-opening', layout.contextChanges[0]?.openingX !== undefined)
    this.stage.append(this.content)
    this.swipe = new SwipeScroller(doc, {
      width: () => this.hostW,
      tx: () => (Number.isNaN(this.applied.tx) ? this.tx : this.applied.tx),
      range: () => this.browseRange(),
      begin: () => this.swipeBegan(),
      move: () => this.schedule(),
      settle: (tx) => this.swipeSettled(tx),
    })
    // Under the stage: the music lets touches through to it, its loop controls do not. The cursor is
    // in screen space, outside the scrolled content; its pill spans the staves and every note
    // (applyCursorBar).
    this.root.append(this.swipe.el, this.stage, this.controls, this.stickyEl, this.cursorEl)
    this.countSpot = new CountInSpot(this.root, this.cursorEl)
    this.addReturnButton()
    this.cleanup.push(bindScoreLanguage(this.root, opts))
    this.timingCue = new TimingCue(host, this.root, this.cursorBar)
    this.countDots = new CountInDots(this.timingCue.layer)
    let ease = ''
    try {
      ease = getComputedStyle(this.root).getPropertyValue('--pn-ease')
    } catch {
      // No computed style (tests): the fallback below.
    }
    this.scrollEase = parseEasing(ease, [0.2, 0.8, 0.2, 1])

    this.store = new StripSegmentStore(
      layout,
      this.segLayer,
      {
        attached: (seg) => this.onAttached(seg),
        detaching: (seg) => this.onDetaching(seg),
      },
      opts.cacheSegments ?? 12,
    )

    this.bindEvents()
    this.measureHost()
    if (typeof ResizeObserver !== 'undefined') {
      this.resize = new ResizeObserver(() => {
        this.settleZoom()
        const width = this.hostW
        this.measureHost()
        if (this.hostW !== width && this.swipe.active) {
          this.swipe.stop()
          this.swipeSettled(this.tx)
        }
        this.instant = true
        this.schedule()
      })
      this.resize.observe(this.root)
    }
    this.root.style.setProperty('--pn-label-px', `${layout.params.labelFontPx}px`)
    // A cached layout skips preparation: fetch the label font now, before labels are shown.
    void loadLabelFont(doc, layout.params.labelFontPx)
    this.setZoomProperties()
    this.schedule()
  }

  // ---------------------------------------------------------------- public API

  /**
   * Moves the cursor to a performance position (whole notes). `smooth` animates the scroll
   * (default true). Calls with `smooth: false` that keep advancing by small steps (a transport
   * sampled every frame) are one continuous motion: x is smoothed so the score glides at a steady
   * speed instead of changing speed at every onset; any other call lands exactly on its onset.
   */
  setCursor(position: number, opts: { smooth?: boolean } = {}): void {
    const instant = opts.smooth === false
    const prev = this.followPos
    const follow = instant && prev !== null && position >= prev - 1e-9 && position - prev <= FOLLOW_MAX_STEP
    this.followPos = instant ? position : null
    if (this.cursorDrag?.moved) {
      // The gesture owns the displayed position; remember the real position for cancellation.
      this.cursorDrag.restoreX = this.path.at(position)
      return
    }
    // The run-up owns the cursor until the session ends the count-in.
    if (this.countIn) {
      this.countIn.after = position
      return
    }
    // While following playback, highlights switch at their onsets without the 120 ms fill fade:
    // many notes change per second, and each fade repaints the notation every frame (PF3).
    if (follow !== this.following) {
      this.following = follow
      this.root.classList.toggle('pn-follow', follow)
    }
    // The same smooth path serves playback and seeks. It is exact at every onset, so entering
    // continuous following needs no blend with a linear path (which would retain speed jumps).
    const x = this.path.smoothAt(position)
    this.cursorPos = position
    if (x === this.cursorX) return
    // A seek elsewhere ends a wrap; a transport moving on from the wrap's target keeps it going.
    if (this.wrap && !follow) this.endWrap()
    this.cursorX = x
    if (instant) this.instant = true
    this.schedule()
  }

  /**
   * The transport returned to the start of a loop or piece (`position`, whole notes): the music
   * pans back quickly (320 ms ease-out, `pn-wrap`) to put that position under the fixed cursor. A wrap
   * longer than 2.5 viewports does not sweep every bar: the content lands 1.5 viewports short of
   * the target (on the side it came from, no transition), then pans the rest on the next frame.
   * Later `setCursor(position, { smooth: false })` calls at the same position are no-ops, and a
   * transport moving on from there keeps the pan going; any other seek ends it.
   */
  wrapTo(position: number): void {
    this.followPos = position
    if (this.cursorDrag?.moved) {
      this.cursorDrag.restoreX = this.path.at(position)
      return
    }
    this.endWrap()
    this.back = null
    this.cursorPos = position
    this.cursorX = this.path.smoothAt(position)
    if (this.reviewOn || this.reviewP > 0) {
      // Reviewing: the music stays put and the cursor glides back to the loop start over it.
      this.schedule()
      return
    }
    const to = this.cursorTranslate()
    const from = this.applied.tx
    const dist = to - from
    if (this.browsing || this.dragTx !== null || this.reducedMotion || Number.isNaN(from) || !(this.hostW > 0)) {
      this.instant = true
    } else if (dist !== 0) {
      const near = Math.abs(dist) <= this.hostW * WRAP_PAN_VIEWPORTS
      const lead = near ? from : to - Math.sign(dist) * this.hostW * WRAP_LEAD_VIEWPORTS
      this.wrap = { phase: near ? 'pan' : 'lead', from: lead, to }
    }
    this.schedule()
  }

  protected buildMemory(): MemoryCover {
    const L = this.layout
    const m = new MemoryCover(
      this.root.ownerDocument,
      L,
      [
        {
          occStart: 0,
          occEnd: L.occurrences.length,
          y0: L.top,
          height: L.height,
          staves: L.staves,
          x0: 0,
          x1: L.width,
          numbered: () => true,
        },
      ],
      () => 0,
      { opening: L.contextChanges[0]?.glyphEnd ?? -Infinity, reducedMotion: this.reducedMotion },
    )
    this.content.insertBefore(m.el, this.coversEnd)
    return m
  }

  protected raiseLoop(raised: boolean): void {
    this.content.insertBefore(this.loopEl, raised ? this.coversEnd : this.content.firstChild)
  }

  setTimingCue(direction: TimingDirection | null, enabled = direction !== null): void {
    if (this.timingCue.set(direction, enabled)) this.schedule()
  }

  /**
   * Keep time's count-in, once per frame while it lasts (`shared/countIn.ts`): the cursor runs up
   * to the first note along the line at the music's pace, so the music scrolls into the downbeat
   * already moving; everything but the first bar dims under it; the dots count the clicks left.
   * null ends it: the cursor is back at the position last asked for and the dimming lifts.
   */
  setCountIn(c: CountInShown | null): void {
    const dots = this.countDots.set(c)
    const cur = this.countIn
    if (!c) {
      if (cur) {
        this.countIn = null
        this.root.classList.remove('pn-counting')
        this.cursorX = this.path.smoothAt(cur.after)
        this.followPos = cur.after
        this.instant = true
      }
      if (this.countSpot.set(false) && this.spotBar) this.spotBar.until = performance.now() + SPOT_FADE_MS
      if (cur || dots) this.schedule()
      return
    }
    // Before the first bar the run-up goes on over the empty paper: the music scrolls in.
    const runX = runUp(this.path, c, -Infinity)
    const now = performance.now()
    const from = cur ? cur.from : this.reducedMotion ? NaN : this.cursorX
    const t0 = cur ? cur.t0 : now
    this.countIn = { startX: this.path.smoothAt(c.start), after: cur?.after ?? c.start, from, t0 }
    if (!cur) {
      // The loop's handles step aside: nothing covers the cursor or the first bar.
      this.root.classList.add('pn-counting')
      const occs = this.layout.occurrences
      const end = this.loop ? passagePositions(occs, this.loop).end : null
      this.spotBar = { ...firstBarX(occs, c.start, end), until: Infinity }
      this.countSpot.set(true)
    }
    const x = enterRunUp(from, runX, now - t0)
    // The next transport sample continues this motion (`setCursor` follows from here).
    this.followPos = c.start - c.span * (1 - Math.min(1, Math.max(0, c.progress)))
    if (!this.following) {
      this.following = true
      this.root.classList.add('pn-follow')
    }
    if (x !== this.cursorX) {
      this.cursorX = x
      // A wrap's pan carries on to the moving target.
      if (!this.wrap) this.instant = true
    }
    this.schedule()
  }

  /**
   * Note onsets (exact, ascending) of the current hands — all onsets in Listen — that the dragged
   * playhead and the loop edges snap to (U19, U21). Built once per call (O(bars + onsets)); the
   * same array again is a no-op.
   */
  setSnapPositions(onsets: readonly Rational[]): void {
    if (onsets === this.snapSource) return
    this.snapSource = onsets
    this.cursorKnots = buildCursorKnots(this.path, onsets)
    this.loopKnots = buildLoopKnots(this.layout.occurrences, onsets)
    if (this.cursorDrag?.moved) this.cancelCursorDrag()
  }

  /** Locks the handles and clear button (e.g. during a scored attempt). */
  setLoopEditable(editable: boolean): void {
    this.loopEditable = editable
    this.root.classList.toggle('pn-loop-locked', !editable)
    // A drag ended by the lock is over too: a browse it started is released (U95).
    if (!editable && this.endHandleDrag()) this.opts.onBrowseRelease?.()
    this.schedule()
  }

  /** Allows drag/wheel inspection (spec: while paused). Disabling returns to the cursor. */
  setBrowseEnabled(enabled: boolean): void {
    this.browseEnabled = enabled
    this.root.classList.toggle('pn-browse-enabled', enabled)
    if (!enabled && this.browsing) this.returnToCurrent()
  }

  /** Notation scale (CSS transform, R2), anchored so the current event stays put. */
  setZoom(scale: number): void {
    this.settleZoom()
    this.userZoom(scale)
  }

  /**
   * The review after a completed Repeat pass (U97): on, the strip zooms out (eased, `REVIEW_OUT_MS`)
   * to the largest zoom, at most the playing one, at which the whole loop fits beside the fixed
   * signatures and above `setReviewInset`, never below `reviewMinZoom` (then from the loop start),
   * and holds the music still while the cursor moves over it. Off, it zooms back in
   * (`REVIEW_IN_MS`) to the playing frame: the same zoom, the cursor note under the fixed line.
   * `returnBy` caps the zoom-in duration at the time left before the Keep time downbeat.
   * Reduced motion, or a strip not yet shown, switches at once. While on, a drag pans and a pinch
   * or ctrl-wheel zooms the review itself (never saved, nothing browsed), the loop controls hide
   * and the playhead cannot be dragged. Never re-engraves: the transform and the cursor's x only.
   */
  setReview(on: boolean, returnBy?: number): void {
    if (on === this.reviewOn) return
    this.endSwipe()
    this.settleZoom()
    if (!on) this.reviewFrozen = this.reviewTarget()
    this.reviewOn = on
    if (on) {
      this.reviewManual = null
      this.reviewFrozen = null
      this.endWrap()
      if (this.cursorDrag) this.cancelCursorDrag()
      if (this.browsing) this.returnToCurrent()
    }
    this.root.classList.toggle('pn-review', on)
    const to = on ? 1 : 0
    if (this.reducedMotion || !(this.hostW > 0) || Number.isNaN(this.applied.tx) || this.reviewP === to) {
      this.reviewP = to
      this.reviewAnim = null
      if (!on) this.reviewFrozen = null
    } else {
      const timed = !on && returnBy !== undefined
      const t0 = timed ? performance.now() : NaN
      const dur = on ? REVIEW_OUT_MS : REVIEW_IN_MS
      this.reviewAnim = { from: this.reviewP, to, t0, dur: timed ? Math.max(0, Math.min(dur, returnBy - t0)) : dur }
    }
    this.instant = true
    this.schedule()
  }

  /**
   * Screen px at the bottom (the result card over it) and at the top (the Repeat panel and banners
   * floating over the score) of the strip that the review keeps free (U97).
   */
  setReviewInset(bottom: number, top = 0): void {
    const b = Math.max(0, Math.round(bottom))
    const t = Math.max(0, Math.round(top))
    if (b === this.reviewInset && t === this.reviewTop) return
    this.reviewInset = b
    this.reviewTop = t
    if (this.reviewOn || this.reviewP > 0) {
      this.instant = true
      this.schedule()
    }
  }

  /** Whether the review is on (`setReview`), animating or not. */
  isReviewing(): boolean {
    return this.reviewOn
  }

  returnToCurrent(): void {
    if (!this.browsing) return
    this.endSwipe()
    this.browsing = false
    this.root.classList.remove('pn-browsing')
    this.springBack()
    this.opts.onBrowse?.(false)
    this.schedule()
  }

  override browsedBar(): number | null {
    if (!this.barView || !this.browsing) return null
    const tx = this.clampTx(this.browseTx)
    const off = this.layout.occurrences.map((o) => Math.abs(this.barRest(o, o.x0) - tx))
    return off.length ? off.indexOf(Math.min(...off)) : null
  }

  /** Measure index under a client x coordinate. */
  occAt(clientX: number): number {
    const rect = this.root.getBoundingClientRect()
    return occAtX(this.layout.occurrences, (clientX - rect.left - this.tx) / this.shown)
  }

  /** Runs any pending frame work now (tests and measurements). */
  flushNow(): void {
    if (this.frame) cancelAnimationFrame(this.frame)
    this.frame = 0
    this.flush()
    // Commit styles while the no-transition class is set, so a later frame removing it cannot
    // animate this synchronous jump.
    if (this.root.classList.contains('pn-instant')) void getComputedStyle(this.content).transform
  }

  // ---------------------------------------------------------------- respacing (R3 revised)

  /**
   * Before this view gives way to `next` (the same score engraved with other spacing): where it
   * draws the music and, when its engraving is the wider one, its notation. Null while browsing,
   * dragging or wrapping, with reduced motion or before the strip has a size: the next view then
   * simply appears.
   */
  respaceSnapshot(next: PreparedLayout): RespaceSnapshot | null {
    if (this.destroyed || this.browsing || this.dragTx !== null || this.cursorDrag || this.wrap) return null
    // Memorize: the gliding copies of the notes would show what the cover hides.
    if (this.reviewOn || this.reviewP > 0 || this.back || this.memory?.on) return null
    if (this.reducedMotion || !(this.hostW > 0) || !(this.hostH > 0)) return null
    this.respace?.cancel()
    return {
      layout: this.layout,
      frame: this.screenFrame(),
      pieces: wider(this.layout, next) === 'prev' ? collectPieces(this.store.mounted.values()) : null,
    }
  }

  /**
   * Glides the notes from where `prev` drew them to their places here; the cursor line is fixed,
   * so the cursor note stays put and everything else moves from there. Labels fade in after.
   */
  respaceFrom(prev: RespaceSnapshot | null): void {
    if (!prev || this.destroyed || this.reducedMotion || !(this.hostW > 0) || this.memory?.on) return
    this.flushNow()
    // Everything the glide may show is cut now: mount the strip ± one viewport at once.
    const view = visibleRange(this.tx, this.scale, this.hostW)
    const over = this.hostW / this.scale
    const wanted = this.store.wanted(view.x0 - over, view.x1 + over, this.cursorX)
    this.store.sync(wanted, new Set(wanted), 0)
    this.applyNotes()
    this.root.classList.add('pn-respacing')
    const prevSegments = new Map<number, number>()
    for (const s of prev.layout.segments) for (let o = s.occStart; o < s.occEnd; o++) prevSegments.set(o, s.index)
    this.respace = startRespace({
      prev,
      next: { layout: this.layout, frame: this.screenFrame() },
      nextPieces: () => collectPieces(this.store.mounted.values()),
      segmentOf: { prev: (occ) => prevSegments.get(occ) ?? -1, next: (occ) => this.store.segmentOfOcc(occ) },
      parent: this.stage,
      width: this.hostW,
      height: this.hostH,
      easing: standardEasing(this.root),
      onDone: () => {
        this.respace = null
        if (!this.destroyed) this.root.classList.remove('pn-respacing')
      },
    })
    if (!this.respace) this.root.classList.remove('pn-respacing')
  }

  /** Layout px → root px as last applied. */
  private screenFrame(): ScreenFrame {
    const s = this.applied.scale
    return { scale: s, dx: this.applied.tx, dy: this.applied.ty - this.layout.top * s }
  }

  override destroy(): void {
    super.destroy()
    if (this.edgeFrame) cancelAnimationFrame(this.edgeFrame)
    if (this.ctlLeaveTimer) clearTimeout(this.ctlLeaveTimer)
    if (this.wrapTimer) clearTimeout(this.wrapTimer)
    if (this.wheelRelease) clearTimeout(this.wheelRelease)
    this.swipe.destroy()
  }

  // ---------------------------------------------------------------- state helpers

  /** Zoom limits keep both staves visible and fixed signatures clear of the stationary cursor. */
  private clampZoom(s: number): number {
    const L = this.layout
    const span = (L.staves[L.staves.length - 1]?.bottom ?? 0) - (L.staves[0]?.top ?? 0) + 2 * STAFF_MARGIN
    const verticalFit = this.hostH > 0 && span > 0 ? this.hostH / span : Infinity
    const contextFit =
      this.hostW > 0 && this.contextWidth > 0
        ? Math.max(1, this.hostW * (this.opts.cursorAnchor ?? 1 / 3) - 12) / (this.contextWidth + CONTEXT_FADE)
        : Infinity
    const fit = Math.min(verticalFit, contextFit)
    const min = this.opts.minZoom ?? 0.5
    return Math.max(Math.min(min, fit), Math.min(this.opts.maxZoom ?? 2.5, fit, Math.max(min, s)))
  }

  /** Clamps a content y (layout px from `top`) into the visible strip with a screen margin. */
  private clampVisibleY(y: number, h: number): number {
    const margin = 6 / this.shown
    const top = -this.ty / this.shown + margin
    const bottom = (this.hostH - this.ty) / this.shown - margin - h / this.shown
    return bottom < top ? y : Math.min(bottom, Math.max(top, y))
  }

  private applyZoom(scale: number, notify: boolean): void {
    if (scale === this.scale) return
    if (this.browsing) {
      const center = (this.hostW / 2 - this.browseTx) / this.scale
      this.browseTx = this.clampTx(zoomAround(this.browseTx, this.scale, scale, center), scale)
      this.swipe.rebase(this.browseTx)
    }
    this.scale = scale
    this.instant = true
    // Mid-review the review's own scale is on screen: written when the review lets go.
    if (!this.reviewOn && this.reviewP === 0) this.setZoomProperties()
    if (notify) this.opts.onZoomChange?.(scale)
    this.schedule()
  }

  /** A zoom the user (or the owner) asked for: remembered, applied fitted, reported. */
  private userZoom(scale: number): void {
    const z = this.clampZoom(scale)
    this.requestedZoom = z
    this.applyZoom(z, true)
  }

  /** Where the zoom, or the review's, may rest. */
  private zoomLimits(): { min: number; max: number } {
    if (!this.reviewOn) return { min: this.clampZoom(-Infinity), max: this.clampZoom(Infinity) }
    const span = this.staffSpan()
    const h = Math.max(1, this.hostH - this.reviewInset - this.reviewTop)
    const max = Math.min(this.opts.maxZoom ?? 2.5, span > 0 ? h / span : Infinity)
    return { min: Math.min(this.opts.minZoom ?? 0.5, max), max }
  }

  /** The zoom a pinch works on: the score's, or the review's. */
  private zoomBase(): number {
    return (this.reviewOn ? this.reviewBase()?.scale : undefined) ?? this.scale
  }

  /** A pinch asks for `raw`: past the limits the score stretches and the zoom stays. */
  private pinchTo(raw: number, x: number): void {
    const zoom = this.reviewOn ? this.zoomReview(raw, x) : this.clampZoom(raw)
    if (!this.reviewOn) this.userZoom(raw)
    if (zoom === null || this.reducedMotion) return
    // What stays put: the cursor's note, what a browsed view is centered on, the fingers in the review.
    this.stretchX = this.reviewOn ? x : this.browsing ? this.hostW / 2 : this.hostW * (this.opts.cursorAnchor ?? 1 / 3)
    this.stretch = stretchFor(raw, zoom)
    this.instant = true
    this.schedule()
  }

  /** The fingers lifted: the zoom coasts on at their speed, or bounces back from past a limit. */
  private releaseZoom(speed: number): void {
    const v = this.reducedMotion ? 0 : speed * stretchSlope(this.stretch)
    if (v === 0 && this.stretch === 1) return
    this.zoomMotion = { u: Math.log(this.zoomBase() * this.stretch), v, t: performance.now() }
    this.schedule()
  }

  /** One frame of a released zoom. Landed, it is the zoom (reported by `flush` at its end). */
  private stepZoomMotion(now: number): void {
    const m = this.zoomMotion
    if (!m) return
    const { min, max } = this.zoomLimits()
    const moving = stepZoom(m, Math.log(min), Math.log(max), now - m.t)
    m.t = now
    if (moving) this.stretch = Math.exp(m.u) / this.zoomBase()
    else this.settleZoom()
  }

  private zoomWithinLimits(): boolean {
    const { min, max } = this.zoomLimits()
    const drawn = this.zoomBase() * this.stretch
    return drawn >= min && drawn <= max
  }

  /** Ends a released zoom where it is drawn, or at the limit it is past. */
  private settleZoom(): void {
    const m = this.zoomMotion
    this.zoomMotion = null
    if (m) {
      const { min, max } = this.zoomLimits()
      const zoom = Math.max(min, Math.min(max, Math.exp(m.u)))
      if (this.reviewOn) this.zoomReview(zoom, this.stretchX)
      else if (zoom !== this.scale) {
        this.requestedZoom = zoom
        this.applyZoom(zoom, false)
        this.zoomLanded = true
      }
    }
    if (this.stretch === 1) return
    this.stretch = 1
    this.instant = true
    this.schedule()
  }

  /** The zoom as CSS while it is only drawn: on the few elements that read it, never the whole strip. */
  private drawnZoomProperties(scale: number | null): void {
    const put = (el: HTMLElement, name: string, value: number) => {
      if (scale === null) el.style.removeProperty(name)
      else el.style.setProperty(name, String(value))
    }
    put(this.cursorEl, '--pn-zoom', scale ?? 1)
    for (const el of [this.startHandle, this.endHandle]) put(el, '--pn-inv-zoom', 1 / (scale ?? 1))
  }

  /** The zoom for CSS: the cursor's width and the counter-scale of the loop controls. */
  private setZoomProperties(scale = this.scale): void {
    this.zoomProp = scale
    this.root.style.setProperty('--pn-inv-zoom', String(1 / scale))
    this.root.style.setProperty('--pn-zoom', String(scale))
  }

  /**
   * Re-fits the effective zoom from the requested one: a strip too short for it shows less zoom
   * without reporting it (the saved preference stays), and it comes back when there is room.
   */
  private measureHost(): void {
    const r = this.root.getBoundingClientRect()
    this.hostW = r.width || this.root.clientWidth || 0
    this.hostH = r.height || this.root.clientHeight || 0
    const fitted = this.clampZoom(this.requestedZoom)
    if (fitted !== this.scale) this.applyZoom(fitted, false)
  }

  /** Browse bounds: the first cursor stop to the content's right edge under the cursor line. */
  private clampTx(tx: number, scale = this.scale): number {
    const first = this.layout.occurrences[0]
    const last = this.layout.occurrences.at(-1)
    if (this.barView && first && last) {
      return Math.min(this.barRest(first, first.x0, scale), Math.max(this.barRest(last, last.x1, scale), tx))
    }
    return clampTranslate(tx, this.firstCursorX, this.layout.width, this.hostW, scale, this.opts.cursorAnchor)
  }

  /** The music springs back to the cursor's frame from where it is drawn. */
  private springBack(): void {
    this.instant = false
    if (this.reducedMotion || Number.isNaN(this.applied.tx) || !(this.hostW > 0)) this.instant = true
    else this.back = { x: 0, v: 0, t: NaN, target: 0 }
  }

  /** How far from the cursor's frame (`target`) the returning music is drawn at `now`; 0 once there. */
  private stepBack(now: number, target: number): number {
    const b = this.back
    if (!b) return 0
    if (Number.isNaN(b.t)) {
      // From very far only the last part is shown, as a long wrap does.
      const x = this.applied.tx - target
      b.x = Math.abs(x) > this.hostW * WRAP_PAN_VIEWPORTS ? Math.sign(x) * this.hostW * WRAP_LEAD_VIEWPORTS : x
    } else {
      // The music's own motion is carried along; a seek meanwhile is sprung to from what is drawn.
      const jump = target - b.target
      if (Math.abs(jump) > RETURN_SEEK_PX) b.x -= jump
      const dt = Math.min(50, Math.max(0, now - b.t)) / 1000
      const e = Math.exp(-RETURN_RATE * dt)
      const c = (b.v + RETURN_RATE * b.x) * dt
      b.x = (b.x + c) * e
      b.v = (b.v - RETURN_RATE * c) * e
    }
    b.t = now
    b.target = target
    if (Math.abs(b.x) < 0.5) this.back = null
    return this.back ? b.x : 0
  }

  /** Where a swipe may rest: the browse bounds, or the review's. */
  private browseRange(): { min: number; max: number } {
    const base = this.reviewOn ? this.reviewBase() : null
    const clamp = (tx: number) => (base ? this.clampReview(tx, base.scale) : this.clampTx(tx))
    return { min: clamp(-Infinity), max: clamp(Infinity) }
  }

  private clampReview(tx: number, scale: number): number {
    return clampReviewTranslate(tx, this.firstCursorX, this.layout.width, this.hostW, scale)
  }

  private swipeBegan(): boolean {
    if (this.reviewOn) return this.reviewBase() !== null
    if (!this.browseEnabled || this.dragTx !== null || this.cursorDrag) return false
    if (!this.browsing) {
      this.browsing = true
      this.browseTx = this.tx
      this.root.classList.add('pn-browsing')
      this.opts.onBrowse?.(true)
    }
    return true
  }

  /** Ends a swipe before its time. Its browse gesture is over too: the release still follows (U95). */
  private endSwipe(): void {
    const browse = this.swipe.active && this.browsing && !this.reviewOn
    this.swipe.stop()
    if (!browse) return
    // After the caller, which may be a Start or a seek that the hold no longer waits for.
    setTimeout(() => {
      if (!this.destroyed) this.opts.onBrowseRelease?.()
    })
  }

  /** The swipe's momentum and bounce are over: the browse gesture's release (U95). */
  private swipeSettled(tx: number): void {
    if (this.destroyed) return
    if (this.reviewOn) {
      this.panReview(tx)
      return
    }
    if (!this.browsing) return
    this.browseTx = this.clampTx(tx)
    this.schedule()
    this.browseReleased()
  }

  private browseReleased(): void {
    if (this.destroyed) return
    this.opts.onBrowseRelease?.()
    // Back where the cursor rests (a bounce at the start): nothing is browsed.
    if (this.browsing && Math.abs(this.clampTx(this.browseTx) - this.cursorTranslate()) < 1) this.returnToCurrent()
  }

  /** Where the music rests in the bar view with the note at `x` of this bar played (U197). */
  private barRest({ x0, x1 }: { readonly x0: number; readonly x1: number }, x: number, scale = this.scale): number {
    return barTranslate({ x0, x1, x, pinned: this.contextWidth * scale, viewportWidth: this.hostW, scale })
  }

  /** Translate placing `cursorX` under the fixed cursor (U28), or its bar in the middle (U197). */
  private cursorTranslate(): number {
    const bar = this.barView
      ? this.layout.occurrences[occAtPosition(this.layout.occurrences, this.cursorPos)]
      : undefined
    if (bar) return this.barRest(bar, this.cursorX)
    return scrollTranslate({
      cursorX: this.cursorX,
      contentWidth: this.layout.width,
      viewportWidth: this.hostW,
      scale: this.scale,
      anchor: this.opts.cursorAnchor ?? 1 / 3,
    })
  }

  /** The loop's extent in layout px (whole-bar edges on barlines, note-level edges per `loopEdgeX`). */
  private loopExtent(r: LoopRange): { x0: number; x1: number } {
    const occs = this.layout.occurrences
    const pos = passagePositions(occs, r)
    return {
      x0: r.start ? loopEdgeX(occs, pos.start) : occs[r.fromOcc]!.x0,
      x1: r.end ? loopEdgeX(occs, pos.end) : occs[r.toOcc]!.x1,
    }
  }

  /** Staves plus their fit margins, layout px. */
  private staffSpan(): number {
    const L = this.layout
    return (L.staves[L.staves.length - 1]?.bottom ?? 0) - (L.staves[0]?.top ?? 0) + 2 * STAFF_MARGIN
  }

  /** The review frame (U97): the one a zoom back in leaves from, the learner's, or the fitted one. */
  private reviewTarget(): { tx: number; ty: number; scale: number } | null {
    if (!this.reviewOn && this.reviewFrozen) return this.reviewFrozen
    const base = this.reviewBase()
    if (!base) return null
    const h = Math.max(1, this.hostH - this.reviewInset - this.reviewTop)
    return { ...base, ty: this.reviewTop + verticalTranslate(this.layout, h, base.scale) }
  }

  /** The review's horizontal frame: panned or pinched by the learner, else fitted to the loop. */
  private reviewBase(): { tx: number; scale: number } | null {
    if (this.reviewManual) return this.reviewManual
    if (!this.loop || !(this.hostW > 0)) return null
    const { x0, x1 } = this.loopExtent(this.loop)
    const min = this.opts.minZoom ?? 0.5
    const f = reviewFrame({
      x0,
      x1,
      viewportWidth: this.hostW,
      viewportHeight: Math.max(1, this.hostH - this.reviewInset - this.reviewTop),
      staffSpan: this.staffSpan(),
      leftReserve: this.contextWidth > 0 ? this.contextWidth + CONTEXT_FADE : 0,
      playScale: this.scale,
      minScale: Math.max(min, this.opts.reviewMinZoom ?? REVIEW_MIN_ZOOM),
    })
    return { tx: f.tx, scale: f.scale }
  }

  /** Advances the review's blend to `now`; true while it is still animating. */
  private stepReview(now: number): boolean {
    const a = this.reviewAnim
    if (!a) return false
    if (Number.isNaN(a.t0)) a.t0 = now
    const k = a.dur > 0 ? (now - a.t0) / a.dur : 1
    this.reviewP = a.from + (a.to - a.from) * reviewEase(k)
    if (k < 1) return true
    this.reviewP = a.to
    this.reviewAnim = null
    if (a.to === 0) this.reviewFrozen = null
    return false
  }

  /** A gesture takes over: a running zoom (out or in) lands at once. */
  private settleReview(): void {
    const a = this.reviewAnim
    if (!a) return
    this.reviewAnim = null
    this.reviewP = a.to
    if (a.to === 0) this.reviewFrozen = null
    this.instant = true
    this.schedule()
  }

  /** The learner pans the review (drag, wheel): the fitted frame becomes theirs. */
  private panReview(tx: number): void {
    const base = this.reviewBase()
    if (!base) return
    this.reviewManual = { scale: base.scale, tx: this.clampReview(tx, base.scale) }
    this.instant = true
    this.schedule()
  }

  /** The learner zooms the review (pinch, ctrl-wheel) around screen x `at`: never saved. The zoom in its limits. */
  private zoomReview(scale: number, at: number): number | null {
    const base = this.reviewBase()
    if (!base) return null
    const { min, max } = this.zoomLimits()
    const s = Math.max(min, Math.min(max, scale))
    const tx = zoomAround(base.tx, base.scale, s, (at - base.tx) / base.scale)
    this.reviewManual = { scale: s, tx: this.clampReview(tx, s) }
    this.instant = true
    this.schedule()
    return s
  }

  /** Ends a wrap (a pan still running then finishes under the normal transition). */
  private endWrap(): void {
    if (this.wrapTimer) clearTimeout(this.wrapTimer)
    this.wrapTimer = null
    if (!this.wrap) return
    this.wrap = null
    this.root.classList.remove('pn-wrap')
  }

  // ---------------------------------------------------------------- frame

  protected flush(): void {
    if (this.destroyed) return
    const L = this.layout
    const prevTx = this.applied.tx
    const prevScale = this.applied.scale
    const now = performance.now()
    const wasStretched = this.stretch !== 1
    this.stepZoomMotion(now)
    const stretched = this.stretch !== 1
    let coasting = false
    if (this.swipe.active) {
      // Drawn where the native scroller is, past the ends too (its bounce).
      const { tx, done } = this.swipe.step()
      const base = this.reviewOn ? this.reviewBase() : null
      if (base) this.reviewManual = { scale: base.scale, tx }
      else this.browseTx = tx
      this.instant = true
      coasting = !done
    }
    // Browsing or a drag takes over the translate: a wrap in progress ends.
    if (this.wrap && (this.browsing || this.dragTx !== null)) this.endWrap()
    const wrap = this.wrap
    if (this.browsing || this.dragTx !== null) this.back = null
    const returning = this.back !== null
    // The music is held elsewhere: the cursor keeps its place in it (U151).
    const away = returning || this.browsing || (this.dragTx !== null && (!this.cursorDrag || this.cursorDrag.free))
    this.tx =
      this.dragTx !== null && (!this.cursorDrag || this.cursorDrag.free)
        ? this.clampTx(this.dragTx)
        : this.browsing && !this.cursorDrag?.moved
          ? this.swipe.active
            ? this.browseTx
            : this.clampTx(this.browseTx)
          : wrap?.phase === 'lead'
            ? wrap.from
            : this.cursorTranslate()
    if (returning) this.tx += this.stepBack(now, this.tx)
    this.ty = verticalTranslate(L, this.hostH, this.scale)
    // The review (U97) blends the playing frame into the review frame: the cursor's screen x moves
    // from the fixed anchor to the cursor note's place in the review, the music follows from there.
    const animating = this.stepReview(now)
    const anchorX = this.hostW * (this.opts.cursorAnchor ?? 1 / 3)
    let scale = this.scale
    let cursorSx = anchorX
    let reviewView: { x0: number; x1: number } | null = null
    const review = this.reviewP > 0 && this.dragTx === null && !this.browsing ? this.reviewTarget() : null
    if (review) {
      const p = this.reviewP
      scale = this.scale + (review.scale - this.scale) * p
      cursorSx = anchorX + (review.tx + this.cursorX * review.scale - anchorX) * p
      this.tx = cursorSx - this.cursorX * scale
      this.ty += (review.ty - this.ty) * p
      // Both ends of a zoom are mounted before it moves: no segment is parsed mid-flight.
      if (animating) {
        const a = visibleRange(review.tx, review.scale, this.hostW)
        const b = visibleRange(this.cursorTranslate(), this.scale, this.hostW)
        reviewView = { x0: Math.min(a.x0, b.x0), x1: Math.max(a.x1, b.x1) }
      }
    }
    // A zoom past its limits, or one that coasts: the same frame, scaled about what stays put.
    if (stretched) {
      const k = this.stretch
      this.tx = this.stretchX - (this.stretchX - this.tx) * k
      if (this.browsing && !review && !this.swipe.active) this.tx = this.clampTx(this.tx, scale * k)
      if (review) cursorSx = this.stretchX - (this.stretchX - cursorSx) * k
      scale *= k
      const top = review ? this.reviewTop : 0
      const bottom = review ? this.reviewInset : 0
      this.ty = top + verticalTranslate(L, Math.max(1, this.hostH - top - bottom), scale)
    }
    if (away && !review) cursorSx = this.tx + this.cursorX * scale
    this.shown = scale
    // A far jump (seek) is not animated: it would sweep past everything in between and need it all
    // mounted. A wrap (`wrapTo`) has its own rules: an instant lead, then a quick pan. A review
    // zoom is driven frame by frame here, so it never runs under a CSS transition.
    const far = !review && !Number.isNaN(prevTx) && Math.abs(this.tx - prevTx) > this.hostW * FAR_JUMP_VIEWPORTS
    const instant = wrap
      ? wrap.phase === 'lead'
      : this.instant || far || animating || stretched || wasStretched || returning
    this.instant = false
    if (wrap?.phase === 'pan' && !this.wrapTimer) {
      this.root.classList.add('pn-wrap')
      this.wrapTimer = setTimeout(() => this.endWrap(), WRAP_MS + 80)
    }
    // The translate drawn this frame: the target, or a step of a glide driven here.
    const tx = this.glideTx(instant || review !== null, wrap?.phase === 'pan', now)
    const glide = this.glide
    this.root.classList.toggle('pn-instant', instant || glide !== null)

    const moved = tx !== prevTx || scale !== prevScale || this.ty !== this.applied.ty
    if (moved) {
      const transform = `translate3d(${r2(tx)}px, ${r2(this.ty)}px, 0) scale(${scale})`
      this.content.style.transform = transform
      this.controls.style.transform = transform
      if (this.ty !== this.applied.ty || scale !== prevScale) {
        this.stickyStaff.style.setProperty(
          '--pn-staff-transform',
          `translate3d(0, ${r2(this.ty)}px, 0) scale(${scale})`,
        )
      }
      this.applied.tx = tx
      this.applied.ty = this.ty
      this.applied.scale = scale
      this.swipe.moved()
    }
    // The cursor's width and the loop controls' counter-scale follow once a review zoom has landed
    // (a custom property restyles every mounted node: never per frame).
    if (stretched) this.drawnZoomProperties(scale)
    else {
      if (wasStretched) this.drawnZoomProperties(null)
      if (!animating && scale !== this.zoomProp) this.setZoomProperties(scale)
    }
    this.respace?.follow(this.screenFrame())

    // Mount for both the old and the new view so a smooth scroll never reveals a gap; during a
    // wrap, for the whole range its pan sweeps (already while the lead lands).
    const view = visibleRange(tx, scale, this.hostW)
    const old = glide
      ? visibleRange(glide.from, scale, this.hostW)
      : Number.isNaN(prevTx) || instant
        ? view
        : visibleRange(prevTx, Number.isNaN(prevScale) ? scale : prevScale, this.hostW)
    let vx0 = Math.min(view.x0, old.x0)
    let vx1 = Math.max(view.x1, old.x1)
    if (glide) {
      const end = visibleRange(this.tx, scale, this.hostW)
      vx0 = Math.min(vx0, end.x0)
      vx1 = Math.max(vx1, end.x1)
    }
    if (reviewView) {
      vx0 = Math.min(vx0, reviewView.x0)
      vx1 = Math.max(vx1, reviewView.x1)
    }
    if (wrap) {
      const a = visibleRange(wrap.from, this.scale, this.hostW)
      const b = visibleRange(wrap.to, this.scale, this.hostW)
      vx0 = Math.min(vx0, a.x0, b.x0)
      vx1 = Math.max(vx1, a.x1, b.x1)
    }
    const over = (this.opts.overscan ?? 1) * (this.hostW / scale)
    const required = new Set(this.store.wanted(vx0, vx1, this.cursorX))
    const wanted = this.store.wanted(vx0 - over, vx1 + over, (view.x0 + view.x1) / 2)
    const done = this.store.sync(wanted, required, this.opts.mountBudget ?? 1)

    this.applyNotes()
    this.applyLabels()
    if (this.memory?.dirty) this.memory.flush()

    // Screen x of the cursor: constant (no style write) while the music scrolls beneath it; in the
    // review the cursor moves over the still music instead.
    const sx = r2(cursorSx)
    if (sx !== this.applied.cursorSx) {
      this.cursorEl.style.transform = `translate3d(${sx}px, 0, 0)`
      this.applied.cursorSx = sx
    }
    // The full engraving's top stays put as individual notes scroll under the cursor. Placed while
    // hidden too, so the next cue appears in place.
    const offscreen = away && (sx < 0 || sx > this.hostW)
    this.timingCue.place(offscreen ? NaN : this.barView ? this.hostW / 2 : sx, this.hostW, this.ty)
    this.applyCursorBar()
    if (this.countIn)
      this.countDots.place(tx + this.countIn.startX * scale, this.hostW, this.hostH, this.timingCue.rowY)
    const spot = this.spotBar
    if (spot && now >= spot.until) this.spotBar = null
    else if (spot) {
      // The first bar on screen, at least SPOT_MIN_WIDTH wide, over the cursor pill's reach.
      const x0 = tx + spot.x0 * scale
      const x1 = Math.max(tx + spot.x1 * scale, x0 + SPOT_MIN_WIDTH)
      const a = this.applied
      this.countSpot.place(x0 - SPOT_PAD, a.barTop - SPOT_PAD, x1 + SPOT_PAD, a.barTop + a.barH + SPOT_PAD)
      // The music moves on while the dimming lifts: the lit bar keeps up with it.
      if (!this.countIn) this.schedule()
    }
    this.placeActionButton()
    this.applyLoop()
    if (this.pendingReminders) this.applyReminders()
    if (this.pendingCorrections) this.applyCorrections()
    const stickyW = this.applySticky(tx, view.x0)
    this.fadeHandles(tx)
    // A cursor carried off with its note fades out before the pinned signatures, as the notes do.
    const clear = sx - stickyW * scale
    const opacity = away && !this.cursorDrag ? r2(Math.min(1, Math.max(0, clear / CONTEXT_FADE))) : 1
    if (opacity !== this.applied.cursorOpacity) {
      this.cursorEl.style.opacity = opacity === 1 ? '' : String(opacity)
      this.cursorEl.classList.toggle('pn-cursor-out', opacity === 0)
      this.applied.cursorOpacity = opacity
    }
    this.applyOttava(view.x0 + stickyW, view.x1)
    if (moved || this.labelsChanged) this.reportVisibleLabels(view.x0 + stickyW, view.x1)
    this.labelsChanged = false
    if (wrap?.phase === 'lead') {
      // The lead is in place (committed when the browser renders this frame): pan next frame.
      wrap.phase = 'pan'
      this.schedule()
    } else if (!done || animating || glide || coasting || this.zoomMotion || this.back) this.schedule()
    if (this.zoomLanded) {
      this.zoomLanded = false
      this.opts.onZoomChange?.(this.scale)
    }
  }

  /**
   * The content translate to draw this frame. A CSS transition interpolates the translate linearly
   * between its ends, but the pinned opening is clamped at the edge (U125): a glide whose ends pin
   * it differently is drawn here frame by frame instead (no transition), so the music, the pinned
   * block and the masks share one translate on every frame. Other glides stay CSS transitions.
   * `wrapPan`: a wrap's pan, which keeps its timing while the transport moves its target on.
   */
  private glideTx(instant: boolean, wrapPan: boolean, now: number): number {
    const to = this.tx
    const prev = this.applied.tx
    if (instant || this.reducedMotion || Number.isNaN(prev)) {
      this.glide = this.cssGlide = null
      this.glideTarget = to
      return to
    }
    let g = this.glide
    if (to !== this.glideTarget && !(g?.wrap && wrapPan)) {
      // A new target: glide from what is on screen now (a running CSS glide's place is estimated).
      const css = this.cssGlide
      const from =
        !g && css && now < css.t0 + css.dur ? css.from + (css.to - css.from) * css.ease((now - css.t0) / css.dur) : prev
      const dur = wrapPan ? WRAP_MS : this.barView ? BAR_MS : SCROLL_MS
      const ease = wrapPan ? WRAP_EASE : this.barView ? BAR_EASE : this.scrollEase
      g =
        from !== to && this.pinOffset(from) !== this.pinOffset(to) ? { from, t0: now, dur, ease, wrap: wrapPan } : null
      this.glide = g
      this.cssGlide = g || from === to ? null : { from, to, t0: now, dur, ease }
    }
    this.glideTarget = to
    if (!g) return to
    const k = (now - g.t0) / g.dur
    if (k < 1) return g.from + (to - g.from) * g.ease(k)
    // Landed: drawn at the target without a transition, released on the next frame.
    if (prev === to) this.glide = null
    return to
  }

  /** The pinned opening's screen x at content translate `tx` (0 at the edge, or nothing to pin). */
  private pinOffset(tx: number): number {
    const changes = this.layout.contextChanges
    const openingX = changes[0]?.openingX
    if (openingX === undefined) return 0
    const next = changes[1]
    if (next && next.x <= visibleRange(tx, this.shown, this.hostW).x0) return 0
    return Math.max(0, tx + openingX * this.shown)
  }

  /**
   * The cursor's button sits dead center in the gap between the staves (U14 addendum, user);
   * without a gap (one staff), at the stage's middle. Only while it shows; a hidden button keeps
   * its place so its fade-out does not jump.
   */
  private placeActionButton(): void {
    if (!this.cursorAction || !(this.hostH > 0)) return
    const L = this.layout
    const gap = staffGap(L.staves)
    const c = gap ? this.ty + ((gap.top + gap.bottom) / 2 - L.top) * this.shown : this.hostH / 2
    const top = r2(c - ACTION_RADIUS)
    if (top === this.applied.actionTop) return
    this.cursorBtn.style.top = `${top}px`
    this.applied.actionTop = top
  }

  /**
   * The cursor pill on screen (U176): its fixed reach over the staves and every note of the piece,
   * scaled and translated like the content. While Memorize hides what is ahead it only spans the
   * staves, so its size gives away no hidden pitch. Written only when the vertical translate, zoom
   * or Memorize changed it.
   */
  private applyCursorBar(): void {
    const span = this.memory?.on ? this.reach.base : this.reach.full
    const top = r2(this.ty + (span.top - this.layout.top) * this.shown)
    const h = r2((span.bottom - span.top) * this.shown)
    if (top === this.applied.barTop && h === this.applied.barH) return
    this.cursorBar.style.top = `${top}px`
    this.cursorBar.style.height = `${h}px`
    this.applied.barTop = top
    this.applied.barH = h
  }

  // ---------------------------------------------------------------- labels

  private reportVisibleLabels(x0: number, x1: number): void {
    const next = new Set<number>()
    for (const seg of this.store.mounted.values()) {
      if (seg.data.x1 < x0 || seg.data.x0 > x1) continue
      for (let id = seg.data.labelStart; id < seg.data.labelEnd; id++) {
        const node = this.labelNodes.get(id)
        if (!node || node.opacity <= 0) continue
        const b = this.layout.labels[id]!.box
        if (b.x + b.w > x0 && b.x < x1) next.add(id)
      }
    }
    this.labelsInView(next)
  }

  // ---------------------------------------------------------------- overlays

  private applyOttava(x0: number, x1: number): void {
    const L = this.layout
    const doc = this.root.ownerDocument
    const active = new Set(this.ottavaSpans)
    for (const [s, el] of this.ottavaBoxes) {
      if (!active.has(s)) {
        el.classList.remove('pn-on')
      }
    }
    const remindByStaff = new Map<number, string>()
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
        this.content.insertBefore(box, this.coversEnd)
        this.ottavaBoxes.set(s, box)
        void box.offsetWidth
      }
      box.classList.add('pn-on')
      const lb = g.labelBox
      const vy0 = L.top - this.ty / this.shown
      const vy1 = L.top + (this.hostH - this.ty) / this.shown
      const labelVisible = lb.x + lb.w > x0 + 2 && lb.x < x1 - 2 && lb.y >= vy0 - 1 && lb.y + lb.h <= vy1 + 1
      if (!labelVisible && !remindByStaff.has(g.staff)) remindByStaff.set(g.staff, g.text)
    }
    for (const [staff, el] of this.reminders) if (!remindByStaff.has(staff)) el.classList.remove('pn-on')
    for (const [staff, text] of remindByStaff) {
      let el = this.reminders.get(staff)
      if (!el) {
        el = doc.createElement('div')
        el.className = 'pn-ott-rem'
        el.setAttribute('role', 'status')
        const pill = doc.createElement('div')
        pill.className = 'pn-ott-rem-pill'
        el.append(pill)
        this.content.append(el)
        this.reminders.set(staff, el)
        void el.offsetWidth
      }
      const pill = el.firstElementChild as HTMLDivElement
      if (pill.textContent !== text) pill.textContent = text
      const st = L.staves.find((s) => s.index === staff)
      const y = this.clampVisibleY((st?.top ?? 0) - L.top - 16 - 28 / this.shown, 28) + 14 / this.shown
      el.style.transform = `translate(${r2(this.cursorX + 18)}px, ${r2(y)}px) scale(${1 / this.shown}) translateY(-50%)`
      el.classList.add('pn-on')
    }
  }

  /**
   * The loop band and its controls. Whole-bar edges sit on barlines; note-level edges halfway
   * between the edge note and the entry before it (`loopEdgeX`). Unchanged state writes nothing.
   */
  private applyLoop(): void {
    const L = this.layout
    const r = this.handleDrag?.range ?? this.loop
    const show = !!r && this.loopEditable
    const last = this.loopShown
    if (last.r === r && last.show === show && last.scale === this.zoomProp) return
    const entering = !last.r && !!r
    if (!!last.r && !r) {
      // Leaving: the band shrinks back into the cursor's position (U14).
      this.loopEl.style.setProperty('--pn-loop-origin', this.loopOrigin(last.mid - last.width / 2, last.width))
      this.loopTransition('pn-loop-leave')
    }
    this.loopShown = { r, show, scale: this.zoomProp, width: 0, mid: 0 }
    this.loopEl.classList.toggle('pn-on', !!r)
    this.setControlsShown(show)
    if (!r) return
    const { x0, x1 } = this.loopExtent(r)
    this.loopEl.style.left = `${r2(x0)}px`
    this.loopEl.style.width = `${r2(Math.max(0, x1 - x0))}px`
    const first = L.staves[0]
    const lastStaff = L.staves[L.staves.length - 1]
    const midY = ((first?.top ?? 0) + (lastStaff?.bottom ?? 0)) / 2 - L.top
    this.startHandle.style.left = `${r2(x0)}px`
    this.endHandle.style.left = `${r2(x1)}px`
    for (const el of [this.startHandle, this.endHandle]) el.style.top = `${midY}px`
    this.loopShown.width = x1 - x0
    this.loopShown.mid = (x0 + x1) / 2
    if (entering) {
      // Entering: the band grows out of the cursor's position; the controls follow (CSS).
      this.loopEl.style.setProperty('--pn-loop-origin', this.loopOrigin(x0, x1 - x0))
      this.loopTransition('pn-loop-enter')
    }
  }

  /** Where the cursor sits within a band, as a percentage for `transform-origin`. */
  private loopOrigin(x0: number, width: number): string {
    if (!(width > 0)) return '50%'
    return `${r2(Math.max(0, Math.min(100, ((this.cursorX - x0) / width) * 100)))}%`
  }

  /** Restarts the band's grow or shrink animation (no-op under reduced motion). */
  private loopTransition(cls: 'pn-loop-enter' | 'pn-loop-leave'): void {
    if (this.reducedMotion) return
    const el = this.loopEl
    el.classList.remove('pn-loop-enter', 'pn-loop-leave')
    void el.offsetWidth // restart the animation when the same class comes back
    el.classList.add(cls)
  }

  /**
   * Shows the loop controls at once (their CSS entrance plays whenever they are displayed), or
   * lets them fade out before hiding them (`pn-ctl-leave`); reduced motion hides them at once.
   */
  private setControlsShown(show: boolean): void {
    const ctls = [this.startHandle, this.endHandle]
    if (this.ctlLeaveTimer) {
      clearTimeout(this.ctlLeaveTimer)
      this.ctlLeaveTimer = null
    }
    if (show) {
      for (const el of ctls) {
        el.classList.remove('pn-ctl-leave')
        el.style.display = ''
      }
      return
    }
    const visible = ctls.filter((el) => el.style.display !== 'none')
    if (this.reducedMotion || visible.length === 0) {
      for (const el of ctls) {
        el.classList.remove('pn-ctl-leave')
        el.style.display = 'none'
      }
      return
    }
    for (const el of visible) el.classList.add('pn-ctl-leave')
    this.ctlLeaveTimer = setTimeout(() => {
      this.ctlLeaveTimer = null
      for (const el of ctls) {
        if (!el.classList.contains('pn-ctl-leave')) continue
        el.classList.remove('pn-ctl-leave')
        el.style.display = 'none'
      }
    }, 400)
  }

  /** Sticky clef/key/meter at content translate `tx`; returns the screen-covered width in layout px. */
  private applySticky(tx: number, viewX0: number): number {
    const L = this.layout
    const changes = L.contextChanges
    const first = changes[0]
    if (!first) return 0
    const on = first.openingX !== undefined || viewX0 > first.glyphEnd - 2
    this.stickyEl.classList.toggle('pn-on', on)
    let lo = 0
    let hi = changes.length - 1
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1
      if (changes[mid]!.x <= viewX0) lo = mid
      else hi = mid - 1
    }
    const ctx = L.contexts[changes[lo]!.context]
    if (!ctx) return 0
    if (ctx.id !== this.stickyContext) {
      this.stickyContext = ctx.id
      const parts = ctx.staves
        .map((s) => {
          const st = L.staves.find((g) => g.index === s.staff)
          return `<g transform="translate(0 ${r2((st?.top ?? 0) - L.top)})">${s.glyph.svg}</g>`
        })
        .join('')
      const lines = L.staves
        .map((st) =>
          Array.from({ length: 5 }, (_, i) => {
            const y = r2(st.top - L.top + ((st.bottom - st.top) * i) / 4)
            return `<path d="M0 ${y}H${ctx.width + CONTEXT_FADE}"/>`
          }).join(''),
        )
        .join('')
      const svg = (width: number, body: string) =>
        `<svg xmlns="${SVG_NS}" width="${width}" height="${L.height}" viewBox="0 0 ${width} ${L.height}">${body}</svg>`
      this.stickyStaff.innerHTML = svg(ctx.width + CONTEXT_FADE, `<g class="pn-context-staff">${lines}</g>`)
      this.stickyInner.innerHTML = svg(ctx.width, parts)
      this.stickyInner.style.width = `${ctx.width}px`
      this.stickyInner.style.height = `${L.height}px`
    }
    // Start at the engraved position and glide to the edge with the score. The same glyphs
    // remain visible as the score moves underneath them, including when browsing backward.
    const offset = this.pinOffset(tx)
    const transform = `translate3d(${r2(offset)}px, ${r2(this.ty)}px, 0) scale(${this.shown})`
    if (transform !== this.stickyTransform) {
      this.stickyTransform = transform
      this.stickyInner.style.transform = transform
    }
    const width = r2(ctx.width * this.shown)
    const end = r2((ctx.width + CONTEXT_FADE) * this.shown)
    const mask = on ? `linear-gradient(to right, transparent ${width}px, #000 ${end}px)` : ''
    if (this.stickyMask !== mask) {
      this.stickyMask = mask
      const staffMask = on ? `linear-gradient(to right, #000 ${width}px, transparent ${end}px)` : ''
      // The replacement staff lines span the pinned block plus its fade, never the whole strip.
      this.stickyStaff.style.width = on ? `${end}px` : ''
      for (const [el, image] of [
        [this.stage, mask],
        [this.stickyStaff, staffMask],
      ] as const) {
        el.style.maskImage = image
        el.style.webkitMaskImage = image
        // Extra width keeps the far-right score visible when the gradient is shifted left.
        el.style.maskSize = `calc(100% + ${end}px) 100%`
        el.style.webkitMaskSize = el.style.maskSize
      }
    }
    // Slide both masks in over the last few pixels of travel (per frame during a driven glide, never
    // a transition). The replacement lines fill only the portion of the moving staff hidden by the
    // stage mask.
    const shift = r2(-end * Math.min(1, offset / (CONTEXT_FADE * this.shown)))
    if (shift !== this.stickyShift) {
      this.stickyShift = shift
      const position = `${shift}px 0px`
      this.stage.style.maskPosition = this.stickyStaff.style.maskPosition = position
      this.stage.style.webkitMaskPosition = this.stickyStaff.style.webkitMaskPosition = position
    }
    this.pinFade = on ? { from: width + shift, to: end + shift } : null
    return on ? Math.max(0, width + shift) / this.shown : 0
  }

  /** The handles fade under the pinned clef where the stage's mask fades the music. */
  private fadeHandles(tx: number): void {
    const { r, mid, width } = this.loopShown
    if (!r) return
    const fade = this.pinFade
    for (const [el, x] of [
      [this.startHandle, mid - width / 2],
      [this.endHandle, mid + width / 2],
    ] as const) {
      const shown = fade ? Math.max(0, Math.min(1, (tx + x * this.shown - fade.from) / (fade.to - fade.from))) : 1
      const value = shown === 1 ? '' : String(r2(shown))
      if (el.style.getPropertyValue('--pn-pinned') !== value) el.style.setProperty('--pn-pinned', value)
    }
  }

  // ---------------------------------------------------------------- input

  private bindEvents(): void {
    this.on(this.root, 'pointerdown', (e) => this.pointerDown(e))
    this.on(this.root, 'pointermove', (e) => this.pointerMove(e))
    this.on(this.root, 'pointerup', (e) => this.pointerUp(e))
    this.on(this.root, 'pointercancel', (e) => this.pointerUp(e, true))
    this.on(this.root, 'wheel', (e) => this.wheel(e), { passive: this.swipe.trackpad })
    for (const [el, which] of [
      [this.startHandle, 'start'],
      [this.endHandle, 'end'],
    ] as const) {
      this.on(el, 'pointerdown', (e) => this.handleDown(e, which))
      this.on(el, 'pointermove', (e) => this.handleMove(e))
      this.on(el, 'pointerup', (e) => this.handleUp(e))
      // A canceled touch (a system gesture) or a lost capture ends the drag without committing it.
      this.on(el, 'pointercancel', (e) => this.handleUp(e, true))
      this.on(el, 'lostpointercapture', (e) => this.handleUp(e, true))
      this.on(el, 'keydown', (e) => this.handleKey(e, which))
    }
    this.on(this.cursorGrip, 'keydown', (e) => this.cursorKey(e))
    this.on(this.cursorGrip, 'focus', () => this.syncGripAria())
    this.on(this.cursorBtn, 'pointerdown', (e) => e.stopPropagation())
    this.on(this.cursorBtn, 'click', (e) => {
      e.stopPropagation()
      if (!this.cursorAction) return
      // The button stays with the cursor on its bar, browsed or not; browsing ends after the
      // callback, which schedules the frame that places the cursor.
      this.opts.onCursorAction?.()
      this.returnToCurrent()
    })
    // Entering and leaving Repeat mode (U14): the band's grow / shrink class is dropped when its
    // animation ends; a control fading out is hidden when its animation ends.
    this.on(this.loopEl, 'animationend', () => this.loopEl.classList.remove('pn-loop-enter', 'pn-loop-leave'))
    // A correction that finished fading out is removed (bubbles up from its SVG).
    this.on(this.corrLayer, 'animationend', (e) => {
      const el = e.target as Element | null
      if (el?.parentNode === this.corrLayer && el.classList.contains('pn-corr-leave')) el.remove()
    })
    this.on(this.reminderLayer, 'animationend', (e) => {
      const el = e.target as Element | null
      if (el?.parentNode === this.reminderLayer && el.classList.contains('pn-reminder-leave')) el.remove()
    })
    for (const el of [this.startHandle, this.endHandle]) {
      this.on(el, 'animationend', () => {
        if (!el.classList.contains('pn-ctl-leave')) return
        el.classList.remove('pn-ctl-leave')
        el.style.display = 'none'
      })
    }
  }

  private pointerDown(e: PointerEvent): void {
    if ((e.target as Element).closest?.('button')) return
    // One finger drags the playhead; other fingers wait until it is released.
    if (this.cursorDrag) return
    // A zoom out or back in still running lands under the finger (U97).
    this.settleReview()
    // A finger stops a coasting zoom (a bounce past a limit goes on), and is no tap then.
    const coasting = this.zoomMotion !== null
    if (coasting && this.zoomWithinLimits()) this.settleZoom()
    const onGrip =
      this.cursorDraggable &&
      !this.reviewOn &&
      this.pointers.size === 0 &&
      !!(e.target as Element).closest?.('.pn-cursor-grip')
    this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY })
    const touch = (e.pointerType === 'touch' || e.pointerType === 'pen') && !onGrip
    // A touch is left to the native scroller under the music (and captured by it already).
    if (!touch) {
      try {
        this.root.setPointerCapture(e.pointerId)
      } catch {
        // Synthetic events in tests have no active pointer.
      }
    }
    if (onGrip) {
      // One layout read per drag; every move after that is arithmetic on cached numbers.
      const rect = this.root.getBoundingClientRect()
      this.cursorDrag = {
        pointerId: e.pointerId,
        startX: e.clientX,
        startY: e.clientY,
        rootLeft: rect.left,
        rootW: rect.width || this.hostW,
        clientX: e.clientX,
        moved: false,
        free: false,
        knot: -1,
        restoreX: this.cursorX,
      }
      return
    }
    if (this.pointers.size === 2) {
      const [a, b] = [...this.pointers.values()] as [Pointer, Pointer]
      // A pinch that catches a coasting or bouncing zoom goes on from what is on screen.
      const drawn = this.zoomBase() * this.stretch
      this.settleZoom()
      const zoom = this.zoomBase()
      if (Math.abs(drawn / zoom - 1) > 1e-6) this.stretch = drawn / zoom
      const scale = zoom * stretchSource(this.stretch)
      const speed = new PinchSpeed()
      speed.add(e.timeStamp, scale)
      this.pinch = { dist: Math.hypot(a.x - b.x, a.y - b.y) || 1, scale, speed }
      this.gesture = null
      return
    }
    if (this.pointers.size === 1) {
      this.gesture = {
        startX: e.clientX,
        startY: e.clientY,
        startTx: this.tx,
        t: e.timeStamp,
        // A finger that catches coasting music stops it: not a tap.
        moved: touch && (this.swipe.active || coasting),
        touch,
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
      d.clientX = e.clientX
      if (!d.moved) {
        // A tap on the cursor is still a tap (on its own note); only past the slop is it a drag.
        if (Math.hypot(e.clientX - d.startX, e.clientY - d.startY) <= TAP_SLOP) return
        d.moved = true
        d.free = this.browsing || this.back !== null
        this.dragTx = this.tx
        this.dragScrolled = false
        this.root.classList.add('pn-cursor-dragging')
      }
      this.dragCursorTo(e.clientX)
      this.edgeScroll(e.clientX, d.rootLeft, d.rootW)
      return
    }
    if (this.pinch && this.pointers.size >= 2) {
      const [a, b] = [...this.pointers.values()] as [Pointer, Pointer]
      const dist = Math.hypot(a.x - b.x, a.y - b.y)
      const scale = (this.pinch.scale * dist) / this.pinch.dist
      // In the review a pinch zooms the review only: the playing zoom stays (U97).
      this.pinch.speed.add(e.timeStamp, scale)
      this.pinchTo(scale, this.reviewOn ? (a.x + b.x) / 2 - this.root.getBoundingClientRect().left : 0)
      return
    }
    const g = this.gesture
    if (!g) return
    const dx = e.clientX - g.startX
    if (!g.moved && Math.hypot(dx, e.clientY - g.startY) > TAP_SLOP) g.moved = true
    if (!g.moved) return
    if (g.touch) {
      this.adoptTouch(g, e, dx)
      return
    }
    if (this.reviewOn) {
      // The review pans; nothing is browsed, so playback is not held (U97).
      this.root.classList.add('pn-dragging')
      this.panReview(g.startTx + dx)
      return
    }
    if (!this.browseEnabled) return
    this.browseDragged = true
    if (!this.browsing) {
      this.browsing = true
      this.root.classList.add('pn-browsing')
      this.opts.onBrowse?.(true)
    }
    this.root.classList.add('pn-dragging')
    this.browseTx = this.clampTx(g.startTx + dx)
    this.instant = true
    this.schedule()
  }

  /**
   * A platform that pans cancels the pointer at once. A finger still reporting a sideways drag got
   * no native pan (a scroller that did not engage): it drags the music from here, as a mouse does.
   */
  private adoptTouch(g: { startX: number; startTx: number; t: number; touch: boolean }, e: PointerEvent, dx: number) {
    if (this.swipe.active || Math.abs(dx) < TOUCH_DRAG_PX || e.timeStamp - g.t < TOUCH_DRAG_MS) return
    this.swipe.stop()
    g.touch = false
    g.startX = e.clientX
    g.startTx = this.tx
  }

  private pointerUp(e: PointerEvent, canceled = false): void {
    const d = this.cursorDrag
    if (d && d.pointerId === e.pointerId) {
      this.pointers.delete(e.pointerId)
      this.endCursorDrag(e.clientX, canceled)
      return
    }
    if (!this.pointers.delete(e.pointerId)) return
    this.root.classList.remove('pn-dragging')
    // The last finger of a drag that browsed lifted (or was canceled): the release (U95).
    if (this.pointers.size === 0 && this.browseDragged) {
      this.browseDragged = false
      this.opts.onBrowseRelease?.()
    }
    if (this.pinch) {
      if (this.pointers.size < 2) {
        const { speed } = this.pinch
        this.pinch = null
        this.releaseZoom(canceled ? 0 : speed.at(e.timeStamp))
      }
      return
    }
    const g = this.gesture
    this.gesture = null
    if (!g || g.moved || canceled) return
    this.tap(e.clientX, g.startTx)
  }

  /** Scrub notes beneath the fixed playhead, snapping to onsets; O(log onsets), no layout reads. */
  private dragCursorTo(clientX: number): void {
    const d = this.cursorDrag
    const K = this.cursorKnots
    if (!d || K.pos.length === 0) return
    const x = (clientX - d.rootLeft - (this.dragTx ?? this.tx)) / this.scale
    const k = nearestKnot(K.x, x)
    if (k === d.knot) return
    d.knot = k
    this.cursorX = K.x[k]!
    const text = this.opts.cursorDragLabel?.(K.exact[k]!) ?? ''
    if (this.readoutEl.textContent !== text) this.readoutEl.textContent = text
    this.instant = true
    this.schedule()
  }

  private endCursorDrag(clientX: number, canceled: boolean): void {
    const d = this.cursorDrag
    if (!d) return
    this.cursorDrag = null
    this.stopEdgeScroll()
    this.root.classList.remove('pn-cursor-dragging')
    if (!d.moved) {
      if (!canceled) this.tap(clientX)
      return
    }
    this.dragTx = null
    if (this.browsing) {
      this.browsing = false
      this.root.classList.remove('pn-browsing')
      this.opts.onBrowse?.(false)
    }
    const exact = d.knot >= 0 ? this.cursorKnots.exact[d.knot] : undefined
    const seek = this.opts.onCursorSeek
    // The selected note stays under (or comes to) the fixed cursor; cancellation restores the previous note.
    if (d.free) this.springBack()
    else this.instant = false
    if (canceled || !exact || !seek || seek(exact) === false) this.cursorX = d.restoreX
    this.schedule()
  }

  protected cancelCursorDrag(): void {
    const d = this.cursorDrag
    if (!d) return
    this.pointers.delete(d.pointerId)
    this.endCursorDrag(d.clientX, true)
  }

  /**
   * Near a strip edge a drag scrolls the music (the further in, the faster), one step per frame
   * while the finger stays there; the dragged item keeps snapping under the finger.
   */
  private edgeScroll(clientX: number, rootLeft: number, rootW: number): void {
    const rel = clientX - rootLeft
    const depth =
      rel < EDGE_ZONE
        ? (EDGE_ZONE - Math.max(0, rel)) / EDGE_ZONE
        : rel > rootW - EDGE_ZONE
          ? -(EDGE_ZONE - Math.max(0, rootW - rel)) / EDGE_ZONE
          : 0
    this.edgeSpeed = depth * EDGE_SPEED
    if (this.edgeSpeed !== 0 && !this.edgeFrame && !this.destroyed) {
      this.edgeFrame = requestAnimationFrame(this.edgeTick)
    }
  }

  private readonly edgeTick = (): void => {
    this.edgeFrame = 0
    if (this.destroyed || this.dragTx === null || this.edgeSpeed === 0) return
    const next = this.clampTx(this.dragTx + this.edgeSpeed)
    if (next === this.dragTx) return
    this.dragTx = next
    this.dragScrolled = true
    this.instant = true
    if (this.cursorDrag) this.dragCursorTo(this.cursorDrag.clientX)
    else if (this.handleDrag) this.dragHandleTo(this.handleDrag.clientX)
    this.schedule()
    // Already inside an animation frame: apply now rather than in the next one.
    this.flushFrame()
    this.edgeFrame = requestAnimationFrame(this.edgeTick)
  }

  private stopEdgeScroll(): void {
    this.edgeSpeed = 0
    if (this.edgeFrame) cancelAnimationFrame(this.edgeFrame)
    this.edgeFrame = 0
  }

  /**
   * `tx`: the music's translate when the finger landed. Music that plays moves on before the lift,
   * and the finger aimed at what was under it then (U177).
   */
  private tap(clientX: number, tx = this.tx): void {
    const x = (clientX - this.root.getBoundingClientRect().left - tx) / this.shown
    const occ = occAtX(this.layout.occurrences, x)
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
    // While paused, a tap lands on the tapped note; while something plays, on the bar (U177).
    if (this.noteTaps && this.tapNote(x, occ)) return
    // A tap is a seek the learner chose, often on a bar found by browsing: browsing ends so the
    // fixed cursor line shows the new position (as in the page view, U40). Seek first: the
    // session sets the new cursor in its frame, before this view's, so the music moves once.
    this.opts.onSeekRequest?.(occ)
    this.returnToCurrent()
  }

  /**
   * A tap while paused at layout x `x`: the cursor goes to the tapped bar's note nearest it, as a
   * drag of the playhead there would land (U23), and the music glides it under the line like any
   * seek. False when the bar has no note of the hands: the tap seeks to the bar.
   */
  private tapNote(x: number, occ: number): boolean {
    const bar = this.layout.occurrences[occ]
    const seek = this.opts.onCursorSeek
    if (!bar || !seek) return false
    const K = this.cursorKnots
    const k = knotInBar(K, bar, x)
    if (k < 0) return false
    if (seek(K.exact[k]!) !== false) this.cursorX = this.path.smoothAt(K.pos[k]!)
    // It glides, also after the session's echo (`setCursor`, `smooth: false` with an accompaniment)
    // and after a refused seek that still moved the cursor (to a Repeat loop's start).
    this.instant = false
    this.returnToCurrent()
    this.schedule()
    return true
  }

  private wheel(e: WheelEvent): void {
    this.settleReview()
    if (e.ctrlKey || e.metaKey) {
      if (!this.swipe.trackpad) e.preventDefault()
      this.settleZoom()
      const factor = Math.exp(-e.deltaY * 0.004)
      if (this.reviewOn) this.zoomReview(this.shown * factor, e.clientX - this.root.getBoundingClientRect().left)
      else this.userZoom(this.scale * factor)
      return
    }
    if (!this.browseEnabled || this.dragTx !== null) return
    const d = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.shiftKey ? e.deltaY : 0
    if (!d) return
    // Desktop Safari's trackpad scrolls by itself, except over the playhead and the loop controls.
    if (this.swipe.trackpad && this.swipe.el.contains(e.target as Node)) {
      this.swipe.wheel()
      return
    }
    if (!this.swipe.trackpad) e.preventDefault()
    if (this.reviewOn) {
      this.panReview(this.tx - d)
      return
    }
    if (!this.browsing) {
      this.browsing = true
      this.browseTx = this.tx
      this.root.classList.add('pn-browsing')
      this.opts.onBrowse?.(true)
    }
    this.browseTx = this.clampTx(this.browseTx - d)
    this.instant = true
    this.schedule()
    // No finger to lift: a short idle after the last wheel event is the release (U95).
    if (this.wheelRelease) clearTimeout(this.wheelRelease)
    this.wheelRelease = setTimeout(() => {
      this.wheelRelease = 0
      this.browseReleased()
    }, WHEEL_RELEASE_MS)
  }

  private handleDown(e: PointerEvent, which: 'start' | 'end'): void {
    e.stopPropagation()
    if (!this.loop || !this.loopEditable || this.handleDrag) return
    const { start, end } = passagePositions(this.layout.occurrences, this.loop)
    const limits = edgeLimits(this.loopKnots, which, which === 'start' ? end : start)
    if (!limits) return
    try {
      ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
    } catch {
      // Synthetic events in tests have no active pointer.
    }
    ;(e.currentTarget as HTMLElement).classList.add('pn-grab')
    const rect = this.root.getBoundingClientRect()
    this.handleDrag = {
      pointerId: e.pointerId,
      which,
      range: this.loop,
      knot: knotAtPosition(this.loopKnots.pos, which === 'start' ? start : end),
      ...limits,
      rootLeft: rect.left,
      rootW: rect.width || this.hostW,
      clientX: e.clientX,
    }
    this.dragTx = this.tx
    this.dragScrolled = false
  }

  private handleMove(e: PointerEvent): void {
    const d = this.handleDrag
    if (!d || e.pointerId !== d.pointerId || !this.loop) return
    e.stopPropagation()
    d.clientX = e.clientX
    this.dragHandleTo(e.clientX)
    this.edgeScroll(e.clientX, d.rootLeft, d.rootW)
  }

  /** The dragged edge snaps to the nearest loop knot (note onset or barline) in its limits. */
  private dragHandleTo(clientX: number): void {
    const d = this.handleDrag
    if (!d || !this.loop) return
    const x = (clientX - d.rootLeft - (this.dragTx ?? this.tx)) / this.scale
    const k = nearestKnot(this.loopKnots.x, x, d.lo, d.hi)
    if (k === d.knot) return
    d.knot = k
    const next = this.withEdge(this.loop, d.which, k)
    if (!sameRange(next, d.range)) {
      d.range = next
      this.schedule()
    }
  }

  /**
   * Ends the drag of the pointer that started it; only a release commits. The `lostpointercapture`
   * that follows a release finds no drag and does nothing.
   */
  private handleUp(e: PointerEvent, canceled = false): void {
    const d = this.handleDrag
    if (!d || e.pointerId !== d.pointerId) return
    e.stopPropagation()
    const browsed = this.endHandleDrag()
    if (!canceled && this.loop && this.loopEditable && !sameRange(d.range, this.loop)) {
      this.loop = d.range
      this.opts.onLoopChange?.(d.range)
    }
    // An edge scroll left the music browsed: the gesture is over, so it is released too (U95).
    if (browsed) this.opts.onBrowseRelease?.()
    this.schedule()
  }

  /**
   * Ends a handle drag without committing its range (the caller commits it on release). The
   * music stays where an edge scroll took it (browsing) instead of jumping back to the cursor.
   * True when that started browsing (the caller reports the release, U95).
   */
  protected endHandleDrag(): boolean {
    if (!this.handleDrag) return false
    this.handleDrag = null
    this.stopEdgeScroll()
    this.startHandle.classList.remove('pn-grab')
    this.endHandle.classList.remove('pn-grab')
    let browsed = false
    if (this.dragScrolled && this.browseEnabled && this.dragTx !== null) {
      this.browseTx = this.dragTx
      if (!this.browsing) {
        this.browsing = true
        this.root.classList.add('pn-browsing')
        this.opts.onBrowse?.(true)
        browsed = true
      }
    }
    this.dragTx = null
    this.schedule()
    return browsed
  }

  /**
   * Keyboard playhead (the WP13 gap): arrow keys seek to the previous / next snap onset, with
   * Shift to the first onset of the previous / next bar, Home / End to the first / last onset.
   * Each key press is a seek (`onCursorSeek`), like releasing a drag there.
   */
  private cursorKey(e: KeyboardEvent): void {
    if (!this.cursorDraggable || this.cursorDrag) return
    const K = this.cursorKnots
    const n = K.pos.length
    if (n === 0) return
    const step = e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : 0
    const at = nearestKnot(K.x, this.cursorX)
    let k: number
    if (e.key === 'Home') k = 0
    else if (e.key === 'End') k = n - 1
    else if (step !== 0) {
      if (!e.shiftKey) k = at + step
      else {
        const occs = this.layout.occurrences
        const i = occAtPosition(occs, K.pos[at]!)
        if (step > 0) k = firstKnotAtOrAfter(K.pos, occs[i + 1]?.start ?? Infinity)
        else {
          // The first note of this bar, or of the previous one when already on it.
          k = firstKnotAtOrAfter(K.pos, occs[i]?.start ?? 0)
          if (k >= at) k = firstKnotAtOrAfter(K.pos, occs[i - 1]?.start ?? 0)
        }
      }
      k = Math.max(0, Math.min(n - 1, k))
    } else return
    e.preventDefault()
    if (k === at && !this.browsing) return
    const exact = K.exact[k]
    const seek = this.opts.onCursorSeek
    if (!exact || !seek || seek(exact) === false) return
    this.cursorX = K.x[k]!
    this.instant = false
    this.returnToCurrent()
    this.syncGripAria(k)
    this.schedule()
  }

  /** Slider values and the readout for the focused grip; not called per frame. */
  private syncGripAria(k = nearestKnot(this.cursorKnots.x, this.cursorX)): void {
    const K = this.cursorKnots
    const g = this.cursorGrip
    g.setAttribute('aria-valuemin', '0')
    g.setAttribute('aria-valuemax', String(Math.max(0, K.pos.length - 1)))
    g.setAttribute('aria-valuenow', String(Math.min(k, Math.max(0, K.pos.length - 1))))
    const exact = K.exact[k]
    const text = exact ? (this.opts.cursorDragLabel?.(exact) ?? '') : ''
    if (text) g.setAttribute('aria-valuetext', text)
    else g.removeAttribute('aria-valuetext')
    if (this.readoutEl.textContent !== text) this.readoutEl.textContent = text
  }
}
