// @vitest-environment happy-dom
import { signal } from '@preact/signals'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readMessagesWith, type Messages } from '../../i18n/messages'
import {
  PREPARED_LAYOUT_FORMAT,
  type LabelBox,
  type LabelSpot,
  type NoteGeometry,
  type OccurrenceGeometry,
  type PreparedLayout,
  type SegmentData,
} from '../types'
import { type Rational, rat } from '../../core/music/rational'
import { StripView, WHEEL_RELEASE_MS, type StripOptions } from './StripView'
import { CURSOR_OVERHANG, HEAD_CLEARANCE } from '../shared/cursorReach'
import { SWIPE_SETTLE_MS } from './swipe'

const MEASURE = 200
const STAVES = [
  { index: 0, top: 100, bottom: 140 },
  { index: 1, top: 200, bottom: 240 },
]

/** A synthetic layout: `n` measures of 200 px, two notes per measure (one per staff), 4 measures per segment. */
function testLayout(n: number): PreparedLayout {
  const occurrences: OccurrenceGeometry[] = []
  const notes: NoteGeometry[] = []
  const labels: LabelBox[] = []
  for (let o = 0; o < n; o++) {
    const x0 = 50 + o * MEASURE
    occurrences.push({
      occ: o,
      x0,
      x1: x0 + MEASURE,
      start: o,
      duration: 1,
      anchors: [
        [0, x0 + 40],
        [0.5, x0 + 120],
        [1, x0 + MEASURE],
      ],
      label: String(o + 1),
      labelBox: { x: x0 + 2, y: 81, w: 10, h: 13 },
    })
    for (const staff of [0, 1]) {
      const index = notes.length
      const head = { x: x0 + 34, y: STAVES[staff]!.top + 15, w: 12, h: 10 }
      notes.push({
        index,
        occ: o,
        staff,
        hand: staff === 0 ? 'R' : 'L',
        head,
        x: x0 + 40,
        label: index,
        graphic: `g${index}`,
      })
      labels.push({
        id: index,
        notes: [index],
        occ: o,
        staff,
        hand: staff === 0 ? 'R' : 'L',
        box: { x: head.x + 14, y: head.y - 2, w: 25, h: 14 },
        tx: head.x + 15,
        ty: head.y + 9,
        anchor: 'start',
        placement: 'right',
      })
    }
  }
  const segments: SegmentData[] = []
  for (let s = 0; s * 4 < n; s++) {
    const occStart = s * 4
    const occEnd = Math.min(n, occStart + 4)
    const x0 = s === 0 ? 0 : occurrences[occStart]!.x0
    const x1 = occurrences[occEnd - 1]!.x1
    let body = ''
    for (let o = occStart; o < occEnd; o++) {
      for (const k of [0, 1]) {
        const i = o * 2 + k
        const h = notes[i]!.head
        body += `<g class="vf-stavenote" data-h="${k === 0 ? 'R' : 'L'}"><g class="vf-notehead" data-n="${i}"><path d="M${h.x} ${h.y}h12v10h-12z"></path></g></g>`
      }
      if (o === 1) body += '<text data-o="0">8va</text><path data-o="0" d="M100 60h200"></path>'
    }
    segments.push({
      index: s,
      occStart,
      occEnd,
      x0,
      x1,
      svg: `<svg xmlns="http://www.w3.org/2000/svg" class="pn-music" viewBox="${x0 - 1} 60 ${x1 - x0 + 2} 220" width="${x1 - x0 + 2}" height="220">${body}</svg>`,
      labelStart: occStart * 2,
      labelEnd: occEnd * 2,
    })
  }
  return {
    format: PREPARED_LAYOUT_FORMAT,
    key: 'k',
    scoreVersionId: 'v',
    renderer: { name: 'test', version: '1' },
    params: {
      labelChars: 3,
      labelFontPx: 12,
      labelW: 25,
      labelH: 14,
      segmentWidth: 800,
      spacing: { voiceSpacingMultiplier: 1.4, voiceSpacingAddend: 3 },
      iterations: 1,
    },
    width: 50 + n * MEASURE + 10,
    top: 60,
    height: 220,
    staves: STAVES,
    occurrences,
    notes,
    labels,
    ottavas: [
      {
        span: 0,
        staff: 0,
        box: { x: 100, y: 55, w: 200, h: 20 },
        labelBox: { x: 100, y: 55, w: 24, h: 20 },
        text: '8va',
        engraved: true,
      },
    ],
    contexts: [
      {
        id: 0,
        width: 60,
        staves: STAVES.map((s) => ({
          staff: s.index,
          glyph: { svg: '<g><path d="M0 0h10v40h-10z"></path></g>', width: 60 },
        })),
      },
    ],
    contextChanges: [{ x: 0, occ: 0, context: 0, glyphEnd: 90 }],
    segments,
    report: {
      modelNotes: notes.length,
      graphicalNotes: notes.length,
      mapped: notes.length,
      unmappedNotes: [],
      unmappedGraphics: [],
      relaxedMatches: 0,
      sharedHeads: 0,
      ottavasMapped: 1,
      ottavasUnmapped: [],
    },
    stats: {
      loadMs: 0,
      engraveMs: 0,
      extractMs: 0,
      labelMs: 0,
      partitionMs: 0,
      totalMs: 0,
      svgNodes: 0,
      segmentBytes: 0,
      labelFailuresPerIteration: [0],
      placements: { right: 0, stagger: 0, left: 0, stack: 0, callout: 0 },
    },
  }
}

let host: HTMLElement
let views: StripView[] = []

beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
    x: 0,
    y: 0,
    left: 0,
    top: 0,
    width: 900,
    height: 300,
    right: 900,
    bottom: 300,
    toJSON: () => ({}),
  } as DOMRect)
  host = document.createElement('div')
  document.body.append(host)
})

