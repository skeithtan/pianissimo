/**
 * The microphone in Follow (DECISIONS P15, P16, P22, P43): the session opens it on Start, hands the
 * keys it hears to the follower, and closes it when Follow is left. Only without a piano: with one,
 * Follow follows its keys (P37).
 */
import { describe, expect, it } from 'vitest'
import { END_REST_MS, type HeardStrike } from '../../core/engine'
import { buildScore } from '../../core/engine/testkit'
import type { PracticeMode } from '../../core/model/practice'
import { DEFAULT_SETTINGS } from '../../core/model/settings'
import type { ScoreModel } from '../../core/model/score'
import { KEYS, KEY_LOW } from '../../core/tracking/tracker'
import { harness, testSettings, type Harness } from './testkit'
import type { MetronomeModule } from '../../core/playback'
import { FakeAudioContext } from '../../core/playback/fakeWebAudio'
import { resetSharedAudioContext, sharedAudioContext } from '../../core/playback/webaudio/context'
import type { Selection } from './selection'
import type { MicListenerLike, SessionDeps } from './types'

// Quarter = 60: one quarter (a quarter of a whole note) per second; group k at k/4.
const melody = buildScore({
  notes: [60, 62, 64, 65, 67, 69, 71, 72].map((midi, at) => ({ at, midi })),
  bars: 2,
})

// The left hand plays on the off-beats: its groups are at 1/8, 3/8, … (DECISIONS P22).
const offBeats = buildScore({
  notes: [
    ...[60, 62, 64, 65].map((midi, at) => ({ at, midi })),
    ...[48, 50, 52, 53].map((midi, at) => ({ at: at + 0.5, midi, hand: 'L' as const })),
  ],
  bars: 2,
})

class FakeMic implements MicListenerLike {
  calls: string[] = []
  disposed = false
  fail: Error | null = null
  constructor(
    readonly onStrike: (strike: HeardStrike) => void,
    readonly onLost: (reason: string) => void,
    readonly now: () => number,
  ) {}
  async start(): Promise<void> {
    this.calls.push('start')
    if (this.fail) throw this.fail
  }
  pause(): void {
    this.calls.push('pause')
  }
  resume(): void {
    this.calls.push('resume')
  }
  dispose(): void {
    this.disposed = true
    this.calls.push('dispose')
  }
  /** The listener is fairly sure of these keys, and of no other. */
  hear(...keys: number[]): void {
    const odds = new Float32Array(KEYS).fill(-3)
    for (const k of keys) odds[k - KEY_LOW] = 8 // a note heard clearly
    this.onStrike({ time: this.now(), odds, more: false })
  }
}

function micHarness(
  model: ScoreModel = melody,
  opts: {
    piano?: boolean
    fail?: Error
    supported?: boolean
    selection?: Partial<Selection>
    mode?: PracticeMode
  } = {},
) {
  const mics: FakeMic[] = []
  const h: Harness = harness(model, opts.selection ?? {}, {
    options: { mode: opts.mode ?? 'wait' },
    deps: {
      createMicListener: (onStrike, onLost) => {
        const mic = new FakeMic(onStrike, onLost, h.clock.clock)
        if (opts.fail) mic.fail = opts.fail
        mics.push(mic)
        return mic
      },
      micSupported: () => opts.supported ?? true,
    },
  })
  if (!opts.piano) h.session.setInputAvailable(false)
  /** Strikes heard half a second apart. */
  const hear = (...notes: number[]) => {
    for (const n of notes) {
      h.step(500)
      mics[mics.length - 1]!.hear(n)
      h.frames.flush()
    }
  }
  return { h, mics, mic: () => mics[mics.length - 1]!, hear }
}

async function follow(h: Harness): Promise<void> {
  h.session.setMode('follow')
  await h.session.start()
  h.frames.flush()
}

