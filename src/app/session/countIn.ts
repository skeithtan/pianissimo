/**
 * The Keep time count-in: a bar of beats, or at slow speeds a short run of subdivisions. The
 * session schedules it.
 */
import type { MeterEvent, ScoreModel } from '../../core/model/score'
import { type Rational, cmp, rat, toNumber } from '../../core/music/rational'
import { segmentAt, type TempoMapData } from '../../core/music/tempo'

export interface CountInPlan {
  /** Clicks in the count-in. */
  readonly beats: number
  /** Real milliseconds per click at the speed multiplier. */
  readonly beatMs: number
  /** Whole notes the music would move during the count-in at its pace (the cursor's run-up). */
  readonly span: number
}

/** Beats when the score has no meter at the start position. */
export const COUNT_IN_DEFAULT_BEATS = 4
/** A count-in of beats lasts at most this long. */
const MAX_COUNT_IN_MS = 4000
/** Clicks further apart than this drag: a slower beat is counted in subdivisions. */
const MAX_CLICK_MS = 1000
/** A count-in of subdivisions has at most this many clicks, over at most this long. */
const SLOW_CLICKS = 4
const SLOW_COUNT_IN_MS = 3000

function meterAt(meters: readonly MeterEvent[], pos: Rational): MeterEvent | undefined {
  let found: MeterEvent | undefined
  for (const m of meters) {
    if (cmp(m.at, pos) <= 0) found = m
    else break
  }
  return found
}

/**
 * Use the opening meter and practice tempo. A beat of at most a second: the bar's beats that fit
 * in four seconds. A slower beat: its subdivisions (halved again until a click is at most a
 * second), the last four at most and within three seconds, so a slow speed never means a long,
 * dragging count-in.
 */
export function countInPlan(model: ScoreModel, tempo: TempoMapData, start: Rational, multiplier: number): CountInPlan {
  const meter = meterAt(model.meters, start)
  let beats = COUNT_IN_DEFAULT_BEATS
  let beat = rat(1, 4)
  let subdivisions = 2
  if (meter && meter.beats > 0 && meter.beatType > 0) {
    const compound = meter.beats > 4 && meter.beats % 3 === 0
    subdivisions = compound ? 3 : 2
    const unit = compound ? 3 : 1
    beats = meter.beats / unit
    beat = rat(unit, meter.beatType)
  }
  const quarterBpm = segmentAt(tempo, start).quarterBpm
  // Convert the beat's length in whole notes using the tempo map's formula.
  const beatMs = (240_000 * toNumber(beat)) / (quarterBpm * multiplier)
  const span = (ms: number): number => (ms * quarterBpm * multiplier) / 240_000
  if (beatMs <= MAX_CLICK_MS) {
    const n = Math.min(beats, Math.floor(MAX_COUNT_IN_MS / beatMs))
    return { beats: n, beatMs, span: span(n * beatMs) }
  }
  let clickMs = beatMs / subdivisions
  let perBar = beats * subdivisions
  while (clickMs > MAX_CLICK_MS) {
    clickMs /= 2
    perBar *= 2
  }
  const n = Math.min(perBar, SLOW_CLICKS, Math.floor(SLOW_COUNT_IN_MS / clickMs))
  return { beats: n, beatMs: clickMs, span: span(n * clickMs) }
}
