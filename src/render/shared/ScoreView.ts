/**
 * What the practice strip (`strip/StripView.ts`) and the portrait page (`page/PageView.ts`) have in
 * common: the elements both draw (cursor, loop controls, mark layers), the learner's note states,
 * the labels, corrections, reminders, Memorize's cover, and the frame that applies them. Each view
 * adds its own geometry: where the cursor and the loop are, how the music moves, and the gestures.
 *
 * Live updates write to mounted nodes only, batched in one requestAnimationFrame (`schedule` →
 * `flush`) and O(changed notes). Nothing is re-engraved.
 */
import type { Rational } from '../../core/music/rational'
import { pianoForStaff } from '../../core/model/score'
import { canvasMeasurer, estimateMeasurer, type TextMeasurer } from '../labels/metrics'
import { partialBars, partialPlaces, type PartialBar } from '../labels/partial'
import { clampRange, sameRange, type LoopRange } from '../strip/loop'
import {
  buildLoopKnots,
  edgeLimits,
  knotAtPosition,
  passageFromKnots,
  passagePositions,
  type LoopKnots,
} from '../strip/snap'
import type { LoopSelectMode, StripOptions, StripStats } from '../strip/StripView'
import type { LabelBox, LabelSpot, PreparedLayout } from '../types'
import {
  CORRECTION_FONT_PX,
  CORRECTION_LEAVE_MS,
  CORRECTION_STAGGER_MS,
  buildCorrection,
  correctionsKey,
  layoutCorrections,
  type CorrectionMark,
} from './corrections'
import type { MemoryCover, MemoryCoverWindow } from './memoryCover'
import { REMINDER_LEAVE_MS, buildReminder, layoutReminders, remindersKey, type ReminderMark } from './reminders'
import type { RespaceRun } from './respace'
import type { MountedSegment, SegmentStore } from './segments'
import type { TimingCue } from './timingCue'

export const SVG_NS = 'http://www.w3.org/2000/svg'
const TARGET = 1
const ACCEPTED = 2
const FLAG_CLASSES: readonly [number, string][] = [
  [TARGET, 'pn-target'],
  [ACCEPTED, 'pn-acc'],
]
export const TAP_SLOP = 8
/**
 * Continuous following (R12): consecutive `smooth: false` calls advancing by at most this many
 * whole notes are one motion (a transport sampled per frame), not seeks.
 */
export const FOLLOW_MAX_STEP = 0.25

interface LabelNode {
  readonly text: SVGTextElement
  leader: SVGLineElement | null
  str: string
  opacity: number
  /** Where it is drawn now. */
  at: LabelSpot | LabelBox
}

const icon = {
  left: '<svg viewBox="0 0 18 30" aria-hidden="true"><path d="M13 4L4 15l9 11" fill="none" stroke="currentColor" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  right:
    '<svg viewBox="0 0 18 30" aria-hidden="true"><path d="M5 4l9 11-9 11" fill="none" stroke="currentColor" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  back: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10 6l-6 6 6 6M4 12h16" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  repeat:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M17 2.5l3 3-3 3M4 11.5v-1a5 5 0 0 1 5-5h11M7 21.5l-3-3 3-3M20 12.5v1a5 5 0 0 1-5 5H4" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
}

export function r2(v: number): number {
  return Math.round(v * 100) / 100
}

/** A new `div` with these classes. */
export function div(doc: Document, cls: string): HTMLDivElement {
  const d = doc.createElement('div')
  d.className = cls
  return d
}

export abstract class ScoreView<Options extends StripOptions = StripOptions> {
  protected readonly layout: PreparedLayout
  protected readonly opts: Options
  protected readonly root: HTMLDivElement
  /** The engraving and everything in its coordinates (layout px), scaled with the zoom. */
  protected readonly content: HTMLDivElement
  protected readonly segLayer: HTMLDivElement
  /** Quiet reminders (`setReminders`): layout px inside the content, under the engraving. */
  protected readonly reminderLayer: HTMLDivElement
  /** Teacher's corrections (`setCorrections`): layout px inside the content, above the notation. */
  protected readonly corrLayer: HTMLDivElement
  protected readonly cursorEl: HTMLDivElement
  protected readonly cursorBar: HTMLDivElement
  protected readonly cursorBtn: HTMLButtonElement
  protected readonly cursorGrip: HTMLDivElement
  protected readonly readoutEl: HTMLDivElement
  protected readonly startHandle: HTMLButtonElement
  protected readonly endHandle: HTMLButtonElement
  protected abstract readonly store: SegmentStore
  protected abstract readonly timingCue: TimingCue

