/**
 * Keep time (rhythm mode, DECISIONS P13): a count-in, then the strict transport plays without
 * waiting and the engine judges every group against its scheduled time.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildScore } from '../../core/engine/testkit'
import { DEFAULT_SETTINGS } from '../../core/model/settings'
import { rat } from '../../core/music/rational'
import { FakeAudioContext } from '../../core/playback/fakeWebAudio'
import type { BrowserAudioModule, MetronomeModule } from '../../core/playback'
import { RecordingBackend } from '../../core/playback/testkit'
import { existingAudioContext, resetSharedAudioContext, sharedAudioContext } from '../../core/playback/webaudio/context'
import type { LadderSettings } from '../../core/storage/records'
import { FakeStrip, harness, testSettings, type Harness } from './testkit'
import type { SessionOptions } from './PracticeSession'
import type { Selection } from './selection'
import type { SessionSettings } from './types'

// Quarter = 60 in 4/4: one beat per second, a four-beat count-in.
const melody = buildScore({
  notes: [60, 62, 64, 65, 67, 69, 71, 72].map((midi, at) => ({ at, midi })),
  bars: 2,
})
const noTempo = buildScore({ notes: [{ at: 0, midi: 60 }], tempo: null })
const LOOP = { fromOcc: 0, toOcc: 0 }
/** The harness clock starts at 1000; the count-in takes four beats. */
const T0 = 1000
const RUN = T0 + 4000

/** What reached the metronome sink: clicks and cancels. */
interface Recorded {
  clicks: { time: number; accent: boolean }[]
  cancels: number[]
}

function recordingMetronome(rec: Recorded): () => Promise<MetronomeModule> {
  class WebAudioMetronome {
    click(time: number, accent: boolean): void {
      rec.clicks.push({ time, accent })
    }
    cancel(now: number): void {
      rec.cancels.push(now)
    }
    setVolume(): void {}
  }
  return async () => ({ WebAudioMetronome }) as unknown as MetronomeModule
}

let rec: Recorded
beforeEach(() => {
  rec = { clicks: [], cancels: [] }
  resetSharedAudioContext()
  sharedAudioContext(() => new FakeAudioContext() as unknown as AudioContext)
})
afterEach(() => resetSharedAudioContext())

function open(
  selection: Partial<Selection> = {},
  opts: { settings?: SessionSettings; options?: Partial<SessionOptions> } = {},
): Harness {
  return harness(melody, selection, {
    settings: opts.settings ?? testSettings(),
    options: { mode: 'time', ...opts.options },
    deps: { loadMetronome: recordingMetronome(rec) },
  })
}

async function begin(h: Harness): Promise<void> {
  await h.session.start()
  h.frames.flush()
}

/** Advance to `at` (absolute clock time) and run a frame. */
function at(h: Harness, time: number): void {
  h.clock.advanceTo(time)
  h.frames.flush()
}

/** Tap each pitch at its scheduled time (+ offset ms), group i at RUN + i·beatMs. */
function playOnTime(
  h: Harness,
  pitches: readonly number[],
  offsets: readonly number[] = [],
  start = RUN,
  beatMs = 1000,
) {
  pitches.forEach((p, i) => {
    at(h, start + i * beatMs + (offsets[i] ?? 0))
    h.tap(p)
  })
}

const ui = (h: Harness) => h.session.ui.get()

describe('Keep time: count-in', () => {
  it('counts in one bar with accented first click, then starts the clock and the music together', async () => {
    const h = open()
    expect(ui(h)).toMatchObject({ mode: 'time', startAction: 'scored', startEnabled: true, countIn: null })
    await begin(h)
    expect(h.session.engine.mode).toBe('scored')
    expect(h.session.engine.transport).toBe('strict')
    expect(h.session.engine.state.phase).toBe('ready')
    expect(ui(h).countIn).toBe(4)
    expect(ui(h).playing).toBe(true)
    expect(rec.clicks).toEqual([
      { time: 1000, accent: true },
      { time: 2000, accent: false },
      { time: 3000, accent: false },
      { time: 4000, accent: false },
    ])
    const counts: (number | null)[] = []
    for (let t = 2000; t <= 4000; t += 1000) {
      at(h, t)
      counts.push(ui(h).countIn)
    }
    expect(counts).toEqual([3, 2, 1])
    expect(h.session.engine.state.phase).toBe('ready')
    at(h, RUN)
    expect(ui(h).countIn).toBeNull()
    expect(h.session.engine.state.phase).toBe('running')
    expect(h.session.engine.state.clockStartedAt).toBe(RUN)
    // The attempt clicks its own beats by default (DECISIONS P20): one steady pulse, the count-in
    // then the attempt's bar from the moment the clock starts, its first beat accented.
    at(h, RUN + 3500)
    expect(rec.clicks.slice(0, 8)).toEqual([
      { time: 1000, accent: true },
      { time: 2000, accent: false },
      { time: 3000, accent: false },
      { time: 4000, accent: false },
      { time: RUN, accent: true },
      { time: RUN + 1000, accent: false },
      { time: RUN + 2000, accent: false },
      { time: RUN + 3000, accent: false },
    ])
  })

  it('subdivides a slow compound count-in and plays the score at the selected speed', async () => {
    const six = buildScore({ notes: [0, 3, 6, 9].map((at, i) => ({ at: at / 2, midi: 60 + i })), meter: [6, 8] })
    const h = harness(
      six,
      { multiplier: 0.5 },
      { options: { mode: 'time' }, deps: { loadMetronome: recordingMetronome(rec) } },
    )
    await begin(h)
    // Three eighth-note clicks a second apart lead to the downbeat, then the dotted-quarter pulse
    // is 3 s apart.
    expect(rec.clicks.map((c) => c.time)).toEqual([1000, 2000, 3000])
    expect(ui(h).countIn).toBe(3)
    at(h, 3000)
    expect(ui(h).countIn).toBe(1)
    at(h, 4000)
    expect(h.session.engine.state.phase).toBe('running')
    expect(h.session.engine.state.clockStartedAt).toBe(4000)
    h.tap(60)
    at(h, 7000)
    h.tap(61)
    expect(h.session.engine.state.groupIndex).toBe(2)
    expect(rec.clicks.slice(3, 5).map((c) => c.time)).toEqual([4000, 7000])
  })

  it('clicks with the metronome on too; the attempt then clicks its own beats', async () => {
    const h = open({}, { settings: testSettings({ metronome: { ...DEFAULT_SETTINGS.metronome, enabled: true } }) })
    await begin(h)
    expect(rec.clicks).toHaveLength(4)
    at(h, RUN + 1500)
    expect(rec.clicks.length).toBeGreaterThan(4)
    expect(rec.clicks[4]!.time).toBeGreaterThanOrEqual(RUN)
  })

  it('does not judge presses during the count-in', async () => {
    const h = open()
    await begin(h)
    at(h, 2500)
    h.tap(60)
    h.tap(61)
    expect(h.session.engine.state.phase).toBe('ready')
    expect(h.session.engine.state.wrongAttacks).toBe(0)
    expect(h.flash.hits).toHaveLength(0)
    at(h, RUN)
    expect(h.session.engine.state.phase).toBe('running')
  })

  it('a pause during the count-in cancels it and its clicks', async () => {
    const h = open()
    await begin(h)
    at(h, 2500)
    const cancels = rec.cancels.length
    h.session.pause()
    h.frames.flush()
    expect(rec.cancels.length).toBeGreaterThan(cancels)
    expect(rec.cancels.at(-1)).toBe(2500)
    expect(ui(h).countIn).toBeNull()
    expect(ui(h).playing).toBe(false)
    at(h, RUN + 2000)
    expect(h.session.engine.state.phase).toBe('interrupted')
    expect(h.session.engine.state.clockStartedAt).toBeNull()
  })

  it('a seek during the count-in cancels it and interrupts the attempt', async () => {
    const h = open()
    await begin(h)
    at(h, 2500)
    expect(h.session.seekPosition(melody.occurrences[1]!.start)).toBe(true)
    h.frames.flush()
    expect(ui(h).countIn).toBeNull()
    expect(h.session.engine.state.phase).toBe('paused')
    expect(h.strip.cursor).toBe(1)
    at(h, RUN + 1000)
    expect(ui(h).playing).toBe(false)
    expect(h.attempts).toHaveLength(0)
  })

  it('a speed change during the count-in prepares a fresh attempt with its own count-in at the new speed', async () => {
    const h = open()
    await begin(h)
    at(h, 2500)
    h.session.setSelection({ multiplier: 0.5 })
    h.frames.flush()
    expect(h.session.engine.state.phase).toBe('ready')
    // 2 s beats: three eighths a second apart.
    expect(ui(h).countIn).toBe(3)
    expect(rec.clicks.slice(-3).map((c) => c.time)).toEqual([2500, 3500, 4500])
    at(h, RUN)
    expect(h.session.engine.state.phase).toBe('ready')
    at(h, 5500)
    expect(h.session.engine.state.phase).toBe('running')
  })
})

