import type { EarWeights } from './ear'
import { SHAPE, WEIGHTS } from './weights'

/** The trained numbers from their text: half-precision floats, base64. */
export function listenerWeights(): EarWeights {
  const text = atob(WEIGHTS)
  const data = new Float32Array(text.length / 2)
  for (let i = 0; i < data.length; i++) {
    const h = text.charCodeAt(2 * i) | (text.charCodeAt(2 * i + 1) << 8)
    const e = (h >> 10) & 31
    const m = h & 1023
    const v = e === 0 ? m * 2 ** -24 : (1 + m / 1024) * 2 ** (e - 15)
    data[i] = h & 0x8000 ? -v : v
  }
  return { shape: SHAPE, data }
}
