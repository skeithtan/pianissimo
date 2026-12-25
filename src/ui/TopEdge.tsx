/**
 * What an iPhone draws behind its status bar (U219). From iOS 26 an installed app gets a blur there that
 * reaches some 40 px into the page, over the header's buttons, unless a fixed or sticky element at
 * the top, nearly as wide as the page, says what color goes on above it. This is that element: invisible,
 * in the color of the header under it, so the two are one surface.
 *
 * WebKit reads the color only when a fixed element comes or goes, not when its color changes: a new color
 * or theme is therefore a new element (`key`).
 */
import { signal } from '@preact/signals'
import { useEffect, useState } from 'preact/hooks'
import styles from './TopEdge.module.css'

/** The ground of what covers the whole page while it does (a phone's result details), or null. */
const cover = signal<string | null>(null)

/** Something in the page, not a dialog, covers it up to the top edge. Returns its leaving. */
export function coverTopEdge(ground: string): () => void {
  cover.value = ground
  return () => {
    cover.value = null
  }
}

/** Changes whenever the root's colors may have: the theme, pure black, or the system's dark mode. */
function usePalette(): number {
  const [palette, setPalette] = useState(0)
  useEffect(() => {
    const changed = () => setPalette((n) => n + 1)
    const root = new MutationObserver(changed)
    root.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'data-oled'] })
    const system = typeof matchMedia === 'function' ? matchMedia('(prefers-color-scheme: dark)') : null
    system?.addEventListener?.('change', changed)
    return () => {
      root.disconnect()
      system?.removeEventListener?.('change', changed)
    }
  }, [])
  return palette
}

function Edge({ ground }: { ground: string }) {
  const palette = usePalette()
  return (
    <div
      key={`${ground} ${palette}`}
      class={styles.edge}
      style={{ backgroundColor: ground }}
      data-top-edge
      aria-hidden="true"
    />
  )
}

/** The page's own, whose header stands on `ground` (a CSS color). */
export function TopEdge({ ground }: { ground: string }) {
  return <Edge ground={cover.value ?? ground} />
}

/** A dialog's own, in the dialog's color or that of what is at its top: it is over the page, and the page's edge with it. */
export function DialogTopEdge({ ground = 'inherit' }: { ground?: string | undefined }) {
  return <Edge ground={ground} />
}
