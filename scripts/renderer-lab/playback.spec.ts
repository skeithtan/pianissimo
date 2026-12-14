import { mkdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test, type Page } from '../../tests/browser-test'
import { installFakeMidi, openSeededPractice, seedPiece } from '../../tests/e2e/practice-helpers'
import { idbAll } from '../../tests/e2e/app-helpers'
import { newPieceRecord } from '../../src/core/storage/records'
import { importBytes } from '../../tests/unit/import/fixtures'
import { generateLongScore } from '../../tests/fixtures/generate-long-score'
import { candidates } from './scene'

declare global {
  interface Window {
    __labPrepStarts: number
    __labPrepEndedAt: number
  }
}

const bars = Number(process.env['LAB_PLAYBACK_BARS'] ?? 2)
const cold = process.env['LAB_PLAYBACK_COLD'] === '1'
const rounds = Number(process.env['LAB_PLAYBACK_ROUNDS'] ?? 1)
if (!Number.isInteger(bars) || bars < 2 || bars > 500) throw new Error('LAB_PLAYBACK_BARS must be 2–500')
if (!Number.isInteger(rounds) || rounds < 1) throw new Error('LAB_PLAYBACK_ROUNDS must be a positive integer')

async function openScore(page: Page) {
  await seedPiece(page)
  const title = 'Renderer benchmark'
  if (bars !== 2) {
    const { package: pkg } = await importBytes('dense.musicxml', new TextEncoder().encode(generateLongScore(bars)))
    const piece = { ...newPieceRecord(pkg, { id: 'renderer-benchmark', now: 0 }), title }
    await page.evaluate(
      async ({ pkg, piece }) => {
        const db = await new Promise<IDBDatabase>((resolve, reject) => {
          const request = indexedDB.open('pianissimo')
          request.onsuccess = () => resolve(request.result)
          request.onerror = () => reject(request.error)
        })
        try {
          await new Promise<void>((resolve, reject) => {
            const transaction = db.transaction(['pieces', 'packages'], 'readwrite')
            transaction.objectStore('pieces').put(piece)
            transaction.objectStore('packages').put(pkg, pkg.model.scoreVersionId)
            transaction.oncomplete = () => resolve()
            transaction.onabort = transaction.onerror = () => reject(transaction.error)
          })
        } finally {
          db.close()
        }
      },
      { pkg, piece },
    )
    await page.reload()
  }
  await page.evaluate(() => {
    window.__labPrepStarts = 0
    window.__labPrepEndedAt = 0
    // Each adapter preparation mounts a hidden engraving container directly on the body.
    // OSMD can engrave several passes inside one container.
    new MutationObserver((records) => {
      for (const record of records) {
        for (const node of record.addedNodes) {
          if (node instanceof HTMLElement && node.style.left === '-200000px') window.__labPrepStarts++
        }
        for (const node of record.removedNodes) {
          if (node instanceof HTMLElement && node.style.left === '-200000px')
            window.__labPrepEndedAt = performance.now()
        }
      }
    }).observe(document.body, { childList: true })
  })
  if (bars === 2) {
    await openSeededPractice(page)
  } else {
    await page.getByRole('button', { name: 'Practice ' + title, exact: true }).click()
    await expect(page.locator('.pn-strip')).toBeVisible({ timeout: 120_000 })
    await expect(page.getByText(/Preparing the score/)).toHaveCount(0, { timeout: 120_000 })
  }
}

const orientations = {
  landscape: { width: 1180, height: 820 },
  portrait: { width: 360, height: 780 },
}
const radios = '[role="radiogroup"][aria-label="Note names on the score"]'
const menus = 'footer button[aria-label="Menu"], [data-testid="practice-bar"] button[aria-label="Menu"]'

async function warmBothLayouts(page: Page, mode: string) {
  // Read only the small cache metadata. The idle prepare-ahead task writes the alternate after finishing it.
  await expect
    .poll(
      async () => {
        const metadata = await idbAll<{ key: string }>(page, 'layoutMeta')
        const keys = metadata.map(({ key }) => key).filter((key) => key.includes('|page') === (mode === 'portrait'))
        return keys.some((key) => key.includes('|hints')) && keys.some((key) => !key.includes('|hints'))
      },
      { timeout: 120_000 },
    )
    .toBe(true)
}

