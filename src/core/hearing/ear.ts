/**
 * The listener (DECISIONS P43): a very small neural network that hears which piano keys were just
 * struck. 16 kHz sound in, every 20 ms one number per key out: the log-odds that it was struck about
 * 50 ms ago. Trained by scripts/follow-lab on synthetic pianos only; `net.py` there is the same
 * network, and `ear.test.ts` holds the two together. Pure: plain typed arrays, no runtime.
 *
 * Sound → levels on a logarithmic frequency axis (three bins a semitone) → three small convolutions
 * over time and frequency → for every key the values at its first harmonics, through weights all keys
 * share → a little memory in time and a look at the neighboring keys and octaves → one number per key.
 */
import { Fft } from './fft'

export const RATE = 16000
export const HOP = 320
export const WINDOW = 2048
export const KEYS = 88
const SEMIS = 99
/** Decibels per frame (one a second) at which the loudest sound is forgotten: a crowd is no louder once the piano stops. */
const FALL = 0.02
const BINS = SEMIS * 3
/** Semitones above a key's own at which its harmonics lie, and an octave and a twelfth below. */
const HARMONICS = [-19, -12, 0, 12, 19, 24, 28, 31, 34, 36, 38, 40, 43]
/** Seconds between a key being struck and the end of the frame that reports it (its middle). */
export const LAG = 0.05

/** Weights in the order `export.py` writes them; batch normalization is folded in. */
export interface EarWeights {
  /** Channels after the three convolutions, and per key. */
  readonly shape: readonly [number, number, number, number]
  readonly data: Float32Array
}

/** The inputs of a step that are not zero (four in ten are: the layers are rectified). */
const live = new Int32Array(64)

/**
 * Adds weights · x to `out`: `n` inputs from `x[at]`, `rows` outputs from `out[to]`, weights input by
 * input from `w[from]`. Skipping the zeros and working in doubles halves the time in WebKit.
 */
function add(
  out: Float64Array,
  to: number,
  w: Float64Array,
  from: number,
  x: Float64Array,
  at: number,
  n: number,
  rows: number,
): void {
  let count = 0
  for (let i = 0; i < n; i++) if (x[at + i] !== 0) live[count++] = i
  let i = 0
  for (; i + 3 < count; i += 4) {
    const a = live[i]!
    const b = live[i + 1]!
    const c = live[i + 2]!
    const d = live[i + 3]!
    const xa = x[at + a]!
    const xb = x[at + b]!
    const xc = x[at + c]!
    const xd = x[at + d]!
    const wa = from + a * rows
    const wb = from + b * rows
    const wc = from + c * rows
    const wd = from + d * rows
    for (let r = 0; r < rows; r++)
      out[to + r] = out[to + r]! + w[wa + r]! * xa + w[wb + r]! * xb + w[wc + r]! * xc + w[wd + r]! * xd
  }
  for (; i < count; i++) {
    const a = live[i]!
    const xa = x[at + a]!
    const wa = from + a * rows
    for (let r = 0; r < rows; r++) out[to + r] = out[to + r]! + w[wa + r]! * xa
  }
}

/** The last `n` frames of a layer, newest first, reused in turn. */
class Past {
  readonly #frames: Float64Array[]
  #at = 0
  constructor(n: number, size: number) {
    this.#frames = Array.from({ length: n }, () => new Float64Array(size))
  }
  /** The oldest frame, to be filled as the newest. */
  next(): Float64Array {
    this.#at = (this.#at + 1) % this.#frames.length
    return this.#frames[this.#at]!
  }
  ago(n: number): Float64Array {
    const l = this.#frames.length
    return this.#frames[(this.#at - n + l) % l]!
  }
  clear(): void {
    for (const f of this.#frames) f.fill(0)
  }
}

export class Ear {
  readonly #a: number
  readonly #b: number
  readonly #c: number
  readonly #d: number
  readonly #w: Record<string, Float64Array>
  readonly #fft = new Fft(WINDOW)
  readonly #window = new Float64Array(WINDOW)
  readonly #sound = new Float32Array(WINDOW)
  readonly #re = new Float64Array(WINDOW)
  readonly #im = new Float64Array(WINDOW)
  readonly #power = new Float64Array(WINDOW / 2 + 1)
  /** The filter bank, sparse: bin b sums `count[b]` spectrum bins from `first[b]`. */
  readonly #first = new Int32Array(BINS)
  readonly #count = new Int32Array(BINS)
  readonly #bank: Float64Array
  #loudest = -Infinity
  // Each layer keeps the frames the next one looks back on, with room for its padding.
  readonly #x0: Past
  readonly #x1: Past
  readonly #x2: Past
  readonly #x3: Float64Array
  readonly #x4: Past
  readonly #x6: Past
  readonly #sum: Float64Array
  readonly #mix: Float64Array
  readonly #out = new Float64Array(KEYS)

