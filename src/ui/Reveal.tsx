/**
 * Opens and folds its children in place: the row grows from nothing (grid rows 0fr ↔ 1fr) while
 * they fade, so what is below glides instead of jumping. They stay as they were while it folds,
 * then unmount. What is there from the start does not animate.
 */
import type { ComponentChildren } from 'preact'
import { useRef } from 'preact/hooks'
import { useFadePresence } from './fade'
import styles from './Reveal.module.css'

/** `--dur-slow`, which the CSS uses (both shorten alike under reduced motion). */
const REVEAL_MS = 300

export function Reveal({
  show,
  children,
  class: className = '',
}: {
  show: boolean
  children: ComponentChildren
  class?: string | undefined
}) {
  const presence = useFadePresence(show, REVEAL_MS)
  const kept = useRef(children)
  if (show) kept.current = children
  if (!presence.mounted) return null
  return (
    <div class={`${styles.reveal} ${className}`} data-phase={presence.phase} inert={!show || undefined}>
      <div>{kept.current}</div>
    </div>
  )
}
