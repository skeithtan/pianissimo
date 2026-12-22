/**
 * Conventional realization of the ornaments the importer resolved (DECISIONS M6). Listen plays
 * it; practice takes from it only how much later than written the main note may sound.
 *
 * Every stroke has a written position, so it follows the tempo map and the practice speed.
 */
import { type Rational, ZERO, add, gt, lt, min, mul, rat, sub, toNumber } from '../music/rational'
import { hasTempo, secondsBetween, type TempoMapData } from '../music/tempo'
import type { GraceOrnament, Ornament, ScoreModel, SignOrnament } from './score'

/** Stroke lengths in seconds at 1×. */
const GRACE_SEC = 0.07
const MORDENT_SEC = 0.09
const TURN_SEC = 0.11
const TRILL_SEC = 0.125
/** Positions are rounded to this fraction of a whole note, so they stay small exact fractions. */
const GRID = 960
const HALF = rat(1, 2)
const QUARTER = rat(1, 4)

export interface OrnamentStroke {
  readonly at: Rational
  readonly end: Rational
  readonly pitches: readonly number[]
  /** Performed notes it sounds: the grace notes, or the main note for a sign. */
  readonly notes: readonly number[]
}

export interface GraceRealization {
  readonly strokes: readonly OrnamentStroke[]
  /** Where the main note sounds: its written onset, or later when the grace notes take the beat. */
  readonly mainAt: Rational
}

/** `sec` seconds as whole notes at the tempo of `at`. */
function lengthOf(tempo: TempoMapData, at: Rational, sec: number): Rational {
  const quarter = hasTempo(tempo) ? secondsBetween(tempo, at, add(at, QUARTER)) : 0.5
  return rat(Math.max(1, Math.round((sec / (quarter * 4)) * GRID)), GRID)
}

/**
 * Grace notes: before the beat, or on it when they take time from the main note. They are also on
 * the beat when the passage starts too late for them (`from`).
 */
export function realizeGrace(model: ScoreModel, o: GraceOrnament, from: Rational = ZERO): GraceRealization {
  const main = model.notes[o.note]!
  const count = o.strokes.length
  const half = mul(main.soundingDuration, HALF)
  const quick = mul(lengthOf(model.tempo, main.onset, GRACE_SEC), rat(count))
  let total = o.length ?? quick
  let start = sub(main.onset, total)
  if (o.placement === 'on' || lt(start, from)) {
    if (o.placement === 'before' || !lt(total, main.soundingDuration)) total = min(quick, half)
    start = main.onset
  }
  const each = mul(total, rat(1, count))
  const strokes = o.strokes.map((notes, i) => ({
    at: add(start, mul(each, rat(i))),
    end: add(start, mul(each, rat(i + 1))),
    pitches: notes.map((n) => model.notes[n]!.midi),
    notes,
  }))
  return { strokes, mainAt: add(start, total) }
}

/** The strokes of a mordent, turn or trill, from `start` to the end of the main note. */
export function realizeSign(model: ScoreModel, o: SignOrnament, start: Rational): OrnamentStroke[] {
  const main = model.notes[o.note]!
  const end = add(main.onset, main.soundingDuration)
  const length = sub(end, start)
  if (!gt(length, ZERO)) return []
  const m = main.midi
  const upper = o.upper ?? m
  const lower = o.lower ?? m
  const at: Rational[] = []
  let pitches: number[]
  if (o.kind === 'trill') {
    const count = o.strokes ?? trillStrokes(model.tempo, start, end, o.startsUpper === true)
    pitches = Array.from({ length: count }, (_, i) => ((i % 2 === 0) === (o.startsUpper === true) ? upper : m))
    for (let i = 0; i < count; i++) at.push(add(start, mul(length, rat(i, count))))
  } else {
    const turn = o.kind === 'turn' || o.kind === 'inverted-turn'
    if (turn) {
      pitches = o.kind === 'turn' ? [upper, m, lower, m] : [lower, m, upper, m]
    } else {
      const other = o.kind === 'mordent' ? lower : upper
      pitches = o.long ? [m, other, m, other, m] : [m, other, m]
    }
    const first = o.delayed ? add(start, mul(length, HALF)) : start
    if (o.delayed) {
      at.push(start)
    }
    const fit = mul(sub(end, first), rat(1, pitches.length + 1))
    const stroke = min(lengthOf(model.tempo, main.onset, turn ? TURN_SEC : MORDENT_SEC), fit)
    pitches.forEach((_, i) => at.push(add(first, mul(stroke, rat(i)))))
    if (o.delayed) pitches = [m, ...pitches]
  }
  return pitches.map((p, i) => ({ at: at[i]!, end: at[i + 1] ?? end, pitches: [p], notes: [o.note] }))
}

/** About eight strokes a second, always ending on the main note. */
function trillStrokes(tempo: TempoMapData, start: Rational, end: Rational, startsUpper: boolean): number {
  const seconds = hasTempo(tempo) ? secondsBetween(tempo, start, end) : toNumber(sub(end, start)) * 2
  const least = startsUpper ? 2 : 3
  const count = Math.max(least, Math.round(seconds / TRILL_SEC))
  return count % 2 === least % 2 ? count : count - 1
}

/**
 * How long after its written onset the main note may properly sound, in seconds at 1×: grace notes
 * may be played on the beat, and a turn or trill may start on its neighbor.
 */
export function ornamentLeadSec(model: ScoreModel, o: Ornament): number {
  if (!hasTempo(model.tempo)) return 0
  const main = model.notes[o.note]!
  if (o.kind === 'grace') {
    const { mainAt } = realizeGrace(model, o, main.onset)
    return secondsBetween(model.tempo, main.onset, mainAt)
  }
  if (o.kind === 'mordent' || o.kind === 'inverted-mordent' || o.delayed) return 0
  const half = mul(main.soundingDuration, HALF)
  return Math.min(
    o.kind === 'trill' ? TRILL_SEC : TURN_SEC,
    secondsBetween(model.tempo, main.onset, add(main.onset, half)),
  )
}

/** Position where the ornament's last strokes end (the main note's written length, ties included). */
export function ornamentEnd(model: ScoreModel, o: Ornament): Rational {
  const main = model.notes[o.note]!
  return add(main.onset, main.soundingDuration)
}

/** Ornaments by the performed index of their main note, grace notes first. */
export function ornamentsByNote(model: ScoreModel): ReadonlyMap<number, readonly Ornament[]> {
  const out = new Map<number, Ornament[]>()
  for (const o of model.ornaments ?? []) {
    const list = out.get(o.note)
    if (list) list.push(o)
    else out.set(o.note, [o])
  }
  for (const list of out.values()) list.sort((a, b) => Number(b.kind === 'grace') - Number(a.kind === 'grace'))
  return out
}
