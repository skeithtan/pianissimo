/**
 * How far up and down the cursor pill reaches (DECISIONS U176): one rounded pill, the same in the
 * strip and on the page, with a fixed height so it never moves vertically as the cursor goes. It
 * covers the staves and `CURSOR_OVERHANG` past their outer lines, stretched to clear every notehead
 * of its line (the strip's whole piece, or one page system) by `HEAD_CLEARANCE`, so no note pokes
 * out of it. DOM-free; layout px, so the pill scales with the notation.
 */
import type { NoteGeometry } from '../types'
import type { Span } from './cursorAction'

/** Past the outer staff lines (layout px: 1.6 staff spaces). */
export const CURSOR_OVERHANG = 16

/** Past an outer notehead: a head on an outer staff line ends where the staves' overhang does. */
export const HEAD_CLEARANCE = 11

export interface CursorReach {
  /** The staves and the overhang: the pill while Memorize hides what is ahead. */
  readonly base: Span
  /** The staves and every notehead of the line: the pill otherwise. */
  readonly full: Span
}

export function cursorReach(staves: Span, notes: Iterable<Pick<NoteGeometry, 'head'> | null | undefined>): CursorReach {
  const base = { top: staves.top - CURSOR_OVERHANG, bottom: staves.bottom + CURSOR_OVERHANG }
  let top = base.top
  let bottom = base.bottom
  for (const n of notes) {
    if (!n) continue
    top = Math.min(top, n.head.y - HEAD_CLEARANCE)
    bottom = Math.max(bottom, n.head.y + n.head.h + HEAD_CLEARANCE)
  }
  return { base, full: { top, bottom } }
}
