/**
 * A value that lights up for a moment when it changes, then settles back (DECISIONS U203): the
 * words themselves turn green, nothing behind them and nothing beside them moving. A value that keeps
 * changing (a held button, a dragged handle) stays lit until it rests.
 */
import type { ComponentChildren } from 'preact'
import { useLayoutEffect, useRef, useState } from 'preact/hooks'
import styles from './Changed.module.css'

/** How long a value stays lit after its last change, before it fades (ms). */
export const CHANGED_MS = 600

const MARK = 0xe000

export function Changed({
  value,
  appear = false,
  class: className,
  children,
}: {
  /** What is compared; also what is shown, without children. */
  readonly value: string
  /** Light up on arrival too: the value came with a change, not with the screen. */
  readonly appear?: boolean
  readonly class?: string | undefined
  readonly children?: ComponentChildren
}) {
  const [lit, setLit] = useState(appear)
  const last = useRef(appear ? null : value)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useLayoutEffect(() => {
    if (last.current === value) return
    last.current = value
    setLit(true)
    clearTimeout(timer.current)
    timer.current = setTimeout(() => setLit(false), CHANGED_MS)
  }, [value])
  useLayoutEffect(() => () => clearTimeout(timer.current), [])
  return (
    <span class={[styles.changed, className].filter(Boolean).join(' ')} data-changed={lit || undefined}>
      {children ?? value}
    </span>
  )
}

/** A sentence whose values light up each on its own. `text` puts them into the message. */
export function ChangedWords({
  text,
  values,
  appear = false,
}: {
  readonly text: (...values: string[]) => string
  readonly values: readonly string[]
  readonly appear?: boolean
}) {
  // A private-use character stands for each value, so that a translation may put them in any order.
  const parts = text(...values.map((_, i) => String.fromCharCode(MARK + i))).split(/([\ue000-\ue00f])/)
  return (
    <>
      {parts.map((part) => {
        const value = values[part.charCodeAt(0) - MARK]
        return value === undefined ? part : <Changed key={part} class={styles.word} value={value} appear={appear} />
      })}
    </>
  )
}
