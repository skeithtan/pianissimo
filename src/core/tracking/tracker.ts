/**
 * Where in the score the player is, from what they strike (DECISIONS P43). One tracker for every
 * input: a MIDI piano says which keys were struck, the microphone's listener says how likely each
 * key was. Pure: no clocks, no audio, no DOM.
 *
 * It keeps a probability for every place of the piece ("group g was struck last") and updates all of
 * them at each strike, as in a hidden Markov model whose chain also allows what practicing is made
 * of: skipped and repeated notes, wrong keys, stops of any length, one hand alone, going back, and
 * starting again anywhere. Two properties matter more than precision:
 *
 * - **No place is ever out of reach.** Every strike gives each place of the piece a small share, so a
 *   player who is somewhere else is found within a few strikes, wherever that is, and the place shown
 *   cannot stay behind while they play on. There is no window around it and no threshold a strike
 *   must pass to count: weak evidence moves the probabilities a little, never not at all.
 * - **Time alone moves nothing.** A held chord, a pause or a hesitation is no strike.
 */

export const KEY_LOW = 21
export const KEYS = 88

export interface TrackedGroup {
  /** Distinct MIDI pitches struck together. */
  readonly pitches: readonly number[]
  /** The hand each pitch belongs to (0, 1), when the score says so: one may rest while the other practices. */
  readonly hands?: readonly number[]
  /** Position in whole notes. */
  readonly position: number
  /** The group begins a bar (players resume there). */
  readonly bar?: boolean
  /** Pitches of its own ornaments (grace notes, trills), and of earlier ones that may go on until it, main notes too. */
  readonly ornament?: readonly number[]
  readonly running?: readonly number[]
}

export interface TrackerOptions {
  /** Share of strikes that are no note of the score (wrong keys, noise), and right after another such strike. */
  readonly stray?: number
  readonly searching?: number
  /** Share of those that are a wrong key; the rest are noises. */
  readonly wrong?: number
  /** How much commoner a wrong key is beside the right one, as when a player looks for a note (0: not). */
  readonly close?: number
  /** Chance that a player who plays on strikes a key beside the right one. */
  readonly slip?: number
  /** Chance that an expected key is not heard, and that a key nobody expects is, before learning. */
  readonly miss?: number
  readonly extra?: number
  /** Chance that a group is left out. */
  readonly skip?: number
  /** Chance per strike that the player went elsewhere, in the flow and after a long silence. */
  readonly jump?: number
  readonly jumpAfterRest?: number
  /** Share of a jump's probability spread evenly over the piece; the rest lies near the player. */
  readonly anywhere?: number
  /** How much likelier a place is that the player has restarted from before. */
  readonly restart?: number
  /** Chance of going back there again on reaching the place they went back from. */
  readonly loop?: number
  /** Chance per strike that they start or stop using a hand. */
  readonly change?: number
  /** Exponent of a chord's size its evidence is divided by (the notes of a chord are not independent). */
  readonly chord?: number
  /** How much likelier than the present place a far one must be to go there: ahead, and back (0–1). */
  readonly sureAhead?: number
  readonly sureBack?: number
  /** And how likely by itself: a few odd notes fit somewhere in any piece. */
  readonly sureFar?: number
  /** And how likely to go there at the first strike that asks for it; else the next one must ask too. */
  readonly sureNow?: number
  /** Speed at which missed and extra keys are learned (0: never). */
  readonly learn?: number
  /** Speed at which the keys that noises are taken for are learned, and how common noises are. */
  readonly noise?: number
  /**
   * A key's evidence at which it is as likely as not that it was struck: below it, perhaps nothing was.
   * That is for notes of ordinary strength; it follows how strong this player's notes are by `lean` (0–1).
   */
  readonly doubt?: number
  readonly lean?: number
  /**
   * The fainter the player's notes sound, the more of them go unheard: at least e^(−strength / this), where
   * the strength is the evidence of a note's clearest key (0: no such floor).
   */
  readonly faint?: number
  /** Chance per strike, right after going to a far place, that the player never left the one before. */
  readonly home?: number
}

