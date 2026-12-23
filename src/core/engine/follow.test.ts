/** Follow's engine (DECISIONS P12, P43): MIDI presses and heard strikes move the place, nothing waits. */
import { describe, expect, it } from 'vitest'
import { importFixture } from '../../../tests/unit/import/fixtures'
import { CC_ALL_NOTES_OFF } from '../midi/types'
import { toNumber } from '../music/rational'
import { buildPerformance } from '../playback/performance'
import { KEYS, KEY_LOW } from '../tracking/tracker'
import { END_REST_MS, FOLLOW_WRONG_FEEDBACK_MS, type FollowerConfig, type FollowerEvent, PlayFollower } from './follow'
import { MidiScript, buildScore, quarters, type ScoreSpec } from './testkit'
import { type LearnerHands, type Timeline, buildTimeline } from './timeline'

const C3 = 48
const C4 = 60
const D4 = 62
const E4 = 64
const F4 = 65
const G4 = 67
const A4 = 69

// Quarter = 60 (1 s per quarter). Groups: 0 = [C4, E4], 1 = [G4], 2 = [D4], 3 = [F4], 4 = [A4].
const spec: ScoreSpec = {
  notes: [
    { at: 0, midi: C4 },
    { at: 0, midi: E4 },
    { at: 0, midi: C3, hand: 'L' },
    { at: 1, midi: G4 },
    { at: 2, midi: D4 },
    { at: 3, midi: F4 },
    { at: 4, midi: A4 },
  ],
}

function timelineOf(s: ScoreSpec = spec, hands: LearnerHands = 'right', multiplier = 1): Timeline {
  return buildTimeline(buildScore(s), { hands, range: null, multiplier })
}

class Driver {
  readonly follower: PlayFollower
  readonly midi = new MidiScript()
  now = 1000

  constructor(timeline: Timeline = timelineOf(), config: FollowerConfig = {}) {
    this.follower = new PlayFollower(timeline, config)
  }

  get state() {
    return this.follower.state
  }

  /** Events since the last call, without the keys. */
  take(): FollowerEvent[] {
    return this.follower.drainEvents().filter((e) => e.type !== 'key')
  }

  moves(): [number, number][] {
    return this.take().flatMap((e) => (e.type === 'moved' ? [[e.from, e.to] as [number, number]] : []))
  }

  wait(ms: number): this {
    this.now += ms
    this.follower.tick(this.now)
    return this
  }

  down(...notes: number[]): this {
    for (const n of notes) this.follower.input(this.midi.on(n, this.now))
    return this
  }

  up(...notes: number[]): this {
    for (const n of notes) this.follower.input(this.midi.off(n, this.now))
    return this
  }

  /** Strikes the notes together, half a second after the last. */
  play(...notes: number[]): this {
    return this.wait(500)
      .down(...notes)
      .up(...notes)
  }
}

describe('Following MIDI', () => {
  it('moves with every group, at the first key of a chord', () => {
    const d = new Driver()
    expect(d.state).toMatchObject({ groupIndex: 0, place: 0, finished: false })
    d.wait(500).down(C4)
    expect(d.moves()).toEqual([[-1, 0]])
    expect(d.state).toMatchObject({ groupIndex: 0, acceptedPitches: [C4], place: 0 })
    d.down(E4)
    expect(d.moves()).toEqual([])
    expect(d.state).toMatchObject({ groupIndex: 1, acceptedPitches: [], place: 0 })
    d.up(C4, E4).play(G4).play(D4)
    expect(d.moves()).toEqual([
      [0, 1],
      [1, 2],
    ])
    expect(d.state).toMatchObject({ groupIndex: 3, place: 2 })
  })

  it('goes back and ahead with the player', () => {
    const d = new Driver().play(C4, E4).play(G4).play(D4).play(F4)
    expect(d.state.place).toBe(3)
    d.wait(1500).play(C4, E4).play(G4)
    expect(d.state.place).toBe(1)
    d.play(F4).play(A4)
    expect(d.state.place).toBe(4)
  })

  it('takes ornaments along: nothing wrong, and the place waits for the next written note', async () => {
    const { model } = (await importFixture('ornaments.musicxml')).package
    const d = new Driver(buildTimeline(model, { hands: 'both', range: null, multiplier: 1 }))
    const { groups } = d.follower.timeline
    for (const ev of buildPerformance(model, { hands: 'none', sendPedals: false })) {
      if (ev.kind !== 'on') continue
      // Quarter = 60: four seconds a whole note.
      const time = toNumber(ev.position) * 4 + ev.offsetSec
      d.wait(2000 + time * 1000 - d.now)
        .down(ev.note)
        .up(ev.note)
      const written = groups.filter((g) => toNumber(g.position) * 4 <= time + 0.2).length - 1
      expect(Math.abs(d.state.place - written), `at ${time} s`).toBeLessThanOrEqual(1)
    }
    expect(d.state.finished).toBe(true)
    expect(d.take().filter((e) => e.type === 'wrong')).toEqual([])
  })

  it('a wrong key marks itself and holds nobody up', () => {
    const d = new Driver().play(C4, E4)
    d.take()
    d.wait(500).down(C3 - 6)
    expect(d.take()).toContainEqual({
      type: 'wrong',
      pitch: C3 - 6,
      time: d.now,
      feedbackUntil: d.now + FOLLOW_WRONG_FEEDBACK_MS,
    })
    expect(d.state).toMatchObject({ heldWrongKeys: [C3 - 6] })
    d.up(C3 - 6)
    expect(d.state.heldWrongKeys).toEqual([])
    expect(d.play(G4).play(D4).state.place).toBe(2)
  })

  it('time alone moves nothing', () => {
    const d = new Driver().play(C4, E4).play(G4)
    d.take()
    d.wait(60_000)
    expect(d.take()).toEqual([])
    expect(d.state.place).toBe(1)
  })

  it('ends when the player stays silent after the last group, and not while they go on', () => {
    const d = new Driver().play(C4, E4).play(G4).play(D4).play(F4).play(A4)
    expect(d.state).toMatchObject({ finished: true, groupIndex: null, position: null, place: 4 })
    d.wait(END_REST_MS - 10)
      .play(C4, E4)
      .play(G4)
    expect(d.state).toMatchObject({ finished: false, place: 1 })
    d.play(D4).play(F4).play(A4)
    d.take()
    d.wait(END_REST_MS)
    expect(d.take()).toEqual([{ type: 'ended' }])
    expect(d.follower.nextDeadline()).toBeNull()
  })
})

