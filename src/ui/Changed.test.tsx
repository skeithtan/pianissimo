// @vitest-environment happy-dom
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CHANGED_MS, Changed, ChangedWords } from './Changed'
import { nearestStep } from './controls'

let root: HTMLDivElement
const lit = () => [...root.querySelectorAll('[data-changed]')].map((el) => el.textContent)

beforeEach(() => {
  vi.useFakeTimers()
  root = document.createElement('div')
})
afterEach(() => {
  act(() => render(null, root))
  vi.useRealTimers()
})

describe('a changed value', () => {
  it('lights up when it changes, not when it arrives, and rests after the last change', () => {
    const show = (value: string) => act(() => render(<Changed value={value} />, root))
    show('75%')
    expect(lit()).toEqual([])
    show('80%')
    expect(lit()).toEqual(['80%'])
    act(() => void vi.advanceTimersByTime(CHANGED_MS - 100))
    show('85%')
    act(() => void vi.advanceTimersByTime(CHANGED_MS - 100))
    expect(lit()).toEqual(['85%'])
    act(() => void vi.advanceTimersByTime(100))
    expect(lit()).toEqual([])
  })

  it('lights up alone inside a sentence, whatever the order of the words', () => {
    const show = (from: string, to: string) =>
      act(() => render(<ChangedWords text={(a, b) => `Up to ${b} from ${a}.`} values={[from, to]} />, root))
    show('75%', '100%')
    show('75%', '150%')
    expect(root.textContent).toBe('Up to 150% from 75%.')
    expect(lit()).toEqual(['150%'])
  })
})

it('a held slider reads the nearest step', () => {
  expect(nearestStep(412.3, 100, 1000, 50)).toBe(400)
  expect(nearestStep(0.274, 0, 1, 0.05)).toBe(0.25)
  // The last step may fall short of the end.
  expect(nearestStep(10, 0, 10, 4)).toBe(8)
})