/** Seconds within which strikes may belong to one rolled chord. */
const ROLL = 0.35
/** Groups ahead counted as playing on rather than as a jump. */
const NEAR = 6
/** Groups a step may leave out, reckoned exactly from the likely places. */
const REACH = 24
/** Places less likely than this need no exact reckoning. */
const LIKELY = 1e-3
/** Bounds of one key's evidence (log-likelihood ratio). */
const MOST = 5
const LEAST = -2.6
/** Strikes looked back over to find where a passage began. */
const TRAIL = 16
/** Keys a wrong one is taken from. */
const WRONG_KEYS = 24
/** How often a wrong key that lies next to the right one is 1, 2, 3 and 4 keys from it, on either side. */
const CLOSE = [0.24, 0.14, 0.07, 0.05]
/** Where a player goes on who never left: the same group again, the next one, those after it. */
const HOME = [0.15, 0.5, 0.25, 0.1]
/** Evidence of the clearest key of an ordinary note, as the listener has it. */
const USUAL = 8
/** Strikes to wait before a noise counts as one: it may have been the first note somewhere else. */
const LATER = 4
/** How much slower the share of noises is learned that tells a noisy room from a player looking for a note. */
const LASTING = 0.15
/** Where the score has an ornament: share of the strikes that are its own, which move nothing, … */
const ORNAMENT = 0.8
/** … and how often one of its notes sounds together with the next written group. */
const TOGETHER = 0.3

export class ScoreTracker {
  readonly size: number
  /** Keys of group g: `#keys[#first[g]]` … `#keys[#first[g + 1] - 1]`, and the hand of each. */
  readonly #first: Int32Array
  readonly #keys: Uint8Array
  readonly #hand: Uint8Array
  readonly #position: Float64Array
  readonly #bar: Uint8Array
  readonly #o: Required<TrackerOptions>
  /**
   * Probability per way of playing (both hands, one alone, the other alone) and state (state s:
   * group s − 1 was struck last; 0: none yet), before and after the latest strike; and per state.
   */
  readonly #ways: number
  readonly #w: Float64Array
  readonly #wBefore: Float64Array
  readonly #p: Float64Array
  /** When each state was entered (seconds), before and after the latest strike. */
  readonly #at: Float64Array
  readonly #atBefore: Float64Array
  /** Per way and state: what the latest strike says for the group, its likelihood against "no note of the score". */
  readonly #fit: Float64Array
  /** The same, counting only the keys that were heard (log). */
  readonly #found: Float64Array
  /** The same: chance that none of the group's keys is heard when it is struck. */
  readonly #lost: Float64Array
  /** Per state: what the latest strike says for keys beside the group's instead of its own. */
  readonly #slipped: Float64Array
  /** Weight of a place by its distance from the player, behind and ahead. */
  readonly #behind: Float64Array
  readonly #beyond: Float64Array
  /** How often the player restarted from each state lately, and went back from around each (0–1). */
  readonly #restarts: Float64Array
  readonly #leaves: Float64Array
  readonly #go: Float64Array
  readonly #go2: Float64Array
  readonly #from: Float64Array
  readonly #odds = new Float64Array(KEYS)
  readonly #hit = new Float64Array(KEYS)
  /** The likelihood ratios themselves. */
  readonly #says = new Float64Array(KEYS)
  /** What the latest strike says for a wrong key or a noise, as `#fit` does for the groups: anywhere, and per state. */
  #strayFit = 1
  readonly #strayAt: Float64Array
  readonly #beside = new Float64Array(KEYS)
  /**
   * The states with ornaments around them, the keys of those, and which are not in the group to come; and per
   * state what the latest strike says for an ornament's note.
   */
  readonly #ornaments: { readonly state: number; readonly keys: readonly number[]; readonly others: number[] }[] = []
  readonly #ornamentAt: Float64Array
  /** Chance that nothing was struck at all, as the listener has it. */
  #nothing = 0
  /** Chance that the latest strike was one, and the one before: whoever looks for a note goes on looking. */
  #astray = 0
  #astrayBefore = 0
  /** What a chord's evidence is multiplied by, per number of keys. */
  readonly #scale: Float64Array
  /** The latest strikes, the state shown after each, and how likely each was no note of the score. */
  readonly #trail: { hit: Float64Array; heard: Float32Array; top: number; state: number; astray: number }[] = []
  /** Learned: evidence of the clearest key of a note this player strikes. */
  #strength = USUAL
  /** Strikes since the place last changed by more than playing on. */
  #settled = 0
  /** The state they last played at before a tap or a far move, and how likely they still are there (falls as they play on). */
  #home = -1
  #homeward = 0
  /** Share of the strikes lately that were no note of the score, and the share that lasts: that is a noisy room. */
  #strays: number
  #crowd = 0
  /** Learned: chance that a key is missed, and that a key sounds unasked. */
  readonly #missKey = new Float64Array(KEYS)
  /** The first as it counts now, with the player as faint as they are. */
  readonly #misses = new Float64Array(KEYS)
  readonly #extra = new Float64Array(KEYS)
  #time = -Infinity
  /** Seconds per whole note while the player is in flow (0: not known). */
  #pace = 0
  #paceBefore = 0
  #state = 0
  #stateBefore = 0
  /** The far place the latest strike asked for (−1: none), and the one before. */
  #asked = -1
  #askedBefore = -1
  /** The far place to go to once the latest strike is complete (−1: none). */
  #due = -1
  #sure = 1
  #fresh = true

