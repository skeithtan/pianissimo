// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act } from 'preact/test-utils'
import { resetFeaturesForTests } from '../../app/features'
import { getMidiService, resetServicesForTests } from '../../app/services'
import { resetAppStateForTests, settings } from '../../app/state'
import { FakeAccess, FakeInput, fakeNavigator } from '../../core/midi/fakeWebMidi'
import { DELAY_CLICKS } from '../../core/playback/soundDelay'
import { byText, click, mount, type Mounted } from '../shared/testing'
import { SoundDelaySetting } from './SoundDelaySetting'
import { ALL_FEATURES } from './testkit'

const audio = vi.hoisted(() => ({ clicks: [] as number[], canceled: 0 }))
vi.mock('../../core/playback/webaudio/metronomeOutput', () => ({
  metronomeAudioOutput: () => ({ context: { state: 'running' }, deviceSelected: false }),
}))
vi.mock('../../core/playback/lazy', () => ({
  loadWebAudioMetronome: async () => ({
    WebAudioMetronome: class {
      click(time: number): void {
        audio.clicks.push(time)
      }
      cancel(): void {
        audio.canceled++
      }
    },
  }),
}))

let view: Mounted | null = null
let piano: FakeInput
beforeEach(async () => {
  resetAppStateForTests()
  resetFeaturesForTests(ALL_FEATURES)
  audio.clicks = []
  audio.canceled = 0
  const access = new FakeAccess()
  piano = access.addInput(new FakeInput('in-1', 'Digital Piano'))
  resetServicesForTests({ navigator: fakeNavigator(access) })
  await getMidiService().connect()
  getMidiService().selectInput('in-1')
  vi.useFakeTimers()
  view = mount(<SoundDelaySetting />)
})
afterEach(() => {
  view?.unmount()
  view = null
  vi.useRealTimers()
  resetServicesForTests()
  resetFeaturesForTests()
  resetAppStateForTests()
})

const button = (text: string) => byText(view!.container, text, 'button span')!.closest('button')!
async function start(): Promise<void> {
  click(button('Measure the delay'))
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0)
  })
}

describe('<SoundDelaySetting>', () => {
  it('measures the delay from taps on the piano, keeps it, and can forget it', async () => {
    await start()
    expect(audio.clicks).toHaveLength(DELAY_CLICKS)
    await act(async () => {
      for (const time of audio.clicks) {
        await vi.advanceTimersByTimeAsync(time + 90 - performance.now())
        piano.emit([0x90, 60, 80], time + 90)
      }
    })
    expect(view!.container.textContent).toContain(`${DELAY_CLICKS}/${DELAY_CLICKS}`)
    await act(async () => {
      await vi.runAllTimersAsync()
    })
    expect(settings.value.rhythm.delayMs).toBe(90)
    expect(view!.container.textContent).toContain('Keep time allows for 90 ms.')
    click(button('Reset'))
    expect(settings.value.rhythm.delayMs).toBe(0)
  })

  it('says so when nobody tapped, and Cancel stops the clicks', async () => {
    await start()
    await act(async () => {
      await vi.runAllTimersAsync()
    })
    expect(view!.container.textContent).toContain('Too few taps')
    expect(settings.value.rhythm.delayMs).toBe(0)
    await start()
    const before = audio.canceled
    click(button('Cancel'))
    expect(audio.canceled).toBe(before + 1)
    expect(button('Measure the delay')).toBeTruthy()
  })
})
