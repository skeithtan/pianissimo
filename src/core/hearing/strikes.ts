/**
 * The listener's 88 log-odds per frame → strikes: moments at which one or more keys were struck,
 * each with the evidence for every key. A strike is reported in the frame it is first heard in and
 * again while the rest of its chord arrives, so nothing waits for a chord to be complete. Pure.
 */
import { KEYS } from './ear'

export interface StrikeOptions {
  /** Log-odds above which a key begins a strike of its own. */
  readonly open?: number
  /** Log-odds below which a key has fallen silent again and may begin another. */
  readonly rest?: number
  /** Frames (20 ms) over which one chord's keys are gathered. */
  readonly gather?: number
  /** The listener's log-odds for a key about which the sound says nothing: subtracted from the evidence. */
  readonly even?: number
}

export class Strikes {
  readonly #o: Required<StrikeOptions>
  /** Evidence per key for the latest strike: a log-likelihood ratio, 0 = says nothing. */
  readonly odds = new Float32Array(KEYS)
  /** Frames since each key last began. */
  readonly #since = new Int32Array(KEYS).fill(1000)
  readonly #last = new Float32Array(KEYS).fill(-20)
  readonly #held = new Uint8Array(KEYS)
  #age = 1000

  constructor(options: StrikeOptions = {}) {
    this.#o = {
      open: options.open ?? -0.5,
      rest: options.rest ?? -2,
      gather: options.gather ?? 3,
      even: options.even ?? -3,
    }
  }

  reset(): void {
    this.#since.fill(1000)
    this.#last.fill(-20)
    this.#held.fill(0)
    this.#age = 1000
  }

  /** One frame. 'new': a strike began; 'more': the latest one is better known; null: nothing. */
  frame(heard: ArrayLike<number>): 'new' | 'more' | null {
    const { open, rest, gather, even } = this.#o
    this.#age++
    let begins = false
    for (let k = 0; k < KEYS; k++) {
      const v = heard[k]!
      this.#since[k] = this.#since[k]! + 1
      // Sounding on from an earlier strike until it has fallen silent once.
      if (this.#held[k] && (v < rest || (v > open && v > this.#last[k]! + 2.5 && this.#since[k]! > 3)))
        this.#held[k] = 0
      if (!this.#held[k] && v > open && this.#age >= gather) begins = true
    }
    let result: 'new' | 'more' | null = null
    if (begins) {
      this.#age = 0
      result = 'new'
      for (let k = 0; k < KEYS; k++) this.odds[k] = this.#held[k] ? 0 : heard[k]! - even
    } else if (this.#age < gather) {
      result = 'more'
      for (let k = 0; k < KEYS; k++) if (!this.#held[k]) this.odds[k] = Math.max(this.odds[k]!, heard[k]! - even)
    }
    if (this.#age === gather - 1) {
      for (let k = 0; k < KEYS; k++) {
        if (!this.#held[k] && this.odds[k]! + even > open) {
          this.#held[k] = 1
          this.#since[k] = gather
        }
      }
    }
    for (let k = 0; k < KEYS; k++) this.#last[k] = heard[k]!
    return result
  }
}