afterEach(() => {
  for (const v of views) v.destroy()
  views = []
  host.remove()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

function view(n = 40, opts: StripOptions = {}): { v: StripView; layout: PreparedLayout } {
  const layout = testLayout(n)
  const v = new StripView(host, layout, opts)
  views.push(v)
  v.flushNow()
  return { v, layout }
}

const transformX = (el: Element): number =>
  Number(/translate3d\((-?[\d.]+)px/.exec((el as HTMLElement).style.transform)?.[1])

describe('StripView scrolling and mounting', () => {
  it('keeps the cursor one third across at the beginning, middle, and end', () => {
    const { v } = view()
    const content = host.querySelector('.pn-content')!
    expect(transformX(content)).toBe(210)
    v.setCursor(20.5, { smooth: false })
    v.flushNow()
    const cursorX = 50 + 20 * MEASURE + 120
    expect(transformX(content)).toBeCloseTo(300 - cursorX)
    // The cursor lives in screen space at the anchor, outside the scrolled content.
    expect(transformX(host.querySelector('.pn-cursor')!)).toBeCloseTo(300)
    expect(host.querySelector('.pn-content .pn-cursor')).toBeNull()
    v.setCursor(40, { smooth: false })
    v.flushNow()
    expect(transformX(host.querySelector('.pn-cursor')!)).toBe(300)
    expect(transformX(content) + 8050).toBe(300)
  })

  it('marks transport following (pn-follow: no note fill fades) and clears it on a practice step', () => {
    const { v } = view()
    const root = host.querySelector('.pn-strip')!
    v.setCursor(2, { smooth: false })
    expect(root.classList.contains('pn-follow')).toBe(false) // a single jump is a seek
    v.setCursor(2.02, { smooth: false })
    v.setCursor(2.04, { smooth: false })
    expect(root.classList.contains('pn-follow')).toBe(true)
    v.setCursor(3)
    expect(root.classList.contains('pn-follow')).toBe(false)
  })

  it('applies pending work inside the caller frame with flushFrame', () => {
    const { v } = view()
    const content = host.querySelector('.pn-content')!
    v.flushNow()
    const before = transformX(content)
    v.setCursor(20.5, { smooth: false })
    expect(transformX(content)).toBe(before) // waits for a frame
    v.flushFrame()
    expect(transformX(content)).not.toBe(before)
    v.flushFrame() // nothing pending: no work
  })

  it('mounts only the viewport ± one viewport and keeps a bounded LRU while traversing', () => {
    const { v } = view(200)
    let maxMounted = 0
    for (let pos = 0; pos < 200; pos += 0.5) {
      v.setCursor(pos, { smooth: false })
      v.flushNow()
      maxMounted = Math.max(maxMounted, v.stats().mountedSegments)
      expect(v.stats().cachedSegments).toBeLessThanOrEqual(12)
    }
    // viewport (900 px) ± one viewport over 800 px segments
    expect(maxMounted).toBeLessThanOrEqual(Math.ceil((3 * 900) / 800) + 1)
    expect(host.querySelectorAll('.pn-seg').length).toBe(v.stats().mountedSegments)
    expect(v.stats().segments).toBe(50)
  })

  it('fits wide signatures before the fixed cursor on a narrow stage, even when zooming in', () => {
    const rect = host.getBoundingClientRect()
    vi.mocked(HTMLElement.prototype.getBoundingClientRect).mockReturnValue({ ...rect, width: 360, right: 360 })
    const { v } = view(40, { initialZoom: 2 })
    v.setCursor(10, { smooth: false })
    v.setZoom(9)
    v.flushNow()
    expect(transformX(host.querySelector('.pn-cursor')!)).toBe(120)
    expect(v.zoom() * (60 + 32)).toBeCloseTo(108)
    expect((host.querySelector('.pn-stage') as HTMLElement).style.maskImage).toContain('108px')
  })

  it('applies zoom as a CSS scale anchored on the cursor and limited to fit both staves', () => {
    const zooms: number[] = []
    const { v } = view(40, { onZoomChange: (z) => zooms.push(z) })
    v.setCursor(10, { smooth: false })
    v.flushNow()
    const content = host.querySelector('.pn-content') as HTMLElement
    v.setZoom(1.5)
    v.flushNow()
    expect(content.style.transform).toContain('scale(1.5)')
    const cursorX = 50 + 10 * MEASURE + 40
    expect(transformX(content) + cursorX * 1.5).toBeCloseTo(300)
    v.setZoom(9)
    expect(v.zoom()).toBeCloseTo(300 / (240 - 100 + 56))
    expect(zooms.length).toBe(2)
  })
})

describe('StripView pinch', () => {
  it('zooms with two pointers and keeps the cursor where it was', () => {
    const { v } = view()
    v.setCursor(10, { smooth: false })
    v.flushNow()
    const content = host.querySelector('.pn-content') as HTMLElement
    const before = transformX(content) + (50 + 10 * MEASURE + 40)
    const root = host.querySelector('.pn-strip')!
    const ev = (type: string, id: number, x: number) =>
      root.dispatchEvent(
        new PointerEvent(type, { pointerId: id, clientX: x, clientY: 150, pointerType: 'touch', bubbles: true }),
      )
    ev('pointerdown', 1, 400)
    ev('pointerdown', 2, 500)
    ev('pointermove', 2, 540)
    ev('pointerup', 2, 540)
    ev('pointerup', 1, 400)
    v.flushNow()
    expect(v.zoom()).toBeCloseTo(1.4)
    expect(transformX(content) + (50 + 10 * MEASURE + 40) * 1.4).toBeCloseTo(before)
  })

  it('coasts on release at any zoom, reports once it lands, and a finger stops it (U152)', () => {
    let now = 1000
    vi.spyOn(performance, 'now').mockImplementation(() => now)
    const zooms: number[] = []
    const { v } = view(40, { onZoomChange: (z) => zooms.push(z), onSeekRequest: () => zooms.push(NaN) })
    const content = host.querySelector('.pn-content') as HTMLElement
    const shown = () => Number(/scale\(([\d.]+)\)/.exec(content.style.transform)![1])
    const ev = (type: string, id: number, x: number) => {
      const e = new PointerEvent(type, { pointerId: id, clientX: x, clientY: 150, pointerType: 'touch', bubbles: true })
      Object.defineProperty(e, 'timeStamp', { value: now })
      host.querySelector('.pn-strip')!.dispatchEvent(e)
    }
    const pinch = (): void => {
      ev('pointerdown', 1, 400)
      ev('pointerdown', 2, 500)
      for (let d = 102; d <= 110; d += 2) {
        now += 16
        ev('pointermove', 2, 400 + d)
      }
      ev('pointerup', 2, 510)
      ev('pointerup', 1, 400)
    }
    const frames = (n: number): void => {
      for (let i = 0; i < n; i++) {
        v.flushNow()
        now += 16
      }
    }
    pinch()
    zooms.length = 0
    frames(8)
    const coasting = shown()
    expect(coasting).toBeGreaterThan(1.13)
    expect(v.zoom()).toBeCloseTo(1.1)
    frames(80)
    expect(shown()).toBeGreaterThan(coasting)
    expect(zooms).toEqual([shown()])
    expect(v.zoom()).toBe(shown())
    // The next one is stopped by a touch, which is no tap.
    pinch()
    frames(4)
    ev('pointerdown', 1, 600)
    ev('pointerup', 1, 600)
    frames(1)
    const stopped = shown()
    frames(20)
    expect(shown()).toBe(stopped)
    expect(zooms.some(Number.isNaN)).toBe(false)
    vi.restoreAllMocks()
  })
})

describe('StripView overlays', () => {
  it('updates notehead classes and marks for targets and accepted notes only where changed', () => {
    const { v } = view()
    v.setTargets([0, 1])
    v.flushNow()
    const head0 = host.querySelector('[data-n="0"]')!
    expect(head0.classList.contains('pn-target')).toBe(true)
    expect(host.querySelectorAll('.pn-halo').length).toBe(2)
    v.setAccepted([0])
    v.flushNow()
    expect(head0.classList.contains('pn-acc')).toBe(true)
    expect(host.querySelectorAll('.pn-ring').length).toBe(1)
    v.setTargets([2])
    v.setAccepted([])
    v.flushNow()
    expect(head0.classList.contains('pn-target')).toBe(false)
    expect(host.querySelectorAll('.pn-halo').length).toBe(1)
    expect(host.querySelectorAll('.pn-ring').length).toBe(0)
  })

  it('emphasizes ottava brackets and shows a reminder when the label is offscreen', () => {
    const { v } = view()
    v.setOttavaEmphasis([0])
    v.flushNow()
    expect([...host.querySelectorAll('[data-o="0"]')].every((el) => el.classList.contains('pn-ott-on'))).toBe(true)
    expect(host.querySelector('.pn-ott-box')!.classList.contains('pn-on')).toBe(true)
    expect(host.querySelector('.pn-ott-rem.pn-on')).toBeNull()
    v.setCursor(8, { smooth: false })
    v.flushNow()
    expect(host.querySelector('.pn-ott-rem.pn-on')!.textContent).toBe('8va')
    v.setOttavaEmphasis([])
    v.flushNow()
    expect(host.querySelector('[data-o="0"]')!.classList.contains('pn-ott-on')).toBe(false)
    expect(host.querySelector('.pn-ott-rem.pn-on')).toBeNull()
  })
})

describe('StripView labels', () => {
  it('creates label nodes only while visible, fades by style and removes them at opacity 0', () => {
    const seen: number[][] = []
    const { v, layout } = view(40, { onVisibleLabels: (n) => seen.push([...n]) })
    v.setLabels(
      new Map([
        [0, 'C4'],
        [1, 'E2'],
        [2, 'D4'],
      ]),
    )
    v.flushNow()
    expect(host.querySelectorAll('.pn-label').length).toBe(0)
    v.setLabelOpacity(
      new Map([
        [0, 1],
        [1, 0.5],
      ]),
    )
    v.flushNow()
    const labels = [...host.querySelectorAll('.pn-label')] as SVGTextElement[]
    expect(labels.map((l) => l.textContent)).toEqual(['C4', 'E2'])
    const second = labels[1]!
    expect(second.style.opacity).toBe('0.5')
    expect(second.getAttribute('x')).toBe(String(layout.labels[1]!.tx))
    expect(seen.at(-1)).toEqual([0, 1])
    v.setLabelOpacity(
      new Map([
        [0, 1],
        [1, 0.1],
      ]),
    )
    v.flushNow()
    expect(second.style.opacity).toBe('0.1')
    expect(second.isConnected).toBe(true)
    v.setLabelOpacity(new Map([[0, 1]]))
    v.flushNow()
    expect(second.isConnected).toBe(false)
    expect(v.visibleLabels()).toEqual([0])
    v.setLabels(new Map([[0, 'do4']]))
    v.flushNow()
    expect(host.querySelector('.pn-label')!.textContent).toBe('do4')
  })

  it('moves the shown names of a crowded chord beside their notes until the rest show too (R22)', () => {
    const layout = testLayout(40)
    const [a, b] = layout.labels as [LabelBox, LabelBox]
    const own: LabelSpot = { ...a, box: { ...a.box, x: a.box.x + 7 }, tx: a.tx + 7, leader: [1, 2, 3, 4], cost: 0 }
    const usual = (l: LabelBox): LabelSpot => ({ ...l, cost: 50 })
    const partial = [{ labels: [a.id, b.id], ys: [100, 120], spots: [[own, usual(a)], [usual(b)]] }]
    const v = new StripView(host, { ...layout, partial })
    views.push(v)
    const x = (): (string | null)[] => [...host.querySelectorAll('.pn-label')].map((t) => t.getAttribute('x'))
    v.setLabels(new Map(layout.notes.map((_, i) => [i, 'C4'])))
    v.setLabelOpacity(new Map([[0, 1]]))
    v.flushNow()
    expect(x()).toEqual([String(own.tx)])
    expect(host.querySelectorAll('.pn-leader')).toHaveLength(1)
    // A hint names the other note: the chord's usual places, which have room for both.
    for (const opacity of [1, 0.4]) {
      const shown = [1, opacity]
      v.setLabelOpacity(new Map(shown.map((o, i) => [i, o])))
      v.flushNow()
      expect(x()).toEqual([String(a.tx), String(b.tx)])
      expect(host.querySelectorAll('.pn-leader')).toHaveLength(0)
    }
    v.setLabelOpacity(new Map([[0, 1]]))
    v.flushNow()
    expect(x()).toEqual([String(own.tx)])
  })

  it('restores visible labels when a segment is mounted again', () => {
    const { v } = view(80)
    const texts = new Map<number, string>()
    for (let i = 0; i < 160; i++) texts.set(i, 'C4')
    v.setLabels(texts)
    v.setLabelOpacity(new Map([...texts.keys()].map((i) => [i, 1])))
    v.flushNow()
    const before = v.stats().labelNodes
    v.setCursor(70, { smooth: false })
    v.flushNow()
    v.setCursor(0, { smooth: false })
    v.flushNow()
    expect(v.stats().labelNodes).toBe(before)
    expect(v.stats().labelNodes).toBeLessThan(160)
  })
})

describe('StripView passage selection', () => {
  it('shows the band with handles and nothing else over the music, until it is cleared (U191)', () => {
    const { v } = view(40)
    v.setLoop({ fromOcc: 2, toOcc: 4 })
    v.flushNow()
    const band = host.querySelector('.pn-loop') as HTMLElement
    expect(band.classList.contains('pn-on')).toBe(true)
    expect(band.style.left).toBe(`${50 + 2 * MEASURE}px`)
    expect(band.style.width).toBe(`${3 * MEASURE}px`)
    expect(host.querySelectorAll('.pn-loop-ctl')).toHaveLength(2)
    v.setLoop(null)
    v.flushNow()
    expect(band.classList.contains('pn-on')).toBe(false)
  })

  it('grows a new band from the cursor and lets the controls fade out before hiding them (U14)', () => {
    const { v } = view(40)
    v.setCursor(2.5, { smooth: false })
    v.setLoop({ fromOcc: 2, toOcc: 3 })
    v.flushNow()
    const band = host.querySelector('.pn-loop') as HTMLElement
    expect(band.classList.contains('pn-loop-enter')).toBe(true)
    // The cursor sits a quarter of the way into bars 3–4 (400 px): the band grows from there.
    expect(parseFloat(band.style.getPropertyValue('--pn-loop-origin'))).toBeGreaterThan(0)
    expect(parseFloat(band.style.getPropertyValue('--pn-loop-origin'))).toBeLessThan(50)
    band.dispatchEvent(new Event('animationend'))
    expect(band.classList.contains('pn-loop-enter')).toBe(false)
    const [start] = [...host.querySelectorAll('.pn-handle')] as HTMLElement[]
    expect(start!.style.display).toBe('')
    // Leaving: the band shrinks, the controls stay displayed while they fade, then hide.
    v.setLoop(null)
    v.flushNow()
    expect(band.classList.contains('pn-loop-leave')).toBe(true)
    expect(band.classList.contains('pn-on')).toBe(false)
    expect(start!.classList.contains('pn-ctl-leave')).toBe(true)
    expect(start!.style.display).toBe('')
    start!.dispatchEvent(new Event('animationend'))
    expect(start!.style.display).toBe('none')
    expect(start!.classList.contains('pn-ctl-leave')).toBe(false)
    // A loop that comes back mid-fade cancels the exit.
    v.setLoop({ fromOcc: 5, toOcc: 6 })
    v.flushNow()
    const [, end] = [...host.querySelectorAll('.pn-handle')] as HTMLElement[]
    expect(end!.classList.contains('pn-ctl-leave')).toBe(false)
    expect(end!.style.display).toBe('')
  })

  it('moves handles by keyboard without inverting and respects the lock', () => {
    const changes: unknown[] = []
    const { v } = view(40, { onLoopChange: (r) => changes.push(r) })
    v.setLoop({ fromOcc: 2, toOcc: 3 })
    v.flushNow()
    const [start, end] = [...host.querySelectorAll('.pn-handle')] as HTMLButtonElement[]
    end!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
    start!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
    start!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
    start!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
    expect(changes).toEqual([
      { fromOcc: 2, toOcc: 4 },
      { fromOcc: 3, toOcc: 4 },
      { fromOcc: 4, toOcc: 4 },
    ])
    v.setLoopEditable(false)
    end!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
    expect(changes).toHaveLength(3)
  })

  it('selects a passage with two taps in tap mode and seeks on plain taps', () => {
    const loops: unknown[] = []
    const seeks: number[] = []
    const modes: string[] = []
    const { v } = view(40, {
      onLoopChange: (r) => loops.push(r),
      onSeekRequest: (o) => seeks.push(o),
      onLoopSelectModeChange: (m) => modes.push(m),
    })
    const root = host.querySelector('.pn-strip')!
    const tap = (x: number): void => {
      root.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 1, clientX: x, clientY: 150, bubbles: true }))
      root.dispatchEvent(new PointerEvent('pointerup', { pointerId: 1, clientX: x, clientY: 150, bubbles: true }))
    }
    tap(210 + 50 + 3 * MEASURE + 10)
    expect(seeks).toEqual([3])
    v.setLoopSelectMode('tap')
    tap(210 + 50 + 3 * MEASURE + 10)
    tap(210 + 50 + 1 * MEASURE + 10)
    expect(loops).toEqual([
      { fromOcc: 3, toOcc: 3 },
      { fromOcc: 1, toOcc: 3 },
    ])
    expect(modes).toEqual(['tap', 'off'])
  })

  it('browses by dragging when enabled and returns to the cursor', () => {
    const browse: boolean[] = []
    let now = 1000
    vi.spyOn(performance, 'now').mockImplementation(() => now)
    const { v } = view(40, { onBrowse: (b) => browse.push(b) })
    const root = host.querySelector('.pn-strip')!
    const content = host.querySelector('.pn-content')!
    const cursor = host.querySelector('.pn-cursor')!
    const drag = (): void => {
      root.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 2, clientX: 600, clientY: 150, bubbles: true }))
      root.dispatchEvent(new PointerEvent('pointermove', { pointerId: 2, clientX: 300, clientY: 150, bubbles: true }))
      root.dispatchEvent(new PointerEvent('pointerup', { pointerId: 2, clientX: 300, clientY: 150, bubbles: true }))
      v.flushNow()
    }
    drag()
    expect(browse).toEqual([])
    v.setBrowseEnabled(true)
    drag()
    expect(browse).toEqual([true])
    expect(transformX(content)).toBe(210 - 300)
    // The cursor leaves with its note (U151).
    expect(transformX(cursor)).toBe(0)
    expect(root.classList.contains('pn-browsing')).toBe(true)
    v.returnToCurrent()
    expect(browse).toEqual([true, false])
    // Both spring back together, also while playback moves the cursor on every frame.
    const seen: number[] = []
    for (let i = 0; i < 60; i++) {
      v.setCursor(i / 400, { smooth: false })
      v.flushNow()
      seen.push(transformX(content))
      expect(transformX(cursor) - transformX(content)).toBeCloseTo(90 + (i / 400) * 160, -1)
      now += 16
    }
    expect(seen[0]).toBeCloseTo(-90)
    expect(seen.filter((x) => x > -60 && x < 180).length).toBeGreaterThan(5)
    expect(transformX(cursor)).toBe(300)
    vi.restoreAllMocks()
  })

  it.each(['pointerup', 'pointercancel'])('reports the release of a browse drag on %s (U95)', (type) => {
    const events: string[] = []
    const { v } = view(40, {
      onBrowse: (b) => events.push(b ? 'browse' : 'return'),
      onBrowseRelease: () => events.push('release'),
    })
    v.setBrowseEnabled(true)
    const root = host.querySelector('.pn-strip')!
    const p = (t: string, id: number, x: number) =>
      root.dispatchEvent(new PointerEvent(t, { pointerId: id, clientX: x, clientY: 150, bubbles: true }))
    // A tap browses nothing: no release.
    p('pointerdown', 2, 600)
    p('pointerup', 2, 600)
    expect(events).toEqual([])
    p('pointerdown', 2, 600)
    p('pointermove', 2, 300)
    expect(events).toEqual(['browse'])
    // A second finger joins (a pinch): the release waits for the last finger.
    p('pointerdown', 3, 700)
    p(type, 2, 300)
    expect(events).toEqual(['browse'])
    p(type, 3, 700)
    expect(events).toEqual(['browse', 'release'])
    expect(v.isBrowsing()).toBe(true)
  })

  it('reports the release of a wheel browse after a short idle (U95)', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    let releases = 0
    const { v } = view(40, { onBrowseRelease: () => releases++ })
    v.setBrowseEnabled(true)
    const root = host.querySelector('.pn-strip')!
    root.dispatchEvent(new WheelEvent('wheel', { deltaX: 100, bubbles: true }))
    vi.advanceTimersByTime(WHEEL_RELEASE_MS - 50)
    root.dispatchEvent(new WheelEvent('wheel', { deltaX: 100, bubbles: true }))
    vi.advanceTimersByTime(WHEEL_RELEASE_MS - 50)
    expect(releases).toBe(0)
    vi.advanceTimersByTime(50)
    expect(releases).toBe(1)
    expect(v.isBrowsing()).toBe(true)
  })

  it('in the bar view knows the bar that a swipe brought to the middle (U197)', () => {
    const { v } = view(40)
    const root = host.querySelector('.pn-strip')!
    v.setBrowseEnabled(true)
    v.setBarView(true)
    v.setCursor(10, { smooth: false })
    v.flushNow()
    expect(v.browsedBar()).toBeNull()
    root.dispatchEvent(new WheelEvent('wheel', { deltaX: (3 * MEASURE + 30) * v.zoom(), bubbles: true }))
    expect(v.browsedBar()).toBe(13)
    v.returnToCurrent()
    expect(v.browsedBar()).toBeNull()
    // The very first bar and the last one can be brought there too.
    root.dispatchEvent(new WheelEvent('wheel', { deltaX: -40 * MEASURE, bubbles: true }))
    expect(v.browsedBar()).toBe(0)
    root.dispatchEvent(new WheelEvent('wheel', { deltaX: 80 * MEASURE, bubbles: true }))
    expect(v.browsedBar()).toBe(39)
  })

  it('draws a native swipe where its scroller is, bounce included, and is released once it rests (U150)', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const events: string[] = []
    const { v } = view(40, {
      onBrowse: (b) => events.push(b ? 'browse' : 'back'),
      onBrowseRelease: () => events.push('release'),
      onSeekRequest: () => events.push('seek'),
    })
    v.setBrowseEnabled(true)
    const root = host.querySelector('.pn-strip')!
    const content = host.querySelector('.pn-content')!
    const scroller = host.querySelector<HTMLElement>('.pn-scroll')!
    const start = transformX(content)
    let left = 0
    let writes = 0
    Object.defineProperty(scroller, 'scrollLeft', {
      get: () => left,
      set: (x: number) => {
        left = x
        writes++
      },
    })
    const touch = (type: string, fingers: number) =>
      scroller.dispatchEvent(
        Object.assign(new Event(type, { bubbles: true, cancelable: true }), {
          touches: { length: fingers },
          targetTouches: { length: fingers },
        }),
      )
    const pointer = (type: string) =>
      root.dispatchEvent(new PointerEvent(type, { pointerId: 1, clientX: 600, pointerType: 'touch', bubbles: true }))
    const scrollTo = (x: number) => {
      left = x
      scroller.dispatchEvent(new Event('scroll'))
      v.flushNow()
    }
    pointer('pointerdown')
    touch('touchstart', 1)
    writes = 0
    scrollTo(120)
    pointer('pointercancel')
    expect(transformX(content)).toBeCloseTo(start - 120)
    touch('touchend', 0)
    expect(events).toEqual(['browse'])
    // It coasts back and bounces past the start: drawn there, the limit (U96) is where it rests.
    scrollTo(-40)
    scrollTo(-40)
    scrollTo(-40)
    expect(transformX(content)).toBeGreaterThan(start + 30)
    // A finger that catches it is no tap.
    pointer('pointerdown')
    touch('touchstart', 1)
    pointer('pointerup')
    touch('touchend', 0)
    for (let k = 0; k < 12; k++) scrollTo(0)
    vi.advanceTimersByTime(SWIPE_SETTLE_MS)
    v.flushNow()
    // Back at the cursor: nothing is browsed.
    expect(events).toEqual(['browse', 'release', 'back'])
    expect(writes).toBe(0)
    expect(transformX(content)).toBeCloseTo(start)
    // Returning while it coasts ends it there; the release still comes, for what it holds.
    touch('touchstart', 1)
    scrollTo(120)
    touch('touchend', 0)
    v.returnToCurrent()
    vi.advanceTimersByTime(SWIPE_SETTLE_MS)
    expect(events).toEqual(['browse', 'release', 'back', 'browse', 'back', 'release'])
    scrollTo(300)
    expect(v.isBrowsing()).toBe(false)
  })

  it('leaves a trackpad to desktop Safari, which reports its bounce, and waits out its momentum (U153)', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const vendor = vi.spyOn(navigator, 'vendor', 'get').mockReturnValue('Apple Computer, Inc.')
    const events: string[] = []
    const { v } = view(40, {
      onBrowse: (b) => events.push(b ? 'browse' : 'back'),
      onBrowseRelease: () => events.push('release'),
    })
    v.setBrowseEnabled(true)
    const content = host.querySelector('.pn-content')!
    const scroller = host.querySelector<HTMLElement>('.pn-scroll')!
    const start = transformX(content)
    const wheel = (deltaX: number): void => {
      const e = new WheelEvent('wheel', { deltaX, bubbles: true, cancelable: true })
      scroller.firstElementChild!.dispatchEvent(e)
      expect(e.defaultPrevented).toBe(false)
    }
    const scrollTo = (x: number): void => {
      scroller.scrollLeft = x
      scroller.dispatchEvent(new Event('scroll'))
      for (let k = 0; k < 8; k++) v.flushNow()
    }
    // Past the start: drawn where Safari's bounce is. `scrollend` comes as the fingers lift.
    wheel(-40)
    scrollTo(-30)
    expect(transformX(content)).toBeCloseTo(start + 30)
    vi.advanceTimersByTime(SWIPE_SETTLE_MS * 3)
    expect(events).toEqual(['browse'])
    scroller.dispatchEvent(new Event('scrollend'))
    scrollTo(-10)
    scrollTo(0)
    vi.advanceTimersByTime(SWIPE_SETTLE_MS)
    v.flushNow()
    expect(transformX(content)).toBeCloseTo(start)
    // It came back to the cursor: nothing is browsed.
    expect(events).toEqual(['browse', 'release', 'back'])
    // Momentum that outlives a return does not browse again.
    events.length = 0
    wheel(40)
    scrollTo(200)
    v.returnToCurrent()
    for (let x = 220; x < 400; x += 20) {
      wheel(20)
      scrollTo(x)
      vi.advanceTimersByTime(16)
    }
    expect(events).toEqual(['browse', 'back', 'release'])
    vendor.mockRestore()
  })

  it('drags a touch that the platform does not pan (U150)', () => {
    const { v } = view(40)
    v.setBrowseEnabled(true)
    const root = host.querySelector('.pn-strip')!
    const content = host.querySelector('.pn-content')!
    const start = transformX(content)
    const pointer = (type: string, x: number, t: number) => {
      const e = new PointerEvent(type, { pointerId: 1, clientX: x, pointerType: 'touch', bubbles: true })
      Object.defineProperty(e, 'timeStamp', { value: t })
      root.dispatchEvent(e)
    }
    pointer('pointerdown', 600, 0)
    // A fast finger just before the platform takes it.
    pointer('pointermove', 540, 16)
    expect(v.isBrowsing()).toBe(false)
    pointer('pointermove', 530, 200)
    pointer('pointermove', 430, 216)
    v.flushNow()
    expect(transformX(content)).toBeCloseTo(start - 100)
  })

  it('cannot browse back past the first cursor stop by drag, wheel or edge scroll (U96)', () => {
    const { v } = view(40)
    v.setBrowseEnabled(true)
    const root = host.querySelector('.pn-strip')!
    const content = host.querySelector('.pn-content')!
    // Forward a little, then drag far to the right: the view stops where the piece starts.
    root.dispatchEvent(new WheelEvent('wheel', { deltaX: 100, bubbles: true }))
    v.flushNow()
    expect(transformX(content)).toBe(210 - 100)
    const p = (t: string, x: number) =>
      root.dispatchEvent(new PointerEvent(t, { pointerId: 2, clientX: x, clientY: 150, bubbles: true }))
    p('pointerdown', 100)
    p('pointermove', 800)
    p('pointermove', 880)
    p('pointerup', 880)
    v.flushNow()
    expect(transformX(content)).toBe(210)
    root.dispatchEvent(new WheelEvent('wheel', { deltaX: -500, bubbles: true }))
    v.flushNow()
    expect(transformX(content)).toBe(210)
  })

  it('applies the same limit at another zoom and when zooming while browsing (U96)', () => {
    const { v } = view(40)
    v.setBrowseEnabled(true)
    v.setZoom(1.5)
    v.flushNow()
    const root = host.querySelector('.pn-strip')!
    const content = host.querySelector('.pn-content')!
    const start = transformX(content)
    expect(start + 90 * 1.5).toBeCloseTo(300)
    root.dispatchEvent(new WheelEvent('wheel', { deltaX: 400, bubbles: true }))
    root.dispatchEvent(new WheelEvent('wheel', { deltaX: -2000, bubbles: true }))
    v.flushNow()
    expect(transformX(content)).toBeCloseTo(start)
    root.dispatchEvent(new WheelEvent('wheel', { deltaX: 400, bubbles: true }))
    v.setZoom(1)
    root.dispatchEvent(new WheelEvent('wheel', { deltaX: -5000, bubbles: true }))
    v.flushNow()
    expect(transformX(content)).toBeCloseTo(210)
  })
})

