import { penRing, type CorrectionShape } from '../../src/render/shared/corrections'
import type { SceneNode, SceneRenderer } from './scene'

const svgNamespace = 'http://www.w3.org/2000/svg'
const renderers = new WeakMap<Element, SceneRenderer>()

function rounded(value: number): number {
  return Math.round(value * 100) / 100
}

function line(cls: string, x1: number, y1: number, x2: number, y2: number): SceneNode {
  return {
    tag: 'line',
    attrs: {
      class: cls,
      x1: String(rounded(x1)),
      y1: String(rounded(y1)),
      x2: String(rounded(x2)),
      y2: String(rounded(y2)),
    },
  }
}

/** Call after the production layoutCorrections to time scene construction independently. */
export function buildSceneCorrection(
  doc: Document,
  shape: CorrectionShape,
  top: number,
  delayMs: number,
  mount: (host: SVGElement) => SceneRenderer,
): SVGSVGElement {
  const width = rounded(shape.x1 - shape.x0)
  const height = rounded(shape.y1 - shape.y0)
  const svg = doc.createElementNS(svgNamespace, 'svg')
  svg.setAttribute('class', `pn-corr pn-corr-${shape.mark.kind}`)
  svg.setAttribute('viewBox', `${rounded(shape.x0)} ${rounded(shape.y0)} ${width} ${height}`)
  svg.setAttribute('width', String(width))
  svg.setAttribute('height', String(height))
  svg.style.left = `${rounded(shape.x0)}px`
  svg.style.top = `${rounded(shape.y0 - top)}px`
  if (delayMs > 0) svg.style.animationDelay = `${delayMs}ms`

  const nodes = shape.links.map((link) => line('pn-corr-link', link.x1, link.y1, link.x2, link.y2))
  const label = shape.label
  if (label) nodes.push(line('pn-corr-leader', label.leader.x, label.leader.y1, label.leader.x, label.leader.y2))
  for (const ring of shape.rings) {
    nodes.push({
      tag: 'path',
      attrs: {
        class: 'pn-corr-ring',
        d: penRing(ring.cx, ring.cy, ring.rx, ring.ry),
        transform: `rotate(-3 ${rounded(ring.cx)} ${rounded(ring.cy)})`,
      },
    })
  }
  if (label) {
    nodes.push({
      tag: 'text',
      attrs: {
        class: 'pn-corr-label pn-corr-halo',
        x: String(rounded(label.x)),
        y: String(rounded(label.y)),
        'text-anchor': 'middle',
        'data-row': String(label.row),
      },
      text: shape.mark.text,
    })
  }
  const renderer = mount(svg)
  try {
    renderer.update(nodes)
  } catch (error) {
    renderer.destroy()
    throw error
  }
  renderers.set(svg, renderer)
  return svg
}

/** Call when the production fade finishes or when the view is destroyed. */
export function discardSceneCorrection(el: Element): void {
  const renderer = renderers.get(el)
  renderers.delete(el)
  renderer?.destroy()
}
