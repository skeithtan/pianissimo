import type { MountedSegment } from '../../src/render/strip/segments'
import type { LabelBox, NoteGeometry } from '../../src/render/types'
import { buildSceneCorrection, discardSceneCorrection } from './corrections'
import { candidates, type Candidate, type Mount, type SceneNode, type SceneRenderer } from './scene'

declare global {
  interface Window {
    __rendererCandidate?: Candidate
  }
}
const modules = {
  vanilla: () => import('./adapters/vanilla'),
  preact: () => import('./adapters/preact'),
  svelte: () => import('./adapters/svelte'),
  lit: () => import('./adapters/lit'),
  solid: () => import('./adapters/solid'),
}
export let mountScene: Mount | undefined
export async function activate(name: Candidate) {
  if (!candidates.includes(name)) throw new Error('Unknown renderer: ' + name)
  mountScene = name === 'current' ? undefined : (await modules[name]()).mount
  document.documentElement.dataset['labRenderer'] = name
}
export { buildSceneCorrection, discardSceneCorrection }

interface Layer {
  renderer: SceneRenderer
  nodes: Map<number, SceneNode[]>
}
const rounded = (n: number) => String(Math.round(n * 100) / 100)
export class Layers {
  private layers = new Map<SVGElement, Layer>()
  private dirty = new Set<Layer>()

  private set(host: SVGElement, id: number, nodes?: SceneNode[]) {
    let layer = this.layers.get(host)
    if (!layer) {
      if (!nodes) return
      layer = { renderer: mountScene!(host), nodes: new Map() }
      this.layers.set(host, layer)
    }
    if (nodes) layer.nodes.set(id, nodes)
    else if (!layer.nodes.delete(id)) return
    this.dirty.add(layer)
  }

  note(seg: MountedSegment, n: number, g: NoteGeometry, cls: string) {
    this.set(
      seg.marks,
      n,
      cls
        ? [
            {
              key: n,
              tag: 'ellipse',
              attrs: {
                class: cls,
                cx: rounded(g.head.x + g.head.w / 2),
                cy: rounded(g.head.y + g.head.h / 2),
                rx: rounded(g.head.w * 0.5 + 4),
                ry: rounded(g.head.h * 0.5 + 3.5),
              },
            },
          ]
        : undefined,
    )
  }

  label(seg: MountedSegment, label: LabelBox, font: number, text: string, opacity: number) {
    if (!text || opacity <= 0) {
      this.set(seg.labels, label.id)
      return
    }
    const fade: Record<string, string> =
      opacity >= 1 ? {} : { style: 'opacity: ' + Math.round(opacity * 1000) / 1000 + ';' }
    const nodes: SceneNode[] = []
    if (label.leader) {
      const [x1, y1, x2, y2] = label.leader.map(String)
      nodes.push({
        key: 'leader' + label.id,
        tag: 'line',
        attrs: { class: 'pn-leader', x1: x1!, y1: y1!, x2: x2!, y2: y2!, ...fade },
      })
    }
    const attrs = {
      class: 'pn-label',
      x: String(label.tx),
      y: String(label.ty),
      'font-size': String(font),
      ...(label.anchor === 'start' ? {} : { 'text-anchor': label.anchor }),
      'data-h': label.hand,
      ...fade,
    }
    nodes.push({ key: label.id, tag: 'text', attrs, text })
    this.set(seg.labels, label.id, nodes)
  }

  flush() {
    for (const layer of this.dirty) layer.renderer.update(Array.from(layer.nodes.values()).flat())
    this.dirty.clear()
  }

  detach(seg: MountedSegment) {
    for (const host of [seg.labels, seg.marks]) {
      const layer = this.layers.get(host)
      if (!layer) continue
      this.dirty.delete(layer)
      layer.renderer.destroy()
      this.layers.delete(host)
    }
  }

  destroy() {
    for (const layer of this.layers.values()) layer.renderer.destroy()
    this.dirty.clear()
    this.layers.clear()
  }
}

export let lastLayoutMs = 0
export function timeCorrectionLayout<T>(compute: () => T): T {
  const started = performance.now()
  const shapes = compute()
  lastLayoutMs = performance.now() - started
  return shapes
}
