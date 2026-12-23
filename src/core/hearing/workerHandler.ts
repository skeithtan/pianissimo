/**
 * The microphone listener's worker side: sample blocks in, strikes out. Pure and worker-safe;
 * `workers/listener.worker.ts` binds it to the worker global.
 */
import { Ear, HOP, LAG, RATE } from './ear'
import { listenerWeights } from './load'
import type { ListenerRequest, ListenerResponse } from './protocol'
import { Resampler } from './resampler'
import { Strikes } from './strikes'

export function createListenerHandler(post: (response: ListenerResponse) => void): (request: ListenerRequest) => void {
  let ear: Ear | null = null
  let resampler: Resampler | null = null
  const strikes = new Strikes()
  const frame = new Float32Array(HOP)
  let filled = 0
  let paused = false
  /** The sender's clock at the first sample since listening began, and the samples since: blocks may arrive late. */
  let began: number | null = null
  let heard = 0
  return (request) => {
    try {
      if (request.type === 'pause') paused = true
      else if (request.type === 'resume') {
        // The samples skipped meanwhile leave a gap: start afresh.
        if (paused) {
          ear?.reset()
          strikes.reset()
          filled = 0
          resampler = null
          began = null
        }
        paused = false
      } else if (!paused) {
        ear ??= new Ear(listenerWeights())
        if (resampler?.inRate !== request.sampleRate) resampler = new Resampler(request.sampleRate, RATE)
        if (began === null) {
          began = request.time - (request.samples.length / request.sampleRate) * 1000
          heard = 0
        }
        const listener = ear
        const start = began
        resampler.push(request.samples, (v) => {
          frame[filled++] = v
          heard++
          if (filled < HOP) return
          filled = 0
          const strike = strikes.frame(listener.hear(frame))
          if (!strike) return
          const time = start + (heard / RATE - LAG) * 1000
          post({ type: 'strike', time, odds: strikes.odds.slice(), more: strike === 'more' })
        })
      }
    } catch (e) {
      post({ type: 'error', message: e instanceof Error ? e.message : String(e) })
    }
  }
}
