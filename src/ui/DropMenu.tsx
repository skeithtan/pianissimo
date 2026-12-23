/**
 * A menu that drops from a button in a bar at the top (U217): a phone's modes and its Menu. It is no
 * modal: nothing is dimmed, and a press elsewhere, Escape or the button closes it. A press on the score
 * only closes it. It stands outside the bar, which clips, and whose glass would leave its own nothing
 * to blur.
 */
import type { ComponentChildren } from 'preact'
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'
import styles from './DropMenu.module.css'
import { useFadePresence } from './fade'

export type AnchorRef = { current: HTMLButtonElement | null }

/** Between the button and its menu, and from the menu to the window's edges. */
const GAP = 6
const MARGIN = 12

export function DropMenu({
  label,
  open,
  setOpen,
  anchor,
  class: extra,
  children,
}: {
  /** The menu's accessible name. */
  label: string
  open: boolean
  setOpen: (open: boolean) => void
  anchor: AnchorRef
  class?: string | undefined
  children: ComponentChildren
}) {
  const panel = useRef<HTMLDivElement>(null)
  const presence = useFadePresence(open, 160)
  const contents = useRef(children)
  if (open) contents.current = children
  const [place, setPlace] = useState<Record<string, string> | null>(null)

  useLayoutEffect(() => {
    if (!presence.mounted) return undefined
    const measure = () => {
      const button = anchor.current?.getBoundingClientRect()
      const el = panel.current
      if (!button || !el) return
      const top = button.bottom + GAP
      const farLeft = `calc(${MARGIN}px + var(--safe-l))`
      const farRight = `calc(100% - ${el.offsetWidth + MARGIN}px - var(--safe-r))`
      setPlace({
        top: `${top}px`,
        left: `clamp(${farLeft}, ${button.left}px, ${farRight})`,
        maxHeight: `calc(100dvh - ${top + MARGIN}px - var(--safe-b))`,
        transformOrigin: button.left > window.innerWidth / 2 ? 'top right' : 'top left',
      })
    }
    measure()
    window.addEventListener('resize', measure)
    return () => window.removeEventListener('resize', measure)
  }, [presence.mounted, anchor])

  useEffect(() => {
    if (!open) return undefined
    const away = (event: PointerEvent) => {
      const target = event.target as Node
      // The button closes it by its own click.
      if (!panel.current?.contains(target) && !anchor.current?.contains(target)) setOpen(false)
    }
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || document.querySelector('dialog[open]')) return
      // A popover open inside it is first.
      if (panel.current?.querySelector('[aria-haspopup][aria-expanded="true"]')) return
      event.preventDefault()
      setOpen(false)
      anchor.current?.focus()
    }
    document.addEventListener('pointerdown', away)
    document.addEventListener('keydown', escape)
    return () => {
      document.removeEventListener('pointerdown', away)
      document.removeEventListener('keydown', escape)
    }
  }, [open, anchor, setOpen])

  useEffect(() => {
    if (presence.phase !== 'entering') return
    const chosen = panel.current?.querySelector<HTMLElement>('[data-menu-focus]')
    ;(chosen ?? panel.current)?.focus({ preventScroll: true })
  }, [presence.phase])

  if (!presence.mounted) return null
  return (
    <>
      <div class={styles.catcher} aria-hidden="true" />
      <div
        ref={panel}
        class={['glass glass-panel', styles.menu, extra].filter(Boolean).join(' ')}
        role="dialog"
        aria-label={label}
        tabIndex={-1}
        style={{ ...presence.style, ...(place ?? { visibility: 'hidden' }) }}
      >
        <div class={styles.body}>{contents.current}</div>
      </div>
    </>
  )
}
