import { describe, expect, it } from 'vitest'
import { MemoryAnchor, memoryWindow, sameWindow } from './memoryCover'

/** Plays groups at these onsets: each completion is an 'advanced' and a frame at the next onset. */
function play(anchor: MemoryAnchor, onsets: readonly number[]): number {
  let at = 0
  for (const onset of onsets) {
    anchor.advanced()
    at = anchor.follow(onset)
  }
  return at
}

describe('memoryWindow', () => {
  it('shows nothing at the anchor, then what was played behind the cursor', () => {
    expect(memoryWindow({ anchor: 2, cursor: 2, end: 8, peekTo: null })).toEqual({ shownFrom: 2, shownTo: 2 })
    expect(memoryWindow({ anchor: 2, cursor: 3.5, end: 8, peekTo: null })).toEqual({ shownFrom: 2, shownTo: 3.5 })
  })

  it('a peek shows the current group up to the next onset, and only while it lasts', () => {
    expect(memoryWindow({ anchor: 2, cursor: 3.5, end: 8, peekTo: 3.75 })).toEqual({ shownFrom: 2, shownTo: 3.75 })
    // A stale peek behind the cursor shows nothing more.
    expect(memoryWindow({ anchor: 2, cursor: 3.5, end: 8, peekTo: 3.5 })).toEqual({ shownFrom: 2, shownTo: 3.5 })
  })

  it('played from the passage’s first note, the rests and marks before it show too; else they do not', () => {
    const opening = { first: 0.125, start: 0 }
    // Ready at the first note: everything is covered.
    expect(memoryWindow({ anchor: 0.125, cursor: 0.125, end: 8, peekTo: null, opening })).toEqual({
      shownFrom: 0.125,
      shownTo: 0.125,
    })
    expect(memoryWindow({ anchor: 0.125, cursor: 0.5, end: 8, peekTo: null, opening })).toEqual({
      shownFrom: 0,
      shownTo: 0.5,
    })
    expect(memoryWindow({ anchor: 2, cursor: 2.5, end: 8, peekTo: null, opening })).toEqual({
      shownFrom: 2,
      shownTo: 2.5,
    })
  })

  it('a completed pass shows everything it played up to the passage end', () => {
    expect(memoryWindow({ anchor: 2, cursor: null, end: 8, peekTo: null })).toEqual({ shownFrom: 2, shownTo: 8 })
  })

  it('compares windows', () => {
    expect(sameWindow(null, null)).toBe(true)
    expect(sameWindow({ shownFrom: 1, shownTo: 2 }, null)).toBe(false)
    expect(sameWindow({ shownFrom: 1, shownTo: 2 }, { shownFrom: 1, shownTo: 2 })).toBe(true)
    expect(sameWindow({ shownFrom: 1, shownTo: 2 }, { shownFrom: 1, shownTo: 3 })).toBe(false)
  })
})

describe('MemoryAnchor', () => {
  it('starts at the cursor and stays while the learner plays on, paused or not', () => {
    const anchor = new MemoryAnchor()
    expect(anchor.follow(1)).toBe(1)
    expect(play(anchor, [1.25, 1.5, 2])).toBe(1)
    // Pause and Resume do not move the cursor, so nothing changes.
    expect(anchor.follow(2)).toBe(1)
    expect(play(anchor, [2.5])).toBe(1)
  })

  it('a seek moves it to the new cursor, also a seek forward or to where the cursor already is', () => {
    const anchor = new MemoryAnchor()
    anchor.follow(0)
    play(anchor, [0.25, 0.5])
    anchor.reset()
    expect(anchor.follow(4)).toBe(4)
    anchor.reset()
    expect(anchor.follow(4)).toBe(4)
    play(anchor, [4.25])
    anchor.reset()
    expect(anchor.follow(4.25)).toBe(4.25)
  })

  it('a cursor that jumps without being played there takes the anchor along', () => {
    const anchor = new MemoryAnchor()
    anchor.follow(0)
    // Forward without a completed group (a jump the session did not announce): no stretch is shown.
    expect(anchor.follow(3)).toBe(3)
  })

  it('a loop wrap and the next pass at Ready cover the loop again from its start', () => {
    const anchor = new MemoryAnchor()
    expect(anchor.follow(2)).toBe(2)
    play(anchor, [2.5, 3])
    // The last group completes: the pass is complete and its window reaches the passage end.
    anchor.advanced()
    expect(anchor.follow(4)).toBe(2)
    expect(memoryWindow({ anchor: 2, cursor: null, end: 4, peekTo: null })).toEqual({ shownFrom: 2, shownTo: 4 })
    // The next pass is prepared at the loop start: everything is covered again.
    expect(anchor.follow(2)).toBe(2)
    expect(memoryWindow({ anchor: 2, cursor: 2, end: 4, peekTo: null })).toEqual({ shownFrom: 2, shownTo: 2 })
    // A wrap within one frame of the last completion still goes backward: covered again.
    play(anchor, [2.5, 3])
    anchor.advanced()
    expect(anchor.follow(2)).toBe(2)
  })

  it('a lead-in into the loop keeps the stretch played from the seek', () => {
    const anchor = new MemoryAnchor()
    anchor.reset()
    expect(anchor.follow(1)).toBe(1)
    // Read up to the loop start at 2, where the attempt takes over: still playing on.
    expect(play(anchor, [1.5, 2, 2.5])).toBe(1)
  })
})
