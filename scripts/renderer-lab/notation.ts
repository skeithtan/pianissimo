import { mountScene } from './layers'
import type { SceneNode, SceneRenderer } from './scene'

declare global {
  interface Window {
    __labNotation?: boolean
    __labNotationStats?: { builds: number; disposals: number; live: number; elements: number }
  }
}

const selectedByUrl = new URLSearchParams(location.search).get('notation') === 'scene'
const renderers = new WeakMap<SVGSVGElement, SceneRenderer>()
interface TextRun {
  readonly beforeChild: number
  readonly text: string
}
interface Source {
  elements: number
  readonly mixed: Map<SceneNode, TextRun[]>
}

/** The prepared segment has already taken the app's normal sanitization path (or its validated cache).
 * Convert the detached browser parse, preserving the existing SVG namespace and attribute spellings. */
function readNode(element: Element, source: Source): SceneNode {
  source.elements++
  const node: SceneNode = { tag: element.localName }
  if (element.attributes.length) {
    node.attrs = {}
    for (const attr of element.attributes) node.attrs[attr.name] = attr.value
  }
  if (!element.childElementCount) {
    if (element.textContent) node.text = element.textContent
    return node
  }
  const children: SceneNode[] = []
  for (const child of element.childNodes) {
    if (child.nodeType === Node.ELEMENT_NODE) {
      children.push(readNode(child as Element, source))
    } else if (child.nodeType === Node.TEXT_NODE && child.nodeValue) {
      const runs = source.mixed.get(node) ?? []
      runs.push({ beforeChild: children.length, text: child.nodeValue })
      source.mixed.set(node, runs)
    }
  }
  node.children = children
  return node
}

/** Mixed SVG text such as `<text>A<tspan>B</tspan>C</text>` requires ordered text siblings.
 * The scene API represents leaf text directly. Restore the interleaved runs once after mounting. */
function restoreMixedText(scene: SceneNode, element: Element, runs: ReadonlyMap<SceneNode, TextRun[]>) {
  for (const run of runs.get(scene) ?? []) {
    element.insertBefore(element.ownerDocument.createTextNode(run.text), element.children.item(run.beforeChild))
  }
  scene.children?.forEach((child, index) => restoreMixedText(child, element.children[index]!, runs))
}

/** A fresh or evicted segment pays for the parser, conversion, framework mount and DOM indexing.
 * A segment reused from the production store's bounded detached LRU preserves its mounted tree. */
export function mountNotation(music: SVGSVGElement): void {
  if (!mountScene || !(window.__labNotation ?? selectedByUrl)) return
  const source: Source = { elements: 0, mixed: new Map() }
  const tree = readNode(music, source)
  music.replaceChildren()
  const renderer = mountScene(music)
  try {
    renderer.update(tree.children ?? [])
    if (source.mixed.size) restoreMixedText(tree, music, source.mixed)
    if (tree.text) music.append(tree.text)
  } catch (error) {
    renderer.destroy()
    throw error
  }
  renderers.set(music, renderer)
  const stats = (window.__labNotationStats ??= { builds: 0, disposals: 0, live: 0, elements: 0 })
  stats.builds++
  stats.live++
  stats.elements += source.elements - 1
}

export function discardNotation(music: SVGSVGElement): void {
  const renderer = renderers.get(music)
  if (!renderer) return
  renderers.delete(music)
  renderer.destroy()
  const stats = window.__labNotationStats!
  stats.disposals++
  stats.live--
}
