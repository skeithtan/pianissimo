import { msg } from '../i18n/messages'
/**
 * Small purpose-built controls (spec: no large component suite). Every control meets a 48 px
 * touch target so it is comfortable from a piano bench.
 */
import type { ButtonHTMLAttributes, ComponentChildren, RefObject } from 'preact'
import { useEffect, useId, useRef, useState } from 'preact/hooks'
import { useFadePresence } from './fade'
import { Changed } from './Changed'
import { Icon, type IconName } from './icons'
import { useSlidingChoice } from './glide'
import { prefersReducedMotion } from './motion'
import { enterSheet, sheetOverlay, topSheet } from './sheetOverlay'
import { DialogTopEdge } from './TopEdge'
import styles from './controls.module.css'
import notice from './notice.module.css'

type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger'

export function Button({
  children,
  icon,
  variant = 'secondary',
  pressed,
  class: className,
  ...rest
}: {
  children?: ComponentChildren
  icon?: IconName
  variant?: ButtonVariant
  pressed?: boolean
} & Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'icon'>) {
  return (
    <button
      type="button"
      class={[styles.button, styles[variant], className].filter(Boolean).join(' ')}
      aria-pressed={pressed === undefined ? undefined : pressed}
      {...rest}
    >
      {icon ? <Icon name={icon} /> : null}
      {children ? <span>{children}</span> : null}
    </button>
  )
}

/** A link to another site, drawn as a button. */
export function LinkButton({
  children,
  variant = 'secondary',
  href,
}: {
  children: ComponentChildren
  variant?: ButtonVariant
  href: string
}) {
  return (
    <a class={`${styles.button} ${styles[variant]} ${styles.linkButton}`} href={href} target="_blank" rel="noopener">
      {children}
    </a>
  )
}

export interface SegmentOption<T extends string> {
  readonly value: T
  readonly label: string
  readonly title?: string
  /** Shown but not choosable (its `title` says why); arrow keys skip it. */
  readonly disabled?: boolean
}

/**
 * Single-choice segmented control rendered as a radio group. Arrow keys move the choice and only
 * the selected segment is in the tab order (all of them when none is selected).
 */
export function Segmented<T extends string>({
  label,
  value,
  options,
  onChange,
  compact,
  quiet,
}: {
  label: string
  value: T | null
  options: readonly SegmentOption<T>[]
  onChange: (v: T) => void
  compact?: boolean
  /** A thin capsule in the tone of what it stands on (the score screen's modes, U154). */
  quiet?: boolean
}) {
  const selected = options.findIndex((o) => o.value === value)
  const list = useRef<HTMLDivElement>(null)
  useSlidingChoice(list, value)
  const move = (event: KeyboardEvent, from: number) => {
    const step =
      event.key === 'ArrowRight' || event.key === 'ArrowDown'
        ? 1
        : event.key === 'ArrowLeft' || event.key === 'ArrowUp'
          ? -1
          : 0
    if (step === 0) return
    event.preventDefault()
    let target: SegmentOption<T> | undefined
    for (let k = 1; k <= options.length && !target; k++) {
      const o = options[(from + k * step + options.length * k) % options.length]
      if (o && !o.disabled) target = o
    }
    if (!target) return
    onChange(target.value)
    const buttons = (event.currentTarget as HTMLElement).parentElement?.querySelectorAll<HTMLElement>('[role="radio"]')
    buttons?.[options.indexOf(target)]?.focus()
  }
  return (
    <div
      ref={list}
      class={[styles.segmented, compact ? styles.compact : '', quiet ? styles.quiet : ''].join(' ')}
      role="radiogroup"
      aria-label={label}
    >
      {options.map((o, i) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={o.value === value}
          tabIndex={i === (selected < 0 ? 0 : selected) ? 0 : -1}
          title={o.title}
          class={styles.segment}
          disabled={o.disabled}
          onClick={() => onChange(o.value)}
          onKeyDown={(e) => move(e, i)}
        >
          {o.label}
        </button>
      ))}
    </div>
  )
}

export function Toggle({
  label,
  checked,
  onChange,
  description,
  example,
  disabled,
  class: className,
}: {
  label: string
  /** A small picture of what the switch does. */
  example?: ComponentChildren
  checked: boolean
  onChange: (v: boolean) => void
  description?: ComponentChildren
  disabled?: boolean
  class?: string
}) {
  const id = useId()
  return (
    <label
      class={[styles.toggleRow, className].filter(Boolean).join(' ')}
      data-disabled={disabled ? 'true' : undefined}
    >
      <span class={styles.toggleText}>
        <span id={id}>{label}</span>
        {description ? <small id={`${id}-description`}>{description}</small> : null}
      </span>
      {example ? <span class={styles.toggleExample}>{example}</span> : null}
      <input
        type="checkbox"
        role="switch"
        aria-labelledby={id}
        aria-describedby={description ? `${id}-description` : undefined}
        class={styles.toggle}
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange((e.currentTarget as HTMLInputElement).checked)}
      />
    </label>
  )
}

