import { mkdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DEFAULT_SETTINGS } from '../../src/core/model/settings'
import { expect, test } from '../../tests/browser-test'
import {
  installFakeMidi,
  loopWholePiece,
  openSeededPractice,
  play,
  playWhenDue,
  seedPiece,
  waitForOnset,
} from '../../tests/e2e/practice-helpers'
import { candidates } from './scene'

const requested = process.env['LAB_CANDIDATE']
if (requested && !candidates.some((name) => name === requested)) throw new Error('Unknown LAB_CANDIDATE ' + requested)

for (const candidate of candidates.filter((name) => !requested || name === requested)) {
  test(`completed Repeat review | ${candidate}`, async ({ page, browserName, browser }, info) => {
    await page.addInitScript((name) => Reflect.set(window, '__rendererCandidate', name), candidate)
    await page.setViewportSize({ width: 900, height: 700 })
    await installFakeMidi(page)
    await seedPiece(page, { view: { ...DEFAULT_SETTINGS.view, zoom: 2.2 } })
    await openSeededPractice(page)
    await loopWholePiece(page)
    await page.getByRole('button', { name: 'Start', exact: true }).click()
    await playWhenDue(page, 60, 48)
    // Two distinct groups are answered incorrectly, then correctly, at their real gates.
    await waitForOnset(page, 62)
    await play(page, 30)
    await play(page, 62)
    await playWhenDue(page, 64)
    await waitForOnset(page, 65)
    await play(page, 31)
    await play(page, 65)
    await playWhenDue(page, 67, 71, 74, 43)
    await waitForOnset(page, 48)

    // Use one browser clock, including the final key event. Observe child-list commits
    // only; polling layout every frame would change the work being measured.
    const observed = await page.evaluate(async () => {
      const root = document.querySelector<HTMLElement>('[data-activity]')!
      const card = '[data-testid="attempt-result"]'
      const ring = '.pn-strip .pn-corr-ring'
      if (root.querySelector(ring) || root.querySelector(card)) throw new Error('Review existed before final attack')
      return new Promise<{ toCardDomMs: number; toRingDomMs: number; toFirstReviewFrameMs: number }>(
        (resolve, reject) => {
          let toCardDomMs: number | undefined
          let toRingDomMs: number | undefined
          const observer = new MutationObserver(() => {
            const elapsed = performance.now() - start
            if (root.querySelector(card)) toCardDomMs ??= elapsed
            if (root.querySelector(ring)) toRingDomMs ??= elapsed
            if (toCardDomMs === undefined || toRingDomMs === undefined) return
            observer.disconnect()
            clearTimeout(timeout)
            requestAnimationFrame(() =>
              resolve({
                toCardDomMs: toCardDomMs!,
                toRingDomMs: toRingDomMs!,
                toFirstReviewFrameMs: performance.now() - start,
              }),
            )
          })
          const timeout = setTimeout(() => {
            observer.disconnect()
            reject(new Error('Missing completed Repeat review after final key'))
          }, 12_000)
          observer.observe(root, { subtree: true, childList: true })
          const start = performance.now()
          window.__midi.on(48)
          window.__midi.off(48)
        },
      )
    })
    const card = page.getByTestId('attempt-result')
    await expect(card).toContainText('2 wrong notes')
    await expect(page.locator('.pn-strip')).toHaveClass(/pn-review/)
    const rings = page.locator('.pn-strip .pn-corr-ring')
    expect(await rings.count()).toBeGreaterThanOrEqual(2)
    await expect(rings.first()).toBeVisible()
    const ringCount = await rings.count()
    const cardText = await card.innerText()
    const ringPaths = await rings.evaluateAll((els) => els.map((el) => el.getAttribute('d')))
    await expect(page.locator('[data-activity]')).toHaveAttribute('data-phase', 'ready', { timeout: 15_000 })
    await play(page, 60, 48)
    await expect(page.locator('[data-activity]')).toHaveAttribute('data-phase', 'running', { timeout: 1000 })
    await expect(card).toHaveAttribute('data-dimmed', 'true')
    await expect(page.locator('.pn-strip')).not.toHaveClass(/pn-review/)
    await expect(rings).toHaveCount(0)
    const out = process.env['LAB_BROWSER_OUTPUT'] ?? join(tmpdir(), 'pianissimo-renderer-lab', 'results')
    await mkdir(out, { recursive: true })
    await writeFile(
      join(out, `review-${browserName}-${candidate}-${info.repeatEachIndex}.json`),
      JSON.stringify({
        browser: browserName,
        version: browser.version(),
        candidate,
        ...observed,
        cardText,
        ringCount,
        ringPaths,
      }),
    )
  })
}
