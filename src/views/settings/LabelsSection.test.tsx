// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BASS_PRESET, DISABLED_RULE, TREBLE_PRESET } from '../../core/model/settings'
import { onBeforeApplyLabels, settings, updateSettings } from '../../app/state'
import { $, $$, byLabel, click, flush, type, type Mounted } from '../shared/testing'
import { openOverlay, openSection, radio, resetSettingsTestState, toggle } from './testkit'

let view: Mounted | null = null
beforeEach(() => {
  resetSettingsTestState()
  updateSettings({ naming: { system: 'letter' } })
})
afterEach(() => {
  view?.unmount()
  view = null
})

/** Open Settings on the Note names section. */
function openLabels(): HTMLElement {
  const opened = openOverlay()
  view = opened.view
  return openSection(opened.root, 'Reading help', 'Note names')
}

const rules = () => settings.value.labels.rules
const words = (panel: HTMLElement, clef: string) => $(panel, `[data-testid="band-${clef}"]`)?.textContent
const CLEF_NAMES: Record<string, string> = { G2: 'Treble', F4: 'Bass', C3: 'Alto' }
const staff = (panel: HTMLElement, clef: string) =>
  $$(panel, '[role="group"]').find((g) => $(g, ':scope > strong')?.textContent === CLEF_NAMES[clef])!
const named = (panel: HTMLElement, clef: string) =>
  $$(staff(panel, clef), 'text[data-named="true"]').map((t) => t.textContent)
/** Move one end of a clef's band with its range input. */
function slide(panel: HTMLElement, clef: string, end: 'Lower' | 'Upper', place: number): HTMLInputElement {
  const input = byLabel(staff(panel, clef), `${end} end of the green band`) as HTMLInputElement
  type(input, `${place}`)
  return input
}
/** One pointer event on a clef's staff: 560 wide without layout, its first note's place starting at 42. */
function pointer(panel: HTMLElement, clef: string, kind: string, x: number): void {
  const event = new Event(`pointer${kind}`, { bubbles: true })
  Object.assign(event, { clientX: x, isPrimary: true, button: 0, pointerId: 1 })
  flush(() => $(staff(panel, clef), 'svg')!.dispatchEvent(event))
}
const STEP = (560 - 42 - 4) / 18

describe('mode', () => {
  it('starts Off per the spec default, and the staves show what each mode names (U208)', () => {
    const panel = openLabels()
    expect(radio(panel, 'Note names on the score', 'Off').getAttribute('aria-checked')).toBe('true')
    expect(byLabel(panel, 'Choose which notes')).toBeNull()
    expect(byLabel(panel, 'Lower end of the green band')).toBeNull()
    expect(named(panel, 'G2')).toEqual([])
    click(radio(panel, 'Note names on the score', 'All'))
    expect(named(panel, 'G2')).toHaveLength(18)
    pointer(panel, 'G2', 'down', 50)
    pointer(panel, 'G2', 'up', 50)
    expect(rules()['G2']).toEqual(TREBLE_PRESET)
  })

  it('applies a mode change at once, calling the hook first, and only for a real change', () => {
    const calls: string[] = []
    onBeforeApplyLabels((next) => calls.push(`hook ${settings.peek().labels.mode} -> ${next.mode}`))
    const panel = openLabels()
    click(radio(panel, 'Note names on the score', 'All'))
    expect(calls).toEqual(['hook off -> all'])
    expect(settings.value.labels.mode).toBe('all')
    click(radio(panel, 'Note names on the score', 'All'))
    expect(calls).toHaveLength(1)
  })

  it('offers "Label tied notes" outside Off, off by default (U69)', () => {
    const panel = openLabels()
    expect(() => toggle(panel, 'Label tied notes')).toThrow()
    click(radio(panel, 'Note names on the score', 'All'))
    expect(toggle(panel, 'Label tied notes').checked).toBe(false)
    const drawn = () => $$(panel, 'label text').map((name) => name.getAttribute('data-named'))
    expect(drawn()).toEqual(['true', 'false'])
    click(toggle(panel, 'Label tied notes'))
    expect(settings.value.labels).toMatchObject({ mode: 'all', tiedContinuations: true })
    expect(drawn()).toEqual(['true', 'true'])
  })
})