describe('Follow through the microphone', () => {
  it('Start opens the microphone and follows what it hears', async () => {
    const { h, mics, mic, hear } = micHarness()
    await follow(h)
    expect(mics.length).toBe(1)
    expect(mic().calls).toEqual(['start', 'resume'])
    expect(h.session.ui.get()).toMatchObject({ playing: true, micStatus: 'Following through the microphone.' })
    expect(h.strip).toMatchObject({ cursor: 0, targets: [], barView: true })
    hear(60, 62)
    expect(h.strip.cursor).toBe(0.25)
    // Nothing heard: nothing moves.
    h.step(20000)
    expect(h.strip.cursor).toBe(0.25)
    mic().hear()
    h.step(500)
    expect(h.strip.cursor).toBe(0.25)
    // Notes left out, then back to the beginning.
    hear(69, 71)
    expect(h.strip.cursor).toBe(1.5)
    hear(60, 62)
    h.step(200)
    expect(h.strip.cursor).toBe(0.25)
    // The tempo of what a microphone hears is not judged.
    expect(h.strip.timingCue).toBeNull()
    expect(h.strip.timingCalls.every((c) => c.direction === null)).toBe(true)
  })

  it('silence after the end rewinds the piece and pauses the microphone', async () => {
    const { h, mic, hear } = micHarness()
    await follow(h)
    hear(69, 71, 72)
    h.step(END_REST_MS + 100)
    expect(h.session.ui.get()).toMatchObject({ playing: false, phase: 'completed' })
    expect(h.strip).toMatchObject({ wrappedTo: 0, cursor: 0 })
    expect(mic().calls.at(-1)).toBe('pause')
  })

  it('what is heard while paused moves nothing; Start listens again; a seek goes there', async () => {
    const { h, mic, hear } = micHarness()
    await follow(h)
    hear(60, 62)
    h.session.pause()
    expect(mic().calls.at(-1)).toBe('pause')
    hear(64)
    expect(h.strip.cursor).toBe(0.25)
    await h.session.start()
    expect(mic().calls).toEqual(['start', 'resume', 'pause', 'resume'])
    h.session.seek(1)
    h.frames.flush()
    expect(h.strip.cursor).toBe(1)
    expect(h.session.ui.get().playing).toBe(true)
    hear(67, 69)
    expect(h.strip.cursor).toBe(1.25)
  })

  it('a new speed or new hands: the same microphone goes on, from the same place', async () => {
    const { h, mics, mic, hear } = micHarness()
    await follow(h)
    hear(60, 62)
    h.session.setSelection({ hands: 'both', multiplier: 0.8 })
    expect(h.session.ui.get().playing).toBe(true)
    hear(64)
    expect(h.strip.cursor).toBe(0.5)
    h.session.setSelection({ hands: 'right', multiplier: 0.8 })
    await h.session.start()
    h.frames.flush()
    expect(mics.length).toBe(1)
    expect(mic().disposed).toBe(false)
    expect(h.session.ui.get()).toMatchObject({ playing: true, micStatus: 'Following through the microphone.' })
    hear(65, 67)
    expect(h.strip.cursor).toBe(1)
    h.session.setMode('wait')
    expect(mic().disposed).toBe(true)
  })

  it.each(['listen', 'wait', 'time'] as const)('changing to %s closes the microphone', async (mode) => {
    const { h, mic, hear } = micHarness()
    await follow(h)
    hear(60, 62)
    h.session.setMode(mode)
    expect(mic().disposed).toBe(true)
    expect(h.session.ui.get()).toMatchObject({ mode, playing: false, micStatus: null })
    // A late word from it changes nothing.
    hear(65)
    mic().onLost('gone')
    h.step(1000)
    expect(h.strip.cursor).toBeCloseTo(0.5)
    expect(h.session.ui.get()).toMatchObject({ mode, playing: false, micStatus: null })
  })

  it('changing mode while the microphone opens closes it once it has, and the new mode starts without it', async () => {
    const opened: (() => void)[] = []
    const { h, mics, mic } = micHarness()
    h.session.setMode('follow')
    const start = FakeMic.prototype.start
    FakeMic.prototype.start = async function (this: FakeMic) {
      this.calls.push('start')
      await new Promise<void>((resolve) => opened.push(resolve))
    }
    try {
      const first = h.session.start()
      await Promise.resolve()
      await Promise.resolve()
      expect(mics).toHaveLength(1)
      expect(h.session.ui.get().micStatus).toBe('Starting the microphone…')
      h.session.setMode('wait')
      expect(mic().disposed).toBe(true)
      expect(h.session.ui.get()).toMatchObject({ mode: 'wait', micStatus: null })
      // The browser still asks for the microphone: Start here does not wait for the answer.
      h.session.setInputAvailable(true)
      await h.session.start()
      h.frames.flush()
      expect(h.session.ui.get()).toMatchObject({ mode: 'wait', activity: 'reading', playing: true })
      opened.forEach((resolve) => resolve())
      await first
      h.frames.flush()
      expect(mics).toHaveLength(1)
      expect(mic().calls).not.toContain('resume')
      expect(h.session.ui.get()).toMatchObject({ mode: 'wait', playing: true, micStatus: null })
    } finally {
      FakeMic.prototype.start = start
    }
  })

  it('back to Follow while the first microphone still opens: only the new one is used', async () => {
    const opened: (() => void)[] = []
    const { h, mics, mic } = micHarness()
    h.session.setMode('follow')
    const start = FakeMic.prototype.start
    FakeMic.prototype.start = async function (this: FakeMic) {
      this.calls.push('start')
      await new Promise<void>((resolve) => opened.push(resolve))
    }
    try {
      const first = h.session.start()
      await Promise.resolve()
      await Promise.resolve()
      h.session.setMode('listen')
      h.session.setMode('follow')
      const second = h.session.start()
      await Promise.resolve()
      await Promise.resolve()
      expect(mics).toHaveLength(2)
      opened.forEach((resolve) => resolve())
      await Promise.all([first, second])
      h.frames.flush()
      expect(mics[0]!.disposed).toBe(true)
      expect(mics[0]!.calls).not.toContain('resume')
      expect(mic().calls).toEqual(['start', 'resume'])
      expect(h.session.ui.get()).toMatchObject({ mode: 'follow', playing: true })
    } finally {
      FakeMic.prototype.start = start
    }
  })

  it('with a piano connected Follow follows its keys and never opens the microphone (P37)', async () => {
    const { h, mics } = micHarness(melody, { piano: true, mode: 'follow' })
    expect(h.session.ui.get()).toMatchObject({ follow: 'piano', pianoConnected: true, micSupported: true })
    await h.session.start()
    h.tap(60)
    h.step(500)
    h.tap(62)
    expect(h.strip.cursor).toBe(0.25)
    expect(mics).toHaveLength(0)
  })

  it('a microphone that cannot start leaves Follow stopped with the reason', async () => {
    const { h, mic } = micHarness(melody, { fail: new Error('Microphone access was not allowed.') })
    await follow(h)
    expect(h.session.ui.get().playing).toBe(false)
    expect(h.session.ui.get().micStatus).toBe('Microphone access was not allowed.')
    expect(mic().disposed).toBe(true)
    h.session.setMode('wait')
    expect(h.session.ui.get().micStatus).toBeNull()
  })

  it('without a piano Follow uses the microphone (P22)', async () => {
    const { h, mics, hear } = micHarness(melody, { mode: 'follow' })
    expect(h.session.ui.get()).toMatchObject({
      mode: 'follow',
      hands: 'both',
      follow: 'mic',
      pianoConnected: false,
      micSupported: true,
      startAction: 'play',
      startEnabled: true,
      startReason: null,
      metronomeMuted: true,
    })
    await h.session.start()
    h.frames.flush()
    expect(mics.length).toBe(1)
    expect(h.session.ui.get()).toMatchObject({ playing: true, micStatus: 'Following through the microphone.' })
    hear(60, 62)
    expect(h.strip.cursor).toBe(0.25)
  })

  it.each([
    ['wait', 'reading', 'Wait needs a connected piano.'],
    ['time', 'scored', 'Keep time needs a connected piano.'],
  ] as const)(
    'without a piano %s stays chosen and blocked, whatever the microphone can do',
    async (mode, action, reason) => {
      const { h, mics } = micHarness(melody, { piano: true, mode })
      const saves = h.saves.length
      h.session.setInputAvailable(false)
      expect(h.session.ui.get()).toMatchObject({
        mode,
        hands: 'both',
        startAction: action,
        startEnabled: false,
        startReason: reason,
      })
      await h.session.start()
      h.frames.flush()
      expect(mics).toHaveLength(0)
      h.session.setSelection({ hands: 'right' })
      h.session.setInputAvailable(true)
      expect(h.session.ui.get()).toMatchObject({ mode, hands: 'right', playing: false, startReason: null })
      expect(h.saves.slice(saves).some((s) => s.patch.mode !== undefined)).toBe(false)
    },
  )

  it('no piano and no microphone: Follow says it needs one of the two; Listen still plays', async () => {
    const { h } = micHarness(melody, { supported: false, mode: 'follow' })
    h.session.setInputAvailable(false)
    expect(h.session.ui.get()).toMatchObject({
      mode: 'follow',
      hands: 'both',
      micSupported: false,
      follow: 'piano',
      startAction: 'play',
      startEnabled: false,
      startReason: 'Follow needs a connected piano or a microphone.',
    })
    h.session.setMode('listen')
    expect(h.session.ui.get()).toMatchObject({ mode: 'listen', startAction: 'listen', startEnabled: true })
    await h.session.start()
    h.frames.flush()
    expect(h.session.ui.get().playing).toBe(true)
  })

  it('one hand with the microphone follows that hand only and plays nothing (DECISIONS P22)', async () => {
    const { h, hear } = micHarness(offBeats, { selection: { hands: 'left' }, mode: 'follow' })
    expect(h.session.ui.get()).toMatchObject({ mode: 'follow', startEnabled: true, hands: 'left' })
    await h.session.start()
    h.frames.flush()
    expect(h.session.ui.get().playing).toBe(true)
    expect(h.strip.cursor).toBe(0.125)
    hear(48, 50)
    expect(h.strip.cursor).toBe(0.375)
    h.step(4000)
    // No accompaniment: the right hand is never sent to the piano.
    expect(h.backend.ons()).toEqual([])
    expect(h.session.ui.get().metronomeMuted).toBe(true)
  })

  it('one hand with the microphone needs no verified output', () => {
    const { h } = micHarness(offBeats, { selection: { hands: 'right' } })
    h.session.updateSettings({ ...testSettings(), route: { ...DEFAULT_SETTINGS.route } })
    h.session.setMode('follow')
    expect(h.session.ui.get()).toMatchObject({ startAction: 'play', startEnabled: true, follow: 'mic' })
    h.session.setInputAvailable(true)
    expect(h.session.ui.get()).toMatchObject({ startEnabled: false, otherHand: { piano: true } })
  })

  it('a piano connecting while the microphone follows pauses it; Start follows the piano from there', async () => {
    const { h, mics, mic, hear } = micHarness(melody, { mode: 'follow' })
    await h.session.start()
    hear(60, 62)
    h.session.setInputAvailable(true)
    expect(mic().disposed).toBe(true)
    expect(h.session.ui.get()).toMatchObject({ mode: 'follow', playing: false, follow: 'piano', micStatus: null })
    await h.session.start()
    h.frames.flush()
    expect(mics.length).toBe(1)
    h.tap(64)
    h.step(500)
    h.tap(65)
    expect(h.strip.cursor).toBe(0.75)
  })

  it('a piano unplugged while Follow follows it pauses; Start opens the microphone', async () => {
    const { h, mics, mic, hear } = micHarness(melody, { piano: true })
    await follow(h)
    h.tap(60)
    h.frames.flush()
    h.midi.route({ kind: 'input-disconnected', port: { id: 'in-1', name: 'Piano' } as never })
    h.session.setInputAvailable(false)
    expect(h.session.ui.get()).toMatchObject({ playing: false, mode: 'follow', follow: 'mic' })
    expect(mics.length).toBe(0)
    await h.session.start()
    h.frames.flush()
    expect(mics.length).toBe(1)
    expect(h.strip.cursor).toBe(0.25)
    mic().hear(62)
    hear(64)
    expect(h.strip.cursor).toBe(0.5)
    expect(h.session.ui.get().playing).toBe(true)
  })

  it('a piano unplugged while the microphone follows does not pause', async () => {
    const { h } = micHarness()
    await follow(h)
    h.midi.route({ kind: 'input-disconnected', port: { id: 'in-1', name: 'Piano' } as never })
    expect(h.session.ui.get().playing).toBe(true)
  })

  it('a microphone that stops by itself pauses Follow with the reason; Start opens it again', async () => {
    const { h, mics, mic, hear } = micHarness()
    await follow(h)
    hear(60, 62)
    mic().onLost('The microphone stopped. Press Start to listen again.')
    expect(mic().disposed).toBe(true)
    let ui = h.session.ui.get()
    expect(ui.playing).toBe(false)
    expect(ui.mode).toBe('follow')
    expect(ui.micStatus).toBe('The microphone stopped. Press Start to listen again.')
    // A late word from the closed microphone changes nothing.
    hear(64)
    mics[0]!.onLost('again')
    h.frames.flush()
    expect(h.strip.cursor).toBe(0.25)
    expect(h.session.ui.get().micStatus).toBe('The microphone stopped. Press Start to listen again.')
    await h.session.start()
    h.frames.flush()
    expect(mics.length).toBe(2)
    ui = h.session.ui.get()
    expect(ui.playing).toBe(true)
    expect(ui.micStatus).toBe('Following through the microphone.')
    hear(64)
    expect(h.strip.cursor).toBe(0.5)
  })

  it('ui.metronomeMuted: only in Follow with the microphone following (DECISIONS P16, P20)', () => {
    const { h } = micHarness()
    expect(h.session.ui.get()).toMatchObject({ mode: 'wait', metronomeMuted: false, metronomeScope: 'general' })
    h.session.setMode('follow')
    h.frames.flush()
    expect(h.session.ui.get()).toMatchObject({ mode: 'follow', metronomeMuted: true, metronomeScope: 'general' })
    // One hand: the microphone follows that hand and the app plays nothing (P22).
    h.session.setSelection({ hands: 'right' })
    h.frames.flush()
    expect(h.session.ui.get()).toMatchObject({ mode: 'follow', metronomeMuted: true })
    h.session.setInputAvailable(true)
    h.frames.flush()
    expect(h.session.ui.get()).toMatchObject({ mode: 'follow', metronomeMuted: false })
    h.session.setInputAvailable(false)
    for (const mode of ['listen', 'wait', 'time'] as const) {
      h.session.setMode(mode)
      h.frames.flush()
      expect(h.session.ui.get()).toMatchObject({ mode, metronomeMuted: false })
    }
  })

  it('the metronome is silent while the microphone follows', async () => {
    const clicks: number[] = []
    const mics: FakeMic[] = []
    const base = testSettings()
    const settings = { ...base, metronome: { ...base.metronome, enabled: true } }
    class WebAudioMetronome {
      click(time: number): void {
        clicks.push(time)
      }
      cancel(): void {}
      setVolume(): void {}
      dispose(): void {}
    }
    const deps: Partial<SessionDeps> = {
      createMicListener: (onStrike, onLost) => {
        const mic = new FakeMic(onStrike, onLost, () => h.clock.now)
        mics.push(mic)
        return mic
      },
      loadMetronome: async () => ({ WebAudioMetronome }) as unknown as MetronomeModule,
    }
    resetSharedAudioContext()
    sharedAudioContext(() => new FakeAudioContext() as unknown as AudioContext)
    let h!: Harness
    try {
      h = harness(melody, {}, { settings, deps })
      h.session.setInputAvailable(false)
      await follow(h)
      // The clicks would come out of the device beside its own microphone.
      for (const n of [60, 62, 64, 65]) {
        mics[0]!.hear(n)
        h.step(1000)
      }
      expect(clicks).toEqual([])
      // Following the piano instead (it pauses), it clicks.
      h.session.setInputAvailable(true)
      await h.session.start()
      h.tap(67)
      h.step(1000)
      h.tap(69)
      h.step(1000)
      expect(clicks.length).toBeGreaterThan(0)
    } finally {
      resetSharedAudioContext()
    }
  })

  it('MIDI presses move nothing while the microphone follows (DECISIONS P22)', async () => {
    const { h, hear } = micHarness()
    await follow(h)
    h.tap(60, 62, 64)
    h.step(3000)
    expect(h.strip.cursor).toBe(0)
    hear(60, 62)
    expect(h.strip.cursor).toBe(0.25)
  })
})
