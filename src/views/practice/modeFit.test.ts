import { describe, expect, it } from 'vitest'
import { CHIP_NAME_PX, CHIP_TROUBLE_PX, TITLE_MIN_PX, chipRoom, choiceFits, pillRoom } from './modeFit'

/** Tablets upright: 834 and 744 px, less the header's 8 px at each side. */
const TABLET = 818
const SMALL_TABLET = 728

describe('choiceFits', () => {
  it('needs Back, a few letters of the title, the dot and Settings beside the modes', () => {
    const room = 48 + 6 + TITLE_MIN_PX + 12 + 363 + 12 + 48 + 8 + 48
    expect(choiceFits(room, 363)).toBe(true)
    expect(choiceFits(room - 1, 363)).toBe(false)
  })

  it('shows all five modes on a small tablet upright in the longest language', () => {
    expect(choiceFits(SMALL_TABLET, 472)).toBe(true)
  })
})

describe('chipRoom', () => {
  it('names the piano where there is room, then only says there is none, then is its dot', () => {
    expect(chipRoom(CHIP_NAME_PX + 56)).toBe('name')
    expect(chipRoom(CHIP_NAME_PX + 55)).toBe('trouble')
    expect(chipRoom(CHIP_TROUBLE_PX + 56)).toBe('trouble')
    expect(chipRoom(CHIP_TROUBLE_PX + 55)).toBe('dot')
  })
})

describe('pillRoom', () => {
  it('Settings steps aside before the modes would move, then the Recordings button goes', () => {
    expect(pillRoom(1166, 408, 210)).toEqual({ settings: true, list: true })
    expect(pillRoom(TABLET, 366, 210)).toEqual({ settings: false, list: true })
    expect(pillRoom(SMALL_TABLET, 472, 210)).toEqual({ settings: false, list: false })
  })
})
