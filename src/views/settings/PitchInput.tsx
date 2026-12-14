import { msg } from '../../i18n/messages'
/**
 * Entry for a threshold pitch: note name, accidental and octave ("C4", "F#3", "Bb5"; spec
 * "Persistent score labels": the octave is required even when labels hide octaves).
 *
 * Two ways in, kept in sync:
 * - Text, parsed by `parseSpelling` from core/naming, so letter names, fixed-do names and
 *   ♯ ♭ 𝄪 𝄫 all work. While editing, preserve the typed text. Otherwise show the selected names.
 *   Invalid text stages a missing threshold and gets a more specific error here.
 * - A button picker (note, ♭ ♮ ♯, octave − / +) that needs no keyboard: on an iPad ♯ and the
 *   octave digits sit on other keyboard layers (DECISIONS A3 follow-up). It edits the pitch in
 *   the field, starting from middle C when the field is empty or invalid.
 */
import { useEffect, useId, useState } from 'preact/hooks'
import type { Spelling, Step } from '../../core/music/pitch'
import { spellingToMidi, STEPS } from '../../core/music/pitch'
import { formatSpelling, parseSpelling, stepName, type StepNaming } from '../../core/naming'
import { Segmented } from '../../ui/controls'
import { Icon } from '../../ui/icons'
import styles from './settings.module.css'

type AccidentalKey = 'flat' | 'natural' | 'sharp'
const ACCIDENTALS: readonly { value: AccidentalKey; label: string; title: string; alter: number }[] = [
  { value: 'flat', label: '♭', title: 'Flat', alter: -1 },
  { value: 'natural', label: '♮', title: 'Natural', alter: 0 },
  { value: 'sharp', label: '♯', title: 'Sharp', alter: 1 },
]
/** The picker's starting point when the field holds no pitch. */
const MIDDLE_C: Spelling = { step: 'C', alter: 0, octave: 4 }
/** Octaves the picker offers: the piano's range (A0–C8) rounded out to whole octaves. */
export const PICKER_OCTAVE_MIN = 0
export const PICKER_OCTAVE_MAX = 8

function same(a: Spelling | null, b: Spelling | null): boolean {
  return a === b || (a !== null && b !== null && a.step === b.step && a.alter === b.alter && a.octave === b.octave)
}

function accidentalKey(alter: number): AccidentalKey | null {
  return alter === -1 ? 'flat' : alter === 0 ? 'natural' : alter === 1 ? 'sharp' : null
}

/** Pure picker step: the pitch after choosing a note, an accidental or another octave. */
export function pickSpelling(
  from: Spelling | null,
  change: { step: Step } | { alter: number } | { octaveBy: -1 | 1 },
): Spelling {
  const base = from ?? MIDDLE_C
  if ('step' in change) return { ...base, step: change.step }
  if ('alter' in change) return { ...base, alter: change.alter }
  const octave = Math.min(PICKER_OCTAVE_MAX, Math.max(PICKER_OCTAVE_MIN, base.octave + change.octaveBy))
  return { ...base, octave }
}

