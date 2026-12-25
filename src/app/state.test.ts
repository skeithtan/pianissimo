import { effect } from '@preact/signals'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS, TREBLE_PRESET, type AppSettings, type PersistentLabelSettings } from '../core/model/settings'
import {
  MAX_NOTICES,
  SETTINGS_SAVE_DEBOUNCE_MS,
  applyLabelSettings,
  beginSettingsLoad,
  connectionStatus,
  dismissNotice,
  flushSettings,
  notices,
  onBeforeApplyLabels,
  pushNotice,
  resetAppStateForTests,
  setConnectionStatus,
  setSettingsPersistence,
  settings,
  settingsLoading,
  settingsReady,
  updateSettings,
  type SettingsPersistence,
} from './state'

beforeEach(() => {
  vi.useFakeTimers()
  resetAppStateForTests()
})
afterEach(() => {
  resetAppStateForTests()
  vi.useRealTimers()
})

function memoryStore(initial: unknown = null) {
  const saves: AppSettings[] = []
  const store: SettingsPersistence & { saves: AppSettings[]; failNext: boolean } = {
    saves,
    failNext: false,
    load: () => initial,
    save: (s) => {
      if (store.failNext) throw new Error('disk full')
      saves.push(s)
    },
  }
  return store
}

describe('updateSettings', () => {
  it('starts from the spec defaults', () => {
    expect(settings.value).toBe(DEFAULT_SETTINGS)
    expect(settings.value.naming.alwaysShowEffectiveAccidentals).toBe(true)
    expect(settings.value.naming.simplifyEnharmonics).toBe(false)
    expect(settings.value.labels.mode).toBe('off')
    expect(settings.value.sound.destination).toBe('auto')
  })

  it('merges immutably and notifies once per real change', () => {
    const seen: AppSettings[] = []
    const stop = settings.subscribe((s) => seen.push(s))
    updateSettings({ naming: { showOctave: true } })
    updateSettings({ naming: { showOctave: true } }) // no change
    stop()
    expect(seen).toHaveLength(2) // initial + one change
    expect(settings.value.naming.showOctave).toBe(true)
    expect(DEFAULT_SETTINGS.naming.showOctave).toBe(false)
  })

  it('merges per-clef rules per key and leaves other clefs alone', () => {
    updateSettings({
      labels: { rules: { F4: { below: { enabled: true, threshold: { step: 'E', alter: 0, octave: 2 } } } } },
    })
    expect(settings.value.labels.rules['G2']).toBe(TREBLE_PRESET)
    expect(settings.value.labels.rules['F4']?.below.threshold).toEqual({ step: 'E', alter: 0, octave: 2 })
    expect(settings.value.labels.rules['F4']?.above).toBe(DEFAULT_SETTINGS.labels.rules['F4']?.above)
  })
})

