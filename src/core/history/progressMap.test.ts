import { describe, expect, it } from 'vitest'
import { measureContextKey } from '../model/practice'
import type { MeasureOccurrence } from '../model/score'
import { progressMap } from './progressMap'
import { comparisonContext } from './testkit'
import { toMeasureContext } from './contextKey'
import { barKey, emptyPieceHistory, type BarRecord, type MeasureContext, type PieceHistory } from './types'

/** Printed bars 1, 2 (repeated) and 3: performed 1 2 1 2 3. */
const occurrences = [0, 1, 0, 1, 2].map((sourceMeasure, index) => ({
  index,
  sourceMeasure,
  number: String(sourceMeasure + 1),
  pass: index === 2 || index === 3 ? 2 : 1,
})) as unknown as MeasureOccurrence[]

const both = toMeasureContext(comparisonContext())
const right: MeasureContext = { ...both, hands: 'right', multiplier: 0.75 }

/** `passes`: [time, wrong]. */
function history(...bars: [MeasureContext, number, [number, boolean][]][]): PieceHistory {
  const records = bars.map(([context, occ, passes]): [string, BarRecord] => {
    const key = measureContextKey(context)
    const recent = passes.map(([at, errorBearing]) => ({ at, attemptId: `a${at}`, errorBearing, assisted: false }))
    return [
      barKey(key, occ),
      { pieceId: 'p', measureContextKey: key, occ, recent, cleanStreak: 0, lastAttemptId: '', updatedAt: 0 },
    ]
  })
  return { ...emptyPieceHistory('p'), bars: Object.fromEntries(records) }
}

describe('progressMap', () => {
  it('has one entry per printed bar, empty without passes', () => {
    const map = progressMap(emptyPieceHistory('p'), both.scoreVersionId, occurrences)
    expect(map.map((b) => [b.sourceMeasure, b.occ, b.passes, b.mistakes, b.context])).toEqual([
      [0, 0, 0, 0, null],
      [1, 1, 0, 0, null],
      [2, 4, 0, 0, null],
    ])
  })

  it('judges a bar by its last three passes across repeats, hands and speeds', () => {
    const map = progressMap(
      history(
        // Bar 2: old mistakes with both hands, then three clean passes, one of them on the repeat.
        [both, 1, [[1, true], [2, true], [5, false]]], // prettier-ignore
        [right, 1, [[4, false]]],
        [both, 3, [[6, false]]],
        // Bar 3: a mistake among its last three.
        [right, 4, [[7, true], [8, false]]], // prettier-ignore
      ),
      both.scoreVersionId,
      occurrences,
    )
    expect(map[1]).toMatchObject({ passes: 3, mistakes: 0, occ: 3 })
    expect(map[2]).toMatchObject({ passes: 2, mistakes: 1, occ: 4, context: { hands: 'right', multiplier: 0.75 } })
  })

  it('practices the repeat a mistake was on, and leaves other score versions out', () => {
    const map = progressMap(
      history([both, 3, [[1, true]]], [both, 1, [[2, false]]], [{ ...both, scoreVersionId: 'older' }, 0, [[3, true]]]),
      both.scoreVersionId,
      occurrences,
    )
    expect(map[1]).toMatchObject({ passes: 2, mistakes: 1, occ: 3 })
    expect(map[0]).toMatchObject({ passes: 0, context: null })
  })
})
