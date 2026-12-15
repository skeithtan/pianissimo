import { duetXml } from '../fixtures/generate-duet'
import { chooseMode, openFooterMenu } from './practice-helpers'
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import type { Page } from '@playwright/test'
import { test, expect } from '../browser-test'
import { fixtureFile, idbAll, importFile, sheet } from './app-helpers'
import { openHarness } from './render-helpers'
import type { PieceRecord } from '../../src/core/storage/records'

const reference = 'reference-duet.musicxml'

/** Your part, in the Practice menu, names the chosen piano and opens Choose your piano. */
async function openPianoChoice(page: Page, piano: 1 | 2): Promise<void> {
  const header = page.locator('[data-app-header]')
  await expect(header.getByRole('button', { name: /Piano [12]/ })).toHaveCount(0)
  await (await openFooterMenu(page)).getByRole('button', { name: `Your part Piano ${piano}`, exact: true }).click()
  await expect(sheet(page).getByRole('heading', { name: 'Choose your piano' })).toBeVisible()
}
const present = existsSync(fileURLToPath(new URL(`../fixtures/private/${reference}`, import.meta.url)))

test('choose the lower piano on import, change roles and mute the partner after opening', async ({ page }) => {
  await page.goto('./')
  await importFile(page, fixtureFile('duet.musicxml'))
  const panel = sheet(page)
  await expect(panel.getByRole('heading', { name: 'Choose your piano' })).toBeVisible()
  const first = panel.getByRole('radio', { name: 'Piano 1' })
  await expect(first).toBeChecked()
  const excerpt = panel.getByRole('radiogroup', { name: 'Choose your piano' })
  await expect(excerpt.locator('svg .staffline')).toHaveCount(4)
  await expect(excerpt.locator('svg .vf-measure')).toHaveCount(8)
  await expect(panel.getByText('Bars 1–2', { exact: true })).toBeVisible()
  const [upper, lower] = await excerpt
    .getByRole('radio')
    .evaluateAll((cards) => cards.map((card) => card.getBoundingClientRect().toJSON()))
  expect(lower.top).toBeGreaterThanOrEqual(upper.bottom)
  expect(lower.left).toBe(upper.left)
  await expect(first).toHaveAccessibleDescription(/mi5.*do4.*sol5/)
  const timeline = panel.getByRole('slider', { name: 'Piece overview' })
  await panel.getByRole('button', { name: 'Play Piano 2' }).click()
  const pause = panel.getByRole('button', { name: 'Pause Piano 2' })
  await expect(pause).toBeVisible()
  const cursor = excerpt.locator('[data-preview-cursor]')
  await expect(cursor).toHaveCount(1)
  const start = await cursor.getAttribute('x')
  await expect.poll(() => cursor.getAttribute('x')).not.toBe(start)
  await expect(first).toBeChecked()
  await pause.click()
  await timeline.press('ArrowRight')
  await expect(first).toHaveAccessibleDescription('No notes')
  await expect(excerpt.locator('svg .vf-measure')).toHaveCount(4)
  await expect(excerpt.locator('svg .staffline')).toHaveCount(4)
  await timeline.press('ArrowLeft')
  await expect(first).toHaveAccessibleDescription(/mi5.*do4.*sol5/)
  await panel.getByRole('radio', { name: 'Piano 2' }).check()
  await expect(panel.getByRole('switch', { name: 'Hear Piano 1' })).toBeChecked()
  await panel.getByRole('button', { name: 'Add and open' }).click()
  await expect(page.locator('.pn-strip')).toBeVisible()
  await expect(page.locator('.pn-music [data-piano="2"]').first()).toBeAttached()
  const show = (await openFooterMenu(page)).getByRole('switch', { name: 'Show other piano’s notes' })
  await expect(show).toBeChecked()
  await show.uncheck()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog', { name: 'Practice menu' })).toBeHidden()
  await expect(page.locator('.pn-music [data-piano]')).toHaveCount(0)
  await expect(page.locator('.pn-music [data-n="2"]').first()).toBeAttached()
  await openPianoChoice(page, 2)
  await expect(page.getByRole('dialog', { name: 'Practice menu' })).toBeHidden()
  await expect(panel.getByRole('radiogroup', { name: 'Choose your piano' }).locator('svg .staffline')).toHaveCount(4)
  await panel.getByRole('button', { name: 'Play Piano 1' }).click()
  await expect(panel.getByRole('button', { name: 'Pause Piano 1' })).toBeVisible()
  await expect(panel.getByRole('radio', { name: 'Piano 2' })).toBeChecked()
  await panel.getByRole('radio', { name: 'Piano 1' }).check()
  await panel.getByRole('switch', { name: 'Hear Piano 2' }).uncheck()
  await page.keyboard.press('Escape')
  await expect(page.locator('.pn-music [data-n="1"]').first()).toBeAttached()
  await expect
    .poll(async () => (await idbAll<PieceRecord>(page, 'pieces')).find((p) => p.duet)?.duet)
    .toEqual({ piano: 1, partner: false })
  await page.reload()
  await openPianoChoice(page, 1)
  await expect(panel.getByRole('switch', { name: 'Hear Piano 2' })).not.toBeChecked()
})