describe('settings persistence', () => {
  it('saves choices made while the library opens over the settings already on disk', async () => {
    beginSettingsLoad()
    updateSettings({ metronome: { outputId: 'usb-piano' }, view: { language: 'fr-CA' } })
    const store = memoryStore({ view: { theme: 'dark' } })
    await setSettingsPersistence(store)
    expect(store.saves.at(-1)).toMatchObject({
      metronome: { outputId: 'usb-piano' },
      view: { language: 'fr-CA', theme: 'dark' },
    })
  })

  it('is in-memory by default: nothing is written anywhere', () => {
    updateSettings({ hints: { fadeMs: 100 } })
    expect(vi.getTimerCount()).toBe(0)
  })

  it('loads saved settings over the defaults', async () => {
    const store = memoryStore({ naming: { system: 'letter', seventh: 'ti' } })
    await setSettingsPersistence(store)
    expect(settings.value.naming.system).toBe('letter')
    expect(settings.value.naming.seventh).toBe('ti')
    expect(settings.value.naming.showOctave).toBe(false)
    expect(store.saves).toHaveLength(0) // loading does not write back
  })

  it('debounces saves into a single write', async () => {
    const store = memoryStore()
    await setSettingsPersistence(store)
    updateSettings({ hints: { fadeMs: 100 } })
    updateSettings({ hints: { fadeMs: 200 } })
    updateSettings({ hints: { fadeMs: 300 } })
    await vi.advanceTimersByTimeAsync(SETTINGS_SAVE_DEBOUNCE_MS - 1)
    expect(store.saves).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(2)
    expect(store.saves).toHaveLength(1)
    expect(store.saves[0]?.hints.fadeMs).toBe(300)
  })

  it('flushes immediately on request', async () => {
    const store = memoryStore()
    await setSettingsPersistence(store)
    updateSettings({ view: { theme: 'dark' } })
    await flushSettings()
    expect(store.saves).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(SETTINGS_SAVE_DEBOUNCE_MS * 2)
    expect(store.saves).toHaveLength(1) // the debounce timer was canceled
  })

  it('keeps changes made while the load is pending', async () => {
    let finishLoad: (v: unknown) => void = () => undefined
    const store = memoryStore()
    store.load = () => new Promise((resolve) => (finishLoad = resolve))
    const ready = setSettingsPersistence(store)
    updateSettings({ view: { theme: 'light' } })
    finishLoad({ view: { theme: 'dark' }, hints: { fadeMs: 500 } })
    await ready
    expect(settings.value.view.theme).toBe('light') // the user's change wins
    expect(settings.value.hints.fadeMs).toBe(500) // stored values still load
    await vi.advanceTimersByTimeAsync(SETTINGS_SAVE_DEBOUNCE_MS + 1)
    expect(store.saves).toHaveLength(1)
  })

  it('reports loading until the stored settings have arrived', async () => {
    let finishLoad: (v: unknown) => void = () => undefined
    const store = memoryStore()
    store.load = () => new Promise((resolve) => (finishLoad = resolve))
    expect(settingsLoading.value).toBe(false)
    const ready = setSettingsPersistence(store)
    expect(settingsLoading.value).toBe(true)
    finishLoad(null)
    await ready
    expect(settingsLoading.value).toBe(false)
  })

  it('lets a first render wait for the stored settings, but not for long', async () => {
    expect(settingsReady(300)).toBeNull()
    beginSettingsLoad()
    let seen: string | undefined
    void settingsReady(300)!.then(() => (seen = settings.value.view.theme))
    await setSettingsPersistence(memoryStore({ view: { theme: 'dark' } }))
    await vi.advanceTimersByTimeAsync(0)
    expect(seen).toBe('dark')

    beginSettingsLoad()
    let waited = false
    void settingsReady(300)!.then(() => (waited = true))
    await vi.advanceTimersByTimeAsync(299)
    expect(waited).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect(waited).toBe(true)
  })

  it('does not save while the load is still pending', async () => {
    let finishLoad: (v: unknown) => void = () => undefined
    const store = memoryStore()
    store.load = () => new Promise((resolve) => (finishLoad = resolve))
    const ready = setSettingsPersistence(store)
    await vi.advanceTimersByTimeAsync(5000)
    expect(store.saves).toHaveLength(0)
    finishLoad(null)
    await ready
  })

  it('warns once when saving fails and recovers afterwards', async () => {
    const store = memoryStore()
    await setSettingsPersistence(store)
    store.failNext = true
    updateSettings({ hints: { fadeMs: 100 } })
    await vi.advanceTimersByTimeAsync(SETTINGS_SAVE_DEBOUNCE_MS + 1)
    updateSettings({ hints: { fadeMs: 110 } })
    await vi.advanceTimersByTimeAsync(SETTINGS_SAVE_DEBOUNCE_MS + 1)
    expect(notices.value.filter((n) => /could not be saved/u.test(n.text))).toHaveLength(1)
    store.failNext = false
    updateSettings({ hints: { fadeMs: 120 } })
    await vi.advanceTimersByTimeAsync(SETTINGS_SAVE_DEBOUNCE_MS + 1)
    expect(store.saves.at(-1)?.hints.fadeMs).toBe(120)
  })

  it('falls back to defaults with a notice when loading fails', async () => {
    const store = memoryStore()
    store.load = () => {
      throw new Error('corrupt')
    }
    await setSettingsPersistence(store)
    expect(settings.value).toBe(DEFAULT_SETTINGS)
    expect(notices.value.some((n) => /could not be read/u.test(n.text))).toBe(true)
  })

  it('keeps changes in memory and writes nothing over stored settings that could not be read', async () => {
    beginSettingsLoad()
    updateSettings({ view: { theme: 'dark' } })
    const store = memoryStore()
    store.load = () => {
      throw new Error('corrupt')
    }
    await setSettingsPersistence(store)
    expect(settings.value.view.theme).toBe('dark')
    expect(notices.value.some((n) => /could not be read/u.test(n.text))).toBe(true)
    updateSettings({ hints: { fadeMs: 100 } })
    await flushSettings()
    await vi.advanceTimersByTimeAsync(SETTINGS_SAVE_DEBOUNCE_MS * 2)
    expect(store.saves).toHaveLength(0)
  })

  it('ends the load in one update, so nothing sees the defaults after loading ends', async () => {
    beginSettingsLoad()
    const seen: [boolean, string][] = []
    const stop = effect(() => {
      seen.push([settingsLoading.value, settings.value.view.language])
    })
    await setSettingsPersistence(memoryStore({ view: { language: 'fr-FR' } }))
    stop()
    expect(seen).toEqual([
      [true, 'system'],
      [false, 'fr-FR'],
    ])
  })

  it('replays each kind of change made before stored settings load over the stored values', async () => {
    beginSettingsLoad()
    // Nested fields merge, nullable fields and arrays are replaced whole, label rules merge per clef.
    updateSettings({ naming: { showOctave: true } })
    updateSettings({ metronome: { outputId: null } })
    updateSettings({ pedal: { observedControllers: [67] } })
    updateSettings({
      labels: { rules: { F4: { below: { enabled: true, threshold: { step: 'E', alter: 0, octave: 2 } } } } },
    })
    const store = memoryStore({
      naming: { system: 'letter' },
      metronome: { outputId: 'usb-piano', volume: 0.4 },
      pedal: { observedControllers: [64, 66] },
      labels: { mode: 'conditional' },
    })
    await setSettingsPersistence(store)
    expect(settings.value.naming).toMatchObject({ system: 'letter', showOctave: true })
    expect(settings.value.metronome).toMatchObject({ outputId: null, volume: 0.4 })
    expect(settings.value.pedal.observedControllers).toEqual([67])
    expect(settings.value.labels.mode).toBe('conditional')
    expect(settings.value.labels.rules['F4']?.below.enabled).toBe(true)
    expect(settings.value.labels.rules['G2']).toEqual(TREBLE_PRESET)
    expect(store.saves.at(-1)).toEqual(settings.value)
  })

  it('can be detached', async () => {
    const store = memoryStore()
    await setSettingsPersistence(store)
    await setSettingsPersistence(null)
    updateSettings({ hints: { fadeMs: 100 } })
    await vi.advanceTimersByTimeAsync(SETTINGS_SAVE_DEBOUNCE_MS * 2)
    expect(store.saves).toHaveLength(0)
  })
})