describe('Keep time: playing against the music', () => {
  it.each([
    { direction: 'rushing', sign: -1 },
    { direction: 'dragging', sign: 1 },
  ])(
    'shows $direction on the third drifting onset and clears on the second near the beat',
    async ({ direction, sign }) => {
      const h = open()
      await begin(h)
      h.tap(60)
      expect(h.strip.timingCue).toBeNull()
      playOnTime(h, [60, 62], [3, sign * 54])
      expect(h.strip.timingCue).toBeNull()
      playOnTime(h, [64], [sign * 101], RUN + 2000)
      expect(h.strip.timingCue).toBe(direction)
      expect(h.session.engine.state.phase).toBe('running')
      playOnTime(h, [65], [sign * 12], RUN + 3000)
      expect(h.strip.timingCue).toBe(direction)
      playOnTime(h, [67], [sign * 8], RUN + 4000)
      expect(h.strip.timingCue).toBeNull()
      expect(h.session.engine.state.phase).toBe('running')
      expect(rec.clicks.slice(4, 9).map((c) => c.time)).toEqual([RUN, RUN + 1000, RUN + 2000, RUN + 3000, RUN + 4000])
    },
  )

  it('scores timing deviations when the live indicators are hidden', async () => {
    const h = open({}, { settings: testSettings({ hints: { ...DEFAULT_SETTINGS.hints, showTimingCues: false } }) })
    await begin(h)
    playOnTime(h, [60, 62, 64], [3, 54, 101])
    expect(h.strip.timingCue).toBeNull()
    h.session.updateSettings(testSettings())
    h.frames.flush()
    expect(h.strip.timingCue).toBe('dragging')
    expect(h.session.engine.state.phase).toBe('running')
  })

  it('uses the first matched attack of a chord for the live cue, with completion still scored', async () => {
    const chords = buildScore({
      notes: [0, 1, 2, 3].flatMap((at) => [
        { at, midi: 60 },
        { at, midi: 64 },
      ]),
    })
    const h = harness(chords, {}, { options: { mode: 'time' }, deps: { loadMetronome: recordingMetronome(rec) } })
    await begin(h)
    for (const [i, spread] of [0, 54, 101, 110].entries()) {
      at(h, RUN + i * 1000)
      h.tap(60)
      at(h, RUN + i * 1000 + spread)
      h.tap(64)
      expect(h.strip.timingCue).toBeNull()
    }
    expect(h.attempts[0]?.groups?.map((group) => group.offsetMs)).toEqual([0, 54, 101, 110])
    expect(h.attempts[0]?.groups?.map((group) => group.onsetOffsetMs)).toEqual([undefined, 0, 0, 0])
  })

  it('shows a large lead across missed groups and keeps the early attacks out of the score', async () => {
    const h = open()
    await begin(h)
    playOnTime(h, [60])
    at(h, RUN + 400)
    h.tap(62)
    expect(h.strip.timingCue).toBe('rushing')
    at(h, RUN + 1151)
    expect(h.session.engine.state.missedGroups).toBe(1)
    expect(h.strip.timingCue).toBe('rushing')
    playOnTime(h, [64, 65, 67, 69, 71, 72], [], RUN + 2000)
    expect(h.attempts[0]).toMatchObject({ passed: false, missedGroups: 1 })
    expect(h.strip.timingCue).toBeNull()
  })

  it('shows dragging for a note several beats behind and clears when the player stops', async () => {
    const h = open()
    await begin(h)
    at(h, RUN + 1600)
    h.tap(75)
    expect(h.strip.timingCue).toBeNull()
    h.tap(60)
    expect(h.strip.timingCue).toBe('dragging')
    at(h, RUN + 3800)
    expect(h.strip.timingCue).toBeNull()
    h.tap(62)
    expect(h.strip.timingCue).toBe('dragging')
    expect(h.session.engine.state.missedGroups).toBe(4)
    at(h, RUN + 5001)
    expect(h.strip.timingCue).toBeNull()
  })

  it.each([
    { direction: 'rushing', playedAt: 250, note: 58, outside: 59 },
    { direction: 'dragging', playedAt: 1250, note: 50, outside: 49 },
  ])(
    'shows $direction exactly one second off even across a run of fast notes',
    async ({ direction, playedAt, note, outside }) => {
      const score = buildScore({
        notes: Array.from({ length: 24 }, (_, i) => ({ at: i / 8, midi: 48 + i, dur: 1 / 8 })),
      })
      const h = harness(score, {}, { options: { mode: 'time' }, deps: { loadMetronome: recordingMetronome(rec) } })
      await begin(h)
      at(h, RUN + playedAt)
      // At 125 ms per note, the expected onset is eight notes from the playhead.
      h.tap(outside)
      expect(h.strip.timingCue).toBeNull()
      h.tap(note)
      expect(h.strip.timingCue).toBe(direction)
      expect(h.session.engine.state.lastOffsetMs).toBeNull()
    },
  )

  it('does not read a late chord member as a new onset', async () => {
    const score = buildScore({
      notes: [
        { at: 0, midi: 60 },
        { at: 0, midi: 64 },
        { at: 1, midi: 62 },
      ],
    })
    const h = harness(score, {}, { options: { mode: 'time' }, deps: { loadMetronome: recordingMetronome(rec) } })
    await begin(h)
    playOnTime(h, [60])
    at(h, RUN + 450)
    h.tap(64)
    expect(h.session.engine.state.missedGroups).toBe(1)
    expect(h.strip.timingCue).toBeNull()
  })

  it('ignores a steady lead, resets on a miss, and clears when a fresh count-in begins', async () => {
    const h = open()
    await begin(h)
    playOnTime(h, [60, 62, 64], [8, -54, -101])
    expect(h.strip.timingCue).toBe('rushing')
    at(h, RUN + 3151)
    expect(h.session.engine.state.missedGroups).toBe(1)
    expect(h.session.engine.state.phase).toBe('running')
    expect(h.strip.timingCue).toBeNull()

    playOnTime(h, [67, 69, 71], [0, 54, 101], RUN + 4000)
    expect(h.strip.timingCue).toBe('dragging')
    h.session.pause()
    h.frames.flush()
    expect(h.strip.timingCue).toBeNull()
    await begin(h)
    expect(ui(h).countIn).toBe(4)
    expect(h.strip.timingCue).toBeNull()
    playOnTime(h, [60, 62, 64, 65], [0, -58, -58, -58], h.clock.now + 4000)
    expect(h.strip.timingCue).toBeNull()
  })

  it('releases every gate: the music never waits for the learner', async () => {
    const h = open()
    await begin(h)
    at(h, RUN + 2500)
    // Two and a half quarters later the cursor is there, though nothing was played.
    expect(h.strip.cursor).toBeCloseTo(2.5 / 4, 3)
    expect(h.session.engine.state.missedGroups).toBe(3)
    expect(h.session.engine.state.groupIndex).toBe(3)
  })

  it('a group completed early within the tolerance never moves the music ahead', async () => {
    const h = open()
    await begin(h)
    at(h, RUN)
    h.tap(60)
    at(h, RUN + 900)
    h.tap(62)
    expect(h.session.engine.state.lastOffsetMs).toBe(-100)
    expect(h.session.engine.state.groupIndex).toBe(2)
    expect(h.strip.cursor).toBeLessThan(0.25)
    at(h, RUN + 1000)
    expect(h.strip.cursor).toBeCloseTo(0.25, 3)
  })

  it('a missed group gets the soft wash and a late slip adds no wrong-note feedback', async () => {
    const h = open()
    await begin(h)
    // Group 0 closes at RUN + 150.
    at(h, RUN + 200)
    expect(h.session.engine.state.missedGroups).toBe(1)
    expect(h.flash.hits.at(-1)).toMatchObject({ now: RUN + 200, soft: true })
    expect(h.session.feedback.get().visible).toBe(false)
    const hits = h.flash.hits.length
    h.tap(60)
    expect(h.session.engine.state.wrongAttacks).toBe(0)
    expect(h.session.feedback.get().visible).toBe(false)
    expect(h.flash.hits).toHaveLength(hits)
  })

  it('a clean attempt records the strict context, the tolerance and on-time offsets', async () => {
    const h = open()
    await begin(h)
    playOnTime(h, [60, 62, 64, 65, 67, 69, 71, 72], [0, 20, -30, 0, 50, 0, -10, 0])
    h.frames.flush()
    const record = h.attempts.at(-1)!
    expect(record).toMatchObject({
      kind: 'scored',
      completion: 'completed',
      passed: true,
      rhythm: { toleranceMs: 150 },
      context: { transport: 'strict', matchingRules: 'strict-v1-tol-150ms' },
    })
    expect(record.groups?.map((g) => g.offsetMs)).toEqual([0, 20, -30, 0, 50, 0, -10, 0])
    expect(ui(h).lastResult).toMatchObject({
      passed: true,
      timing: { groups: 8, onTime: 8, early: 0, late: 0, missed: 0 },
    })
  })

  it('judges every press on the beat as the learner hears it, after a measured sound delay (P45)', async () => {
    const settings = testSettings({ rhythm: { ...DEFAULT_SETTINGS.rhythm, delayMs: 220 } })
    const h = open({}, { settings })
    await begin(h)
    // All of these are too late without the delay; the first bar's silent-bar check waits for it too.
    playOnTime(h, [60, 62, 64, 65, 67, 69, 71, 72], [220, 240, 190, 220, 270, 220, 210, 220])
    h.frames.flush()
    const record = h.attempts.at(-1)!
    expect(record).toMatchObject({ completion: 'completed', passed: true, rhythm: { toleranceMs: 150 } })
    expect(record.rhythm).not.toHaveProperty('delayMs')
    expect(record.groups?.map((g) => g.offsetMs)).toEqual([0, 20, -30, 0, 50, 0, -10, 0])
    expect(record.completionTimeSec).toBeCloseTo(7)
  })

  it('leaves the delay out while the click is off: the piano itself sounds on the beat', async () => {
    const h = open(
      {},
      {
        settings: testSettings({
          rhythm: { ...DEFAULT_SETTINGS.rhythm, delayMs: 220 },
          metronome: { ...DEFAULT_SETTINGS.metronome, keepTime: false },
        }),
      },
    )
    await begin(h)
    playOnTime(h, [60, 62, 64, 65, 67, 69, 71, 72])
    h.frames.flush()
    expect(h.attempts.at(-1)).toMatchObject({ completion: 'completed', passed: true })
  })

  it('goes round a loop with a sound delay', async () => {
    const settings = testSettings({ rhythm: { ...DEFAULT_SETTINGS.rhythm, delayMs: 220 } })
    const h = open({ range: LOOP }, { settings, options: { repeat: true } })
    await begin(h)
    playOnTime(h, [60, 62, 64, 65], [], RUN + 220)
    at(h, RUN + 5000)
    expect(h.attempts.at(-1)).toMatchObject({ completion: 'completed', passed: true })
    const next = h.session.engine.state
    expect(['ready', 'preparing', 'running']).toContain(next.phase)
  })

  it('the result summary counts on-time and missed groups; a miss fails the attempt', async () => {
    const h = open()
    await begin(h)
    playOnTime(h, [60, 62, 64], [0, 0, 0])
    // 65 is never played: the music passes it.
    playOnTime(h, [67, 69, 71, 72], [], RUN + 4000)
    h.frames.flush()
    expect(h.attempts.at(-1)).toMatchObject({ passed: false, missedGroups: 1, completion: 'completed' })
    expect(ui(h).lastResult?.timing).toEqual({ groups: 8, onTime: 7, early: 0, late: 0, missed: 1 })
    expect(ui(h).corrections).toBeGreaterThan(0)
  })

  it('pause interrupts and Start counts in a fresh attempt at the paused cursor', async () => {
    const h = open()
    await begin(h)
    playOnTime(h, [60, 62])
    at(h, RUN + 1500)
    h.session.pause()
    h.frames.flush()
    expect(h.attempts.at(-1)).toMatchObject({ completion: 'interrupted', interruptReason: 'pause' })
    expect(ui(h).playing).toBe(false)
    const t = h.clock.now
    await begin(h)
    expect(h.session.engine.state.phase).toBe('ready')
    expect(h.session.engine.state.groupIndex).toBe(0)
    // The cursor runs up to the paused place during the count-in.
    expect(h.strip.countIn?.start).toBe(0.5)
    expect(h.session.engine.state.position).toEqual(rat(1, 2))
    expect(ui(h).countIn).toBe(4)
    at(h, t + 4000)
    expect(h.session.engine.state.phase).toBe('running')
    expect(h.session.engine.state.clockStartedAt).toBe(t + 4000)
  })

  it('a seek while running interrupts', async () => {
    const h = open()
    await begin(h)
    playOnTime(h, [60])
    h.session.seekPosition(melody.occurrences[1]!.start)
    h.frames.flush()
    expect(h.attempts.at(-1)).toMatchObject({ completion: 'interrupted', interruptReason: 'seek' })
  })

  it('passes the tolerance setting to the engine; changing it interrupts an attempt', async () => {
    const tight = testSettings({ rhythm: { ...DEFAULT_SETTINGS.rhythm, toleranceMs: 80 } })
    const h = open({}, { settings: tight })
    await begin(h)
    playOnTime(h, [60, 62], [0, -100])
    // -100 ms is beyond ±80: an early wrong attack, then the group is passed.
    expect(h.session.engine.state.wrongAttacks).toBe(1)
    h.session.updateSettings(testSettings({ rhythm: { ...DEFAULT_SETTINGS.rhythm, toleranceMs: 250 } }))
    h.frames.flush()
    const record = h.attempts.at(-1)!
    expect(record).toMatchObject({ completion: 'interrupted', interruptReason: 'setting-change' })
    expect(record.rhythm).toEqual({ toleranceMs: 80 })
    expect(record.context.matchingRules).toBe('strict-v1-tol-80ms')
    expect(ui(h).interruption?.text).toBe('The Keep time tolerance changed, so the attempt stopped.')
    // The next attempt uses the new tolerance.
    h.session.restart()
    h.frames.flush()
    expect(ui(h).interruption).toBeNull()
    expect(ui(h).countIn).toBe(4)
    const t = h.clock.now
    playOnTime(h, [60, 62, 64, 65, 67, 69, 71, 72], [], t + 4000)
    h.frames.flush()
    expect(h.attempts.at(-1)).toMatchObject({ rhythm: { toleranceMs: 250 }, passed: true })
  })

  it('a label-setting interruption keeps its own text', async () => {
    const h = open()
    await begin(h)
    at(h, RUN + 100)
    h.session.beforeApplyLabels({ ...DEFAULT_SETTINGS.labels, mode: 'all' })
    h.frames.flush()
    expect(ui(h).interruption?.text).toBe('Note names changed, so the attempt stopped.')
  })
})