describe('StripView continuous motion and cursor action', () => {
  it('moves the score continuously across barlines while following a transport', () => {
    const { v, layout } = view(40)
    const content = host.querySelector('.pn-content')!
    const cursor = host.querySelector('.pn-cursor')!
    // Constant musical speed: 1/64 whole note per frame from bar 5 to bar 12.
    const tx: number[] = []
    for (let pos = 5; pos <= 12; pos += 1 / 64) {
      v.setCursor(pos, { smooth: false })
      v.flushNow()
      tx.push(transformX(content))
      expect(transformX(cursor)).toBeCloseTo(300, 1)
      if (pos % 0.5 === 0) {
        const occ = layout.occurrences[Math.floor(pos)]!
        const onsetX = occ.x0 + (pos % 1 === 0 ? 40 : 120)
        expect(transformX(content) + onsetX).toBeCloseTo(300, 1)
      }
    }
    const steps = tx.slice(1).map((t, i) => tx[i]! - t)
    // Bar of 200 px: 40 px after the barline to the first onset, 80 px to the second, 80 px to the next
    // barline. Exact, it moved 0 px/frame at the barline then jumped; now no frame moves more than the
    // fastest stretch and the per-frame speed never steps.
    expect(Math.min(...steps)).toBeGreaterThan(0)
    expect(Math.max(...steps)).toBeLessThan(5)
    const accel = steps.slice(1).map((d, i) => Math.abs(d - steps[i]!))
    expect(Math.max(...accel)).toBeLessThan(0.5)
  })

  it('lands exactly on onsets for practice steps and seeks', () => {
    const { v, layout } = view(40)
    const content = host.querySelector('.pn-content')!
    v.setCursor(10.5)
    v.flushNow()
    expect(transformX(content)).toBeCloseTo(300 - (layout.occurrences[10]!.x0 + 120))
    v.setCursor(20, { smooth: false })
    v.flushNow()
    expect(transformX(content)).toBeCloseTo(300 - (layout.occurrences[20]!.x0 + 40))
  })

  it('shows the cursor action button on request, inert while hidden', () => {
    const presses: number[] = []
    const { v } = view(40, { onCursorAction: () => presses.push(1) })
    const btn = host.querySelector<HTMLButtonElement>('.pn-cursor-action')!
    expect(btn.getAttribute('aria-label')).toBe('Repeat from here')
    expect(btn.hasAttribute('inert')).toBe(true)
    btn.click()
    expect(presses).toEqual([])
    v.setCursorAction(true)
    expect(btn.hasAttribute('inert')).toBe(false)
    expect(host.querySelector('.pn-cursor')!.classList.contains('pn-action-on')).toBe(true)
    btn.click()
    expect(presses).toEqual([1])
    // Shown or hidden only: no pressed state.
    expect(btn.hasAttribute('aria-pressed')).toBe(false)
    v.setCursorAction(false)
    expect(btn.getAttribute('aria-label')).toBe('Repeat from here')
    expect(btn.hasAttribute('inert')).toBe(true)
    expect(host.querySelector('.pn-cursor')!.classList.contains('pn-action-on')).toBe(false)
  })

  it('has no cursor action button at all without a handler', () => {
    const { v } = view(40)
    expect(host.querySelector('.pn-cursor-action')).toBeNull()
    v.setCursorAction(true)
    expect(host.querySelector('.pn-cursor-action')).toBeNull()
  })

  it('sits the cursor action button dead center in the gap between the staves', () => {
    const btn = (): HTMLElement => host.querySelector<HTMLElement>('.pn-cursor-action')!
    const mounted = (headY: number | null, zoom = 1): StripView => {
      const layout = testLayout(40)
      if (headY !== null) {
        const n0 = layout.notes[0]!
        ;(layout.notes as unknown as unknown[])[0] = { ...n0, head: { ...n0.head, y: headY } }
      }
      const v = new StripView(host, layout, { initialZoom: zoom, onCursorAction: () => undefined })
      views.push(v)
      v.flushNow()
      v.setCursorAction(true)
      v.flushNow()
      return v
    }
    // Staves 100–140 and 200–240 (layout top 60, ty 40): the gap is screen y 120–180, its
    // center 150 (top 150 − 24).
    const plain = mounted(null)
    expect(btn().style.top).toBe('126px')
    plain.destroy()
    host.innerHTML = ''
    // A note in the gap does not move it.
    mounted(142)
    expect(btn().style.top).toBe('126px')
  })

  it('a tap while browsing seeks to the tapped bar and ends browsing', () => {
    const seeks: number[] = []
    const browse: boolean[] = []
    const { v } = view(40, { onSeekRequest: (occ) => seeks.push(occ), onBrowse: (b) => browse.push(b) })
    const root = host.querySelector('.pn-strip')!
    v.setBrowseEnabled(true)
    root.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 2, clientX: 600, clientY: 150, bubbles: true }))
    root.dispatchEvent(new PointerEvent('pointermove', { pointerId: 2, clientX: 300, clientY: 150, bubbles: true }))
    root.dispatchEvent(new PointerEvent('pointerup', { pointerId: 2, clientX: 300, clientY: 150, bubbles: true }))
    v.flushNow()
    expect(browse).toEqual([true])
    // Content at -90 px: screen x 700 is layout x 790, bar 3.
    root.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 3, clientX: 700, clientY: 150, bubbles: true }))
    root.dispatchEvent(new PointerEvent('pointerup', { pointerId: 3, clientX: 700, clientY: 150, bubbles: true }))
    expect(seeks).toEqual([3])
    expect(browse).toEqual([true, false])
    expect(root.classList.contains('pn-browsing')).toBe(false)
  })

  it('while browsing, the cursor action stays the own bar of the cursor and ends browsing (U151)', () => {
    const presses: (number | undefined)[] = []
    const browse: boolean[] = []
    const { v } = view(40, { onCursorAction: (occ) => presses.push(occ), onBrowse: (b) => browse.push(b) })
    const root = host.querySelector('.pn-strip')!
    const btn = host.querySelector<HTMLButtonElement>('.pn-cursor-action')!
    v.setCursorAction(true)
    v.setBrowseEnabled(true)
    // Not browsing: the action belongs to the cursor's own position.
    btn.click()
    expect(presses).toEqual([undefined])
    root.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 2, clientX: 600, clientY: 150, bubbles: true }))
    root.dispatchEvent(new PointerEvent('pointermove', { pointerId: 2, clientX: 300, clientY: 150, bubbles: true }))
    root.dispatchEvent(new PointerEvent('pointerup', { pointerId: 2, clientX: 300, clientY: 150, bubbles: true }))
    v.flushNow()
    expect(browse).toEqual([true])
    btn.click()
    expect(presses).toEqual([undefined, undefined])
    expect(browse).toEqual([true, false])
    expect(root.classList.contains('pn-browsing')).toBe(false)
  })
})

