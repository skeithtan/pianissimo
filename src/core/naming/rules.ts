import { msg } from '../../i18n/messages'
import type { ClefKey } from '../model/score'
import type { ClefLabelRule, LabelCondition } from '../model/settings'
import type { Spelling } from '../music/pitch'
import { diatonicIndex, isStep, spellingToMidi } from '../music/pitch'
import { clefMiddleLineIndex, clefShortName, stepFromDiatonicIndex } from './clef'
import { ruleLabelsMidi } from './eligibility'
import { stepName, stepNames, type StepNaming } from './label'
import { spellMidi } from './simplify'
import { formatSpelling } from './spelling-text'

export interface RuleIssue {
  /** Which control the message belongs to. */
  readonly field: 'below' | 'above' | 'range'
  readonly message: string
}

export interface RuleValidation {
  readonly ok: boolean
  readonly issues: readonly RuleIssue[]
}

const MIDI_LOW = 0
const MIDI_HIGH = 127
const CONDITION_TITLE = { below: 'Show below', above: 'Show above' } as const

/** Why a threshold is not a usable pitch, or null when it is valid. */
export function thresholdProblem(s: Spelling, naming: StepNaming): string | null {
  if (!isStep(s.step)) return msg('choose a note name from {0}', stepNames(naming))
  if (!Number.isInteger(s.alter) || Math.abs(s.alter) > 2) return msg('the accidental must be ♮, ♯, ♭, 𝄪 or 𝄫')
  if (!Number.isInteger(s.octave)) return msg('the octave must be a whole number')
  const midi = spellingToMidi(s)
  if (midi < MIDI_LOW || midi > MIDI_HIGH) {
    return msg(
      '{0} is outside the MIDI range ({1}-1 to {2}9)',
      formatSpelling(s, naming),
      stepName('C', naming),
      stepName('G', naming),
    )
  }
  return null
}

function checkCondition(
  field: 'below' | 'above',
  condition: LabelCondition,
  naming: StepNaming,
): { midi: number | null; issue?: RuleIssue } {
  if (!condition.enabled) return { midi: null }
  const title = msg(CONDITION_TITLE[field])
  if (condition.threshold === null) {
    return {
      midi: null,
      issue: {
        field,
        message: msg(
          '{0} is on but has no pitch. Enter a pitch such as {1}4 or {2}♭3.',
          title,
          stepName('C', naming),
          stepName('B', naming),
        ),
      },
    }
  }
  const problem = thresholdProblem(condition.threshold, naming)
  if (problem !== null) return { midi: null, issue: { field, message: `${title}: ${problem}.` } }
  return { midi: spellingToMidi(condition.threshold) }
}

/**
 * Spec "Persistent score labels": reject an enabled condition without a valid pitch and, when
 * both conditions are enabled, a lower boundary (Show below) above the upper boundary
 * (Show above), which would label every note. Equal boundaries are allowed (one pitch stays
 * unlabeled). Disabled conditions are never validated. Both off is valid: it labels nothing.
 */
export function validateRule(rule: ClefLabelRule, naming: StepNaming): RuleValidation {
  const below = checkCondition('below', rule.below, naming)
  const above = checkCondition('above', rule.above, naming)
  const issues: RuleIssue[] = []
  if (below.issue) issues.push(below.issue)
  if (above.issue) issues.push(above.issue)
  if (
    below.midi !== null &&
    above.midi !== null &&
    below.midi > above.midi &&
    rule.below.threshold &&
    rule.above.threshold
  ) {
    const lower = formatSpelling(rule.below.threshold, naming)
    const upper = formatSpelling(rule.above.threshold, naming)
    issues.push({
      field: 'range',
      message:
        msg('Show below {0} is higher than Show above {1}, so every note would be labeled. ', lower, upper) +
        msg('Choose a "below" pitch of {0} or lower, or an "above" pitch of {1} or higher.', upper, lower),
    })
  }
  return { ok: issues.length === 0, issues }
}

function activeThreshold(condition: LabelCondition, naming: StepNaming): Spelling | null {
  return condition.enabled && condition.threshold !== null && thresholdProblem(condition.threshold, naming) === null
    ? condition.threshold
    : null
}

/**
 * Plain-language summary of a clef rule for the settings screen, e.g.
 * "Treble clef: label notes below C4 or above C5. Notes from C4 through C5 stay unlabeled."
 */
