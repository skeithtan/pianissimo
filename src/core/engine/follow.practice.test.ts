/**
 * Follow against people who practice, not perform (DECISIONS P43): slips, stops, passages again and
 * again, skipped bars, one hand alone, keys tried out until the right one is found. What counts is
 * what a player would have to do about it: touch the screen because another bar is shown.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { FIXTURES, importBytes } from '../../../tests/unit/import/fixtures'
import { toNumber } from '../music/rational'
import { PlayFollower } from './follow'
import { MidiScript } from './testkit'
import { type Timeline, buildTimeline } from './timeline'

const PIECES = ['fur-elise', 'the-entertainer', 'canon-in-d', 'prelude-in-c-sharp-minor']
const HABITS = ['slips', 'passages', 'skips', 'one hand', 'looking for notes'] as const
type Habit = (typeof HABITS)[number]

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

interface Strike {
  /** Seconds. */
  readonly time: number
  readonly keys: readonly number[]
  /** The group the player is at. */
  readonly group: number
}

/** A few minutes at the piano. */
function practice(timeline: Timeline, habit: Habit, seed: number): Strike[] {
  const r = random(seed)
  const { groups, model } = timeline
  const strikes: Strike[] = []
  const barOf = (g: number) => groups.findIndex((x) => x.occ === groups[g]!.occ)
  const pace = 2 + 2 * r()
  const hand = r() < 0.5 ? 'L' : 'R'
  let time = 1
  let again: { from: number; to: number; left: number } | null = null
  for (let g = 0, budget = 240; g < groups.length && budget > 0; g++, budget--) {
    const { pitches, notesByPitch, position } = groups[g]!
    const keys = pitches
      .filter((_, i) => habit !== 'one hand' || model.notes[notesByPitch[i]![0]!]?.hand === hand)
      .filter(() => r() > 0.04)
      .map((p) => (r() < 0.03 ? p + (r() < 0.5 ? 1 : -1) : p))
    if (keys.length > 0) strikes.push({ time, keys, group: g })
    const next = groups[g + 1]
    if (next) time += Math.max(0.08, (toNumber(next.position) - toNumber(position)) * pace * (0.9 + 0.2 * r()))
    if (r() < 0.05) time += 3 * r()
    if (again && g === again.to) {
      if (again.left-- > 0) g = again.from - 1
      else again = null
    } else if (!again && next && r() < 0.015) {
      if (habit === 'passages') {
        const from = barOf(Math.max(0, g - Math.floor(30 * r())))
        again = { from, to: g, left: 1 + Math.floor(3 * r()) }
        g = from - 1
        time += 1
      } else if (habit === 'skips') g = Math.min(groups.length - 2, g + 5 + Math.floor(30 * r()))
      else if (habit === 'looking for notes') {
        for (let i = 0; i < 6; i++) {
          strikes.push({ time, keys: [next.pitches[0]! + Math.round(8 * (r() - 0.5))], group: g })
          time += 0.3 + 0.5 * r()
        }
      }
    }
  }
  return strikes
}

/** How often the player had to touch the screen, and how long another bar was shown than theirs. */
function follow(timeline: Timeline, strikes: readonly Strike[]): { touches: number; off: number; time: number } {
  const { groups } = timeline
  const follower = new PlayFollower(timeline)
  const midi = new MidiScript()
  const bar = toNumber(timeline.model.occurrences[1]!.duration)
  const notes = groups.map((g) => g.pitches.join())
  // Two places look the same for as long as the notes to come are.
  const same = (a: number, b: number) => [1, 2, 3, 4, 5, 6, 7, 8].every((d) => notes[a + d] === notes[b + d])
  const out = { touches: 0, off: 0, time: 0 }
  let since: number | null = null
  let struck = 0
  strikes.forEach(({ time, keys, group }, i) => {
    follower.tick(time * 1000)
    for (const key of keys) follower.input(midi.on(key, time * 1000))
    for (const key of keys) follower.input(midi.off(key, time * 1000 + 20))
    follower.tick(time * 1000 + 100)
    const seconds = (strikes[i + 1]?.time ?? time) - time
    const { place } = follower.state
    const away = Math.abs(toNumber(groups[place]!.position) - toNumber(groups[group]!.position))
    out.time += seconds
    if (away <= bar || same(place, group)) {
      since = null
      return
    }
    out.off += seconds
    since ??= time
    struck = since === time ? 1 : struck + 1
    if (time - since < 4 || struck < 5) return
    out.touches++
    follower.seek(group + 1)
    since = null
  })
  return out
}

describe('Follow while someone practices', () => {
  it('shows the bar they are playing, and hardly ever needs a touch', async () => {
    const all = { touches: 0, off: 0, time: 0 }
    for (const [i, name] of PIECES.entries()) {
      const bytes = new Uint8Array(readFileSync(resolve(FIXTURES, `../../public/scores/${name}.mxl`)))
      const { model } = (await importBytes(`${name}.mxl`, bytes)).package
      const timeline = buildTimeline(model, { hands: 'both', range: null, multiplier: 1 })
      for (const [j, habit] of HABITS.entries()) {
        const { touches, off, time } = follow(timeline, practice(timeline, habit, 100 * i + j + 1))
        all.touches += touches
        all.off += off
        all.time += time
      }
    }
    expect(all.time).toBeGreaterThan(20 * 60)
    expect(all.touches / (all.time / 600), 'touches in ten minutes').toBeLessThan(1)
    expect(all.off / all.time, 'share of the time at another bar').toBeLessThan(0.04)
  }, 20_000)
})
