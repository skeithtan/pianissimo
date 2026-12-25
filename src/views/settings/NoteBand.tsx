/**
 * One clef's staff with the note names as they are set (DECISIONS U201, U208): none, all, or, with
 * Conditional, those outside a green band over the notes that stay plain. Drag
 * either end, or tap where the nearer one should go. Each end is also a range input that is not
 * seen, for the keyboard and screen readers. A drag applies when it ends, as applying interrupts a
 * scored attempt.
 */
import { useEffect, useId, useRef, useState } from 'preact/hooks'
import type { ClefKey } from '../../core/model/score'
import type { ClefLabelRule, NamingSettings, PersistentLabelMode } from '../../core/model/settings'
import {
  bandNotes,
  bandOf,
  clefShortName,
  formatSpelling,
  labelText,
  moveBandEnd,
  parseClefKey,
  ruleLabelsMidi,
  type BandEnd,
} from '../../core/naming'
import { clefMiddleLineIndex } from '../../core/naming/clef'
import { diatonicIndex, spellingToMidi, type Spelling } from '../../core/music/pitch'
import { msg } from '../../i18n/messages'
import { settings } from '../../app/state'
import { ChangedWords } from '../../ui/Changed'
import { Reveal } from '../../ui/Reveal'
import { useElementWidth } from '../../render/keyboard/useElementWidth'
import { CLEF_OUTLINES, HEAD } from './bandOutlines'
import styles from './settings.module.css'

const HEIGHT = 132
/** The staff's bottom line. */
const BOTTOM = 84
/** Room for the clef before the first note, and after the last. */
const START = 42
const END = 4
/** Each note's width at least, so that the names stay readable: a narrow staff shows fewer. */
const LEAST_STEP = 21
export const HEAD_WIDTH = 12
/** Movement before a press is a drag and no longer a tap or a scroll. */
const SLOP = 4
/** How far from an end a finger still holds its handle: a full touch target across. */
const HOLD = 22

/** A note's name without its octave, in the chosen naming. */
export const plainName = (note: Spelling, naming: NamingSettings): string =>
  labelText(
    { sounding: note, ottavaShift: 0, accidentalContext: { keyFifths: 0, carried: [] } },
    { ...naming, showOctave: false },
  )

