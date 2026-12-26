import { msg } from '../i18n/messages'
/**
 * Scrubbable overview of the whole unfolded piece, drawn from its notes (U154): measure divisions,
 * section markers, the played portion, the current position and the practice loop. Bar widths are
 * proportional to the time spent in each bar (`OverviewMeasure.seconds`, U12). Position changes move
 * transforms only: the played notes are a second copy of the drawing behind a window that slides
 * over it. The drawing, ticks and section markers are built once per `measures` and width, and never
 * re-rendered while playing. With `follow`, the overview tracks a live position without re-rendering
 * at all: the window and the marker are moved directly (only when they move by a visible step), and
 * the component re-renders only when the bar changes (spoken value and section).
 *
 * With `onLoopChange`, the shown loop gets two edge handles that drag (or arrow-key) its start and
 * end a whole bar at a time; note-level edges stay a stage affair (U21).
 *
 * With `marks`, a red dot stands under each place that went wrong in the last pass (U227). A press on or
 * near one goes to it (`onMark`) instead of to the bar under the pointer.
 *
 * With `map` (Memorize), each bar shows how it went from memory: nothing while not yet tried, a calm
 * filled bar when its latest complete traversal was from memory, an open outline when it needed a
 * peek or had a wrong note. Drawn imperatively, only the bars that changed.
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks'
import { toNumber } from '../core/music/rational'
import { useFadePresence } from './fade'
import { notePaths, shortestNote, type DrawnNote, type NotePaths } from './noteDrawing'
import { stepLoop, type LoopEdge, type LoopRange } from './loopStep'
import {
  barEdges,
  dragLoopEdge,
  fractionAt,
  loopExtent,
  occAtFraction,
  occAtPosition,
  progressAt,
  sectionAt,
  sectionMarkers,
  tickPath,
  TICK_VIEWBOX_WIDTH,
  type OverviewMeasure,
} from './overviewMath'
import styles from './ScoreOverview.module.css'

/** A live position in whole notes (the practice session's progress), followed without re-rendering. */
export interface OverviewPositionSource {
  get(): number
  subscribe(fn: (position: number) => void): () => void
}

/**
 * While following, the fill and the marker move in steps of 1/4096 of the overview: under one
 * device pixel on any screen the app targets, so motion looks continuous, while a long piece
 * writes styles a few times per second instead of every frame.
 */
const FOLLOW_STEPS = 4096
/** The loop's fade in and out (entering and leaving Repeat mode, U14). */
export const LOOP_FADE_MS = 220
/** The drawing's own size: CSS stretches its height to the room it has (shorter in focus mode). */
const WIDE_DRAWING = { height: 40, thickness: 4 }
const NARROW_DRAWING = { height: 28, thickness: 3.4 }
/** A phone's width, or the room in its bar, is narrow (px). */
const NARROW_PX = 560
/** The drawing's width before it is measured. */
const UNMEASURED_WIDTH = 1000
/** A press this close to a mark's middle is on it (px): a finger's width around it. */
const MARK_REACH_PX = 20
/** Past this many bars the divisions would be a fence under the drawing. */
const TICKED_BARS = 70

export interface ScoreOverviewProps {
  /**
   * One entry per unfolded measure occurrence; positions in whole notes (floats), seconds per bar
   * and section labels (`overviewMeasures(model)` builds them). Keep the array stable: geometry is
   * cached per array.
   */
  readonly measures: readonly OverviewMeasure[]
  /** The piece's notes on the same time scale (`overviewNotes`). Keep the array stable. */
  readonly notes?: readonly DrawnNote[]
  /** Current position in whole notes (ignored when `follow` is given). */
  readonly position?: number
  /** Live position to follow (playback, practice); per-frame updates then cost no render. */
  readonly follow?: OverviewPositionSource
  /** Practice loop, inclusive of both boundary bars (or narrowed to its note-level edges). */
  readonly loop: LoopRange | null
  /** The bar (occurrence index) under the pointer; called at most once per animation frame while dragging. */
  readonly onScrub: (occ: number) => void
  /**
   * Given, the shown loop gets draggable start and end handles (whole bars; the dragged edge drops
   * its note-level position). Called with the new loop at most once per animation frame while
   * dragging, whenever the dragged edge's bar changes, and with the final value on release.
   */
  readonly onLoopChange?: (loop: LoopRange) => void
  /** Spoken position, e.g. "Bar 12 of 61". Default counts occurrences. */
  readonly describe?: (occ: number, count: number) => string
  readonly disabled?: boolean
  /** Places that went wrong in the last pass. Keep the array stable. */
  readonly marks?: readonly OverviewMark[]
  /** The marks in words, spoken after the position. */
  readonly marksText?: string
  /** A press on a mark, with its bar. */
  readonly onMark?: (occ: number) => void
  /** Memorize's map: a state per bar (0 not tried, 1 from memory, 2 needed help), followed live. */
  readonly map?: OverviewMapSource
}

