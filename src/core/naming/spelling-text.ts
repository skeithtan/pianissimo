import { msg } from '../../i18n/messages'
import type { Spelling, Step } from '../music/pitch'
import { spellingToMidi } from '../music/pitch'
import { accidentalGlyph } from './glyphs'
import { stepName, stepNames, type StepNaming } from './label'

export type ParseSpellingResult =
  { readonly ok: true; readonly spelling: Spelling } | { readonly ok: false; readonly error: string }

const SOLFEGE_STEP: Readonly<Record<string, Step>> = {
  do: 'C',
  re: 'D',
  mi: 'E',
  fa: 'F',
  sol: 'G',
  la: 'A',
  si: 'B',
  ti: 'B',
}

const ACCIDENTAL_ALTER: Readonly<Record<string, number>> = {
  '#': 1,
  '♯': 1,
  b: -1,
  '♭': -1,
  x: 2,
  '×': 2,
  '\u{1D12A}': 2,
  '\u{1D12B}': -2,
  '♮': 0,
}

const MIDI_LOW = 0
const MIDI_HIGH = 127

function fail(error: string): ParseSpellingResult {
  return { ok: false, error }
}

function parseAlter(marks: readonly string[]): number | string {
  if (marks.length === 0) return 0
  const natural = marks.filter((m) => m === '♮').length
  if (natural > 0) return marks.length === 1 ? 0 : msg('A natural sign cannot be combined with other accidentals.')
  const values = marks.map((m) => ACCIDENTAL_ALTER[m] ?? 0)
  const sharp = values.some((v) => v > 0)
  const flat = values.some((v) => v < 0)
  if (sharp && flat) return msg('Use sharps or flats, not both.')
  const total = values.reduce((sum, v) => sum + v, 0)
  if (Math.abs(total) > 2) return msg('At most two sharps or two flats are supported (𝄪 or 𝄫).')
  return total
}

/**
 * Parse a threshold pitch typed by the user: letter or fixed-do name, optional accidentals,
 * and a required octave (middle C = C4). Accepts "C#4", "C♯4", "Bb3", "B♭3", "Cx4", "C##4",
 * "C𝄪4", "Ebb4", "E𝄫4", "B♮3", "do#4", "sol4", "ti3", in any letter case. The octave is
 * required because a threshold must be unambiguous even when octave labels are hidden.
 */
export function parseSpelling(text: string, naming: StepNaming): ParseSpellingResult {
  const input = text.replace(/\s+/gu, '').replace(/−/gu, '-').toLowerCase()
  if (input === '')
    return fail(msg('Enter a pitch such as {0}4 or {1}♭3.', stepName('C', naming), stepName('B', naming)))

  const match = /^(do|re|mi|fa|sol|la|si|ti|[a-g])([^\d-]*)(-?\d+)?$/u.exec(input)
  if (!match) {
    const first = Array.from(input)[0] ?? ''
    const hint = msg(
      'Write a note name, an optional ♯ or ♭, then the octave, for example {0}4, {1}♯3 or {2}♭5.',
      stepName('C', naming),
      stepName('F', naming),
      stepName('B', naming),
    )
    return /[a-z]/u.test(first)
      ? fail(msg('"{0}" is not a note name. Use {1}. {2}', text.trim(), stepNames(naming), hint))
      : fail(msg('Could not read "{0}". {1}', text.trim(), hint))
  }
  const [, name = '', accidentals = '', octaveText] = match
  const step = SOLFEGE_STEP[name] ?? (name.toUpperCase() as Step)

  const marks = Array.from(accidentals)
  const unknown = marks.find((m) => !(m in ACCIDENTAL_ALTER))
  if (unknown !== undefined)
    return fail(msg('"{0}" is not an accidental. Use ♯ (#), ♭ (b), 𝄪 (x), 𝄫 (bb) or ♮.', unknown))
  const alter = parseAlter(marks)
  if (typeof alter === 'string') return fail(alter)

  if (octaveText === undefined) {
    const example = formatSpelling({ step, alter, octave: 4 }, naming)
    return fail(msg('Add the octave number, for example {0}. Middle {1} is {1}4.', example, stepName('C', naming)))
  }
  const spelling: Spelling = { step, alter, octave: Number.parseInt(octaveText, 10) }
  const midi = spellingToMidi(spelling)
  if (midi < MIDI_LOW || midi > MIDI_HIGH) {
    return fail(
      msg(
        '{0} is outside the MIDI range ({1}-1 to {2}9).',
        formatSpelling(spelling, naming),
        stepName('C', naming),
        stepName('G', naming),
      ),
    )
  }
  return { ok: true, spelling }
}

/** Exact spelling in the selected system, always with its octave: "C♯5", "ti♭3", "mi𝄫4". */
export function formatSpelling(s: Spelling, naming: StepNaming): string {
  return `${stepName(s.step, naming)}${accidentalGlyph(s.alter)}${s.octave}`
}