  private readonly flags: Uint8Array
  private readonly dirtyNotes = new Set<number>()
  private readonly lists = new Map<number, ReadonlySet<number>>()
  private readonly marks = new Map<number, SVGEllipseElement>()

  private readonly noteText = new Map<number, string>()
  private readonly noteOpacity: Float32Array
  private readonly visibleOpacityNotes = new Set<number>()
  private readonly dirtyLabels = new Set<number>()
  protected readonly labelNodes = new Map<number, LabelNode>()
  /** Bars whose names move when only some of them show, the names shown in each, and where those are (R22). */
  private readonly partialBars: ReadonlyMap<number, PartialBar>
  private readonly partialShown = new Map<number, string>()
  private readonly labelPlaces = new Map<number, LabelSpot>()
  private visibleLabelIds = new Set<number>()
  protected labelsChanged = true

  protected cursorAction = false
  /** Follow's view (`setBarView`). */
  protected barView = false
  protected readonly reducedMotion =
    typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches
  /** The zoom shown. */
  protected scale = 1
  protected browsing = false
  protected ottavaSpans: number[] = []

  /** Identity of the corrections last asked for; `pendingCorrections` waits for the next frame. */
  private corrKey = ''
  protected pendingCorrections: readonly CorrectionMark[] | null = null
  private corrLeaveTimer: ReturnType<typeof setTimeout> | null = null
  private corrMeasurer: TextMeasurer | null = null
  /** Identity of the reminders last asked for; `pendingReminders` waits for the next frame. */
  private reminderKey = ''
  protected pendingReminders: readonly ReminderMark[] | null = null
  private reminderLeaveTimer: ReturnType<typeof setTimeout> | null = null

  protected loop: LoopRange | null = null
  /** Every place in the score a loop edge can take. */
  protected loopKnots: LoopKnots
  protected cursorDraggable = false
  protected noteTaps = false
  protected loopEditable = true
  protected selectMode: LoopSelectMode = 'off'
  protected tapAnchor: number | null = null

  protected respace: RespaceRun | null = null
  /** Memorize's cover (`setMemoryCover`), built the first time it is asked for. */
  protected memory: MemoryCover | null = null

  protected frame = 0
  protected destroyed = false
  protected resize: ResizeObserver | null = null
  protected readonly cleanup: (() => void)[] = []

  /** Creates the elements both views have; each view puts them in its own places. */
  protected constructor(
    host: HTMLElement,
    layout: PreparedLayout,
    opts: Options,
    classes: { readonly root: string; readonly content: string },
  ) {
    this.layout = layout
    this.opts = opts
    this.flags = new Uint8Array(layout.notes.length)
    this.noteOpacity = new Float32Array(layout.notes.length)
    this.partialBars = partialBars(layout)
    this.loopKnots = buildLoopKnots(layout.occurrences, null)
    const doc = host.ownerDocument

    this.root = div(doc, classes.root)
    // A group, not an img: an img's children are presentational, hiding the score's buttons.
    this.root.setAttribute('role', 'group')
    this.content = div(doc, classes.content)
    this.content.style.width = `${layout.width}px`
    this.content.style.height = `${layout.height}px`
    this.segLayer = div(doc, 'pn-segs')
    this.reminderLayer = div(doc, 'pn-reminders')
    this.reminderLayer.setAttribute('aria-hidden', 'true')
    this.corrLayer = div(doc, 'pn-corrs')
    this.corrLayer.setAttribute('aria-hidden', 'true')

    this.cursorEl = div(doc, 'pn-cursor')
    this.cursorBar = div(doc, 'pn-cursor-bar')
    // A 44 px transparent grip over the bar, live only while the playhead can be dragged (U23).
    const grip = div(doc, 'pn-cursor-grip')
    grip.setAttribute('data-testid', 'cursor-grip')
    // Keyboard: a slider over the snap onsets (arrow keys step notes, Shift bars, Home / End).
    grip.setAttribute('role', 'slider')
    grip.setAttribute('aria-orientation', 'horizontal')
    grip.tabIndex = 0
    grip.toggleAttribute('inert', true)
    this.cursorGrip = grip
    this.readoutEl = div(doc, 'glass pn-cursor-readout')
    this.readoutEl.setAttribute('aria-hidden', 'true')
    this.cursorBtn = this.button('glass pn-cursor-action', icon.repeat)
    this.cursorBtn.toggleAttribute('inert', true)
    // Without a handler the button is never shown, so it is not in the DOM.
    this.cursorEl.append(this.cursorBar, grip, this.readoutEl)
    if (opts.onCursorAction) this.cursorEl.append(this.cursorBtn)

    this.startHandle = this.button('glass pn-loop-ctl pn-handle pn-handle-start', icon.left)
    this.endHandle = this.button('glass pn-loop-ctl pn-handle pn-handle-end', icon.right)
  }