  constructor(weights: EarWeights) {
    const [a, b, c, d] = weights.shape
    this.#a = a
    this.#b = b
    this.#c = c
    this.#d = d
    const sizes: [string, number][] = [
      ['c1', 3 * a * 5],
      ['b1', a],
      ['c2', 3 * b * 3 * a],
      ['b2', b],
      ['c3', 3 * c * 3 * b],
      ['b3', c],
      ['key', HARMONICS.length * d * c],
      ['b4', d],
      ['t1', 5 * d],
      ['p1', d * d],
      ['b5', d],
      ['k1', 9 * d],
      ['k2', 5 * d],
      ['p2', d * d],
      ['b6', d],
      ['t2', 5 * d],
      ['p3', d * d],
      ['b7', d],
      ['out', d],
      ['b8', 1],
    ]
    this.#w = {}
    let at = 0
    for (const [name, n] of sizes) {
      this.#w[name] = Float64Array.from(weights.data.subarray(at, at + n))
      at += n
    }
    if (at !== weights.data.length) throw new Error(`Listener weights: ${weights.data.length} numbers, expected ${at}`)

    const up = (WINDOW * 3) / 4
    for (let i = 0; i < WINDOW; i++) {
      this.#window[i] =
        i < up
          ? Math.sin(((Math.PI / 2) * (i + 0.5)) / up) ** 2
          : Math.cos(((Math.PI / 2) * (i - up + 0.5)) / (WINDOW - up)) ** 2
    }
    const step = RATE / WINDOW
    const bank: number[] = []
    for (let k = 0; k < BINS; k++) {
      const center = 27.5 * 2 ** ((k - 1) / 36)
      const lo = Math.min(center * 2 ** (-1 / 36), center - step)
      const hi = Math.max(center * 2 ** (1 / 36), center + step)
      const row: number[] = []
      let first = -1
      let sum = 0
      for (let i = 0; i <= WINDOW / 2; i++) {
        const v = Math.min((i * step - lo) / (center - lo), (hi - i * step) / (hi - center))
        if (v <= 0) continue
        if (first < 0) first = i
        row.push(v)
        sum += v
      }
      this.#first[k] = first
      this.#count[k] = row.length
      for (const v of row) bank.push(v / sum)
    }
    this.#bank = Float64Array.from(bank)

    this.#x0 = new Past(3, BINS + 4)
    this.#x1 = new Past(3, (BINS + 2) * a)
    this.#x2 = new Past(3, BINS * b)
    this.#x3 = new Float64Array(SEMIS * c)
    this.#x4 = new Past(5, KEYS * d)
    this.#x6 = new Past(13, KEYS * d)
    this.#sum = new Float64Array(KEYS * d)
    this.#mix = new Float64Array(KEYS * d)
  }

