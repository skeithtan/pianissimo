import { mkdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test, type Page } from '../../tests/browser-test'
import { candidates, type Candidate } from './scene'
import type {} from './workload'

type Mode = 'strip' | 'page'
type State = 'opening' | 'review' | 'cleared'
const sizes = { strip: { width: 980, height: 370 }, page: { width: 640, height: 740 } }
const repeatShipping = process.env['LAB_RASTER_CONTROL'] === '1'
const fullNotation = process.env['LAB_NOTATION'] === 'scene'
const directory = join(
  process.env['LAB_BROWSER_OUTPUT'] ?? join(tmpdir(), 'pianissimo-renderer-lab', 'results'),
  repeatShipping ? 'gpu-shipping-control' : fullNotation ? 'full' : '.',
)

// Keep pixel comparisons independent of GPU tile-cache placement between mounts.
// The timed tests use their normal browser launch options.
test.use({
  launchOptions: async ({ browserName, launchOptions }, use) => {
    await use(
      browserName === 'chromium' && !repeatShipping
        ? { ...launchOptions, args: [...(launchOptions.args ?? []), '--disable-gpu', '--disable-gpu-rasterization'] }
        : launchOptions,
    )
  },
})

async function mount(page: Page, candidate: Candidate, mode: Mode) {
  await page.evaluate(
    async ({ candidate, size }) => {
      const h = window.harness
      h.strip()?.destroy()
      if (document.querySelector('#strip-host')!.childNodes.length !== 0)
        throw new Error('Score teardown left children')
      await window.lab.activate(candidate)
      h.setTheme('light')
      h.mount(size, {
        mountBudget: 100,
        onCursorSeek: (value) => {
          h.events.push({ type: 'keyboard-seek', value })
        },
      })
      const s = h.strip()!
      const onsets = new Map(h.package()!.model.notes.map(({ onset }) => [`${onset.n}/${onset.d}`, onset]))
      s.setSnapPositions([...onsets.values()])
      s.setCursorDraggable(true)
      h.showAllLabels()
      s.setTargets([0, 1, 2])
      s.setAccepted([0])
      s.setPlaybackHighlights([4])
      s.flushNow()
    },
    { candidate, size: sizes[mode] },
  )
}

async function change(page: Page, state: 'review' | 'cleared') {
  await page.evaluate((state) => {
    const h = window.harness
    const s = h.strip()!
    if (state === 'review') {
      h.setTheme('dark')
      const at = h.layout()!.occurrences[6]!
      const notes = h
        .input()!
        .notes.filter((n) => n.occ === at.occ)
        .slice(0, 5)
        .map((n) => n.index)
      s.setCursor(at.start, { smooth: false })
      s.setLoop({ fromOcc: at.occ, toOcc: at.occ + 1 })
      s.setTargets(notes.slice(0, 3))
      s.setAccepted(notes.slice(0, 1))
      s.setPlaybackHighlights(notes.slice(3))
      s.setCorrections([{ notes: notes.slice(0, 2), kind: 'wrong', text: 'Wrong pitch' }])
    } else {
      s.setLoop(null)
      s.setCorrections([])
      s.setTargets([])
      s.setAccepted([])
      s.setPlaybackHighlights([])
      s.setLabels(new Map())
      s.setLabelOpacity(new Map())
    }
    s.flushNow()
  }, state)
  if (state === 'cleared') {
    // The correction artwork is removed by its normal leave animation or timeout.
    await expect(page.locator('.pn-corr')).toHaveCount(0)
  }
}

async function semantics(page: Page) {
  return page.evaluate(async () => {
    const h = window.harness
    const host = document.querySelector('#strip-host')!
    const all = (selector: string) => Array.from(host.querySelectorAll(selector))
    // Compare element order, native namespaces, attributes and leaf text while ignoring
    // renderer bookkeeping comments, attribute ordering and empty style declarations.
    function describe(el: Element): unknown {
      const attributes = Array.from(el.attributes)
        .filter((a) => a.name !== 'style' || a.value !== '')
        .map((a) => [a.name, a.name === 'class' ? [...el.classList].sort().join(' ') : a.value])
        .sort(([a], [b]) => (a! < b! ? -1 : a! > b! ? 1 : 0))
      return [
        el.namespaceURI,
        el.localName,
        attributes,
        el.children.length ? [...el.children].map(describe) : el.textContent,
      ]
    }
    async function hash(value: unknown) {
      const bytes = new TextEncoder().encode(JSON.stringify(value))
      const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
      return Array.from(digest, (n) => n.toString(16).padStart(2, '0')).join('')
    }
    return {
      notation: await hash(all('.pn-seg > svg:first-of-type').map(describe)),
      annotations: await hash(all('.pn-seg > .pn-over, .pn-corr').map(describe)),
      heads: all('[data-n]').length,
      ids: await hash(all('[data-n]').map((el) => el.getAttribute('data-n'))),
      labels: all('.pn-label').length,
      visibleLabels: await hash(h.strip()!.visibleLabels()),
      halos: all('.pn-halo').length,
      rings: all('.pn-ring').length,
      corrections: all('.pn-corr-ring').length,
      actions: all('button, [role="slider"]').map((el) => [
        el.localName,
        el.getAttribute('role'),
        el.getAttribute('aria-label'),
        el.getAttribute('aria-valuenow'),
        el.hasAttribute('inert'),
      ]),
    }
  })
}