export function Field({
  label,
  children,
  hint,
  error,
}: {
  label: string
  children: ComponentChildren
  hint?: string
  error?: string | null
}) {
  return (
    <label class={styles.field}>
      <span class={styles.fieldLabel}>{label}</span>
      {children}
      {error ? (
        <span class={styles.fieldError} role="alert">
          {error}
        </span>
      ) : hint ? (
        <small>{hint}</small>
      ) : null}
    </label>
  )
}

/** Range input with a visible label and live value, sized for a finger. */
/** From letting go of a slider to its thumb resting on its step (ms). */
const SETTLE_MS = 160

/** The step a held thumb is nearest to. */
export function nearestStep(at: number, min: number, max: number, step: number): number {
  const last = min + Math.floor((max - min) / step + 1e-9) * step
  return Number(Math.min(last, min + Math.round((at - min) / step) * step).toFixed(6))
}

/**
 * A slider whose thumb follows the finger and glides to the nearest step when let go (U204); the
 * value, and the keyboard, go by steps throughout.
 */
export function Slider({
  label,
  value,
  min,
  max,
  step,
  onChange,
  format,
  disabled,
  bare,
}: {
  label: string
  value: number
  min: number
  max: number
  step: number
  onChange: (v: number) => void
  format?: (v: number) => string
  disabled?: boolean
  /** The label and the value are shown elsewhere: here only for assistive technology. */
  bare?: boolean
}) {
  const id = useId()
  const input = useRef<HTMLInputElement>(null)
  /** Where the thumb is while it is held, or on its way to its step; null at rest. */
  const thumb = useRef<number | null>(null)
  const frame = useRef(0)
  const latest = useRef(value)
  latest.current = value
  const text = format ? format(value) : String(value)
  const release = useRef<() => void>(() => undefined)
  useEffect(
    () => () => {
      release.current()
      cancelAnimationFrame(frame.current)
    },
    [],
  )

  const rest = () => {
    thumb.current = null
    const el = input.current
    if (!el) return
    el.step = String(step)
    el.value = String(latest.current)
  }
  const hold = () => {
    cancelAnimationFrame(frame.current)
    release.current()
    const el = input.current
    if (!el || disabled) return
    thumb.current ??= Number(el.value)
    el.step = 'any'
    const letGo = () => {
      release.current()
      const from = thumb.current ?? latest.current
      const start = performance.now()
      const glide = (now: number) => {
        const t = Math.min(1, Math.max(0, (now - start) / SETTLE_MS))
        if (t === 1 || thumb.current === null) return rest()
        thumb.current = from + (latest.current - from) * (1 - (1 - t) ** 3)
        el.value = String(thumb.current)
        frame.current = requestAnimationFrame(glide)
      }
      if (prefersReducedMotion()) rest()
      else frame.current = requestAnimationFrame(glide)
    }
    window.addEventListener('pointerup', letGo)
    window.addEventListener('pointercancel', letGo)
    release.current = () => {
      window.removeEventListener('pointerup', letGo)
      window.removeEventListener('pointercancel', letGo)
      release.current = () => undefined
    }
  }
  return (
    <div class={styles.slider}>
      <div class={bare ? 'visually-hidden' : styles.sliderHead}>
        <label for={id}>{label}</label>
        <output for={id}>
          <Changed value={text} />
        </output>
      </div>
      <input
        id={id}
        type="range"
        min={min}
        max={max}
        ref={input}
        step={thumb.current === null ? step : 'any'}
        value={thumb.current ?? value}
        aria-valuetext={text}
        disabled={disabled}
        onPointerDown={hold}
        onInput={(e) => {
          const at = Number(e.currentTarget.value)
          if (thumb.current === null) return onChange(at)
          thumb.current = at
          const next = nearestStep(at, min, max, step)
          if (next !== latest.current) onChange(next)
        }}
      />
    </div>
  )
}

/** What had the focus as each sheet opened, for its return. */
const openers = new WeakMap<Element, Element | null>()

/**
 * Focus goes back to whatever opened `dialog`; when that was in a sheet that has closed since (one
 * sheet led to the other), to what opened that one.
 */
function returnFocus(dialog: HTMLDialogElement): void {
  let to = openers.get(dialog) ?? null
  for (let closed = to?.closest('dialog:not([open])'); closed; closed = to?.closest('dialog:not([open])'))
    to = openers.get(closed) ?? null
  if (to instanceof HTMLElement && to.isConnected) to.focus()
}