describe('StripView cursor bar and loop wrap', () => {
  it('sizes the cursor pill to the staves plus its overhang, following zoom', () => {
    const { v } = view(40)
    const bar = host.querySelector<HTMLElement>('.pn-cursor-bar')!
    // Zoom 1: content 220 px high centered in 300 px (ty 40); staves 100–240 with layout top 60.
    expect(bar.style.top).toBe(`${40 + (100 - 60) - CURSOR_OVERHANG}px`)
    expect(bar.style.height).toBe(`${240 - 100 + 2 * CURSOR_OVERHANG}px`)
    // Zoom 1.5: the content (330 px) overflows; the staves' middle is centered (ty −15).
    v.setZoom(1.5)
    v.flushNow()
    expect(bar.style.top).toBe(`${-15 + (100 - 60 - CURSOR_OVERHANG) * 1.5}px`)
    expect(bar.style.height).toBe(`${(240 - 100 + 2 * CURSOR_OVERHANG) * 1.5}px`)
  })

  it('stretches the pill over the highest note of the piece wherever it is, except in Memorize (U176)', () => {
    const layout = testLayout(40)
    const n0 = layout.notes[0]!
    ;(layout.notes as unknown as unknown[])[0] = { ...n0, head: { ...n0.head, y: 70 } }
    const v = new StripView(host, layout)
    views.push(v)
    v.flushNow()
    const bar = host.querySelector<HTMLElement>('.pn-cursor-bar')!
    expect(bar.style.top).toBe(`${40 + (70 - 60) - HEAD_CLEARANCE}px`)
    v.setCursor(10)
    v.flushNow()
    expect(bar.style.top).toBe(`${40 + (70 - 60) - HEAD_CLEARANCE}px`)
    v.setMemoryCover({ shownFrom: 0, shownTo: 0 })
    v.flushNow()
    expect(bar.style.top).toBe(`${40 + (100 - 60) - CURSOR_OVERHANG}px`)
  })

  it('pans back to a near loop start with the quick wrap transition', () => {
    const { v, layout } = view(40)
    const root = host.querySelector('.pn-strip')!
    const content = host.querySelector('.pn-content')!
    v.setCursor(10, { smooth: false })
    v.flushNow()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    v.wrapTo(8)
    v.flushNow()
    const target = 300 - (layout.occurrences[8]!.x0 + 40)
    expect(transformX(content)).toBeCloseTo(target)
    expect(root.classList.contains('pn-wrap')).toBe(true)
    expect(root.classList.contains('pn-instant')).toBe(false)
    // The transport reports the same position: no change, the pan keeps running.
    v.setCursor(8, { smooth: false })
    v.flushNow()
    expect(root.classList.contains('pn-wrap')).toBe(true)
    expect(root.classList.contains('pn-instant')).toBe(false)
    // Moving on from there keeps it too; the wrap state ends after the pan.
    v.setCursor(8.01, { smooth: false })
    v.flushNow()
    expect(root.classList.contains('pn-wrap')).toBe(true)
    expect(root.classList.contains('pn-instant')).toBe(false)
    vi.advanceTimersByTime(400)
    expect(root.classList.contains('pn-wrap')).toBe(false)
  })

  it('jumps a far wrap to 1.5 viewports short of the loop start, then pans the rest', () => {
    const { v, layout } = view(40)
    const root = host.querySelector('.pn-strip')!
    const content = host.querySelector('.pn-content')!
    v.setCursor(30, { smooth: false })
    v.flushNow()
    v.wrapTo(2)
    v.flushNow()
    const target = 300 - (layout.occurrences[2]!.x0 + 40)
    // Coming from later in the score, it lands 1.5 viewports (1350 px) later than the target,
    // without a transition, with the target's bars already mounted.
    expect(transformX(content)).toBeCloseTo(target - 1.5 * 900)
    expect(root.classList.contains('pn-instant')).toBe(true)
    expect(root.classList.contains('pn-wrap')).toBe(false)
    expect(host.querySelector('[data-n="4"]')).not.toBeNull()
    // Next frame: the quick pan to the target.
    v.flushNow()
    expect(transformX(content)).toBeCloseTo(target)
    expect(root.classList.contains('pn-wrap')).toBe(true)
    expect(root.classList.contains('pn-instant')).toBe(false)
    // A seek elsewhere ends the wrap.
    v.setCursor(20)
    expect(root.classList.contains('pn-wrap')).toBe(false)
  })
})

describe('StripView sticky context and lifecycle', () => {
  it('shows the sticky clef/key/meter once the opening glyphs scroll away', () => {
    const { v } = view()
    const sticky = host.querySelector('.pn-sticky')!
    expect(sticky.classList.contains('pn-on')).toBe(false)
    v.setCursor(10, { smooth: false })
    v.flushNow()
    expect(sticky.classList.contains('pn-on')).toBe(true)
    expect(sticky.querySelectorAll('.pn-context-staff path').length).toBe(10)
    expect((host.querySelector('.pn-stage') as HTMLElement).style.maskImage).toContain('linear-gradient')
    v.setCursor(0, { smooth: false })
    v.flushNow()
    expect((host.querySelector('.pn-stage') as HTMLElement).style.maskImage).toBe('')
  })

  it('removes everything on destroy', () => {
    const { v } = view()
    v.destroy()
    views = []
    expect(host.children.length).toBe(0)
  })
})

describe('StripView bar numbers', () => {
  afterEach(() => readMessagesWith(() => ({ language: 'en-US', strings: {} })))

  it('draws later passes in the current language, also in segments kept detached meanwhile', () => {
    const messages = signal<Messages>({ language: 'en-US', strings: {} })
    readMessagesWith(() => messages.value)
    const base = testLayout(40)
    const layout: PreparedLayout = {
      ...base,
      occurrences: base.occurrences.map((o) =>
        o.occ === 1
          ? { ...o, label: '2 (pass 2)', number: '2', pass: 2 }
          : o.occ === 2
            ? { ...o, label: '3 (pass 2)' } // cached before the parts were kept: drawn as stored
            : o,
      ),
    }
    const v = new StripView(host, layout)
    views.push(v)
    v.flushNow()
    const texts = () => [...host.querySelectorAll('.pn-mnum')].slice(0, 3).map((t) => t.textContent)
    expect(texts()).toEqual(['1', '2 (pass 2)', '3 (pass 2)'])
    const french = { language: 'fr-FR', strings: { '{0} (pass {1})': '{0} (passage {1})' } } as const
    messages.value = french
    expect(texts()).toEqual(['1', '2 (passage 2)', '3 (pass 2)'])
    // Away (the first segment goes to the detached cache), a language change, and back.
    v.setCursor(30, { smooth: false })
    v.flushNow()
    expect(host.querySelector('[data-n="2"]')).toBeNull()
    messages.value = { language: 'en-US', strings: {} }
    const parsed = v.stats().parsedSegments
    v.setCursor(0, { smooth: false })
    v.flushNow()
    expect(v.stats().parsedSegments).toBe(parsed) // re-attached, not rebuilt
    expect(texts()).toEqual(['1', '2 (pass 2)', '3 (pass 2)'])
  })
})

describe('StripView pinned opening during glides (U125)', () => {
  // The opening clef/key/meter starts 20 px into the content; the context is 60 px wide, fade 32.
  const OPENING_X = 20
  const END = 60 + 32

  function pinnedView(): { v: StripView; layout: PreparedLayout } {
    const base = testLayout(40)
    const layout: PreparedLayout = {
      ...base,
      contextChanges: [{ x: 0, occ: 0, context: 0, glyphEnd: 90, openingX: OPENING_X }],
    }
    const v = new StripView(host, layout)
    views.push(v)
    v.flushNow()
    return { v, layout }
  }

  const content = () => host.querySelector<HTMLElement>('.pn-content')!
  const stickyX = () => transformX(host.querySelector('.pn-sticky-inner')!)
  const maskX = (el: string) => parseFloat(host.querySelector<HTMLElement>(el)!.style.maskPosition)
  const root = () => host.querySelector('.pn-strip')!
  const at = (t: number) => vi.spyOn(performance, 'now').mockReturnValue(t)

  /** On every frame: the block at max(edge, its engraved place), the masks slid to match. */
  function expectPinnedFrame(): void {
    const tx = transformX(content())
    const offset = Math.max(0, tx + OPENING_X)
    expect(stickyX()).toBeCloseTo(offset, 1)
    const shift = -END * Math.min(1, offset / 32)
    expect(maskX('.pn-stage')).toBeCloseTo(shift, 1)
    expect(maskX('.pn-sticky-staff')).toBeCloseTo(shift, 1)
  }

  it('draws a seek that pins the opening frame by frame, without reading layout', () => {
    const { v } = pinnedView()
    // Position 0: the music at 210 px, the opening at 230 px (not pinned).
    expect(transformX(content())).toBe(210)
    expect(stickyX()).toBe(230)
    expect(host.querySelector<HTMLElement>('.pn-sticky-staff')!.style.width).toBe(`${END}px`)
    at(1000)
    v.setCursor(2)
    v.flushNow()
    // Driven here: no CSS transition on the music, which starts where it was.
    expect(root().classList.contains('pn-instant')).toBe(true)
    expect(transformX(content())).toBe(210)
    expectPinnedFrame()
    const rect = vi.mocked(HTMLElement.prototype.getBoundingClientRect)
    const reads = rect.mock.calls.length
    const style = vi.spyOn(window, 'getComputedStyle')
    const seen: number[] = []
    for (const t of [1010, 1025, 1040, 1060, 1100, 1150]) {
      at(t)
      v.flushFrame()
      seen.push(transformX(content()))
      expect(root().classList.contains('pn-instant')).toBe(true)
      expectPinnedFrame()
    }
    expect(rect.mock.calls.length).toBe(reads)
    expect(style).not.toHaveBeenCalled()
    // It moves on a curve toward the target (−190 px) and passes the pin point on the way.
    for (let i = 1; i < seen.length; i++) expect(seen[i]).toBeLessThan(seen[i - 1]!)
    expect(seen[0]).toBeGreaterThan(-OPENING_X)
    expect(seen.at(-1)).toBeLessThan(-OPENING_X)
    // Landed: at the target, then the next frame lets CSS take over again.
    at(1181)
    v.flushFrame()
    expect(transformX(content())).toBe(-190)
    expect(stickyX()).toBe(0)
    expect(maskX('.pn-stage')).toBe(0)
    at(1200)
    v.flushFrame()
    expect(root().classList.contains('pn-instant')).toBe(false)
  })

  it('releases the opening on a seek back to the start, frame by frame', () => {
    const { v } = pinnedView()
    v.setCursor(2, { smooth: false })
    v.flushNow()
    expect(stickyX()).toBe(0)
    at(2000)
    v.setCursor(0)
    v.flushNow()
    for (const t of [2015, 2030, 2050, 2080, 2120, 2170, 2200]) {
      at(t)
      v.flushNow()
      expectPinnedFrame()
    }
    expect(transformX(content())).toBe(210)
    expect(stickyX()).toBe(230)
    expect(maskX('.pn-stage')).toBe(-END)
  })

  it('leaves a glide that keeps the opening pinned to the CSS transition', () => {
    const { v } = pinnedView()
    v.setCursor(10, { smooth: false })
    v.flushNow()
    at(3000)
    v.setCursor(12)
    v.flushNow()
    expect(root().classList.contains('pn-instant')).toBe(false)
    expect(transformX(content())).toBe(300 - (50 + 12 * MEASURE + 40))
    expect(stickyX()).toBe(0)
  })

  it('pans a wrap back to bar 1 frame by frame and keeps its timing while the transport moves on', () => {
    const { v } = pinnedView()
    v.setCursor(3, { smooth: false })
    v.flushNow()
    const from = transformX(content())
    at(4000)
    v.wrapTo(0)
    v.flushNow()
    expect(root().classList.contains('pn-wrap')).toBe(true)
    expect(root().classList.contains('pn-instant')).toBe(true)
    expect(transformX(content())).toBe(from)
    at(4100)
    v.flushNow()
    const mid = transformX(content())
    expect(mid).toBeGreaterThan(from)
    expect(mid).toBeLessThan(210)
    expectPinnedFrame()
    // The transport moves on from the loop start: the pan continues on its own clock.
    v.setCursor(0.02, { smooth: false })
    at(4200)
    v.flushNow()
    expect(root().classList.contains('pn-instant')).toBe(true)
    expect(transformX(content())).toBeGreaterThan(mid)
    expectPinnedFrame()
    at(4330)
    v.flushNow()
    const path = (v as unknown as { path: { smoothAt(p: number): number } }).path
    expect(transformX(content())).toBeCloseTo(300 - path.smoothAt(0.02), 1)
    expectPinnedFrame()
  })
})

/** Onsets at every bar start and half bar (the synthetic layout's anchors), as exact positions. */
function halfBarOnsets(n: number): Rational[] {
  const out: Rational[] = []
  for (let o = 0; o < n; o++) out.push(rat(o), rat(2 * o + 1, 2))
  return out
}

/** Layout x → client x at the initial scroll (first note at the fixed 300 px anchor). */
const client = (layoutX: number): number => layoutX + 210

function pointer(el: Element, type: string, x: number, id = 7): void {
  el.dispatchEvent(new PointerEvent(type, { pointerId: id, clientX: x, clientY: 150, bubbles: true }))
}

