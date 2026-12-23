import type { Spelling } from '../music/pitch'
import { accidentalGlyph } from './glyphs'
import { stepName, type StepNaming } from './label'

/** Exact spelling in the selected system, always with its octave: "C♯5", "ti♭3", "mi𝄫4". */
export function formatSpelling(s: Spelling, naming: StepNaming): string {
  return `${stepName(s.step, naming)}${accidentalGlyph(s.alter)}${s.octave}`
}
