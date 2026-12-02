import { describe, expect, it } from 'vitest'
import { buildScore } from '../../core/engine/testkit'
import { ZERO, rat } from '../../core/music/rational'
import { countInPlan } from './countIn'

const note = [{ at: 0, midi: 60 }]

describe('countInPlan', () => {
  it('counts one bar of the meter at the start position, at the tempo divided by the speed', () => {
    // `span`: the whole notes the music moves meanwhile, the cursor's run-up.
    const m = buildScore({ notes: note, meter: [3, 4], tempo: { bpm: 120 } })
    expect(countInPlan(m, m.tempo, ZERO, 1)).toEqual({ beats: 3, beatMs: 500, span: 0.75 })
    expect(countInPlan(m, m.tempo, ZERO, 0.5)).toEqual({ beats: 3, beatMs: 1000, span: 0.75 })
  })

  it('counts compound meters in dotted beats (numerator above 4 and divisible by 3)', () => {
    const six = buildScore({ notes: note, meter: [6, 8], tempo: { bpm: 120 } })
    // A dotted quarter at quarter = 120 lasts 0.75 s.
    expect(countInPlan(six, six.tempo, ZERO, 1)).toEqual({ beats: 2, beatMs: 750, span: 0.75 })
    const twelve = buildScore({ notes: note, meter: [12, 8], tempo: { bpm: 120 } })
    expect(countInPlan(twelve, twelve.tempo, ZERO, 1)).toEqual({ beats: 4, beatMs: 750, span: 1.5 })
    // 3/8 is not compound here: three eighth beats.
    const three = buildScore({ notes: note, meter: [3, 8], tempo: { bpm: 60 } })
    expect(countInPlan(three, three.tempo, ZERO, 1)).toEqual({ beats: 3, beatMs: 500, span: 0.375 })
  })

  it('counts four quarter beats without a meter', () => {
    const m = buildScore({ notes: note, tempo: { bpm: 60 } })
    const bare = { ...m, meters: [] }
    expect(countInPlan(bare, m.tempo, ZERO, 1)).toEqual({ beats: 4, beatMs: 1000, span: 1 })
  })

  it('trims a long bar of beats to the beats that fit in four seconds', () => {
    const m = buildScore({ notes: note, meter: [5, 4], tempo: { bpm: 60 } })
    expect(countInPlan(m, m.tempo, ZERO, 1)).toEqual({ beats: 4, beatMs: 1000, span: 1 })
  })

  it('counts a beat slower than a second in subdivisions: four at most, within three seconds', () => {
    const simple = buildScore({ notes: note, meter: [4, 4], tempo: { bpm: 60 } })
    // 1.25 s beats: four eighths, the last two beats.
    expect(countInPlan(simple, simple.tempo, ZERO, 0.8)).toEqual({ beats: 4, beatMs: 625, span: 0.5 })
    // 2 s beats: eighths of a second each, three of them fit.
    expect(countInPlan(simple, simple.tempo, ZERO, 0.5)).toEqual({ beats: 3, beatMs: 1000, span: 0.375 })
    // 20 s beats: halved down to 625 ms clicks.
    expect(countInPlan(simple, simple.tempo, ZERO, 0.05)).toEqual({ beats: 4, beatMs: 625, span: 0.03125 })
    const compound = buildScore({ notes: note, meter: [6, 8], tempo: { bpm: 60 } })
    // A 1.5 s dotted beat: eighths.
    expect(countInPlan(compound, compound.tempo, ZERO, 1)).toEqual({ beats: 4, beatMs: 500, span: 0.5 })
  })

  it('uses the tempo in effect at the start position', () => {
    const m = buildScore({
      notes: [
        { at: 0, midi: 60 },
        { at: 4, midi: 62 },
      ],
      bars: 2,
      tempo: [
        { start: ZERO, quarterBpm: 60, beatUnit: rat(1, 4), beatBpm: 60, source: 'sound' },
        { start: rat(1, 1), quarterBpm: 120, beatUnit: rat(1, 4), beatBpm: 120, source: 'sound' },
      ],
    })
    expect(countInPlan(m, m.tempo, rat(1, 1), 1)).toEqual({ beats: 4, beatMs: 500, span: 1 })
  })
})