  /** Forgets the sound heard so far. */
  reset(): void {
    this.#sound.fill(0)
    this.#loudest = -Infinity
    for (const p of [this.#x0, this.#x1, this.#x2, this.#x4, this.#x6]) p.clear()
  }

  /** The next `HOP` samples at 16 kHz. Returns the 88 log-odds (reused by the next call). */
  hear(samples: Float32Array): Float64Array {
    this.#sound.copyWithin(0, HOP)
    this.#sound.set(samples, WINDOW - HOP)
    this.#levels(this.#x0.next())
    return this.#think()
  }

  /** Level per bin in 70 dB steps under a peak that slowly falls (`FALL`): 0 (silent) to 1. */
  #levels(out: Float64Array): void {
    const re = this.#re
    const im = this.#im
    for (let i = 0; i < WINDOW; i++) {
      re[i] = this.#sound[i]! * this.#window[i]!
      im[i] = 0
    }
    this.#fft.transform(re, im)
    for (let i = 0; i <= WINDOW / 2; i++) this.#power[i] = (re[i]! * re[i]! + im[i]! * im[i]!) / WINDOW
    let top = -Infinity
    let at = 0
    for (let k = 0; k < BINS; k++) {
      let sum = 0
      const first = this.#first[k]!
      for (let i = 0; i < this.#count[k]!; i++) sum += this.#power[first + i]! * this.#bank[at++]!
      const db = 10 * Math.log10(sum + 1e-9)
      out[k + 2] = db
      if (db > top) top = db
    }
    this.#loudest = Math.max(top, this.#loudest - FALL)
    for (let k = 0; k < BINS; k++) out[k + 2] = Math.min(1, Math.max(0, (out[k + 2]! - this.#loudest) / 70 + 1))
  }

  #think(): Float64Array {
    const w = this.#w
    const a = this.#a
    const b = this.#b
    const c = this.#c
    const d = this.#d
    // Weights of a convolution over time come oldest frame first.
    const x1 = this.#x1.next()
    x1.fill(0)
    for (let i = 0; i < BINS; i++) {
      const o = (i + 1) * a
      for (let t = 0; t < 3; t++) add(x1, o, w.c1!, t * a * 5, this.#x0.ago(2 - t), i, 5, a)
      for (let j = 0; j < a; j++) x1[o + j] = Math.max(0, x1[o + j]! + w.b1![j]!)
    }
    const x2 = this.#x2.next()
    x2.fill(0)
    for (let i = 0; i < BINS; i++) {
      const o = i * b
      for (let t = 0; t < 3; t++) add(x2, o, w.c2!, t * b * 3 * a, this.#x1.ago(2 - t), i * a, 3 * a, b)
      for (let j = 0; j < b; j++) x2[o + j] = Math.max(0, x2[o + j]! + w.b2![j]!)
    }
    const x3 = this.#x3
    x3.fill(0)
    for (let i = 0; i < SEMIS; i++) {
      const o = i * c
      for (let t = 0; t < 3; t++) add(x3, o, w.c3!, t * c * 3 * b, this.#x2.ago(2 - t), i * 3 * b, 3 * b, c)
      for (let j = 0; j < c; j++) x3[o + j] = Math.max(0, x3[o + j]! + w.b3![j]!)
    }
    const x4 = this.#x4.next()
    x4.fill(0)
    for (let k = 0; k < KEYS; k++) {
      const o = k * d
      for (let h = 0; h < HARMONICS.length; h++) {
        const s = k + HARMONICS[h]!
        if (s >= 0 && s < SEMIS) add(x4, o, w.key!, h * d * c, x3, s * c, c, d)
      }
      for (let j = 0; j < d; j++) x4[o + j] = Math.max(0, x4[o + j]! + w.b4![j]!)
    }
    // Five frames of memory per channel, mixed, added.
    const sum = this.#sum
    const mix = this.#mix
    this.#remember(sum, this.#x4, w.t1!, 1)
    this.#blend(mix, x4, sum, w.p1!, w.b5!)
    // Neighboring keys, and one and two octaves either way.
    sum.fill(0)
    for (let k = 0; k < KEYS; k++) {
      for (let q = 0; q < 14; q++) {
        const s = q < 9 ? k + q - 4 : k + (q - 11) * 12
        if (s < 0 || s >= KEYS) continue
        const v = q < 9 ? w.k1! : w.k2!
        const at = (q < 9 ? q : q - 9) * d
        for (let j = 0; j < d; j++) sum[k * d + j] = sum[k * d + j]! + v[at + j]! * mix[s * d + j]!
      }
    }
    const x6 = this.#x6.next()
    this.#blend(x6, mix, sum, w.p2!, w.b6!)
    this.#remember(sum, this.#x6, w.t2!, 3)
    this.#blend(mix, x6, sum, w.p3!, w.b7!)
    const out = this.#out
    out.fill(w.b8![0]!)
    for (let k = 0; k < KEYS; k++) for (let j = 0; j < d; j++) out[k] = out[k]! + w.out![j]! * mix[k * d + j]!
    return out
  }

  /** out = the last five frames (`apart` frames apart), weighted per channel. */
  #remember(out: Float64Array, past: Past, w: Float64Array, apart: number): void {
    const d = this.#d
    out.fill(0)
    for (let t = 0; t < 5; t++) {
      const x = past.ago((4 - t) * apart)
      for (let k = 0; k < KEYS; k++)
        for (let j = 0; j < d; j++) out[k * d + j] = out[k * d + j]! + w[t * d + j]! * x[k * d + j]!
    }
  }

  /** out = x + relu(weights · y + bias), key by key. */
  #blend(out: Float64Array, x: Float64Array, y: Float64Array, w: Float64Array, bias: Float64Array): void {
    const d = this.#d
    out.fill(0)
    for (let k = 0; k < KEYS; k++) {
      const o = k * d
      add(out, o, w, 0, y, o, d, d)
      for (let j = 0; j < d; j++) out[o + j] = x[o + j]! + Math.max(0, out[o + j]! + bias[j]!)
    }
  }
}
