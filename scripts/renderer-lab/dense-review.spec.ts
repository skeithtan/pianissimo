import { mkdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from '../../tests/browser-test'
import type { CorrectionMark } from '../../src/render/shared/corrections'
import { candidates, type Candidate } from './scene'
import type {} from './workload'

const viewport = { width: 768, height: 1024 }

async function run(candidate: Candidate) {
  const h = window.harness
  const layout = h.layout()!
  const host = document.querySelector<HTMLElement>('#strip-host')!
  if (host.childElementCount) throw new Error('Review starts with a nonempty host')
  await window.lab.activate(candidate)
  h.mount({ width: 768, height: 1024 }, { fitWidth: true })
  h.showAllLabels()
  const view = h.strip()!
  const frame = () => new Promise<number>(requestAnimationFrame)
  const scroll = host.querySelector<HTMLElement>('.pn-page-scroll')!
  const kinds = ['wrong', 'missed', 'early', 'late'] as const
  const words = ['Wrong note', 'Missed', 'Too early', 'Too late']
  // Identical note selection and error mix to the 500-measure synchronous workload.
  const selected = layout.notes.filter((n) => n !== null && n.occ < 12).slice(0, 96)
  const marks: CorrectionMark[] = selected.map((n, i) => ({
    notes: [n!.index],
    kind: kinds[i % 4]!,
    text: words[i % 4]!,
  }))
  if (marks.length !== 96 || layout.mode !== 'page') throw new Error('Expected 96 portrait review marks')

  const started = new Set<EventTarget>()
  const finished = new Set<EventTarget>()
  const animation = (event: AnimationEvent) => {
    if (event.animationName !== 'pn-corr-in' || !(event.target instanceof Element) || !event.target.matches('.pn-corr'))
      return
    if (event.type === 'animationstart') started.add(event.target)
    if (event.type === 'animationend') finished.add(event.target)
  }
  host.addEventListener('animationstart', animation)
  host.addEventListener('animationend', animation)
  try {
    await document.fonts.ready
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) throw new Error('Expected normal review motion')
    const steady: number[] = []
    let previous = await frame()
    for (let i = 0; i < 24; i++) {
      const now = await frame()
      steady.push(now - previous)
      previous = now
    }

    const start = performance.now()
    view.setCorrections(marks)
    view.flushNow()
    const rings = [...host.querySelectorAll<SVGPathElement>('.pn-corr-ring')]
    const art = rings.map((el) => el.closest<SVGSVGElement>('svg.pn-corr')!)
    if (rings.length !== marks.length || art.some((el) => !el)) throw new Error('Missing correction artwork')
    rings[0]!.getBoundingClientRect()
    const commitMs = performance.now() - start
    const frames: number[] = []
    const checkpoints: { elapsedMs: number; opacity: number[]; starts: number; finishes: number }[] = []
    // Three computed-style reads at each of two checkpoints; adjacent frames only read the clock.
    const probes = [0, 47, 95].map((index) => art[index]!)
    const opacity = () => probes.map((el) => Number(getComputedStyle(el).opacity))
    for (;;) {
      const now = await frame()
      frames.push(now - previous)
      previous = now
      const elapsedMs = performance.now() - start
      if ((checkpoints.length === 0 && elapsedMs >= 800) || (checkpoints.length === 1 && elapsedMs >= 2400)) {
        checkpoints.push({ elapsedMs, opacity: opacity(), starts: started.size, finishes: finished.size })
      }
      if (elapsedMs >= 4350 && finished.size === marks.length) break
      if (elapsedMs >= 6500) break
    }
    const entranceMs = performance.now() - start
    const clip = scroll.getBoundingClientRect()
    const left = Math.max(0, clip.left)
    const right = Math.min(innerWidth, clip.right)
    const top = Math.max(0, clip.top)
    const bottom = Math.min(innerHeight, clip.bottom)
    const visibleIndexes: number[] = []
    const quarters = new Set<number>()
    let intersecting = 0
    let fullStrength = 0
    for (const [i, ring] of rings.entries()) {
      if (!ring.isConnected || !ring.getAttribute('d') || ring.getTotalLength() <= 0)
        throw new Error('Empty correction path')
      const css = getComputedStyle(ring)
      if (
        getComputedStyle(art[i]!).opacity === '1' &&
        Math.abs(Number(css.opacity) - 0.88) < 0.001 &&
        css.strokeOpacity === '1' &&
        css.stroke !== 'none' &&
        css.visibility === 'visible' &&
        css.display !== 'none'
      )
        fullStrength++
      const r = ring.getBoundingClientRect()
      if (r.width <= 0 || r.height <= 0) throw new Error('Correction path has no laid-out bounds')
      if (r.right > left && r.left < right && r.top < bottom && r.bottom > top) intersecting++
      if (r.left >= left && r.right <= right && r.top >= top && r.bottom <= bottom) {
        visibleIndexes.push(i)
        quarters.add(Math.min(3, Math.floor(((r.top + r.height / 2 - top) / (bottom - top)) * 4)))
      }
    }
    const paths = rings.map((el) => [el.getAttribute('d'), el.getAttribute('transform')])
    const digest = new Uint8Array(
      await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(paths))),
    )
    const pathHash = [...digest].map((n) => n.toString(16).padStart(2, '0')).join('')

    previous = await frame()
    const clearAt = performance.now()
    view.setCorrections([])
    view.flushNow()
    const leaveCount = host.querySelectorAll('.pn-corr-leave').length
    const leavingFrames: number[] = []
    while (host.querySelector('.pn-corr') && performance.now() - clearAt < 1500) {
      const now = await frame()
      leavingFrames.push(now - previous)
      previous = now
    }
    return {
      markedBars: new Set(selected.map((n) => n!.occ)).size,
      total: marks.length,
      starts: started.size,
      finishes: finished.size,
      fullStrength,
      intersecting,
      fullyInside: visibleIndexes.length,
      quarters: [...quarters].sort(),
      visibleIndexes,
      pathHash,
      leaveCount,
      remaining: host.querySelectorAll('.pn-corr-ring').length,
      clip: { left, right, top, bottom },
      checkpoints,
      steady,
      frames,
      leavingFrames,
      commitMs,
      entranceMs,
      clearMs: performance.now() - clearAt,
    }
  } finally {
    host.removeEventListener('animationstart', animation)
    host.removeEventListener('animationend', animation)
    view.destroy()
  }
}

