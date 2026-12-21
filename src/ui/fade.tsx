/**
 * Fade-out-then-unmount utilities (spec "Mistake feedback and hints": things that disappear fade
 * through opacity instead of vanishing). The element stays mounted while its opacity transitions
 * to 0 and is removed afterwards; turning `visible` back on mid-fade cancels the removal and the
 * opacity returns from wherever it had reached.
 */
import type { ComponentChildren, CSSProperties } from 'preact'
import { useEffect, useRef, useState } from 'preact/hooks'
import { fadeDuration, HINT_FADE_MS } from './motion'

export type FadePhase = 'hidden' | 'entering' | 'visible' | 'leaving'

export interface FadePresence {
  /** Render the element only while true. */
  readonly mounted: boolean
  readonly phase: FadePhase
  /** Inline style implementing the fade; spread it onto the element. */
  readonly style: CSSProperties
}

/**
 * Keep an element mounted for `ms` after `visible` turns false so it can fade out. A newly
 * shown element renders at opacity 0 for one frame and then fades in. Reduced motion shortens
 * the fade but keeps it.
 */
export function useFadePresence(visible: boolean, ms: number = HINT_FADE_MS): FadePresence {
  const duration = fadeDuration(ms)
  const [phase, setPhase] = useState<FadePhase>(visible ? 'visible' : 'hidden')

  useEffect(() => {
    if (visible) {
      setPhase((p) => (p === 'hidden' ? 'entering' : p === 'leaving' ? 'visible' : p))
      return
    }
    setPhase((p) => (p === 'hidden' ? p : 'leaving'))
    const timer = setTimeout(() => setPhase((p) => (p === 'leaving' ? 'hidden' : p)), duration)
    return () => clearTimeout(timer)
  }, [visible, duration])

  useEffect(() => {
    if (phase !== 'entering') return
    const frame = requestAnimationFrame(() => setPhase('visible'))
    return () => cancelAnimationFrame(frame)
  }, [phase])

  return {
    mounted: phase !== 'hidden',
    phase,
    style: {
      opacity: phase === 'visible' ? 1 : 0,
      transition: `opacity ${duration}ms var(--ease-standard, ease)`,
      ...(phase === 'leaving' ? { pointerEvents: 'none' } : {}),
    },
  }
}

/** Wrapper that fades its children in and out as `show` changes. */
export function Fade({
  show,
  ms = HINT_FADE_MS,
  children,
  class: className,
}: {
  show: boolean
  ms?: number
  children: ComponentChildren
  class?: string | undefined
}) {
  const { mounted, style } = useFadePresence(show, ms)
  if (!mounted) return null
  return (
    <div class={className} style={style}>
      {children}
    </div>
  )
}

export interface FadeListEntry<T> {
  readonly item: T
  /** True while the item has left the source list and is fading out. */
  readonly leaving: boolean
}

/** `items`, with those of `previous` that are gone kept where they were, flagged `leaving`. */
function withLeaving<T extends { readonly id: number | string }>(
  previous: readonly FadeListEntry<T>[],
  items: readonly T[],
): readonly FadeListEntry<T>[] {
  const live = new Set(items.map((i) => i.id))
  const next: FadeListEntry<T>[] = items.map((item) => ({ item, leaving: false }))
  previous.forEach(({ item }, i) => {
    if (live.has(item.id)) return
    const before = previous[i - 1]?.item.id
    const at = before === undefined ? 0 : next.findIndex((e) => e.item.id === before) + 1
    next.splice(at, 0, { item, leaving: true })
  })
  return next
}

/**
 * `useFadePresence` for a keyed list (toasts). Items that disappear from `items` stay in the
 * returned list, in their place and flagged `leaving`, for `ms`, so the caller can render them
 * fading out. They are flagged in the very render that drops them: one frame without them would
 * unmount them, and what came back would be a new element, already at the end of its exit.
 */
export function useFadeList<T extends { readonly id: number | string }>(
  items: readonly T[],
  ms: number = HINT_FADE_MS,
): readonly FadeListEntry<T>[] {
  const duration = fadeDuration(ms)
  const [, refresh] = useState(0)
  const shown = useRef<readonly FadeListEntry<T>[]>([])
  const timers = useRef(new Map<T['id'], ReturnType<typeof setTimeout>>())
  shown.current = withLeaving(shown.current, items)

  useEffect(() => {
    const leaving = new Set(shown.current.filter((e) => e.leaving).map((e) => e.item.id))
    for (const [id, timer] of timers.current) {
      if (leaving.has(id)) continue
      clearTimeout(timer)
      timers.current.delete(id)
    }
    for (const id of leaving) {
      if (timers.current.has(id)) continue
      const remove = () => {
        timers.current.delete(id)
        shown.current = shown.current.filter((e) => !e.leaving || e.item.id !== id)
        refresh((n) => n + 1)
      }
      timers.current.set(id, setTimeout(remove, duration))
    }
  }, [items, duration])
  useEffect(
    () => () => {
      for (const timer of timers.current.values()) clearTimeout(timer)
      timers.current.clear()
    },
    [],
  )

  return shown.current
}