  // ---------------------------------------------------------------- what each view does its own way

  /** One frame: everything asked for since the last one. */
  protected abstract flush(): void
  /** Ends a loop handle's drag without committing it. */
  protected abstract endHandleDrag(): void
  /** Puts a dragged playhead back; nothing to do without a drag. */
  protected abstract cancelCursorDrag(): void
  /** Memorize's cover for this view's staves, in the content. */
  protected abstract buildMemory(): MemoryCover
  /** The loop band over Memorize's cover, or back under the notation. */
  protected abstract raiseLoop(raised: boolean): void
  abstract returnToCurrent(): void

  // ---------------------------------------------------------------- public API

  /**
   * Shows (fading in) or hides the circular action button centered on the cursor bar; pressing it
   * calls `StripOptions.onCursorAction`. Hidden, it is inert (no focus, no accessibility node).
   */
  setCursorAction(visible: boolean): void {
    if (visible === this.cursorAction) return
    this.cursorAction = visible
    this.cursorEl.classList.toggle('pn-action-on', visible)
    this.cursorBtn.toggleAttribute('inert', !visible)
    if (visible) this.schedule()
  }

  /**
   * Follow (DECISIONS U197): the cursor fades away, and the bar the position is in rests in the middle
   * of the stage. The music stands still within a bar and glides when another one is played.
   */
  setBarView(on: boolean): void {
    if (on === this.barView) return
    this.barView = on
    this.root.classList.toggle('pn-bar-view', on)
    this.schedule()
  }

  /** Currently required notes: colored noteheads with a soft halo. */
  setTargets(notes: readonly number[]): void {
    this.setFlag(TARGET, notes)
  }

  /** Notes already played correctly in the current group (kept until the group advances). */
  setAccepted(notes: readonly number[]): void {
    this.setFlag(ACCEPTED, notes)
    if (this.memory) {
      this.memory.setAccepted(notes)
      if (this.memory.dirty) this.schedule()
    }
  }

  /**
   * Memorize: only notation with an onset in [shownFrom, shownTo) shows; the rest of the score is
   * covered by empty staves in the paper's color (`memoryCover.ts`), drawn in score coordinates
   * inside the scaled content, above the notation and its marks and under the loop band and its
   * controls. The strip's pinned opening signatures stay; the page covers each system from after its
   * clef and key. null removes the cover.
   */
  setMemoryCover(cover: MemoryCoverWindow | null): void {
    if (!cover && !this.memory) return
    // A respacing glide's copies of the notes would show over the cover.
    if (cover) this.respace?.cancel()
    if (!this.memory) {
      this.memory = this.buildMemory()
      this.memory.setAccepted([...(this.lists.get(ACCEPTED) ?? [])])
    }
    const m = this.memory
    const was = m.on
    m.set(cover)
    if (!m.dirty) return
    if (was !== m.on) {
      this.root.classList.toggle('pn-memory', m.on)
      // The loop band shows over the cover, its outline and tint never the notes beneath.
      this.raiseLoop(cover !== null)
    }
    this.schedule()
  }

  /**
   * A teacher's corrections after an attempt: a red-pen ring around each mark's notes, with its
   * text when the mistake keeps happening (U190), on a layer that scrolls and zooms with the notation. Built once, in the next
   * frame, fading in left to right; the previous marks fade out. `[]` clears them. The same marks
   * again are a no-op. Never takes pointer events.
   */
  setCorrections(marks: readonly CorrectionMark[]): void {
    const key = correctionsKey(marks)
    if (key === this.corrKey) return
    this.corrKey = key
    this.pendingCorrections = marks
    this.schedule()
  }

