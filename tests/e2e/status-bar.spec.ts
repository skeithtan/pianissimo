/**
 * The color of an iPhone's status bar over the installed app (U219), by the rule WebKit goes by: the fixed
 * or sticky element 4 px under the middle of the page's top edge, read when such an element comes or
 * goes. No browser here draws a status bar, so this checks what WebKit would find.
 */
import { DEFAULT_SETTINGS } from '../../src/core/model/settings'
import { expect, test, type Locator, type Page } from '../browser-test'
import { openSeededPractice, seedPiece } from './practice-helpers'

/** The color WebKit would find, whether from a new element since the last call, and the page's own color there. */
async function statusBar(page: Page) {
  const middle = page.viewportSize()!.width / 2
  const top = await page.screenshot({ clip: { x: middle - 2, y: 0, width: 4, height: 4 }, animations: 'disabled' })
  return page.evaluate(async (png) => {
    const all = document.createElement('style')
    all.textContent = '* { pointer-events: auto !important }'
    document.head.append(all)
    let found = document.elementFromPoint(innerWidth / 2, 4)
    while (found && !['fixed', 'sticky'].includes(getComputedStyle(found).position)) found = found.parentElement
    all.remove()
    const seen = window as unknown as { lastEdge?: Element | null }
    const fresh = found !== null && found !== seen.lastEdge
    seen.lastEdge = found

    const context = document.createElement('canvas').getContext('2d')!
    const pixel = () => [...context.getImageData(1, 1, 1, 1).data]
    const image = new Image()
    image.src = `data:image/png;base64,${png}`
    await image.decode()
    context.drawImage(image, 0, 0)
    const painted = pixel()
    context.clearRect(0, 0, 4, 4)
    context.fillStyle = found ? getComputedStyle(found).backgroundColor : 'transparent'
    context.fillRect(0, 0, 4, 4)
    const bar = pixel()
    const box = found?.getBoundingClientRect()
    return {
      fresh,
      // Smaller or see-through, and WebKit would pass it over or read pixels instead.
      counts: !!box && box.width >= innerWidth * 0.9 && box.height > 10 && bar[3] === 255,
      apart: Math.max(...bar.map((value, i) => Math.abs(value - painted[i]!))),
      bar,
    }
  }, top.toString('base64'))
}

async function expectOneSurface(page: Page, where: string): Promise<void> {
  await expect(async () => {
    const { counts, apart } = await statusBar(page)
    expect(counts, `${where}: an element WebKit counts`).toBe(true)
    // The header's glass is a shade off its ground.
    expect(apart, `${where}: status bar against the header`).toBeLessThanOrEqual(4)
  }).toPass({ timeout: 10_000 })
}

test('the status bar is the color of the header under it, on every screen and theme', async ({ page }) => {
  await page.setViewportSize({ width: 402, height: 812 })
  await page.emulateMedia({ colorScheme: 'light' })
  await seedPiece(page, { view: { ...DEFAULT_SETTINGS.view, theme: 'system' } })
  await expectOneSurface(page, 'Library')

  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await expectOneSurface(page, 'Settings')
  // A new color is only read from a new element.
  await statusBar(page)
  await page.emulateMedia({ colorScheme: 'dark' })
  await expect.poll(async () => (await statusBar(page)).fresh).toBe(true)
  await expectOneSurface(page, 'Settings, dark')
  await page.getByRole('dialog', { name: 'Settings' }).getByRole('button', { name: 'Close' }).click()
  await expect(page.locator('dialog[open]')).toHaveCount(0)
  await expectOneSurface(page, 'Library, dark')
  // A row under the app bar, which stays solid (U223). One piece alone does not fill the page: room to scroll.
  const room = await page.addStyleTag({ content: 'main { padding-bottom: 100vh !important }' })
  await page
    .getByText('Two Hands', { exact: true })
    .last()
    .evaluate((title) => {
      document.querySelector('main')!.scrollTop += title.getBoundingClientRect().top - 12
    })
  await expect(page.locator('[data-scrolled]')).toBeVisible()
  await expectOneSurface(page, 'Library, scrolled')
  await room.evaluate((style) => style.parentNode!.removeChild(style))

  // A sheet with panels of other colors, each at the top edge as it passes.
  await page.getByRole('button', { name: 'Find scores' }).first().click()
  await expectOneSurface(page, 'Find scores')
  const guide = page.getByRole('dialog', { name: 'Find scores' })
  const past = (panel: Locator, edge: 'top' | 'bottom') =>
    panel.evaluate((el, edge) => {
      el.parentElement!.scrollTop += el.getBoundingClientRect()[edge] + 10
    }, edge)
  await past(guide.locator('[data-ground]').first(), 'bottom')
  await expectOneSurface(page, 'Find scores, past its first panel')
  await past(guide.locator('[data-ground]').last(), 'top')
  await expectOneSurface(page, 'Find scores, on the PDF panel')
  await guide.getByRole('button', { name: 'Close' }).click()
  await expect(page.locator('dialog[open]')).toHaveCount(0)

  await openSeededPractice(page)
  await expectOneSurface(page, 'Practice, dark')
  await page.emulateMedia({ colorScheme: 'light' })
  await expectOneSurface(page, 'Practice')
})
