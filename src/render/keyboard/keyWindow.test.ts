import { describe, expect, it } from 'vitest'
import { followKeys, NEAR_WHITES, PIANO_WHITES, type KeyWindow } from './keyWindow'
import { countWhiteKeys, isBlackKey } from './layout'
import type { GuideKey, GuideKeyState } from './types'

const keys = (midi: readonly number[], state: GuideKeyState = 'target'): GuideKey[] =>
  midi.map((m) => ({ midi: m, state, hand: 'R', label: '', held: false }))
const white = (midi: number) => countWhiteKeys({ low: 21, high: midi }) - 1
/** The key is wholly in view (a black one with both of its neighbors). */
const shows = (w: KeyWindow, midi: number) =>
  white(midi) >= w.start && white(midi) + (isBlackKey(midi) ? 1 : 0) < w.start + w.count
const after = (...groups: (readonly number[])[]) =>
  groups.reduce<KeyWindow | null>((w, group) => followKeys(w, keys(group)), null)!

describe('followKeys (U228)', () => {
  it('starts around middle C and stays while the keys to play fit', () => {
    const first = followKeys(null, [])
    expect(first.count).toBe(NEAR_WHITES)
    expect(shows(first, 60)).toBe(true)
    expect(after([60], [64, 67], [55]).start).toBe(first.start)
  })

  it('moves only when a key to play is outside, and centers on what is to play', () => {
    const moved = after([36], [78, 82])
    expect(moved.count).toBe(NEAR_WHITES)
    expect(shows(moved, 78) && shows(moved, 82)).toBe(true)
    const middle = (white(78) + white(82) + 2) / 2
    expect(Math.abs(moved.start + moved.count / 2 - middle)).toBeLessThanOrEqual(1)
  })

  it('keeps the keys just played in view too when they fit', () => {
    const moved = after([60], [90])
    expect(shows(moved, 60) && shows(moved, 90)).toBe(true)
    expect(moved.count).toBe(NEAR_WHITES)
  })

  it('never hides a key to play, whatever the chord', () => {
    for (let low = 21; low <= 108; low++) {
      for (let high = low; high <= 108; high += 5) {
        const w = after([60], [low, high])
        expect(shows(w, low) && shows(w, high)).toBe(true)
        expect(w.start).toBeGreaterThanOrEqual(0)
        expect(w.start + w.count).toBeLessThanOrEqual(PIANO_WHITES)
      }
    }
  })

  it('widens for a hand that jumps to and fro, then stands still', () => {
    const low = [36]
    const high = [84]
    const wide = after([60], low, high, low)
    expect(shows(wide, 36) && shows(wide, 84)).toBe(true)
    expect(after([60], low, high, low, high, low, high)).toMatchObject({ start: wide.start, count: wide.count })
  })

  it('follows what the app sounds only while nothing is to play; held and wrong keys never move it', () => {
    const w = after([60])
    expect(followKeys(w, [...keys([60]), ...keys([28], 'sounding')])).toMatchObject({ start: w.start, count: w.count })
    expect(shows(followKeys(w, keys([28], 'sounding')), 28)).toBe(true)
    expect(followKeys(w, [...keys([21], 'wrong'), ...keys([108], 'held')])).toBe(w)
  })
})
