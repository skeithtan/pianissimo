import { effect } from '@preact/signals'
import { msg, messageLanguage } from '../../i18n/messages'
import type { TimingDirection } from '../../core/model/practice'

const WIDTH = 158
/** The cue row's height (px): other badges in the row center on it (`rowY`). */
export const CUE_HEIGHT = 36
const HEIGHT = CUE_HEIGHT
const EDGE = 8
const GAP = 8
const RESERVED_ROW_Y = -HEIGHT - 2

/**
 * A badge above the music that tracks the playhead horizontally. The direction is written on the
 * badge and on the cursor bar only (`data-direction`, `data-timing`), never on an ancestor of the
 * score: a change restyles those two elements, not every mounted note. The pill is glass in the
 * direction's own hue (U196) and keeps its word and hue (`data-hue`) while it fades out.
 */
export class TimingCue {
  private readonly frame: HTMLDivElement
  /** The screen-space layer above the music the cue sits in (the count-in shares it). */
  readonly layer: HTMLDivElement
  private readonly bubble: HTMLDivElement
  private readonly label: HTMLSpanElement
  private readonly cursor: HTMLElement
  private readonly stopLanguage: () => void
  private enabled = false
  private direction: TimingDirection | null = null
  /** The last place the view reported (`place`), kept while hidden; NaN before the first. */
  private cursorX = NaN
  private width = NaN
  private cueY = 0
  private x = NaN
  private y = NaN

  /** `cursor`: the playhead bar, tinted while a cue shows (U119). */
  constructor(host: HTMLElement, score: HTMLElement, cursor: HTMLElement) {
    const doc = host.ownerDocument
    this.cursor = cursor
    this.frame = doc.createElement('div')
    this.frame.className = 'pn-score-viewport'
    const layer = doc.createElement('div')
    layer.className = 'pn-timing-layer'
    this.layer = layer
    layer.setAttribute('role', 'status')
    this.bubble = doc.createElement('div')
    this.bubble.className = 'glass pn-timing-cue'
    this.bubble.dataset.testid = 'timing-cue'
    this.bubble.style.width = `${WIDTH}px`
    this.bubble.style.height = `${HEIGHT}px`
    const signal = doc.createElement('span')
    signal.className = 'pn-timing-signal'
    signal.setAttribute('aria-hidden', 'true')
    const arrows = doc.createElement('span')
    arrows.className = 'pn-timing-chevrons'
    // Three positions are visible and the fourth lets the track loop as it slides.
    for (let i = 0; i < 4; i++) {
      const chevron = doc.createElement('span')
      chevron.className = 'pn-timing-chevron'
      arrows.append(chevron)
    }
    signal.append(arrows)
    this.label = doc.createElement('span')
    this.label.className = 'pn-timing-label'
    this.bubble.append(signal, this.label)
    // Faded out: empty again, so the next cue is announced even when it is the same one.
    this.bubble.addEventListener('transitionend', () => {
      if (this.direction === null) this.label.textContent = ''
    })
    layer.append(this.bubble)
    this.frame.append(score, layer)
    host.append(this.frame)
    this.stopLanguage = effect(() => {
      messageLanguage()
      this.updateText()
    })
  }

  set(direction: TimingDirection | null, enabled: boolean): boolean {
    const layoutChanged = enabled !== this.enabled
    if (layoutChanged) {
      this.enabled = enabled
      this.frame.toggleAttribute('data-timing-enabled', enabled)
    }
    if (direction === this.direction) return layoutChanged
    const appearing = this.direction === null
    this.direction = direction
    if (direction === null) {
      delete this.bubble.dataset.direction
      delete this.cursor.dataset.timing
    } else {
      // In place before it is painted: at the view's last reported place, or hidden until the first.
      if (appearing) this.apply()
      this.bubble.dataset.direction = this.bubble.dataset.hue = direction
      this.cursor.dataset.timing = direction
    }
    this.updateText()
    return true
  }

  private updateText(): void {
    const [rushing, dragging] = [msg('Rushing'), msg('Dragging')]
    if (this.direction !== null) this.label.textContent = this.direction === 'rushing' ? rushing : dragging
  }

  get visible(): boolean {
    return this.direction !== null
  }

  get active(): boolean {
    return this.enabled
  }

  /** The top of the cue's row as last placed (`place`), px from the layer's top. */
  get rowY(): number {
    return this.cueY
  }

  /**
   * The playhead's screen x, the viewport width and the top of the music the cue sits above (px),
   * which is the score or the current system. `room` is the free height above that music: the cue
   * is centered in a gap too small for its usual distance. `maxY` is the viewport's bottom edge,
   * `minY` the highest row (the strip's own, above the score; the page has none and keeps room in it).
   * Views report it on every frame, hidden or not; only a visible cue is moved.
   */
  place(cursorX: number, width: number, scoreTop = 0, room = Infinity, maxY = Infinity, minY = RESERVED_ROW_Y): void {
    this.cursorX = cursorX
    this.width = width
    const gap = Math.max(0, Math.min(GAP, (room - HEIGHT) / 2))
    this.cueY = Math.max(minY, Math.min(Math.floor(scoreTop - gap) - HEIGHT, maxY - HEIGHT))
    if (this.direction !== null) this.apply()
  }

  private apply(): void {
    if (Number.isNaN(this.cursorX)) {
      this.bubble.style.visibility = 'hidden'
      return
    }
    const inset = Math.min(WIDTH / 2 + EDGE, this.width / 2)
    const x = Math.round(Math.max(inset, Math.min(this.cursorX, this.width - inset)))
    const y = this.cueY
    if (this.bubble.style.visibility) this.bubble.style.visibility = ''
    if (x === this.x && y === this.y) return
    this.x = x
    this.y = y
    this.bubble.style.transform = `translate3d(${x}px, ${y}px, 0)`
  }

  destroy(): void {
    this.stopLanguage()
    this.frame.remove()
  }
}
