/**
 * Helpers shared by the app-level workflow specs: the real file picker, fixtures (including an
 * .mxl built with fflate), reading IndexedDB straight from the page, and the Library bits that
 * several specs touch. Practice specs also use practice-helpers.ts (fake Web MIDI, seeding).
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, type Page } from '@playwright/test'
import { strToU8, zipSync } from 'fflate'

export interface UploadFile {
  name: string
  mimeType: string
  buffer: Buffer
}

const SCORES = fileURLToPath(new URL('../fixtures/scores/', import.meta.url))

export const fixtureText = (name: string): string => readFileSync(join(SCORES, name), 'utf8')

export function fixtureFile(name: string, asName = name): UploadFile {
  return { name: asName, mimeType: 'application/xml', buffer: readFileSync(join(SCORES, name)) }
}

/** A compressed MusicXML archive (container.xml + one rootfile) holding a fixture. */
export function mxlFile(fixture: string, asName: string): UploadFile {
  const rootfile = 'score.musicxml'
  const zip = zipSync({
    'META-INF/container.xml': strToU8(
      `<?xml version="1.0" encoding="UTF-8"?><container><rootfiles><rootfile full-path="${rootfile}" media-type="application/vnd.recordare.musicxml+xml"/></rootfiles></container>`,
    ),
    [rootfile]: strToU8(fixtureText(fixture)),
  })
  return { name: asName, mimeType: 'application/vnd.recordare.musicxml', buffer: Buffer.from(zip) }
}

/** Picks a score through the Library's real file input (a label around a hidden input). */
export async function importFile(page: Page, file: UploadFile): Promise<void> {
  await page.locator('label', { hasText: 'Add score' }).first().locator('input[type="file"]').setInputFiles(file)
}

/** The open modal sheet (import, delete, restore, ...). */
export const sheet = (page: Page) => page.locator('dialog[open]')

/** Import a fixture that needs no answer (DECISIONS L12), then return from the automatic Practice opening to the Library. */
export async function addToLibrary(page: Page, file: UploadFile): Promise<void> {
  await importFile(page, file)
  // Saving opens Practice; these Library workflows explicitly return to the list.
  await expect(sheet(page)).toHaveCount(0)
  await expect(page.getByText('is in your library')).toBeVisible()
  await page.getByRole('button', { name: 'Back to Library' }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Library' })).toBeVisible()
}

/** Records in an IndexedDB object store of the app database (read in the page). */
export async function idbAll<T = unknown>(page: Page, store: string): Promise<T[]> {
  return (await page.evaluate(async (name) => {
    const db: IDBDatabase = await new Promise((resolve, reject) => {
      const req = indexedDB.open('pianissimo')
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => reject(req.error)
    })
    try {
      return await new Promise<unknown[]>((resolve, reject) => {
        const req = db.transaction(name, 'readonly').objectStore(name).getAll()
        req.onsuccess = () => resolve(req.result as unknown[])
        req.onerror = () => reject(req.error)
      })
    } finally {
      db.close()
    }
  }, store)) as T[]
}

/** The stored (not in-memory) settings record, or null before the first save. */
export async function storedSettings(page: Page): Promise<Record<string, any> | null> {
  return page.evaluate(async () => {
    const db: IDBDatabase = await new Promise((resolve, reject) => {
      const req = indexedDB.open('pianissimo')
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => reject(req.error)
    })
    try {
      return await new Promise<Record<string, any> | null>((resolve, reject) => {
        const req = db.transaction('settings', 'readonly').objectStore('settings').get('app')
        req.onsuccess = () => resolve((req.result as Record<string, any> | undefined) ?? null)
        req.onerror = () => reject(req.error)
      })
    } finally {
      db.close()
    }
  })
}

/**
 * The interface text at the widths it has on Apple devices, for a test of what fits: the system font of
 * a Linux machine is wider, and the reference tablet's header has 5 px to spare. Liberation Sans, which
 * Playwright installs there, has Arial's widths. The ratios to the system font at 15 px were measured on
 * macOS over the short strings of the en, fr, es and fil catalogs, equal to 0.3% in Chromium and WebKit.
 * On a Mac nothing changes, unless APPLE_WIDTHS=1 checks the ratios themselves. Call once the app is open.
 */
export async function appleTextWidths(page: Page): Promise<void> {
  if (process.platform === 'darwin' && !process.env['APPLE_WIDTHS']) return
  const face = (weights: string, name: string, percent: number) =>
    `@font-face { font-family: 'Apple widths'; font-weight: ${weights}; size-adjust: ${percent}%;
      src: local('Liberation Sans${name}'), local('Arial${name}'); }`
  const content = [
    face('1 500', '', 102.5),
    face('501 575', ' Bold', 98.8),
    face('576 650', ' Bold', 99.9),
    face('651 900', ' Bold', 102.1),
    `:root { --font-ui: 'Apple widths', system-ui, sans-serif; }`,
  ].join('\n')
  await page.addStyleTag({ content })
  const loaded = await page.evaluate(async () => {
    const faces = await Promise.all([400, 550, 600, 700].map((w) => document.fonts.load(`${w} 15px 'Apple widths'`)))
    return faces.every((found) => found.length === 1)
  })
  expect(loaded).toBe(true)
}
