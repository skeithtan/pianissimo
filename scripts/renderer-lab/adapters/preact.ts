import { h, render, Fragment, type VNode } from 'preact'
import type { SceneNode, SceneRenderer } from '../scene'

function element(node: SceneNode): VNode {
  return h(node.tag, { ...node.attrs, key: node.key }, node.text, node.children?.map(element))
}

export function mount(host: SVGElement): SceneRenderer {
  return {
    update(nodes) {
      render(h(Fragment, null, nodes.map(element)), host)
    },
    destroy() {
      render(null, host)
    },
  }
}