  /**
   * Quiet reminders at recent trouble spots: a highlighter swipe behind each place's noteheads, on
   * a layer under the engraving that scrolls and zooms with the notation. Built once in the next
   * frame; `[]` clears them. The same marks again are a no-op. Never takes pointer events.
   */
  setReminders(marks: readonly ReminderMark[]): void {
    const key = remindersKey(marks)
    if (key === this.reminderKey) return
    this.reminderKey = key
    this.pendingReminders = marks
    this.schedule()
  }

  /** Ottava spans to emphasize (red, bold outline); an offscreen label gets a reminder at the cursor. */
  setOttavaEmphasis(spans: readonly number[]): void {
    const next = [...new Set(spans)].filter((s) => this.layout.ottavas[s]).sort((a, b) => a - b)
    if (next.length === this.ottavaSpans.length && next.every((s, i) => s === this.ottavaSpans[i])) return
    const prev = this.ottavaSpans
    this.ottavaSpans = next
    for (const seg of this.store.mounted.values()) {
      for (const s of prev) if (!next.includes(s)) seg.ottava.get(s)?.forEach((el) => el.classList.remove('pn-ott-on'))
      for (const s of next) seg.ottava.get(s)?.forEach((el) => el.classList.add('pn-ott-on'))
    }
    this.schedule()
  }

  /** Label text per note index (from core/naming). Notes missing from the map have no text. */
  setLabels(texts: ReadonlyMap<number, string>): void {
    for (const n of this.noteText.keys()) if (!texts.has(n)) this.touchNoteLabel(n)
    for (const [n, t] of texts) if (this.noteText.get(n) !== t) this.touchNoteLabel(n)
    this.noteText.clear()
    for (const [n, t] of texts) if (t) this.noteText.set(n, t)
    this.schedule()
  }

  /**
   * Label opacity per note (0..1, already eased by the caller; missing = 0). Callable every frame:
   * style writes only, nodes stay mounted (keeping their reserved space) until opacity reaches 0.
   */
  setLabelOpacity(opacity: ReadonlyMap<number, number>): void {
    for (const n of this.visibleOpacityNotes) {
      if (!opacity.has(n)) {
        this.noteOpacity[n] = 0
        this.touchNoteLabel(n)
      }
    }
    this.visibleOpacityNotes.clear()
    for (const [n, v] of opacity) {
      if (n < 0 || n >= this.noteOpacity.length) continue
      const o = v > 0 ? Math.min(1, v) : 0
      if (this.noteOpacity[n] !== Math.fround(o)) {
        this.noteOpacity[n] = o
        this.touchNoteLabel(n)
      }
      if (o > 0) this.visibleOpacityNotes.add(n)
    }
    if (this.dirtyLabels.size) this.schedule()
  }

  /** Shows a passage (whole boundary bars, or note-level edges inside them) or clears it. */
  setLoop(range: LoopRange | null): void {
    const r = range ? clampRange(range, this.layout.occurrences.length) : null
    if (sameRange(r, this.loop)) return
    // A handle held meanwhile was editing the old loop: its drag ends without committing.
    this.endHandleDrag()
    this.loop = r
    this.schedule()
  }

  /**
   * Lets the playhead be dragged onto a note (U23): a drag that starts on the cursor bar (not on
   * its action button) moves it, snapping to the snap onsets, scrolling near the view's edges,
   * with a bar/beat readout; release calls `onCursorSeek`. Off while something plays.
   */
  setCursorDraggable(enabled: boolean): void {
    if (enabled === this.cursorDraggable) return
    this.cursorDraggable = enabled
    this.cursorEl.classList.toggle('pn-cursor-draggable', enabled)
    // Inert while off: no focus stop, no accessibility node (losing focus here is intended).
    this.cursorGrip.toggleAttribute('inert', !enabled)
    if (!enabled) this.cancelCursorDrag()
  }

  /**
   * A tap lands on the tapped bar's note nearest the finger (`onCursorSeek`, U177) instead of the
   * bar's start (`onSeekRequest`). On while paused, Repeat mode included.
   */
  setNoteTaps(enabled: boolean): void {
    this.noteTaps = enabled
  }

  /** 'tap': the next tap picks the first measure, the following tap the last. */
  setLoopSelectMode(mode: LoopSelectMode): void {
    if (mode === this.selectMode) return
    this.selectMode = mode
    this.tapAnchor = null
    this.opts.onLoopSelectModeChange?.(mode)
  }