async function pixels(page: Page, png: Buffer) {
  return page.evaluate(async (data) => {
    const img = new Image()
    img.src = 'data:image/png;base64,' + data
    await img.decode()
    const canvas = document.createElement('canvas')
    canvas.width = img.naturalWidth
    canvas.height = img.naturalHeight
    const ctx = canvas.getContext('2d')!
    ctx.drawImage(img, 0, 0)
    const rgba = ctx.getImageData(0, 0, canvas.width, canvas.height).data
    const ink = new Set<number>()
    for (let i = 0; i < rgba.length && ink.size < 16; i += 4) {
      ink.add((rgba[i]! << 16) | (rgba[i + 1]! << 8) | rgba[i + 2]!)
    }
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', rgba))
    return {
      width: canvas.width,
      height: canvas.height,
      colors: ink.size,
      rgba: Array.from(digest, (n) => n.toString(16).padStart(2, '0')).join(''),
    }
  }, png.toString('base64'))
}

for (const mode of ['strip', 'page'] as const) {
  test('score pixels, SVG, keyboard and teardown | ' + mode, async ({ page, browserName, browser }) => {
    await mkdir(directory, { recursive: true })
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.setViewportSize(sizes[mode])
    if (fullNotation) await page.addInitScript(() => Reflect.set(window, '__labNotation', true))
    await page.goto('/tests/harness/')
    await page.waitForFunction(() => window.harness && window.lab)
    await page.addStyleTag({
      content:
        '#strip-host *, #strip-host *::before, #strip-host *::after { animation-duration: 0.001ms !important; animation-delay: 0ms !important; transition-duration: 0ms !important; }',
    })
    const summary = await page.evaluate(
      (mode) => window.harness.prepare('generated-24', 3, { mode, pageWidth: 620 }),
      mode,
    )
    expect(summary.report.mapped).toBe(234)
    const baseline = new Map<
      State,
      { png: Buffer; dom: Awaited<ReturnType<typeof semantics>>; pixels: Awaited<ReturnType<typeof pixels>> }
    >()
    const results = []
    const issues = []
    for (const candidate of repeatShipping ? candidates.map(() => 'current' as const) : candidates) {
      await mount(page, candidate, mode)
      for (const state of ['opening', 'review', 'cleared'] as const) {
        if (state !== 'opening') await change(page, state)
        await page.evaluate(async () => {
          await document.fonts.ready
          await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
          window.harness.strip()!.flushNow()
        })
        const dom = await semantics(page)
        expect(dom.heads).toBeGreaterThan(10)
        if (state === 'cleared') expect([dom.labels, dom.halos, dom.rings, dom.corrections]).toEqual([0, 0, 0, 0])
        else {
          expect(dom.labels).toBeGreaterThan(0)
          expect(dom.rings).toBeGreaterThan(0)
          if (state === 'review') expect(dom.corrections).toBeGreaterThan(0)
        }
        const png = await page.locator('#strip-host').screenshot({ animations: 'disabled', scale: 'css' })
        const rgba = await pixels(page, png)
        expect(rgba.colors).toBe(16)
        const current = baseline.get(state)
        if (!current) baseline.set(state, { png, dom, pixels: rgba })
        else {
          const different = Object.keys(dom).filter(
            (k) => JSON.stringify(dom[k as keyof typeof dom]) !== JSON.stringify(current.dom[k as keyof typeof dom]),
          )
          if (different.length) issues.push({ candidate, state, different })
          if (rgba.rgba !== current.pixels.rgba) {
            issues.push({ candidate, state, pixels: 'mismatch' })
            for (const [name, image] of [
              ['current', current.png],
              [candidate, png],
            ] as const) {
              await writeFile(join(directory, `parity-${browserName}-${mode}-${state}-${name}.png`), image)
            }
          }
        }
        results.push({ candidate, state, dom, pixels: rgba })
      }
      const slider = page.getByRole('slider', { name: /Playhead/ })
      await slider.press('Home')
      await slider.press('ArrowRight')
      const seeks = await page.evaluate(() =>
        window.harness.events.filter((e) => e.type === 'keyboard-seek').map((e) => e.value),
      )
      expect(seeks).toEqual([
        { n: 0, d: 1 },
        { n: 1, d: 4 },
      ])
      await page.evaluate(() => window.harness.strip()!.destroy())
      await expect(page.locator('#strip-host > *')).toHaveCount(0)
    }
    await writeFile(
      join(directory, `parity-${browserName}-${mode}.json`),
      JSON.stringify({ browser: browser.version(), mode, states: results, issues }, null, 2),
    )
    // Repeated shipping captures characterize variability in the normal GPU rasterizer.
    // The ordinary candidate comparison always requires exact pixels.
    if (!repeatShipping) expect(issues).toEqual([])
  })
}
