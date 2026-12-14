import { h, toChildArray, type ComponentChildren, type JSX, type VNode } from 'preact'
import { useLayoutEffect, useRef } from 'preact/hooks'
import { KeyBars, KeyLabels, RollArrow } from '../../src/render/keyboard/Highlights'
import { KeyLayer, Landmarks } from '../../src/render/keyboard/Keys'
import * as highlights from '../../src/render/keyboard/Highlights.tsx?keyboard-scene'
import * as keys from '../../src/render/keyboard/Keys.tsx?keyboard-scene'
import { mountScene } from './layers'
import type { SceneNode, SceneRenderer } from './scene'

const builders = new Map<unknown, (props: unknown) => SceneNode | null>([
  [KeyBars, highlights.KeyBars],
  [KeyLabels, highlights.KeyLabels],
  [RollArrow, highlights.RollArrow],
  [KeyLayer, keys.KeyLayer],
  [Landmarks, keys.Landmarks],
])
const cache = new WeakMap<VNode, SceneNode | null>()

function layers(children: ComponentChildren): SceneNode[] {
  const nodes: SceneNode[] = []
  for (const child of toChildArray(children)) {
    if (typeof child !== 'object') throw new Error('Unexpected non-layer keyboard child')
    let node = cache.get(child)
    if (node === undefined) {
      const build = builders.get(child.type)
      if (!build) throw new Error('Unknown keyboard layer')
      node = build(child.props)
      // Optional roll and labels can occupy the same position in successive frames.
      if (node?.attrs?.['data-part']) node.key = node.attrs['data-part']
      cache.set(child, node)
    }
    if (node) nodes.push(node)
  }
  return nodes
}

export function SceneBoard({ children, ...attrs }: JSX.IntrinsicElements['svg']) {
  const root = useRef<SVGSVGElement>(null)
  const renderer = useRef<SceneRenderer | null>(null)
  useLayoutEffect(() => {
    renderer.current = mountScene!(root.current!)
    return () => renderer.current?.destroy()
  }, [])
  useLayoutEffect(() => renderer.current!.update(layers(children)), [children])
  return h('svg', { ...attrs, ref: root })
}
