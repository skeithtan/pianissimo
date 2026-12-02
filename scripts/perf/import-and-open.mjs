/**
 * Compare two production builds on the Library's normal auto-import path with all note names on.
 * node scripts/perf/import-and-open.mjs /tmp/main-dist /tmp/pr-dist
 * Five alternating pairs. Each trial reloads the app and imports a new copy of the same music.
 */
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { webkit } from '@playwright/test'
import { preview } from 'vite'
import { silenceBrowserContext } from '../../tests/browser-test.ts'
import { generateLongScore } from '../../tests/fixtures/generate-long-score.ts'

const dirs = process.argv.slice(2).map((dir) => resolve(dir))
assert(dirs.length === 2 && dirs.every((dir) => existsSync(resolve(dir, 'index.html'))), 'Pass two built apps')
const xml = generateLongScore(500)
const labeled = '.pn-strip:not(.pn-labels-held):not(.pn-respacing) .pn-seg .pn-label'

async function openLibrary(browser, server) {
  const context = await browser.newContext({
    viewport: { width: 1194, height: 834 },
    locale: 'en-US',
    serviceWorkers: 'block',
  })
  await silenceBrowserContext(context)
  const page = await context.newPage()
  page.setDefaultTimeout(30_000)
  await page.goto(server.resolvedUrls.local[0])
  await page.getByRole('button', { name: /^(?:Continue practice|Practice) Ode to Joy$/ }).click()
  await page.locator('.pn-strip .pn-seg').first().waitFor({ state: 'attached' })
  await page.getByRole('button', { name: 'Menu', exact: true }).click()
  await page
    .getByRole('radiogroup', { name: 'Note names on the score' })
    .getByRole('radio', { name: 'All', exact: true })
    .click()
  await page.keyboard.press('Escape')
  await page.locator(labeled).first().waitFor({ state: 'attached' })
  await page.getByRole('button', { name: 'Back to Library' }).click()
  return page
}

async function measure(page, trial) {
  await page.bringToFront()
  await page.reload()
  const input = page.locator('label', { hasText: 'Add score' }).first().locator('input[type=file]')
  // The bytes determine score identity. A trailing XML comment gives each trial a fresh layout cache key.
  const source = xml + '\n<!-- trial ' + trial + ' -->'
  const result = await input.evaluate(
    (input, { source, labeled }) => {
      const files = new DataTransfer()
      files.items.add(new File([source], 'long.musicxml', { type: 'application/xml' }))
      input.files = files.files
      return new Promise((resolve, reject) => {
        let savedMs
        const start = performance.now()
        const saved = new MutationObserver(() => {
          if (
            [...document.querySelectorAll('[role="status"], [data-testid="notice-area"]')].some((el) =>
              el.textContent.includes('is in your library'),
            )
          ) {
            savedMs = Math.round(performance.now() - start)
            saved.disconnect()
          }
        })
        saved.observe(document.body, { childList: true, subtree: true, characterData: true })
        const tick = () => {
          if (
            savedMs !== undefined &&
            document.querySelector(labeled) &&
            !document.querySelector('[data-testid="score-skeleton"]')
          ) {
            requestAnimationFrame(() => resolve({ savedMs, labeledMs: Math.round(performance.now() - start) }))
          } else if (performance.now() - start > 90000) {
            saved.disconnect()
            reject(new Error('The saved notification or labeled strip did not appear'))
          } else requestAnimationFrame(tick)
        }
        input.dispatchEvent(new Event('change', { bubbles: true }))
        requestAnimationFrame(tick)
      })
    },
    { source, labeled },
  )
  await page.getByRole('button', { name: 'Back to Library' }).click()
  await page.getByRole('heading', { name: 'Library', exact: true }).waitFor()
  return result
}

const servers = []
const samples = [[], []]
const browser = await webkit.launch({ headless: true })
try {
  const pages = []
  for (const dir of dirs) {
    const server = await preview({
      configFile: false,
      base: '/pianissimo/',
      build: { outDir: dir },
      preview: { host: '127.0.0.1', port: 0 },
      logLevel: 'error',
    })
    servers.push(server)
    pages.push(await openLibrary(browser, server))
  }
  for (let trial = 0; trial < 5; trial++) {
    for (const build of trial % 2 ? [1, 0] : [0, 1]) samples[build].push(await measure(pages[build], trial))
  }
  console.log(JSON.stringify({ browser: browser.version(), samples, builds: dirs }, null, 2))
} finally {
  await browser.close()
  for (const server of servers) await server.close()
}
