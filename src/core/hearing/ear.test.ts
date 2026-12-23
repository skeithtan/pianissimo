import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { Ear, HOP, KEYS } from './ear'
import { Resampler } from './resampler'
import { listenerWeights } from './load'

interface Check {
  sound: number[]
  frames: number[]
  odds: number[][]
}

const check = JSON.parse(readFileSync(resolve(process.cwd(), 'tests/fixtures/ear-check.json'), 'utf8')) as Check

describe('the listener', () => {
  it('computes what the trained network computes', () => {
    const ear = new Ear(listenerWeights())
    const sound = Float32Array.from(check.sound, (v) => v / 8192)
    let worst = 0
    for (let f = 0; f * HOP < sound.length; f++) {
      const odds = ear.hear(sound.subarray(f * HOP, (f + 1) * HOP))
      const want = check.odds[check.frames.indexOf(f)]
      if (want) for (let k = 0; k < KEYS; k++) worst = Math.max(worst, Math.abs(odds[k]! - want[k]!))
    }
    expect(worst).toBeLessThan(0.05)
  })

  it('takes any microphone rate to 16 kHz without changing pitch or level', () => {
    for (const rate of [44100, 48000]) {
      const r = new Resampler(rate, 16000)
      const out: number[] = []
      const x = Float32Array.from({ length: rate }, (_, i) => Math.sin((2 * Math.PI * 440 * i) / rate))
      for (let i = 0; i < x.length; i += 512) r.push(x.subarray(i, i + 512), (v) => out.push(v))
      expect(Math.abs(out.length - 16000)).toBeLessThan(40)
      let worst = 0
      for (let i = 100; i < out.length; i++)
        worst = Math.max(worst, Math.abs(out[i]! - Math.sin((2 * Math.PI * 440 * i) / 16000)))
      expect(worst).toBeLessThan(0.01)
    }
  })
})
