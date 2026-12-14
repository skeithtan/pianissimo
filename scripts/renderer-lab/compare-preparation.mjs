import { strict as assert } from 'node:assert'
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { build, preview } from 'vite'
import { chromium, webkit } from '@playwright/test'
import { silenceBrowserContext } from '../../tests/browser-test.ts'
import { fingerprint } from './fingerprint.ts'

// Run against a second checkout to evaluate an engraving change independently of the UI.
// That checkout needs the normal app dependencies available, and the same renderer harness.
const [source, results, engine = 'webkit'] = process.argv.slice(2)
if (!source || !results) throw new Error('Pass the comparison checkout, results directory and browser name')
const browserType = { chromium, webkit }[engine]
if (!browserType) throw new Error('Expected chromium or webkit')
const scratch = await mkdtemp(join(tmpdir(), 'pianissimo-layout-'))
const dist = join(scratch, 'dist')
let server
let browser
try {
  await build({
    configFile: join(resolve(source), 'tests/harness/vite.config.ts'),
    cacheDir: join(scratch, 'cache'),
    build: { outDir: dist, emptyOutDir: true },
  })
  server = await preview({
    configFile: false,
    root: scratch,
    build: { outDir: dist },
    preview: { host: '127.0.0.1', port: 0 },
  })
  const address = server.httpServer.address()
  const origin = 'http://127.0.0.1:' + address.port
  browser = await browserType.launch({
    headless: true,
    ...(engine === 'chromium' ? { channel: 'chromium', args: ['--mute-audio'] } : {}),
  })
  const ctx = await browser.newContext({
    locale: 'en-US',
    colorScheme: 'light',
    viewport: { width: 1180, height: 820 },
    deviceScaleFactor: 1,
    serviceWorkers: 'block',
  })
  await silenceBrowserContext(ctx)
  const page = await ctx.newPage()
  await page.goto(origin)
  await page.waitForFunction(() => !!window.harness)
  const baseline = JSON.parse(await readFile(join(results, 'notation-' + engine + '.json'), 'utf8'))
  const rows = []
  for (const mode of ['strip', 'page']) {
    const row = await page.evaluate(async (mode) => {
      const started = performance.now()
      const info = await window.harness.prepare('generated-500', 3, { mode, pageWidth: 650, segmentWidth: 400 })
      return {
        mode,
        elapsedMs: performance.now() - started,
        stats: info.stats,
        mapped: info.report.mapped,
        notes: info.report.modelNotes,
        segments: info.segments,
        labels: info.labels,
        systems: window.harness.layout().systems?.length ?? 1,
      }
    }, mode)
    row.fingerprint = await page.evaluate(fingerprint)
    rows.push(row)
  }
  await mkdir(results, { recursive: true })
  await writeFile(join(results, 'comparison-' + engine + '.json'), JSON.stringify({ browser: browser.version(), rows }))
  for (const row of rows) {
    assert.equal(row.mapped, 4875)
    assert.deepEqual(row.fingerprint, baseline.fingerprints[row.mode])
    console.log(engine, row.mode, row.stats.totalMs, 'ms, complete layout matched')
  }
} finally {
  await browser?.close()
  await server?.close()
  await rm(scratch, { recursive: true, force: true })
}