describe('StripView note-level loops (U21)', () => {
  it('draws note-level edges between the edge note and the entry before it', () => {
    const { v, layout } = view(40)
    v.setSnapPositions(halfBarOnsets(40))
    v.setLoop({ fromOcc: 2, toOcc: 4, start: rat(5, 2), end: rat(9, 2) })
    v.flushNow()
    const band = host.querySelector('.pn-loop') as HTMLElement
    const bar2 = layout.occurrences[2]!.x0
    const bar4 = layout.occurrences[4]!.x0
    // Halfway between the bar's first entry (x0 + 40) and the half-bar note (x0 + 120).
    expect(band.style.left).toBe(`${bar2 + 80}px`)
    expect(band.style.width).toBe(`${bar4 + 80 - (bar2 + 80)}px`)
    const [start, end] = [...host.querySelectorAll('.pn-handle')] as HTMLElement[]
    expect(start!.style.left).toBe(`${bar2 + 80}px`)
    expect(end!.style.left).toBe(`${bar4 + 80}px`)
  })

  it('snaps a dragged handle to note onsets and reports exact edges', () => {
    const changes: unknown[] = []
    const { v, layout } = view(40, { onLoopChange: (r) => changes.push(r) })
    v.setSnapPositions(halfBarOnsets(40))
    v.setLoop({ fromOcc: 2, toOcc: 4 })
    v.flushNow()
    const [, end] = [...host.querySelectorAll('.pn-handle')] as HTMLElement[]
    const bar3 = layout.occurrences[3]!.x0
    pointer(end!, 'pointerdown', client(layout.occurrences[4]!.x1))
    // Near the edge before occurrence 3's half-bar note: the loop ends just before that note.
    pointer(end!, 'pointermove', client(bar3 + 85))
    v.flushNow()
    expect((host.querySelector('.pn-loop') as HTMLElement).style.width).toBe(
      `${bar3 + 80 - layout.occurrences[2]!.x0}px`,
    )
    pointer(end!, 'pointerup', client(bar3 + 85))
    expect(changes).toEqual([{ fromOcc: 2, toOcc: 3, end: rat(7, 2) }])
    // Onto a barline: whole bars again.
    pointer(end!, 'pointerdown', client(bar3 + 80))
    pointer(end!, 'pointermove', client(layout.occurrences[4]!.x0 + 3))
    pointer(end!, 'pointerup', client(layout.occurrences[4]!.x0 + 3))
    expect(changes[1]).toEqual({ fromOcc: 2, toOcc: 3 })
  })

  it('never empties the loop of notes and never inverts', () => {
    const changes: unknown[] = []
    const { v, layout } = view(40, { onLoopChange: (r) => changes.push(r) })
    v.setSnapPositions(halfBarOnsets(40))
    v.setLoop({ fromOcc: 2, toOcc: 2, end: rat(5, 2) })
    v.flushNow()
    const [start] = [...host.querySelectorAll('.pn-handle')] as HTMLElement[]
    pointer(start!, 'pointerdown', client(layout.occurrences[2]!.x0))
    pointer(start!, 'pointermove', client(layout.occurrences[8]!.x0))
    pointer(start!, 'pointerup', client(layout.occurrences[8]!.x0))
    // The loop's only note is its first bar's downbeat: the start cannot pass it (no change).
    expect(changes).toEqual([])
  })

  it('arrow keys step one note, Shift+arrow one barline', () => {
    const changes: unknown[] = []
    const { v } = view(40, { onLoopChange: (r) => changes.push(r) })
    v.setSnapPositions(halfBarOnsets(40))
    v.setLoop({ fromOcc: 2, toOcc: 4 })
    v.flushNow()
    const [start, end] = [...host.querySelectorAll('.pn-handle')] as HTMLButtonElement[]
    end!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
    end!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', shiftKey: true, bubbles: true }))
    start!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }))
    expect(changes).toEqual([
      { fromOcc: 2, toOcc: 5, end: rat(11, 2) },
      { fromOcc: 2, toOcc: 5 },
      { fromOcc: 1, toOcc: 5, start: rat(3, 2) },
    ])
  })
})

describe('StripView playhead drag (U23)', () => {
  function draggable(opts: StripOptions = {}) {
    const seeks: Rational[] = []
    const taps: number[] = []
    const r = view(40, {
      onCursorSeek: (p) => void seeks.push(p),
      onSeekRequest: (o) => taps.push(o),
      cursorDragLabel: (p) => `at ${p.n}/${p.d}`,
      ...opts,
    })
    r.v.setSnapPositions(halfBarOnsets(40))
    r.v.setCursorDraggable(true)
    const grip = host.querySelector('.pn-cursor-grip')!
    const root = host.querySelector('.pn-strip')!
    return { ...r, seeks, taps, grip, root, cursor: host.querySelector('.pn-cursor')! }
  }

  it('scrubs the nearest note under the stationary cursor, shows the readout and seeks on release', () => {
    const { v, layout, seeks, grip, root, cursor } = draggable()
    const reads = vi.mocked(HTMLElement.prototype.getBoundingClientRect).mock.calls.length
    pointer(grip, 'pointerdown', client(90))
    const note = layout.occurrences[2]!.x0 + 120
    for (const dx of [5, 60, 200, note - 90 - 7]) {
      pointer(root, 'pointermove', client(90 + dx))
      v.flushNow()
    }
    // One layout read when the drag starts; none per move.
    expect(vi.mocked(HTMLElement.prototype.getBoundingClientRect).mock.calls.length - reads).toBe(1)
    expect(root.classList.contains('pn-cursor-dragging')).toBe(true)
    expect(transformX(cursor)).toBe(300)
    expect(host.querySelector('.pn-cursor-readout')!.textContent).toBe('at 5/2')
    // The selected note moves under the fixed bar while dragging.
    expect(transformX(host.querySelector('.pn-content')!) + note).toBe(300)
    pointer(root, 'pointerup', client(note - 7))
    v.flushNow()
    expect(seeks).toEqual([rat(5, 2)])
    expect(root.classList.contains('pn-cursor-dragging')).toBe(false)
  })

  it('a tap on the cursor lands on its own note; a refused seek puts the cursor back', () => {
    const refused: Rational[] = []
    const { v, seeks, taps, grip, root, cursor } = draggable({
      onCursorSeek: (p) => {
        refused.push(p)
        return false
      },
    })
    v.setNoteTaps(true)
    pointer(grip, 'pointerdown', client(90))
    pointer(root, 'pointermove', client(94))
    pointer(root, 'pointerup', client(94))
    expect(refused).toEqual([rat(0)])
    expect(taps).toEqual([])
    pointer(grip, 'pointerdown', client(90))
    pointer(root, 'pointermove', client(500))
    v.flushNow()
    expect(transformX(cursor)).toBe(300)
    expect(transformX(host.querySelector('.pn-content')!)).not.toBe(210)
    pointer(root, 'pointerup', client(500))
    v.flushNow()
    expect(seeks).toEqual([])
    expect(transformX(cursor)).toBe(300)
  })

  it('a paused tap glides the tapped bar’s nearest note under the cursor, also in Repeat mode; a bar without notes seeks the bar', () => {
    const seeks: Rational[] = []
    const { v, taps, root } = draggable({
      // The session echoes the seek at once with `smooth: false` (an accompaniment).
      onCursorSeek: (p) => {
        seeks.push(p)
        v.setCursor(p.n / p.d, { smooth: false })
      },
    })
    // Repeat mode: the playhead cannot be dragged, but a tap still lands on a note (U177).
    v.setCursorDraggable(false)
    v.setNoteTaps(true)
    v.setSnapPositions(halfBarOnsets(3))
    // Late in bar 1: nearer bar 2's first note (x 290) than its own second one (x 170).
    pointer(root, 'pointerdown', client(240))
    pointer(root, 'pointerup', client(240))
    v.flushNow()
    expect(seeks).toEqual([rat(1, 2)])
    expect(transformX(host.querySelector('.pn-content')!) + 170).toBe(300)
    expect(root.classList.contains('pn-instant')).toBe(false)
    // Bar 4 has no note of the hands.
    pointer(root, 'pointerdown', client(700))
    pointer(root, 'pointerup', client(700))
    expect(taps).toEqual([3])
    expect(seeks).toHaveLength(1)
  })

  it('a tap while the music moves seeks the bar under the finger when it landed', () => {
    const taps: number[] = []
    const { v } = view(40, { onSeekRequest: (o) => taps.push(o) })
    const root = host.querySelector('.pn-strip')!
    // Late in bar 1; playback then carries the music 80 px on before the finger lifts.
    pointer(root, 'pointerdown', client(240))
    v.setCursor(0.5, { smooth: false })
    v.flushNow()
    pointer(root, 'pointerup', client(240))
    expect(taps).toEqual([0])
  })

  it('keeps the real position from setCursor while dragging and is off when not draggable', () => {
    const { v, seeks, taps, grip, root, cursor } = draggable()
    pointer(grip, 'pointerdown', client(90))
    pointer(root, 'pointermove', client(400))
    v.setCursor(0.5)
    v.flushNow()
    expect(transformX(cursor)).toBe(300)
    // Disabling (playback started) cancels the drag and restores the real position.
    v.setCursorDraggable(false)
    v.flushNow()
    expect(root.classList.contains('pn-cursor-dragging')).toBe(false)
    expect(transformX(cursor)).toBe(300)
    expect(transformX(host.querySelector('.pn-content')!) + 170).toBe(300)
    pointer(root, 'pointerup', client(400))
    expect(seeks).toEqual([])
    // Not draggable: a press on the cursor is an ordinary tap.
    pointer(grip, 'pointerdown', 300)
    pointer(root, 'pointerup', 300)
    expect(taps).toEqual([0])
  })

  it('arrow keys seek note by note, Shift by bar, Home / End to the ends; off when not draggable', () => {
    const { v, layout, seeks, grip, cursor } = draggable()
    const key = (k: string, shiftKey = false): boolean =>
      grip.dispatchEvent(new KeyboardEvent('keydown', { key: k, shiftKey, bubbles: true, cancelable: true }))
    expect(grip.getAttribute('role')).toBe('slider')
    expect(grip.hasAttribute('inert')).toBe(false)
    grip.dispatchEvent(new FocusEvent('focus'))
    expect(grip.getAttribute('aria-valuetext')).toBe('at 0/1')
    expect(key('ArrowRight')).toBe(false) // default prevented
    v.flushNow()
    expect(seeks).toEqual([rat(1, 2)])
    expect(transformX(cursor)).toBe(300)
    expect(transformX(host.querySelector('.pn-content')!) + layout.occurrences[0]!.x0 + 120).toBe(300)
    expect(grip.getAttribute('aria-valuetext')).toBe('at 1/2')
    expect(host.querySelector('.pn-cursor-readout')!.textContent).toBe('at 1/2')
    key('ArrowRight', true)
    key('ArrowRight', true)
    expect(seeks.slice(1)).toEqual([rat(1), rat(2)])
    key('ArrowLeft')
    key('ArrowLeft', true)
    key('ArrowLeft', true)
    expect(seeks.slice(3)).toEqual([rat(3, 2), rat(1), rat(0)])
    key('ArrowLeft') // already at the first onset: nothing to seek
    key('End')
    key('Home')
    expect(seeks.slice(6)).toEqual([rat(79, 2), rat(0)])
    v.flushNow()
    expect(transformX(cursor)).toBe(300)
    expect(grip.getAttribute('aria-valuenow')).toBe('0')
    expect(grip.getAttribute('aria-valuemax')).toBe('79')
    // Playing: the grip is inert (not focusable) and keys do nothing.
    v.setCursorDraggable(false)
    expect(grip.hasAttribute('inert')).toBe(true)
    expect(key('ArrowRight')).toBe(true)
    expect(seeks).toHaveLength(8)
  })

  it('a refused keyboard seek leaves the cursor where it was', () => {
    const { v, seeks, grip, cursor } = draggable({ onCursorSeek: () => false })
    grip.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
    v.flushNow()
    expect(seeks).toEqual([])
    expect(transformX(cursor)).toBe(300)
  })

  it('a keyboard seek after browsing starts at the cursor’s own note and restores following (U151)', () => {
    const { v, seeks, grip, root } = draggable()
    v.setBrowseEnabled(true)
    root.dispatchEvent(new WheelEvent('wheel', { deltaX: 280, bubbles: true }))
    v.flushNow()
    grip.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
    expect(seeks).toEqual([rat(1, 2)])
    expect(v.isBrowsing()).toBe(false)
  })

  it('a refused keyboard seek after browsing preserves the inspected position', () => {
    const { v, grip, root } = draggable({ onCursorSeek: () => false })
    v.setBrowseEnabled(true)
    root.dispatchEvent(new WheelEvent('wheel', { deltaX: 280, bubbles: true }))
    v.flushNow()
    const before = transformX(host.querySelector('.pn-content')!)
    grip.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }))
    v.flushNow()
    expect(v.isBrowsing()).toBe(true)
    expect(transformX(host.querySelector('.pn-content')!)).toBe(before)
  })

  it('scrolls the music near the edges while dragging and keeps snapping under the finger', () => {
    const frames: FrameRequestCallback[] = []
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => frames.push(cb))
    vi.stubGlobal('cancelAnimationFrame', () => undefined)
    const { seeks, grip, root } = draggable()
    const content = host.querySelector('.pn-content')!
    pointer(grip, 'pointerdown', client(90))
    pointer(root, 'pointermove', client(880))
    for (let i = 0; i < 20; i++) frames.splice(0).forEach((cb) => cb(0))
    expect(transformX(content)).toBeLessThan(12 - 200)
    pointer(root, 'pointerup', client(880))
    expect(seeks).toHaveLength(1)
    // The note under the finger after scrolling, beyond what was on screen at the start.
    expect(seeks[0]!.n / seeks[0]!.d).toBeGreaterThan(4)
    vi.unstubAllGlobals()
  })
})