  zoom(): number {
    return this.scale
  }

  isBrowsing(): boolean {
    return this.browsing
  }

  /** Browsing only looks elsewhere: the cursor stays on its note (U151), so no other position is under it. */
  browsedPosition(): Rational | null {
    return null
  }

  /**
   * Follow (DECISIONS U197): there is no cursor to come back to, so the bar that browsing brought to the
   * middle is where the learner goes on. Null: nothing is browsed, or the bar being played is still in sight.
   */
  browsedBar(): number | null {
    return null
  }

  /** Notes whose labels are currently visible in the viewport. */
  visibleLabels(): number[] {
    const out: number[] = []
    for (const id of this.visibleLabelIds) out.push(...this.layout.labels[id]!.notes)
    return out.sort((a, b) => a - b)
  }

  stats(): StripStats {
    return {
      segments: this.layout.segments.length,
      mountedSegments: this.store.mounted.size,
      mountedNodes: this.store.mountedNodes(),
      cachedSegments: this.store.cachedCount(),
      cachedBytes: this.store.cachedBytes(),
      labelNodes: this.labelNodes.size,
      parsedSegments: this.store.parsed,
      domNodes: this.root.getElementsByTagName('*').length,
    }
  }

  /**
   * Applies pending changes now, from inside the caller's own animation frame (the practice
   * session's frame): a change made in a rAF callback would otherwise wait for the view's rAF in
   * the next frame, one frame (~17 ms) late. No forced style read; nothing to do when idle.
   */
  flushFrame(): void {
    if (!this.frame || this.destroyed) return
    cancelAnimationFrame(this.frame)
    this.frame = 0
    this.flush()
  }

  /** A replacement waits for an active glide instead of snapping its slices to their end. */
  whenRespaced(): Promise<void> {
    return this.respace?.finished ?? Promise.resolve()
  }

  /** Hides the labels (they fade) while a respaced engraving is being prepared to show them. */
  holdLabels(on: boolean): void {
    this.root.classList.toggle('pn-labels-held', on)
  }

  destroy(): void {
    this.destroyed = true
    this.respace?.cancel()
    if (this.frame) cancelAnimationFrame(this.frame)
    if (this.corrLeaveTimer) clearTimeout(this.corrLeaveTimer)
    if (this.reminderLeaveTimer) clearTimeout(this.reminderLeaveTimer)
    this.resize?.disconnect()
    for (const off of this.cleanup) off()
    this.store.destroy()
    this.timingCue.destroy()
    this.memory?.destroy()
  }

  // ---------------------------------------------------------------- frame

  protected schedule(): void {
    if (this.frame || this.destroyed) return
    this.frame = requestAnimationFrame(() => {
      this.frame = 0
      this.flush()
    })
  }

  // ---------------------------------------------------------------- notes

  private setFlag(flag: number, notes: readonly number[]): void {
    const next = new Set(notes.filter((n) => n >= 0 && n < this.flags.length))
    const prev = this.lists.get(flag) ?? new Set<number>()
    for (const n of prev) {
      if (!next.has(n)) {
        this.flags[n]! &= ~flag
        this.dirtyNotes.add(n)
      }
    }
    for (const n of next) {
      if (!prev.has(n)) {
        this.flags[n]! |= flag
        this.dirtyNotes.add(n)
      }
    }
    this.lists.set(flag, next)
    if (this.dirtyNotes.size) this.schedule()
  }

  protected applyNotes(): void {
    if (!this.dirtyNotes.size) return
    const mounted = this.store.mounted
    for (const n of this.dirtyNotes) {
      const g = this.layout.notes[n]
      if (!g) continue
      const own = this.store.segmentOfOcc(g.occ)
      const seg = mounted.get(own)
      if (seg) this.paintNote(seg, n)
      // PF6 copies a measure into a neighbor it reaches into (strip only): the copied notehead shows
      // the state too.
      for (const i of [own - 1, own + 1]) {
        const copy = mounted.get(i)
        if (copy?.heads.has(n)) this.paintNote(copy, n)
      }
    }
    this.dirtyNotes.clear()
  }

  /** Whether `seg` owns note `n` (holds its measure) rather than a copy of its notehead. */
  private owns(seg: MountedSegment, n: number): boolean {
    const g = this.layout.notes[n]
    return !!g && this.store.segmentOfOcc(g.occ) === seg.index
  }

