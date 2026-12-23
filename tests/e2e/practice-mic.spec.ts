/**
 * Follow through the microphone (P15, P43, U197). The real AudioWorklet, listener worker and session run
 * without MIDI or a Settings visit. Only the microphone is replaced: `getUserMedia` returns a stream
 * that plays a synthesized performance of the seeded piece, with a stop in the middle and the first bar
 * played once more at the end, so the view has something to follow, to wait for and to go back to.
 */
import { expect, test, type Page } from '../browser-test'
import { buildTimeline } from '../../src/core/engine'
import { renderNotes, type PlayedNote } from '../../src/core/hearing/testkit'
import { DEFAULT_SETTINGS } from '../../src/core/model/settings'
import { lt } from '../../src/core/music/rational'
import { importFixture } from '../unit/import/fixtures'
import { chooseMode, openFooterMenu, openSeededPractice, seedPiece } from './practice-helpers'

const SAMPLE_RATE = 48000
/** Seconds of silence before the first note, between two notes, and of the stop before the second bar. */
const LEAD = 3
const STEP = 0.8
const STOP = 4

declare global {
  interface Window {
    /** `performance.now()` when the fake microphone began to play. */
    __micStartedAt?: number
  }
}

interface Performance {
  /** Base64 16-bit PCM. */
  readonly pcm: string
  /** Bar of each note of the score (0-based). */
  readonly bars: number[]
  /** When the second bar begins, and the first one once more (seconds). */
  readonly second: number
  readonly again: number
}

async function playing(): Promise<Performance> {
  const { model } = (await importFixture('two-hands.musicxml')).package
  const { groups } = buildTimeline(model, { hands: 'both', range: null, multiplier: 1 })
  const line = model.occurrences[1]!.start
  const first = groups.filter((g) => lt(g.position, line))
  const notes: PlayedNote[] = []
  let at = LEAD
  const strike = (g: (typeof groups)[number]) => {
    for (const midi of g.pitches) notes.push({ midi, start: at, end: at + STEP, velocity: 0.7 })
    at += STEP
  }
  first.forEach(strike)
  const second = (at += STOP)
  groups.slice(first.length).forEach(strike)
  const again = (at += 1)
  first.forEach(strike)
  const audio = renderNotes(notes, { sampleRate: SAMPLE_RATE, tail: 6 })
  const pcm = Int16Array.from(audio, (v) => Math.max(-32768, Math.min(32767, Math.round(v * 32767))))
  return {
    pcm: Buffer.from(pcm.buffer).toString('base64'),
    bars: groups.reduce<number[]>((bars, g) => {
      for (const n of g.notes) bars[n] = lt(g.position, line) ? 0 : 1
      return bars
    }, []),
    second,
    again,
  }
}

/**
 * Replaces the microphone with a stream playing `pcm` from the moment it is asked for. The audio
 * context behind it is started at the first click or key press, as browsers that only start
 * audio on a user gesture require.
 */
async function installFakeMicrophone(page: Page, pcm: string): Promise<void> {
  await page.addInitScript(
    ({ pcm, sampleRate }) => {
      const bytes = Uint8Array.from(atob(pcm), (c) => c.charCodeAt(0))
      const samples = new Int16Array(bytes.buffer)
      let ctx: AudioContext | null = null
      const wake = (): AudioContext => {
        ctx ??= new AudioContext({ sampleRate })
        void ctx.resume().catch(() => undefined)
        return ctx
      }
      for (const type of ['pointerdown', 'mousedown', 'click', 'keydown']) document.addEventListener(type, wake, true)
      const getUserMedia = async (): Promise<MediaStream> => {
        const ctx = wake()
        const buffer = ctx.createBuffer(1, samples.length, sampleRate)
        const channel = buffer.getChannelData(0)
        for (let i = 0; i < samples.length; i++) channel[i] = samples[i]! / 32768
        const source = ctx.createBufferSource()
        source.buffer = buffer
        const out = ctx.createMediaStreamDestination()
        source.connect(out)
        source.start()
        window.__micStartedAt = performance.now()
        return out.stream
      }
      // On the prototype and on the object: engines differ in where the method is looked up.
      for (const target of [MediaDevices.prototype, navigator.mediaDevices]) {
        Object.defineProperty(target, 'getUserMedia', { configurable: true, writable: true, value: getUserMedia })
      }
    },
    { pcm, sampleRate: SAMPLE_RATE },
  )
}

interface Snapshot {
  /** Seconds of the performance the fake microphone has played. */
  readonly heard: number
  /** The bar whose notes are around the middle of the stage. */
  readonly bar: number
}

function snapshot(page: Page, bars: readonly number[]): Promise<Snapshot> {
  return page.evaluate((bars) => {
    const stage = document.querySelector('.pn-strip')!.getBoundingClientRect()
    const xs: number[][] = [[], []]
    for (const el of document.querySelectorAll('.pn-music [data-n]')) {
      const bar = bars[Number((el.getAttribute('data-n') ?? '').split(' ')[0])]
      const box = el.getBoundingClientRect()
      if (bar !== undefined && box.width > 0) xs[bar]!.push(box.x + box.width / 2)
    }
    const off = xs.map((x) => Math.abs((Math.min(...x) + Math.max(...x)) / 2 - (stage.x + stage.width / 2)))
    return {
      heard: window.__micStartedAt === undefined ? -1 : (performance.now() - window.__micStartedAt) / 1000,
      bar: off[0]! < off[1]! ? 0 : 1,
    }
  }, bars)
}

/** For polls whose sample time matters: every 100 ms, not Playwright's default back-off to one a second. */
const OFTEN = { timeout: 20_000, intervals: [100] }

test('the bar being played is in the middle, with no cursor: on, through a stop, and back', async ({ page }) => {
  test.setTimeout(120_000)
  const { pcm, bars, second, again } = await playing()
  await installFakeMicrophone(page, pcm)
  // No MIDI anywhere and the default settings (the metronome on, to check it stays silent): the
  // microphone stands in for the piano without a visit to Settings.
  await seedPiece(page, { metronome: { ...DEFAULT_SETTINGS.metronome, enabled: true } })
  await openSeededPractice(page)
  await chooseMode(page, 'Follow')
  const menu = await openFooterMenu(page)
  await expect(menu.getByText('Silent while the microphone follows.')).toBeVisible()
  await page.keyboard.press('Escape')
  const start = page.getByRole('button', { name: 'Start', exact: true })
  await expect(start).toBeEnabled()
  await start.click()
  await expect(page.getByRole('status').filter({ hasText: 'Following through the microphone.' })).toBeVisible()
  await expect(page.locator('.pn-cursor-bar')).toHaveCSS('opacity', '0')
  await expect(page.locator('.pn-music .pn-target')).toHaveCount(0)

  let now = await snapshot(page, bars)
  const take = async (): Promise<Snapshot> => (now = await snapshot(page, bars))
  expect(now.bar).toBe(0)

  // The player stops with the keys held: the view waits, and goes on with the first note of the bar.
  await expect.poll(async () => (await take()).bar, OFTEN).toBe(1)
  expect(now.heard).toBeGreaterThan(second)
  expect(now.heard).toBeLessThan(second + 1.5)
  // Back to the beginning: within a few notes.
  await expect.poll(async () => (await take()).bar, OFTEN).toBe(0)
  expect(now.heard).toBeGreaterThan(again)
  expect(now.heard).toBeLessThan(again + 4 * STEP)
})
