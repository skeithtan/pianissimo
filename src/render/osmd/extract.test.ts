// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest'
import { ObstacleGrid } from '../geom'
import { placeMeasureNumbers } from '../labels/numbers'
import { collectObstacles } from './extract'
import type { OsmdInstance } from './osmd-types'
import { cachePageTextWidths } from './scoreFonts'

const NS = 'http://www.w3.org/2000/svg'

it('reuses text widths across systems only at the same x, style and measurement mode within one pass', () => {
  const attributes = { x: 625, y: 120, 'font-size': '15pt' }
  let calls = 0
  const osmd: Pick<OsmdInstance, 'createBackend'> = {
    createBackend() {
      const context = { attributes, measureText: () => ({ width: ++calls }) }
      return { getContext: () => context }
    },
  }
  cachePageTextWidths(osmd)
  const draw = () => osmd.createBackend(0, { MusicSystems: [] }).getContext()
  const ctx = draw()
  expect(ctx.measureText('8').width).toBe(1)
  attributes.y += 200
  expect(ctx.measureText('8').width).toBe(1)
  attributes.x -= 0.02
  expect(ctx.measureText('8').width).toBe(2)
  attributes['font-size'] = '10pt'
  expect(ctx.measureText('8').width).toBe(3)
  expect(ctx.measureText('va').width).toBe(4)
  expect(ctx.measureText('va', true).width).toBe(5)
  expect(draw().measureText('va', true).width).toBe(6)
})

function pathFixture(disconnected: boolean, commands?: string) {
  const svg = document.createElementNS(NS, 'svg')
  const path = document.createElementNS(NS, 'path')
  // An arc-length parameterization of a right angle, optionally with a jump to a new subpath.
  const length = 400
  const gap = disconnected ? 120 : 0
  const at = (d: number) => ({ x: d <= 200 ? d : 200 + gap, y: Math.max(0, d - 200) })
  const getPointAtLength = vi.fn(at)
  const getTotalLength = vi.fn(() => length)
  path.setAttribute(
    'd',
    commands ?? (disconnected ? 'M0 0C0 0 200 0 200 0M320 0L320 200' : 'M0 0C0 0 200 0 200 0L200 200'),
  )
  Object.assign(path, {
    getBBox: () => ({ x: 0, y: 0, width: 200 + gap, height: 200 }),
    getTotalLength,
    getPointAtLength,
  })
  svg.append(path)
  const { obstacles } = collectObstacles(svg)
  const eager = Array.from({ length: 101 }, (_, i) => {
    const p = at(i * 4)
    return { x: p.x - 2, y: p.y - 2, w: 4, h: 4 }
  })
  return { obstacles, eager, getPointAtLength, getTotalLength }
}

describe('sampling engraved curve outlines', () => {
  it('skips native samples for distant labels and reuses sampled points', () => {
    const { obstacles, getPointAtLength, getTotalLength } = pathFixture(false)
    const grid = new ObstacleGrid()
    for (const o of obstacles) grid.add(o)
    expect(grid.hit({ x: 500, y: 600, w: 16, h: 12 })).toBe(false)
    expect(getPointAtLength).toHaveBeenCalledTimes(0)
    // A wide bar number touches the first point of the clef. No length lookup is needed.
    expect(grid.hit({ x: -12, y: -8, w: 12, h: 13 })).toBe(true)
    expect(getPointAtLength).not.toHaveBeenCalled()
    expect(getTotalLength).not.toHaveBeenCalled()
    const query = { x: 60, y: 0, w: 16, h: 12 }
    expect(grid.hit(query)).toBe(true)
    const calls = getPointAtLength.mock.calls.length
    expect(calls).toBeLessThan(20)
    expect(grid.hit(query)).toBe(true)
    expect(getPointAtLength).toHaveBeenCalledTimes(calls)
    expect(getTotalLength).toHaveBeenCalledOnce()
  })

  it('skips the gap between strokes and checks the second stroke at the original sample distances', () => {
    const { obstacles, getPointAtLength } = pathFixture(true)
    const grid = new ObstacleGrid()
    for (const o of obstacles) grid.add(o)
    expect(grid.hit({ x: 250, y: 0, w: 12, h: 13 })).toBe(false)
    expect(getPointAtLength).not.toHaveBeenCalled()
    expect(grid.hit({ x: 320, y: 6, w: 5, h: 6 })).toBe(true)
    expect(getPointAtLength.mock.calls.every(([d]) => d >= 200)).toBe(true)
  })

  it('keeps native sampling for other SVG commands', () => {
    const { obstacles, getPointAtLength } = pathFixture(true, 'M0,0C0 0 200 0 200 0M320 0v200')
    const grid = new ObstacleGrid()
    for (const o of obstacles) grid.add(o)
    expect(grid.hit({ x: 320, y: 199, w: 1, h: 1 })).toBe(true)
    expect(getPointAtLength).toHaveBeenCalledWith(0)
    expect(getPointAtLength).toHaveBeenCalledWith(400)
  })

  it.each([false, true])('matches every eager collision with a subpath jump of %s', (disconnected) => {
    const { obstacles, eager } = pathFixture(disconnected)
    const grid = new ObstacleGrid()
    const expected = new ObstacleGrid()
    for (const o of obstacles) grid.add(o)
    for (const o of eager) expected.add(o)
    for (let x = -6; x <= 340; x += 3) {
      for (let y = -6; y <= 210; y += 7) {
        const query = { x, y, w: 5, h: 6 }
        expect(grid.hit(query)).toBe(expected.hit(query))
      }
    }
    // A tall number crosses the staff line. As in the eager grid, only samples above it count.
    const numbers = [
      { x0: 196, w: 12 },
      { x0: 316, w: 12 },
    ]
    expect(placeMeasureNumbers(numbers, obstacles, 100, 25)).toEqual(placeMeasureNumbers(numbers, eager, 100, 25))
  })
})
