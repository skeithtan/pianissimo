import { describe, expect, it } from 'vitest'
import { BASS_PRESET, DISABLED_RULE, TREBLE_PRESET } from '../model/settings'
import { bandNotes, bandOf, moveBandEnd } from './band'
import { ruleLabelsMidi } from './eligibility'
import { formatSpelling } from './spelling-text'
import { LETTER_NAMING } from './testkit'

const names = (clef: string) => bandNotes(clef).map((n) => formatSpelling(n, LETTER_NAMING))
const treble = bandNotes('G2')
const covered = (rule: typeof TREBLE_PRESET, notes: typeof treble) => {
  const { low, high } = bandOf(rule, notes)
  return [notes[low]!, notes[high]!].map((n) => formatSpelling(n, LETTER_NAMING))
}

describe('the band over the notes a rule leaves plain (U201)', () => {
  it('covers one octave in each clef by default, on a wide and a narrow staff', () => {
    expect([names('G2')[0], names('G2').at(-1)]).toEqual(['G3', 'C6'])
    expect([names('F4')[0], names('F4').at(-1)]).toEqual(['C2', 'F4'])
    for (const room of [18, 16, 5]) {
      expect(covered(TREBLE_PRESET, bandNotes('G2', room))).toEqual(['C4', 'C5'])
      expect(covered(BASS_PRESET, bandNotes('F4', room))).toEqual(['C3', 'C4'])
    }
  })

  it('moves one end, which never crosses the other', () => {
    const lower = moveBandEnd(TREBLE_PRESET, treble, 'low', 1)
    expect(lower).toEqual({ ...TREBLE_PRESET, below: { enabled: true, threshold: { step: 'A', alter: 0, octave: 3 } } })
    expect(covered(moveBandEnd(TREBLE_PRESET, treble, 'low', 17), treble)).toEqual(['C5', 'C5'])
    expect(covered(moveBandEnd(TREBLE_PRESET, treble, 'high', 0), treble)).toEqual(['C4', 'C4'])
  })

  it('names nothing beyond an end at the edge of the row', () => {
    const open = moveBandEnd(TREBLE_PRESET, treble, 'low', 0)
    expect(open.below.enabled).toBe(false)
    expect(ruleLabelsMidi(open, 21)).toBe(false)
    expect(ruleLabelsMidi(open, 73)).toBe(true)
    expect(bandOf(DISABLED_RULE, treble)).toEqual({ low: 0, high: 17 })
  })

  it('keeps a stored pitch between notes or beyond the row until its end moves', () => {
    const rule = {
      below: { enabled: true, threshold: { step: 'B', alter: -1, octave: 3 } as const },
      above: { enabled: true, threshold: { step: 'E', alter: 0, octave: 6 } as const },
    }
    expect(covered(rule, treble)).toEqual(['B3', 'C6'])
    expect(moveBandEnd(rule, treble, 'high', 17)).toBe(rule)
    expect(moveBandEnd(rule, treble, 'high', 15).below).toBe(rule.below)
  })

  it('straightens reversed thresholds from an old backup on the first move', () => {
    const reversed = { below: TREBLE_PRESET.above, above: TREBLE_PRESET.below }
    const moved = moveBandEnd(reversed, treble, 'low', 3)
    expect(covered(moved, treble)).toEqual(['C4', 'C4'])
  })
})
