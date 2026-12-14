import type { SceneNode } from './scene'

type Child = SceneNode | string | number | boolean | null | undefined | Child[]

/** JSX factory for the pure shipping keyboard layers, compiled a second time for the lab. */
export function sceneTag(tag: string, props: Record<string, unknown> | null, ...children: Child[]): SceneNode {
  const node: SceneNode = { tag }
  const attrs: Record<string, string> = {}
  for (const [name, value] of Object.entries(props ?? {})) {
    if (value === undefined || value === null) continue
    if (name === 'key') {
      node.key = value as string | number
    } else if (name === 'style') {
      attrs.style = Object.entries(value)
        .map(([key, val]) => `${key.replace(/[A-Z]/g, (c) => '-' + c.toLowerCase())}: ${val};`)
        .join(' ')
    } else attrs[name] = String(value)
  }
  node.attrs = attrs
  function append(child: Child) {
    if (Array.isArray(child)) {
      for (const entry of child) append(entry)
    } else if (typeof child === 'string' || typeof child === 'number') {
      node.text = (node.text ?? '') + child
    } else if (child && typeof child === 'object') {
      ;(node.children ??= []).push(child)
    }
  }
  for (const child of children) append(child)
  return node
}