test('the reference duet maps every performed note and octave bracket to the strip', async ({ page }) => {
  test.skip(!present, 'Private duet fixture absent')
  await openHarness(page)
  const summary = await page.evaluate((name) => window.harness.prepare(name), reference)
  expect(summary.notes).toBe(2344)
  expect(summary.report.unmappedNotes).toEqual([])
  expect(summary.report.unmappedGraphics).toEqual([])
  expect(summary.report.ottavasMapped).toBe(6)
  let mapped = 0
  for (const onlyPiano of [1, 2] as const) {
    const pageReport = await page.evaluate(
      async ({ name, onlyPiano }) => {
        const s = await window.harness.prepare(name, 3, {
          onlyPiano,
          mode: 'page',
          pageWidth: 390,
          pageMaxWidth: 390,
          room: 'hints',
        })
        return { staves: window.harness.layout()!.staves.length, report: s.report }
      },
      { name: reference, onlyPiano },
    )
    expect(pageReport.staves).toBe(2)
    expect(pageReport.report.unmappedNotes).toEqual([])
    expect(pageReport.report.unmappedGraphics).toEqual([])
    mapped += pageReport.report.mapped
  }
  expect(mapped).toBe(2344)
})

test('phone page and landscape strip honor a saved view independently of audio', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('./')
  await importFile(page, fixtureFile('duet.musicxml'))
  await sheet(page).getByRole('button', { name: 'Add and open' }).click()
  await expect(page.locator('.pn-music [data-n="0"]').first()).toBeAttached()
  await expect(page.locator('.pn-music [data-n="2"]')).toHaveCount(0)
  const show = (await openFooterMenu(page)).getByRole('switch', { name: 'Show other piano’s notes' })
  await expect(show).not.toBeChecked()
  await show.check()
  await page.keyboard.press('Escape')
  await expect(page.locator('.pn-music [data-n="2"]').first()).toBeAttached()
  await page.setViewportSize({ width: 844, height: 390 })
  await expect(page.locator('.pn-strip .pn-music [data-piano="2"]').first()).toBeAttached()
  await page.reload()
  await expect(page.locator('.pn-strip .pn-music [data-piano="2"]').first()).toBeAttached()
  await openPianoChoice(page, 1)
  await expect(sheet(page).getByRole('switch', { name: 'Hear Piano 2' })).toBeChecked()
})

test('engraves both and either piano from single-part and split-staff files', async ({ page }) => {
  await openHarness(page)
  for (const counts of [[4], [1, 1, 1, 1], [1, 1, 2], [2, 1, 1]]) {
    for (const onlyPiano of [undefined, 1, 2] as const) {
      const result = await page.evaluate(
        async ({ xml, onlyPiano }) => {
          const { report } = await window.harness.prepareXml('duet.musicxml', xml, 3, onlyPiano ? { onlyPiano } : {})
          const layout = window.harness.layout()!
          return {
            mapped: report.mapped,
            unmapped: report.unmappedGraphics,
            staves: layout.staves.length,
            indices: layout.notes.flatMap((n) => (n ? [n.index] : [])),
          }
        },
        { xml: duetXml(counts), onlyPiano },
      )
      const expected = onlyPiano === 1 ? [0, 1] : onlyPiano === 2 ? [2, 3] : [0, 1, 2, 3]
      expect(result, counts.join(',') + ' / ' + String(onlyPiano)).toEqual({
        mapped: expected.length,
        unmapped: [],
        staves: expected.length,
        indices: expected,
      })
    }
  }
})

test('Listen and Wait share the saved piano and partner visibility', async ({ page }) => {
  await page.goto('./')
  await importFile(page, fixtureFile('duet.musicxml'))
  const panel = sheet(page)
  await panel.getByRole('radio', { name: 'Piano 2' }).check()
  await panel.getByRole('button', { name: 'Add and open' }).click()
  await expect(page.locator('.pn-music [data-piano="2"]').first()).toBeAttached()
  const practice = await openFooterMenu(page)
  await practice.getByRole('switch', { name: 'Show other piano’s notes' }).uncheck()
  await page.keyboard.press('Escape')
  await expect(page.locator('.pn-music [data-n="0"]')).toHaveCount(0)
  await chooseMode(page, 'Wait')
  await expect(page.locator('.pn-music [data-n="2"]').first()).toBeAttached()
  await expect(page.locator('.pn-music [data-n="0"]')).toHaveCount(0)
  await chooseMode(page, 'Listen')
  await (await openFooterMenu(page)).getByRole('switch', { name: 'Show other piano’s notes' }).check()
  await page.keyboard.press('Escape')
  await expect(page.locator('.pn-music [data-piano="1"]').first()).toBeAttached()
  await page.reload()
  await expect(page.locator('.pn-music [data-piano="1"]').first()).toBeAttached()
  await expect(
    (await openFooterMenu(page)).getByRole('button', { name: 'Your part Piano 2', exact: true }),
  ).toBeVisible()
})
