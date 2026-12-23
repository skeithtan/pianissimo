import { describe, expect, it } from 'vitest'
import { DELAY_CLICKS, delayClicks, measureSoundDelay } from './soundDelay'

const START = 5000
/** Tap every click this much late, with a small wobble around it. */
const tapped = (late: number, wobble: readonly number[] = [0, 12, -9, 5, -14]) =>
  delayClicks(START).map((click, i) => click + late + wobble[i % wobble.length]!)

describe('measureSoundDelay', () => {
  it('finds a steady delay, from a wired speaker to Bluetooth, and an early habit', () => {
    for (const late of [-40, 0, 35, 180, 350]) {
      const result = measureSoundDelay(START, tapped(late))
      expect(result.kind).toBe('measured')
      expect(Math.abs((result as { delayMs: number }).delayMs - late)).toBeLessThanOrEqual(5)
    }
  })

  it('ignores the bar that finds the beat, a few slips and the other keys of a chord', () => {
    const taps = tapped(60, [0]).map((t, i) => (i < 4 ? t + 150 : i === 7 || i === 11 ? t + 140 : t))
    const chords = taps.flatMap((t) => [t, t + 15])
    expect(measureSoundDelay(START, chords)).toEqual({ kind: 'measured', delayMs: 60 })
  })

  it('asks again after too few or uneven taps', () => {
    expect(measureSoundDelay(START, [])).toEqual({ kind: 'few' })
    expect(measureSoundDelay(START, tapped(20).slice(0, 11))).toEqual({ kind: 'few' })
    expect(measureSoundDelay(START, tapped(100, [0, 90, -80, 150, -120]))).toEqual({ kind: 'uneven' })
    expect(tapped(0)).toHaveLength(DELAY_CLICKS)
  })
})
