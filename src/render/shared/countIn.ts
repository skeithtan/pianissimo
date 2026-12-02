/**
 * Keep time's count-in on the score: the cursor runs up to the passage start at the music's pace,
 * everything but the first bar dims (a spotlight, under the cursor, which stays at full strength
 * over the dimmed notes it crosses), and dots fly in over the first note and count the clicks
 * left, karaoke style. The session drives them per frame (`setCountIn`); the views draw them.
 */
import type { CursorPath } from '../strip/cursorPath'
import { occAtPosition } from '../strip/scroll'
import { loopEdgeX } from '../strip/snap'
import type { OccurrenceGeometry } from '../types'
import { CUE_HEIGHT } from './timingCue'

/** What the session shows during a count-in (`StripSink.setCountIn`). */
export interface CountInShown {
  /** The passage start (whole notes): where the cursor is on the downbeat. */
  readonly start: number
  /** Whole notes the music would move in the whole count-in at its pace: the longest run-up. */
  readonly span: number
  /** How far through the count-in, 0 to 1. */
  readonly progress: number
  /** Clicks in the count-in. */
  readonly beats: number
  /** Clicks still to come, the current one included: the dots shown. */
  readonly remaining: number
}

/**
 * The cursor's x on the start's line (`path`), `back` whole notes before `start`: along the line,
 * then before its first note on at the pace there, never left of `minX` (a page system's left
 * edge; the strip has empty paper before its music).
 */
export function runUpX(path: CursorPath, start: number, back: number, minX: number): number {
  const pos = start - back
  const first = path.firstPosition
  if (pos >= first) return path.smoothAt(pos)
  return Math.max(minX, path.at(first) - (first - pos) * path.firstSlope)
}

/** The run-up cursor's x at the count-in's `progress`. */
export function runUp(path: CursorPath, c: CountInShown, minX: number): number {
  const p = Math.min(1, Math.max(0, c.progress))
  return runUpX(path, c.start, c.span * (1 - p), minX)
}

/** The cursor's glide from where it was to the run-up's start (ms). */
export const RUN_UP_ENTER_MS = 360

/**
 * The cursor's x `elapsed` ms into the run-up: from `from` (where it was) it eases onto the run-up
 * at `x` over `RUN_UP_ENTER_MS`, then follows it exactly.
 */
export function enterRunUp(from: number, x: number, elapsed: number): number {
  const k = elapsed / RUN_UP_ENTER_MS
  if (!(k < 1) || !Number.isFinite(from)) return x
  const e = 1 - (1 - Math.max(0, k)) ** 3
  return from + (x - from) * e
}

/**
 * The first bar's span (layout x) from the passage `start`: to its barline, or to the loop's end
 * (`end`, whole notes) when the loop ends inside it. Note-level edges sit where the loop band's do.
 */
export function firstBarX(
  occurrences: readonly OccurrenceGeometry[],
  start: number,
  end: number | null,
): { x0: number; x1: number } {
  const x0 = loopEdgeX(occurrences, start)
  const bar = occurrences[occAtPosition(occurrences, start)]
  if (!bar) return { x0, x1: x0 }
  const barEnd = bar.start + bar.duration
  const x1 = end !== null && end < barEnd - 1e-9 ? loopEdgeX(occurrences, end) : bar.x1
  return { x0, x1: Math.max(x0, x1) }
}

/** The lit box's least width on screen (px): a short first bar, or a start late in it, is no sliver. */
export const SPOT_MIN_WIDTH = 200
/** The lit box reaches this far past the bar on every side (px); its feathered edge is inside. */
export const SPOT_PAD = 18
/** How long the dimming takes to lift after the downbeat (ms; the CSS fade, with a margin). */
export const SPOT_FADE_MS = 400

/**
 * The spotlight: everything outside a box dims toward the paper. The box is the element; its huge
 * spread shadow is the dimming and an inset shadow feathers its edge, so it moves by transform only.
 * Views put it under the cursor, which stays at full strength.
 */
export class CountInSpot {
  private readonly el: HTMLDivElement
  private on = false
  private size = ''
  private at = ''

  constructor(parent: HTMLElement, before: Element | null) {
    this.el = parent.ownerDocument.createElement('div')
    this.el.className = 'pn-count-spot'
    this.el.setAttribute('aria-hidden', 'true')
    parent.insertBefore(this.el, before)
  }

  /** Dims (fading) or lifts the dimming; true when it changed. */
  set(on: boolean): boolean {
    if (on === this.on) return false
    this.on = on
    this.el.toggleAttribute('data-on', on)
    return true
  }

  get shown(): boolean {
    return this.on
  }

  /** The lit box in the parent's px. */
  place(x0: number, y0: number, x1: number, y1: number): void {
    const size = `${Math.round(x1 - x0)}x${Math.round(y1 - y0)}`
    if (size !== this.size) {
      this.size = size
      this.el.style.width = `${Math.round(x1 - x0)}px`
      this.el.style.height = `${Math.round(y1 - y0)}px`
    }
    const at = `translate3d(${Math.round(x0)}px, ${Math.round(y0)}px, 0)`
    if (at !== this.at) {
      this.at = at
      this.el.style.transform = at
    }
  }

