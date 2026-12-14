import { noChange, nothing, render, svg, type TemplateResult } from 'lit-html'
import { Directive, directive, type ElementPart } from 'lit-html/directive.js'
import { guard } from 'lit-html/directives/guard.js'
import { repeat } from 'lit-html/directives/repeat.js'
import type { SceneNode, SceneRenderer } from '../scene'

// The scene supplies immutable attribute snapshots. Lit retains this directive instance
// on each element, including through keyed moves.
class SceneAttributes extends Directive {
  private applied: SceneNode['attrs']

  render(_attrs: SceneNode['attrs']) {
    return noChange
  }

  override update(part: ElementPart, [attrs]: [SceneNode['attrs']]) {
    if (this.applied === attrs) return noChange
    for (const name in this.applied) {
      if (attrs && Object.hasOwn(attrs, name)) continue
      part.element.removeAttribute(name)
    }
    for (const name in attrs) {
      const value = attrs[name]!
      if (this.applied?.[name] === value) continue
      part.element.setAttribute(name, value)
    }
    this.applied = attrs
    return noChange
  }
}

const attributes = directive(SceneAttributes)
type Attributes = ReturnType<typeof attributes>
type ElementTemplate = (attrs: Attributes, children: unknown) => TemplateResult

// Each supported notation element has a stable Lit template, so updates clone a template
// only for a newly inserted or retyped element. Tag names never enter an HTML string.
const tags: Record<string, ElementTemplate> = {
  svg: (a, c) => svg`<svg ${a}>${c}</svg>`,
  g: (a, c) => svg`<g ${a}>${c}</g>`,
  path: (a, c) => svg`<path ${a}>${c}</path>`,
  rect: (a, c) => svg`<rect ${a}>${c}</rect>`,
  text: (a, c) => svg`<text ${a}>${c}</text>`,
  title: (a, c) => svg`<title ${a}>${c}</title>`,
  tspan: (a, c) => svg`<tspan ${a}>${c}</tspan>`,
  line: (a, c) => svg`<line ${a}>${c}</line>`,
  circle: (a, c) => svg`<circle ${a}>${c}</circle>`,
  ellipse: (a, c) => svg`<ellipse ${a}>${c}</ellipse>`,
  polygon: (a, c) => svg`<polygon ${a}>${c}</polygon>`,
  polyline: (a, c) => svg`<polyline ${a}>${c}</polyline>`,
}

// Symbols keep positional slots distinct from explicit numeric and string keys.
const slots: symbol[] = []
function keyOf(node: SceneNode, index: number) {
  return node.key ?? (slots[index] ??= Symbol())
}

function template(node: SceneNode): TemplateResult {
  const tag = tags[node.tag]
  if (!tag) throw new Error(`Unsupported score element ${node.tag}`)
  return tag(attributes(node.attrs), node.text ?? (node.children ? repeat(node.children, keyOf, renderNode) : nothing))
}

// Most note records in a mounted segment retain identity when a single chord changes.
const renderNode = (node: SceneNode) => guard([node], () => template(node))

export function mount(host: SVGElement): SceneRenderer {
  // Lit associates a root part with this boundary. Removing the boundary on destroy frees
  // that part even when the caller reuses the same SVG group for another renderer.
  const boundary = host.ownerDocument.createComment('')
  host.append(boundary)
  const options = { renderBefore: boundary }
  return {
    update(nodes) {
      render(repeat(nodes, keyOf, renderNode), host, options)
    },
    destroy() {
      const root = render(nothing, host, options)
      root.setConnected(false)
      root.startNode?.parentNode?.removeChild(root.startNode)
      boundary.remove()
    },
  }
}
