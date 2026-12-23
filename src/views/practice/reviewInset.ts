/**
 * The strip's review keeps the overlays clear of the score (DECISIONS U97): the height from the
 * strip's bottom edge to the top of the result dock, and from the strip's top edge to the bottom of
 * the top overlay column (the Repeat panel and banners), each plus a small gap, are handed to the
 * score view (`StripHandle.setReviewInset`) whenever one of them changes size (the card appears,
 * gains a note line, leaves; a banner comes or goes; the strip itself grows or shrinks). They are
 * measured against the strip's own root, which starts lower than the stage while the timing-cue row
 * is on: the overlay column stays (U192), and the row resizes the strip, so it is measured again. A view
 * created later is measured and observed again (`attach`).
 *
 * The upright page runs under the glass (U193): the header (`lid`) and the Repeat panel's row at its
 * top, the `floor` at its bottom (the result, the keyboard guide, the footer). The heights of the lid and
 * the floor are written to the screen as `--ceil` and `--floor`, by which the stage reaches under them, and
 * all are handed to the page, whose music rests between them.
 */
import type { RefObject } from 'preact'
import { useEffect, useLayoutEffect, useRef } from 'preact/hooks'
import type { StripHandle } from './env'

/** Space kept between an overlay and the reviewed staves (px). */
export const REVIEW_CARD_GAP = 8

/** Screen px the review keeps free under the score for the dock, 0 without a card. */
export function reviewInsetFor(stripBottom: number, dockTop: number, dockHeight: number): number {
  if (!(dockHeight > 0)) return 0
  return Math.max(0, Math.round(stripBottom - dockTop + REVIEW_CARD_GAP))
}

/** Screen px the review keeps free above the score for the top overlays, 0 without any. */
export function reviewTopFor(stripTop: number, overlayBottom: number, overlayHeight: number): number {
  if (!(overlayHeight > 0)) return 0
  return Math.max(0, Math.round(overlayBottom - stripTop + REVIEW_CARD_GAP))
}

export interface ReviewInsets {
  bottom: number
  top: number
}

/** The score view's root (`render/strip`, `render/page`) inside the stage's strip host. */
const VIEW_ROOT = '[data-testid="strip-host"] .pn-strip'

/** The rectangle the review frame is fitted in: the score view's root, else the stage. */
export function reviewFrame(stage: Element): DOMRect {
  return (stage.querySelector(VIEW_ROOT) ?? stage).getBoundingClientRect()
}

export interface ReviewInsetHandle extends RefObject<ReviewInsets> {
  /** A score view was mounted: measure against its root (and follow its size) from now on. */
  attach(): void
}

export function useReviewInset(
  dock: RefObject<HTMLElement | null>,
  overlays: RefObject<HTMLElement | null>,
  strip: RefObject<StripHandle | null>,
  layout?: string,
  /** The upright page: the header over its top, the height of the row under that, and what floats over its bottom. */
  page?: {
    readonly lid: RefObject<HTMLElement | null>
    readonly floor: RefObject<HTMLElement | null>
    readonly top: number
  },
): ReviewInsetHandle {
  const handle = useRef<ReviewInsetHandle | null>(null)
  const attach = useRef<() => void>(() => undefined)
  /** The upright page's, which wins while it shows: turning the screen, the strip's effect ends after it began. */
  const attachPage = useRef<(() => void) | null>(null)
  handle.current ??= {
    current: { bottom: 0, top: 0 },
    attach: () => (attachPage.current ?? attach.current)(),
  }
  const insets = handle.current
  const lid = page?.lid
  const floor = page?.floor
  const row = page?.top ?? 0
  // Before paint: the stage grows under the header and the floor in the frame that shows them.
  useLayoutEffect(() => {
    const el = floor?.current
    const screen = el?.parentElement
    if (layout !== 'page' || !el || !screen) return
    const measure = (force = false) => {
      const bottom = el.offsetHeight
      const header = lid?.current?.offsetHeight ?? 0
      const top = header + row
      screen.style.setProperty('--floor', `${bottom}px`)
      screen.style.setProperty('--ceil', `${header}px`)
      if (!force && bottom === insets.current.bottom && top === insets.current.top) return
      insets.current = { bottom, top }
      strip.current?.setReviewInset?.(bottom, top, header)
    }
    attachPage.current = () => measure(true)
    measure(true)
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => measure())
    observer?.observe(el)
    if (lid?.current) observer?.observe(lid.current)
    return () => {
      observer?.disconnect()
      attachPage.current = null
    }
  }, [lid, floor, strip, layout, row])
  useLayoutEffect(() => {
    const screen = floor?.current?.parentElement
    if (layout !== 'page' || !screen) return
    return () => {
      screen.style.removeProperty('--floor')
      screen.style.removeProperty('--ceil')
      insets.current = { bottom: 0, top: 0 }
    }
  }, [floor, layout])
  useEffect(() => {
    const el = dock.current
    const over = overlays.current
    if (layout === 'page') return
    if (!el || typeof ResizeObserver === 'undefined') {
      attach.current = () => strip.current?.setReviewInset?.(insets.current.bottom, insets.current.top)
      return
    }
    const measure = (force = false) => {
      const stage = el.parentElement
      if (!stage) return
      const s = reviewFrame(stage)
      const d = el.getBoundingClientRect()
      const o = over?.getBoundingClientRect()
      const bottom = reviewInsetFor(s.bottom, d.top, d.height)
      const top = o ? reviewTopFor(s.top, o.bottom, o.height) : 0
      const now = insets.current
      if (!force && bottom === now.bottom && top === now.top) return
      insets.current = { bottom, top }
      strip.current?.setReviewInset?.(bottom, top)
    }
    const observer = new ResizeObserver(() => measure())
    observer.observe(el)
    if (over) observer.observe(over)
    let root: Element | null = null
    attach.current = () => {
      const next = el.parentElement?.querySelector(VIEW_ROOT) ?? null
      if (next !== root) {
        if (root) observer.unobserve(root)
        root = next
        if (root) observer.observe(root)
      }
      measure(true)
    }
    attach.current()
    return () => {
      observer.disconnect()
      attach.current = () => undefined
    }
  }, [dock, overlays, strip, layout])
  return insets
}
