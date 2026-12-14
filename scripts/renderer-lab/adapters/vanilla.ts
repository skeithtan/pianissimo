import type { SceneNode, SceneRenderer } from '../scene'

interface Entry {
  node: SceneNode
  el: SVGElement
  children: Map<PropertyKey, Entry>
}
const positions: symbol[] = []
function reconcile(parent: SVGElement, previous: Map<PropertyKey, Entry>, next: SceneNode[]) {
  const entries = new Map<PropertyKey, Entry>()
  let cursor = parent.firstElementChild
  for (const [index, node] of next.entries()) {
    const key = node.key ?? (positions[index] ??= Symbol())
    let entry = previous.get(key)
    if (entry?.node.tag !== node.tag) {
      entry?.el.remove()
      const el = parent.ownerDocument.createElementNS('http://www.w3.org/2000/svg', node.tag)
      entry = { el, node: { tag: node.tag }, children: new Map() }
      if (cursor && cursor.parentNode !== parent) cursor = parent.children[index] ?? null
    }
    const { el, node: old } = entry
    if (node !== old) {
      for (const name in old.attrs) if (!(name in (node.attrs ?? {}))) el.removeAttribute(name)
      for (const name in node.attrs)
        if (old.attrs?.[name] !== node.attrs[name]) el.setAttribute(name, node.attrs[name]!)
      if (node.text !== old.text) el.textContent = node.text ?? ''
      if (node.children || old.children) entry.children = reconcile(el, entry.children, node.children ?? [])
      entry.node = node
    }
    if (el !== cursor) parent.insertBefore(el, cursor)
    cursor = el.nextElementSibling
    entries.set(key, entry)
  }
  for (const [key, entry] of previous) if (!entries.has(key)) entry.el.remove()
  return entries
}

export function mount(host: SVGElement): SceneRenderer {
  let tree = new Map<PropertyKey, Entry>()
  return {
    update(nodes) {
      tree = reconcile(host, tree, nodes)
    },
    destroy() {
      host.replaceChildren()
      tree.clear()
    },
  }
}