async function toggleDuringListen(page: Page, name: string, framesOnly = false) {
  // The actual menu controls recede during Listen. Activate the same controls directly
  // as the production respacing workflow test so revealing the chrome adds no timing noise.
  return page.evaluate(
    async ({ name, radios, menus, framesOnly }) => {
      const frame = () => new Promise<number>((resolve) => requestAnimationFrame(resolve))
      const progress = () => {
        const track = document.querySelector<HTMLElement>('[data-testid="overview-marker"]')!.parentElement!
        return parseFloat(track.style.transform.slice('translateX('.length))
      }
      type Point = { x: number; y: number }
      type Pair = { id: string; overlay: Element; clip: Element | null; real: Element }
      function visible(el: Element, clip: Element | null = null): Point | undefined {
        const rect = el.getBoundingClientRect()
        const x = rect.x + rect.width / 2
        const y = rect.y + rect.height / 2
        if (!rect.width || !rect.height || x < 0 || y < 0 || x > innerWidth || y > innerHeight) return
        const bound = clip?.getBoundingClientRect()
        if (bound && (x < bound.left || x > bound.right || y < bound.top || y > bound.bottom)) return
        return { x, y }
      }
      function findPairs(overlay: Element, score: Element) {
        const pairs: Pair[] = []
        const ids = new Set<string>()
        for (const animated of overlay.querySelectorAll('[data-n]')) {
          const id = animated.getAttribute('data-n')!
          const clip = animated.closest('.pn-respace-slice')
          if (ids.has(id) || !visible(animated, clip)) continue
          const selector = '[data-n="' + CSS.escape(id) + '"]'
          const real = [...score.querySelectorAll(selector)].find((el) => visible(el))
          if (!real) continue
          pairs.push({ id, overlay: animated, clip, real })
          ids.add(id)
          if (pairs.length === 4) break
        }
        return pairs
      }

      const gaps: number[] = []
      let previousFrame = await frame()
      const radio = () =>
        [...document.querySelectorAll<HTMLButtonElement>(radios + ' [role="radio"]')].find(
          (el) => el.textContent === name,
        )
      const deadline = performance.now() + 2000
      let control = radio()
      while (!control && performance.now() < deadline) {
        const menu = document.querySelector<HTMLElement>(menus)
        if (menu?.getAttribute('aria-expanded') !== 'true') menu?.click()
        previousFrame = await frame()
        control = radio()
      }
      if (!control) throw new Error('Missing playback label control for ' + name)
      const steadyGapsMs: number[] = []
      if (framesOnly) {
        previousFrame = await frame()
        for (let i = 0; i < 24; i++) {
          const next = await frame()
          steadyGapsMs.push(next - previousFrame)
          previousFrame = next
        }
      }
      const started = performance.now()
      const before = progress()
      const startsBefore = window.__labPrepStarts
      const activeAtClick = Boolean(document.body.querySelector(':scope > div[aria-hidden="true"][style*="-200000px"]'))
      const host = document.querySelector<HTMLElement>('[data-testid="strip-host"]')!
      const originalView = host.querySelector('.pn-strip')!
      let createdOverlay: HTMLElement | null = null
      let overlayInsertedMs: number | null = null
      let overlayRemovedMs: number | null = null
      let directionMatched = true
      const directionClass = name === 'All' ? 'pn-respace-in' : 'pn-respace-out'
      // The sampled and frame-only passes differ only in their geometry reads and this
      // optional diagnostic. A transient overlay can be inserted and removed between frames.
      const observer = framesOnly
        ? null
        : new MutationObserver((records) => {
            if (!createdOverlay) {
              for (const record of records) {
                for (const node of record.addedNodes) {
                  if (node instanceof HTMLElement && node.classList.contains('pn-respace')) {
                    createdOverlay = node
                    overlayInsertedMs = performance.now() - started
                    directionMatched = node.classList.contains(directionClass)
                  }
                }
              }
            }
            if (createdOverlay && !createdOverlay.isConnected && overlayRemovedMs === null) {
              overlayRemovedMs = performance.now() - started
            }
          })
      observer?.observe(host, { childList: true, subtree: true })
      control.click()
      let overlayAt: number | undefined
      let overlayFrames = 0
      let pairs: Pair[] = []
      const previous = new Map<Pair, { overlay: Point; real: Point }>()
      const samplePairs = () => {
        previous.clear()
        for (const pair of pairs) {
          const real = visible(pair.real)
          const overlay = visible(pair.overlay, pair.clip)
          if (real && overlay) previous.set(pair, { real, overlay })
        }
      }
      let seamNote: string | null = null
      let seamDistancePx: number | null = null
      let playbackMotionPx: number | null = null
      let complete = false
      let endReason = 'overall-timeout'
      while (performance.now() - started < 120_000) {
        const timestamp = await frame()
        gaps.push(timestamp - previousFrame)
        previousFrame = timestamp
        const overlay = document.querySelector('.pn-respace')
        const score = document.querySelector('.pn-segs')!
        if (overlay) {
          overlayAt ??= performance.now() - started
          overlayFrames++
          directionMatched &&= overlay.classList.contains(directionClass)
          // Track a few common notes with cached references. Search the mounted notation only
          // when playback has moved every tracked note offscreen.
          if (framesOnly) continue
          samplePairs()
          if (!previous.size) {
            pairs = findPairs(overlay, score)
            samplePairs()
          }
        } else if (overlayAt !== undefined || overlayRemovedMs !== null) {
          complete = true
          endReason = overlayAt !== undefined ? 'sampled-glide' : 'dom-only-glide'
          for (const [pair, start] of previous) {
            const end = visible(pair.real)
            if (!end) continue
            seamNote = pair.id
            const distance = (from: Point) => Math.hypot(end.x - from.x, end.y - from.y)
            seamDistancePx = distance(start.overlay)
            playbackMotionPx = distance(start.real)
            break
          }
          break
        } else if (
          performance.now() - Math.max(started, window.__labPrepEndedAt) > 15_000 &&
          !document.body.querySelector(':scope > div[aria-hidden="true"][style*="-200000px"]')
        ) {
          // Removing the temporary engraving SVG precedes asynchronous cache storage and
          // score installation. Give those steps their own deadline, even after a long stall.
          endReason = 'no-glide-after-preparation-grace'
          break
        }
      }
      observer?.disconnect()
      const startsDuringToggle = window.__labPrepStarts - startsBefore
      return {
        name,
        complete,
        endReason,
        layoutReplaced: !originalView.isConnected,
        overlayInsertedMs,
        overlayRemovedMs,
        directionMatched,
        steadyGapsMs,
        clickToFirstOverlayFrameMs: overlayAt ?? null,
        clickToEndMs: performance.now() - started,
        frameGapsMs: gaps,
        gapsOver25Ms: gaps.filter((gap) => gap > 25).length,
        worstFrameMs: Math.max(...gaps),
        overlayFrames,
        seamNote,
        seamDistancePx,
        playbackMotionPx,
        beforePercent: before,
        afterPercent: progress(),
        startsBefore,
        startsDuringToggle,
        activeAtClick,
        preparation: startsDuringToggle
          ? 'started-during-toggle'
          : activeAtClick
            ? 'running-at-click'
            : 'no-engraving-observed',
      }
    },
    { name, radios, menus, framesOnly },
  )
}

