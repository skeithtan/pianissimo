/**
 * The listener and the follower on a real recording of the reference piece, when one is in the
 * unpublished tests/fixtures/private/audio/ folder (its README says how); skipped otherwise. A part
 * of it, through the same chain as the app: blocks of samples, strikes, the place shown.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { FIXTURES, REFERENCE_PIECE, fixtureExists, importBytes } from '../../../tests/unit/import/fixtures'
import { buildTimeline } from '../engine'
import { PlayFollower } from '../engine/follow'
import { rat, toNumber } from '../music/rational'
import type { ListenerResponse } from './protocol'
import { createListenerHandler } from './workerHandler'

const AUDIO = resolve(FIXTURES, 'private/audio')
const WAV = resolve(AUDIO, 'reference-piece.wav')
const ONSETS = resolve(AUDIO, 'reference-piece.onsets.tsv')
const present = fixtureExists(REFERENCE_PIECE) && fixtureExists(WAV) && fixtureExists(ONSETS)

interface TruthOnset {
  readonly position: number
  readonly time: number
}

/** Seconds listened to: the slips of the opening, a stop of 14 seconds, and on. */
const SECONDS = 60

/** Decodes a RIFF WAVE file (PCM 16/24/32-bit or float 32-bit, any channel count averaged to mono). */
function readWav(bytes: Uint8Array): { sampleRate: number; samples: Float32Array } {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const tag = (at: number) => String.fromCharCode(...bytes.subarray(at, at + 4))
  if (tag(0) !== 'RIFF' || tag(8) !== 'WAVE') throw new Error('Not a WAVE file')
  let format = 0
  let channels = 0
  let sampleRate = 0
  let bits = 0
  let at = 12
  while (at + 8 <= bytes.length) {
    const id = tag(at)
    const size = view.getUint32(at + 4, true)
    const body = at + 8
    if (id === 'fmt ') {
      format = view.getUint16(body, true)
      channels = view.getUint16(body + 2, true)
      sampleRate = view.getUint32(body + 4, true)
      bits = view.getUint16(body + 14, true)
      if (format === 0xfffe) format = view.getUint16(body + 24, true) // WAVE_FORMAT_EXTENSIBLE
    } else if (id === 'data') {
      if (!channels || !sampleRate) throw new Error('WAVE data before fmt')
      const bytesPerSample = bits / 8
      const frames = Math.floor(size / (bytesPerSample * channels))
      const samples = new Float32Array(frames)
      for (let i = 0; i < frames; i++) {
        let sum = 0
        for (let c = 0; c < channels; c++) {
          const p = body + (i * channels + c) * bytesPerSample
          if (format === 3) sum += view.getFloat32(p, true)
          else if (bits === 16) sum += view.getInt16(p, true) / 32768
          else if (bits === 24)
            sum += ((view.getUint8(p) | (view.getUint8(p + 1) << 8) | (view.getInt8(p + 2) << 16)) << 8) / 2147483648
          else if (bits === 32) sum += view.getInt32(p, true) / 2147483648
          else throw new Error(`Unsupported WAVE: format ${format}, ${bits} bits`)
        }
        samples[i] = sum / channels
      }
      return { sampleRate, samples }
    }
    at = body + size + (size & 1)
  }
  throw new Error('WAVE without data')
}

/** `position<TAB>seconds` per strike (position in whole notes as a float or `n/d`); `#` starts a comment. */
function readOnsets(text: string): TruthOnset[] {
  const out: TruthOnset[] = []
  for (const raw of text.split('\n')) {
    const line = raw.replace(/#.*/, '').trim()
    if (!line) continue
    const [p, t] = line.split(/\s+/)
    const position = p!.includes('/') ? toNumber(rat(Number(p!.split('/')[0]), Number(p!.split('/')[1]))) : Number(p)
    const time = Number(t)
    if (!Number.isFinite(position) || !Number.isFinite(time)) throw new Error(`Bad onset line: ${raw}`)
    out.push({ position, time })
  }
  return out.sort((a, b) => a.time - b.time)
}

describe.skipIf(!present)('the reference piece recording (private)', () => {
  it('the place shown stays with the player', async () => {
    const model = (await importBytes('reference.musicxml', new Uint8Array(readFileSync(REFERENCE_PIECE)))).package.model
    const { sampleRate, samples } = readWav(new Uint8Array(readFileSync(WAV)))
    const onsets = readOnsets(readFileSync(ONSETS, 'utf8'))
    const timeline = buildTimeline(model, { hands: 'both', range: null, multiplier: 1 })
    const follower = new PlayFollower(timeline)
    const posted: ListenerResponse[] = []
    const listen = createListenerHandler((message) => posted.push(message))
    const bar = toNumber(model.occurrences[0]!.duration)
    let played = 0
    let near = 0
    let within = 0
    let total = 0
    listen({ type: 'resume' })
    for (let s = 0; s + 512 <= SECONDS * sampleRate; s += 512) {
      const now = (s + 512) / sampleRate
      listen({ type: 'samples', samples: samples.slice(s, s + 512), sampleRate, time: now * 1000 })
      for (const message of posted.splice(0)) {
        if (message.type === 'error') throw new Error(message.message)
        follower.heard(message)
      }
      while (played < onsets.length && onsets[played]!.time <= now) played++
      if (played === 0) continue
      const off = Math.abs(toNumber(follower.state.placePosition!) - onsets[played - 1]!.position) / bar
      total++
      if (off <= 0.25) near++
      if (off <= 1) within++
    }
    expect(near / total).toBeGreaterThan(0.9)
    expect(within / total).toBeGreaterThan(0.97)
  }, 60_000)
})
