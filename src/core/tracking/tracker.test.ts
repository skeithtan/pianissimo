import { describe, expect, it } from 'vitest'
import { KEYS, KEY_LOW, ScoreTracker, type TrackedGroup } from './tracker'

/** Repeatable random numbers. */
function random(seed: number): () => number {
  let a = seed
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = Math.imul(a ^ (a >>> 15), a | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** 400 groups in eighths: a wandering melody, and a bass on every beat. */
function piece(): TrackedGroup[] {
  const r = random(5)
  let top = 72
  return Array.from({ length: 400 }, (_, i) => {
    top = Math.min(88, Math.max(64, top + Math.round((r() - 0.5) * 9)))
    const low = 36 + Math.floor(r() * 20)
    return {
      pitches: i % 2 === 0 ? [low, top] : [top],
      hands: i % 2 === 0 ? [0, 1] : [1],
      position: i / 8,
      bar: i % 8 === 0,
    }
  })
}

const score = piece()

function odds(pitches: readonly number[]): Float32Array {
  const out = new Float32Array(KEYS).fill(-6)
  for (const p of pitches) out[p - KEY_LOW] = 16
  return out
}

class Player {
  readonly tracker = new ScoreTracker(score)
  time = 0
  /** Plays the groups in order, half a second apart; `change` alters what is struck. */
  play(
    from: number,
    to: number,
    change: (pitches: readonly number[], g: number) => readonly number[] = (p) => p,
  ): this {
    for (let g = from; g <= to; g++) {
      this.time += 0.5
      const pitches = change(score[g]!.pitches, g)
      if (pitches.length > 0) this.tracker.strike(this.time, odds(pitches))
    }
    return this
  }
  /** The place shown once the latest strike is complete. */
  get at(): number {
    this.tracker.complete()
    return this.tracker.group
  }
}

describe('ScoreTracker', () => {
  it('goes with the player, note by note', () => {
    const p = new Player()
    for (let g = 0; g < 60; g++) expect(p.play(g, g).at).toBe(g)
  })

  it('finds a player who goes anywhere else, ahead or back, within a few notes', () => {
    const r = random(9)
    for (let i = 0; i < 40; i++) {
      const from = Math.floor(r() * 380)
      const to = Math.floor(r() * 380)
      const p = new Player()
      p.tracker.seek(from)
      p.play(from, Math.min(399, from + 12))
      p.time += 1.5
      expect(p.play(to, to + 6).at, `from ${from} to ${to}`).toBe(to + 6)
    }
  })

  it('stays while the player looks for a note, and does not go on with wrong ones', () => {
    const p = new Player().play(0, 20)
    const r = random(3)
    for (let i = 0; i < 8; i++) {
      p.time += 0.6
      p.tracker.strike(p.time, odds([41 + Math.floor(r() * 12)]))
    }
    expect(Math.abs(p.at - 20)).toBeLessThanOrEqual(2)
    expect(p.play(21, 26).at).toBe(26)
  })

  it('goes on over wrong and missing notes', () => {
    const p = new Player().play(0, 62, (pitches, g) =>
      g % 5 === 3 ? pitches.map((x) => x + 1) : g % 7 === 4 ? [] : pitches,
    )
    expect(p.at).toBe(62)
  })

  it('follows one hand alone, and both again', () => {
    const left = (p: readonly number[], g: number) => p.filter((_, i) => score[g]!.hands![i] === 0)
    const p = new Player().play(0, 80, left)
    expect(p.at).toBe(80)
    expect(p.play(81, 120).at).toBe(120)
  })

  it('takes a correction of the latest strike as the same strike', () => {
    const p = new Player().play(0, 9)
    p.time += 0.5
    p.tracker.strike(p.time, odds([score[10]!.pitches[0]!]))
    p.tracker.strike(p.time + 0.03, odds(score[10]!.pitches), true)
    expect(p.at).toBe(10)
    expect(p.play(11, 14).at).toBe(14)
  })

  it('stays through the noises of a crowd in a pause, and goes on after it', () => {
    let away = 0
    for (let seed = 1; seed <= 20; seed++) {
      const p = new Player().play(0, 40)
      const r = random(seed)
      const fakes = [47, 52, 55, 59, 64].map((key) => key + Math.floor(r() * 3))
      for (let i = 0; i < 25; i++) {
        p.time += 0.2 + r()
        const heard = new Float32Array(KEYS).fill(-2)
        heard[fakes[Math.floor(r() * fakes.length)]! - KEY_LOW] = 3 + 3 * r()
        p.tracker.strike(p.time, heard)
        if (Math.abs(p.at - 40) > 2) away++
      }
      expect(p.play(41, 46).at).toBe(46)
    }
    expect(away / (20 * 25)).toBeLessThan(0.1)
  })

  it('gets back to a player whom a crowd drowned out, though it still swallows every other note', () => {
    let off = 0
    for (let seed = 1; seed <= 20; seed++) {
      const p = new Player()
      const r = random(seed)
      const strike = (keys: readonly number[]): void => {
        p.time += 0.25
        if (keys.length === 0) return
        const heard = new Float32Array(KEYS).fill(-1)
        for (const key of keys) heard[key - KEY_LOW] = 3 + 3 * r()
        p.tracker.strike(p.time, heard)
      }
      for (let g = 0; g < 180; g++) {
        strike(r() < 0.5 ? [40 + Math.floor(r() * 20)] : [])
        strike(score[g]!.pitches.filter(() => r() < (g > 60 && g < 100 ? 0 : 0.5)))
        if (g >= 130 && Math.abs(p.at - g) > 4) off++
      }
    }
    expect(off / (20 * 50)).toBeLessThan(0.1)
  })

  it('comes back within two notes when it was led away, or taken away for a look', () => {
    const p = new Player().play(0, 40)
    p.time += 2
    p.play(200, 204)
    expect(p.at).toBe(204)
    expect(p.play(41, 42).at).toBe(42)
    p.tracker.seek(300)
    p.tracker.seek(120)
    expect(p.play(43, 44).at).toBe(44)
  })

  it('waits at a trill, however long, and goes on after it', () => {
    // On every eighth note, and on under the bass note after it.
    const main = (i: number): number => score[i - (i % 8)]!.pitches[1]!
    const trills = score.slice(0, 200).map((g, i) => {
      if (i % 8 === 0) return { ...g, ornament: [main(i) + 1] }
      return i % 8 <= 2 ? { ...g, pitches: [g.pitches[0]!], running: [main(i), main(i) + 1] } : g
    })
    const tracker = new ScoreTracker(trills)
    let time = 0
    for (const [i, { pitches }] of trills.entries()) {
      time += 0.5
      tracker.strike(time, odds(i % 8 === 1 ? [...pitches, main(i)] : pitches))
      for (let stroke = 0; i % 8 <= 1 && stroke < 21; stroke++) {
        time += 0.09
        tracker.strike(time, odds([main(i) + (stroke % 2 ? 0 : 1)]))
      }
      tracker.complete()
      // A trill may use the next note too.
      expect(Math.abs(tracker.group - i)).toBeLessThanOrEqual(1)
    }
  })

  it('a tap puts it anywhere at once', () => {
    const p = new Player().play(0, 9)
    p.tracker.seek(200)
    expect(p.at).toBe(199)
    expect(p.play(200, 201).at).toBe(201)
  })
})
