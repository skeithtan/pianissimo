/**
 * What a pass from memory (Memorize) says about the bars it played: a group is from memory when it
 * had no wrong attack and no peek (a temporary hint); a bar is when every group of it in the pass
 * was. Bars the pass did not play are not counted. Pure. And Memorize's map of the piece in the header
 * overview: each bar by its latest complete traversal from memory (`MemoryMapBook`).
 */
import type { Timeline } from '../../core/engine'
import type { MeasureTraversal } from '../../core/model/practice'
import { peekedGroups, type CorrectedPass } from './corrections'

export interface MemoryTally {
  /** Bars every group of which was played from memory. */
  readonly bars: number
  /** Bars the pass played. */
  readonly ofBars: number
  /** Places (groups) a peek showed. */
  readonly peeks: number
}

/** The bars-from-memory count of a pass (its groups on `timeline`). */
export function memoryTally(record: CorrectedPass, timeline: Pick<Timeline, 'groups'>): MemoryTally {
  const peeked = peekedGroups(record)
  const played = new Set<number>()
  const missed = new Set<number>()
  for (const g of record.groups ?? []) {
    const occ = timeline.groups[g.group]?.occ
    if (occ === undefined) continue
    played.add(occ)
    if (g.wrongAttacks > 0 || peeked.has(g.group)) missed.add(occ)
  }
  let peeks = 0
  for (const group of peeked) if (timeline.groups[group]) peeks++
  return { bars: played.size - missed.size, ofBars: played.size, peeks }
}

/** A bar not yet played from memory in full (no complete traversal of it yet). */
export const MAP_UNTRIED = 0
/** Its latest complete traversal was played from memory: no wrong attack, no peek. */
export const MAP_MEMORY = 1
/** Its latest complete traversal needed a peek or had a wrong note. */
export const MAP_HELP = 2

/** Memorize's map of the piece for the hands played: one state per bar (`MAP_*`). */
export interface MemoryMap {
  readonly states: Uint8Array
  /** The bars that changed since the last map, or null when any may have (another hand, a seed). */
  readonly changed: readonly number[] | null
}

type Traversal = Pick<MeasureTraversal, 'occ' | 'complete' | 'wrongAttacks' | 'tempHint'>

/**
 * The bars of a piece by their latest complete traversal from memory, one book per hand selection:
 * bars played live in this session win over the stored ones they seed. O(1) per traversal.
 */
export class MemoryMapBook {
  readonly #bars: number
  readonly #books = new Map<string, { readonly states: Uint8Array; readonly live: Uint8Array }>()

  constructor(bars: number) {
    this.#bars = bars
  }

  states(hands: string): Uint8Array {
    return this.#book(hands).states
  }

  /** A bar closed in this session; true when its state changed. */
  traversed(hands: string, t: Traversal): boolean {
    if (!t.complete || t.occ < 0 || t.occ >= this.#bars) return false
    const book = this.#book(hands)
    book.live[t.occ] = 1
    return this.#set(book.states, t)
  }

  /** A stored traversal, oldest first; never over a bar played live. True when its state changed. */
  seed(hands: string, t: Traversal): boolean {
    if (!t.complete || t.occ < 0 || t.occ >= this.#bars) return false
    const book = this.#book(hands)
    return book.live[t.occ] ? false : this.#set(book.states, t)
  }

  #set(states: Uint8Array, t: Traversal): boolean {
    const next = t.wrongAttacks === 0 && !t.tempHint ? MAP_MEMORY : MAP_HELP
    if (states[t.occ] === next) return false
    states[t.occ] = next
    return true
  }

  #book(hands: string) {
    let book = this.#books.get(hands)
    if (!book) {
      book = { states: new Uint8Array(this.#bars), live: new Uint8Array(this.#bars) }
      this.#books.set(hands, book)
    }
    return book
  }
}
