/**
 * Worked examples for the live naming preview (spec "Mistake feedback and hints": the table of
 * original effective pitches and the C♯-major B♯4 case). Each example is a performed-note shape
 * with the key signature a reader would see, so every naming switch visibly changes the result.
 */
import type { NamingSettings } from '../../core/model/settings'
import { formatSpelling, labelText, stepName, type LabelableNote, type StepNaming } from '../../core/naming'
import { msg } from '../../i18n/messages'

interface NamingExample {
  readonly id: string
  /** What is written, in plain words. */
  readonly description: (written: string, naming: StepNaming) => string
  readonly note: LabelableNote
}

const NAMING_EXAMPLES: readonly NamingExample[] = [
  {
    id: 'b-sharp-c-sharp-major',
    description: (written, naming) => msg('{0} in {1}♯ major', written, stepName('C', naming)),
    note: {
      sounding: { step: 'B', alter: 1, octave: 4 },
      ottavaShift: 0,
      accidentalContext: { keyFifths: 7, carried: [] },
    },
  },
  {
    id: 'c-sharp-d-major',
    description: (written, naming) =>
      msg('{0} in {1} major (sharp from the key signature)', written, stepName('D', naming)),
    note: {
      sounding: { step: 'C', alter: 1, octave: 4 },
      ottavaShift: 0,
      accidentalContext: { keyFifths: 2, carried: [] },
    },
  },
  {
    id: 'f-double-sharp',
    description: (written) => written,
    note: {
      sounding: { step: 'F', alter: 2, octave: 4 },
      ottavaShift: 0,
      accidentalContext: { keyFifths: 0, carried: [] },
    },
  },
  {
    id: 'b-flat-f-major',
    description: (written, naming) =>
      msg('{0} in {1} major (flat from the key signature)', written, stepName('F', naming)),
    note: {
      sounding: { step: 'B', alter: -1, octave: 4 },
      ottavaShift: 0,
      accidentalContext: { keyFifths: -1, carried: [] },
    },
  },
]

/** The label each example gets under the given naming preferences. */
export function exampleLabels(naming: NamingSettings) {
  return NAMING_EXAMPLES.map(({ id, description, note }) => ({
    id,
    description: description(formatSpelling(note.sounding, naming), naming),
    label: labelText(note, naming),
  }))
}
