/**
 * Build the renderer harness from each revision, then give this script either directory:
 * npx vite build -c tests/harness/vite.config.ts --outDir /tmp/pianissimo-portrait-after
 * node scripts/perf/portrait.mjs /tmp/pianissimo-portrait-after
 * Headless desktop WebKit. A separate process enforces the limit when WebKit's main thread stalls.
 */
import { strict as assert } from 'node:assert'
import { resolve } from 'node:path'
import { webkit } from '@playwright/test'
import { preview } from 'vite'
import { silenceBrowserContext } from '../../tests/browser-test.ts'
import { overlaps } from '../../tests/e2e/render-helpers.ts'

if (!process.argv[2]) throw new Error('Pass the built renderer harness directory')
const limitMs = 180_000
const fixture = 'generated-500'
const pageWidth = 768
const server = await preview({
  configFile: false,
  logLevel: 'error',
  build: { outDir: resolve(process.argv[2]) },
  preview: { host: '127.0.0.1', port: 0 },
})
let browser
let deadline
try {
  browser = await webkit.launch({ headless: true })
  const context = await browser.newContext({ viewport: { width: 834, height: 1194 }, locale: 'en-US' })
  await silenceBrowserContext(context)
  const page = await context.newPage()
  await page.goto(server.resolvedUrls.local[0])
  await page.waitForFunction(() => !!window.harness)
  await page.evaluate(() => window.harness.prepare('basic'))

  const run = { browser: 'webkit', version: browser.version(), fixture, pageWidth, limitMs }
  // Start after OSMD and the font are ready. Time the importer and full layout; validation is separate.
  deadline = setTimeout(() => {
    console.log(JSON.stringify({ ...run, status: 'timeout', elapsedAtLeastMs: limitMs }))
    process.exitCode = 124
    void browser.close()
  }, limitMs)
  const start = performance.now()
  await page.evaluate(
    ({ fixture, pageWidth }) =>
      window.harness
        .prepare(fixture, 3, { mode: 'page', room: 'all', pageWidth, pageMaxWidth: pageWidth })
        .then(() => undefined),
    { fixture, pageWidth },
  )
  const prepareMs = Math.round(performance.now() - start)
  clearTimeout(deadline)

  const result = await page.evaluate(() => {
    const l = window.harness.layout()
    const systems = l.systems.map((s) => ({
      heads: [],
      labels: [],
      number: l.occurrences[s.occStart].labelBox, // Page view draws only the opening bar's number.
    }))
    for (const note of l.notes) if (note) systems[note.system].heads.push(note.head)
    for (const label of l.labels) systems[l.occurrences[label.occ].system].labels.push(label.box)
    return {
      systems,
      counts: {
        measures: l.occurrences.length,
        systems: l.systems.length,
        notes: l.report.modelNotes,
        mappedNotes: l.report.mapped,
        unmappedGraphics: l.report.unmappedGraphics.length,
        labels: l.labels.length,
        expectedBrackets: window.harness.input().ottavas.length,
        mappedBrackets: l.report.ottavasMapped,
        synthesizedBrackets: l.ottavas.filter((o) => !o?.engraved).length,
      },
      stats: l.stats,
    }
  })
  const collisions = { labelHead: 0, labelLabel: 0, labelNumber: 0 }
  for (const { heads, labels, number } of result.systems) {
    for (const [i, label] of labels.entries()) {
      if (overlaps(label, number)) collisions.labelNumber++
      for (const head of heads) if (overlaps(label, head)) collisions.labelHead++
      for (let j = 0; j < i; j++) if (overlaps(label, labels[j])) collisions.labelLabel++
    }
  }
  console.log(
    JSON.stringify({ ...run, status: 'prepared', prepareMs, ...result.counts, collisions, stats: result.stats }),
  )
  const { counts } = result
  assert.equal(counts.measures, 500)
  assert.equal(counts.notes, 4875)
  assert.equal(counts.mappedNotes, counts.notes)
  assert.equal(counts.labels, counts.notes)
  assert.equal(counts.unmappedGraphics, 0)
  assert.equal(counts.expectedBrackets, 31)
  assert.equal(counts.mappedBrackets, counts.expectedBrackets)
  assert.equal(counts.synthesizedBrackets, 0)
  assert.deepEqual(collisions, { labelHead: 0, labelLabel: 0, labelNumber: 0 })
} catch (error) {
  if (process.exitCode !== 124) throw error
} finally {
  clearTimeout(deadline)
  await browser?.close()
  await server.close()
}