describe('Following the microphone', () => {
  it('moves with what was heard, and takes more about a strike as the same strike', () => {
    const d = new Driver()
    const heard = (more: boolean, ...keys: number[]) => {
      const odds = new Float32Array(KEYS).fill(-3)
      for (const k of keys) odds[k - KEY_LOW] = 8 // a note heard clearly
      d.follower.heard({ time: d.now, odds, more })
    }
    heard(false, C4)
    heard(true, C4, E4)
    expect(d.moves()).toEqual([[-1, 0]])
    d.wait(1000)
    heard(false, G4)
    expect(d.moves()).toEqual([[0, 1]])
    d.follower.pause(d.now)
    heard(false, D4)
    expect(d.moves()).toEqual([])
  })
})

describe('Pause, seek and reconfigure', () => {
  it('presses while paused only move keys', () => {
    const d = new Driver().play(C4, E4)
    d.follower.pause(d.now)
    d.take()
    d.wait(500).down(G4)
    expect(d.take()).toEqual([])
    expect(d.state).toMatchObject({ paused: true, place: 0, heldKeys: [G4] })
    d.follower.resume(d.now)
    expect(d.up(G4).play(G4).state).toMatchObject({ paused: false, place: 1 })
  })

  it('a seek puts the place at a group; held keys are kept', () => {
    const d = new Driver().play(C4, E4)
    d.down(C4)
    d.follower.seek(3)
    expect(d.state).toMatchObject({ groupIndex: 3, place: 3, heldKeys: [C4], acceptedPitches: [] })
    expect(d.play(F4).state.place).toBe(3)
  })

  it('a new speed keeps everything; other hands go on at the group at or after the place', () => {
    const d = new Driver().play(C4, E4).play(G4)
    d.follower.reconfigure(timelineOf(spec, 'right', 0.5))
    expect(d.state).toMatchObject({ groupIndex: 2, place: 1 })
    d.follower.reconfigure(timelineOf({ notes: [...spec.notes, { at: 3, midi: C3, hand: 'L' }] }, 'left'))
    expect(d.state).toMatchObject({ groupIndex: 1, place: 1, position: quarters(3) })
  })
})

describe('Keys', () => {
  it('CC 123 clears the channel’s held keys; other controllers are ignored', () => {
    const d = new Driver().down(C4, E4)
    d.follower.input(d.midi.cc(64, 127, d.now))
    expect(d.state.heldKeys).toEqual([C4, E4])
    d.follower.input(d.midi.cc(CC_ALL_NOTES_OFF, 0, d.now))
    expect(d.state.heldKeys).toEqual([])
  })

  it('events are consumed once by seq, and resetPhysical forgets the keys', () => {
    const d = new Driver()
    const on = d.midi.on(C4, d.now)
    d.follower.input(on)
    d.follower.input(on)
    expect(d.follower.drainEvents().filter((e) => e.type === 'key')).toHaveLength(1)
    d.follower.resetPhysical()
    expect(d.state.heldKeys).toEqual([])
    expect(d.state).toBe(d.state)
  })

  it('an empty timeline is finished from the start', () => {
    const d = new Driver(timelineOf({ notes: [{ at: 0, midi: C3, hand: 'L' }] }))
    expect(d.play(C4).state).toMatchObject({ groupIndex: null, position: null, finished: true })
  })
})