  /**
   * Note classes on the owner's or a copy's notehead, with the halo or ring in the owning segment.
   */
  private paintNote(seg: MountedSegment, n: number): void {
    const f = this.flags[n]!
    const head = seg.heads.get(n)
    if (head) for (const [bit, cls] of FLAG_CLASSES) head.classList.toggle(cls, (f & bit) !== 0)
    if (!this.owns(seg, n)) return
    const markCls = f & ACCEPTED ? 'pn-ring' : f & TARGET ? 'pn-halo' : ''
    let mark = this.marks.get(n)
    if (!markCls) {
      if (mark) {
        mark.remove()
        this.marks.delete(n)
      }
      return
    }
    const g = this.layout.notes[n]!
    if (!mark) {
      mark = seg.marks.ownerDocument.createElementNS(SVG_NS, 'ellipse')
      mark.setAttribute('cx', String(r2(g.head.x + g.head.w / 2)))
      mark.setAttribute('cy', String(r2(g.head.y + g.head.h / 2)))
      mark.setAttribute('rx', String(r2(g.head.w * 0.5 + 4)))
      mark.setAttribute('ry', String(r2(g.head.h * 0.5 + 3.5)))
      seg.marks.append(mark)
      this.marks.set(n, mark)
    }
    if (mark.getAttribute('class') !== markCls) mark.setAttribute('class', markCls)
  }

  protected onAttached(seg: MountedSegment): void {
    for (const n of seg.heads.keys()) this.paintNote(seg, n)
    for (const [s, els] of seg.ottava) {
      const on = this.ottavaSpans.includes(s)
      els.forEach((el) => el.classList.toggle('pn-ott-on', on))
    }
    for (let id = seg.data.labelStart; id < seg.data.labelEnd; id++) this.paintLabel(seg, id)
    this.labelsChanged = true
  }

  protected onDetaching(seg: MountedSegment): void {
    for (const n of seg.heads.keys()) {
      const m = this.marks.get(n)
      // Only the owner's marks: a copied notehead's note keeps its mark in the owning segment.
      if (m && m.parentNode === seg.marks) {
        m.remove()
        this.marks.delete(n)
      }
    }
    for (let id = seg.data.labelStart; id < seg.data.labelEnd; id++) {
      const node = this.labelNodes.get(id)
      if (!node) continue
      node.text.remove()
      node.leader?.remove()
      this.labelNodes.delete(id)
    }
    this.labelsChanged = true
  }

  // ---------------------------------------------------------------- labels

  private touchNoteLabel(n: number): void {
    const label = this.layout.notes[n]?.label
    if (label !== undefined && label >= 0) this.dirtyLabels.add(label)
  }

  /** Where a label is now: its usual place, or its own when only part of its chord is named. */
  protected labelPlace(id: number): LabelSpot | LabelBox {
    return this.labelPlaces.get(id) ?? this.layout.labels[id]!
  }

  /** Settles the bars among `dirtyLabels` again where other names show than before (R22). */
  private placePartial(): void {
    if (!this.partialBars.size) return
    const bars = new Set<number>()
    for (const id of this.dirtyLabels) bars.add(this.layout.labels[id]!.occ)
    for (const occ of bars) {
      const bar = this.partialBars.get(occ)
      if (!bar) continue
      const shown = new Set<number>()
      for (const label of bar.labels) {
        const { text, opacity } = this.labelState(label)
        if (opacity > 0 && text) shown.add(label.id)
      }
      const key = [...shown].join()
      if (key === this.partialShown.get(occ)) continue
      this.partialShown.set(occ, key)
      const places = partialPlaces(bar, (id) => shown.has(id))
      for (const { id } of bar.labels) {
        const place = places.get(id)
        if (place === this.labelPlaces.get(id)) continue
        if (place) this.labelPlaces.set(id, place)
        else this.labelPlaces.delete(id)
        this.dirtyLabels.add(id)
      }
    }
  }

  private labelState(label: LabelBox): { text: string; opacity: number } {
    let text = ''
    let opacity = 0
    for (const n of label.notes) {
      const o = this.noteOpacity[n] ?? 0
      if (o > opacity) opacity = o
      if (!text) text = this.noteText.get(n) ?? ''
    }
    return { text, opacity }
  }

