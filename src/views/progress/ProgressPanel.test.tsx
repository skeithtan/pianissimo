// @vitest-environment happy-dom
import 'fake-indexeddb/auto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act } from 'preact/test-utils'
import { resetAppStateForTests, updateSettings } from '../../app/state'
import { comparisonContext } from '../../core/history/testkit'
import type { PianissimoStorage } from '../../core/storage'
import { attemptFor, importPiece, openFresh } from '../../core/storage/testkit'
import { DEVICE_DATES, untranslatedText, usePseudoCatalog } from '../shared/catalogTesting'
import { sessionDismissals } from '../shared/suggestions'
import { $, $$, byLabel, byText, click, mount, type Mounted } from '../shared/testing'
import { ProgressPanel } from './ProgressPanel'

const settle = (ms = 10) =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms))
  })
async function until(done: () => boolean, timeoutMs = 3000): Promise<void> {
  const end = Date.now() + timeoutMs
  while (!done() && Date.now() < end) await settle()
  expect(done()).toBe(true)
}

let view: Mounted | null = null
let storage: PianissimoStorage
const onPractice = vi.fn()
const onOpenSettings = vi.fn()

beforeEach(async () => {
  resetAppStateForTests()
  storage = await openFresh()
  sessionDismissals.clear()
  vi.clearAllMocks()
})
afterEach(() => {
  view?.unmount()
  view = null
  storage.close()
})

const getStorage = () => Promise.resolve(storage)
async function open(pieceId: string): Promise<HTMLElement> {
  view = mount(
    <ProgressPanel pieceId={pieceId} storage={getStorage} onPractice={onPractice} onOpenSettings={onOpenSettings} />,
  )
  const root = view.container
  await until(() => !/Loading/.test(root.textContent ?? ''))
  return root
}
const button = (root: ParentNode, text: string) =>
  $$(root, 'button').find((b) => b.textContent?.trim() === text) as HTMLButtonElement | undefined

