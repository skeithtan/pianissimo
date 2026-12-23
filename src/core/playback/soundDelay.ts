/**
 * The sound delay (DECISIONS P45): the learner taps any key along with a steady click, and what
 * stays between the clicks and the taps is the delay of this device's sound, the piano's input and
 * the learner's own habit together. Keep time then expects every press that much later.
 *
 * Sound is only ever late, so a tap is read against the click before it for most of the beat: up to
 * `EARLY_MS` before a click it belongs to the coming one.
 */
import { MAX_SOUND_DELAY_MS, MIN_SOUND_DELAY_MS } from '../model/settings'

export const DELAY_CLICKS = 16
export const DELAY_BEAT_MS = 750
/** The learner finds the beat on the first bar; its taps do not count. */
const LEAD_IN_CLICKS = 4
const EARLY_MS = 200
/** Half of the counted clicks and a few more. */
const MIN_TAPS = 8
/** Half the taps lie within this of the middle one when the learner keeps a steady beat. */
const MAX_SPREAD_MS = 30

export type SoundDelayResult =
  | { readonly kind: 'measured'; readonly delayMs: number }
  /** Too few clicks had a tap. */
  | { readonly kind: 'few' }
  /** The taps did not keep one distance to the clicks, or one no sound output explains. */
  | { readonly kind: 'uneven' }

/** When each click sounds, with the first at `start` (ms). */
export function delayClicks(start: number): number[] {
  return Array.from({ length: DELAY_CLICKS }, (_, i) => start + i * DELAY_BEAT_MS)
}

/** When the last click's taps are in. */
export function delayEnd(start: number): number {
  return start + DELAY_CLICKS * DELAY_BEAT_MS - EARLY_MS
}

/** `taps`: key presses in order, on the clicks' clock. A chord or a second press on a beat counts once. */
export function measureSoundDelay(start: number, taps: readonly number[]): SoundDelayResult {
  const byClick = new Map<number, number>()
  for (const tap of taps) {
    const click = Math.floor((tap - start + EARLY_MS) / DELAY_BEAT_MS)
    if (click < LEAD_IN_CLICKS || click >= DELAY_CLICKS || byClick.has(click)) continue
    byClick.set(click, tap - start - click * DELAY_BEAT_MS)
  }
  const late = [...byClick.values()]
  if (late.length < MIN_TAPS) return { kind: 'few' }
  const delay = middle(late)
  const spread = middle(late.map((ms) => Math.abs(ms - delay)))
  if (spread > MAX_SPREAD_MS || delay < MIN_SOUND_DELAY_MS || delay > MAX_SOUND_DELAY_MS) return { kind: 'uneven' }
  return { kind: 'measured', delayMs: Math.round(delay) }
}

function middle(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b)
  const half = sorted.length >> 1
  return sorted.length % 2 === 1 ? sorted[half]! : (sorted[half - 1]! + sorted[half]!) / 2
}