const filter = process.env['LAB_CANDIDATE']
if (filter && !candidates.some((name) => name === filter)) throw new Error('Unknown LAB_CANDIDATE ' + filter)
for (let round = 0; round < rounds; round++) {
  for (const [orientationIndex, [mode, viewport]] of Object.entries(orientations).entries()) {
    // Change the first candidate by orientation and by repetition. The order and position are saved with each result.
    const all = candidates.filter((name) => !filter || name === filter)
    const offset = (round + orientationIndex * Math.ceil(all.length / 2)) % all.length
    const order = [...all.slice(offset), ...all.slice(0, offset)]
    for (const [orderIndex, candidate] of order.entries()) {
      test(`Listen spacing | ${candidate} | ${mode} | round ${round + 1}`, async ({
        page,
        browserName,
        browser,
      }, info) => {
        const toggles: Awaited<ReturnType<typeof toggleDuringListen>>[] = []
        const frameControls: Awaited<ReturnType<typeof toggleDuringListen>>[] = []
        const continuityFailures: string[] = []
        const functionalFailures: string[] = []
        let failure = ''
        try {
          await page.addInitScript((name) => Reflect.set(window, '__rendererCandidate', name), candidate)
          await page.setViewportSize(viewport)
          await installFakeMidi(page)
          await openScore(page)
          await expect(page.getByTestId('strip-host')).toHaveAttribute(
            'data-mode',
            mode === 'portrait' ? 'page' : 'strip',
          )
          if (!cold) await warmBothLayouts(page, mode)
          for (const name of ['Left hand', 'Right hand', 'Listen']) {
            await page.getByRole('button', { name, exact: true }).click()
          }
          // Four beats per bar. Start the warm portrait glide just before the second bar.
          // The first-action experiment starts as soon as the overview shows playback.
          const measures = cold ? 0.02 : mode === 'portrait' ? 0.9 : 0.16
          await page.waitForFunction(
            (percent) => {
              const track = document.querySelector<HTMLElement>('[data-testid="overview-marker"]')!.parentElement!
              return parseFloat(track.style.transform.slice('translateX('.length)) >= percent
            },
            (100 * measures) / bars,
          )
          for (const name of ['All', 'Off']) {
            const result = await toggleDuringListen(page, name)
            toggles.push(result)
            // Check the state the player receives independently of our ability to measure
            // the final animated note. Finish the subsequent control trials before reporting a failed seam.
            if (!result.complete || !result.directionMatched || result.overlayFrames < 4 || result.seamNote === null) {
              continuityFailures.push(
                name + ': ' + result.endReason + ', ' + result.overlayFrames + ' frames, seam note ' + result.seamNote,
              )
            } else if (result.seamDistancePx! >= 2 + result.playbackMotionPx!) {
              continuityFailures.push(
                name +
                  ': handoff jumped ' +
                  result.seamDistancePx +
                  ' px with ' +
                  result.playbackMotionPx +
                  ' px of playback motion',
              )
            }
            if (!result.layoutReplaced || result.afterPercent <= result.beforePercent)
              functionalFailures.push(name + ': score did not replace or playback did not advance')
            try {
              if (name === 'All') await expect(page.locator('.pn-segs .pn-label').first()).toBeAttached()
              else await expect(page.locator('.pn-segs .pn-label')).toHaveCount(0)
              await expect(page.getByRole('button', { name: 'Pause', exact: true })).toBeVisible()
            } catch (error) {
              functionalFailures.push(String(error))
            }
          }
          // The first-action trial has now prepared both layouts. Repeat the same
          // All/Off actions with only frame timestamps, measuring ordinary playback
          // immediately beforehand to check the cost of the note-position probe.
          if (cold) {
            for (const name of ['All', 'Off', 'All', 'Off']) {
              const result = await toggleDuringListen(page, name, true)
              frameControls.push(result)
              if (!result.complete || !result.directionMatched || result.afterPercent <= result.beforePercent) {
                functionalFailures.push(
                  name + ': frame-only replay did not complete and advance (' + result.endReason + ')',
                )
              }
            }
          }
          await page.keyboard.press('Escape')
          await page
            .getByRole('button', { name: 'Pause', exact: true })
            .evaluate((button: HTMLElement) => button.click())
          await expect(page.getByRole('button', { name: 'Play', exact: true })).toBeVisible()
          expect(functionalFailures, 'Final label state, playback and frame-only replays').toEqual([])
          expect(continuityFailures, 'Sampled respacing continuity').toEqual([])
        } catch (error) {
          failure = String(error)
          throw error
        } finally {
          const dir = process.env['LAB_BROWSER_OUTPUT'] ?? join(tmpdir(), 'pianissimo-renderer-lab', 'results')
          await mkdir(dir, { recursive: true })
          const cache = cold ? 'first-action' : 'warm'
          const data = {
            browser: browserName,
            version: browser.version(),
            candidate,
            mode,
            viewport,
            bars,
            cache,
            round,
            orderIndex,
            failure,
            functionalFailures,
            continuityFailures,
            toggles,
            frameControls,
          }
          await writeFile(
            join(
              dir,
              `playback-${browserName}-${candidate}-${mode}-${bars}-${cache}-${round}-${info.repeatEachIndex}.json`,
            ),
            JSON.stringify(data),
          )
        }
      })
    }
  }
}
