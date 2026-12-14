import { mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from '../../tests/browser-test'
import { candidates } from './scene'
import type {} from './workload'

test('score renderer comparison in rotated blocks', async ({ page, browser }, info) => {
  const rounds = Number(process.env['LAB_ROUNDS'] ?? 3)
  const bars = Number(process.env['LAB_BARS'] ?? 500)
  if (!Number.isInteger(bars) || bars < 24 || bars > 500) throw new Error('LAB_BARS must be between 24 and 500')
  if (!Number.isInteger(rounds) || rounds < 1) throw new Error('LAB_ROUNDS must be a positive integer')
  const dir = process.env['LAB_BROWSER_OUTPUT'] ?? join(tmpdir(), 'pianissimo-renderer-lab', 'results')
  mkdirSync(dir, { recursive: true })
  const rows = []
  const preparations = []
  await page.goto('/tests/harness/')
  await page.waitForFunction(() => !!window.lab)
  for (const mode of ['strip', 'page'] as const) {
    const prep = await page.evaluate(
      async ({ mode, bars }) =>
        window.harness.prepare('generated-' + bars, 3, { mode, pageWidth: 650, segmentWidth: 400 }),
      { mode, bars },
    )
    expect(prep.report.mapped).toBe(prep.report.modelNotes)
    console.log(info.project.name, mode, prep.report.mapped, 'mapped in', Math.round(prep.stats.totalMs), 'ms')
    preparations.push({ mode, notes: prep.report.mapped, segments: prep.segments, stats: prep.stats })
    // Untimed warm-up for each implementation. Rotate order between measured blocks,
    // reversing alternate rounds so runtime startup and host drift do not favor one entry.
    for (let block = -1; block < rounds; block++) {
      const offset =
        (Math.max(0, block) * 2 + (mode === 'page' ? 1 : 0) + (info.project.name === 'webkit' ? 3 : 0)) %
        candidates.length
      const order = [...candidates.slice(offset), ...candidates.slice(0, offset)]
      if (block % 2 === 1) order.reverse()
      for (const candidate of order) {
        const sample = await page.evaluate(async (name) => {
          await window.lab.activate(name)
          return window.lab.scoreWork()
        }, candidate)
        if (block >= 0) rows.push({ mode, candidate, block, ...sample })
      }
    }
  }
  const edits = []
  const keyboards = []
  for (let block = -1; block < rounds; block++) {
    const order = candidates.map((_, i) => candidates[(i + 2 * (block + 1)) % candidates.length]!)
    for (const candidate of order) {
      const result = await page.evaluate(async (name) => {
        await window.lab.activate(name)
        return { edit: await window.lab.measureEdits(), keyboard: await window.lab.measureKeyboard() }
      }, candidate)
      if (block >= 0) {
        edits.push({ block, candidate, ...result.edit })
        keyboards.push({ block, candidate, ...result.keyboard })
      }
    }
  }
  writeFileSync(
    join(dir, 'score-' + info.project.name + '.json'),
    JSON.stringify({
      browser: browser.version(),
      bars,
      rounds,
      preparations,
      rows,
      edits,
      keyboards,
    }),
  )
  const expected = keyboards.find((k) => k.candidate === 'current')!.snapshots
  for (const k of keyboards) expect(k.snapshots, k.candidate + ' keyboard geometry and accessibility').toEqual(expected)
})