describe('StripView teacher corrections', () => {
  const box = (el: Element) => {
    const s = (el as SVGSVGElement).style
    const left = parseFloat(s.left)
    const top = parseFloat(s.top)
    return {
      left,
      top,
      right: left + Number(el.getAttribute('width')),
      bottom: top + Number(el.getAttribute('height')),
    }
  }

  it('draws one red-pen mark per correction around its notes, staggered left to right, in words only when it keeps happening (U190)', () => {
    const { v, layout } = view(40)
    v.setCorrections([
      { notes: [4], kind: 'early', text: 'Too soon', repeat: 2 },
      { notes: [0], kind: 'wrong', text: 'Wrong note' },
      // A chord on both staves: one ring per staff.
      { notes: [2, 3], kind: 'late', text: 'Too late' },
      { notes: [9999], kind: 'wrong', text: 'Wrong note' }, // no geometry: not drawn
    ])
    expect(host.querySelectorAll('.pn-corr')).toHaveLength(0) // built in the next frame
    v.flushNow()
    const marks = [...host.querySelectorAll('.pn-corrs > .pn-corr')]
    expect(marks.map((m) => m.getAttribute('class'))).toEqual([
      'pn-corr pn-corr-wrong',
      'pn-corr pn-corr-late',
      'pn-corr pn-corr-early pn-corr-repeat',
    ])
    expect(marks.map((m) => m.querySelector('.pn-corr-label')?.textContent)).toEqual([
      undefined,
      undefined,
      'Too soon ×2',
    ])
    expect(marks.map((m) => m.querySelectorAll('.pn-corr-leader').length)).toEqual([0, 0, 1])
    expect(marks.map((m) => m.querySelectorAll('.pn-corr-ring').length)).toEqual([1, 2, 2])
    expect(marks.map((m) => (m as SVGSVGElement).style.animationDelay)).toEqual(['', '40ms', '80ms'])
    // Around the notehead, centered on it (content y = layout y − top).
    const head = layout.notes[0]!.head
    const b = box(marks[0]!)
    expect(b.left).toBeLessThan(head.x)
    expect(b.right).toBeGreaterThan(head.x + head.w)
    expect(b.top).toBeLessThan(head.y - layout.top)
    expect(b.bottom).toBeGreaterThan(head.y + head.h - layout.top)
    expect((b.left + b.right) / 2).toBeCloseTo(head.x + head.w / 2)
    // The chord's mark spans both staves' noteheads.
    const chord = box(marks[1]!)
    expect(chord.top).toBeLessThan(layout.notes[2]!.head.y - layout.top)
    expect(chord.bottom).toBeGreaterThan(layout.notes[3]!.head.y + layout.notes[3]!.head.h - layout.top)
    // The same marks again change nothing.
    v.setCorrections([
      { notes: [4], kind: 'early', text: 'Too soon', repeat: 2 },
      { notes: [0], kind: 'wrong', text: 'Wrong note' },
      { notes: [2, 3], kind: 'late', text: 'Too late' },
      { notes: [9999], kind: 'wrong', text: 'Wrong note' },
    ])
    v.flushNow()
    expect(host.querySelectorAll('.pn-corr')).toHaveLength(3)
    expect(host.querySelector('.pn-corr-leave')).toBeNull()
  })

  it('clearing fades the marks out and removes them when their animation ends', () => {
    const { v } = view(40)
    v.setCorrections([
      { notes: [0], kind: 'wrong', text: 'Wrong note' },
      { notes: [2], kind: 'late', text: 'Too late' },
    ])
    v.flushNow()
    v.setCorrections([])
    v.flushNow()
    const leaving = [...host.querySelectorAll('.pn-corr')]
    expect(leaving).toHaveLength(2)
    expect(leaving.every((m) => m.classList.contains('pn-corr-leave'))).toBe(true)
    expect(leaving.every((m) => (m as SVGSVGElement).style.animationDelay === '')).toBe(true)
    leaving[0]!.dispatchEvent(new Event('animationend', { bubbles: true }))
    expect(host.querySelectorAll('.pn-corr')).toHaveLength(1)
    leaving[1]!.dispatchEvent(new Event('animationend', { bubbles: true }))
    expect(host.querySelectorAll('.pn-corr')).toHaveLength(0)
  })

  it('new marks replace the old ones, which leave by the fallback timer without an animationend', () => {
    vi.useFakeTimers()
    const { v } = view(40)
    v.setCorrections([{ notes: [0], kind: 'wrong', text: 'Wrong note' }])
    v.flushNow()
    v.setCorrections([{ notes: [6], kind: 'early', text: 'Too soon' }])
    v.flushNow()
    expect(host.querySelectorAll('.pn-corr')).toHaveLength(2)
    vi.advanceTimersByTime(300)
    const left = [...host.querySelectorAll('.pn-corr')]
    expect(left.map((m) => m.getAttribute('class'))).toEqual(['pn-corr pn-corr-early'])
  })

  /** A label's text box in layout px from its baseline (19 px text in a 23 px row). */
  const labelOf = (mark: Element) => mark.querySelector('.pn-corr-label')
  const baseline = (mark: Element) => Number(labelOf(mark)!.getAttribute('y'))
  const lineOf = (mark: Element, cls: string) => {
    const l = mark.querySelector(`.${cls}`)!
    return ['x1', 'y1', 'x2', 'y2'].map((a) => Number(l.getAttribute(a)))
  }

  it('every kind is a red-pen mark with its own class and a paper-haloed label', () => {
    const { v } = view(40)
    const kinds = ['wrong', 'early', 'late', 'accidental', 'octave', 'spread', 'tie'] as const
    v.setCorrections(kinds.map((kind, i) => ({ notes: [i * 4], kind, text: kind, repeat: 2 })))
    v.flushNow()
    const marks = [...host.querySelectorAll('.pn-corr')]
    expect(marks.map((m) => m.getAttribute('class'))).toEqual(kinds.map((k) => `pn-corr pn-corr-${k} pn-corr-repeat`))
    expect(marks.every((m) => m.querySelectorAll('.pn-corr-ring').length === 2)).toBe(true)
    expect(marks.every((m) => labelOf(m)!.getAttribute('class') === 'pn-corr-label pn-corr-halo')).toBe(true)
    expect(marks.map((m) => labelOf(m)!.textContent)).toEqual(kinds.map((k) => `${k} ×2`))
  })

  it('labels sit in a band beyond the staves, never over notation, with a leader to the ring', () => {
    const { v, layout } = view(40)
    v.setCorrections([
      { notes: [20], kind: 'wrong', text: 'F♯, not F', repeat: 2 }, // top staff
      { notes: [25], kind: 'late', text: 'Too late', repeat: 2 }, // bottom staff
      { notes: [30, 31], kind: 'octave', text: 'Wrong octave ↑', repeat: 2 }, // both staves: one label
    ])
    v.flushNow()
    const [top, bottom, chord] = [...host.querySelectorAll('.pn-corr')]
    const topHead = layout.notes[20]!.head
    const bottomHead = layout.notes[25]!.head
    // Above the top staff, clear of the noteheads' stems (36 px) and the measure numbers.
    expect(baseline(top!)).toBeLessThan(Math.min(STAVES[0]!.top, topHead.y - 36))
    expect(baseline(top!)).toBeLessThan(layout.occurrences[10]!.labelBox.y)
    expect(labelOf(top!)!.getAttribute('text-anchor')).toBe('middle')
    expect(Number(labelOf(top!)!.getAttribute('x'))).toBeCloseTo(topHead.x + topHead.w / 2)
    // The leader runs down from the label to the ring's top, at the ring's center.
    const [lx1, ly1, lx2, ly2] = lineOf(top!, 'pn-corr-leader')
    expect(lx1).toBeCloseTo(topHead.x + topHead.w / 2)
    expect(lx2).toBe(lx1)
    expect(ly1).toBeGreaterThan(baseline(top!))
    expect(ly2).toBeGreaterThan(ly1!)
    expect(ly2).toBeLessThan(topHead.y)
    // Below the bottom staff for a bottom-staff mark; its leader runs up to the ring.
    expect(baseline(bottom!) - 12).toBeGreaterThanOrEqual(Math.max(STAVES[1]!.bottom, bottomHead.y + bottomHead.h + 36))
    const [, by1, , by2] = lineOf(bottom!, 'pn-corr-leader')
    expect(by1).toBeLessThan(baseline(bottom!))
    expect(by2).toBeLessThan(by1!)
    expect(by2).toBeGreaterThan(bottomHead.y + bottomHead.h)
    // A chord on both staves: two rings share one label, in the top band.
    expect(chord!.querySelectorAll('.pn-corr-ring')).toHaveLength(4)
    expect(chord!.querySelectorAll('.pn-corr-label')).toHaveLength(1)
    expect(baseline(chord!)).toBeLessThan(STAVES[0]!.top)
    // Only a spread chord joins its rings.
    expect(chord!.querySelector('.pn-corr-link')).toBeNull()
    // The mark's box holds its label and rings.
    const b = box(chord!)
    expect(b.top).toBeLessThan(baseline(chord!) - 12 - layout.top)
    expect(b.bottom).toBeGreaterThan(layout.notes[31]!.head.y + layout.notes[31]!.head.h - layout.top)
  })

  it('a label that would overlap another moves one row farther from the staff, up to three rows, then drops', () => {
    const { v } = view(40)
    // Labels far wider than a bar (200 px): each overlaps those to its left in the top band.
    const long = 'x'.repeat(100)
    v.setCorrections([
      { notes: [20], kind: 'wrong', text: long, repeat: 2 },
      { notes: [22], kind: 'wrong', text: long, repeat: 2 },
      { notes: [24], kind: 'wrong', text: long, repeat: 2 },
      { notes: [26], kind: 'wrong', text: long, repeat: 2 },
      { notes: [23], kind: 'late', text: long, repeat: 2 }, // bottom staff: its own band
      { notes: [36], kind: 'early', text: 'Too soon', repeat: 2 }, // far right: clear of them all
    ])
    v.flushNow()
    const marks = [...host.querySelectorAll('.pn-corr')]
    const byNote = (cls: string, i: number) => marks.filter((m) => m.classList.contains(cls))[i]!
    const top = [0, 1, 2, 3].map((i) => byNote('pn-corr-wrong', i))
    expect(top.slice(0, 3).map((m) => labelOf(m)!.getAttribute('data-row'))).toEqual(['0', '1', '2'])
    // One row (23 px) farther from the staff each time.
    expect(baseline(top[0]!) - baseline(top[1]!)).toBeCloseTo(23)
    expect(baseline(top[1]!) - baseline(top[2]!)).toBeCloseTo(23)
    // No room in three rows: the ring stays without text or leader.
    expect(labelOf(top[3]!)).toBeNull()
    expect(top[3]!.querySelector('.pn-corr-leader')).toBeNull()
    expect(top[3]!.querySelectorAll('.pn-corr-ring')).toHaveLength(2)
    expect(labelOf(byNote('pn-corr-late', 0))!.getAttribute('data-row')).toBe('0')
    expect(labelOf(byNote('pn-corr-early', 0))!.getAttribute('data-row')).toBe('0')
  })

  it('a spread chord across the staves joins its rings with a red line under them', () => {
    const { v, layout } = view(40)
    v.setCorrections([
      { notes: [20, 21], kind: 'spread', text: 'Together' },
      { notes: [30], kind: 'spread', text: 'Together' }, // one staff: one ring, nothing to join
    ])
    v.flushNow()
    const [cross, single] = [...host.querySelectorAll('.pn-corr')]
    const link = cross!.querySelector('.pn-corr-link')!
    // Drawn first: under the rings (and the leader), inside the same mark element.
    expect(cross!.firstElementChild).toBe(link)
    const [x1, y1, x2, y2] = lineOf(cross!, 'pn-corr-link')
    const top = layout.notes[20]!.head
    const bottom = layout.notes[21]!.head
    expect(x1).toBeCloseTo(top.x + top.w / 2)
    expect(x2).toBeCloseTo(bottom.x + bottom.w / 2)
    // From the top ring's edge to the bottom ring's edge, clear of both noteheads.
    expect(y1).toBeGreaterThan(top.y + top.h)
    expect(y2).toBeLessThan(bottom.y)
    expect(y2).toBeGreaterThan(y1!)
    expect(single!.querySelector('.pn-corr-link')).toBeNull()
  })

  it('draws a recurring mistake (repeat >= 2) with pn-corr-repeat, two rings per staff and ×N label', () => {
    const { v } = view(40)
    v.setCorrections([
      { notes: [0], kind: 'wrong', text: 'Wrong note', repeat: 3 },
      { notes: [2, 3], kind: 'spread', text: 'Together', repeat: 2 },
    ])
    v.flushNow()
    const [single, chord] = [...host.querySelectorAll('.pn-corrs > .pn-corr')]
    expect(single!.getAttribute('class')).toBe('pn-corr pn-corr-wrong pn-corr-repeat')
    expect(labelOf(single!)!.textContent).toBe('Wrong note ×3')
    const singleRings = [...single!.querySelectorAll('.pn-corr-ring')]
    expect(singleRings).toHaveLength(2)
    expect(singleRings[0]!.getAttribute('d')).not.toBe(singleRings[1]!.getAttribute('d'))
    expect(singleRings[0]!.getAttribute('transform')).not.toBe(singleRings[1]!.getAttribute('transform'))
    // Chord on two staves: two rings per staff (4 total), spread link unchanged.
    expect(chord!.getAttribute('class')).toBe('pn-corr pn-corr-spread pn-corr-repeat')
    expect(labelOf(chord!)!.textContent).toBe('Together ×2')
    expect(chord!.querySelectorAll('.pn-corr-ring')).toHaveLength(4)
    expect(chord!.querySelector('.pn-corr-link')).not.toBeNull()
  })

  it('draws marks with repeat absent, 0 or 1 identically to ordinary marks', () => {
    const htmlFor = (repeat?: number) => {
      const { v } = view(40)
      const mark =
        repeat === undefined
          ? { notes: [0], kind: 'wrong' as const, text: 'Wrong note' }
          : { notes: [0], kind: 'wrong' as const, text: 'Wrong note', repeat }
      v.setCorrections([mark])
      v.flushNow()
      const html = host.querySelector('.pn-corrs > .pn-corr')!.outerHTML
      v.destroy()
      return html
    }
    const base = htmlFor(undefined)
    expect(htmlFor(0)).toBe(base)
    expect(htmlFor(1)).toBe(base)
  })

  it('redraws when only repeat changes (e.g. repeat: 2 to repeat: 3)', () => {
    const { v } = view(40)
    v.setCorrections([{ notes: [0], kind: 'wrong', text: 'Wrong note', repeat: 2 }])
    v.flushNow()
    v.setCorrections([{ notes: [0], kind: 'wrong', text: 'Wrong note', repeat: 3 }])
    v.flushNow()
    const current = host.querySelector('.pn-corr:not(.pn-corr-leave)')!
    expect(labelOf(current)!.textContent).toBe('Wrong note ×3')
  })

  it('keeps setCorrections SVG output byte-identical', () => {
    const { v } = view(40)
    v.setCorrections([{ notes: [0], kind: 'wrong', text: 'Wrong note' }])
    v.flushNow()
    const html = host.querySelector('.pn-corrs > .pn-corr')!.outerHTML
    expect(html).toContain('class="pn-corr pn-corr-wrong"')
    expect(html).toBe(
      '<svg class="pn-corr pn-corr-wrong" viewBox="69.1 100.25 41.8 39.5" width="41.8" height="39.5" style="left: 69.1px; top: 40.25px;"><path class="pn-corr-ring" d="M76.1 112.52A16.18 15.08 0 0 0 76.53 128.56A16.44 15.32 0 0 0 92.47 135.26A16.69 15.55 0 0 0 106.07 124.61A16.94 15.79 0 0 0 101.6 108.33A17.2 16.03 0 0 0 83.66 104.98A17.45 16.26 0 0 0 72.47 118.8" transform="rotate(-3 90 120)"></path></svg>',
    )
  })
})

