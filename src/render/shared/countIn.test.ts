import { describe, expect, it } from 'vitest'
import { CursorPath } from '../strip/cursorPath'
import type { OccurrenceGeometry } from '../types'
import { loopEdgeX } from '../strip/snap'
import { RUN_UP_ENTER_MS, enterRunUp, firstBarX, runUp, runUpX } from './countIn'

/** Bar 0: half notes from x 120 (280 px per whole note); bar 1: quarters from x 460. */
const path = new CursorPath([
  {
    start: 0,
    duration: 1,
    x1: 400,
    anchors: [
      [0, 120],
      [0.5, 260],
      [1, 400],
    ],
  },
  {
    start: 1,
    duration: 1,
    x1: 700,
    anchors: [
      [0, 460],
      [0.5, 580],
      [1, 700],
    ],
  },
])

describe('the count-in run-up', () => {
  it('runs along the line, then before its first note at the pace there, down to the left edge', () => {
    expect(runUpX(path, 1, 0.5, -Infinity)).toBe(path.smoothAt(0.5))
    expect(runUpX(path, 1, 0, -Infinity)).toBe(460)
    // Half a whole note before the first note at 280 px per whole note.
    expect(runUpX(path, 0, 0.5, -Infinity)).toBeCloseTo(-20, 9)
    expect(runUpX(path, 0, 0.5, 100)).toBe(100)
  })

  it('waits at the left edge until it has to move, and is on the start at the downbeat', () => {
    const shown = { start: 0, span: 1, beats: 4, remaining: 4 }
    // 280 px of run-up are needed, 120 px are there: it waits until the last 120 / 280.
    expect(runUp(path, { ...shown, progress: 0.5 }, 0)).toBe(0)
    expect(runUp(path, { ...shown, progress: 1 }, 0)).toBe(120)
  })

  it('lights the first bar from the start to its barline, or to a loop end inside it', () => {
    const occs = [
      {
        start: 0,
        duration: 1,
        x0: 100,
        x1: 400,
        anchors: [
          [0, 120],
          [0.5, 260],
          [1, 400],
        ],
      },
      {
        start: 1,
        duration: 1,
        x0: 400,
        x1: 700,
        anchors: [
          [0, 460],
          [0.5, 580],
          [1, 700],
        ],
      },
    ] as unknown as OccurrenceGeometry[]
    expect(firstBarX(occs, 1, null)).toEqual({ x0: 400, x1: 700 })
    expect(firstBarX(occs, 1, 1.5)).toEqual({ x0: 400, x1: loopEdgeX(occs, 1.5) })
    expect(firstBarX(occs, 0.5, 2).x1).toBe(400)
  })

  it('eases from where the cursor was onto the run-up, then follows it exactly', () => {
    expect(enterRunUp(400, 100, 0)).toBe(400)
    expect(enterRunUp(400, 100, RUN_UP_ENTER_MS / 2)).toBeLessThan(250)
    expect(enterRunUp(400, 100, RUN_UP_ENTER_MS)).toBe(100)
    expect(enterRunUp(NaN, 100, 0)).toBe(100)
  })
})