/**
 * Modal sheet over the current view; the view stays mounted underneath so nothing is lost.
 * Escape and the close button call `onClose`, which may fire twice (once for the user's action,
 * once for the dialog's own close event after it closes), so it must be idempotent. The sheet
 * fades in and out, its contents staying as they were while it leaves, and focus returns to whatever
 * opened it. A parent that drops its sheet when done must wait for `onClosed`, or it never fades.
 */
export function Sheet({
  title,
  open,
  onClose,
  onClosed,
  children,
  wide,
  tall,
  side,
  flush,
  untitled,
  floating,
  topGround,
  className,
}: {
  title: string
  open: boolean
  onClose: () => void
  /** It has left the screen. */
  onClosed?: (() => void) | undefined
  children: ComponentChildren
  wide?: boolean
  /** Fill the viewport height (Settings), instead of sizing to content. */
  tall?: boolean
  /** Stand at the end side with what it is about beside it (Progress, Recordings). */
  side?: boolean
  /** No body padding or scrolling: the content lays itself out (tabs with a scrolling pane). */
  flush?: boolean
  /** No visible title and no divider, only the close button (the phone menus): the title is
   *  still the dialog's accessible name. */
  untitled?: boolean
  /** Stay a window on a phone too (the phone menus); other sheets fill a phone's screen. */
  floating?: boolean
  /** The color at its top edge, for a phone's status bar (U219), while that is not the sheet's own. */
  topGround?: string | undefined
  /** Style the dialog itself, including its width cap via --sheet-width. */
  className?: string | undefined
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const presence = useFadePresence(open, 200)
  const contents = useRef(children)
  if (open) contents.current = children
  useEffect(() => {
    const d = ref.current
    if (!d) return
    if (presence.mounted && !d.open) {
      // WebKit leaves the focus nowhere after a click on a button: in a sheet, that sheet opened this one.
      const active = document.activeElement
      const nowhere = active === null || active === document.body
      openers.set(d, nowhere ? ([...document.querySelectorAll('dialog[open]')].at(-1) ?? null) : active)
      d.showModal()
    }
    if (!presence.mounted && d.open) {
      d.close()
      returnFocus(d)
      onClosed?.()
    }
  }, [presence.mounted])
  // After the dialog is shown, until it starts to leave. A phone's menu, where a toast would cover
  // Close, leaves them under its backdrop: nothing it does calls for one while it is open.
  useEffect(() => {
    if (open && presence.mounted && !floating && ref.current) return enterSheet(ref.current)
  }, [open, presence.mounted, floating])
  // Only once the sheet has risen into place: until then its edge is not at the top (U219).
  const [risen, setRisen] = useState(false)
  useEffect(() => {
    if (!presence.mounted) setRisen(false)
  }, [presence.mounted])
  return (
    <dialog
      ref={ref}
      onAnimationEnd={(e) => {
        if (e.target === e.currentTarget && !e.pseudoElement) setRisen(true)
      }}
      class={[
        styles.sheet,
        wide && styles.wide,
        tall && styles.tall,
        side && styles.side,
        floating && styles.floating,
        className,
      ]
        .filter(Boolean)
        .join(' ')}
      data-side={side ? '' : undefined}
      data-leaving={presence.phase === 'leaving' ? '' : undefined}
      onClose={onClose}
      onCancel={(e) => {
        e.preventDefault()
        onClose()
      }}
      aria-label={title}
    >
      <header class={[styles.sheetHeader, untitled ? styles.untitled : ''].join(' ')}>
        {untitled ? null : <h2>{title}</h2>}
        <Button icon="close" variant="ghost" aria-label={msg('Close')} onClick={onClose} />
      </header>
      <div class={[styles.sheetBody, flush ? styles.flush : ''].join(' ')}>
        {presence.mounted ? contents.current : null}
      </div>
      {presence.mounted ? <SheetOverlay dialog={ref} /> : null}
      {presence.mounted && risen ? <DialogTopEdge ground={topGround} /> : null}
    </dialog>
  )
}

/** The app's toasts, in the topmost sheet only. */
function SheetOverlay({ dialog }: { dialog: RefObject<HTMLDialogElement | null> }) {
  const Overlay = sheetOverlay.value
  // Read before the ref, which is empty in the first render: a sheet that mounts open must hear of it.
  const top = topSheet.value
  return Overlay && top !== null && top === dialog.current ? <Overlay /> : null
}

export function Notice({
  tone = 'info',
  children,
}: {
  tone?: 'info' | 'warning' | 'danger' | 'success'
  children: ComponentChildren
}) {
  return (
    <div
      class={`${notice.capsule} ${styles.notice}`}
      data-kind={tone === 'danger' ? 'error' : tone}
      role={tone === 'danger' ? 'alert' : 'status'}
    >
      <span class={notice.chip}>
        <Icon name={tone === 'info' ? 'info' : tone === 'success' ? 'check' : 'alert'} size={18} />
      </span>
      <div class={styles.noticeBody}>{children}</div>
    </div>
  )
}
