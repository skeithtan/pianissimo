// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act } from 'preact/test-utils'
import { currentView, practiceRequest, settingsOpen, settingsTab } from '../../app/navigation'
import { connectionStatus, resetAppStateForTests, settings, updateSettings } from '../../app/state'
import type { PreparedLayout } from '../../render'
import { $, $$, byLabel, byText, click, hasRecordIcon, mount, press, type Mounted } from '../shared/testing'
import type { PracticeEnv } from './env'
import { PREPARE_AHEAD_MS, prepareAheadDelay, REPEAT_PANEL_FADE_MS } from './PracticeScreen'
import { PHONE_LANDSCAPE_QUERY, PHONE_QUERY } from '../shared/usePhone'
import { PracticeViewWith } from './PracticeView'
import { RECEDE_DELAY_MS, REVEAL_MS } from './recede'
import { onScreen, rig, settle, tap, type Rig } from './viewTestkit'

/** Wait out the Repeat panel's fade-out (real timers), then settle. */
async function faded(): Promise<void> {
  await act(async () => {
    await new Promise((res) => setTimeout(res, REPEAT_PANEL_FADE_MS + 60))
  })
}

/** Opens the footer menu (U76) if it is closed and returns its panel. */
function openMenu(root: HTMLElement): HTMLElement {
  const button = byLabel($(root, 'footer')!, 'Menu')!
  if (button.getAttribute('aria-expanded') !== 'true') click(button)
  return byLabel(root, 'Practice menu')!
}

/** Chooses a Note names option from the footer menu. */
function pickLabels(root: HTMLElement, label: string): void {
  click($$(openMenu(root), '[role="radio"]').find((el) => el.textContent === label))
}

function switchName(el: HTMLElement): string | undefined {
  const id = el.getAttribute('aria-labelledby')
  return id ? el.ownerDocument.getElementById(id)?.textContent?.trim() : undefined
}

function accessibleMenuSwitches(menu: HTMLElement): HTMLElement[] {
  return $$(menu, 'input[role="switch"]').filter((el) => !el.closest('[inert], [aria-hidden="true"]'))
}

/** A switch in the footer menu, by its label. */
function menuSwitch(root: HTMLElement, name: string): HTMLInputElement {
  return accessibleMenuSwitches(openMenu(root)).find((el) => switchName(el) === name) as HTMLInputElement
}

let view: Mounted | null = null

beforeEach(() => {
  resetAppStateForTests()
  // A piano is connected unless a test says otherwise: without one a piece opens in Listen (U141).
  connectionStatus.value = { state: 'connected', inputName: 'Test piano' }
  practiceRequest.value = null
  settingsOpen.value = false
  settingsTab.value = 'reading'
})

afterEach(() => {
  view?.unmount()
  view = null
})

