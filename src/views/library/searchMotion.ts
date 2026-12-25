/**
 * A search in motion (DECISIONS U220). Whatever is marked `data-moves` in the Library glides from where it is
 * on screen to its new place, what is found fades in, and what is not leaves as a fading copy: the real row is
 * hidden at once, so the list never waits for it. A letter typed midway starts from there, so nothing jumps.
 */
import type { RefObject } from 'preact'
import { useLayoutEffect, useRef } from 'preact/hooks'
import { GLIDE, play } from '../../ui/glide'
import { prefersReducedMotion, REDUCED_FADE_MS } from '../../ui/motion'

const MOVES = '[data-moves]'
const LEAVE_MS = 140
/** What comes in waits until what leaves is nearly gone: their words never lie over each other. */
const ENTER_AFTER_MS = 90
/** What comes in follows one another by this much, the last few together. */
const STAGGER_MS = 22
const STAGGERED = 7
const RISE_PX = 14

/** One thing on screen just before the search changes it. */
interface Shown {
  readonly rect: DOMRect
  readonly opacity: number
  readonly copy: HTMLElement
}

const inSight = (rect: DOMRect) => rect.height > 0 && rect.bottom > 0 && rect.top < window.innerHeight

/** The element as it looks now, for the way out: nobody can find, press or read it. */
function copyOf(element: HTMLElement): HTMLElement {
  const copy = element.cloneNode(true) as HTMLElement
  for (const named of [copy, ...copy.querySelectorAll('[id]')]) named.removeAttribute('id')
  return copy
}

/**
 * Call what it returns right before `query` changes. `leaving` is an empty layer over `page`, before the rows
 * in the document, so they pass over what fades there.
 */
export function useSearchMotion(
  page: RefObject<HTMLElement | null>,
  leaving: RefObject<HTMLElement | null>,
  query: string,
): () => void {
  const before = useRef<Map<HTMLElement, Shown> | null>(null)
  const running = useRef(new Map<HTMLElement, Animation[]>())
  const things = () => page.current?.querySelectorAll<HTMLElement>(MOVES) ?? []

  useLayoutEffect(() => {
    const from = before.current
    const layer = leaving.current
    before.current = null
    if (!from || !layer) return
    for (const animations of running.current.values()) for (const animation of animations) animation.cancel()
    running.current.clear()
    // Every place is read before anything moves, so the page is laid out once.
    const places = [...things()]
      .map((element) => ({ element, to: element.getBoundingClientRect() }))
      .filter(({ to }) => inSight(to))
    const origin = layer.getBoundingClientRect()
    const reduced = prefersReducedMotion()

    const stay = new Set(places.map(({ element }) => element))
    const gone = [...from].filter(([element]) => !stay.has(element)).map(([, shown]) => shown)

    let entered = 0
    for (const { element, to } of places) {
      const was = from.get(element)
      if (!was) {
        const delay = (gone.length > 0 ? ENTER_AFTER_MS : 0) + Math.min(entered++, STAGGERED) * STAGGER_MS
        const animation = reduced
          ? play(element, [{ opacity: 0 }, { opacity: 1 }], { duration: REDUCED_FADE_MS })
          : play(
              element,
              [
                { opacity: 0, transform: `translateY(${RISE_PX}px)` },
                { opacity: 1, transform: 'none' },
              ],
              {
                ...GLIDE,
                delay,
                fill: 'backwards',
              },
            )
        running.current.set(element, [animation])
        continue
      }
      if (reduced) continue
      const animations: Animation[] = []
      const rise = was.rect.top - to.top
      if (Math.abs(rise) > 0.5 || was.opacity < 1)
        animations.push(
          play(
            element,
            [
              { opacity: was.opacity, transform: `translateY(${rise}px)` },
              { opacity: 1, transform: 'none' },
            ],
            GLIDE,
          ),
        )
      // The Continue card becomes an ordinary row, and back. Its margin takes up what its height gives, so
      // the rows after it stay where the page has them.
      const taller = was.rect.height - to.height
      if (Math.abs(taller) > 1) {
        const sizes = [
          { height: `${was.rect.height}px`, marginBottom: `${-taller}px` },
          { height: `${to.height}px`, marginBottom: '0px' },
        ]
        animations.push(play(element, sizes, GLIDE))
        const inside = element.firstElementChild
        if (inside instanceof HTMLElement) animations.push(play(inside, [{ opacity: 0 }, { opacity: 1 }], GLIDE))
      }
      if (animations.length > 0) running.current.set(element, animations)
    }

    if (reduced) return
    for (const { rect, opacity, copy } of gone) {
      Object.assign(copy.style, {
        position: 'absolute',
        margin: '0',
        top: `${rect.top - origin.top}px`,
        left: `${rect.left - origin.left}px`,
        width: `${rect.width}px`,
        height: `${rect.height}px`,
      })
      layer.append(copy)
      const out = play(copy, [{ opacity }, { opacity: 0, transform: 'scale(0.985)' }], {
        duration: LEAVE_MS,
        easing: 'ease-out',
        fill: 'forwards',
      })
      out.onfinish = () => copy.remove()
    }
  }, [query])

  return () => {
    if (!page.current || !('animate' in page.current)) return
    const shown = new Map<HTMLElement, Shown>()
    for (const element of things()) {
      const rect = element.getBoundingClientRect()
      if (!inSight(rect)) continue
      const opacity = running.current.has(element) ? Number(getComputedStyle(element).opacity) : 1
      shown.set(element, { rect, opacity, copy: copyOf(element) })
    }
    before.current = shown
  }
}
