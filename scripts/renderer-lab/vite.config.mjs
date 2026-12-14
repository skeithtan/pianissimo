import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'
import preact from '@preact/preset-vite'
import { compile } from 'svelte/compiler'
import { indexTransform } from './correction-index-transform.mjs'
import { notationTransform } from './notation-transform.mjs'
import { keyboardTransform } from './keyboard-transform.mjs'

const root = fileURLToPath(new URL('../..', import.meta.url))
const lab = '/scripts/renderer-lab/'
function replaceOnce(source, anchor, replacement) {
  if (source.split(anchor).length !== 2) throw new Error('Review renderer-lab integration point: ' + anchor)
  return source.replace(anchor, () => replacement)
}

// The production tree stays usable without the lab packages. Fail the build if an
// insertion point moves, so an outdated prototype cannot silently time the original.
function prototypeViews(code) {
  const insert = (anchor, replacement) => {
    code = replaceOnce(code, anchor, replacement)
  }
  insert(
    '  private readonly labelNodes',
    '  private readonly labLayers = mountScene ? new Layers() : null\n  private readonly labelNodes',
  )
  insert(
    '    let mark = this.marks.get(n)',
    `    if (this.labLayers) {
      this.labLayers.note(seg, n, this.layout.notes[n]!, markCls)
      return
    }
    let mark = this.marks.get(n)`,
  )
  insert(
    '    let node = this.labelNodes.get(id)',
    `    if (this.labLayers) {
      this.labLayers.label(seg, label, this.layout.params.labelFontPx, text, opacity)
      if (text && opacity > 0) this.labelNodes.set(id, { opacity })
      else this.labelNodes.delete(id)
      return
    }
    let node = this.labelNodes.get(id)`,
  )
  const detach = '  private onDetaching(seg: MountedSegment): void {'
  insert(
    detach,
    detach +
      `
    if (this.labLayers) {
      this.labLayers.detach(seg)
      for (let id = seg.data.labelStart; id < seg.data.labelEnd; id++) this.labelNodes.delete(id)
      this.labelsChanged = true
      return
    }`,
  )
  insert(
    "    this.root.classList.add('pn-respacing')",
    "    this.labLayers?.flush()\n    this.root.classList.add('pn-respacing')",
  )
  insert('    this.applyLabels()', '    this.applyLabels()\n    this.labLayers?.flush()')
  insert(
    '    this.store.destroy()',
    `    this.labLayers?.destroy()
    if (this.labLayers) for (const el of this.corrLayer.children) discardSceneCorrection(el)
    this.store.destroy()`,
  )
  insert(
    'layoutCorrections(this.layout, marks, measurer).forEach',
    'timeCorrectionLayout(() => layoutCorrections(this.layout, marks, measurer)).forEach',
  )
  insert(
    'buildCorrection(doc, shape, this.layout.top, delay)',
    'mountScene ? buildSceneCorrection(doc, shape, this.layout.top, delay, mountScene) : buildCorrection(doc, shape, this.layout.top, delay)',
  )
  insert(
    "for (const el of [...this.corrLayer.querySelectorAll('.pn-corr-leave')]) el.remove()",
    "for (const el of [...this.corrLayer.querySelectorAll('.pn-corr-leave')]) {\n        discardSceneCorrection(el)\n        el.remove()\n      }",
  )
  insert(
    "if (el?.parentNode === this.corrLayer && el.classList.contains('pn-corr-leave')) el.remove()",
    "if (el?.parentNode === this.corrLayer && el.classList.contains('pn-corr-leave')) {\n        discardSceneCorrection(el)\n        el.remove()\n      }",
  )
  return (
    `import { timeCorrectionLayout, Layers, mountScene, buildSceneCorrection, discardSceneCorrection } from '${lab}layers.ts'\n` +
    code
  )
}

export const outDir = process.env.LAB_DIST || join(tmpdir(), 'pianissimo-renderer-lab', 'dist')
export default defineConfig({
  root,
  base: '/',
  plugins: [
    {
      name: 'renderer-lab',
      enforce: 'pre',
      resolveId(id) {
        if (id.startsWith('virtual:renderer-lab-')) return '\0' + id
      },
      load(id) {
        if (!id.startsWith('\0virtual:renderer-lab-')) return
        const app = id.endsWith('app')
        const entry = app ? '/src/main.tsx' : lab + 'workload.ts'
        return `import {activate} from '${lab}layers.ts'\nactivate(window.__rendererCandidate || new URLSearchParams(location.search).get('renderer') || 'current').then(() => import('${entry}'))`
      },
      transformIndexHtml: {
        order: 'pre',
        handler(html, ctx) {
          const app = ctx.filename === join(root, 'index.html')
          const tag = app
            ? '<script type="module" src="/src/main.tsx"></script>'
            : '<script type="module" src="./main.ts"></script>'
          return replaceOnce(
            html,
            tag,
            `<script type="module">import 'virtual:renderer-lab-${app ? 'app' : 'harness'}'</script>`,
          )
        },
      },
      transform(code, id) {
        if (id.endsWith('/src/main.tsx'))
          return replaceOnce(code, '  startPwa()', '  // The local experiment serves fresh assets for each prototype.')
        if (id.endsWith('.svelte')) return compile(code, { filename: id, generate: 'client', dev: false }).js
        if (/\/src\/render\/(?:strip\/StripView|page\/PageView)\.ts$/.test(id)) return prototypeViews(code)
        return indexTransform(code, id) ?? notationTransform(code, id) ?? keyboardTransform(code, id)
      },
    },
    preact(),
  ],
  build: {
    target: ['safari16.4', 'chrome111'],
    outDir,
    emptyOutDir: true,
    chunkSizeWarningLimit: 1700,
    rolldownOptions: { input: { app: join(root, 'index.html'), harness: join(root, 'tests/harness/index.html') } },
  },
})
