import { createMemo, createRenderEffect, createRoot, createSignal, mapArray, type Accessor } from 'solid-js'
import { assign, insert } from 'solid-js/web'
import type { SceneNode, SceneRenderer } from '../scene'

const svgNamespace = 'http://www.w3.org/2000/svg'

/** Solid's keyed list maps items by identity. The snapshot's records can be fresh each frame,
 * so use their scene keys as list items. An unkeyed sibling keeps its positional identity. */
function elements(doc: Document, nodes: Accessor<SceneNode[]>): Accessor<SVGElement[]> {
  const keyed = createMemo(() => {
    const siblings = new Map<string, SceneNode>()
    nodes().forEach((node, index) => {
      const key = node.key === undefined ? `index:${index}` : `${typeof node.key}:${node.key}`
      siblings.set(`${node.tag}:${key}`, node)
    })
    return siblings
  })
  return mapArray(
    () => Array.from(keyed().keys()),
    (key) => {
      const first = keyed().get(key)!
      const node = createMemo((previous: SceneNode) => keyed().get(key) ?? previous, first)
      const el = doc.createElementNS(svgNamespace, first.tag)
      const previousAttributes = {}
      createRenderEffect(() => assign(el, node().attrs, true, true, previousAttributes))

      // Only nodes with children need a keyed list and its own reactive owner.
      const hasChildren = createMemo(() => node().children !== undefined)
      const children = createMemo(() => (hasChildren() ? elements(doc, () => node().children ?? []) : null))
      insert(el, () => children()?.() ?? node().text)
      return el
    },
  )
}

export function mount(host: SVGElement): SceneRenderer {
  return createRoot((dispose) => {
    const [nodes, update] = createSignal<SceneNode[]>([])
    insert(host, elements(host.ownerDocument, nodes))
    return {
      update,
      destroy() {
        dispose()
        host.replaceChildren()
      },
    }
  })
}
