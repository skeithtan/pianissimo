import { decimal, msg, percentage } from '../i18n/messages'
/**
 * Practice speed control: [-]  100% / ♩ = 72  [+] (spec "Practice screen": the header shows the
 * speed multiplier and the effective BPM with its beat unit). Press-and-hold repeats. Tapping the
 * value opens the speed as two numbers to type over (percent and BPM), a slider, presets and a reset
 * to the original tempo. Changing the speed during a scored attempt interrupts it; that decision belongs
 * to the Practice view, which receives every change through `onChange`.
 */
import { useEffect, useId, useRef, useState } from 'preact/hooks'
import type { Rational } from '../core/music/rational'
import { beatUnitName } from '../core/music/tempo'
import { BeatUnitIcon } from './BeatUnitIcon'
import { Changed } from './Changed'
import { Button, Slider } from './controls'
import { useFadePresence } from './fade'
import { useSlidingChoice } from './glide'
import { Icon } from './icons'
import {
  SPEED_PRESETS_PERCENT,
  canStepMultiplier,
  formatBpm,
  formatSpeedPercent,
  parseSpeedInput,
  stepMultiplier,
} from './speed'
import { usePopoverDismiss } from './usePopoverDismiss'
import { usePopoverPlacement } from './usePopoverPlacement'
import styles from './TempoControl.module.css'

export interface TempoControlProps {
  /** Speed relative to the source tempo (1 = original). */
  readonly multiplier: number
  /** Source tempo in beats per minute of `beatUnit`, at the start of the selected passage. */
  readonly sourceBeatBpm: number
  /** Displayed beat unit in whole notes (quarter = 1/4, dotted quarter = 3/8). */
  readonly beatUnit: Rational
  readonly onChange: (multiplier: number) => void
  readonly disabled?: boolean
  /** The score has no numerical tempo: relative speed needs a reference tempo first. */
  readonly noTempo?: boolean
  readonly onRequestTempo?: () => void
  /**
   * Preferred side for the popover. Default 'down' (header). It flips, shifts sideways or
   * scrolls when needed so it always stays fully on screen.
   */
  readonly placement?: 'down' | 'up'
  /** On a filled capsule (the score screen's footer, U155). */
  readonly filled?: boolean
}

const HOLD_DELAY_MS = 400

const REPEAT_MS = 90

/** Press-and-hold repeat. `step` returns false when it changed nothing, which ends the repeat. */
function useHoldRepeat(step: () => boolean) {
  const latest = useRef(step)
  latest.current = step
  const timers = useRef<{ delay: ReturnType<typeof setTimeout> | null; repeat: ReturnType<typeof setInterval> | null }>(
    {
      delay: null,
      repeat: null,
    },
  )
  const stop = () => {
    if (timers.current.delay !== null) clearTimeout(timers.current.delay)
    if (timers.current.repeat !== null) clearInterval(timers.current.repeat)
    timers.current = { delay: null, repeat: null }
  }
  useEffect(() => stop, [])
  return {
    onPointerDown: (event: PointerEvent) => {
      if (event.button !== 0) return
      stop()
      if (!latest.current()) return
      timers.current.delay = setTimeout(() => {
        timers.current.repeat = setInterval(() => {
          if (!latest.current()) stop()
        }, REPEAT_MS)
      }, HOLD_DELAY_MS)
    },
    onPointerUp: stop,
    onPointerLeave: stop,
    onPointerCancel: stop,
    // Keyboard and assistive-technology activation arrive as a click with no pointer (detail 0);
    // a pointer press has already stepped on pointerdown.
    onClick: (event: MouseEvent) => {
      if (event.detail === 0) latest.current()
    },
  }
}

function StepButton({ dir, enabled, onStep }: { dir: -1 | 1; enabled: boolean; onStep: () => boolean }) {
  const handlers = useHoldRepeat(onStep)
  return (
    <button
      type="button"
      class={styles.step}
      aria-label={dir < 0 ? msg('Slower by 5 percent') : msg('Faster by 5 percent')}
      disabled={!enabled}
      {...handlers}
    >
      <Icon name={dir < 0 ? 'minus' : 'plus'} />
    </button>
  )
}