describe('<ProgressPanel>', () => {
  it('says plainly when there is nothing in each section', async () => {
    const { piece } = await importPiece(storage, 'v1')
    const root = await open(piece.id)
    expect($$(root, 'h3').map((h) => h.textContent)).toEqual(['Work on next', 'The whole piece', 'Past passes'])
    expect(byText(root, 'Nothing to work on right now.')).not.toBeNull()
    expect(byText(root, 'No passes yet.')).not.toBeNull()
    expect($$(root, '[data-state="none"][aria-pressed]').length).toBeGreaterThan(0)
    expect(root.textContent).toContain('Each bar takes its color')
  })

  it('Work on next: hands a suggestion over, dismisses one, and is turned off and on for the piece', async () => {
    const { piece } = await importPiece(storage, 'v1')
    // Three error-bearing passes through bar 2 (occ 1) flag it. Queued: they are flushed first (RV7).
    for (let i = 0; i < 3; i += 1)
      storage.history.queueAttempt(attemptFor(piece.id, [[1, 'error']], { wrongAttacks: 1, passed: false }))
    const root = await open(piece.id)
    const card = $(root, '[data-suggestion]')!
    expect(card.textContent).toContain('Mistakes in bar 2 on 3 of your last 3 comparable passes.')
    click(button(card, 'Practice these bars'))
    expect(onPractice.mock.calls[0]![0]).toMatchObject({
      passage: { fromOcc: 0, toOcc: 2 },
      hands: 'both',
      multiplier: 1,
    })
    click($(root, '[data-testid="past-passes"]'))
    expect($$(root, '[data-context]')).toHaveLength(1)

    click(button(root, 'Turn off suggestions for this piece'))
    await until(() => $(root, '[data-state="disabled"]') !== null)
    expect((await storage.loadPieceHistory(piece.id)).disabled).toBe(true)
    click(button(root, 'Turn on suggestions'))
    await until(() => $(root, '[data-suggestion]') !== null)
    click(button(root, 'Not now'))
    await until(() => $(root, '[data-suggestion]') === null)
    // Its bar is not offered again, and there is nothing to turn off (U226).
    expect(byText(root, 'Nothing to work on right now.')).not.toBeNull()
    expect(button(root, 'Bar 2')).toBeUndefined()
    expect(button(root, 'Turn off suggestions for this piece')).toBeUndefined()
  })

  it('Work on next: points to Settings when suggestions are off there', async () => {
    const { piece } = await importPiece(storage, 'v1')
    updateSettings({ suggestions: { enabled: false } })
    const root = await open(piece.id)
    expect(root.textContent).toContain('switched off in Settings')
    expect(button(root, 'Turn on suggestions')).toBeUndefined()
    click(button(root, 'Open Settings'))
    expect(onOpenSettings).toHaveBeenCalled()
  })

  it('The whole piece: a bar says how its last passes went and is practiced with its neighbors (U187)', async () => {
    const { piece } = await importPiece(storage, 'v1')
    const right = comparisonContext({ hands: 'right', multiplier: 0.75 })
    const later = [
      [1, 'clean'],
      [2, 'clean'],
    ] as Parameters<typeof attemptFor>[1]
    for (const attempt of [
      attemptFor(piece.id, [[1, 'error']], { createdAt: 1_000, wrongAttacks: 1, passed: false, context: right }),
      attemptFor(piece.id, later, { createdAt: 2_000 }),
    ])
      storage.history.queueAttempt(attempt)
    const root = await open(piece.id)
    const bar = byLabel(root, 'Bar 2: Mistakes in 1 of its last 2 passes')!
    expect(bar.getAttribute('data-state')).toBe('shaky')
    expect(byLabel(root, 'Bar 3: Clean in its only pass')!.getAttribute('data-state')).toBe('clean')
    expect(byLabel(root, 'Bar 1: No full pass yet')!.getAttribute('data-state')).toBe('none')
    // No suggestion yet: Work on next offers the bar itself (U226).
    expect(root.textContent).toContain('No mistake has repeated yet. The latest ones were here:')
    click(button(root, 'Bar 2'))
    expect(onPractice.mock.calls[0]![0]).toMatchObject({ passage: { fromOcc: 0, toOcc: 2 }, hands: 'right' })
    click(bar)
    expect(bar.getAttribute('aria-pressed')).toBe('true')
    click(button(root, 'Work on bars 1–3'))
    expect(onPractice).toHaveBeenLastCalledWith({
      passage: { fromOcc: 0, toOcc: 2 },
      hands: 'right',
      multiplier: 0.75,
      context: {},
    })
  })

  it('Past passes: one row per context, the most recent first; a row unfolds to its history and a scorecard', async () => {
    const { piece } = await importPiece(storage, 'v1')
    const keepTime = comparisonContext({
      hands: 'right',
      multiplier: 0.75,
      transport: 'strict',
      matchingRules: 'strict-v1-tol-150ms',
    })
    const clean = attemptFor(piece.id, [[1, 'clean']], { createdAt: 1_000, completionTimeSec: 8.2 })
    const wrong = attemptFor(piece.id, [[1, 'error']], { createdAt: 2_000, wrongAttacks: 2, passed: false })
    const elsewhere = attemptFor(piece.id, [[1, 'clean']], {
      createdAt: 3_000,
      context: keepTime,
      completion: 'interrupted',
      interruptReason: 'pause',
    })
    // A pass from memory is a context of its own, never read as a Wait pass.
    const memorized = attemptFor(piece.id, [[1, 'clean']], {
      createdAt: 500,
      context: { ...comparisonContext(), memory: true },
    })
    await storage.addAttempts([clean, wrong, elsewhere, memorized])
    const root = await open(piece.id)
    // Folded, with how many there are (U187).
    const fold = $(root, '[data-testid="past-passes"]')!
    expect(fold.textContent).toBe('Past passes4')
    expect($$(root, '[data-context]')).toHaveLength(0)
    click(fold)
    const rows = $$(root, '[data-context]')
    expect(rows).toHaveLength(3)
    expect(rows[2]!.textContent).toContain('Memorize · Both hands at 1×')
    expect(rows[0]!.textContent).toContain('Keep time · ±150 ms · Right hand at 0.75×')
    expect(rows[0]!.textContent).toContain('1 pass · No clean pass yet')
    expect(rows[0]!.textContent).toContain('Paused') // never timed (RV2)
    expect(rows[1]!.textContent).toContain('Bars 11–17')
    expect(rows[1]!.textContent).toContain('Wait · Both hands at 1×')
    expect(rows[1]!.textContent).toContain('2 passes · Best clean: 8.2 s')
    expect(rows[1]!.textContent).toContain('2 wrong attacks')

    const summary = $(rows[1]!, '[aria-expanded]')!
    click(summary)
    expect(summary.getAttribute('aria-expanded')).toBe('true')
    const history = $(rows[1]!, '[data-panel="history"]')!
    // Only this context's passes (RV1).
    expect($$(history, '[data-attempt]').map((b) => b.getAttribute('data-attempt'))).toEqual([clean.id, wrong.id])
    click($(history, `[data-attempt="${clean.id}"]`))
    expect($(rows[1]!, '[data-completion] h2')?.textContent).toBe('Earlier attempt')
    expect(history.closest('[hidden]')).not.toBeNull()
    click(button(rows[1]!, 'Back to these passes'))
    expect(history.closest('[hidden]')).toBeNull()
    expect(document.activeElement).toBe($(history, `[data-attempt="${clean.id}"]`))
  })

  it('shows no text that bypasses the catalogs', async () => {
    const { piece } = await importPiece(storage, 'v1')
    for (let i = 0; i < 3; i += 1)
      storage.history.queueAttempt(attemptFor(piece.id, [[1, 'error']], { wrongAttacks: 1, passed: false }))
    await storage.history.flush()
    const restore = usePseudoCatalog()
    try {
      view = mount(
        <ProgressPanel
          pieceId={piece.id}
          storage={getStorage}
          onPractice={onPractice}
          onOpenSettings={onOpenSettings}
        />,
      )
      const root = view.container
      await until(() => $(root, '[data-suggestion]') !== null && $(root, '[data-testid="past-passes"]') !== null)
      await until(() => $(root, '[data-state="shaky"][aria-pressed]') !== null)
      click($(root, '[data-state="shaky"][aria-pressed]'))
      click($(root, '[data-testid="past-passes"]'))
      click($(root, '[data-context] [aria-expanded]'))
      expect(untranslatedText(root, DEVICE_DATES)).toEqual([])
    } finally {
      restore()
    }
  })
})