  constructor(groups: readonly TrackedGroup[], options: TrackerOptions = {}) {
    const n = groups.length
    this.size = n
    this.#o = {
      stray: options.stray ?? 0.071,
      searching: options.searching ?? 0.42,
      wrong: options.wrong ?? 0.65,
      close: options.close ?? 1,
      slip: options.slip ?? 0.03,
      miss: options.miss ?? 0.073,
      extra: options.extra ?? 0.013,
      skip: options.skip ?? 0.025,
      jump: options.jump ?? 0.076,
      jumpAfterRest: options.jumpAfterRest ?? 0.23,
      anywhere: options.anywhere ?? 0.26,
      restart: options.restart ?? 1.2,
      loop: options.loop ?? 0.67,
      change: options.change ?? 0.017,
      chord: options.chord ?? 0.17,
      sureAhead: options.sureAhead ?? 0.78,
      sureBack: options.sureBack ?? 0.83,
      sureFar: options.sureFar ?? 0.14,
      sureNow: options.sureNow ?? 0.4,
      learn: options.learn ?? 0.039,
      noise: options.noise ?? 0.12,
      doubt: options.doubt ?? 5,
      lean: options.lean ?? 1,
      faint: options.faint ?? 3.6,
      home: options.home ?? 0.067,
    }
    this.#first = new Int32Array(n + 1)
    const keys: number[] = []
    const hands: number[] = []
    groups.forEach((g, i) => {
      g.pitches.forEach((p, j) => {
        if (p < KEY_LOW || p >= KEY_LOW + KEYS) return
        keys.push(p - KEY_LOW)
        hands.push(g.hands?.[j] ? 1 : 0)
      })
      this.#first[i + 1] = keys.length
    })
    this.#keys = Uint8Array.from(keys)
    this.#hand = Uint8Array.from(hands)
    this.#position = Float64Array.from(groups, (g) => g.position)
    this.#bar = Uint8Array.from(groups, (g) => (g.bar ? 1 : 0))
    this.#ways = hands.includes(0) && hands.includes(1) ? 3 : 1
    this.#p = new Float64Array(n + 1)
    this.#w = new Float64Array(this.#ways * (n + 1))
    this.#wBefore = new Float64Array(this.#ways * (n + 1))
    this.#at = new Float64Array(n + 1)
    this.#atBefore = new Float64Array(n + 1)
    this.#fit = new Float64Array(this.#ways * (n + 1))
    this.#found = new Float64Array(this.#ways * (n + 1))
    this.#lost = new Float64Array(this.#ways * (n + 1))
    this.#slipped = new Float64Array(n + 1)
    this.#strayAt = new Float64Array(n + 1)
    this.#ornamentAt = new Float64Array(n + 1)
    for (let s = 0; s <= n; s++) {
      const [last, next] = [groups[s - 1], groups[s]]
      const own = last?.ornament ?? []
      const around = [...own, ...(next?.ornament ?? []), ...((next ?? last)?.running ?? [])]
      if (!next && own.length > 0) around.push(...last!.pitches)
      const keys = [...new Set(around)].map((p) => p - KEY_LOW).filter((k) => k >= 0 && k < KEYS)
      const others = keys.filter((k) => !next?.pitches.includes(k + KEY_LOW))
      if (keys.length > 0) this.#ornaments.push({ state: s, keys, others })
    }
    this.#restarts = new Float64Array(n + 1)
    this.#leaves = new Float64Array(n + 1)
    this.#go = new Float64Array(n + 1)
    this.#go2 = new Float64Array(n + 1)
    this.#from = new Float64Array(n + 1)
    this.#behind = Float64Array.from({ length: n + 2 }, (_, d) => Math.exp(-d / 45))
    this.#beyond = Float64Array.from({ length: n + 2 }, (_, d) => 0.5 * Math.exp(-d / 30))
    this.#scale = Float64Array.from({ length: KEYS + 1 }, (_, c) => (c === 0 ? 0 : c ** -this.#o.chord))
    this.#strays = this.#o.stray
    this.#missKey.fill(this.#o.miss)
    this.#extra.fill(this.#o.extra)
    this.seek(0)
  }

  /** The group struck last (−1: none yet). The player is reading the one after it. */
  get group(): number {
    return this.#state - 1
  }

  /** How sure that is: the probability of this place and its neighbors. */
  get sure(): number {
    return this.#sure
  }

  /** The player will play `group` next (a tap on the score, or the start). */
  seek(group: number): void {
    const s = Math.min(this.size, Math.max(0, Math.round(group)))
    // The way they play is likely to stay what it was.
    const n = this.size + 1
    const ways = Array.from({ length: this.#ways }, (_, w) =>
      this.#w.subarray(w * n, (w + 1) * n).reduce((a, b) => a + b, 0),
    )
    const known = ways.some((v) => v > 0)
    this.#w.fill(0)
    if (this.#time > -Infinity) {
      this.#note()
      this.#remember(this.#state, s)
      // Perhaps they only have a look there: the notes they play next tell.
      this.#home = this.#state
      this.#homeward = this.#o.home
    }
    if (this.#home === s) this.#homeward = 0
    ways.forEach((v, w) => (this.#w[w * n + s] = known ? v : this.#ways === 1 ? 1 : w === 0 ? 0.8 : 0.1))
    this.#p.fill(0)
    this.#p[s] = 1
    this.#at.fill(-Infinity)
    this.#state = s
    this.#sure = 1
    this.#time = -Infinity
    this.#astray = 0
    this.#asked = -1
    this.#due = -1
    this.#fresh = true
  }

  /**
   * Keys were struck at `time` (seconds). `odds[k]` is the log-likelihood ratio that key k (0 = A0)
   * was struck; unknown is 0. With `more`, this replaces what was said about the latest strike (the
   * rest of a chord arrived, or the listener is surer now). True when the place changed.
   *
   * The first key of a chord may belong to many places, so a move to a far one waits for `complete`.
   */
  strike(time: number, odds: ArrayLike<number>, more = false): boolean {
    const was = this.#state
    if (!more) this.complete()
    if (more && this.#time > -Infinity) {
      this.#at.set(this.#atBefore)
      this.#pace = this.#paceBefore
      this.#state = this.#stateBefore
      this.#astray = this.#astrayBefore
      time = this.#time
    } else {
      this.#learn()
      this.#wBefore.set(this.#w)
      this.#atBefore.set(this.#at)
      this.#paceBefore = this.#pace
      this.#stateBefore = this.#state
      this.#astrayBefore = this.#astray
      this.#askedBefore = this.#asked
    }
    for (let k = 0; k < KEYS; k++) this.#odds[k] = odds[k]!
    this.#weigh()
    this.#move(time)
    this.#settle(time)
    this.#time = time
    return this.#state !== was
  }

  /** A far place is waiting for the latest strike to be complete. */
  get waiting(): boolean {
    return this.#due >= 0
  }

  /** Nothing more will be said about the latest strike. True when the place changed. */
  complete(): boolean {
    if (this.#due < 0) return false
    this.#state = this.#due
    this.#due = -1
    this.#sure = this.#around(this.#state)
    return true
  }

  /** What the strike says for each group: the likelihood ratio of "this group" over "no group". */
  #weigh(): void {
    const n = this.size + 1
    const hit = this.#hit
    const sure = Math.exp(-this.#o.doubt - this.#o.lean * (this.#strength - USUAL))
    const says = this.#says
    const misses = this.#misses
    const least = this.#o.faint > 0 ? Math.min(0.6, Math.exp(-this.#strength / this.#o.faint)) : 0
    let any = 0
    let nothing = 1
    for (let k = 0; k < KEYS; k++) {
      const e = Math.exp(Math.min(30, this.#odds[k]!))
      nothing /= 1 + e * sure
      const x = this.#extra[k]!
      const m = Math.max(least, this.#missKey[k]!)
      misses[k] = m
      hit[k] = Math.min(MOST, Math.max(LEAST, Math.log((m + (1 - m) * e) / (1 - x + x * e))))
      says[k] = Math.exp(hit[k]!)
      any += says[k]!
    }
    this.#nothing = nothing
    // A wrong key may be any, and most often is one beside the key that comes next. That speaks for the
    // place where the player is; it must not lead to others that lie about as high. In a noisy room the
    // strikes beside that key are mostly noises, which would keep a wrong place for good.
    const { wrong } = this.#o
    const close = this.#o.close * (1 - this.#crowd) ** 2
    this.#strayFit = 1 - wrong + (wrong * Math.min(any, 2 * Math.exp(MOST))) / WRONG_KEYS
    const beside = this.#beside
    for (let k = 0; k < KEYS; k++) {
      let sum = 0
      for (let d = 1; d <= CLOSE.length; d++) {
        if (k >= d) sum += CLOSE[d - 1]! * says[k - d]!
        if (k + d < KEYS) sum += CLOSE[d - 1]! * says[k + d]!
      }
      beside[k] = sum
    }
    for (let g = 0; g < this.size; g++) {
      const a = this.#first[g]!
      const b = this.#first[g + 1]!
      let sum = 0
      for (let i = a; i < b; i++) sum += beside[this.#keys[i]!]!
      this.#slipped[g + 1] = b > a ? sum / (b - a) : 0
    }
    this.#strayAt.fill(this.#strayFit)
    const here = this.#stateBefore
    for (let s = Math.max(0, here - 2); s <= Math.min(this.size - 1, here + 2); s++) {
      this.#strayAt[s] = this.#strayFit + close * this.#slipped[s + 1]!
    }
    const one = (keys: readonly number[]): number => keys.reduce((a, k) => Math.max(a, says[k]!), 0)
    for (const { state, keys } of this.#ornaments) this.#ornamentAt[state] = ORNAMENT * one(keys)
    const scale = this.#scale
    const [fit, found, lost] = [this.#fit, this.#found, this.#lost]
    const [first, keys, hand] = [this.#first, this.#keys, this.#hand]
    for (let g = 0; g < this.size; g++) {
      let sum0 = 0
      let sum1 = 0
      let found0 = 0
      let found1 = 0
      let lost0 = 1
      let lost1 = 1
      let count1 = 0
      const a = first[g]!
      const b = first[g + 1]!
      for (let i = a; i < b; i++) {
        const k = keys[i]!
        const v = hit[k]!
        if (hand[i] === 1) {
          lost1 *= misses[k]!
          sum1 += v
          count1++
          if (v > 0) found1 += v
        } else {
          lost0 *= misses[k]!
          sum0 += v
          if (v > 0) found0 += v
        }
      }
      const all = scale[b - a]!
      const both = Math.exp((sum0 + sum1) * all)
      fit[g + 1] = both
      found[g + 1] = (found0 + found1) * all
      lost[g + 1] = lost0 * lost1
      if (this.#ways === 1) continue
      // A group with no note for the hand that plays is passed over, never struck.
      const count0 = b - a - count1
      fit[n + g + 1] = count0 === 0 ? 0 : count1 === 0 ? both : Math.exp(sum0 * scale[count0]!)
      found[n + g + 1] = count0 === 0 ? -1 : found0 * scale[count0]!
      fit[2 * n + g + 1] = count1 === 0 ? 0 : count0 === 0 ? both : Math.exp(sum1 * scale[count1]!)
      found[2 * n + g + 1] = count1 === 0 ? -1 : found1 * scale[count1]!
      lost[n + g + 1] = lost0
      lost[2 * n + g + 1] = lost1
    }
    for (const { state, others } of this.#ornaments) {
      if (state === this.size) continue
      const both = 1 + TOGETHER * one(others)
      for (let w = 0; w < this.#ways; w++) fit[w * n + state + 1] = fit[w * n + state + 1]! * both
    }
  }

  /**
   * Chance that state s's group is left out on the way: by a slip, because nobody heard it, or because
   * the playing hand has nothing there.
   */
  #left(way: number, s: number): number {
    const i = way * (this.size + 1) + s
    const found = this.#found[i]!
    if (found < 0) return 1
    const { skip } = this.#o
    const left = skip + (1 - skip) * this.#lost[i]!
    // Notes that sound in this very strike were not left out: the listener ran two groups together.
    return found > 0 ? Math.min(1, left * Math.exp(Math.min(3, found))) : left
  }

  /** How plausible `seconds` are for `whole` notes at the player's pace. */
  #timing(seconds: number, whole: number): number {
    if (this.#pace === 0 || !(seconds < 1e6) || whole <= 0) return 0.6
    const r = Math.log(Math.max(1e-3, seconds) / (whole * this.#pace))
    // Later than expected is a hesitation, always possible; much earlier hardly is.
    return r > 0 ? 0.35 + 0.65 * Math.exp(-r * r * 3) : 0.04 + 0.96 * Math.exp(-r * r * 2.2)
  }

  #move(time: number): void {
    const { change, slip } = this.#o
    const usual = Math.max(this.#o.stray, this.#strays)
    const looking = usual + (Math.max(usual, this.#o.searching) - usual) * this.#astrayBefore
    let strays = 0
    const at = this.#atBefore
    const n = this.size
    const go = this.#jumps(time)
    const entered = this.#go2
    entered.fill(0)
    const place = this.#p
    place.fill(0)
    const [fits, found, lost, position] = [this.#fit, this.#found, this.#lost, this.#position]
    const [strayAt, slipped, ornamentAt] = [this.#strayAt, this.#slipped, this.#ornamentAt]
    const nothing = (1 - looking) * this.#nothing
    const skip = this.#o.skip
    const were = this.#wBefore
    let total = 0
    for (let way = 0; way < this.#ways; way++) {
      const row = way * (n + 1)
      const [row2, row3] = [((way + 1) % 3) * (n + 1), ((way + 2) % 3) * (n + 1)]
      const out = this.#w.subarray(row, row + n + 1)
      const p = this.#from
      let share = 0
      // Now and then they take the other hand along, or leave it.
      for (let s = 0; s <= n; s++) {
        const own = were[row + s]!
        const all = this.#ways === 1 ? own : own + were[row2 + s]! + were[row3 + s]!
        p[s] = this.#ways === 1 ? own : own * (1 - 3 * change) + all * change
        share += p[s]!
      }
      // Playing on, from the likely places: with the time it took.
      out.fill(0)
      for (let a = 0; a < n; a++) {
        if (p[a]! < LIKELY) continue
        let left = 1
        const from = a > 0 ? position[a - 1]! : 0
        for (let s = a + 1; s <= Math.min(n, a + REACH); s++) {
          const whole = a > 0 ? position[s - 1]! - from : 0
          out[s] = out[s]! + p[a]! * left * this.#timing(time - at[a]!, whole)
          left *= this.#left(way, s)
          if (left < 1e-5) break
        }
      }
      // From all others: without.
      let run = 0
      for (let s = 1; s <= n; s++) {
        const before = p[s - 1]!
        if (before < LIKELY) run += before * 0.6
        out[s] = out[s]! + run
        if (found[row + s]! >= 0) run *= skip + (1 - skip) * lost[row + s]!
      }
      for (let s = 0; s <= n; s++) {
        const was = p[s]!
        const still = was * (looking * strayAt[s]! + nothing)
        let v = 0
        // A stroke of an ornament there.
        let stroke = was * ornamentAt[s]!
        if (s > 0) {
          const fit = fits[row + s]!
          // The same group again: the rest of a rolled chord, or struck once more.
          const since = time - at[s]!
          const again = since < 0.09 ? 0.5 : since < ROLL ? 0.12 : 0.05
          const rolled = since < ROLL && fit > 0 && was > 1e-9
          const rest = rolled ? Math.max(fit, Math.exp(found[row + s]!) * 0.6) : fit
          const same = was * again * rest
          stroke = Math.max(0, stroke - same)
          v = out[s]! * 0.85 * (fit + slip * slipped[s]!) + same + share * go[s]! * fit
        }
        const now = v + still + stroke
        out[s] = now
        strays += still
        entered[s] = entered[s]! + v - still - stroke
        place[s] = place[s]! + now
        total += now
      }
    }
    this.#astray = strays / total
    const [all, entry] = [this.#w, this.#at]
    for (let i = 0; i < all.length; i++) all[i] = all[i]! / total
    for (let s = 0; s <= n; s++) {
      place[s] = place[s]! / total
      entry[s] = entered[s]! > 0 ? time : at[s]!
    }
  }

  /** Chance of going to each state from anywhere: near where the player is, where they restarted before, at bars. */
  #jumps(time: number): Float64Array {
    const { jump, jumpAfterRest, anywhere, restart } = this.#o
    const go = this.#go
    const n = this.size
    const here = this.#stateBefore
    const since = time - this.#atBefore[here]!
    // Where they would be by now had they played on unheard.
    let on = -1
    let rested = this.#fresh ? 1 : 0
    if (here > 0 && here < n && this.#pace > 0 && since < 1e6) {
      const due = (this.#position[here]! - this.#position[here - 1]!) * this.#pace
      rested = Math.min(1, Math.max(0, (since - 1.5 * due - 0.3) / 2))
      if (rested > 0) {
        const to = this.#position[here - 1]! + since / this.#pace
        on = here
        while (on < n && this.#position[on]! < to) on++
      }
    }
    let norm = 0
    for (let s = 1; s <= n; s++) {
      const d = s - 1 - here
      let w = d < 0 ? this.#behind[-d]! : this.#beyond[d]!
      if (this.#bar[s - 1]) w *= 3
      w *= 1 + restart * this.#restarts[s]!
      go[s] = w
      norm += w
    }
    const j = jump + (jumpAfterRest - jump) * rested
    const near = on < 0 ? 1 - anywhere : (1 - anywhere) * 0.6
    for (let s = 1; s <= n; s++) go[s] = j * (anywhere / n + (near * go[s]!) / norm)
    if (on >= 0) {
      const width = 2 + 0.25 * (on - here)
      let sum = 0
      const a = Math.max(1, Math.floor(on - 3 * width))
      const b = Math.min(n, Math.ceil(on + 3 * width))
      for (let s = a; s <= b; s++) sum += Math.exp(-(((s - on) / width) ** 2) / 2)
      for (let s = a; s <= b; s++) {
        go[s] = go[s]! + (j * (1 - anywhere) * 0.4 * Math.exp(-(((s - on) / width) ** 2) / 2)) / sum
      }
    }
    if (this.#homeward > 1e-3) {
      for (let d = 0; d < 4; d++) {
        const s = this.#home + d
        if (s >= 1 && s <= n) go[s] = go[s]! + this.#homeward * HOME[d]!
      }
    }
    const again = this.#o.loop * this.#leaves[here]!
    if (again > 0) {
      let sum = 0
      for (let s = 1; s < here; s++) sum += this.#restarts[s]!
      if (sum > 0) for (let s = 1; s < here; s++) go[s] = go[s]! + (again * this.#restarts[s]!) / sum
    }
    return go
  }

  #around(s: number): number {
    let sum = 0
    for (let d = Math.max(0, s - 2); d <= Math.min(this.size, s + 2); d++) sum += this.#p[d]!
    return sum
  }

  /** Moves the place when the probabilities say so. */
  #settle(time: number): void {
    const p = this.#p
    const n = this.size
    const from = this.#state
    let top = from
    for (let s = 0; s <= n; s++) if (p[s]! > p[top]!) top = s
    const step = top - from
    let to = from
    this.#asked = -1
    this.#due = -1
    if (step !== 0) {
      // Against the present place, not against everywhere: a passage that comes twice in the piece
      // shares its probability between its copies, and waiting to be sure of one would leave the
      // place behind for as long as the passage lasts.
      const need = step > NEAR ? this.#o.sureAhead : step < 0 ? this.#o.sureBack : 0
      let stay = 0
      for (let s = Math.max(0, from - 1); s <= Math.min(n, from + 2); s++) if (Math.abs(s - top) > 2) stay += p[s]!
      const go = this.#around(top)
      if (need === 0) to = top
      else if (go >= need * (go + stay) && go >= this.#o.sureFar) {
        const on = top - this.#askedBefore
        this.#asked = top
        if (go >= this.#o.sureNow || (this.#askedBefore > 0 && on >= -1 && on <= NEAR)) this.#due = top
      }
    }
    if (to !== from) {
      if (to > from && to - from <= 2 && from > 0) {
        const whole = this.#position[to - 1]! - this.#position[from - 1]!
        const v = (time - this.#atBefore[from]!) / whole
        // The pace of a player in flow, slowly learned; a stop hardly counts, nor does a place that is a guess.
        if (whole > 0 && v > 0 && v < 1e6) {
          const speed = (v > this.#pace * 2 ? 0.08 : 0.25) * this.#around(to) ** 2
          this.#pace = this.#pace === 0 ? v : this.#pace * (v / this.#pace) ** speed
        }
      }
      this.#state = to
    }
    this.#sure = this.#around(this.#state)
  }

  /**
   * The player went from one state to another: people practice a passage several times. The place was
   * noticed some strikes late, so what was heard since is read backwards from it to find where the
   * passage began, and where they had been.
   */
  #remember(from: number, to: number): void {
    const step = to - from
    if (step >= -2 && step <= NEAR) return
    let gain = 0
    let best = 0
    for (let i = this.#trail.length - 1, s = to; i >= 0; i--) {
      const { hit, state } = this.#trail[i]!
      let own = this.#likeness(hit, s)
      for (const other of [s - 1, s + 1]) {
        const like = this.#likeness(hit, other) - 1.5
        if (like > own) {
          own = like
          s = other
        }
      }
      if (s < 1) break
      gain += own - this.#likeness(hit, state)
      if (gain > best - 0.7) {
        best = Math.max(best, gain)
        to = s
        from = i > 0 ? this.#trail[i - 1]!.state : from
      }
      s--
    }
    for (let i = 0; i <= this.size; i++) {
      this.#restarts[i] = this.#restarts[i]! * 0.8
      this.#leaves[i] = this.#leaves[i]! * 0.8
    }
    for (let i = Math.max(1, to - 1); i <= Math.min(this.size, to + 1); i++) {
      this.#restarts[i] = this.#restarts[i]! + (i === to ? 1 : 0.25)
    }
    if (step > 0) return
    for (let i = Math.max(1, from - 1); i <= Math.min(this.size, from + 1); i++) {
      this.#leaves[i] = Math.min(1, this.#leaves[i]! + (i === from ? 0.7 : 0.35))
    }
  }

  #note(): void {
    const heard = new Float32Array(KEYS)
    let top = -Infinity
    for (let k = 0; k < KEYS; k++) {
      heard[k] = 1 / (1 + Math.exp(1.5 - this.#odds[k]!))
      top = Math.max(top, this.#odds[k]!)
    }
    this.#trail.push({ hit: this.#hit.slice(), heard, top, state: this.#state, astray: this.#astray })
    if (this.#trail.length > TRAIL) this.#trail.shift()
  }

  /**
   * A crowd, a voice or a chime is taken for the same few keys again and again. What was no note of
   * the score a few strikes ago, with the player where they were since, was one: those keys say less.
   */
  #learnNoise(step: number): void {
    const { noise } = this.#o
    this.#settled = step < -2 || step > NEAR ? 0 : this.#settled + 1
    const then = this.#trail[this.#trail.length - 1 - LATER]
    if (noise === 0 || !then || this.#settled < LATER) return
    this.#strays += noise * (then.astray - this.#strays)
    this.#crowd += noise * LASTING * (then.astray - this.#crowd)
    if (then.astray < 0.5) {
      this.#strength += 0.08 * (Math.min(12, then.top) - this.#strength)
      return
    }
    for (let k = 0; k < KEYS; k++) {
      this.#extra[k] = Math.min(
        0.5,
        Math.max(0.005, this.#extra[k]! + noise * then.astray * (then.heard[k]! - this.#extra[k]!)),
      )
    }
  }

  /** What an earlier strike says for a state (log), as `#weigh` reckons it. */
  #likeness(hit: Float64Array, s: number): number {
    if (s < 1 || s > this.size) return -10
    const a = this.#first[s - 1]!
    const b = this.#first[s]!
    let sum = 0
    for (let i = a; i < b; i++) sum += hit[this.#keys[i]!]!
    return sum * this.#scale[b - a]!
  }

  /** Once a strike is complete: what it teaches about the piano, the listener and the player. */
  #learn(): void {
    if (this.#time === -Infinity) return
    this.#fresh = false
    this.#note()
    const s = this.#state
    const step = s - this.#stateBefore
    this.#remember(this.#stateBefore, s)
    if (step < -2 || step > NEAR) {
      // Back home again: it was no detour of theirs.
      const back = this.#homeward > 0 && Math.abs(s - this.#home) <= NEAR
      this.#home = this.#stateBefore
      this.#homeward = back ? 0 : this.#o.home
    } else if (step !== 0) this.#homeward *= 0.8
    this.#learnNoise(step)
    const { learn } = this.#o
    if (learn === 0 || s === 0 || step === 0 || this.#sure < 0.8) return
    const g = s - 1
    const heard = (k: number): number => 1 / (1 + Math.exp(1.5 - this.#odds[k]!))
    const n = this.size + 1
    const plays = [0, 1].map((h) => this.#ways === 1 || this.#w[s]! + this.#w[(1 + h) * n + s]! > 0.7 * this.#p[s]!)
    const near = new Uint8Array(KEYS)
    for (let i = this.#first[Math.max(0, g - 1)]!; i < this.#first[Math.min(this.size, g + 2)]!; i++)
      near[this.#keys[i]!] = 1
    for (let i = this.#first[g]!; i < this.#first[g + 1]!; i++) {
      const k = this.#keys[i]!
      if (!plays[this.#hand[i]!]) continue
      this.#missKey[k] = Math.min(0.6, Math.max(0.03, this.#missKey[k]! + learn * (1 - heard(k) - this.#missKey[k]!)))
    }
    // The groups passed over on the way here: most were played, and not heard.
    for (let i = step > 1 && step <= NEAR ? this.#first[g - step + 1]! : this.#first[g]!; i < this.#first[g]!; i++) {
      const k = this.#keys[i]!
      if (plays[this.#hand[i]!]) this.#missKey[k] = Math.min(0.6, this.#missKey[k]! + learn * (1 - this.#missKey[k]!))
    }
    for (let k = 0; k < KEYS; k++) {
      if (!near[k])
        this.#extra[k] = Math.min(0.5, Math.max(0.005, this.#extra[k]! + 0.5 * learn * (heard(k) - this.#extra[k]!)))
    }
  }
}