type SpeedUnit = 'percent' | 'bpm'

/**
 * The speed as two numbers, percent and beats per minute: each is the current value and the way to
 * type another, and the other follows (U199). A typed number counts on Enter or on leaving the field.
 */
function SpeedFields({
  multiplier,
  sourceBeatBpm,
  beatUnit,
  onChange,
}: {
  multiplier: number
  sourceBeatBpm: number
  beatUnit: Rational
  onChange: (m: number) => void
}) {
  // A ref as well: leaving the field by Escape or Done reads it before the next render.
  const typed = useRef<{ unit: SpeedUnit; text: string } | null>(null)
  const [draft, setDraft] = useState<{ unit: SpeedUnit; text: string } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const errorId = useId()

  const edit = (next: { unit: SpeedUnit; text: string } | null) => {
    typed.current = next
    setDraft(next)
    setError(null)
  }
  // Another way of setting the speed replaces what was typed.
  useEffect(() => edit(null), [multiplier])

  const commit = () => {
    if (!typed.current) return
    const { unit, text } = typed.current
    const result = parseSpeedInput(text, sourceBeatBpm, unit)
    if (!result.ok) {
      setError(result.error)
      return
    }
    edit(null)
    if (Math.abs(result.multiplier - multiplier) > 1e-9) onChange(result.multiplier)
  }

  const percent = decimal(Number((multiplier * 100).toFixed(1)))
  const bpm = formatBpm(sourceBeatBpm * multiplier)
  const field = (unit: SpeedUnit, label: string, value: string) => (
    <input
      class={styles.number}
      type="text"
      inputMode="decimal"
      enterkeyhint="done"
      autoComplete="off"
      spellcheck={false}
      aria-label={label}
      aria-invalid={error && draft?.unit === unit ? true : undefined}
      aria-describedby={error && draft?.unit === unit ? errorId : undefined}
      value={draft?.unit === unit ? draft.text : value}
      onFocus={(e) => (e.currentTarget as HTMLInputElement).select()}
      onInput={(e) => edit({ unit, text: (e.currentTarget as HTMLInputElement).value })}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') commit()
        else if (e.key === 'Escape') edit(null)
      }}
    />
  )

  return (
    <div class={styles.numbers}>
      <label class={styles.numberBox}>
        <Changed class={styles.boxed} value={percent}>
          {field('percent', msg('Custom speed'), percent)}
          <span class={styles.unit} aria-hidden="true">
            %
          </span>
        </Changed>
      </label>
      <label class={styles.numberBox}>
        <Changed class={styles.boxed} value={bpm}>
          <span class={styles.unit} aria-hidden="true">
            <BeatUnitIcon unit={beatUnit} class={styles.glyph} /> =
          </span>
          {field('bpm', msg('Custom tempo in {0} beats per minute', msg(beatUnitName(beatUnit))), bpm)}
        </Changed>
      </label>
      {error ? (
        <p id={errorId} class={styles.error} role="alert">
          {error}
        </p>
      ) : null}
    </div>
  )
}

function SpeedPopover({
  multiplier,
  sourceBeatBpm,
  beatUnit,
  onChange,
  onClose,
}: {
  multiplier: number
  sourceBeatBpm: number
  beatUnit: Rational
  onChange: (m: number) => void
  onClose: () => void
}) {
  const percent = Math.round(multiplier * 100)
  const presets = useRef<HTMLDivElement>(null)
  useSlidingChoice(presets, percent)

  return (
    <div class={styles.panel}>
      <SpeedFields multiplier={multiplier} sourceBeatBpm={sourceBeatBpm} beatUnit={beatUnit} onChange={onChange} />
      <Slider
        label={msg('Speed')}
        min={25}
        max={200}
        step={5}
        value={Math.min(200, Math.max(25, percent))}
        format={() => formatSpeedPercent(multiplier)}
        bare
        onChange={(v) => onChange(v / 100)}
      />
      <div ref={presets} class={styles.presets} role="group" aria-label={msg('Speed presets')}>
        {SPEED_PRESETS_PERCENT.map((p) => (
          <button
            key={p}
            type="button"
            class={styles.preset}
            aria-pressed={percent === p}
            onClick={() => onChange(p / 100)}
          >
            {percentage(p / 100)}
          </button>
        ))}
      </div>
      <div class={styles.footer}>
        <Button
          icon="restart"
          variant="ghost"
          class={styles.nowrap}
          disabled={multiplier === 1}
          onClick={() => onChange(1)}
        >
          {msg('Reset to original tempo')}
        </Button>
        <Button variant="ghost" onClick={onClose}>
          {msg('Done')}
        </Button>
      </div>
    </div>
  )
}

