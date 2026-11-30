import { msg } from '../../i18n/messages'
/**
 * The teacher's corrections after a scored attempt or a Wait run: one red-pen mark per onset group that went
 * wrong, came too soon or too late (or, in rhythm mode, was missed), was spread out or re-attacked a tie, built from the record's
 * per-group outcomes (pure). From memory, a group a peek showed and nothing else went wrong at is "Peeked".
 */
import type { Timeline } from '../../core/engine'
import { passageBounds, type PassageBounds } from '../../core/model/passage'
import type { AttemptRecord, GroupOutcome } from '../../core/model/practice'
import type { ScoreModel } from '../../core/model/score'
import type { NamingSettings } from '../../core/model/settings'
import { ge, lt } from '../../core/music/rational'
import { NATURAL, labelFor, labelForMidi } from '../../core/naming'
import type { CorrectionMark } from '../../render/strip/StripView'
import { LATE_MARK_MS, pauseThresholdMs } from './pauses'

export type { CorrectionMark }
export { LATE_MARK_MS }

/** A chord whose first and last attacks are at least this far apart is marked "Together" (ms). */
export const SPREAD_MARK_MS = 90

/**
 * The parts of a pass `correctionMarks` reads (a scored attempt or a Wait run). From memory
 * (`context.memory`), the groups a peek showed (`assistance.hintGroups`, a run's `peeked`) get a mark.
 */
export type CorrectedPass = Pick<AttemptRecord, 'groups' | 'context' | 'rhythm'> & {
  readonly assistance?: { readonly hintGroups: readonly number[] }
  readonly peeked?: readonly number[]
}

/** Groups a peek showed in a pass from memory; empty for any other pass. */
export function peekedGroups(record: CorrectedPass): ReadonlySet<number> {
  if (!record.context?.memory) return new Set()
  return new Set(record.peeked ?? record.assistance?.hintGroups ?? [])
}

/** The parts of the score `correctionMarks` reads (`ScoreModel` satisfies it). */
export type CorrectionScore = Pick<ScoreModel, 'notes' | 'occurrences' | 'totalDuration'>

type Group = Timeline['groups'][number]

/**
 * One mark per group with a problem, in group order. A group with several gets the first of:
 * a wrong accidental ("F♯, not F"), a wrong octave ("Wrong octave ↑"), another wrong key ("Wrong
 * note(s)"), a re-attacked tie ("Tied, hold it"), a spread chord ("Together"), too soon, too
 * late. In a strict (rhythm mode) record a group the music passed is "Too late" when every
 * required pitch was pressed late (`latePitches`), otherwise "Missed" (after the wrong classes),
 * and a completed group is "Too late" when more than the record's tolerance after its scheduled
 * time. A mark's notes are the group's performed-note indices (the strip's note ids) whose onset
 * lies inside the attempt's passage: a ring never goes around notes outside it (a tie head before
 * the loop start), and a mark with none left is dropped.
 * `score` spells the target as the score does, with the `naming` settings. Records without
 * per-group outcomes (older ones) give none; outcomes without the newer optional fields give
 * only the older classes.
 */
export function correctionMarks(
  record: CorrectedPass,
  timeline: Timeline,
  score: CorrectionScore,
  naming: NamingSettings,
): CorrectionMark[] {
  return [...correctionMarksByGroup(record, timeline, score, naming).values()]
}

/** `correctionMarks` keyed by engine group index (in group order), for the expanded result card (U99). */
export function correctionMarksByGroup(
  record: CorrectedPass,
  timeline: Timeline,
  score: CorrectionScore,
  naming: NamingSettings,
): Map<number, CorrectionMark> {
  const bounds = attemptBounds(record, score)
  const marks = new Map<number, CorrectionMark>()
  const peeked = peekedGroups(record)
  for (const g of record.groups ?? []) {
    const group = timeline.groups[g.group]
    if (!group) continue
    const notes = group.notes.filter((n) => {
      const note = score.notes[n]
      return note !== undefined && (!bounds || (ge(note.onset, bounds.start) && lt(note.onset, bounds.end)))
    })
    if (notes.length === 0) continue
    // A mistake at the place keeps its own mark; a peek alone is "Peeked".
    const mark =
      classify(g, group, timeline, score, naming, record.rhythm?.toleranceMs) ??
      (peeked.has(g.group) ? { kind: 'peek' as const, text: msg('Peeked') } : null)
    if (mark) marks.set(g.group, { notes, ...mark })
  }
  return marks
}

/** The attempt's passage bounds; null (no filter) when the record's passage does not fit the score. */
function attemptBounds(record: CorrectedPass, score: CorrectionScore): PassageBounds | null {
  const passage = record.context?.passage
  if (!passage) return null
  try {
    return passageBounds(score, passage)
  } catch {
    return null
  }
}

/**
 * Every applicable correction class at one onset group, in priority order: wrong key (at most
 * one of accidental, octave, or plain wrong), re-attacked tie, spread chord, then timing
 * (strict: missed/late, early, offset late; gated: early, pause late when no plain wrong key).
 * `classify` returns the first element so the score keeps one red-pen mark per place.
 */
