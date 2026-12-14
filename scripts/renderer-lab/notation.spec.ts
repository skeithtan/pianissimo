import { createHash } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from '../../tests/browser-test'
import { fingerprint } from './fingerprint'
import { candidates } from './scene'
import type {} from './workload'

// This second comparison makes the selected backend construct every notation glyph.
// The shipping baseline still uses its native bulk SVG parser.
test('mount and seek with complete engraved segments owned by the renderer', async ({ page, browser }, info) => {
  const fractions = [0.1, 0.5, 0.95, 0.5, 0.15, 0]
  const issues: string[] = []
  const results = []
  const fingerprints: Record<string, Awaited<ReturnType<typeof fingerprint>>> = {}
  const preparations = []
  const correctionIndex = []
  const directory = process.env['LAB_BROWSER_OUTPUT'] ?? join(tmpdir(), 'pianissimo-renderer-lab', 'results')
  const rounds = Number(process.env['LAB_ROUNDS'] ?? 3)
  if (!Number.isInteger(rounds) || rounds < 1) throw new Error('LAB_ROUNDS must be a positive integer')
  // Full-glyph construction is compared for discrete, identical viewports. score.spec.ts
  // separately exercises the normal animated seek and its in-flight mount behavior.
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.addInitScript(() => Reflect.set(window, '__labNotation', true))
  await page.goto('/tests/harness/')
  await page.waitForFunction(() => !!window.lab)
  for (const mode of ['strip', 'page'] as const) {
    const preparation = await page.evaluate(
      (mode) => window.harness.prepare('generated-500', 3, { mode, pageWidth: 650, segmentWidth: 400 }),
      mode,
    )
    preparations.push({
      mode,
      stats: preparation.stats,
      mapped: preparation.report.mapped,
      segments: preparation.segments,
    })
    fingerprints[mode] = await page.evaluate(fingerprint)
    // Establish the oracle independently from the DOM of any candidate. Keep every
    // data-n string in drawing order so shared noteheads and repeated glyphs stay distinct.
    const expected = await page.evaluate((fractions) => {
      const layout = window.harness.layout()!
      const template = document.createElement('template')
      const segments = layout.segments.map((seg) => {
        template.innerHTML = seg.svg
        return [...template.content.querySelectorAll('[data-n]')].map((e) => e.getAttribute('data-n')!)
      })
      const destinations = fractions.map((fraction) => {
        const occ = Math.floor(fraction * layout.occurrences.length)
        const owner = layout.segments.find((seg) => seg.occStart <= occ && occ < seg.occEnd)!
        return {
          occ,
          owner: owner.index,
          system: layout.occurrences[occ]!.system ?? null,
          notes: layout.notes.filter((note) => note?.occ === occ).map((n) => n!.index),
        }
      })
      return { segments, destinations }
    }, fractions)
    const indexTrials = []
    for (let i = 0; i < 3; i++)
      indexTrials.push(await page.evaluate(() => window.lab.compareCorrectionIndex(window.harness.layout()!)))
    correctionIndex.push({ mode, trials: indexTrials })
    for (let round = -1; round < rounds; round++) {
      const offset =
        (2 * (round + 1) + (mode === 'page' ? 1 : 0) + (info.project.name === 'webkit' ? 3 : 0)) % candidates.length
      const order = [...candidates.slice(offset), ...candidates.slice(0, offset)]
      if (round % 2 === 1) order.reverse()
      for (const candidate of order) {
        const sample = await page.evaluate(
          async ({ candidate, mode, fractions }) => {
            const h = window.harness
            await window.lab.activate(candidate)
            const layout = h.layout()!
            const builtBefore = window.__labNotationStats?.builds ?? 0
            const start = performance.now()
            h.mount(mode === 'page' ? { width: 690, height: 750 } : { width: 1150, height: 500 }, {
              mountBudget: layout.segments.length,
            })
            const v = h.strip()!
            h.showAllLabels()
            const read = () => document.querySelector('#strip-host .pn-seg .pn-music [data-n]')?.getBoundingClientRect()
            read()
            const mountMs = performance.now() - start
            const seeks = []
            const mappings = []
            let maxCached = 0
            let maxMounted = 0
            for (const fraction of fractions) {
              await new Promise(requestAnimationFrame)
              const t = performance.now()
              v.setCursor(layout.occurrences[Math.floor(fraction * layout.occurrences.length)]!.start, {
                smooth: false,
              })
              v.flushNow()
              read()
              seeks.push(performance.now() - t)
              const stats = v.stats()
              maxCached = Math.max(stats.cachedSegments, maxCached)
              maxMounted = Math.max(stats.mountedSegments, maxMounted)
              const mounted = [...document.querySelectorAll<HTMLElement>('#strip-host .pn-segs > .pn-seg')]
                .map((el) => ({
                  segment: Number(el.dataset['segment']),
                  system: el.hasAttribute('data-system') ? Number(el.dataset['system']) : null,
                  groups: [...el.querySelectorAll('.pn-music [data-n]')].map((g) => g.getAttribute('data-n')!),
                }))
                .sort((a, b) => a.segment - b.segment)
              mappings.push({ mounted, cursorSystem: 'currentSystem' in v ? v.currentSystem() : null })
            }
            v.destroy()
            const clean = document.querySelector('#strip-host')!.children.length === 0
            const built = (window.__labNotationStats?.builds ?? 0) - builtBefore
            const live = window.__labNotationStats?.live ?? 0
            return { mountMs, seeks, maxCached, maxMounted, mappings, built, clean, live }
          },
          { candidate, mode, fractions },
        )
        const { mappings, ...timings } = sample
        const trial = mode + '/' + candidate + '/' + round
        if (!sample.clean || sample.live !== 0 || (candidate === 'current') !== (sample.built === 0)) {
          issues.push(trial + ': renderer lifecycle mismatch')
        }
        if (sample.maxCached > (mode === 'page' ? 4 : 12)) issues.push(trial + ': detached cache exceeded limit')
        const checkpoints = mappings.map(({ mounted, cursorSystem }, step) => {
          const destination = expected.destinations[step]!
          const key = trial + '/bar' + (destination.occ + 1)
          for (const part of mounted) {
            if (JSON.stringify(part.groups) !== JSON.stringify(expected.segments[part.segment])) {
              issues.push(key + ': segment ' + part.segment + ' notehead groups differ from prepared SVG')
            }
          }
          const owner = mounted.find((m) => m.segment === destination.owner)
          const ids = new Set(owner?.groups.flatMap((group) => group.split(' ').map(Number)))
          const missing = destination.notes.filter((id) => !ids.has(id))
          if (!owner || missing.length || owner.system !== destination.system || cursorSystem !== destination.system) {
            issues.push(
              key +
                ': missing or incorrect destination segment/system/notes: ' +
                JSON.stringify({
                  owner: owner?.segment,
                  expectedOwner: destination.owner,
                  system: owner?.system,
                  cursorSystem,
                  expectedSystem: destination.system,
                  missing,
                }),
            )
          }
          const sha256 = createHash('sha256').update(JSON.stringify(mounted)).digest('hex')
          return {
            occ: destination.occ,
            system: cursorSystem,
            segments: mounted.map((m) => m.segment),
            mappedNotes: mounted.reduce((sum, m) => sum + m.groups.reduce((n, g) => n + g.split(' ').length, 0), 0),
            sha256,
          }
        })
        if (round >= 0) results.push({ candidate, mode, round, ...timings, checkpoints })
      }
    }
  }
  for (const row of results) {
    const baseline = results.find((r) => r.mode === row.mode && r.round === row.round && r.candidate === 'current')!
    row.checkpoints.forEach((point, step) => {
      if (point.sha256 !== baseline.checkpoints[step]!.sha256) {
        issues.push(
          row.mode + '/' + row.candidate + '/' + row.round + '/bar' + (point.occ + 1) + ': differs from shipping',
        )
      }
    })
  }
  mkdirSync(directory, { recursive: true })
  writeFileSync(
    join(directory, 'notation-' + info.project.name + '.json'),
    JSON.stringify({
      browser: browser.version(),
      rounds,
      reducedMotion: true,
      fractions,
      preparations,
      correctionIndex,
      fingerprints,
      results,
      issues,
    }),
  )
  expect(issues).toEqual([])
})