  protected applyLabels(): void {
    if (!this.dirtyLabels.size) return
    this.placePartial()
    for (const id of this.dirtyLabels) {
      const label = this.layout.labels[id]
      if (!label) continue
      const seg = this.store.mounted.get(this.store.segmentOfOcc(label.occ))
      if (seg) this.paintLabel(seg, id)
    }
    this.dirtyLabels.clear()
    this.labelsChanged = true
  }

  private paintLabel(seg: MountedSegment, id: number): void {
    const label = this.layout.labels[id]!
    const at = this.labelPlace(id)
    const { text, opacity } = this.labelState(label)
    let node = this.labelNodes.get(id)
    if (opacity <= 0 || !text) {
      if (node) {
        node.text.remove()
        node.leader?.remove()
        this.labelNodes.delete(id)
      }
      return
    }
    if (!node) {
      const doc = seg.labels.ownerDocument
      const t = doc.createElementNS(SVG_NS, 'text')
      t.setAttribute('class', 'pn-label')
      t.setAttribute('font-size', String(this.layout.params.labelFontPx))
      t.setAttribute('data-h', label.hand)
      if (this.layout.staves.length === 4) t.setAttribute('data-piano', String(pianoForStaff(label.staff)))
      seg.labels.append(t)
      node = { text: t, leader: null, str: '', opacity: -1, at }
      this.labelNodes.set(id, node)
      this.drawLabelAt(node, at)
    } else if (node.at !== at) this.drawLabelAt(node, at)
    if (node.str !== text) {
      node.text.textContent = text
      node.str = text
    }
    if (node.opacity !== opacity) {
      const v = opacity >= 1 ? '' : String(Math.round(opacity * 1000) / 1000)
      node.text.style.opacity = v
      if (node.leader) node.leader.style.opacity = v
      node.opacity = opacity
    }
  }

  private drawLabelAt(node: LabelNode, at: LabelSpot | LabelBox): void {
    node.at = at
    node.text.setAttribute('x', String(at.tx))
    node.text.setAttribute('y', String(at.ty))
    if (at.anchor === 'start') node.text.removeAttribute('text-anchor')
    else node.text.setAttribute('text-anchor', at.anchor)
    if (!at.leader) {
      node.leader?.remove()
      node.leader = null
      return
    }
    if (!node.leader) {
      node.leader = node.text.ownerDocument.createElementNS(SVG_NS, 'line')
      node.leader.setAttribute('class', 'pn-leader')
      node.leader.style.opacity = node.text.style.opacity
      node.text.before(node.leader)
    }
    at.leader.forEach((v, i) => node.leader!.setAttribute(['x1', 'y1', 'x2', 'y2'][i]!, String(v)))
  }

  /** `ids` are the labels in the viewport now: the ones that came in count as seen (assistance tracking). */
  protected labelsInView(ids: Set<number>): void {
    const added: number[] = []
    for (const id of ids) if (!this.visibleLabelIds.has(id)) added.push(...this.layout.labels[id]!.notes)
    this.visibleLabelIds = ids
    if (added.length) this.opts.onVisibleLabels?.(added.sort((a, b) => a - b))
  }

  // ---------------------------------------------------------------- corrections and reminders

  /**
   * Replaces the corrections: the shown ones fade out (removed on `animationend` or by a
   * fallback timer), the new ones are built once and fade in, staggered left to right.
   */
  protected applyCorrections(): void {
    const marks = this.pendingCorrections ?? []
    this.pendingCorrections = null
    const leaving = [...this.corrLayer.children].filter((el) => !el.classList.contains('pn-corr-leave'))
    for (const el of leaving) {
      ;(el as SVGElement).style.animationDelay = ''
      el.classList.add('pn-corr-leave')
    }
    if (leaving.length) {
      if (this.corrLeaveTimer) clearTimeout(this.corrLeaveTimer)
      this.corrLeaveTimer = setTimeout(() => {
        this.corrLeaveTimer = null
        for (const el of [...this.corrLayer.querySelectorAll('.pn-corr-leave')]) el.remove()
      }, CORRECTION_LEAVE_MS)
    }
    const doc = this.root.ownerDocument
    const measurer = (this.corrMeasurer ??= canvasMeasurer(doc) ?? estimateMeasurer)
    layoutCorrections(this.layout, marks, measurer, { fontPx: CORRECTION_FONT_PX, words: 'repeats' }).forEach(
      (shape, i) => {
        const delay = !this.reducedMotion && i > 0 ? i * CORRECTION_STAGGER_MS : 0
        this.corrLayer.append(buildCorrection(doc, shape, this.layout.top, delay))
      },
    )
  }