describe('PracticeView', () => {
  it('without a request shows an empty state that leads back to the Library and lists recent pieces', async () => {
    const r = await rig()
    view = mount(<PracticeViewWith env={r.env} />)
    await settle(r)
    expect(view.container.textContent).toContain('Choose a piece to practice')
    click(byText(view.container, 'Back to Library'))
    expect(currentView.value).toBe('library')
    click(byText(view.container, 'Two Hands'))
    expect(practiceRequest.value).toEqual({ pieceId: 'piece-1' })
  })

  it('opens the piece, mounts the strip and follows the learner in ordinary reading', async () => {
    const r = await rig()
    let prepared!: () => void
    const preparing = new Promise<void>((resolve) => (prepared = resolve))
    const env: PracticeEnv = {
      ...r.env,
      prepare: async (...args) => {
        await preparing
        return r.env.prepare(...args)
      },
    }
    practiceRequest.value = { pieceId: r.pieceId }
    view = mount(<PracticeViewWith env={env} />)
    await settle(r)
    expect($(view.container, '[data-testid="score-skeleton"]')?.textContent).toContain('Preparing the score…')
    expect(r.strips).toHaveLength(0)
    prepared()
    await settle(r)
    // The blank staves fade off the score that is already there, then go.
    await vi.waitFor(async () => {
      await settle(r)
      expect($(view!.container, '[data-testid="score-skeleton"]')).toBeNull()
    })
    expect($(view.container, 'h1')?.textContent).toBe('Two Hands')
    expect(r.strips).toHaveLength(1)
    click(byLabel(view.container, 'Start'))
    await settle(r)
    expect($(view.container, '[data-activity]')?.dataset['activity']).toBe('reading')
    const strip = r.strips[0]!
    expect(strip.targets.length).toBe(2)
    tap(r, 60, 48)
    expect(strip.targets.length).toBe(1)
    act(() => {
      r.midi.on(70, r.clock.now)
      r.frames.flush()
    })
    await settle(r, 2)
    expect(view.container.textContent).not.toContain('Wrong key')
    expect($(view.container, '[data-testid="stage-cue"]')).toBeNull()
  })

  it('shows an arrow with its words at the cursor for a correct pitch class in the wrong octave', async () => {
    const r = await rig()
    practiceRequest.value = { pieceId: r.pieceId }
    view = mount(<PracticeViewWith env={r.env} />)
    await settle(r)
    click(byLabel(view.container, 'Start'))
    await settle(r)
    tap(r, 36)
    await settle(r, 1)
    let cue = $(view.container, '[data-testid="stage-cue"]')
    expect(cue?.dataset['kind']).toBe('octave')
    expect(cue?.dataset['direction']).toBe('up')
    expect(cue?.getAttribute('aria-label')).toBe('Play an octave higher')
    expect(cue?.textContent).toBe('Higher octave')
    // Inside the stage, next to the cursor line.
    expect(cue?.closest('[data-testid="strip-host"]')).toBeNull()
    expect(cue?.parentElement?.contains($(view.container, '[data-testid="strip-host"]'))).toBe(true)
    tap(r, 72)
    await settle(r, 1)
    cue = $(view.container, '[data-testid="stage-cue"]')
    expect(cue?.dataset['direction']).toBe('down')
    expect(cue?.textContent).toBe('Lower octave')
    tap(r, 70)
    await settle(r, 1)
    expect($(view.container, '[data-testid="stage-cue"]')).toBeNull()
    expect(view.container.textContent).not.toContain('Wrong key')
    expect(view.container.textContent).not.toContain('Too early')
  })

  it('names the target with its accidental emphasized for a key a semitone off on the same letter', async () => {
    updateSettings({ naming: { system: 'letter', showOctave: true } })
    const r = await rig()
    practiceRequest.value = { pieceId: r.pieceId }
    view = mount(<PracticeViewWith env={r.env} />)
    await settle(r)
    click(byLabel(view.container, 'Start'))
    await settle(r)
    tap(r, 49) // C♯3 / D♭3 for C3
    await settle(r, 1)
    const cue = $(view.container, '[data-testid="stage-cue"]')
    expect(cue?.dataset['kind']).toBe('accidental')
    expect(cue?.textContent).toBe('C♮3')
    expect(cue?.querySelector('strong')?.textContent).toBe('♮')
    expect(cue?.getAttribute('aria-label')).toBe('Play C natural 3 instead')
    tap(r, 48)
    await settle(r, 1)
    expect($(view.container, '[data-testid="stage-cue"]')).toBeNull()
  })

  it('keeps practicing when the document becomes hidden', async () => {
    const r = await rig()
    practiceRequest.value = { pieceId: r.pieceId }
    view = mount(<PracticeViewWith env={r.env} />)
    await settle(r)
    click(byLabel(view.container, 'Start'))
    await settle(r)
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' })
    try {
      act(() => {
        document.dispatchEvent(new Event('visibilitychange'))
      })
      await settle(r)
      expect(byLabel(view.container, 'Pause')).not.toBeNull()
      expect(view.container.textContent).not.toContain('background')
      tap(r, 60, 48)
      act(() => r.clock.advance(1000))
      tap(r, 62)
      expect(r.strips[0]!.targets).toHaveLength(1)
    } finally {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
    }
  })

  it('reopens Repeat mode over the stored loop and ignores the resume position (a reload, U98)', async () => {
    const r = await rig()
    await r.storage.updatePiece(r.pieceId, {
      lastPassage: { fromOcc: 1, toOcc: 1 },
      repeatOpen: true,
      resume: { occ: 0, position: { n: 1, d: 4 }, hands: 'both', multiplier: 1, savedAt: 1 },
    })
    practiceRequest.value = { pieceId: r.pieceId }
    view = mount(<PracticeViewWith env={r.env} />)
    await settle(r)
    expect($(view.container, '[data-testid="repeat-controls"]')).not.toBeNull()
    expect(byLabel(view.container, 'Loop start')?.textContent).toContain('Bar 2')
    expect(byLabel(view.container, 'Loop end')?.textContent).toContain('Bar 2')
    expect(r.strips[0]!.loop).toEqual({ fromOcc: 1, toOcc: 1 })
    // Paused at the loop start, not at the resume position.
    expect($(view.container, '[data-activity]')?.dataset['activity']).toBe('idle')
    expect(r.strips[0]!.cursor).toBe(1)
    // The resume position is kept for when Repeat is closed.
    expect((await r.storage.getPiece(r.pieceId))?.resume?.position).toEqual({ n: 1, d: 4 })
  })

  it('opens with Repeat closed when it was closed, absent, or open without a loop (U98)', async () => {
    for (const patch of [{ repeatOpen: true, lastPassage: null }, { lastPassage: { fromOcc: 1, toOcc: 1 } }]) {
      const r = await rig()
      await r.storage.updatePiece(r.pieceId, patch)
      practiceRequest.value = { pieceId: r.pieceId }
      view = mount(<PracticeViewWith env={r.env} />)
      await settle(r)
      expect($(view.container, '[data-testid="repeat-controls"]')).toBeNull()
      view.unmount()
      view = null
      r.storage.close()
    }
  })

  it('a preset wins over the stored state and becomes it at once (U98)', async () => {
    const r = await rig()
    await r.storage.updatePiece(r.pieceId, {
      lastPassage: { fromOcc: 1, toOcc: 1 },
      repeatOpen: false,
      lastHands: 'right',
    })
    practiceRequest.value = {
      pieceId: r.pieceId,
      preset: { passage: { fromOcc: 0, toOcc: 0 }, hands: 'left', multiplier: 0.5 },
    }
    view = mount(<PracticeViewWith env={r.env} />)
    await settle(r)
    expect($(view.container, '[data-testid="repeat-controls"]')).not.toBeNull()
    expect(byLabel(view.container, 'Loop start')?.textContent).toContain('Bar 1')
    expect(await r.storage.getPiece(r.pieceId)).toMatchObject({
      lastPassage: { fromOcc: 0, toOcc: 0 },
      repeatOpen: true,
      lastHands: 'left',
      lastMultiplier: 0.5,
    })
  })

  it('a preset passage is preselected (never started); a scored attempt shows its result and opens its details in place (U99)', async () => {
    const r = await rig()
    practiceRequest.value = {
      pieceId: r.pieceId,
      preset: { passage: { fromOcc: 0, toOcc: 0 }, hands: 'both', multiplier: 1 },
    }
    view = mount(<PracticeViewWith env={r.env} />)
    await settle(r)
    expect($(view.container, '[data-activity]')?.dataset['activity']).toBe('idle')
    // A suggestion opens Repeat mode with that loop (U10).
    expect($(view.container, '[data-testid="repeat-controls"]')).not.toBeNull()
    expect(byLabel(view.container, 'Loop start')?.textContent).toContain('Bar 1')
    expect(byLabel(view.container, 'Loop end')?.textContent).toContain('Bar 1')
    click(byLabel(view.container, 'Start'))
    await settle(r)
    expect($(view.container, '[data-testid="ready"]')).not.toBeNull()
    tap(r, 60, 48)
    r.clock.advance(1000)
    tap(r, 62)
    r.clock.advance(1000)
    tap(r, 64)
    r.clock.advance(1000)
    tap(r, 65)
    r.clock.advance(100) // the final chord stays open for a slip a moment (P24)
    await settle(r, 2)
    // The result docks at the bottom of the stage (U97) and the strip reviews the passage.
    const card = $(view.container, '[data-testid="result-dock"] [data-testid="attempt-result"]')
    expect(card?.dataset['passed']).toBe('true')
    expect(card?.textContent).toContain('Clean pass')
    expect(r.strips[0]!.reviewing).toBe(true)
    // Details opens in place over Practice (U99): no other screen, the review stays.
    click(byLabel(card!, 'Show details of this pass'))
    await vi.waitFor(() => expect($(view!.container, '[data-testid="result-verdict"]')).not.toBeNull())
    expect($(view.container, '[data-testid="result-details"]')?.textContent).toContain('No mistakes in this pass.')
    expect(currentView.value).not.toBe('library')
    expect(r.strips[0]!.reviewing).toBe(true)
    click(byLabel(card!, 'Hide details'))
    expect(byLabel(card!, 'Show details of this pass')?.getAttribute('aria-expanded')).toBe('false')
    expect(currentView.value).not.toBe('library')
  })

  it('the same wrong key three passes running shows on the result pill, following the naming settings (P24, U97)', async () => {
    const r = await rig()
    practiceRequest.value = {
      pieceId: r.pieceId,
      preset: { passage: { fromOcc: 0, toOcc: 0 }, hands: 'both', multiplier: 1 },
    }
    view = mount(<PracticeViewWith env={r.env} />)
    await settle(r)
    click(byLabel(view.container, 'Start'))
    await settle(r)
    const phase = () => $(view!.container, '[data-activity]')?.dataset['phase']
    const note = () => $(view!.container, '[data-testid="result-note"]')?.textContent ?? null
    // Bar 1: C D E F over the low C; a C♯ slips in before the D on every pass.
    const pass = async (onceMore = false) => {
      for (let k = 0; k < 400 && phase() !== 'ready'; k++) act(() => r.clock.advance(20))
      tap(r, 60, 48)
      act(() => r.clock.advance(300))
      tap(r, 61)
      act(() => r.clock.advance(700))
      tap(r, 62)
      if (onceMore) {
        act(() => r.clock.advance(100))
        tap(r, 62)
      }
      act(() => r.clock.advance(1000))
      tap(r, 64)
      act(() => r.clock.advance(1000))
      tap(r, 65)
      act(() => r.clock.advance(100))
      await settle(r, 2)
    }
    await pass()
    await pass(true)
    expect($(view.container, '[data-testid="attempt-result"]')).not.toBeNull()
    expect(note()).toBeNull()
    await pass(true)
    expect(note()).toBe('re♭ instead of re♮ in bar 1, three passes running')
    // A naming change rewords the line on the card already shown.
    act(() => {
      settings.value = { ...settings.value, naming: { ...settings.value.naming, system: 'letter' } }
    })
    expect(note()).toBe('D♭ instead of D♮ in bar 1, three passes running')
  })

  it('no focus mode while the loop is reviewed after a pass; the next pass’s first correct note brings it (U102)', async () => {
    const r = await rig()
    practiceRequest.value = {
      pieceId: r.pieceId,
      preset: { passage: { fromOcc: 0, toOcc: 1 }, hands: 'both', multiplier: 1 },
    }
    view = mount(<PracticeViewWith env={r.env} />)
    await settle(r)
    const screen = () => $(view!.container, '[data-activity]')!
    const wait = async (ms: number) => {
      act(() => r.clock.advance(ms))
      await settle(r, 1)
    }
    click(byLabel(view.container, 'Start'))
    await settle(r)
    // Bars 1–2: C D E F over the low C, then the chord over G and the C a half note later.
    tap(r, 60, 48)
    await wait(RECEDE_DELAY_MS)
    expect(screen().dataset['recede']).toBe('true') // focus mode while the pass runs
    for (const [ms, notes] of [
      [1000 - RECEDE_DELAY_MS, [62]],
      [1000, [64]],
      [1000, [65]],
      [1000, [67, 71, 74, 43]],
      [2000, [48]],
    ] as const) {
      await wait(ms)
      tap(r, ...notes)
    }
    await wait(100)
    expect($(view.container, '[data-testid="attempt-result"]')).not.toBeNull()
    expect(r.strips[0]!.reviewing).toBe(true)
    // The review: the chrome is back and stays, through Repeat's wait at Ready (still "playing").
    expect(screen().dataset['recede']).toBeUndefined()
    for (let k = 0; k < 200 && screen().dataset['phase'] !== 'ready'; k++) await wait(20)
    expect(screen().dataset['phase']).toBe('ready')
    expect(byLabel(view.container, 'Pause')).not.toBeNull()
    await wait(RECEDE_DELAY_MS * 3)
    expect(screen().dataset['recede']).toBeUndefined()
    expect($(view.container, 'header')!.hasAttribute('inert')).toBe(false)
    // A wrong key starts the pass but keeps the review: still no focus mode.
    tap(r, 30)
    await wait(RECEDE_DELAY_MS * 2)
    expect(screen().dataset['phase']).toBe('running')
    expect(screen().dataset['recede']).toBeUndefined()
    // The first correct note ends the review; focus mode follows after its usual delay.
    tap(r, 60, 48)
    await settle(r, 1)
    expect(r.strips[0]!.reviewing).toBe(false)
    expect(screen().dataset['recede']).toBeUndefined()
    await wait(RECEDE_DELAY_MS)
    expect(screen().dataset['recede']).toBe('true')
  })

  it('prepares the other label room ahead while idle, never while something plays', async () => {
    const r = await rig()
    practiceRequest.value = { pieceId: r.pieceId }
    view = mount(<PracticeViewWith env={r.env} />)
    await settle(r)
    expect(r.rooms).toEqual(['hints'])
    // Something plays before the idle delay is up: nothing is prepared meanwhile.
    click(byLabel(view.container, 'Start')!)
    await settle(r, 2)
    act(() => r.clock.advance(PREPARE_AHEAD_MS * 2))
    await settle(r, 2)
    expect(r.rooms).toEqual(['hints'])
    click(byLabel(view.container, 'Pause')!)
    await settle(r, 2)
    act(() => r.clock.advance(PREPARE_AHEAD_MS - 1))
    await settle(r, 2)
    expect(r.rooms).toEqual(['hints'])
    act(() => r.clock.advance(1))
    await settle(r, 2)
    // The roomy engraving is ready (in memory) before Labels All is chosen; the view stays.
    expect(r.rooms).toEqual(['hints', 'all'])
    expect(r.strips).toHaveLength(1)
    // Once the room has changed, the tight one is already known: nothing more to prepare.
    pickLabels(view.container, 'All')
    await settle(r, 2)
    expect(r.strips).toHaveLength(2)
    act(() => r.clock.advance(PREPARE_AHEAD_MS * 2))
    await settle(r, 2)
    expect(r.rooms.filter((room) => room === 'hints')).toHaveLength(1)
  })

  describe('the run prepared ahead', () => {
    /** Runs of the roomy layout wait until released and reject as canceled when their signal aborts. */
    function gated(r: Rig): { env: PracticeEnv; runs: { signal?: AbortSignal; release: () => void }[] } {
      const runs: { signal?: AbortSignal; release: () => void }[] = []
      const env: PracticeEnv = {
        ...r.env,
        prepare: (...args) => {
          const options = args[2]
          if (options.labels.room !== 'all') return r.env.prepare(...args)
          return new Promise<PreparedLayout>((resolve, reject) => {
            const signal = options.signal
            const release = () => void r.env.prepare(...args).then(resolve, reject)
            runs.push({ ...(signal ? { signal } : {}), release })
            signal?.addEventListener('abort', () => reject(new DOMException('canceled', 'AbortError')))
          })
        },
      }
      return { env, runs }
    }

    /** The idle period before the next run, after `canceled` runs were canceled. */
    async function idle(r: Rig, canceled = 0): Promise<void> {
      act(() => r.clock.advance(prepareAheadDelay(canceled)))
      await settle(r, 2)
    }

    it('is canceled when playback starts, leaves no trace and starts again after the next idle period', async () => {
      const r = await rig()
      const g = gated(r)
      practiceRequest.value = { pieceId: r.pieceId }
      view = mount(<PracticeViewWith env={g.env} />)
      await settle(r)
      await idle(r)
      expect(g.runs).toHaveLength(1)
      expect(g.runs[0]!.signal?.aborted).toBe(false)
      click(byLabel(view.container, 'Start')!)
      await settle(r, 2)
      expect(g.runs[0]!.signal?.aborted).toBe(true)
      expect(view.container.textContent).not.toContain('could not be drawn')
      expect(r.strips).toHaveLength(1)
      // Nothing starts while it plays.
      act(() => r.clock.advance(PREPARE_AHEAD_MS * 2))
      await settle(r, 2)
      expect(g.runs).toHaveLength(1)
      // After a pause and an idle period (twice as long after one cancellation) it starts again,
      // and this time completes.
      click(byLabel(view.container, 'Pause')!)
      await settle(r, 2)
      await idle(r)
      expect(g.runs).toHaveLength(1)
      await idle(r)
      expect(g.runs).toHaveLength(2)
      expect(g.runs[1]!.signal?.aborted).toBe(false)
      g.runs[1]!.release()
      await settle(r, 2)
      expect(r.rooms).toEqual(['hints', 'all'])
      // Done: nothing more is prepared ahead.
      await idle(r)
      await idle(r)
      expect(g.runs).toHaveLength(2)
      expect(r.strips).toHaveLength(1)
    })

    it('a label switch adopts the run: playback starting meanwhile does not cancel it', async () => {
      const r = await rig()
      const g = gated(r)
      practiceRequest.value = { pieceId: r.pieceId }
      view = mount(<PracticeViewWith env={g.env} />)
      await settle(r)
      await idle(r)
      expect(g.runs).toHaveLength(1)
      pickLabels(view.container, 'All')
      await settle(r, 2)
      // Adopted, not engraved a second time.
      expect(g.runs).toHaveLength(1)
      click(byLabel(view.container, 'Start')!)
      await settle(r, 2)
      expect(g.runs[0]!.signal?.aborted).toBe(false)
      g.runs[0]!.release()
      await settle(r, 2)
      expect(r.strips).toHaveLength(2)
      expect(r.strips[0]!.destroyed).toBe(true)
      expect(r.strips[1]!.respacedFrom).toEqual([r.strips[0]!.snapshot])
      expect(byLabel(view.container, 'Pause')).not.toBeNull()
      expect(view.container.textContent).not.toContain('could not be drawn')
    })

    it('is canceled when its parameters no longer apply', async () => {
      const r = await rig()
      const g = gated(r)
      practiceRequest.value = { pieceId: r.pieceId }
      view = mount(<PracticeViewWith env={g.env} />)
      await settle(r)
      await idle(r)
      expect(g.runs).toHaveLength(1)
      // Octave numbers widen every label: the run was for another label width.
      act(() => updateSettings({ naming: { showOctave: !settings.value.naming.showOctave } }))
      await settle(r, 2)
      expect(g.runs[0]!.signal?.aborted).toBe(true)
      expect(view.container.textContent).not.toContain('could not be drawn')
      expect(r.strips).toHaveLength(2)
    })

    it('is canceled when the screen unmounts', async () => {
      const r = await rig()
      const g = gated(r)
      practiceRequest.value = { pieceId: r.pieceId }
      view = mount(<PracticeViewWith env={g.env} />)
      await settle(r)
      await idle(r)
      expect(g.runs).toHaveLength(1)
      view.unmount()
      view = null
      await settle(r, 2)
      expect(g.runs[0]!.signal?.aborted).toBe(true)
    })

    it('is canceled in the same task as pointer or keyboard input, then starts again after an idle period', async () => {
      const r = await rig()
      const g = gated(r)
      practiceRequest.value = { pieceId: r.pieceId }
      view = mount(<PracticeViewWith env={g.env} />)
      await settle(r)
      await idle(r)
      expect(g.runs).toHaveLength(1)
      // The learner reaches for a control: canceled before anything else runs.
      $(view.container, 'footer')!.dispatchEvent(new Event('pointerdown', { bubbles: true }))
      expect(g.runs[0]!.signal?.aborted).toBe(true)
      await settle(r, 2)
      expect(view.container.textContent).not.toContain('could not be drawn')
      // No playback and no further input: it starts again after the idle delay, now twice as long.
      expect(prepareAheadDelay(1)).toBe(PREPARE_AHEAD_MS * 2)
      act(() => r.clock.advance(prepareAheadDelay(1) - 1))
      await settle(r, 2)
      expect(g.runs).toHaveLength(1)
      act(() => r.clock.advance(1))
      await settle(r, 2)
      expect(g.runs).toHaveLength(2)
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true }))
      expect(g.runs[1]!.signal?.aborted).toBe(true)
      // Continuous interaction keeps postponing it, and the second cancellation doubled the delay again.
      expect(prepareAheadDelay(2)).toBe(PREPARE_AHEAD_MS * 4)
      act(() => r.clock.advance(prepareAheadDelay(2) - 100))
      document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }))
      act(() => r.clock.advance(prepareAheadDelay(2) - 1))
      await settle(r, 2)
      expect(g.runs).toHaveLength(2)
      act(() => r.clock.advance(1))
      await settle(r, 2)
      expect(g.runs).toHaveLength(3)
      g.runs[2]!.release()
      await settle(r, 2)
      expect(r.rooms).toEqual(['hints', 'all'])
    })

    it('is canceled in the same task as a key on the piano', async () => {
      const r = await rig()
      const g = gated(r)
      practiceRequest.value = { pieceId: r.pieceId }
      view = mount(<PracticeViewWith env={g.env} />)
      await settle(r)
      await idle(r)
      expect(g.runs).toHaveLength(1)
      r.midi.on(60, r.clock.now)
      expect(g.runs[0]!.signal?.aborted).toBe(true)
      r.midi.off(60, r.clock.now)
      await settle(r, 2)
      expect(view.container.textContent).not.toContain('could not be drawn')
    })

    it('input on the menu and its Note names keeps the run, so the switch can adopt it', async () => {
      const r = await rig()
      const g = gated(r)
      practiceRequest.value = { pieceId: r.pieceId }
      view = mount(<PracticeViewWith env={g.env} />)
      await settle(r)
      await idle(r)
      const menuButton = byLabel($(view.container, 'footer')!, 'Menu')!
      menuButton.dispatchEvent(new Event('pointerdown', { bubbles: true }))
      click(menuButton)
      const all = $$(byLabel(view.container, 'Practice menu')!, '[role="radio"]').find(
        (el) => el.textContent === 'All',
      )!
      all.dispatchEvent(new Event('pointerdown', { bubbles: true }))
      expect(g.runs[0]!.signal?.aborted).toBe(false)
      click(all)
      await settle(r, 2)
      expect(g.runs).toHaveLength(1)
      g.runs[0]!.release()
      await settle(r, 2)
      expect(r.strips).toHaveLength(2)
    })
  })

  it('Labels Off swaps to the tight engraving at once; the names fade during the glide (R3 revised)', async () => {
    const r = await rig()
    practiceRequest.value = { pieceId: r.pieceId }
    view = mount(<PracticeViewWith env={r.env} />)
    await settle(r)
    pickLabels(view.container, 'All')
    await settle(r, 2)
    expect(r.strips).toHaveLength(2)
    pickLabels(view.container, 'Off')
    await settle(r, 2)
    // No wait for a fade: the old view hands over as soon as the layout is ready.
    expect(r.rooms).toEqual(['hints', 'all', 'hints'])
    expect(r.strips).toHaveLength(3)
    expect(r.strips[1]!.destroyed).toBe(true)
    expect(r.strips[2]!.respacedFrom).toEqual([r.strips[1]!.snapshot])
    // Conditional ↔ All keeps the room: no new engraving.
    pickLabels(view.container, 'All')
    await settle(r, 2)
    pickLabels(view.container, 'Conditional')
    await settle(r, 2)
    expect(r.rooms).toEqual(['hints', 'all', 'hints', 'all'])
  })

  it('coalesces rapid label reversals until the visible spacing glide finishes', async () => {
    const r = await rig()
    practiceRequest.value = { pieceId: r.pieceId }
    view = mount(<PracticeViewWith env={r.env} />)
    await settle(r)
    click(byLabel(view.container, 'Start'))
    await settle(r)
    const select = (label: string) => pickLabels(view!.container, label)
    select('All')
    await settle(r)
    const gliding = r.strips[1]!
    let finish!: () => void
    gliding.respacing = new Promise<void>((resolve) => (finish = resolve))
    select('Off')
    await settle(r)
    expect(gliding.destroyed).toBe(false)
    expect(r.strips).toHaveLength(2)
    // Returning to the roomy layout supersedes the pending Off replacement.
    select('Conditional')
    await settle(r)
    finish()
    await settle(r)
    expect(gliding.destroyed).toBe(false)
    expect(r.strips).toHaveLength(2)
    select('Off')
    await settle(r)
    expect(gliding.destroyed).toBe(true)
    expect(r.strips).toHaveLength(3)
    expect(byLabel(view.container, 'Pause')).not.toBeNull()
  })

  it('the Labels control applies label settings', async () => {
    const r = await rig()
    practiceRequest.value = { pieceId: r.pieceId }
    view = mount(<PracticeViewWith env={r.env} />)
    await settle(r)
    expect(r.rooms).toEqual(['hints'])
    pickLabels(view.container, 'All')
    expect(settings.value.labels.mode).toBe('all')
    // Names need room (R3 revised): the tight view hides its labels while the roomy engraving is
    // prepared, then gives way to it, which glides in from the old view's snapshot.
    expect(r.strips[0]!.held).toEqual([true])
    await settle(r, 2)
    expect(r.rooms).toEqual(['hints', 'all'])
    expect(r.strips).toHaveLength(2)
    expect(r.strips[0]!.destroyed).toBe(true)
    expect(r.strips[1]!.respacedFrom).toEqual([r.strips[0]!.snapshot])
    act(() => r.clock.advance(400))
    act(() => r.frames.flush())
    expect(r.strips[1]!.opacity.size).toBeGreaterThan(0)
  })

  it('loop controls appear only in Repeat mode: the cursor button opens it, the strip ✕ closes it (U17)', async () => {
    const r = await rig()
    practiceRequest.value = { pieceId: r.pieceId }
    view = mount(<PracticeViewWith env={r.env} />)
    await settle(r)
    const strip = r.strips.at(-1)!
    // No footer Repeat: the cursor's repeat button is the way in.
    expect($$(view.container, 'footer button').some((b) => b.textContent?.trim() === 'Repeat')).toBe(false)
    expect($(view.container, '[data-testid="repeat-controls"]')).toBeNull()
    expect(byLabel(view.container, 'Loop start')).toBeNull()
    expect(strip.loopEditable).toBe(false)
    expect(strip.loop).toBeNull()
    expect(strip.cursorAction).toBe(true)

    act(() => strip.options.onCursorAction?.())
    await settle(r)
    const panel = $(view.container, '[data-testid="repeat-controls"]')!
    expect(byLabel(panel, 'Loop start')?.textContent).toContain('Bar 1')
    expect(byLabel(panel, 'Loop end')?.textContent).toContain('Bar 1')
    // "Bars", the passage selector with short numbers, the goal button and the exit (U14 revised).
    expect(panel.textContent).toContain('Bars')
    expect($(panel, '[data-testid="target-line"]')?.textContent).toBe('No limit')
    expect($(panel, 'button[aria-haspopup="dialog"]')?.getAttribute('aria-label')).toMatch(/^Repeat goal: /)
    // The overview row holds only the overview (U11): the steppers are not in it.
    const overview = byLabel(view.container, 'Piece overview')!.parentElement!
    expect(overview.contains(panel)).toBe(false)
    expect(strip.loop).toEqual({ fromOcc: 0, toOcc: 0 })
    expect(strip.loopEditable).toBe(true)
    click(byLabel(panel, 'Move loop end one bar later'))
    await settle(r)
    expect(strip.loop).toEqual({ fromOcc: 0, toOcc: 1 })

    // The strip's ✕ clears the loop and leaves Repeat mode; the panel fades out before it goes.
    act(() => strip.options.onLoopChange?.(null))
    await settle(r)
    expect($(view.container, '[data-testid="repeat-controls"]')?.hasAttribute('data-leaving')).toBe(true)
    await faded()
    expect(byLabel(view.container, 'Loop start')).toBeNull()
    expect(strip.loop).toBeNull()
    expect(strip.cursorAction).toBe(true)

    // The panel's ✕ clears the same passage and leaves Repeat mode too (U61).
    act(() => strip.options.onCursorAction?.())
    await settle(r)
    const clear = byLabel(view.container, 'Exit repeat')!
    expect(clear.textContent).toBe('')
    click(clear)
    await settle(r)
    expect($(view.container, '[data-testid="repeat-controls"]')?.hasAttribute('data-leaving')).toBe(true)
    await faded()
    expect(byLabel(view.container, 'Loop start')).toBeNull()
    expect(strip.loop).toBeNull()
    expect(strip.cursorAction).toBe(true)
  })

  it('the cursor button loops the bar the strip reports under its cursor line while browsing (U14)', async () => {
    const r = await rig()
    practiceRequest.value = { pieceId: r.pieceId }
    view = mount(<PracticeViewWith env={r.env} />)
    await settle(r)
    const strip = r.strips.at(-1)!
    // The strip, browsed one bar ahead of the cursor, passes that bar with the press.
    act(() => strip.options.onCursorAction?.(1))
    await settle(r)
    const panel = $(view.container, '[data-testid="repeat-controls"]')!
    expect(byLabel(panel, 'Loop start')?.textContent).toContain('Bar 2')
    expect(byLabel(panel, 'Loop end')?.textContent).toContain('Bar 2')
    expect(strip.loop).toEqual({ fromOcc: 1, toOcc: 1 })
  })

  it('a position chosen on the overview ends browsing, so the cursor line shows it (U14)', async () => {
    const r = await rig()
    practiceRequest.value = { pieceId: r.pieceId }
    view = mount(<PracticeViewWith env={r.env} />)
    await settle(r)
    const strip = r.strips.at(-1)!
    strip.browsing = true
    const overview = $(view.container, '[role="slider"][aria-label="Piece overview"]')!
    act(() => {
      overview.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
    })
    await settle(r)
    expect(strip.returned).toBe(1)
    expect(strip.isBrowsing()).toBe(false)
    expect(overview.getAttribute('aria-valuetext')).toMatch(/^Bar 2 of 2/)
    expect(strip.cursor).toBeGreaterThanOrEqual(1)
  })

  it('on a tablet a touch on the score while focused reveals the chrome and still seeks (U13, U93)', async () => {
    const r = await rig()
    practiceRequest.value = { pieceId: r.pieceId }
    view = mount(<PracticeViewWith env={r.env} />)
    await settle(r)
    const overview = $(view.container, '[role="slider"][aria-label="Piece overview"]')!
    click(byLabel(view.container, 'Start'))
    await settle(r)
    act(() => r.clock.advance(RECEDE_DELAY_MS))
    await settle(r, 1)
    expect($(view.container, '[data-activity]')!.dataset['recede']).toBe('true')
    act(() => {
      $(view!.container, '[data-repeat-bounds]')!.dispatchEvent(
        Object.assign(new Event('pointerdown', { bubbles: true }), { pointerType: 'touch' }),
      )
    })
    act(() => r.strips.at(-1)!.options.onSeekRequest?.(1))
    await settle(r, 1)
    expect($(view.container, '[data-activity]')!.dataset['recede']).toBeUndefined()
    expect(overview.getAttribute('aria-valuetext')).toMatch(/^Bar 2 of 2/)
  })

  it('has no passage bar; Settings is in the header, Speed in the footer, Labels in its menu (U12, U76)', async () => {
    const r = await rig()
    practiceRequest.value = { pieceId: r.pieceId }
    view = mount(<PracticeViewWith env={r.env} />)
    await settle(r)
    for (const gone of ['Select bars', 'Whole piece', 'Clear passage', 'Save passage'])
      expect(byText(view.container, gone)).toBeNull()
    expect($(view.container, '[data-testid="passage-summary"]')).toBeNull()
    const header = $(view.container, 'header')!
    const footer = $(view.container, 'footer')!
    expect(byLabel(footer, 'Settings')).toBeNull()
    click(byLabel(header, 'Settings'))
    expect(settingsOpen.value).toBe(true)
    expect(byLabel(header, 'Note names on the score')).toBeNull()
    expect(byLabel(footer, 'Note names on the score')).toBeNull() // inside the closed menu (U76)
    expect(byLabel(footer, 'Faster by 5 percent')).not.toBeNull() // Speed is always there
    openMenu(view.container)
    expect(byLabel(footer, 'Note names on the score')).not.toBeNull()
    expect(byLabel(header, 'Faster by 5 percent')).toBeNull()
    expect(byLabel(footer, 'Hint')).toBeNull()
    // No caption under the hand toggles.
    expect(footer.textContent).not.toMatch(/piano plays/u)
  })

  it('the cursor repeat button opens Repeat mode with a one-bar loop at the cursor bar (U14)', async () => {
    const r = await rig()
    practiceRequest.value = { pieceId: r.pieceId }
    view = mount(<PracticeViewWith env={r.env} />)
    await settle(r)
    const strip = r.strips.at(-1)!
    expect(strip.cursorAction).toBe(true)
    click(byLabel(view.container, 'Start'))
    await settle(r)
    tap(r, 60, 48)
    act(() => r.clock.advance(1000))
    tap(r, 62)
    act(() => r.clock.advance(1000))
    tap(r, 64)
    act(() => r.clock.advance(1000))
    tap(r, 65)
    act(() => r.clock.advance(1000))
    act(() => r.frames.flush()) // the cursor is in bar 2 now
    // Playing in focus mode (the chrome receded): the button is gone.
    expect($(view.container, '[data-activity]')?.dataset['recede']).toBe('true')
    expect(strip.cursorAction).toBe(false)
    click(byLabel(view.container, 'Pause'))
    await settle(r)
    expect(strip.cursorAction).toBe(true)
    act(() => strip.options.onCursorAction?.())
    await settle(r)
    expect(strip.loop).toEqual({ fromOcc: 1, toOcc: 1 })
    expect(byLabel(view.container, 'Loop start')?.textContent).toContain('Bar 2')
    // Never shown in Repeat mode: the loop band's ✕ leaves it.
    expect(strip.cursorAction).toBe(false)
    expect(view.container.textContent).not.toContain('Stop repeating')
  })

  it('while playing, the cursor button shows with the chrome; near the cursor or a tap reveals it (U14)', async () => {
    const r = await rig()
    practiceRequest.value = { pieceId: r.pieceId }
    view = mount(<PracticeViewWith env={r.env} />)
    await settle(r)
    const strip = r.strips.at(-1)!
    const screen = () => $(view!.container, '[data-activity]')!
    const stage = $(view.container, '[data-testid="strip-host"]')!.parentElement!
    // happy-dom lays nothing out: the stage is 0 px wide, so its cursor line is at x = 0.
    const pointer = (type: string, clientX: number, pointerType = 'mouse') =>
      act(() => {
        const ev = new Event(type, { bubbles: true })
        Object.assign(ev, { clientX, pointerType })
        stage.dispatchEvent(ev)
      })
    click(byLabel(view.container, 'Start'))
    await settle(r)
    expect(strip.cursorAction).toBe(true) // the chrome is still revealed
    act(() => r.clock.advance(RECEDE_DELAY_MS))
    await settle(r, 1)
    expect(screen().dataset['recede']).toBe('true')
    expect(strip.cursorAction).toBe(false)
    // A mouse far from the cursor line does nothing; near it, the chrome and the button return.
    pointer('pointermove', 200)
    await settle(r, 1)
    expect(screen().dataset['recede']).toBe('true')
    pointer('pointermove', 40)
    await settle(r, 1)
    expect(screen().dataset['recede']).toBeUndefined()
    expect(strip.cursorAction).toBe(true)
    act(() => r.clock.advance(REVEAL_MS))
    await settle(r, 1)
    expect(strip.cursorAction).toBe(false)
    // A tap anywhere on the stage leaves focus mode.
    pointer('pointerdown', 500, 'touch')
    await settle(r, 1)
    expect(screen().dataset['recede']).toBeUndefined()
    expect(strip.cursorAction).toBe(true)
    // Pressed while playing: pause, then Repeat mode with a one-bar loop at the cursor's bar.
    act(() => strip.options.onCursorAction?.())
    await settle(r)
    expect(byLabel(view.container, 'Pause')).toBeNull()
    expect(strip.loop).toEqual({ fromOcc: 0, toOcc: 0 })
    expect(strip.cursorAction).toBe(false)
  })

  describe('the Metronome switch (U87, P20)', () => {
    async function opened(env?: Partial<PracticeEnv>) {
      const r = await rig()
      practiceRequest.value = { pieceId: r.pieceId }
      view = mount(<PracticeViewWith env={{ ...r.env, ...env }} />)
      await settle(r)
      return r
    }
    const metronome = () => menuSwitch(view!.container, 'Metronome')

    it('sits in the footer menu, off by default; on and off edit metronome.enabled and prime audio once', async () => {
      let primed = 0
      const r = await opened({ primeAudio: () => primed++ })
      expect(metronome().checked).toBe(false)
      expect(metronome().disabled).toBe(false)
      click(metronome())
      await settle(r, 1)
      expect(settings.value.metronome.enabled).toBe(true)
      expect(settings.value.metronome.keepTime).toBe(true)
      expect(metronome().checked).toBe(true)
      expect(primed).toBe(1)
      click(metronome())
      await settle(r, 1)
      expect(settings.value.metronome.enabled).toBe(false)
      expect(metronome().checked).toBe(false)
      expect(primed).toBe(1)
    })

    it('in Keep time it shows and edits that preference; the general one returns in another mode', async () => {
      const r = await opened()
      const mode = (name: string) => {
        click($$(view!.container, '[data-mode-choice] [role="radio"]').find((el) => el.textContent === name))
        return settle(r, 1)
      }
      expect(metronome().checked).toBe(false)
      await mode('Keep time')
      expect(metronome().checked).toBe(true)
      click(metronome())
      await settle(r, 1)
      expect(settings.value.metronome).toMatchObject({ enabled: false, keepTime: false })
      expect(metronome().checked).toBe(false)
      click(metronome())
      await settle(r, 1)
      expect(settings.value.metronome).toMatchObject({ enabled: false, keepTime: true })
      await mode('Listen')
      expect(metronome().checked).toBe(false)
      expect(settings.value.metronome.enabled).toBe(false)
    })

    it('is disabled when Web Audio is unavailable', async () => {
      await opened({ hasWebAudio: () => false })
      expect(metronome().disabled).toBe(true)
    })

    it('is in the phone menu too', async () => {
      const restore = onScreen('phone')
      try {
        let primed = 0
        const r = await opened({ primeAudio: () => primed++ })
        click(byLabel($(view!.container, '[data-testid="practice-bar"]')!, 'Menu'))
        await settle(r, 1)
        const menu = $(view!.container, 'div[role="dialog"][aria-label="Menu"]')!
        const row = $$(menu, 'label').find((el) => el.textContent?.trim() === 'Metronome')!
        const input = row.querySelector<HTMLInputElement>('input[role="switch"]')!
        expect(input.checked).toBe(false)
        click(input)
        await settle(r, 1)
        expect(settings.value.metronome.enabled).toBe(true)
        expect(primed).toBe(1)
      } finally {
        restore()
      }
    })
  })

  describe('footer menu (U76)', () => {
    const menuButton = () => byLabel($(view!.container, 'footer')!, 'Menu')!
    const panel = () => byLabel(view!.container, 'Practice menu')
    /** Lets the 160 ms fade-out finish. */
    const faded = () =>
      act(async () => {
        await new Promise((res) => setTimeout(res, 400))
      })

    async function opened(): Promise<Rig> {
      const r = await rig()
      practiceRequest.value = { pieceId: r.pieceId }
      view = mount(<PracticeViewWith env={r.env} />)
      await settle(r)
      return r
    }

    it('opens a popover dialog with Note names, Metronome and Show keys; aria-expanded follows', async () => {
      await opened()
      const button = menuButton()
      expect(button.getAttribute('aria-haspopup')).toBe('dialog')
      expect(button.getAttribute('aria-expanded')).toBe('false')
      expect(panel()).toBeNull()
      click(button)
      expect(button.getAttribute('aria-expanded')).toBe('true')
      const dialog = panel()!
      expect(dialog.getAttribute('role')).toBe('dialog')
      expect(dialog.getAttribute('aria-modal')).toBeNull()
      expect(
        [...dialog.children].map(
          (row) => row.textContent?.trim().match(/^(Note names|Metronome|Show keys|Progress|Record performance)/)?.[0],
        ),
      ).toEqual(['Note names', 'Metronome', 'Show keys', 'Progress', 'Record performance'])
      expect(hasRecordIcon(byLabel(dialog, 'Record performance'))).toBe(true)
      expect(byLabel(dialog, 'Faster by 5 percent')).toBeNull()
      expect(byLabel(dialog, 'Note names on the score')).not.toBeNull()
      expect(accessibleMenuSwitches(dialog)).toHaveLength(2)
      expect(dialog.contains(document.activeElement)).toBe(true)
      // The Menu button again closes it.
      click(button)
      expect(button.getAttribute('aria-expanded')).toBe('false')
      await faded()
      expect(panel()).toBeNull()
    })

    it('Escape closes it and returns focus to the Menu button', async () => {
      await opened()
      const dialog = openMenu(view!.container)
      press(dialog, 'Escape')
      expect(menuButton().getAttribute('aria-expanded')).toBe('false')
      expect(document.activeElement).toBe(menuButton())
      await faded()
      expect(panel()).toBeNull()
    })

    it('a press outside the menu closes it; one inside does not', async () => {
      await opened()
      const dialog = openMenu(view!.container)
      act(() => {
        dialog.dispatchEvent(new Event('pointerdown', { bubbles: true }))
      })
      expect(menuButton().getAttribute('aria-expanded')).toBe('true')
      act(() => {
        $(view!.container, 'header')!.dispatchEvent(new Event('pointerdown', { bubbles: true }))
      })
      expect(menuButton().getAttribute('aria-expanded')).toBe('false')
    })

    it('closes when playback starts', async () => {
      const r = await opened()
      openMenu(view!.container)
      click(byLabel(view!.container, 'Start'))
      await settle(r)
      expect(byLabel(view!.container, 'Pause')).not.toBeNull()
      expect(menuButton().getAttribute('aria-expanded')).toBe('false')
    })

    it('Show keys is a switch in the menu; Speed stays in the footer outside it', async () => {
      const r = await opened()
      const footer = $(view!.container, 'footer')!
      expect(byLabel(footer, 'Show keys')).toBeNull()
      expect(byLabel(footer, 'Faster by 5 percent')).not.toBeNull()
      const dialog = openMenu(view!.container)
      expect(byLabel(dialog, 'Faster by 5 percent')).toBeNull()
      const keys = menuSwitch(view!.container, 'Show keys')
      expect(keys.checked).toBe(false)
      expect($(view!.container, '[aria-label="Keyboard guide"]')).toBeNull()
      click(keys)
      await settle(r, 1)
      expect(menuSwitch(view!.container, 'Show keys').checked).toBe(true)
      expect($(view!.container, '[aria-label="Keyboard guide"]')).not.toBeNull()
      // The menu stays open while toggling.
      expect(menuButton().getAttribute('aria-expanded')).toBe('true')
    })
  })

  it('the chrome recedes while playing and comes back on a tap near it or on pause (U13)', async () => {
    const r = await rig()
    practiceRequest.value = { pieceId: r.pieceId }
    view = mount(<PracticeViewWith env={r.env} />)
    await settle(r)
    const screen = () => $(view!.container, '[data-activity]')!
    click(byLabel(view.container, 'Start'))
    await settle(r)
    expect(screen().dataset['recede']).toBeUndefined()
    act(() => r.clock.advance(RECEDE_DELAY_MS))
    await settle(r, 1)
    expect(screen().dataset['recede']).toBe('true')
    // A tablet's header stays and takes input (U93 revised); the footer tools recede.
    expect($(view.container, 'header')!.hasAttribute('inert')).toBe(false)
    expect($(view.container, '[data-testid="footer-tools-slot"]')!.hasAttribute('inert')).toBe(true)
    // A tap on the footer brings them back for a while; the main button never recedes.
    act(() => {
      $(view!.container, 'footer')!.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    })
    await settle(r, 1)
    expect(screen().dataset['recede']).toBeUndefined()
    expect($(view.container, 'header')!.hasAttribute('inert')).toBe(false)
    expect($(view.container, '[data-testid="footer-tools-slot"]')!.hasAttribute('inert')).toBe(false)
    act(() => r.clock.advance(REVEAL_MS))
    await settle(r, 1)
    expect(screen().dataset['recede']).toBe('true')
    // On a tablet a mouse press on the score far from the cursor line does not (a phone's does, U93).
    act(() => {
      $(view!.container, '[data-repeat-bounds]')!.dispatchEvent(
        Object.assign(new Event('pointerdown', { bubbles: true }), { pointerType: 'mouse', clientX: 9999 }),
      )
    })
    await settle(r, 1)
    expect(screen().dataset['recede']).toBe('true')
    expect($(view.container, '[data-testid="practice-bar-slot"]')).toBeNull()
    // Safari pointer clicks need not focus the play button: Tab can originate on the document.
    act(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }))
    })
    await settle(r, 1)
    expect(screen().dataset['recede']).toBeUndefined()
    // Error feedback remains the damage vignette; there is no text over the score.
    act(() => {
      r.midi.on(70, r.clock.now)
      r.frames.flush()
    })
    await settle(r, 2)
    expect($(view.container, '[data-testid="wrong-note-flash"]')).not.toBeNull()
    expect(view.container.textContent).not.toContain('Wrong key')
    click(byLabel(view.container, 'Pause'))
    await settle(r, 1)
    expect(screen().dataset['recede']).toBeUndefined()
  })

  it('the repeat options set the target and default to a 75% to 100% ladder at the written tempo', async () => {
    const r = await rig()
    practiceRequest.value = { pieceId: r.pieceId }
    view = mount(<PracticeViewWith env={r.env} />)
    await settle(r)
    act(() => r.strips.at(-1)!.options.onCursorAction?.())
    await settle(r)
    const panel = $(view.container, '[data-testid="repeat-controls"]')!
    const goal = $(panel, 'button[aria-haspopup="dialog"]')!
    expect($(panel, '[role="dialog"]')).toBeNull()
    click(goal)
    await settle(r)
    const options = $(panel, '[role="dialog"][aria-label="Repeat options"]')!
    expect(goal.getAttribute('aria-expanded')).toBe('true')
    // Focusable, so a press inside it keeps Escape working in WebKit (practice-reload.spec.ts).
    expect(options.getAttribute('tabindex')).toBe('-1')
    // Repeat until: No limit, 3, 5, 10 clean in a row.
    const until = $(options, '[role="radiogroup"][aria-label="Repeat until"]')!
    expect($$(until, '[role="radio"]').map((b) => b.textContent)).toEqual(['No limit', '3', '5', '10'])
    click(byText(until, '3', 'button'))
    await settle(r)
    expect($(panel, '[data-testid="target-line"]')?.textContent).toBe('Until 3 clean')
    // The ladder is off and previews the default climb before changing the speed.
    expect($(panel, '[data-testid="ladder-line"]')).toBeNull()
    const ladder = $(options, 'input[role="switch"]') as HTMLInputElement
    expect(ladder.closest('label')?.textContent).toContain('Build up from 75% to 100%')
    act(() => {
      ladder.checked = true
      ladder.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await settle(r)
    const goals = $(options, '[role="radiogroup"][aria-label="Ladder goal"]')!
    expect($$(goals, '[role="radio"]').map((b) => b.textContent)).toEqual(['100%', '125%', '150%', '200%'])
    expect(byText(goals, '100%', 'button')?.getAttribute('aria-checked')).toBe('true')
    expect($(panel, '[data-testid="ladder-line"]')?.textContent).toBe('75% → 100%')
    click(byText(goals, '150%', 'button'))
    await settle(r)
    expect($(panel, '[data-testid="ladder-line"]')?.textContent).toBe('75% → 150%')
    act(() => r.clock.advance(1500))
    await settle(r)
    const saved = await r.storage.getPiece(r.pieceId)
    expect(saved).toMatchObject({ lastMultiplier: 0.75, ladder: { goal: 1.5, step: 0.05 } })
    act(() => {
      ladder.checked = false
      ladder.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await settle(r)
    // The ladder's half folds away first (U207).
    await act(async () => {
      await new Promise((res) => setTimeout(res, 350))
    })
    expect($(panel, '[data-testid="ladder-line"]')).toBeNull()
    act(() => r.clock.advance(1500))
    await settle(r)
    expect((await r.storage.getPiece(r.pieceId))?.ladder).toBeNull()
    // Escape closes the options.
    press($(options, '[role="radio"]'), 'Escape')
    await settle(r)
    await faded()
    expect($(panel, '[role="dialog"]')).toBeNull()
  })

  it('remembers hands, passage and speed on the piece', async () => {
    const r = await rig()
    practiceRequest.value = { pieceId: r.pieceId }
    view = mount(<PracticeViewWith env={r.env} />)
    await settle(r)
    act(() => r.strips.at(-1)!.options.onCursorAction?.())
    await settle(r)
    click(byLabel(view.container, 'Move loop end one bar later'))
    act(() => r.clock.advance(1500))
    await settle(r)
    const piece = await r.storage.getPiece(r.pieceId)
    expect(piece?.lastPassage).toEqual({ fromOcc: 0, toOcc: 1 })
  })

  describe('portrait page mode', () => {
    let portrait = false
    const listeners = new Set<() => void>()
    const original = window.matchMedia

    beforeEach(() => {
      portrait = false
      listeners.clear()
      window.matchMedia = ((query: string) => ({
        get matches() {
          return query.includes('portrait') ? portrait : false
        },
        media: query,
        addEventListener: (_: string, fn: () => void) => listeners.add(fn),
        removeEventListener: (_: string, fn: () => void) => listeners.delete(fn),
      })) as unknown as typeof window.matchMedia
    })

    afterEach(() => {
      window.matchMedia = original
    })

    /** A rig recording each view's mode and prepare options. */
    async function pageRig() {
      const r = await rig()
      const modes: (string | undefined)[] = []
      const prepared: { mode?: string; pageWidth?: number; pageMaxWidth?: number }[] = []
      const env: PracticeEnv = {
        ...r.env,
        prepare: async (_s, _i, options) => {
          prepared.push({
            ...(options.mode ? { mode: options.mode } : {}),
            ...(options.pageWidth ? { pageWidth: options.pageWidth } : {}),
            ...(options.pageMaxWidth ? { pageMaxWidth: options.pageMaxWidth } : {}),
          })
          return { key: 'fake' } as unknown as PreparedLayout
        },
        createStrip: (host, layout, options, mode) => {
          modes.push(mode)
          return r.env.createStrip(host, layout, options, mode)
        },
      }
      return { ...r, env, modes, prepared }
    }

    const rotate = (to: boolean) =>
      act(() => {
        portrait = to
        for (const fn of [...listeners]) fn()
      })

    it('portrait creates the page view, landscape the strip, and a rotation swaps them in place', async () => {
      portrait = true
      const r = await pageRig()
      practiceRequest.value = { pieceId: r.pieceId }
      view = mount(<PracticeViewWith env={r.env} />)
      await settle(r)
      expect(r.modes).toEqual(['page'])
      expect(r.prepared.at(-1)?.mode).toBe('page')
      expect(r.prepared.at(-1)?.pageWidth).toBeGreaterThan(0)
      expect(r.strips[0]!.options.initialZoom).toBe(1)

      rotate(false)
      await settle(r)
      expect(r.modes).toEqual(['page', 'strip'])
      expect(r.strips[0]!.destroyed).toBe(true)
      expect(r.prepared.at(-1)?.mode).toBeUndefined()
      expect($(view.container, '[data-testid="strip-host"]')?.dataset['mode']).toBe('strip')

      rotate(true)
      await settle(r)
      expect(r.modes).toEqual(['page', 'strip', 'page'])
      expect(r.strips[1]!.destroyed).toBe(true)
    })

    it('page zoom persists apart from the strip zoom and re-prepares the page', async () => {
      portrait = true
      const r = await pageRig()
      practiceRequest.value = { pieceId: r.pieceId }
      view = mount(<PracticeViewWith env={r.env} />)
      await settle(r)
      const width = r.prepared.at(-1)!.pageWidth!
      act(() => r.strips.at(-1)!.options.onZoomChange?.(2))
      await settle(r)
      expect(settings.value.view.pageZoom).toBe(2)
      expect(settings.value.view.zoom).toBe(1)
      expect(r.modes).toEqual(['page', 'page'])
      expect(r.prepared.at(-1)!.pageWidth!).toBeLessThan(width)
      expect(r.strips.at(-1)!.options.initialZoom).toBe(2)
      // The zoomed page is still capped at the width it was engraved for and fitted (R17).
      expect(r.prepared.at(-1)!.pageMaxWidth).toBe(r.prepared.at(-1)!.pageWidth)
      expect(r.strips.at(-1)!.options.fitWidth).toBe(true)
    })

    it('a tablet-size upright page is capped and fitted to the stage, with no image zoom (R17)', async () => {
      portrait = true
      const r = await pageRig()
      practiceRequest.value = { pieceId: r.pieceId }
      view = mount(<PracticeViewWith env={r.env} />)
      await settle(r)
      expect(r.modes).toEqual(['page'])
      expect(r.prepared.at(-1)!.pageMaxWidth).toBe(r.prepared.at(-1)!.pageWidth)
      const options = r.strips.at(-1)!.options
      expect(options.fitWidth).toBe(true)
      // Pinching re-engraves at the saved page zoom away from a phone (U83 is phone-only).
      expect(options.imageZoom).toBe(false)
      expect(options.initialMagnify).toBe(1)

      // The strip on its side is not fitted.
      rotate(false)
      await settle(r)
      expect(r.modes).toEqual(['page', 'strip'])
      expect(r.prepared.at(-1)!.pageMaxWidth).toBeUndefined()
      expect(r.strips.at(-1)!.options.fitWidth).toBe(false)
      expect(r.strips.at(-1)!.options.imageZoom).toBe(false)
    })
  })

  describe('phone-size screens (U80)', () => {
    let sideways = false
    const original = window.matchMedia

    beforeEach(() => {
      sideways = false
      window.matchMedia = ((query: string) => ({
        get matches() {
          if (query === PHONE_QUERY) return true
          if (query === PHONE_LANDSCAPE_QUERY) return sideways
          return query.includes('portrait') ? !sideways : false
        },
        media: query,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
      })) as unknown as typeof window.matchMedia
    })

    afterEach(() => {
      window.matchMedia = original
    })

    /** A rig recording each preparation's page options. */
    async function phoneRig() {
      const r = await rig()
      const prepared: { mode?: string; pageWidth?: number; pageMaxWidth?: number }[] = []
      const env: PracticeEnv = {
        ...r.env,
        prepare: async (_s, _i, options) => {
          prepared.push({
            ...(options.mode ? { mode: options.mode } : {}),
            ...(options.pageWidth ? { pageWidth: options.pageWidth } : {}),
            ...(options.pageMaxWidth ? { pageMaxWidth: options.pageMaxWidth } : {}),
          })
          return { key: 'fake' } as unknown as PreparedLayout
        },
      }
      practiceRequest.value = { pieceId: r.pieceId }
      view = mount(<PracticeViewWith env={env} />)
      await settle(r)
      return { ...r, env, prepared, root: view.container }
    }
    /** A sheet, or the bar's menu (U217). */
    const dialog = () => document.querySelector<HTMLElement>('dialog[open], div[role="dialog"][aria-label="Menu"]')
    const bar = (root: HTMLElement) => $(root, '[data-testid="practice-bar"]')!

    it('upright: one top bar instead of the header and footer; the menu holds the tools', async () => {
      const r = await phoneRig()
      const root = r.root
      expect($(root, '[data-activity]')?.dataset['compact']).toBe('true')
      expect($(root, 'footer')).toBeNull()
      expect($(root, '[data-testid="practice-header"]')).toBeNull()
      expect($(bar(root), 'h1')?.textContent).toBe('Two Hands')
      for (const name of ['Back to Library', 'Left hand', 'Start', 'Right hand', 'Menu'])
        expect(byLabel(bar(root), name), name).not.toBeNull()
      expect(byLabel(bar(root), 'Piece overview'), 'the overview has its own row upright').toBeNull()
      expect($$(root, '[aria-label="Piece overview"]')).toHaveLength(1)
      expect($(bar(root), '[data-state="connected"]'), 'no connection chip in the bar: it is in the menu').toBeNull()
      // The page is engraved to the stage width, capped there, and fitted (R17).
      expect(r.prepared.at(-1)?.mode).toBe('page')
      expect(r.prepared.at(-1)?.pageMaxWidth).toBe(r.prepared.at(-1)?.pageWidth)
      expect(r.strips.at(-1)!.options.fitWidth).toBe(true)
      // A phone's page magnifies like a photo (U83), engraved at zoom 1.
      expect(r.strips.at(-1)!.options.imageZoom).toBe(true)
      expect(r.strips.at(-1)!.options.initialZoom).toBe(1)
      // Nothing of the footer is on screen until the menu opens.
      expect(byLabel(root, 'Open speed options')).toBeNull()
      expect(byLabel(root, 'Note names on the score')).toBeNull()
      expect(dialog()).toBeNull()

      click(byLabel(bar(root), 'Menu'))
      await settle(r, 1)
      const menu = dialog()!
      expect(menu.getAttribute('aria-label')).toBe('Menu')
      expect(menu.textContent).toContain('Speed')
      expect(byLabel(menu, 'Note names on the score')).not.toBeNull()
      const switches = accessibleMenuSwitches(menu).map(switchName)
      expect(switches).toEqual(['Metronome', 'Show keys'])
      expect(hasRecordIcon(byLabel(menu, 'Record performance'))).toBe(true)
      expect(byLabel(menu, 'MIDI status: Connected · Test piano. Open Piano and sound')?.textContent).toBe('Test piano')
      expect(byLabel(menu, 'Settings')).not.toBeNull()
      // Show keys opens the guide slot from the menu.
      const keys = accessibleMenuSwitches(menu).find((el) => switchName(el) === 'Show keys')
      click(keys)
      await settle(r, 1)
      expect($(root, '[data-testid="guide-slot"]')?.dataset['open']).toBe('true')
      click(byLabel(menu, 'Settings'))
      expect(settingsOpen.value).toBe(true)
      expect(byLabel(bar(root), 'Menu')?.getAttribute('aria-expanded')).toBe('false')
    })

    it('on its side: the overview and the hands share the bar, no guide, no Show keys', async () => {
      sideways = true
      const r = await phoneRig()
      const root = r.root
      expect($(root, '[data-activity]')?.dataset['sideways']).toBe('true')
      expect(r.prepared.at(-1)?.mode).toBeUndefined()
      expect(r.strips.at(-1)!.options.fitWidth).toBe(false)
      expect($(bar(root), 'h1')?.textContent).toBe('Two Hands')
      expect(byLabel(bar(root), 'Piece overview'), 'the overview in the bar').not.toBeNull()
      expect($$(root, '[aria-label="Piece overview"]')).toHaveLength(1)
      for (const name of ['Left hand', 'Start', 'Right hand', 'Menu'])
        expect(byLabel(bar(root), name), name).not.toBeNull()
      click(byLabel(bar(root), 'Menu'))
      await settle(r, 1)
      const menu = dialog()!
      const switches = accessibleMenuSwitches(menu).map(switchName)
      expect(switches).toEqual(['Metronome'])
      expect(byLabel(menu, 'MIDI status: Connected · Test piano. Open Piano and sound')?.textContent).toBe('Test piano')
      expect($(root, '[data-testid="guide-slot"]')?.dataset['open']).toBe('false')
    })

    /** A pointer press on the score, far from the cursor line. */
    const pressStage = (root: HTMLElement, pointerType: 'mouse' | 'touch') =>
      act(() => {
        $(root, '[data-repeat-bounds]')!.dispatchEvent(
          Object.assign(new Event('pointerdown', { bubbles: true }), { pointerType, clientX: 9999 }),
        )
      })

    for (const side of [false, true])
      it(`${side ? 'on its side' : 'upright'}: focus mode hides the whole bar; a press on the score or a pause brings it back (U93)`, async () => {
        sideways = side
        const r = await phoneRig()
        const root = r.root
        const screen = () => $(root, '[data-activity]')!
        const slot = $(root, '[data-testid="practice-bar-slot"]')!
        expect(bar(root).parentElement?.parentElement).toBe(slot)
        click(byLabel(bar(root), 'Menu'))
        await settle(r, 1)
        expect(dialog()).not.toBeNull()
        click(byLabel(bar(root), 'Start'))
        await settle(r)
        expect(byLabel(bar(root), 'Menu')?.getAttribute('aria-expanded')).toBe('false')
        // The bar stays for the recede delay, so Pause does not vanish under the finger.
        expect(bar(root).inert).toBe(false)
        act(() => r.clock.advance(RECEDE_DELAY_MS))
        await settle(r, 1)
        expect(screen().dataset['recede']).toBe('true')
        expect(bar(root).inert, 'hidden controls take no focus or taps').toBe(true)
        // On its side the overview goes with the bar; upright it keeps its own row.
        expect(byLabel(bar(root), 'Piece overview') !== null).toBe(side)
        expect($$(root, '[aria-label="Piece overview"]')).toHaveLength(1)
        // Any press on the score brings the bar back, a mouse too (the bar holds Pause).
        for (const pointer of ['mouse', 'touch'] as const) {
          pressStage(root, pointer)
          await settle(r, 1)
          expect(screen().dataset['recede'], pointer).toBeUndefined()
          expect(bar(root).inert, pointer).toBe(false)
          act(() => r.clock.advance(REVEAL_MS))
          await settle(r, 1)
          expect(screen().dataset['recede'], pointer).toBe('true')
        }
        pressStage(root, 'touch')
        await settle(r, 1)
        click(byLabel(bar(root), 'Pause'))
        await settle(r, 1)
        expect(screen().dataset['recede']).toBeUndefined()
        expect(bar(root).inert).toBe(false)
        expect(byLabel(bar(root), 'Resume') ?? byLabel(bar(root), 'Start')).not.toBeNull()
      })

    it('the tap that brings the hidden bar back does not seek; a tap while it shows does (U93)', async () => {
      const r = await phoneRig()
      const root = r.root
      const overview = byLabel(root, 'Piece overview')!
      const strip = r.strips.at(-1)!
      click(byLabel(bar(root), 'Start'))
      await settle(r)
      act(() => r.clock.advance(RECEDE_DELAY_MS))
      await settle(r, 1)
      expect($(root, '[data-activity]')?.dataset['recede']).toBe('true')
      expect(overview.getAttribute('aria-valuetext')).toMatch(/^Bar 1 of 2/)
      // The view reports the tap on release, after the press reached the stage.
      pressStage(root, 'touch')
      act(() => strip.options.onSeekRequest?.(1))
      await settle(r, 1)
      expect($(root, '[data-activity]')?.dataset['recede']).toBeUndefined()
      expect(overview.getAttribute('aria-valuetext'), 'the revealing tap only reveals').toMatch(/^Bar 1 of 2/)
      expect(byLabel(bar(root), 'Pause')).not.toBeNull()
      // With the bar showing, a tap seeks as before.
      pressStage(root, 'touch')
      act(() => strip.options.onSeekRequest?.(1))
      await settle(r, 1)
      expect(overview.getAttribute('aria-valuetext')).toMatch(/^Bar 2 of 2/)
      expect(byLabel(bar(root), 'Pause')).not.toBeNull()
    })

    it('upright, Repeat has its own row under the overview: selector, ⋯ (a sheet) and ✕; it folds while playing', async () => {
      const r = await phoneRig()
      const root = r.root
      act(() => r.strips.at(-1)!.options.onCursorAction?.())
      await settle(r)
      const slot = $(root, '[data-testid="repeat-slot"]')!
      const panel = $(slot, '[data-testid="repeat-controls"]')!
      expect(panel.dataset['layout']).toBe('docked')
      expect($(root, '[data-repeat-bounds] [data-testid="repeat-controls"]'), 'not over the score').toBeNull()
      // The overview row comes first, then the Repeat row (U11: the overview's row is its own).
      const overview = byLabel(root, 'Piece overview')!
      expect(overview.compareDocumentPosition(slot) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
      expect(panel.textContent).not.toContain('Bars')
      expect(byLabel(panel, 'Exit repeat')).not.toBeNull()
      const more = $(panel, 'button[aria-haspopup="dialog"]')!
      expect(more.getAttribute('aria-label')).toBe('Repeat options: repeat with no limit')
      expect($(panel, '[data-testid="repeat-goal-dot"]')).toBeNull()
      click(more)
      await settle(r, 1)
      const sheet = dialog()!
      expect(sheet.getAttribute('aria-label')).toBe('Repeat options')
      click(byText($(sheet, '[role="radiogroup"][aria-label="Repeat until"]')!, '5', 'button'))
      await settle(r, 1)
      expect(more.getAttribute('aria-label')).toBe('Repeat options: until 5 clean in a row')
      expect($(panel, '[data-testid="repeat-goal-dot"]')).not.toBeNull()
      // Playing closes the sheet and folds the row away; a tap on it brings it back.
      click(byLabel(bar(root), 'Start'))
      await settle(r)
      expect(more.getAttribute('aria-expanded')).toBe('false')
      act(() => r.clock.advance(RECEDE_DELAY_MS))
      await settle(r, 1)
      expect($(root, '[data-activity]')?.dataset['recede']).toBe('true')
      expect(slot.inert).toBe(true)
      pressStage(root, 'touch')
      await settle(r, 1)
      expect(slot.inert).toBe(false)
    })

    it('on its side, Repeat floats over the score with ⋯ and ✕, and recedes with the chrome', async () => {
      sideways = true
      const r = await phoneRig()
      const root = r.root
      act(() => r.strips.at(-1)!.options.onCursorAction?.())
      await settle(r)
      expect($(root, '[data-testid="repeat-slot"]')).toBeNull()
      const panel = $(root, '[data-repeat-bounds] [data-testid="repeat-controls"]')!
      expect(panel.dataset['layout']).toBe('compact')
      expect(byLabel(panel, 'Exit repeat')).not.toBeNull()
      expect($(panel, 'button[aria-haspopup="dialog"]')?.getAttribute('aria-label')).toMatch(/^Repeat options: /)
      click(byLabel(bar(root), 'Start'))
      await settle(r)
      act(() => r.clock.advance(RECEDE_DELAY_MS))
      await settle(r, 1)
      expect($(root, '[data-activity]')?.dataset['recede']).toBe('true')
      // A touch anywhere on the score brings the chrome back (U13).
      act(() => {
        $(root, '[data-repeat-bounds]')!.dispatchEvent(
          Object.assign(new Event('pointerdown', { bubbles: true }), { pointerType: 'touch' }),
        )
      })
      await settle(r, 1)
      expect($(root, '[data-activity]')?.dataset['recede']).toBeUndefined()
    })
  })
})
