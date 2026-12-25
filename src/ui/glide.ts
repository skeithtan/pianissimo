/**
 * Movement for what a choice changes (DECISIONS U207): the mark of the chosen option slides to the
 * next one, and a readout whose words got longer or shorter grows or shrinks to them. Both start
 * from where they are on screen, so quick taps never jump. Reduced motion: no movement.
 */
import type { RefObject } from 'preact'
import { useLayoutEffect, useRef } from 'preact/hooks'
import { prefersReducedMotion } from './motion'

/** Quick off the mark, soft at the end: most of the way in a third of the time. */
export const GLIDE: KeyframeAnimationOptions = { duration: 260, easing: 'cubic-bezier(0.16, 1, 0.3, 1)' }
const CHOSEN = ':is([aria-checked="true"], [aria-selected="true"], [aria-pressed="true"])'

/** Runs an animation that the next change may cancel: that is no error. */
export function play(element: HTMLElement, frames: Keyframe[], options: KeyframeAnimationOptions): Animation {
  const animation = element.animate(frames, options)
  animation.finished.catch(() => undefined)
  return animation
}

/** Where an option's mark is now, in its list's coordinates, midway through a slide too. */
function markOf(option: HTMLElement) {
  const style = getComputedStyle(option, '::before')
  const start = option.offsetLeft + option.clientLeft
  return {
    left: start + (parseFloat(style.left) || 0),
    right: start + option.clientWidth - (parseFloat(style.right) || 0),
    y: option.offsetTop + (parseFloat(style.translate.split(' ')[1] ?? '') || 0),
  }
}

/**
 * Slides the mark behind the chosen option in `list` when `value` changes. Every option draws the
 * mark as its `::before`, clear unless it is the chosen one, so there is nothing to place or resize.
 */
export function useSlidingChoice(list: RefObject<HTMLElement | null>, value: unknown): void {
  const last = useRef<HTMLElement | null>(null)
  const sliding = useRef<readonly Animation[]>([])
  useLayoutEffect(() => {
    const from = last.current
    const to = list.current?.querySelector<HTMLElement>(CHOSEN) ?? null
    last.current = to
    if (!from || !to || from === to || !from.isConnected || !('animate' in to) || prefersReducedMotion()) return
    const start = markOf(from)
    for (const animation of sliding.current) animation.cancel()
    const end = markOf(to)
    const base = getComputedStyle(to, '::before')
    const options = { ...GLIDE, pseudoElement: '::before' }
    sliding.current = [
      play(
        to,
        [
          {
            left: `${start.left - end.left + (parseFloat(base.left) || 0)}px`,
            right: `${end.right - start.right + (parseFloat(base.right) || 0)}px`,
            translate: `0 ${start.y - end.y}px`,
            opacity: 1,
          },
          { opacity: 1 },
        ],
        options,
      ),
      // The one it left does not fade: its mark is the one that moves.
      play(from, [{ opacity: 0 }, { opacity: 0 }], options),
    ]
  }, [value])
}

/** Glides an element to the width of its words when `value` changes. */
export function useGlidingWidth(element: RefObject<HTMLElement | null>, value: string): void {
  const last = useRef<number | null>(null)
  const gliding = useRef<Animation | null>(null)
  useLayoutEffect(() => {
    const el = element.current
    if (!el) return
    const from = gliding.current?.playState === 'running' ? el.offsetWidth : last.current
    gliding.current?.cancel()
    const to = (last.current = el.offsetWidth)
    if (from === null || from === to || !('animate' in el) || prefersReducedMotion()) return
    gliding.current = play(el, [{ width: `${from}px` }, { width: `${to}px` }], GLIDE)
  }, [value])
}