describe('Keep time: modes', () => {
  it('is one mode of four, saved on the piece at once', () => {
    const h = open({}, { options: { mode: 'wait' } })
    h.session.setMode('time')
    expect(ui(h)).toMatchObject({ mode: 'time', startAction: 'scored' })
    h.session.setMode('follow')
    h.frames.flush()
    expect(ui(h)).toMatchObject({ mode: 'follow', startAction: 'play' })
    h.session.setMode('time')
    expect(ui(h)).toMatchObject({ mode: 'time', micStatus: null, startAction: 'scored' })
    const saved = h.saves.filter((s) => s.patch.mode !== undefined)
    expect(saved.map((s) => s.patch.mode)).toEqual(['time', 'follow', 'time'])
    expect(saved.every((s) => s.immediate)).toBe(true)
  })

  it('without a numerical tempo it stays chosen and Start says why it cannot', async () => {
    const h = harness(noTempo, {}, { options: { mode: 'time' } })
    expect(ui(h)).toMatchObject({
      mode: 'time',
      startAction: 'scored',
      startEnabled: false,
      startReason: 'Set a practice tempo so the score can follow the timing.',
    })
    await h.session.start()
    h.session.restart()
    h.frames.flush()
    expect(ui(h)).toMatchObject({ mode: 'time', playing: false, countIn: null })
  })

  it('starts at the restored mid-bar cursor and scores only the remaining notes', async () => {
    const start = rat(5, 4)
    const h = open({}, { options: { startPosition: start } })
    await begin(h)
    expect(h.strip.cursor).toBe(1.25)
    expect(h.session.engine.timeline.start).toEqual(start)
    playOnTime(h, [69, 71, 72])
    expect(h.attempts.at(-1)).toMatchObject({
      passed: true,
      groupsTotal: 3,
      context: { passage: { fromOcc: 1, toOcc: 1, start } },
    })
    expect(ui(h).lastResult?.timing?.onTime).toBe(3)
    expect(h.session.selection.range).toBeNull()
  })

  it('lets the paused timeline move earlier than the last attempt and forward again', async () => {
    const h = open()
    h.session.seek(1)
    await begin(h)
    at(h, RUN + 500)
    h.session.pause()
    h.frames.flush()
    expect(h.strip.cursorDraggable).toBe(true)
    h.session.seek(0)
    h.frames.flush()
    expect(h.strip.cursor).toBe(0)
    h.session.seek(1)
    h.frames.flush()
    expect(h.strip.cursor).toBe(1)
    expect(ui(h)).toMatchObject({ playing: false, countIn: null })
    await begin(h)
    expect(h.strip.cursor).toBe(1)
    expect(h.session.engine.state.missingPitches).toEqual([67])
  })

  it('checks scoring availability for the passage after a timeline jump', async () => {
    const score = buildScore({
      bars: 2,
      notes: [
        { at: 0, midi: 60 },
        { at: 4, midi: 67 },
      ],
      unsupported: [{ kind: 'grace', fromOcc: 0, toOcc: 0, message: 'Grace notes' }],
    })
    const h = harness(score, {}, { options: { mode: 'time' } })
    expect(ui(h).startEnabled).toBe(false)
    h.session.seek(1)
    h.frames.flush()
    expect(ui(h).startEnabled).toBe(true)
    await begin(h)
    expect(h.strip.cursor).toBe(1)
    expect(ui(h).countIn).toBe(4)
    h.session.seek(0)
    h.frames.flush()
    expect(ui(h).startEnabled).toBe(false)
  })

  it('uses the meter, tempo, accompaniment and correction marks at the chosen start', async () => {
    const model = buildScore({
      notes: [
        { at: 0, midi: 60 },
        { at: 0, midi: 48, hand: 'L' },
        { at: 4, midi: 67 },
        { at: 4, midi: 43, hand: 'L' },
        { at: 5, midi: 69 },
      ],
      bars: [4, 3],
    })
    const start = rat(1)
    const score = {
      ...model,
      meters: [...model.meters, { at: start, occ: 1, beats: 3, beatType: 4, beatsText: '3' }],
      tempo: {
        ...model.tempo,
        segments: [...model.tempo.segments, { ...model.tempo.segments[0]!, start, quarterBpm: 120, beatBpm: 120 }],
      },
    }
    const h = harness(
      score,
      { hands: 'right' },
      { options: { mode: 'time' }, deps: { loadMetronome: recordingMetronome(rec) } },
    )
    h.session.seek(1)
    await begin(h)
    expect(ui(h).countIn).toBe(3)
    expect(rec.clicks.map((c) => c.time)).toEqual([T0, T0 + 500, T0 + 1000])
    h.session.setSelection({ multiplier: 0.5 })
    h.frames.flush()
    expect(h.strip.countIn?.start).toBe(1)
    expect(rec.clicks.slice(-3).map((c) => c.time)).toEqual([T0, T0 + 1000, T0 + 2000])
    at(h, T0 + 3000)
    expect(h.backend.ons().map((n) => n.note)).toEqual([43])
    h.tap(67)
    at(h, T0 + 4200)
    const details = h.session.resultDetails()
    const missed = score.notes.find((n) => n.midi === 69)!.index
    expect(details?.marks.get(1)?.notes).toEqual([missed])
    expect(h.strip.corrections[0]?.notes).toEqual([missed])
  })

  it('Repeat mode: every pass gets its own count-in at the loop start', async () => {
    const h = open({ range: LOOP })
    await begin(h)
    playOnTime(h, [60, 62, 64, 65])
    expect(h.attempts.at(-1)).toMatchObject({ passed: true })
    expect(ui(h).lastResult?.streak).toBe(1)
    // The music finishes the bar, then the next pass is prepared and counts in.
    at(h, RUN + 4000)
    expect(h.session.engine.state.phase).toBe('ready')
    expect(ui(h).countIn).toBe(4)
    // The pass's own bar clicks too (accent at RUN, DECISIONS P20), then the next count-in.
    expect(rec.clicks.filter((c) => c.accent).map((c) => c.time)).toEqual([T0, RUN, RUN + 4000])
    at(h, RUN + 8000)
    expect(h.session.engine.state.phase).toBe('running')
    playOnTime(h, [60, 62, 64, 65], [], RUN + 8000)
    expect(ui(h).lastResult?.streak).toBe(2)
  })

  it.each([
    { name: 'a full bar', range: { fromOcc: 0, toOcc: 1 }, barMs: 4000 },
    { name: 'a mid-bar start', range: { fromOcc: 0, toOcc: 1, start: rat(1, 2) }, barMs: 2000 },
    { name: 'a loop cut at both ends', range: { ...LOOP, start: rat(1, 2), end: rat(3, 4) }, barMs: 1000 },
    { name: 'a pickup', range: { fromOcc: 0, toOcc: 1 }, barMs: 1000, pickup: true },
  ])('stops the first pass at the end of $name when no key is pressed', async ({ range, barMs, pickup }) => {
    const model = pickup
      ? buildScore({
          notes: [
            { at: 0, midi: 60 },
            { at: 1, midi: 62 },
          ],
          bars: [1, 4],
        })
      : melody
    const h = harness(model, { range }, { options: { mode: 'time' } })
    await begin(h)

    at(h, RUN + barMs - 1)
    expect(ui(h)).toMatchObject({ playing: true, countIn: null, lastResult: null })
    at(h, RUN + barMs)
    expect(ui(h)).toMatchObject({ playing: false, countIn: null, lastResult: null })
    at(h, RUN + 12_000)
    expect(h.attempts).toHaveLength(0)
    expect(ui(h).countIn).toBeNull()
  })

  it.each([false, true])('stops after a silent bar in the middle of Keep time (Repeat: %s)', async (repeat) => {
    const model = buildScore({
      notes: [60, 62, 64, 65].map((midi, bar) => ({ at: bar * 4, midi })),
      bars: 4,
    })
    const h = harness(model, { range: repeat ? { fromOcc: 0, toOcc: 3 } : null }, { options: { mode: 'time' } })
    await begin(h)
    playOnTime(h, [60])
    // A wrong note still shows the learner is playing after the opening pitch check has passed.
    playOnTime(h, [61], [], RUN + 4000)
    at(h, RUN + 9000)
    h.midi.cc(64, 127, RUN + 9000)
    at(h, RUN + 11999)
    expect(ui(h).playing).toBe(true)
    at(h, RUN + 12000)
    expect(ui(h)).toMatchObject({ playing: false, countIn: null, lastResult: null })
    expect(h.attempts).toHaveLength(0)
  })

  it('plays through a written rest bar without expecting a key press', async () => {
    const model = buildScore({
      notes: [
        { at: 0, midi: 60 },
        { at: 8, midi: 62 },
      ],
      bars: 3,
    })
    const h = harness(model, {}, { options: { mode: 'time' } })
    await begin(h)
    playOnTime(h, [60])
    at(h, RUN + 8000)
    expect(ui(h).playing).toBe(true)
    h.tap(62)
    expect(h.attempts.at(-1)).toMatchObject({ completion: 'completed', passed: true })
  })

  it('clears the previous corrections at the downbeat of an automatic repeat', async () => {
    const h = open({ range: LOOP })
    await begin(h)
    playOnTime(h, [60])
    const nextRun = RUN + 8000
    at(h, nextRun - 1)
    const previous = ui(h).lastResult
    expect(ui(h)).toMatchObject({ countIn: 1, corrections: 3 })
    expect(h.strip.corrections).toHaveLength(3)

    at(h, nextRun)
    h.tap(61)
    expect(ui(h)).toMatchObject({ phase: 'running', countIn: null, corrections: 0, lastResult: previous })
    expect(h.strip.corrections).toEqual([])
    const remounted = new FakeStrip()
    h.session.attachStrip(remounted)
    expect(remounted.corrections).toEqual([])

    playOnTime(h, [62, 64, 65], [], nextRun + 1000)
    expect(ui(h).lastResult?.id).not.toBe(previous?.id)
    expect(remounted.corrections).toEqual([expect.objectContaining({ notes: [0] })])
  })

  it('zooms in on the first click and stops after the first silent bar, keeping the previous result', async () => {
    const h = open({ range: LOOP })
    await begin(h)
    playOnTime(h, [62, 64, 65], [], RUN + 1000)
    const result = ui(h).lastResult
    const marks = h.strip.corrections
    expect(marks).toHaveLength(1)
    expect(h.strip.reviewing).toBe(true)

    const nextCountIn = RUN + 4000
    at(h, nextCountIn - 1)
    expect(h.strip.reviewing).toBe(true)
    at(h, nextCountIn)
    expect(ui(h)).toMatchObject({ countIn: 4, reviewing: false })
    expect(h.strip.reviewing).toBe(false)
    at(h, nextCountIn + 2000)
    expect(ui(h)).toMatchObject({ countIn: 2, reviewing: false, lastResult: result })
    expect(h.strip.reviewing).toBe(false)
    at(h, nextCountIn + 3000)
    expect(ui(h)).toMatchObject({ countIn: 1, reviewing: false })
    h.tap(60)

    const nextRun = nextCountIn + 4000
    at(h, nextRun + 151)
    expect(h.session.engine.state).toMatchObject({ phase: 'running', clockStartedAt: nextRun, groupIndex: 1 })
    expect(h.strip.reviewing).toBe(false)
    expect(ui(h).countIn).toBeNull()
    h.midi.cc(64, 127, nextRun + 151)

    at(h, nextRun + 3999)
    expect(ui(h).playing).toBe(true)
    expect(ui(h).lastResult?.id).toBe(result?.id)
    at(h, nextRun + 4000)
    expect(h.strip.reviewing).toBe(true)
    expect(h.strip.corrections).toEqual(marks)
    expect(ui(h)).toMatchObject({ playing: false, countIn: null, lastResult: result, corrections: 1 })
    at(h, nextRun + 9000)
    expect(h.attempts).toHaveLength(1)
    expect(ui(h)).toMatchObject({ playing: false, countIn: null })

    await begin(h)
    expect(ui(h)).toMatchObject({ playing: true, countIn: 4 })
  })

  it('gives wrong pitches a second bar before stopping the first pass', async () => {
    const h = open({ range: { fromOcc: 0, toOcc: 1 } })
    await begin(h)

    playOnTime(h, [61, 63, 66, 68, 70, 73, 75, 76])
    at(h, RUN + 7999)
    expect(ui(h).playing).toBe(true)
    at(h, RUN + 8000)
    expect(ui(h)).toMatchObject({ playing: false, countIn: null, lastResult: null })
    expect(h.attempts).toHaveLength(0)
  })

  it('keeps running when a written pitch is played off beat in the second bar', async () => {
    const h = open({ range: { fromOcc: 0, toOcc: 1 } })
    await begin(h)
    playOnTime(h, [60, 62, 64, 65, 67, 69, 71, 72])
    const nextRun = RUN + 12000

    playOnTime(h, [61, 63], [], nextRun)
    playOnTime(h, [67], [400], nextRun + 4000)
    at(h, nextRun + 8000)
    // The late G shows that the player is active, but it is still a scoring miss.
    expect(h.attempts.at(-1)).toMatchObject({ completion: 'completed', missedGroups: 8 })
    expect(ui(h)).toMatchObject({ playing: true, countIn: 4 })
  })

  it('gives a one-bar loop its second bar on the next traversal', async () => {
    const h = open({ range: LOOP })
    await begin(h)
    playOnTime(h, [60, 62, 64, 65])
    const nextRun = RUN + 8000
    playOnTime(h, [61, 63], [], nextRun)
    at(h, nextRun + 4000)
    expect(ui(h)).toMatchObject({ playing: true, countIn: 4 })
    playOnTime(h, [66], [], nextRun + 8000)
    at(h, nextRun + 12000)
    expect(ui(h)).toMatchObject({ playing: false, countIn: null })
    expect(h.attempts).toHaveLength(2)
  })

  it('stops immediately if the accompaniment output disconnects while the opening check is pending', async () => {
    const h = open({ range: LOOP, hands: 'right' })
    await begin(h)
    playOnTime(h, [60, 62, 64, 65])
    const result = ui(h).lastResult
    at(h, RUN + 11600)
    expect(h.session.engine.state.phase).toBe('completed')
    expect(ui(h).playing).toBe(true)

    h.midi.out = null
    h.midi.route({ kind: 'output-disconnected', port: { id: 'out-1' } as never })
    h.frames.flush()
    expect(ui(h)).toMatchObject({ playing: false, countIn: null, lastResult: result })
    expect(h.attempts).toHaveLength(1)
  })

  it.each([1, 2])('leaves review on the first beat of a %i-beat count-in', async (beats) => {
    const model = buildScore({ notes: [{ at: 0, midi: 60 }], bars: 1, meter: [beats, 4] })
    const h = harness(model, { range: LOOP }, { options: { mode: 'time' } })
    await begin(h)
    const run = T0 + beats * 1000
    at(h, run)
    h.tap(60)
    expect(h.strip.reviewing).toBe(true)

    at(h, run + beats * 1000)
    expect(ui(h)).toMatchObject({ countIn: beats, reviewing: false })
    expect(h.strip.reviewing).toBe(false)
  })

  it.each([0, 1000])('opening result details %i ms after the last note stops the next Repeat pass', async (delay) => {
    const h = open({ range: LOOP })
    await begin(h)
    playOnTime(h, [60, 62, 64, 65])
    const result = ui(h).lastResult!
    at(h, RUN + 3000 + delay)
    expect(ui(h).countIn).toBe(delay === 0 ? null : 4)

    h.session.openResultDetails(result.id)
    at(h, RUN + 9000)
    expect(ui(h)).toMatchObject({ countIn: null, playing: false, reviewing: true, lastResult: { id: result.id } })
    expect(h.attempts).toHaveLength(1)

    await begin(h)
    expect(ui(h)).toMatchObject({ countIn: 4, playing: true, reviewing: false, lastResult: null })
  })

  it('lets the completed full-piece pass replay a bar while its automatic tail was still playing', async () => {
    const h = open()
    await begin(h)
    playOnTime(h, [60, 62, 64, 65, 67, 69, 71, 72])
    const { id } = ui(h).lastResult!
    expect(h.session.snippetBlocked(id, 0, 'played')).toBe('Plays once the music stops.')
    h.session.openResultDetails(id)
    expect(h.session.snippetBlocked(id, 0, 'played')).toBeNull()
    expect(h.session.snippetBlocked(id, 0, 'written')).toBeNull()
    expect(h.attempts).toHaveLength(1)
    expect(ui(h).lastResult?.id).toBe(id)
  })

  it('rewinds a completed full-piece pass after its tail and keeps the result visible', async () => {
    const h = open({ range: { fromOcc: 1, toOcc: 1 } }, { options: { repeat: false } })
    await begin(h)
    playOnTime(h, [60, 62, 64, 65, 67, 69, 71, 72])
    expect(h.strip.wrappedTo).toBeNull()
    at(h, RUN + 8100)
    expect(h.strip.wrappedTo).toBe(0)
    expect(h.strip.cursor).toBe(0)
    expect(ui(h)).toMatchObject({ phase: 'completed', playing: false, reviewing: false, lastResult: { passed: true } })
    expect(h.attempts).toHaveLength(1)
  })

  it('restores review when opening result details during the zoom back in', async () => {
    const h = open({ range: LOOP })
    await begin(h)
    playOnTime(h, [60, 62, 64, 65])
    at(h, RUN + 6000)
    expect(ui(h)).toMatchObject({ countIn: 2, reviewing: false })

    h.session.openResultDetails(ui(h).lastResult!.id)
    h.frames.flush()
    expect(ui(h)).toMatchObject({ countIn: null, playing: false, reviewing: true })
    expect(h.strip.reviewing).toBe(true)
    expect(rec.cancels).toContain(RUN + 6000)
  })

  it('Repeat mode: a seek only interrupts or moves the cursor, no lead-in; Start counts in at the loop start', async () => {
    const h = open({ range: { fromOcc: 1, toOcc: 1 } })
    expect(h.session.seekPosition(melody.occurrences[0]!.start)).toBe(true)
    h.frames.flush()
    expect(ui(h).leadIn).toBe(false)
    expect(h.strip.cursor).toBe(0)
    await begin(h)
    expect(h.session.engine.timeline.groups[0]!.notes).toEqual(h.session.timeline.groups[0]!.notes)
    expect(h.session.engine.state.groupIndex).toBe(0)
    expect(h.session.engine.state.position).toEqual(melody.occurrences[1]!.start)
    expect(ui(h).countIn).toBe(4)
    h.session.pause()
    h.session.seek(0)
    h.frames.flush()
    expect(h.strip.cursor).toBe(0)
    expect(ui(h)).toMatchObject({ playing: false, range: { fromOcc: 1, toOcc: 1 } })
    await begin(h)
    expect(h.strip.countIn?.start).toBe(1)
  })

  it('the speed ladder climbs in Keep time, and the next pass counts in at the new speed', async () => {
    const ladder: LadderSettings = { goal: 1, step: 0.05 }
    const h = open({ range: LOOP, multiplier: 0.5 }, { options: { ladder, repeatTarget: 1 } })
    await begin(h)
    // Half speed: three eighth clicks in the count-in, a second apart.
    const run = T0 + 3000
    at(h, run)
    expect(h.session.engine.state.phase).toBe('running')
    playOnTime(h, [60, 62, 64, 65], [], run, 2000)
    expect(ui(h).lastResult).toMatchObject({ passed: true, ladder: { climbedTo: 0.55 } })
    at(h, run + 8000)
    expect(ui(h).multiplier).toBe(0.55)
    expect(h.session.engine.state.phase).toBe('ready')
    expect(h.session.engine.transport).toBe('strict')
    expect(ui(h).countIn).toBe(3)
    const click = 500 / 0.55
    const last = rec.clicks.slice(-3).map((c) => c.time - (run + 8000))
    last.forEach((t, k) => expect(t).toBeCloseTo(k * click, 6))
    expect(h.attempts.at(-1)?.context.multiplier).toBe(0.5)
  })

  it('Start while the climbing pass finishes counts the next pass in at the new speed', async () => {
    const ladder: LadderSettings = { goal: 1, step: 0.05 }
    const h = open({ range: LOOP, multiplier: 0.5 }, { options: { ladder, repeatTarget: 1 } })
    await begin(h)
    const run = T0 + 3000
    at(h, run)
    playOnTime(h, [60, 62, 64, 65], [], run, 2000)
    expect(ui(h).lastResult).toMatchObject({ passed: true, ladder: { climbedTo: 0.55 } })
    // The music still plays to the loop end: the learner starts the next run now.
    at(h, run + 6500)
    expect(ui(h).playing).toBe(false)
    await begin(h)
    expect(ui(h).multiplier).toBe(0.55)
    expect(h.session.engine.mode).toBe('scored')
    expect(h.session.engine.transport).toBe('strict')
    expect(h.session.engine.state.phase).toBe('ready')
    expect(ui(h).countIn).toBe(3)
    const next = run + 6500
    const beat = 1000 / 0.55
    const last = rec.clicks.slice(-3).map((c) => c.time - next)
    last.forEach((t, k) => expect(t).toBeCloseTo((k * beat) / 2, 6))
    playOnTime(h, [60, 62, 64, 65], [], next + 1.5 * beat, beat)
    expect(h.attempts.at(-1)?.context.multiplier).toBe(0.55)
    expect(h.attempts.at(-1)?.passed).toBe(true)
  })

  it('switching Keep time off mid-attempt interrupts and returns to reading at the current position', async () => {
    const h = open()
    await begin(h)
    playOnTime(h, [60, 62, 64])
    h.session.setMode('wait')
    h.frames.flush()
    expect(h.attempts.at(-1)).toMatchObject({ completion: 'interrupted', interruptReason: 'mode-change' })
    expect(h.session.engine.mode).toBe('reading')
    expect(h.session.engine.transport).toBe('accompaniment')
    // The cursor is on the third note, played just now.
    expect(h.session.engine.state.groupIndex).toBe(2)
    expect(ui(h)).toMatchObject({ mode: 'wait', playing: false, startAction: 'reading', countIn: null })
    expect(ui(h).interruption).toBeNull()
  })

  it('switching Keep time on stops reading and the next Start is a strict attempt', async () => {
    const h = open({}, { options: { mode: 'wait' } })
    await h.session.start()
    h.play(60, 62)
    expect(h.session.engine.mode).toBe('reading')
    h.session.setMode('time')
    h.frames.flush()
    expect(ui(h).playing).toBe(false)
    expect(ui(h).startAction).toBe('scored')
    await begin(h)
    expect(h.session.engine.transport).toBe('strict')
    expect(ui(h).countIn).toBe(4)
  })
})