  /**
   * Replaces the reminders: shown ticks fade out (removed immediately under reduced motion, or on
   * `animationend` / fallback timer), and new ones are built once without stagger.
   */
  protected applyReminders(): void {
    const marks = this.pendingReminders ?? []
    this.pendingReminders = null
    const leaving = [...this.reminderLayer.children].filter((el) => !el.classList.contains('pn-reminder-leave'))
    if (this.reducedMotion) {
      for (const el of [...this.reminderLayer.children]) el.remove()
    } else if (leaving.length) {
      for (const el of leaving) el.classList.add('pn-reminder-leave')
      if (this.reminderLeaveTimer) clearTimeout(this.reminderLeaveTimer)
      this.reminderLeaveTimer = setTimeout(() => {
        this.reminderLeaveTimer = null
        for (const el of [...this.reminderLayer.querySelectorAll('.pn-reminder-leave')]) el.remove()
      }, REMINDER_LEAVE_MS)
    }
    const doc = this.root.ownerDocument
    for (const shape of layoutReminders(this.layout, marks)) {
      this.reminderLayer.append(buildReminder(doc, shape, this.layout.top))
    }
  }

  // ---------------------------------------------------------------- input

  private button(cls: string, html: string): HTMLButtonElement {
    const b = this.root.ownerDocument.createElement('button')
    b.type = 'button'
    b.className = cls
    b.innerHTML = html
    return b
  }

  /** The "Return to current position" button shown while browsing, unless the owner has its own. */
  protected addReturnButton(): void {
    if (this.opts.returnButton === false) return
    const ret = this.button(
      'glass pn-score-action pn-return',
      `${icon.back}<span></span><span class="pn-return-short"></span>`,
    )
    ret.addEventListener('click', () => this.returnToCurrent())
    this.root.append(ret)
  }

  protected on<K extends keyof HTMLElementEventMap>(
    el: HTMLElement,
    type: K,
    fn: (e: HTMLElementEventMap[K]) => void,
    opts?: AddEventListenerOptions,
  ): void {
    el.addEventListener(type, fn as EventListener, opts)
    this.cleanup.push(() => el.removeEventListener(type, fn as EventListener, opts))
  }

  /** The loop with one edge moved to loop knot `k`; the other edge stays exactly where it was. */
  protected withEdge(loop: LoopRange, which: 'start' | 'end', k: number): LoopRange {
    const K = this.loopKnots
    if (which === 'start') {
      const p = passageFromKnots(K, k, Math.min(k + 1, K.pos.length - 1))
      return {
        fromOcc: Math.min(p.fromOcc, loop.toOcc),
        toOcc: loop.toOcc,
        ...(p.start ? { start: p.start } : {}),
        ...(loop.end ? { end: loop.end } : {}),
      }
    }
    const exact = K.exact[k] ?? null
    const toOcc = exact ? K.occ[k]! : K.occ[k]! - 1
    return {
      fromOcc: loop.fromOcc,
      toOcc: Math.max(loop.fromOcc, toOcc),
      ...(loop.start ? { start: loop.start } : {}),
      ...(exact ? { end: exact } : {}),
    }
  }

  /** Arrow keys move an edge to the next note (Shift: the next barline), on the page across systems too. */
  protected handleKey(e: KeyboardEvent, which: 'start' | 'end'): void {
    if (!this.loop || !this.loopEditable) return
    const step = e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : 0
    if (!step) return
    e.preventDefault()
    const K = this.loopKnots
    const { start, end } = passagePositions(this.layout.occurrences, this.loop)
    const limits = edgeLimits(K, which, which === 'start' ? end : start)
    if (!limits) return
    let k = knotAtPosition(K.pos, which === 'start' ? start : end) + step
    if (e.shiftKey) while (k > limits.lo && k < limits.hi && K.exact[k] !== null) k += step
    k = Math.min(limits.hi, Math.max(limits.lo, k))
    const next = clampRange(this.withEdge(this.loop, which, k), this.layout.occurrences.length)
    if (sameRange(next, this.loop)) return
    this.loop = next
    this.schedule()
    this.opts.onLoopChange?.(next)
  }
}