/** A marked place: its bar (occurrence index) and position in whole notes. */
export interface OverviewMark {
  readonly occ: number
  readonly position: number
}

/** Per-bar states and the bars that changed in the last update (null: any may have). */
export interface OverviewMap {
  readonly states: Uint8Array
  readonly changed: readonly number[] | null
}

export interface OverviewMapSource {
  get(): OverviewMap
  subscribe(fn: (map: OverviewMap) => void): () => void
}

const MAP_CLASSES = ['', 'memory', 'help'] as const

/** The map's bars, one element per bar that has a state, placed by the bar edges (percent). */
function useMapLayer(map: OverviewMapSource | undefined, measures: readonly OverviewMeasure[]) {
  const layer = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const el = layer.current
    if (!map || !el) return
    const edges = barEdges(measures)
    const bars = new Map<number, HTMLDivElement>()
    const draw = (occ: number, state: number) => {
      let bar = bars.get(occ)
      if (!state) {
        bar?.remove()
        bars.delete(occ)
        return
      }
      if (!bar) {
        bar = el.ownerDocument.createElement('div')
        bar.className = styles.mapBar!
        const left = edges[occ] ?? 0
        bar.style.left = `${left * 100}%`
        bar.style.width = `${((edges[occ + 1] ?? left) - left) * 100}%`
        el.append(bar)
        bars.set(occ, bar)
      }
      bar.dataset['state'] = MAP_CLASSES[state] ?? ''
    }
    const apply = ({ states, changed }: OverviewMap) => {
      if (changed) for (const occ of changed) draw(occ, states[occ] ?? 0)
      else for (let occ = 0; occ < measures.length; occ++) draw(occ, states[occ] ?? 0)
    }
    apply({ states: map.get().states, changed: null })
    const off = map.subscribe(apply)
    return () => {
      off()
      el.replaceChildren()
    }
  }, [map, measures])
  return layer
}

const NO_NOTES: readonly DrawnNote[] = []

/** The drawing: one path per hand, stretched to its box. */
function Drawing({ paths, width, height }: { paths: NotePaths; width: number; height: number }) {
  return (
    <svg class={styles.drawing} viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" aria-hidden="true">
      <path class={styles.leftHand} d={paths.left} />
      <path class={styles.rightHand} d={paths.right} />
    </svg>
  )
}

/** The element's width in whole px, 0 until it is measured. */
function useWidth(ref: { readonly current: HTMLElement | null }): number {
  const [width, setWidth] = useState(0)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const measure = () => setWidth(Math.round(el.clientWidth))
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    measure()
    return () => observer.disconnect()
  }, [ref])
  return width
}

const defaultDescribe = (occ: number, count: number): string => msg('Bar {0} of {1}', occ + 1, count)