describe('Keep time: score playback', () => {
  const duet = buildScore({
    notes: [
      { at: 0, midi: 60, hand: 'R' },
      { at: 0, midi: 48, hand: 'L' },
      { at: 1, midi: 62, hand: 'R' },
      { at: 1, midi: 50, hand: 'L' },
    ],
  })
  const settingsAtVolume = (scorePlaybackVolume = 1) =>
    testSettings({ rhythm: { ...DEFAULT_SETTINGS.rhythm, scorePlayback: true, scorePlaybackVolume } })
  const settings = settingsAtVolume()

  it.each(['both', 'right'] as const)(
    'sounds both parts with %s selected and grades human input only',
    async (hands) => {
      const h = harness(
        duet,
        { hands, multiplier: 0.5 },
        {
          options: { mode: 'time' },
          settings,
          deps: { loadMetronome: recordingMetronome(rec) },
        },
      )
      await begin(h)
      // Half speed: three eighth clicks a second apart.
      const downbeat = T0 + 3000
      at(h, downbeat - 1)
      expect(h.backend.ons()).toEqual([])
      at(h, downbeat)
      expect(h.backend.ons().map(({ note, time }) => [note, time])).toEqual([
        [48, downbeat],
        [60, downbeat],
      ])
      // Skip the first group altogether. The next paired attack stays on the clock.
      at(h, downbeat + 2000)
      expect(
        h.backend
          .ons()
          .slice(2)
          .map(({ note, time }) => [note, time]),
      ).toEqual([
        [50, downbeat + 2000],
        [62, downbeat + 2000],
      ])
      if (hands === 'both') h.tap(50, 62)
      else h.tap(62)
      expect(h.attempts.at(-1)).toMatchObject({ context: { scorePlayback: true }, missedGroups: 1, wrongAttacks: 0 })
    },
  )

  it('applies saved volume on the next Start and keeps clicking at zero score volume', async () => {
    const h = harness(
      duet,
      {},
      { options: { mode: 'time' }, settings, deps: { loadMetronome: recordingMetronome(rec) } },
    )
    await begin(h)
    at(h, RUN)
    const full = h.backend.ons().map(({ velocity }) => velocity)
    expect(full).toHaveLength(2)

    h.session.pause()
    h.session.updateSettings(settingsAtVolume(0.5))
    await begin(h)
    at(h, RUN + 4000)
    expect(
      h.backend
        .ons()
        .slice(2)
        .map(({ velocity }) => velocity),
    ).toEqual(full.map((v) => Math.round(v / 2)))

    h.session.pause()
    h.session.updateSettings(settingsAtVolume(0))
    await begin(h)
    at(h, RUN + 8000)
    expect(h.backend.ons()).toHaveLength(4)
    expect(rec.clicks.some(({ time }) => time === RUN + 8000)).toBe(true)
    expect(h.session.engine.state.phase).toBe('running')
  })

  it('switches back to the other hand mid-pass and reviews the completed pass with Playback', async () => {
    const h = harness(duet, { hands: 'right' }, { options: { mode: 'time' }, settings })
    await begin(h)
    at(h, RUN)
    h.tap(60)
    h.session.updateSettings(testSettings())
    expect(h.attempts).toHaveLength(0)
    expect(h.session.engine.state.clockStartedAt).toBe(RUN)
    expect(h.backend.calls.at(-1)?.op).toBe('cleanup')
    at(h, RUN + 1000)
    expect(h.backend.ons().map(({ note }) => note)).toEqual([48, 60, 50])
    h.tap(30)
    h.tap(62)
    expect(h.attempts.at(-1)).toMatchObject({
      context: { scorePlayback: true },
      completion: 'completed',
      wrongAttacks: 1,
    })
    expect(h.session.resultDetails()?.records.at(-1)?.id).toBe(h.attempts.at(-1)!.id)
    expect(h.session.resultDetails()?.marks.size).toBeGreaterThan(0)
  })

  it('turns Playback on mid-loop at the next notes and keeps the original downbeat and misses', async () => {
    const h = harness(duet, { range: LOOP }, { options: { mode: 'time' }, settings: testSettings() })
    await begin(h)
    at(h, RUN + 500)
    h.session.updateSettings(settings)
    h.session.updateSettings(settingsAtVolume(0.5))
    expect(h.backend.ons()).toHaveLength(0)
    expect(h.session.engine.state.clockStartedAt).toBe(RUN)
    at(h, RUN + 1000)
    expect(h.backend.ons().map(({ note, time, velocity }) => [note, time, velocity])).toEqual(
      [50, 62].map((pitch) => [pitch, RUN + 1000, Math.round(duet.notes.find((n) => n.midi === pitch)!.velocity / 2)]),
    )
    h.tap(50, 62)
    expect(h.attempts.at(-1)).toMatchObject({ context: { scorePlayback: true }, missedGroups: 1 })
    expect(h.session.resultDetails()?.marks.size).toBeGreaterThan(0)
  })

  it('honors the final switch position during the count-in without canceling a beat', async () => {
    const h = open()
    await begin(h)
    at(h, T0 + 1500)
    const cancels = rec.cancels.length
    h.session.updateSettings(settings)
    h.session.updateSettings(testSettings())
    expect(rec.cancels).toHaveLength(cancels)
    at(h, RUN)
    expect(h.session.engine.state.clockStartedAt).toBe(RUN)
    expect(h.backend.ons()).toEqual([])
    playOnTime(h, [60, 62, 64, 65, 67, 69, 71, 72])
    expect(h.attempts.at(-1)?.context.scorePlayback).toBeUndefined()
  })

  it.each([true, false])(
    'uses the latest Playback choice (%s) when browser sound finishes loading mid-pass',
    async (on) => {
      const backend = new RecordingBackend(() => T0)
      const loaded = vi.fn(() => backend)
      let finishLoad!: (audio: BrowserAudioModule) => void
      const module = new Promise<BrowserAudioModule>((resolve) => {
        finishLoad = resolve
      })
      const off = testSettings({ sound: { ...settings.sound, destination: 'browser' } })
      const h = harness(
        duet,
        {},
        { options: { mode: 'time' }, settings: off, deps: { loadBrowserAudio: () => module } },
      )
      await begin(h)
      at(h, RUN + 300)
      h.session.updateSettings({ ...off, rhythm: settings.rhythm! })
      if (!on) h.session.updateSettings(off)
      finishLoad({ createBrowserAudio: loaded } as unknown as BrowserAudioModule)
      await vi.waitFor(() => expect(loaded).toHaveBeenCalledOnce())
      expect(h.session.engine.state.clockStartedAt).toBe(RUN)
      at(h, RUN + 1000)
      expect(backend.ons().map(({ note }) => note)).toEqual(on ? [50, 62] : [])
      h.tap(50, 62)
      expect(h.attempts.at(-1)?.context.scorePlayback).toBe(on ? true : undefined)
    },
  )

  it('applies volume through Browser sound with an unverified piano output', async () => {
    const backend = new RecordingBackend(() => T0)
    const sound = { createBrowserAudio: () => backend } as unknown as BrowserAudioModule
    const h = harness(
      duet,
      {},
      {
        options: { mode: 'time' },
        settings: {
          ...settingsAtVolume(0.5),
          route: { ...settings.route, outputVerified: false, echo: 'untested' },
          sound: { ...settings.sound, destination: 'browser' },
        },
        deps: { loadBrowserAudio: async () => sound },
      },
    )
    await begin(h)
    at(h, RUN)
    const expected = [48, 60].map((pitch) => [
      pitch,
      Math.round(duet.notes.find((note) => note.midi === pitch)!.velocity / 2),
    ])
    expect(backend.ons().map(({ note, velocity }) => [note, velocity])).toEqual(expected)
    expect(h.backend.ons()).toEqual([])
  })

  it('refuses to grade against a MIDI route that can echo its own attacks', async () => {
    const h = harness(
      duet,
      {},
      {
        options: { mode: 'time' },
        settings: { ...settings, route: { ...settings.route, echo: 'echo-detected' } },
      },
    )
    expect(ui(h)).toMatchObject({ startEnabled: false, startReason: expect.stringContaining('echo-free') })
    await begin(h)
    at(h, RUN)
    expect(h.backend.ons()).toEqual([])
    h.session.updateSettings(testSettings({ route: { ...settings.route, echo: 'echo-detected' } }))
    h.frames.flush()
    expect(ui(h).startEnabled).toBe(true)
  })
})