describe('Cover the notes you know (U201)', () => {
  function openConditional(): HTMLElement {
    const panel = openLabels()
    click(radio(panel, 'Note names on the score', 'Conditional'))
    return panel
  }

  it('starts with one octave covered in each clef, and names the notes around it', () => {
    const panel = openConditional()
    expect(rules()).toEqual({ G2: TREBLE_PRESET, F4: BASS_PRESET })
    expect(words(panel, 'G2')).toBe('Names below C4 and above C5')
    expect(words(panel, 'F4')).toBe('Names below C3 and above C4')
    expect(named(panel, 'G2')).toEqual(['G', 'A', 'B', 'D', 'E', 'F', 'G', 'A', 'B', 'C'])
    expect((byLabel(panel, 'Reset') as HTMLButtonElement).disabled).toBe(true)
  })

  it('writes the notes in the chosen system, always with the octave in the summary', () => {
    updateSettings({ naming: { system: 'fixed-do', showOctave: false } })
    const panel = openConditional()
    expect(words(panel, 'G2')).toBe('Names below do4 and above do5')
    expect(named(panel, 'F4').slice(0, 3)).toEqual(['do', 're', 'mi'])
  })

  it('applies a slid end at once, for its clef only, and Reset brings both ranges back', () => {
    const hook = vi.fn()
    const panel = openConditional()
    onBeforeApplyLabels(hook)
    slide(panel, 'F4', 'Lower', 4)
    expect(hook).toHaveBeenCalledTimes(1)
    expect(rules()['F4']?.below).toEqual({ enabled: true, threshold: { step: 'G', alter: 0, octave: 2 } })
    expect(rules()['G2']).toEqual(TREBLE_PRESET)
    click(byLabel(panel, 'Reset'))
    expect(rules()).toEqual({ G2: TREBLE_PRESET, F4: BASS_PRESET })
  })

  it('never lets the ends cross, and an end at the edge names nothing beyond it', () => {
    const panel = openConditional()
    expect(slide(panel, 'G2', 'Lower', 17).value).toBe('10')
    expect(words(panel, 'G2')).toBe('Names below C5 and above C5')
    slide(panel, 'G2', 'Lower', 0)
    expect(words(panel, 'G2')).toBe('Names above C5')
    slide(panel, 'G2', 'Upper', 17)
    expect(words(panel, 'G2')).toBe('No names')
    expect(named(panel, 'G2')).toEqual([])
  })

  it('shows a drag as it goes, applies it when it ends, and drops one that became a scroll', () => {
    const hook = vi.fn()
    const panel = openConditional()
    onBeforeApplyLabels(hook)
    const upper = 42 + 11 * STEP
    pointer(panel, 'G2', 'down', upper)
    pointer(panel, 'G2', 'move', upper + STEP)
    pointer(panel, 'G2', 'move', upper + 2 * STEP)
    expect(words(panel, 'G2')).toBe('Names below C4 and above E5')
    expect(hook).not.toHaveBeenCalled()
    pointer(panel, 'G2', 'up', upper + 2 * STEP)
    expect(hook).toHaveBeenCalledTimes(1)
    expect(rules()['G2']?.above.threshold).toEqual({ step: 'E', alter: 0, octave: 5 })
    pointer(panel, 'G2', 'down', upper)
    pointer(panel, 'G2', 'move', upper - 3 * STEP)
    pointer(panel, 'G2', 'cancel', 0)
    expect(words(panel, 'G2')).toBe('Names below C4 and above E5')
    expect(hook).toHaveBeenCalledTimes(1)
  })

  it('keeps a touch on a handle from scrolling, and leaves the rest of the staff to scroll', () => {
    const touch = (panel: HTMLElement, x: number) => {
      const event = new Event('touchstart', { bubbles: true, cancelable: true })
      Object.assign(event, { touches: [{ clientX: x }] })
      $(staff(panel, 'G2'), 'svg')!.dispatchEvent(event)
      return event.defaultPrevented
    }
    const panel = openConditional()
    const upper = 42 + 11 * STEP
    expect(touch(panel, upper + 15)).toBe(true)
    expect(touch(panel, upper - 4 * STEP)).toBe(false)
    slide(panel, 'G2', 'Upper', 6)
    expect(touch(panel, upper - 4 * STEP)).toBe(true)
    click(radio(panel, 'Note names on the score', 'All'))
    expect(touch(panel, upper - 4 * STEP)).toBe(false)
  })

  it('shows a staff for any other clef in settings, starting with no names', () => {
    updateSettings({ labels: { rules: { C3: DISABLED_RULE } } })
    const panel = openConditional()
    expect(words(panel, 'C3')).toBe('No names')
    expect(staff(panel, 'C3').textContent).toContain('Alto')
  })
})
