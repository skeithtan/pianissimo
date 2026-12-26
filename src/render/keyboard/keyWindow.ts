import { countWhiteKeys, isBlackKey } from './layout'
import { PIANO } from './metrics'
import type { GuideKey } from './types'

/** Three octaves: what a phone shows of the piano at first (DECISIONS U228), in white keys. */
export const NEAR_WHITES = 21
/** The window widens an octave at a time. */
const WIDEN_STEP = 7
export const PIANO_WHITES = countWhiteKeys(PIANO)
/** Key groups looked back on: a jump back within them widens the window instead of moving it again. */
const RECENT = 4

/** Inclusive white-key indices, 0 for A0. */
interface Span {
  readonly first: number
  readonly last: number
}

/** The part of the piano in view. */
export interface KeyWindow {
  /** Its first white key's index, and how many it shows. */
  readonly start: number
  readonly count: number
  /** The last groups' keys, latest last, and how many groups ago the window moved. */
  readonly recent: readonly Span[]
  readonly sinceMove: number
}

const MIDDLE_C_INDEX = countWhiteKeys({ low: PIANO.low, high: 60 }) - 1

const FIRST_WINDOW: KeyWindow = {
  start: MIDDLE_C_INDEX - Math.floor(NEAR_WHITES / 2),
  count: NEAR_WHITES,
  recent: [],
  sinceMove: RECENT,
}

/** White keys a key needs in view: itself, or both neighbors of a black key. */
function spanOf(midi: number): Span {
  const at = Math.min(PIANO.high, Math.max(PIANO.low, midi))
  const first = countWhiteKeys({ low: PIANO.low, high: at }) - 1
  return { first, last: isBlackKey(at) ? first + 1 : first }
}

const join = (spans: readonly Span[]): Span => ({
  first: Math.min(...spans.map((s) => s.first)),
  last: Math.max(...spans.map((s) => s.last)),
})
const size = (s: Span): number => s.last - s.first + 1

/**
 * The window after `keys` changed. Every key to play is in it; while none is, what the app sounds. It
 * stays where it is as long as they fit, then centers on them, with the groups just before if those fit
 * too. A chord wider than it, or a hand
 * that jumps to and fro, widens it, and it stays that wide, so keys rarely change size.
 */
export function followKeys(previous: KeyWindow | null, keys: readonly GuideKey[]): KeyWindow {
  const window = previous ?? FIRST_WINDOW
  const toPlay = keys.filter((k) => k.state === 'target' || k.state === 'accepted')
  const shown = toPlay.length > 0 ? toPlay : keys.filter((k) => k.state === 'sounding')
  if (shown.length === 0) return window
  const now = join(shown.map((k) => spanOf(k.midi)))
  const before = window.recent.at(-1)
  if (before && before.first === now.first && before.last === now.last) return window
  const recent = [...window.recent, now].slice(-RECENT)
  const sinceMove = window.sinceMove + 1
  const { start, count } = window
  if (now.first >= start && now.last < start + count) return { start, count, recent, sinceMove }

  const lately = join(recent)
  const target = size(lately) <= count || (previous && sinceMove < RECENT) ? lately : now
  const wide = Math.min(PIANO_WHITES, Math.max(count, Math.ceil(size(target) / WIDEN_STEP) * WIDEN_STEP))
  const centered = Math.round(target.first + (size(target) - wide) / 2)
  return {
    start: Math.min(PIANO_WHITES - wide, Math.max(0, centered)),
    count: wide,
    recent,
    sinceMove: previous ? 0 : RECENT,
  }
}