export function NoteBand({
  clef,
  mode,
  rule: applied,
  onRule,
}: {
  clef: ClefKey
  mode: PersistentLabelMode
  rule: ClefLabelRule
  onRule: (rule: ClefLabelRule) => void
}) {
  const box = useRef<HTMLDivElement>(null)
  const staff = useRef<SVGSVGElement>(null)
  const press = useRef<{ x: number; end: BandEnd; moved: boolean } | null>(null)
  const [dragged, setDragged] = useState<ClefLabelRule | null>(null)
  const id = useId()
  const width = useElementWidth(box, 560)
  const naming = settings.value.naming
  const rule = dragged ?? applied
  const banded = mode === 'conditional'

  const notes = bandNotes(clef, (width - START - END) / LEAST_STEP)
  const step = (width - START - END) / notes.length
  const band = bandOf(rule, notes)
  const low = START + band.low * step
  const high = START + (band.high + 1) * step
  const bottomLine = (clefMiddleLineIndex(clef) ?? diatonicIndex({ step: 'C', octave: 4 })) - 4
  const sign = parseClefKey(clef)
  const outline = sign && sign.sign !== 'C' ? CLEF_OUTLINES[sign.sign] : null

  const below = rule.below.enabled && rule.below.threshold ? formatSpelling(rule.below.threshold, naming) : null
  const above = rule.above.enabled && rule.above.threshold ? formatSpelling(rule.above.threshold, naming) : null
  const pitches = [below, above].filter((pitch) => pitch !== null)
  const wording = (...v: string[]) =>
    below && above
      ? msg('Names below {0} and above {1}', ...v)
      : below
        ? msg('Names below {0}', ...v)
        : above
          ? msg('Names above {0}', ...v)
          : msg('No names')
  const words = wording(...pitches)

  const at = (point: { clientX: number }) => point.clientX - box.current!.getBoundingClientRect().left
  const moveTo = (x: number, end: BandEnd) =>
    moveBandEnd(applied, notes, end, Math.round((x - START) / step) - (end === 'high' ? 1 : 0))

  // A finger on a handle drags it, whichever way it moves: Safari must not start a scroll, which would
  // cancel the drag. Only a listener that is not passive can say so.
  const holds = useRef<(touch: Touch) => boolean>(() => false)
  holds.current = (touch) => banded && Math.min(Math.abs(at(touch) - low), Math.abs(at(touch) - high)) <= HOLD
  useEffect(() => {
    const el = staff.current!
    const start = (e: TouchEvent) => {
      const [touch] = e.touches
      if (touch && e.touches.length === 1 && holds.current(touch)) e.preventDefault()
    }
    el.addEventListener('touchstart', start, { passive: false })
    return () => el.removeEventListener('touchstart', start)
  }, [])

  const input = (end: BandEnd, label: string) => (
    <input
      type="range"
      class={`visually-hidden ${end === 'low' ? styles.lowEnd : styles.highEnd}`}
      min={0}
      max={notes.length - 1}
      value={band[end]}
      aria-label={label}
      aria-valuetext={words}
      onInput={(e) => {
        const next = moveBandEnd(applied, notes, end, Number(e.currentTarget.value))
        // The ends cannot cross: the input goes back to where its end is.
        e.currentTarget.value = `${bandOf(next, notes)[end]}`
        onRule(next)
      }}
    />
  )

  return (
    <div class={styles.clef} ref={box} role="group" aria-labelledby={id}>
      {/* The drawn clef says it already; one without a drawing is named. */}
      <strong id={id} class={outline ? 'visually-hidden' : undefined}>
        {clefShortName(clef, naming)}
      </strong>
      <Reveal show={banded}>
        <p class={styles.bandWords} data-testid={`band-${clef}`}>
          <ChangedWords text={wording} values={pitches} />
        </p>
      </Reveal>
      {banded ? input('low', msg('Lower end of the green band')) : null}
      {banded ? input('high', msg('Upper end of the green band')) : null}
      <svg
        ref={staff}
        class={styles.staff}
        data-banded={banded}
        viewBox={`0 0 ${width} ${HEIGHT}`}
        aria-hidden="true"
        onPointerDown={(e) => {
          if (!banded || !e.isPrimary || e.button !== 0) return
          const x = at(e)
          press.current = { x, end: Math.abs(x - low) <= Math.abs(x - high) ? 'low' : 'high', moved: false }
          e.currentTarget.setPointerCapture?.(e.pointerId)
        }}
        onPointerMove={(e) => {
          const p = press.current
          if (!p) return
          const x = at(e)
          if (!p.moved && Math.abs(x - p.x) < SLOP) return
          p.moved = true
          setDragged(moveTo(x, p.end))
        }}
        onPointerUp={(e) => {
          const p = press.current
          if (!p) return
          press.current = null
          setDragged(null)
          onRule(moveTo(at(e), p.end))
        }}
        onPointerCancel={() => {
          press.current = null
          setDragged(null)
        }}
      >
        <rect fill="transparent" width={width} height={HEIGHT} />
        {/* A new width draws the band anew: only moving an end animates it. */}
        <rect key={`band-${width}`} class={styles.band} x={low} y={1} width={high - low} height={HEIGHT - 2} rx={14} />
        <path class={styles.staffLines} d={[0, 1, 2, 3, 4].map((i) => `M0 ${BOTTOM - 10 * i}H${width}`).join('')} />
        {outline && sign ? (
          <path d={outline.d} transform={`translate(-14 ${BOTTOM - 10 * (sign.line - 1) - outline.line})`} />
        ) : null}
        {notes.map((note, i) => {
          const y = BOTTOM - 5 * (diatonicIndex(note) - bottomLine)
          const x = START + (i + 0.5) * step
          const midi = spellingToMidi(note)
          let ledger = ''
          for (let line = BOTTOM + 10; line <= y; line += 10) ledger += `M${x - 10} ${line}h20`
          for (let line = BOTTOM - 50; line >= y; line -= 10) ledger += `M${x - 10} ${line}h20`
          return (
            <g key={midi}>
              {ledger ? <path class={styles.staffLines} d={ledger} /> : null}
              <path d={HEAD.d} transform={`translate(${x - HEAD_WIDTH / 2 - HEAD.x} ${y - HEAD.y})`} />
              <text
                class={styles.staffName}
                data-named={mode === 'all' || (banded && ruleLabelsMidi(rule, midi))}
                x={x}
                y={y > BOTTOM - 20 ? y + 19 : y - 10}
                font-size={Math.min(14, step * 0.56)}
              >
                {plainName(note, naming)}
              </text>
            </g>
          )
        })}
        {(['low', 'high'] as const).map((end) => (
          <rect
            key={`${end}-${width}`}
            class={styles.grip}
            data-end={end}
            x={(end === 'low' ? low : high) - 2.5}
            y={HEIGHT / 2 - 18}
            width={5}
            height={36}
            rx={2.5}
          />
        ))}
      </svg>
    </div>
  )
}