function PitchPicker({
  id,
  naming,
  label,
  value,
  onPick,
}: {
  id: string
  naming: StepNaming
  label: string
  value: Spelling | null
  onPick: (s: Spelling) => void
}) {
  const shown = value ?? MIDDLE_C
  return (
    <div id={id} class={styles.picker} role="group" aria-label={msg('{0}: picker', label)}>
      <div class={styles.pickerRow}>
        <span class={styles.pickerLabel} aria-hidden="true">
          {msg('Note')}
        </span>
        <Segmented<Step>
          label={msg('Note')}
          value={value ? value.step : null}
          options={STEPS.map((step) => ({ value: step, label: stepName(step, naming) }))}
          onChange={(step) => onPick(pickSpelling(value, { step }))}
          compact
        />
      </div>
      <div class={styles.pickerRow}>
        <span class={styles.pickerLabel} aria-hidden="true">
          {msg('Accidental')}
        </span>
        <span class={styles.glyphs}>
          <Segmented<AccidentalKey>
            label={msg('Accidental')}
            value={value ? accidentalKey(value.alter) : null}
            options={ACCIDENTALS.map(({ value: v, label: text, title }) => ({
              value: v,
              label: text,
              title: msg(title),
            }))}
            onChange={(key) =>
              onPick(pickSpelling(value, { alter: ACCIDENTALS.find((a) => a.value === key)?.alter ?? 0 }))
            }
            compact
          />
        </span>
      </div>
      <div class={styles.pickerRow}>
        <span class={styles.pickerLabel} aria-hidden="true">
          {msg('Octave')}
        </span>
        <div class={styles.octave} role="group" aria-label={msg('Octave')}>
          <button
            type="button"
            class={styles.octaveStep}
            aria-label={msg('Octave lower')}
            disabled={value !== null && shown.octave <= PICKER_OCTAVE_MIN}
            onClick={() => onPick(pickSpelling(value, { octaveBy: -1 }))}
          >
            <Icon name="minus" size={18} />
          </button>
          <span class={styles.octaveValue} aria-live="polite">
            {value ? value.octave : '–'}
          </span>
          <button
            type="button"
            class={styles.octaveStep}
            aria-label={msg('Octave higher')}
            disabled={value !== null && shown.octave >= PICKER_OCTAVE_MAX}
            onClick={() => onPick(pickSpelling(value, { octaveBy: 1 }))}
          >
            <Icon name="plus" size={18} />
          </button>
        </div>
        <span class={styles.pickerHint}>{msg('Middle {0} is {0}4.', stepName('C', naming))}</span>
      </div>
    </div>
  )
}

export function PitchInput({
  label,
  value,
  naming,
  disabled,
  error,
  onEdit,
}: {
  label: string
  value: Spelling | null
  naming: StepNaming
  disabled?: boolean
  error?: string | null
  onEdit: (spelling: Spelling | null) => void
}) {
  const [typed, setTyped] = useState<string | null>(null)
  const [picking, setPicking] = useState(false)
  const pickerId = useId()
  const parsed = typed?.trim() ? parseSpelling(typed, naming) : null
  const problem = disabled ? null : parsed && !parsed.ok ? parsed.error : error

  // Keep incomplete input across tab changes. Presets and edits to valid names take precedence.
  useEffect(() => {
    if (typed !== null && !same(parsed?.ok ? parsed.spelling : null, value)) setTyped(null)
  }, [value])
  useEffect(() => {
    if (value) setTyped(null)
  }, [naming.system, naming.seventh])
  useEffect(() => {
    if (disabled) setPicking(false)
  }, [disabled])

  const pick = (next: Spelling) => {
    // The picker only offers in-range pitches, but stay with parseSpelling's MIDI bounds anyway.
    const midi = spellingToMidi(next)
    if (midi < 0 || midi > 127) return
    setTyped(null)
    onEdit(next)
  }

  return (
    <>
      <span class={styles.pitchField}>
        <input
          class={styles.pitch}
          type="text"
          inputMode="text"
          autoCapitalize={naming.system === 'letter' ? 'characters' : 'none'}
          autoComplete="off"
          autoCorrect="off"
          spellcheck={false}
          aria-label={label}
          aria-invalid={problem ? true : undefined}
          placeholder={msg('e.g. {0}', formatSpelling(MIDDLE_C, naming))}
          disabled={disabled}
          value={typed ?? (value ? formatSpelling(value, naming) : '')}
          onBlur={() => {
            if (value) setTyped(null)
          }}
          onInput={(event) => {
            const next = (event.currentTarget as HTMLInputElement).value
            setTyped(next)
            const result = parseSpelling(next, naming)
            onEdit(result.ok ? result.spelling : null)
          }}
        />
        <button
          type="button"
          class={styles.pickButton}
          aria-label={msg('Choose {0}{1} with buttons', label.charAt(0).toLowerCase(), label.slice(1))}
          aria-expanded={picking}
          aria-controls={picking ? pickerId : undefined}
          disabled={disabled}
          onClick={() => setPicking((p) => !p)}
        >
          <span aria-hidden="true">♭ ♯</span>
        </button>
      </span>
      {picking && !disabled ? (
        <PitchPicker id={pickerId} label={label} value={value} naming={naming} onPick={pick} />
      ) : null}
      {problem ? (
        <p class={styles.error} role="alert">
          {problem}
        </p>
      ) : null}
    </>
  )
}