export function describeRule(rule: ClefLabelRule, clefKey: ClefKey, naming: StepNaming): string {
  const clef = msg('{0} clef', clefShortName(clefKey, naming))
  const validation = validateRule(rule, naming)
  if (validation.issues.some((i) => i.field === 'range')) {
    return msg('{0}: the two conditions overlap, so every note would be labeled.', clef)
  }
  const below = activeThreshold(rule.below, naming)
  const above = activeThreshold(rule.above, naming)
  const pending = validation.issues.map((i) => msg(CONDITION_TITLE[i.field as 'below' | 'above']))
  const needs = pending.length > 0 ? msg(' {0} still needs a valid pitch.', pending.join(` ${msg('and')} `)) : ''

  if (below && above) {
    return msg(
      '{0}: label notes below {1} or above {2}. Notes from {3} through {4} stay unlabeled.',
      clef,
      formatSpelling(below, naming),
      formatSpelling(above, naming),
      formatSpelling(below, naming),
      formatSpelling(above, naming),
    )
  }
  if (below) {
    return msg(
      '{0}: label notes below {1}. Notes from {2} upward stay unlabeled.{3}',
      clef,
      formatSpelling(below, naming),
      formatSpelling(below, naming),
      needs,
    )
  }
  if (above) {
    return msg(
      '{0}: label notes above {1}. Notes up to {2} stay unlabeled.{3}',
      clef,
      formatSpelling(above, naming),
      formatSpelling(above, naming),
      needs,
    )
  }
  return pending.length > 0
    ? msg('{0}: no notes are labeled yet.{1}', clef, needs)
    : msg('{0}: no notes are labeled (both conditions are off).', clef)
}

/** One pitch of the live sample shown beside a rule. */
export interface RuleSamplePitch {
  readonly midi: number
  readonly spelling: Spelling
  /** Name with octave, e.g. "C♯5" or "do♯5". */
  readonly text: string
  /** Whether the rule would put a persistent label on this pitch. */
  readonly labeled: boolean
  /** True for the entered threshold pitches, so the UI can emphasize the boundaries. */
  readonly isThreshold: boolean
}

const SAMPLE_STEPS_EACH_SIDE = 9

/**
 * Live sample for "which notes will be labeled before applying": every natural pitch within
 * about two and a half octaves around the clef's staff, plus each valid enabled threshold and
 * its semitone neighbors (so strictness and black keys show, e.g. C5 unlabeled, C♯5 labeled).
 * Sorted low to high; one entry per piano key.
 */
export function sampleRule(rule: ClefLabelRule, clefKey: ClefKey, naming: StepNaming): readonly RuleSamplePitch[] {
  const byMidi = new Map<number, { spelling: Spelling; isThreshold: boolean }>()
  const center = clefMiddleLineIndex(clefKey) ?? diatonicIndex({ step: 'C', octave: 4 })
  for (let index = center - SAMPLE_STEPS_EACH_SIDE; index <= center + SAMPLE_STEPS_EACH_SIDE; index++) {
    const { step, octave } = stepFromDiatonicIndex(index)
    const spelling: Spelling = { step, alter: 0, octave }
    const midi = spellingToMidi(spelling)
    if (midi >= MIDI_LOW && midi <= MIDI_HIGH) byMidi.set(midi, { spelling, isThreshold: false })
  }
  for (const threshold of [activeThreshold(rule.below, naming), activeThreshold(rule.above, naming)]) {
    if (!threshold) continue
    const midi = spellingToMidi(threshold)
    const prefer = threshold.alter < 0 ? 'flat' : 'sharp'
    for (const neighbor of [midi - 1, midi + 1]) {
      if (neighbor >= MIDI_LOW && neighbor <= MIDI_HIGH && !byMidi.has(neighbor)) {
        byMidi.set(neighbor, { spelling: spellMidi(neighbor, prefer), isThreshold: false })
      }
    }
    byMidi.set(midi, { spelling: threshold, isThreshold: true })
  }
  return [...byMidi.entries()]
    .sort(([a], [b]) => a - b)
    .map(([midi, { spelling, isThreshold }]) => ({
      midi,
      spelling,
      text: formatSpelling(spelling, naming),
      labeled: ruleLabelsMidi(rule, midi),
      isThreshold,
    }))
}