describe('applyLabelSettings and onBeforeApplyLabels', () => {
  const conditional: PersistentLabelSettings = {
    mode: 'conditional',
    rules: DEFAULT_SETTINGS.labels.rules,
    tiedContinuations: false,
  }

  it('runs the hook before the new labels take effect', () => {
    const order: string[] = []
    onBeforeApplyLabels((next) => {
      order.push(`hook sees mode ${settings.peek().labels.mode} -> ${next.mode}`)
    })
    settings.subscribe(() => order.push('settings changed'))
    order.length = 0
    expect(applyLabelSettings(conditional)).toBe(true)
    expect(order).toEqual(['hook sees mode off -> conditional', 'settings changed'])
    expect(settings.value.labels.mode).toBe('conditional')
  })

  it('does nothing, and calls no hook, when nothing changed', () => {
    const hook = vi.fn()
    onBeforeApplyLabels(hook)
    expect(applyLabelSettings(settings.value.labels)).toBe(false)
    expect(applyLabelSettings(structuredClone(settings.value.labels))).toBe(false)
    expect(hook).not.toHaveBeenCalled()
  })

  it('is not triggered by naming-only changes', () => {
    const hook = vi.fn()
    onBeforeApplyLabels(hook)
    updateSettings({ naming: { system: 'fixed-do' } })
    expect(hook).not.toHaveBeenCalled()
  })

  it('unregisters', () => {
    const hook = vi.fn()
    const off = onBeforeApplyLabels(hook)
    off()
    applyLabelSettings(conditional)
    expect(hook).not.toHaveBeenCalled()
  })

  it('still applies when a hook throws', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    onBeforeApplyLabels(() => {
      throw new Error('boom')
    })
    expect(applyLabelSettings(conditional)).toBe(true)
    expect(settings.value.labels.mode).toBe('conditional')
    expect(error).toHaveBeenCalled()
    error.mockRestore()
  })

  it('applies rule changes per clef', () => {
    const rules = {
      ...DEFAULT_SETTINGS.labels.rules,
      F4: {
        below: { enabled: true, threshold: { step: 'E' as const, alter: 0, octave: 2 } },
        above: { enabled: false, threshold: null },
      },
    }
    applyLabelSettings({ mode: 'conditional', rules, tiedContinuations: true })
    expect(settings.value.labels.rules['F4']?.below.threshold).toEqual({ step: 'E', alter: 0, octave: 2 })
    expect(settings.value.labels.tiedContinuations).toBe(true)
    expect(settings.value.labels.rules['G2']).toBe(TREBLE_PRESET)
  })
})