export function classifyCorrections(
  g: GroupOutcome,
  group: Group,
  timeline: Timeline,
  score: Pick<ScoreModel, 'notes'>,
  naming: NamingSettings,
  strictToleranceMs: number | undefined,
): Omit<CorrectionMark, 'notes'>[] {
  const out: Omit<CorrectionMark, 'notes'>[] = []
  const wrongPitches = g.wrongPitches ?? []
  let wrongMark: Omit<CorrectionMark, 'notes'> | null = null
  for (const p of wrongPitches) {
    const text = accidentalSlip(p, group, score, naming)
    if (text) {
      wrongMark = { kind: 'accidental', text }
      break
    }
  }
  if (!wrongMark) {
    for (const p of wrongPitches) {
      const text = octaveSlip(p, group)
      if (text) {
        wrongMark = { kind: 'octave', text }
        break
      }
    }
  }
  if (!wrongMark) {
    // `wrongAttacks` includes the too-early ones (right pitch, too soon) and may include tie-end
    // presses; the wrong pitches, when recorded, are the plain wrong keys.
    const wrong = g.wrongPitches
      ? g.wrongPitches.length
      : Math.max(0, g.wrongAttacks - g.earlyAttacks - (g.tieEndPresses ?? 0))
    if (wrong > 0) wrongMark = { kind: 'wrong', text: wrong > 1 ? msg('Wrong notes') : msg('Wrong note') }
  }
  if (wrongMark) out.push(wrongMark)
  if ((g.tieEndPresses ?? 0) > 0) out.push({ kind: 'tie', text: msg('Tied, hold it') })
  const isRoll = group.notes.some((n) => score.notes[n]?.arpeggio !== undefined)
  if ((g.spreadMs ?? 0) >= SPREAD_MARK_MS && group.pitches.length >= 2 && !isRoll) {
    out.push({ kind: 'spread', text: msg('Together') })
  }
  if (strictToleranceMs !== undefined) {
    // Rhythm mode: the music never waited, so lateness is the offset from the scheduled time.
    if (g.missed === true) {
      const latePitches = g.latePitches
      if (
        latePitches !== undefined &&
        group.pitches.length > 0 &&
        group.pitches.every((p) => latePitches.includes(p))
      ) {
        out.push({ kind: 'late', text: msg('Too late') })
      } else {
        out.push({ kind: 'missed', text: msg('Missed') })
      }
    }
    if (g.earlyAttacks > 0) out.push({ kind: 'early', text: msg('Too soon') })
    if (g.missed !== true && (g.offsetMs ?? 0) > strictToleranceMs) out.push({ kind: 'late', text: msg('Too late') })
    return out
  }
  if (g.earlyAttacks > 0) out.push({ kind: 'early', text: msg('Too soon') })
  if (!wrongMark && g.lateMs >= pauseThresholdMs(timeline, group)) out.push({ kind: 'late', text: msg('Too late') })
  return out
}

function classify(
  g: GroupOutcome,
  group: Group,
  timeline: Timeline,
  score: CorrectionScore,
  naming: NamingSettings,
  strictToleranceMs: number | undefined,
): Omit<CorrectionMark, 'notes'> | null {
  return classifyCorrections(g, group, timeline, score, naming, strictToleranceMs)[0] ?? null
}

/**
 * A required pitch one semitone from the pressed key on the same letter (pressed F for F♯, F♯ /
 * G♭ for F♮ or G♮; the live accidental cue's rule, U30 revised): "F♯, not F", the target spelled
 * as the score does with its accidental always shown (♮ for a natural), the pressed key on the
 * target's letter. Null when no required pitch qualifies.
 */
function accidentalSlip(
  pitch: number,
  group: Group,
  score: Pick<ScoreModel, 'notes'>,
  naming: NamingSettings,
): string | null {
  const shown = { ...naming, alwaysShowEffectiveAccidentals: true }
  const pressed = [labelForMidi(pitch, shown, 'sharp'), labelForMidi(pitch, shown, 'flat')]
  for (let k = 0; k < group.pitches.length; k++) {
    if (Math.abs(group.pitches[k]! - pitch) !== 1) continue
    const note = score.notes[group.notesByPitch[k]?.[0] ?? -1]
    if (!note) continue
    const target = labelFor(note, shown)
    const wrong = pressed.find((l) => l.name === target.name)
    if (!wrong) continue
    return msg('{0}{1}{2}, not {3}', target.name, target.accidental || NATURAL, target.octave ?? '', wrong.text)
  }
  return null
}

/** The nearest required pitch 12 or 24 semitones away (a tie favors the lower): "Wrong octave ↑/↓". */
function octaveSlip(pitch: number, group: Group): string | null {
  let target: number | null = null
  for (const required of group.pitches) {
    const d = Math.abs(required - pitch)
    if (d !== 12 && d !== 24) continue
    const best = target === null ? Infinity : Math.abs(target - pitch)
    if (d < best || (d === best && required < target!)) target = required
  }
  if (target === null) return null
  return msg('Wrong octave {0}', target > pitch ? '↑' : '↓')
}