export function TempoControl({
  multiplier,
  sourceBeatBpm,
  beatUnit,
  onChange,
  disabled,
  noTempo,
  onRequestTempo,
  placement = 'down',
  filled = false,
}: TempoControlProps) {
  const [open, setOpen] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const popover = useFadePresence(open && !disabled && !noTempo, 160)
  const fit = usePopoverPlacement(popover.mounted, placement, root, panel)
  const side = fit?.side ?? placement
  const unitName = msg(beatUnitName(beatUnit))
  const locked = disabled === true || noTempo === true
  /** The speed first shows because a tempo was just set. */
  const untimed = useRef(noTempo === true)

  const step = (dir: -1 | 1) => (): boolean => {
    if (!canStepMultiplier(multiplier, dir)) return false
    onChange(stepMultiplier(multiplier, dir))
    return true
  }

  const close = () => {
    setOpen(false)
    trigger.current?.focus()
  }

  usePopoverDismiss(open, root, trigger, setOpen)

  useEffect(() => {
    if (locked) setOpen(false)
  }, [locked])

  useEffect(() => {
    if (popover.phase === 'entering') root.current?.querySelector<HTMLElement>('[role="dialog"] button')?.focus()
  }, [popover.phase])

  return (
    <div class={styles.control} ref={root}>
      <div class={filled ? `glass ${styles.row} ${styles.filled}` : styles.row}>
        <StepButton dir={-1} enabled={!locked && canStepMultiplier(multiplier, -1)} onStep={step(-1)} />
        {noTempo ? (
          <button type="button" class={styles.value} onClick={() => onRequestTempo?.()} disabled={disabled}>
            <span class={styles.percent}>{msg('Set tempo…')}</span>
            <span class={styles.bpm}>{msg('needed for speed control')}</span>
          </button>
        ) : (
          <button
            ref={trigger}
            type="button"
            class={styles.value}
            aria-haspopup="dialog"
            aria-expanded={open}
            aria-label={msg(
              'Speed {0}, {1} = {2}. Open speed options',
              formatSpeedPercent(multiplier),
              unitName,
              formatBpm(sourceBeatBpm * multiplier),
            )}
            disabled={disabled}
            onClick={() => setOpen((o) => !o)}
          >
            {/* One value written twice, so one light around both. */}
            <Changed
              class={styles.speed}
              value={`${formatSpeedPercent(multiplier)} ${formatBpm(sourceBeatBpm * multiplier)}`}
              appear={untimed.current}
            >
              <span class={styles.percent}>{formatSpeedPercent(multiplier)}</span>
              <span class={styles.bpm}>
                <BeatUnitIcon unit={beatUnit} class={styles.glyph} /> = {formatBpm(sourceBeatBpm * multiplier)}
              </span>
            </Changed>
          </button>
        )}
        <StepButton dir={1} enabled={!locked && canStepMultiplier(multiplier, 1)} onStep={step(1)} />
      </div>
      {popover.mounted ? (
        <div
          ref={panel}
          class={`glass glass-panel ${styles.popover} ${side === 'up' ? styles.up : ''}`}
          role="dialog"
          aria-label={msg('Playback speed')}
          data-side={side}
          style={{
            ...popover.style,
            ...(fit ? { left: `${fit.left}px`, translate: 'none' } : {}),
            ...(fit?.maxHeight != null ? { maxHeight: `${fit.maxHeight}px` } : {}),
          }}
        >
          <SpeedPopover
            multiplier={multiplier}
            sourceBeatBpm={sourceBeatBpm}
            beatUnit={beatUnit}
            onChange={onChange}
            onClose={close}
          />
        </div>
      ) : null}
    </div>
  )
}