describe('reminders (setReminders)', () => {
  it('mounts the reminders layer under the engraving, above the loop band, with aria-hidden', () => {
    view(40)
    const content = host.querySelector('.pn-content')!
    const rem = content.querySelector('.pn-reminders')!
    expect(rem.getAttribute('aria-hidden')).toBe('true')
    const children = [...content.children]
    const at = (sel: string) => children.indexOf(content.querySelector(sel)!)
    expect(at('.pn-loop')).toBeLessThan(at('.pn-reminders'))
    expect(at('.pn-reminders')).toBeLessThan(at('.pn-segs'))
  })

  it('draws reminders on the next frame, skips identical sets, and clears on []', () => {
    const { v } = view(40)
    v.setReminders([
      { notes: [0], level: 'faint' },
      { notes: [1], level: 'firm' },
      { notes: [9999], level: 'faint' },
    ])
    expect(host.querySelectorAll('.pn-reminder')).toHaveLength(0)
    v.flushNow()
    const marks = [...host.querySelectorAll('.pn-reminders > .pn-reminder')]
    expect(marks).toHaveLength(2)
    expect(marks[0]!.classList.contains('pn-reminder-faint')).toBe(true)
    expect(marks[1]!.classList.contains('pn-reminder-firm')).toBe(true)

    // Identical set again is a no-op (same DOM nodes, no leaving marks).
    const firstNode = marks[0]!
    v.setReminders([
      { notes: [0], level: 'faint' },
      { notes: [1], level: 'firm' },
      { notes: [9999], level: 'faint' },
    ])
    v.flushNow()
    expect(host.querySelector('.pn-reminders > .pn-reminder')).toBe(firstNode)
    expect(host.querySelector('.pn-reminder-leave')).toBeNull()

    // Clearing fades out and removes on animationend.
    v.setReminders([])
    v.flushNow()
    const leaving = [...host.querySelectorAll('.pn-reminder')]
    expect(leaving).toHaveLength(2)
    expect(leaving.every((el) => el.classList.contains('pn-reminder-leave'))).toBe(true)
    for (const el of leaving) el.dispatchEvent(new Event('animationend', { bubbles: true }))
    expect(host.querySelectorAll('.pn-reminder')).toHaveLength(0)
  })

  it('redraws reminders at new positions after a re-layout', () => {
    const layout1 = testLayout(40)
    const v1 = new StripView(host, layout1, {})
    v1.setReminders([{ notes: [0], level: 'faint' }])
    v1.flushNow()
    const left1 = Number.parseFloat(host.querySelector<HTMLElement>('.pn-reminder')!.style.left)
    v1.destroy()

    host.innerHTML = ''
    const layout2 = testLayout(40)
    const n0 = layout2.notes[0]!
    ;(layout2.notes as unknown as unknown[])[0] = { ...n0, head: { ...n0.head, x: n0.head.x + 40 } }
    const v2 = new StripView(host, layout2, {})
    v2.setReminders([{ notes: [0], level: 'faint' }])
    v2.flushNow()
    const left2 = Number.parseFloat(host.querySelector<HTMLElement>('.pn-reminder')!.style.left)
    expect(left2 - left1).toBeCloseTo(40)
    v2.destroy()
  })
})

describe('a notehead copied into a neighboring segment', () => {
  /** Note 8 (bar 5, segment 1) also drawn in segment 0, as PF6 copies a measure reaching into it. */
  const withCopy = () => {
    const layout = testLayout(40)
    const s0 = layout.segments[0]!
    const h = layout.notes[8]!.head
    const copy = `<g class="vf-stavenote" data-h="R"><g class="vf-notehead" data-n="8"><path d="M${h.x} ${h.y}h12v10h-12z"></path></g></g>`
    ;(s0 as { svg: string }).svg = s0.svg.replace('</svg>', `${copy}</svg>`)
    return layout
  }

  it('keeps the owner halo when the neighbor holding a copy detaches', () => {
    const v = new StripView(host, withCopy(), {})
    views.push(v)
    v.setCursor(4, { smooth: false })
    v.flushNow()
    v.setTargets([8])
    v.flushNow()
    v.setCursor(10.2, { smooth: false })
    v.flushNow()
    expect(host.querySelector('.pn-seg[data-segment="0"]')).toBeNull()
    expect(host.querySelector('.pn-seg[data-segment="1"] .pn-halo')).not.toBeNull()
  })

  it('draws the halo in the owner segment when the neighbor attaches first', () => {
    const v = new StripView(host, withCopy(), {})
    views.push(v)
    v.setTargets([8])
    v.flushNow()
    expect(host.querySelector('.pn-seg[data-segment="0"] .pn-halo')).toBeNull()
    expect(host.querySelector('.pn-seg[data-segment="1"] .pn-halo')).not.toBeNull()
    expect(host.querySelectorAll('.pn-halo')).toHaveLength(1)
  })

  it('colors the copied notehead too, and clears it', () => {
    const v = new StripView(host, withCopy(), {})
    views.push(v)
    v.flushNow()
    v.setTargets([8])
    v.flushNow()
    const heads = () => [...host.querySelectorAll('[data-n="8"]')]
    expect(heads()).toHaveLength(2)
    expect(heads().every((h) => h.classList.contains('pn-target'))).toBe(true)
    v.setTargets([])
    v.flushNow()
    expect(heads().some((h) => h.classList.contains('pn-target'))).toBe(false)
    expect(host.querySelector('.pn-halo')).toBeNull()
  })

  it('keeps the target halo after browsing ahead and returning', () => {
    const v = new StripView(host, withCopy(), {})
    views.push(v)
    v.setBrowseEnabled(true)
    v.setCursor(4, { smooth: false })
    v.flushNow()
    v.setTargets([8])
    v.flushNow()
    const root = host.querySelector('.pn-strip')!
    const p = (t: string, x: number) =>
      root.dispatchEvent(new PointerEvent(t, { pointerId: 3, clientX: x, clientY: 150, bubbles: true }))
    p('pointerdown', 800)
    p('pointermove', 600)
    p('pointermove', -700)
    p('pointerup', -700)
    v.flushNow()
    v.returnToCurrent()
    v.flushNow()
    expect(host.querySelector('.pn-seg[data-segment="1"] .pn-halo')).not.toBeNull()
  })
})

describe('StripView zoom preference', () => {
  it('counter-scales loop controls at the initial zoom', () => {
    const { v } = view(40, { initialZoom: 1.5 })
    expect(v.zoom()).toBe(1.5)
    expect(host.querySelector<HTMLElement>('.pn-strip')!.style.getPropertyValue('--pn-inv-zoom')).toBe(String(1 / 1.5))
  })

  it('does not report a fit clamp as the user zoom, and restores it when there is room', () => {
    const zooms: number[] = []
    let observe: (() => void) | null = null
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(cb: () => void) {
          observe = cb
        }
        observe(): void {}
        disconnect(): void {}
      },
    )
    const { v } = view(40, { initialZoom: 2, onZoomChange: (z) => zooms.push(z) })
    expect(zooms).toEqual([])
    expect(v.zoom()).toBeCloseTo(300 / (240 - 100 + 56))
    const rect = host.getBoundingClientRect()
    vi.mocked(HTMLElement.prototype.getBoundingClientRect).mockReturnValue({ ...rect, height: 600, bottom: 600 })
    observe!()
    expect(v.zoom()).toBe(2)
    expect(zooms).toEqual([])
    vi.unstubAllGlobals()
  })
})

describe('StripView loop handle drag', () => {
  it('does not resurrect a loop cleared while a handle is held', () => {
    const changes: unknown[] = []
    const { v, layout } = view(40, { onLoopChange: (r) => changes.push(r) })
    v.setLoop({ fromOcc: 2, toOcc: 4 })
    v.flushNow()
    const [, end] = [...host.querySelectorAll('.pn-handle')] as HTMLElement[]
    const p = (t: string, x: number) =>
      end!.dispatchEvent(new PointerEvent(t, { pointerId: 7, clientX: x, clientY: 150, bubbles: true }))
    p('pointerdown', layout.occurrences[4]!.x1 + 210)
    p('pointermove', layout.occurrences[6]!.x1 + 210)
    v.setLoop(null)
    v.setLoopEditable(false)
    p('pointerup', layout.occurrences[6]!.x1 + 210)
    v.flushNow()
    expect(changes).toEqual([])
  })

  it('does not commit a drag when the loop is locked mid-drag', () => {
    const changes: unknown[] = []
    const { v, layout } = view(40, { onLoopChange: (r) => changes.push(r) })
    v.setLoop({ fromOcc: 2, toOcc: 4 })
    v.flushNow()
    const [, end] = [...host.querySelectorAll('.pn-handle')] as HTMLElement[]
    const p = (t: string, x: number) =>
      end!.dispatchEvent(new PointerEvent(t, { pointerId: 7, clientX: x, clientY: 150, bubbles: true }))
    p('pointerdown', layout.occurrences[4]!.x1 + 210)
    p('pointermove', layout.occurrences[6]!.x1 + 210)
    v.setLoopEditable(false)
    v.setLoopEditable(true)
    p('pointerup', layout.occurrences[6]!.x1 + 210)
    v.flushNow()
    expect(changes).toEqual([])
    expect(end!.classList.contains('pn-grab')).toBe(false)
  })
  it.each(['pointercancel', 'lostpointercapture'])('does not commit a loop edit after %s', (type) => {
    const changes: unknown[] = []
    const { v, layout } = view(40, { onLoopChange: (r) => changes.push(r) })
    v.setLoop({ fromOcc: 2, toOcc: 4 })
    v.flushNow()
    const band = host.querySelector('.pn-loop') as HTMLElement
    const width = band.style.width
    const [, end] = [...host.querySelectorAll('.pn-handle')] as HTMLElement[]
    pointer(end!, 'pointerdown', client(layout.occurrences[4]!.x1))
    pointer(end!, 'pointermove', client(layout.occurrences[6]!.x1))
    v.flushNow()
    expect(band.style.width).not.toBe(width)
    pointer(end!, type, client(layout.occurrences[6]!.x1))
    v.flushNow()
    // Canceling a drag keeps the original passage.
    expect(changes).toEqual([])
    expect(band.style.width).toBe(width)
    expect(end!.classList.contains('pn-grab')).toBe(false)
    // A fresh drag on the same handle still works and commits.
    pointer(end!, 'pointerdown', client(layout.occurrences[4]!.x1))
    pointer(end!, 'pointermove', client(layout.occurrences[5]!.x1))
    pointer(end!, 'pointerup', client(layout.occurrences[5]!.x1))
    expect(changes).toEqual([{ fromOcc: 2, toOcc: 5 }])
  })

  it('a handle drag that scrolled the music browses, commits the loop, then reports the release (U95)', () => {
    const frames: FrameRequestCallback[] = []
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => frames.push(cb))
    vi.stubGlobal('cancelAnimationFrame', () => undefined)
    const events: string[] = []
    const { v, layout } = view(40, {
      onLoopChange: () => events.push('loop'),
      onBrowse: (b) => events.push(b ? 'browse' : 'return'),
      onBrowseRelease: () => events.push('release'),
    })
    v.setBrowseEnabled(true)
    v.setLoop({ fromOcc: 2, toOcc: 4 })
    v.flushNow()
    const [, end] = [...host.querySelectorAll('.pn-handle')] as HTMLElement[]
    pointer(end!, 'pointerdown', client(layout.occurrences[4]!.x1))
    pointer(end!, 'pointermove', client(880))
    for (let i = 0; i < 20; i++) frames.splice(0).forEach((cb) => cb(0))
    expect(events).toEqual([])
    pointer(end!, 'pointerup', client(880))
    expect(events).toEqual(['browse', 'loop', 'release'])
    vi.unstubAllGlobals()
  })

  it('commits once when the capture is lost after the release', () => {
    const changes: unknown[] = []
    const { v, layout } = view(40, { onLoopChange: (r) => changes.push(r) })
    v.setLoop({ fromOcc: 2, toOcc: 4 })
    v.flushNow()
    const [, end] = [...host.querySelectorAll('.pn-handle')] as HTMLElement[]
    pointer(end!, 'pointerdown', client(layout.occurrences[4]!.x1))
    pointer(end!, 'pointermove', client(layout.occurrences[6]!.x1))
    pointer(end!, 'pointerup', client(layout.occurrences[6]!.x1))
    pointer(end!, 'lostpointercapture', client(layout.occurrences[6]!.x1))
    v.flushNow()
    expect(changes).toEqual([{ fromOcc: 2, toOcc: 6 }])
    const band = host.querySelector('.pn-loop') as HTMLElement
    expect(band.style.width).toBe(`${layout.occurrences[6]!.x1 - layout.occurrences[2]!.x0}px`)
  })

  it('follows only the pointer that started the drag', () => {
    const changes: unknown[] = []
    const { v, layout } = view(40, { onLoopChange: (r) => changes.push(r) })
    v.setLoop({ fromOcc: 2, toOcc: 6 })
    v.flushNow()
    const band = host.querySelector('.pn-loop') as HTMLElement
    const width = band.style.width
    const [start, end] = [...host.querySelectorAll('.pn-handle')] as HTMLElement[]
    pointer(start!, 'pointerdown', client(layout.occurrences[2]!.x0), 7)
    // A second finger on the end handle changes nothing while the start is held.
    pointer(end!, 'pointerdown', client(layout.occurrences[6]!.x1), 8)
    pointer(end!, 'pointermove', client(layout.occurrences[3]!.x1), 8)
    v.flushNow()
    expect(band.style.width).toBe(width)
    pointer(end!, 'pointerup', client(layout.occurrences[3]!.x1), 8)
    expect(changes).toEqual([])
    expect(start!.classList.contains('pn-grab')).toBe(true)
    // The first finger moves and commits the start edge.
    pointer(start!, 'pointermove', client(layout.occurrences[3]!.x0), 7)
    pointer(start!, 'pointerup', client(layout.occurrences[3]!.x0), 7)
    expect(changes).toEqual([{ fromOcc: 3, toOcc: 6 }])
  })

  it("another pointer's cancel does not end the active drag", () => {
    const changes: unknown[] = []
    const { v, layout } = view(40, { onLoopChange: (r) => changes.push(r) })
    v.setLoop({ fromOcc: 2, toOcc: 4 })
    v.flushNow()
    const [, end] = [...host.querySelectorAll('.pn-handle')] as HTMLElement[]
    pointer(end!, 'pointerdown', client(layout.occurrences[4]!.x1), 7)
    pointer(end!, 'pointermove', client(layout.occurrences[6]!.x1), 7)
    pointer(end!, 'pointercancel', client(layout.occurrences[6]!.x1), 8)
    pointer(end!, 'lostpointercapture', client(layout.occurrences[6]!.x1), 8)
    expect(end!.classList.contains('pn-grab')).toBe(true)
    pointer(end!, 'pointerup', client(layout.occurrences[6]!.x1), 7)
    expect(changes).toEqual([{ fromOcc: 2, toOcc: 6 }])
  })
})