const p95 = (values: number[]) => values.toSorted((a, b) => a - b)[Math.ceil(0.95 * values.length) - 1]
test('watch the entire stagger of 96 portrait review marks', async ({ page, browserName, browser }) => {
  await page.setViewportSize(viewport)
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await page.goto('/tests/harness/')
  await page.waitForFunction(() => window.lab && window.harness)
  const prepared = await page.evaluate(() =>
    window.harness.prepare('generated-48', 3, { mode: 'page', pageWidth: 735, segmentWidth: 400 }),
  )
  expect(prepared.report.mapped).toBe(prepared.report.modelNotes)
  const out = process.env['LAB_BROWSER_OUTPUT'] ?? join(tmpdir(), 'pianissimo-renderer-lab', 'results')
  await mkdir(out, { recursive: true })
  const results = []
  for (const candidate of candidates) {
    const value = await page.evaluate(run, candidate)
    results.push({
      candidate,
      ...value,
      entranceP95: p95(value.frames),
      entranceWorst: Math.max(...value.frames),
      framesOver25: value.frames.filter((ms) => ms > 25).length,
      steadyP95: p95(value.steady),
    })
    await expect(page.locator('#strip-host > *')).toHaveCount(0)
  }
  await writeFile(
    join(out, `dense-review-${browserName}.json`),
    JSON.stringify({ browser: browser.version(), viewport, scoreBars: 48, results }),
  )
  const reference = results[0]!
  for (const r of results) {
    expect([r.total, r.starts, r.finishes, r.fullStrength, r.leaveCount, r.remaining], r.candidate).toEqual([
      96, 96, 96, 96, 96, 0,
    ])
    expect(r.pathHash, r.candidate).toBe(reference.pathHash)
    expect(r.visibleIndexes, r.candidate).toEqual(reference.visibleIndexes)
    expect(r.fullyInside, r.candidate).toBeGreaterThan(10)
    expect(r.quarters.length, r.candidate).toBeGreaterThanOrEqual(2)
    expect(r.entranceMs, r.candidate).toBeGreaterThanOrEqual(4350)
    // At 800 ms the first ring has finished; at 2400 ms the middle has finished.
    // Avoid mislabeling a delayed probe as a progression difference if the frames actually stalled.
    for (const [i, sample] of r.checkpoints.entries()) {
      if (i === 0 && sample.elapsedMs < 1750) expect(sample.opacity, r.candidate).toEqual([1, 0, 0])
      if (i === 1 && sample.elapsedMs < 3650) expect(sample.opacity, r.candidate).toEqual([1, 1, 0])
    }
  }
})