describe('Keep time: its own metronome switch (DECISIONS P20)', () => {
  const metronome = (patch: Partial<SessionSettings['metronome']>) =>
    testSettings({ metronome: { ...DEFAULT_SETTINGS.metronome, ...patch } })

  it('keepTime off: only the count-in clicks, whatever the general switch says', async () => {
    for (const enabled of [false, true]) {
      rec = { clicks: [], cancels: [] }
      const h = open({}, { settings: metronome({ enabled, keepTime: false }) })
      await begin(h)
      at(h, RUN)
      expect(h.session.engine.state.phase).toBe('running')
      at(h, RUN + 3500)
      expect(rec.clicks.map((c) => c.time)).toEqual([1000, 2000, 3000, 4000])
      h.session.dispose()
    }
  })

  it('ordinary reading follows the general switch only', async () => {
    const reading = async (enabled: boolean, keepTime: boolean): Promise<number> => {
      rec = { clicks: [], cancels: [] }
      const h = open({}, { options: { mode: 'wait' }, settings: metronome({ enabled, keepTime }) })
      expect(ui(h).metronomeScope).toBe('general')
      await begin(h)
      expect(h.session.engine.mode).toBe('reading')
      h.play(60, 62, 64, 65)
      h.step(1000)
      h.session.dispose()
      return rec.clicks.length
    }
    expect(await reading(true, false)).toBeGreaterThan(0)
    expect(await reading(false, true)).toBe(0)
  })

  it('switching it off during the count-in keeps the count-in clicks; the attempt is then silent', async () => {
    const h = open()
    await begin(h)
    at(h, 2500)
    const before = rec.clicks.length
    h.session.updateSettings(metronome({ keepTime: false }))
    expect(rec.cancels.at(-1)).toBe(2500)
    // The beats still to come are clicked again after the sink's cancel.
    expect(rec.clicks.slice(before)).toEqual([
      { time: 3000, accent: false },
      { time: 4000, accent: false },
    ])
    expect(ui(h).countIn).toBe(3)
    at(h, RUN)
    expect(h.session.engine.state.phase).toBe('running')
    at(h, RUN + 3500)
    expect(rec.clicks.filter((c) => c.time >= RUN)).toEqual([])
  })

  it('switching it on during the count-in does not click the count-in twice', async () => {
    const h = open({}, { settings: metronome({ keepTime: false }) })
    await begin(h)
    at(h, 2500)
    h.session.updateSettings(metronome({ keepTime: true }))
    at(h, RUN + 500)
    expect(rec.clicks.filter((c) => c.time < RUN).map((c) => c.time)).toEqual([1000, 2000, 3000, 4000])
    expect(rec.clicks.filter((c) => c.time >= RUN)[0]).toEqual({ time: RUN, accent: true })
  })

  it('switching it off, on and off mid-attempt stops and resumes the clicks', async () => {
    const h = open()
    await begin(h)
    at(h, RUN + 1500)
    expect(rec.clicks.some((c) => c.time === RUN + 1000)).toBe(true)
    h.session.updateSettings(metronome({ keepTime: false }))
    expect(rec.cancels.at(-1)).toBe(RUN + 1500)
    let n = rec.clicks.length
    at(h, RUN + 2500)
    expect(rec.clicks.length).toBe(n)
    h.session.updateSettings(metronome({ keepTime: true }))
    at(h, RUN + 3500)
    expect(rec.clicks.slice(n).map((c) => c.time)).toContain(RUN + 3000)
    h.session.updateSettings(metronome({ keepTime: false }))
    n = rec.clicks.length
    at(h, RUN + 3900)
    expect(rec.clicks.length).toBe(n)
    // The attempt itself is untouched: still running and judged against the beat.
    expect(h.session.engine.state.phase).toBe('running')
  })

  it('ui.metronomeScope: Keep time’s own switch, else the general one', () => {
    const h = open()
    expect(ui(h)).toMatchObject({ mode: 'time', metronomeScope: 'keepTime', metronomeMuted: false })
    h.session.setSelection({ hands: 'right' })
    h.frames.flush()
    expect(ui(h).metronomeScope).toBe('keepTime')
    h.session.setMode('listen')
    h.frames.flush()
    expect(ui(h)).toMatchObject({ hands: 'right', metronomeScope: 'general', metronomeMuted: false })
    h.session.setMode('time')
    h.frames.flush()
    expect(ui(h).metronomeScope).toBe('keepTime')
    h.session.setMode('wait')
    h.frames.flush()
    expect(ui(h)).toMatchObject({ mode: 'wait', metronomeScope: 'general' })
    h.session.setMode('follow')
    h.frames.flush()
    expect(ui(h)).toMatchObject({ mode: 'follow', metronomeScope: 'general', metronomeMuted: false })
  })
})