export function ScoreOverview({
  measures,
  notes = NO_NOTES,
  position = 0,
  follow,
  loop,
  onScrub,
  onLoopChange,
  describe = defaultDescribe,
  disabled,
  marks,
  marksText,
  onMark,
  map,
}: ScoreOverviewProps) {
  const root = useRef<HTMLDivElement>(null)
  const width = useWidth(root) || UNMEASURED_WIDTH
  const size = width < NARROW_PX ? NARROW_DRAWING : WIDE_DRAWING
  const paths = useMemo(
    () => notePaths(notes, { ...size, width, shortest: shortestNote(measures, width) }),
    [notes, measures, size, width],
  )
  const ticks = useMemo(() => (measures.length < TICKED_BARS ? tickPath(measures) : ''), [measures])
  const tickLayer = useMemo(
    () => (
      <svg class={styles.ticks} viewBox={`0 0 ${TICK_VIEWBOX_WIDTH} 1`} preserveAspectRatio="none" aria-hidden="true">
        <path d={ticks} />
      </svg>
    ),
    [ticks],
  )
  const sectionLayer = useMemo(() => {
    const markers = sectionMarkers(measures)
    if (markers.length === 0) return null
    return (
      <div class={styles.sections} aria-hidden="true">
        {markers.map((m) => (
          <span
            key={m.occ}
            class={styles.section}
            data-testid="overview-section"
            title={m.label}
            style={{ left: `${m.left * 100}%`, maxWidth: `${m.room * 100}%` }}
          >
            <span class={styles.sectionLabel}>{m.label}</span>
          </span>
        ))}
      </div>
    )
  }, [measures])
  const markLayer = useMemo(
    () =>
      marks && marks.length > 0 ? (
        <div class={styles.marks} aria-hidden="true">
          {marks.map((mark) => (
            <span
              key={mark.occ}
              class={styles.mark}
              data-testid="overview-mark"
              style={{ left: `${progressAt(measures, mark.position) * 100}%` }}
            />
          ))}
        </div>
      ) : null,
    [marks, measures],
  )
  const played = useRef<HTMLDivElement>(null)
  const mapLayer = useMapLayer(map, measures)
  const playedNotes = useRef<HTMLDivElement>(null)
  const track = useRef<HTMLDivElement>(null)
  const placed = useRef(Number.NaN)
  /**
   * The played notes and the marker at a fraction of the overview: the window slides right while the
   * drawing inside it slides back by as much, so the notes stand still. Written only on change.
   */
  const place = (fraction: number): void => {
    if (fraction === placed.current) return
    placed.current = fraction
    if (played.current) played.current.style.transform = `translateX(${(fraction - 1) * 100}%)`
    if (playedNotes.current) playedNotes.current.style.transform = `translateX(${(1 - fraction) * 100}%)`
    if (track.current) track.current.style.transform = `translateX(${fraction * 100}%)`
  }
  const followFraction = (p: number): number => Math.round(progressAt(measures, p) * FOLLOW_STEPS) / FOLLOW_STEPS
  // After every render (a prop change, or a re-render while following: then the live value).
  useLayoutEffect(() => place(follow ? followFraction(follow.get()) : progressAt(measures, position)))
  useEffect(() => {
    if (!follow) return undefined
    const sync = (p: number): void => {
      place(followFraction(p))
      if (occAtPosition(measures, p) !== currentRef.current) setFollowed(p)
    }
    sync(follow.get())
    return follow.subscribe(sync)
  }, [follow, measures])
  const scrub = useRef({ onScrub, onLoopChange, measures })
  scrub.current = { onScrub, onLoopChange, measures }
  /**
   * The pointer drag in progress: a scrub, or a loop edge drag (`base` is the loop when it began;
   * the edge that is not dragged keeps its value from it).
   */
  const drag = useRef<{
    pointer: number
    edge: LoopEdge | null
    base: LoopRange | null
    pending: number | null
    emitted: number | null
    moved: boolean
    /** It began on a mark: without a drag, only the mark counts. */
    onMark: boolean
    frame: number
  } | null>(null)

  useEffect(
    () => () => {
      const d = drag.current
      if (d && d.frame !== 0) cancelAnimationFrame(d.frame)
    },
    [],
  )

  // Following: re-render only when the bar under the position changes.
  const [followed, setFollowed] = useState(() => follow?.get() ?? 0)
  const shownPosition = follow ? followed : position
  const count = measures.length
  const current = occAtPosition(measures, shownPosition)
  const currentRef = useRef(current)
  currentRef.current = current
  const section = count > 0 ? sectionAt(measures, current) : undefined
  const extent = loop
    ? loopExtent(
        measures,
        loop.fromOcc,
        loop.toOcc,
        loop.start ? toNumber(loop.start) : undefined,
        loop.end ? toNumber(loop.end) : undefined,
      )
    : null
  const inactive = disabled || count === 0
  // Entering and leaving Repeat mode (U14): the loop fades and scales in, and out again over the
  // last extent it had.
  const loopPresence = useFadePresence(extent !== null, LOOP_FADE_MS)
  const lastExtent = useRef(extent)
  if (extent) lastExtent.current = extent
  const shownExtent = extent ?? lastExtent.current
  const atStart = shownExtent?.left === 0
  const atEnd = shownExtent !== null && shownExtent.width === 1 - shownExtent.left
  const showHandles =
    onLoopChange !== undefined && !inactive && (loopPresence.phase === 'visible' || loopPresence.phase === 'entering')

  const occAt = (event: PointerEvent): number => {
    const rect = (root.current as HTMLDivElement).getBoundingClientRect()
    return occAtFraction(scrub.current.measures, fractionAt(event.clientX, rect.left, rect.width))
  }

  /** The nearest mark within reach of the pointer. */
  const markAt = (event: PointerEvent): OverviewMark | undefined => {
    if (!marks || !onMark) return undefined
    const rect = (root.current as HTMLDivElement).getBoundingClientRect()
    const x = event.clientX - rect.left
    let nearest: OverviewMark | undefined
    let reach = MARK_REACH_PX
    for (const mark of marks) {
      const away = Math.abs(progressAt(measures, mark.position) * rect.width - x)
      if (away > reach) continue
      nearest = mark
      reach = away
    }
    return nearest
  }

  /** Emits the bar under the pointer: a seek, or the loop with the dragged edge on that bar (once per edge bar). */
  const emit = (occ: number): void => {
    const d = drag.current
    if (!d) return
    if (d.edge && d.base) {
      const next = dragLoopEdge(d.base, d.edge, occ, scrub.current.measures.length - 1)
      const at = d.edge === 'start' ? next.fromOcc : next.toOcc
      if (d.emitted === at) return
      d.emitted = at
      scrub.current.onLoopChange?.(next)
      return
    }
    if (d.emitted === occ) return
    d.emitted = occ
    scrub.current.onScrub(occ)
  }

  const onPointerDown = (event: PointerEvent): void => {
    if (inactive || event.button !== 0 || !root.current) return
    root.current.setPointerCapture?.(event.pointerId)
    const mark = markAt(event)
    drag.current = {
      pointer: event.pointerId,
      edge: null,
      base: null,
      pending: null,
      emitted: mark?.occ ?? null,
      moved: false,
      onMark: mark !== undefined,
      frame: 0,
    }
    // A tap seeks at once; the drag is throttled below.
    if (mark) onMark?.(mark.occ)
    else emit(occAt(event))
  }

  /** A pointer down on a loop handle starts an edge drag instead of a scrub (and never seeks). */
  const onHandleDown = (edge: LoopEdge, event: PointerEvent): void => {
    event.stopPropagation()
    if (inactive || event.button !== 0 || !root.current || !loop) return
    root.current.setPointerCapture?.(event.pointerId)
    // A whole-bar edge already sits on its bar: dragging within it emits nothing. A note-level
    // edge snaps to its bar's barline as soon as the drag moves.
    const at = edge === 'start' ? (loop.start ? null : loop.fromOcc) : loop.end ? null : loop.toOcc
    drag.current = {
      pointer: event.pointerId,
      edge,
      base: loop,
      pending: null,
      emitted: at,
      moved: false,
      onMark: false,
      frame: 0,
    }
  }

  const onHandleKey = (edge: LoopEdge, event: KeyboardEvent): void => {
    // The overview's own keys would seek: a focused handle keeps them.
    if (/^(Arrow(Left|Right|Up|Down)|Home|End)$/u.test(event.key)) event.stopPropagation()
    const dir = event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : 0
    if (dir === 0 || inactive || !loop) return
    event.preventDefault()
    const next = stepLoop(loop, edge, dir, current, count - 1)
    if (next) onLoopChange?.(next)
  }

  const onPointerMove = (event: PointerEvent): void => {
    const d = drag.current
    if (!d || d.pointer !== event.pointerId) return
    d.pending = occAt(event)
    d.moved = true
    if (d.frame === 0) {
      d.frame = requestAnimationFrame(() => {
        d.frame = 0
        if (d.pending !== null) emit(d.pending)
        d.pending = null
      })
    }
  }

  const endDrag = (event: PointerEvent): void => {
    const d = drag.current
    if (!d || d.pointer !== event.pointerId) return
    if (d.frame !== 0) cancelAnimationFrame(d.frame)
    if (event.type === 'pointerup' && (d.moved || (!d.edge && !d.onMark))) emit(occAt(event))
    drag.current = null
  }

  const onKeyDown = (event: KeyboardEvent): void => {
    if (inactive) return
    const last = count - 1
    const target =
      event.key === 'ArrowRight' || event.key === 'ArrowUp'
        ? Math.min(last, current + 1)
        : event.key === 'ArrowLeft' || event.key === 'ArrowDown'
          ? Math.max(0, current - 1)
          : event.key === 'Home'
            ? 0
            : event.key === 'End'
              ? last
              : null
    if (target === null) return
    event.preventDefault()
    if (target !== current) onScrub(target)
  }

  const spoken = count === 0 ? '' : [describe(current, count), section].filter(Boolean).join(', ')
  return (
    <div
      ref={root}
      class={styles.overview}
      data-sections={sectionLayer ? '' : undefined}
      role="slider"
      tabIndex={inactive ? -1 : 0}
      aria-label={msg('Piece overview')}
      aria-orientation="horizontal"
      aria-valuemin={1}
      aria-valuemax={Math.max(1, count)}
      aria-valuenow={count === 0 ? 0 : current + 1}
      aria-valuetext={count === 0 ? msg('No score') : marksText ? `${spoken}. ${marksText}` : spoken}
      aria-disabled={inactive || undefined}
      data-disabled={inactive || undefined}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      onKeyDown={onKeyDown}
    >
      {tickLayer}
      {map ? <div ref={mapLayer} class={styles.map} aria-hidden="true" /> : null}
      <div class={styles.notes} data-looped={extent ? '' : undefined}>
        <Drawing paths={paths} width={width} height={size.height} />
        <div ref={played} class={styles.played}>
          <div ref={playedNotes} class={styles.playedNotes}>
            <Drawing paths={paths} width={width} height={size.height} />
          </div>
        </div>
        {extent && extent.width > 0 ? (
          <div class={styles.loopNotes} style={{ left: `${extent.left * 100}%`, width: `${extent.width * 100}%` }}>
            <div style={{ left: `${(-extent.left / extent.width) * 100}%`, width: `${(1 / extent.width) * 100}%` }}>
              <Drawing paths={paths} width={width} height={size.height} />
            </div>
          </div>
        ) : null}
      </div>
      {sectionLayer}
      {markLayer}
      {loopPresence.mounted && shownExtent ? (
        <div
          class={styles.loop}
          data-testid="overview-loop"
          data-phase={loopPresence.phase}
          data-at-start={atStart || undefined}
          data-at-end={atEnd || undefined}
          style={{ left: `${shownExtent.left * 100}%`, width: `${shownExtent.width * 100}%` }}
        />
      ) : null}
      {showHandles && extent && loop
        ? (['start', 'end'] as const).map((edge) => {
            const occ = edge === 'start' ? loop.fromOcc : loop.toOcc
            const exact = edge === 'start' ? loop.start : loop.end
            const x = edge === 'start' ? extent.left : extent.left + extent.width
            return (
              <div
                key={edge}
                class={styles.handle}
                data-edge={edge}
                data-at-piece-edge={(edge === 'start' ? atStart : atEnd) || undefined}
                data-testid={`overview-loop-${edge}`}
                data-phase={loopPresence.phase}
                role="slider"
                tabIndex={0}
                aria-label={edge === 'start' ? msg('Overview loop start') : msg('Overview loop end')}
                aria-orientation="horizontal"
                aria-valuemin={1}
                aria-valuemax={count}
                aria-valuenow={occ + 1}
                aria-valuetext={exact ? msg('{0}, inside the bar', describe(occ, count)) : describe(occ, count)}
                style={{ left: `${x * 100}%` }}
                onPointerDown={(event) => onHandleDown(edge, event)}
                onKeyDown={(event) => onHandleKey(edge, event)}
              />
            )
          })
        : null}
      <div ref={track} class={styles.markerTrack}>
        <div class={styles.marker} data-testid="overview-marker" />
      </div>
    </div>
  )
}
