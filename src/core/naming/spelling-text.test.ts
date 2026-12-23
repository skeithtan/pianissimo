import { describe, expect, it } from 'vitest'
import type { Spelling, Step } from '../music/pitch'
import { formatSpelling } from './spelling-text'
import { LETTER_NAMING } from './testkit'

const sp = (step: Step, alter: number, octave: number): Spelling => ({ step, alter, octave })

describe('formatSpelling', () => {
  it('writes letter, glyph and octave', () => {
    expect(formatSpelling(sp('C', 0, 4), LETTER_NAMING)).toBe('C4')
    expect(formatSpelling(sp('C', 1, 5), LETTER_NAMING)).toBe('C♯5')
    expect(formatSpelling(sp('B', -1, 3), LETTER_NAMING)).toBe('B♭3')
    expect(formatSpelling(sp('F', 2, 4), LETTER_NAMING)).toBe('F𝄪4')
    expect(formatSpelling(sp('E', -2, 4), LETTER_NAMING)).toBe('E𝄫4')
  })
})