describe('StripView review after a completed pass (U97)', () => {
  const scaleOf = (el: Element): number => Number(/scale\(([\d.]+)\)/.exec((el as HTMLElement).style.transform)?.[1])
  const content = (): HTMLElement => host.querySelector<HTMLElement>('.pn-content')!
  const cursor = (): HTMLElement => host.querySelector<HTMLElement>('.pn-cursor')!
  const root = (): HTMLElement => host.querySelector<HTMLElement>('.pn-strip')!
  let now = 0
  beforeEach(() => {
    now = 1000
    vi.spyOn(performance, 'now').mockImplementation(() => now)
  })

  /** Bars 10–13 (800 px) looped, the cursor at the loop start, zoom 1. */
  function looped(opts: StripOptions = {}, range = { fromOcc: 10, toOcc: 13 }) {
    const made = view(40, opts)
    made.v.setLoop(range)
    made.v.setCursor(range.fromOcc, { smooth: false })
    made.v.flushNow()
    return made
  }

  /** Screen x of layout x as last applied. */
  const screenX = (x: number): number => transformX(content()) + x * scaleOf(content())

  it('zooms out over REVIEW_OUT_MS to fit the whole loop beside the signatures, centered', () => {
    const { v, layout } = looped()
    expect(scaleOf(content())).toBe(1)
    v.setReview(true)
    v.flushNow() // first frame: the animation starts from the playing frame
    expect(scaleOf(content())).toBe(1)
    expect(root().classList.contains('pn-review')).toBe(true)
    // Both ends are mounted before anything moves: the whole loop is there already.
    for (const n of [20, 27]) expect(host.querySelector(`[data-n="${n}"]`)).not.toBeNull()
    now += 300
    v.flushNow()
    const mid = scaleOf(content())
    expect(mid).toBeLessThan(1)
    expect(root().classList.contains('pn-instant')).toBe(true) // driven per frame, no CSS transition
    now += 400
    v.flushNow()
    // Room: 900 − 2 × 24 px, beside the 60 + 32 px signatures: 852 / (92 + 800).
    const s = 852 / 892
    expect(scaleOf(content())).toBeCloseTo(s, 3)
    expect(mid).toBeGreaterThan(s)
    const x0 = screenX(layout.occurrences[10]!.x0)
    const x1 = screenX(layout.occurrences[13]!.x1)
    expect(x0).toBeGreaterThanOrEqual(24 + 92 * s - 0.5)
    expect(x1).toBeLessThanOrEqual(876 + 0.5)
    // The cursor sits on the loop start's note in the review, not at the fixed anchor.
    expect(transformX(cursor())).toBeCloseTo(screenX(layout.occurrences[10]!.x0 + 40), 0)
    // The zoom preference is untouched; the cursor width follows once landed.
    expect(v.zoom()).toBe(1)
    expect(root().style.getPropertyValue('--pn-zoom')).toBe(String(scaleOf(content())))
  })

  it('holds the music still while the cursor moves over it, then zooms back to the exact playing frame', () => {
    const { v, layout } = looped()
    v.setReview(true)
    v.flushNow()
    now += 1000
    v.flushNow()
    const still = content().style.transform
    v.setCursor(11.5, { smooth: false })
    v.flushNow()
    expect(content().style.transform).toBe(still)
    expect(transformX(cursor())).toBeCloseTo(screenX(layout.occurrences[11]!.x0 + 120), 0)
    // The wrap back to the loop start only moves the cursor (no pan).
    v.wrapTo(10)
    v.flushNow()
    expect(content().style.transform).toBe(still)
    expect(root().classList.contains('pn-wrap')).toBe(false)
    // The next pass begins: back in, over REVIEW_IN_MS, to zoom 1 with the cursor at the anchor.
    v.setReview(false)
    v.flushNow()
    now += 200
    v.flushNow()
    expect(scaleOf(content())).toBeGreaterThan(852 / 892)
    expect(scaleOf(content())).toBeLessThan(1)
    // The music moves on meanwhile: the blend keeps the cursor note under the cursor line.
    v.setCursor(10.25, { smooth: false })
    v.flushNow()
    const x = layout.occurrences[10]!.x0 + 40 + 0.25 * 2 * 80
    expect(transformX(cursor())).toBeCloseTo(screenX(x), 0)
    now += 400
    v.flushNow()
    expect(scaleOf(content())).toBe(1)
    expect(transformX(cursor())).toBe(300)
    expect(transformX(content()) + x).toBeCloseTo(300)
    expect(root().classList.contains('pn-review')).toBe(false)
    expect(root().style.getPropertyValue('--pn-zoom')).toBe('1')
  })

  it('reaches the playing zoom by the downbeat of a fast count-in', () => {
    const { v } = looped()
    v.setReview(true)
    v.flushNow()
    now += 650
    v.flushNow()
    const reviewScale = scaleOf(content())
    expect(reviewScale).toBeLessThan(1)

    v.setReview(false, now + 200)
    now += 100
    v.flushNow()
    expect(scaleOf(content())).toBeGreaterThan(reviewScale)
    expect(scaleOf(content())).toBeLessThan(1)
    now += 100
    v.flushNow()
    expect(scaleOf(content())).toBe(1)
  })

  it('cancels the zoom out when review ends before it can begin', () => {
    const { v } = looped()
    v.setReview(true)
    v.setReview(false, now + 100)
    v.flushNow()
    now += 650
    v.flushNow()
    expect(scaleOf(content())).toBe(1)
  })

  it('stops at the review floor for a long loop and shows it from its start', () => {
    const { v, layout } = looped({}, { fromOcc: 2, toOcc: 30 })
    v.setReview(true)
    v.flushNow()
    now += 1000
    v.flushNow()
    expect(scaleOf(content())).toBe(0.6)
    expect(screenX(layout.occurrences[2]!.x0)).toBeCloseTo(24 + 92 * 0.6)
  })

  it('never zooms in past the playing zoom for a short loop', () => {
    const { v, layout } = looped({ initialZoom: 0.8 }, { fromOcc: 10, toOcc: 10 })
    v.setReview(true)
    v.flushNow()
    now += 1000
    v.flushNow()
    expect(scaleOf(content())).toBe(0.8)
    // Centered in the room right of the signatures.
    const mid = screenX((layout.occurrences[10]!.x0 + layout.occurrences[10]!.x1) / 2)
    expect(mid).toBeCloseTo((24 + 92 * 0.8 + 876) / 2)
  })

  it('keeps the bottom inset free for the result card', () => {
    const { v } = looped()
    v.setReviewInset(120)
    v.setReview(true)
    v.flushNow()
    now += 1000
    v.flushNow()
    const s = scaleOf(content())
    // The staves (100–240, layout top 60) end above 300 − 120 px.
    const ty = Number(/translate3d\(-?[\d.]+px, (-?[\d.]+)px/.exec(content().style.transform)?.[1])
    expect(ty + (240 - 60) * s).toBeLessThanOrEqual(180)
    // A top inset (the Repeat panel) too: the staves sit between both.
    v.setReviewInset(100, 60)
    v.flushNow()
    const s2 = scaleOf(content())
    const ty2 = Number(/translate3d\(-?[\d.]+px, (-?[\d.]+)px/.exec(content().style.transform)?.[1])
    expect(ty2 + (100 - 60) * s2).toBeGreaterThanOrEqual(60)
    expect(ty2 + (240 - 60) * s2).toBeLessThanOrEqual(200)
  })

  it('switches at once with reduced motion', () => {
    vi.stubGlobal('matchMedia', (q: string) => ({ matches: q.includes('reduce'), addEventListener() {} }))
    const { v } = looped()
    v.setReview(true)
    v.flushNow()
    expect(scaleOf(content())).toBeCloseTo(852 / 892, 3)
    v.setReview(false)
    v.flushNow()
    expect(scaleOf(content())).toBe(1)
    vi.unstubAllGlobals()
  })

  it('pans and pinches the review only: nothing browsed, the zoom preference kept', () => {
    const browse: boolean[] = []
    const zooms: number[] = []
    const { v } = looped({ onBrowse: (b) => browse.push(b), onZoomChange: (z) => zooms.push(z) })
    v.setBrowseEnabled(true)
    v.setReview(true)
    v.flushNow()
    now += 1000
    v.flushNow()
    const before = transformX(content())
    const ev = (type: string, id: number, x: number) =>
      root().dispatchEvent(new PointerEvent(type, { pointerId: id, clientX: x, clientY: 150, bubbles: true }))
    ev('pointerdown', 1, 600)
    ev('pointermove', 1, 500)
    ev('pointerup', 1, 500)
    v.flushNow()
    expect(transformX(content())).toBeCloseTo(before - 100)
    expect(browse).toEqual([])
    ev('pointerdown', 1, 400)
    ev('pointerdown', 2, 500)
    ev('pointermove', 2, 400 + 50)
    ev('pointerup', 2, 450)
    ev('pointerup', 1, 400)
    v.flushNow()
    // Halved: stretched a little past the strip's minimum zoom, sprung back to it once released.
    expect(scaleOf(content())).toBeLessThan(0.5)
    now += 1000
    v.flushNow()
    expect(scaleOf(content())).toBe(0.5)
    expect(zooms).toEqual([])
    expect(v.zoom()).toBe(1)
    // Back in: the playing zoom from before.
    v.setReview(false)
    v.flushNow()
    now += 1000
    v.flushNow()
    expect(scaleOf(content())).toBe(1)
    expect(transformX(cursor())).toBe(300)
  })

  it('a gesture during the zoom lands it at once; a re-attached strip starts in the review', () => {
    const { v } = looped()
    v.setReview(true)
    v.flushNow()
    now += 100
    v.flushNow()
    expect(scaleOf(content())).toBeGreaterThan(0.96)
    root().dispatchEvent(new PointerEvent('pointerdown', { pointerId: 1, clientX: 600, clientY: 150, bubbles: true }))
    v.flushNow()
    expect(scaleOf(content())).toBeCloseTo(852 / 892, 3)
    root().dispatchEvent(new PointerEvent('pointerup', { pointerId: 1, clientX: 600, clientY: 150, bubbles: true }))
    // A new strip told to review before its first frame shows the end state.
    const layout = testLayout(40)
    const fresh = new StripView(host, layout, {})
    views.push(fresh)
    fresh.setLoop({ fromOcc: 10, toOcc: 13 })
    fresh.setCursor(10, { smooth: false })
    fresh.setReview(true)
    fresh.flushNow()
    const el = host.querySelectorAll<HTMLElement>('.pn-content')[1]!
    expect(scaleOf(el)).toBeCloseTo(852 / 892, 3)
  })

  it('refits on a resize and drops the review frame without a loop', () => {
    let observe: (() => void) | null = null
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(cb: () => void) {
          observe = cb
        }
        observe(): void {}
        disconnect(): void {}
      },
    )
    const { v } = looped()
    v.setReview(true)
    v.flushNow()
    now += 1000
    v.flushNow()
    const rect = host.getBoundingClientRect()
    vi.mocked(HTMLElement.prototype.getBoundingClientRect).mockReturnValue({ ...rect, width: 600, right: 600 })
    observe!()
    v.flushNow()
    expect(scaleOf(content())).toBeCloseTo(552 / 892, 3)
    v.setLoop(null)
    v.flushNow()
    expect(scaleOf(content())).toBe(1)
    vi.unstubAllGlobals()
  })
})