describe('Start unlocks audio inside the tap (DECISIONS P20)', () => {
  beforeEach(() => resetSharedAudioContext())

  it('a Keep time Start creates the shared AudioContext synchronously, even with both switches off', () => {
    const h = open({}, { settings: testSettings({ metronome: { ...DEFAULT_SETTINGS.metronome, keepTime: false } }) })
    vi.stubGlobal('AudioContext', FakeAudioContext)
    try {
      const run = h.session.start()
      expect(existingAudioContext()).not.toBeNull()
      return run
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('a reading Start with the general switch on creates it synchronously', () => {
    const h = open(
      {},
      {
        options: { mode: 'wait' },
        settings: testSettings({ metronome: { ...DEFAULT_SETTINGS.metronome, enabled: true } }),
      },
    )
    vi.stubGlobal('AudioContext', FakeAudioContext)
    try {
      const run = h.session.start()
      expect(existingAudioContext()).not.toBeNull()
      return run
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('a Start that wants no click creates none (MIDI-only reading)', async () => {
    const h = open({}, { options: { mode: 'wait' } })
    vi.stubGlobal('AudioContext', FakeAudioContext)
    try {
      await begin(h)
      expect(h.session.engine.mode).toBe('reading')
      expect(existingAudioContext()).toBeNull()
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('never throws without Web Audio, and does nothing when the app reports none', async () => {
    const h = open()
    expect(() => void h.session.start()).not.toThrow()
    await h.session.start()
    const off = harness(
      melody,
      {},
      { options: { mode: 'time' }, deps: { loadMetronome: recordingMetronome(rec), hasWebAudio: () => false } },
    )
    vi.stubGlobal('AudioContext', FakeAudioContext)
    try {
      void off.session.start()
      expect(existingAudioContext()).toBeNull()
    } finally {
      vi.unstubAllGlobals()
    }
  })
})
