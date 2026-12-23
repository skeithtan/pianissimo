import { describe, expect, it } from 'vitest'
import { BAND_CLEARANCE, BAND_OVERHANG, bandReach, CURSOR_OVERHANG, cursorReach, HEAD_CLEARANCE } from './cursorReach'

describe('cursorReach', () => {
  it('covers the staves and clears every notehead of the line', () => {
    const head = (y: number) => ({ head: { x: 0, y, w: 12, h: 10 } })
    const staves = { top: 100, bottom: 240 }
    const reach = cursorReach(staves, [head(150), null, head(70), head(260)])
    expect(reach.base).toEqual({ top: 100 - CURSOR_OVERHANG, bottom: 240 + CURSOR_OVERHANG })
    expect(reach.full).toEqual({ top: 70 - HEAD_CLEARANCE, bottom: 270 + HEAD_CLEARANCE })
    expect(cursorReach(staves, [head(150)]).full).toEqual(reach.base)
  })

  it('gives the loop band the same room above and below, around the whole cursor', () => {
    const head = (y: number) => ({ head: { x: 0, y, w: 12, h: 10 } })
    const staves = { top: 100, bottom: 240 }
    expect(bandReach(staves, cursorReach(staves, [head(150)]))).toEqual({
      top: 100 - BAND_OVERHANG,
      bottom: 240 + BAND_OVERHANG,
    })
    const over = 60 + HEAD_CLEARANCE + BAND_CLEARANCE
    expect(bandReach(staves, cursorReach(staves, [head(290)]))).toEqual({ top: 100 - over, bottom: 240 + over })
  })
})