describe('connectionStatus', () => {
  it('starts disconnected and ignores identical updates', () => {
    expect(connectionStatus.value).toEqual({ state: 'disconnected' })
    const first = connectionStatus.value
    setConnectionStatus({ state: 'disconnected' })
    expect(connectionStatus.value).toBe(first)
    setConnectionStatus({ state: 'connected', inputName: 'Piano', outputName: 'Piano' })
    expect(connectionStatus.value).toEqual({ state: 'connected', inputName: 'Piano', outputName: 'Piano' })
  })
})

describe('notices', () => {
  it('queues, auto-dismisses by kind and keeps errors until dismissed', () => {
    const info = pushNotice({ kind: 'info', text: 'Saved' })
    const error = pushNotice({ kind: 'error', text: 'Import failed' })
    expect(notices.value.map((n) => n.id)).toEqual([info, error])
    vi.advanceTimersByTime(5001)
    expect(notices.value.map((n) => n.id)).toEqual([error])
    vi.advanceTimersByTime(60_000)
    expect(notices.value.map((n) => n.id)).toEqual([error])
    dismissNotice(error)
    expect(notices.value).toEqual([])
  })

  it('honors an explicit timeout, and null/0 as sticky', () => {
    pushNotice({ kind: 'info', text: 'short', timeoutMs: 100 })
    pushNotice({ kind: 'info', text: 'sticky', timeoutMs: null })
    pushNotice({ kind: 'warning', text: 'zero', timeoutMs: 0 })
    vi.advanceTimersByTime(200)
    expect(notices.value.map((n) => n.text)).toEqual(['sticky', 'zero'])
  })

  it('refreshes an identical message instead of stacking it', () => {
    const a = pushNotice({ kind: 'info', text: 'Same', timeoutMs: 1000 })
    vi.advanceTimersByTime(800)
    const b = pushNotice({ kind: 'info', text: 'Same', timeoutMs: 1000 })
    expect(b).toBe(a)
    expect(notices.value).toHaveLength(1)
    vi.advanceTimersByTime(800)
    expect(notices.value).toHaveLength(1) // timer restarted
    vi.advanceTimersByTime(300)
    expect(notices.value).toHaveLength(0)
  })

  it('never merges a toast with an action into another: each action is its own', () => {
    const action = { label: 'Undo', run: () => undefined }
    const a = pushNotice({ kind: 'info', text: 'Same', action, timeoutMs: null })
    expect(pushNotice({ kind: 'info', text: 'Same', action, timeoutMs: null })).not.toBe(a)
    expect(pushNotice({ kind: 'info', text: 'Same', timeoutMs: null })).not.toBe(a)
    expect(notices.value).toHaveLength(3)
  })

  it('shows at most MAX_NOTICES, dropping the oldest', () => {
    for (let i = 0; i < MAX_NOTICES + 2; i++) pushNotice({ kind: 'info', text: `n${i}`, timeoutMs: null })
    expect(notices.value).toHaveLength(MAX_NOTICES)
    expect(notices.value[0]?.text).toBe('n2')
  })

  it('dismissing an unknown id is harmless', () => {
    dismissNotice(12345)
    expect(notices.value).toEqual([])
  })
})
