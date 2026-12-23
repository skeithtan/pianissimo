/**
 * Microphone samples at the device's rate → the listener's 16 kHz: band-limited (windowed-sinc)
 * interpolation, low-pass at 7.2 kHz, Blackman window, 16 zero crossings each side, the kernel
 * tabulated at 512 phases with linear interpolation between them. About 100 multiply-adds per output
 * sample at 48 kHz in. Pure.
 */
const PHASES = 512

export class Resampler {
  readonly inRate: number
  readonly #ratio: number
  readonly #half: number
  readonly #taps: number
  readonly #table: Float32Array
  #buf = new Float32Array(1 << 14)
  /** Valid samples in `#buf`, and the absolute input index of its first. */
  #len = 0
  #base = 0
  /** Absolute input position of the next output sample (fractional). */
  #pos = 0

  constructor(inRate: number, outRate: number) {
    this.inRate = inRate
    this.#ratio = inRate / outRate
    const fc = (2 * 0.45 * outRate) / inRate
    this.#half = Math.ceil(16 * Math.max(1, this.#ratio))
    const taps = 2 * this.#half
    this.#taps = taps
    this.#table = new Float32Array((PHASES + 1) * taps)
    for (let ph = 0; ph <= PHASES; ph++) {
      let sum = 0
      for (let k = 0; k < taps; k++) {
        const d = k - this.#half + 1 - ph / PHASES
        const x = Math.PI * fc * d
        const u = d / this.#half
        const win = Math.abs(u) >= 1 ? 0 : 0.42 + 0.5 * Math.cos(Math.PI * u) + 0.08 * Math.cos(2 * Math.PI * u)
        const v = (x === 0 ? 1 : Math.sin(x) / x) * win
        this.#table[ph * taps + k] = v
        sum += v
      }
      for (let k = 0; k < taps; k++) this.#table[ph * taps + k] = this.#table[ph * taps + k]! / sum
    }
  }

  /** Feeds input samples and hands every 16 kHz sample now complete to `out`. */
  push(input: Float32Array, out: (sample: number) => void): void {
    if (this.#ratio === 1) {
      for (let i = 0; i < input.length; i++) out(input[i]!)
      return
    }
    if (this.#len + input.length > this.#buf.length) {
      const keep = Math.max(0, Math.floor(this.#pos) - this.#half - 2 - this.#base)
      this.#buf.copyWithin(0, keep, this.#len)
      this.#len -= keep
      this.#base += keep
      if (this.#len + input.length > this.#buf.length) {
        const grown = new Float32Array(2 ** Math.ceil(Math.log2(this.#len + input.length)))
        grown.set(this.#buf.subarray(0, this.#len))
        this.#buf = grown
      }
    }
    this.#buf.set(input, this.#len)
    this.#len += input.length
    const end = this.#base + this.#len
    const taps = this.#taps
    const table = this.#table
    const buf = this.#buf
    while (Math.floor(this.#pos) + this.#half < end) {
      const i0 = Math.floor(this.#pos)
      const f = (this.#pos - i0) * PHASES
      const ph = Math.floor(f)
      const w = f - ph
      const t0 = ph * taps
      let acc = 0
      let at = i0 - this.#half + 1 - this.#base
      for (let k = 0; k < taps; k++, at++) {
        if (at >= 0) acc += buf[at]! * (table[t0 + k]! * (1 - w) + table[t0 + taps + k]! * w)
      }
      out(acc)
      this.#pos += this.#ratio
    }
  }
}
