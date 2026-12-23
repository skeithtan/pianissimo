/**
 * The notes a clef's rule leaves without a name, as a band over a row of natural notes (DECISIONS
 * U201). The band's ends are the rule's two thresholds; an end at the edge of the row switches that
 * condition off, so nothing beyond it is named.
 */
import type { ClefKey } from '../model/score'
import type { ClefLabelRule } from '../model/settings'
import { diatonicIndex, spellingToMidi, type Spelling } from '../music/pitch'
import { clefMiddleLineIndex, parseClefKey, stepFromDiatonicIndex } from './clef'

export type BandEnd = 'low' | 'high'

/** The first and last covered notes, as places in the row. */
export interface Band {
  readonly low: number
  readonly high: number
}

/** The natural notes on and around a clef's staff, low to high: 18, or down to 14 where fewer have room. */
export function bandNotes(clef: ClefKey, room = 18): readonly Spelling[] {
  const middle = clefMiddleLineIndex(clef) ?? diatonicIndex({ step: 'C', octave: 4 })
  const reach = Math.min(Math.max(Math.floor(room / 2) - 1, 6), 8)
  // One more on the side of middle C, where the two staves meet.
  const first = middle - reach - (parseClefKey(clef)?.sign === 'F' ? 0 : 1)
  return Array.from({ length: 2 * reach + 2 }, (_, i) => ({ ...stepFromDiatonicIndex(first + i), alter: 0 }))
}

/** Where the rule's band lies on these notes. A threshold beyond the row, or off, is at its edge. */
export function bandOf(rule: ClefLabelRule, notes: readonly Spelling[]): Band {
  const last = notes.length - 1
  const from = rule.below.enabled && rule.below.threshold ? spellingToMidi(rule.below.threshold) : -Infinity
  const to = rule.above.enabled && rule.above.threshold ? spellingToMidi(rule.above.threshold) : Infinity
  const first = notes.findIndex((n) => spellingToMidi(n) >= from)
  const low = first === -1 ? last : first
  return { low, high: Math.max(low, notes.filter((n) => spellingToMidi(n) <= to).length - 1) }
}

/** The rule with one end of its band moved to a note; the ends can meet but never cross. */
export function moveBandEnd(
  rule: ClefLabelRule,
  notes: readonly Spelling[],
  end: BandEnd,
  place: number,
): ClefLabelRule {
  const band = bandOf(rule, notes)
  const last = notes.length - 1
  const at = end === 'low' ? Math.min(Math.max(place, 0), band.high) : Math.max(Math.min(place, last), band.low)
  // An end that stays where it is keeps its pitch, which may lie between two notes or beyond the row.
  if (at === band[end]) return rule
  const condition = { enabled: at !== (end === 'low' ? 0 : last), threshold: notes[at]! }
  return end === 'low' ? { ...rule, below: condition } : { ...rule, above: condition }
}