  destroy(): void {
    this.el.remove()
  }
}

const DOT = 12
const DOT_GAP = 9
const PAD = 10
const BUBBLE_H = 28
const TAIL = 6
const EDGE = 8
/** The fly-in: from three times the size in the middle of the score to its place (ms). */
const FLY_MS = 700
const FLY_SCALE = 3

const reducedMotion = (): boolean =>
  typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches

/**
 * The clicks left as dots in a small bubble in the cue row, its tail and last dot over the first
 * note: it flies in from the middle of the score, then one dot goes out per click and the bubble
 * closes in on the note; the last goes on the downbeat. Decorative (`aria-hidden`): the screen's
 * count-in status speaks the beats.
 */
export class CountInDots {
  private readonly el: HTMLDivElement
  private readonly body: HTMLDivElement
  private readonly row: HTMLDivElement
  private dots: HTMLSpanElement[] = []
  private beats = 0
  private remaining = -1
  private on = false
  /** The fly-in waits for the bubble's first place. */
  private flyPending = false
  /** The bubble's right edge and top, and the tail's distance from that edge (px). */
  private x = NaN
  private y = NaN
  private tail = NaN

  constructor(layer: HTMLElement) {
    const doc = layer.ownerDocument
    this.el = doc.createElement('div')
    this.el.className = 'pn-count-in'
    this.el.dataset.testid = 'count-in-dots'
    this.el.setAttribute('aria-hidden', 'true')
    this.el.style.height = `${BUBBLE_H}px`
    this.body = doc.createElement('div')
    this.body.className = 'pn-count-in-body'
    this.row = doc.createElement('div')
    this.row.className = 'pn-count-in-dots'
    this.body.append(this.row)
    this.el.append(this.body)
    layer.append(this.el)
  }

  /** The beats and those left; null hides the bubble (it fades out). True when something changed. */
  set(count: { readonly beats: number; readonly remaining: number } | null): boolean {
    const on = count !== null && count.beats > 0
    let changed = on !== this.on
    if (changed) {
      this.on = on
      this.el.toggleAttribute('data-on', on)
      if (on) {
        this.x = NaN
        this.flyPending = !reducedMotion()
      }
    }
    if (!count || !on) return changed
    if (count.beats !== this.beats) {
      this.beats = count.beats
      this.remaining = -1
      const doc = this.el.ownerDocument
      this.dots = Array.from({ length: count.beats }, () => {
        const d = doc.createElement('span')
        d.className = 'pn-count-in-dot'
        return d
      })
      this.row.replaceChildren(...this.dots)
      this.x = NaN
      changed = true
    }
    const remaining = Math.max(0, Math.min(this.beats, count.remaining))
    if (remaining !== this.remaining) {
      this.remaining = remaining
      // Left to right: the dot over the first note goes last.
      this.dots.forEach((d, i) => d.toggleAttribute('data-done', i < this.beats - remaining))
      changed = true
    }
    return changed
  }

  get visible(): boolean {
    return this.on
  }

  /**
   * `startX`: the first note's screen x; `width`, `height`: the viewport's; `rowY`: the cue row's
   * top (`TimingCue.rowY`). The bubble ends just past its last dot, over `startX`, and its full
   * width keeps inside the viewport; the tail stays over the note.
   */
  place(startX: number, width: number, height: number, rowY: number): void {
    if (!this.on || !Number.isFinite(startX)) return
    const w = 2 * PAD + this.beats * DOT + Math.max(0, this.beats - 1) * DOT_GAP
    const x = Math.round(Math.max(EDGE + w, Math.min(startX + DOT / 2 + PAD, width - EDGE)))
    const y = Math.round(rowY + (CUE_HEIGHT - BUBBLE_H - TAIL) / 2)
    const tail = Math.round(Math.max(PAD, Math.min(w - PAD, x - startX)))
    if (x !== this.x || y !== this.y) {
      this.x = x
      this.y = y
      this.el.style.transform = `translate3d(${x}px, ${y}px, 0)`
    }
    if (tail !== this.tail) {
      this.tail = tail
      this.el.style.setProperty('--pn-count-tail', `${tail}px`)
    }
    if (this.flyPending) {
      this.flyPending = false
      this.flyIn(Math.round(width / 2 - (x - w / 2)), Math.round(height / 2 - (y + BUBBLE_H / 2)))
    }
  }

  /**
   * From the middle of the score (`dx`, `dy` from its place), large, it is already moving when it
   * starts to show: it fades in over the first third of one decelerating flight, never still.
   */
  private flyIn(dx: number, dy: number): void {
    this.body.animate?.(
      [
        {
          transform: `translate(${dx}px, ${dy}px) scale(${FLY_SCALE})`,
          opacity: 0,
          easing: 'cubic-bezier(0.2, 0.6, 0.3, 1)',
        },
        { opacity: 1, offset: 0.35 },
        { transform: 'none', opacity: 1 },
      ],
      { duration: FLY_MS },
    )
  }

  destroy(): void {
    this.el.remove()
  }
}
