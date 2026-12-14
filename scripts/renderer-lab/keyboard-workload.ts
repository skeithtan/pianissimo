import { h, render } from 'preact'
import { KeyboardGuide } from '../../src/render/keyboard/KeyboardGuide'
import type { GuideKey, GuideKeyState, KeyboardGuideProps } from '../../src/render/keyboard/types'

const states: GuideKeyState[] = ['target', 'accepted', 'wrong', 'sounding', 'held']
const names = ['C', 'C♯', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B']
const frame = () => new Promise<number>((resolve) => requestAnimationFrame(resolve))
const batch = 48

function chord(step: number, size: number): KeyboardGuideProps {
  const keys: GuideKey[] = Array.from({ length: size }, (_, i) => {
    const midi = 38 + ((i * 3 + step) % 46)
    return {
      midi,
      hand: midi < 60 ? 'L' : 'R',
      held: (step + i) % 3 === 0,
      state: states[(step + i) % states.length]!,
      label: names[midi % 12] + String(Math.floor(midi / 12) - 1),
    }
  })
  return { keys, rollDirection: step % 2 ? 'up' : 'down', visible: true, fadeMs: 180 }
}

/** Hash each complete DOM element, attributes, namespace, child order and visible text.
 * Compiler anchor comments do not contribute. The check runs outside the timed batch. */
async function snapshot(el: Element): Promise<string> {
  function tree(node: Element): unknown {
    const attributes = node
      .getAttributeNames()
      .sort()
      .map((name) => [
        name,
        name === 'style' ? (node as SVGElement | HTMLElement).style.cssText : node.getAttribute(name),
      ])
    const children = [...node.childNodes]
      .filter((child) => child.nodeType === Node.ELEMENT_NODE || child.nodeType === Node.TEXT_NODE)
      .map((child) => (child instanceof Element ? tree(child) : child.textContent))
      .filter((child) => child !== '')
    return [node.namespaceURI, node.localName, attributes, children]
  }
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(tree(el))))
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('')
}

async function measuredWidth(host: HTMLElement, width: number) {
  for (let i = 0; i < 30; i++) {
    if (Number(host.querySelector('svg')?.getAttribute('width')) === width) return
    await frame()
  }
  throw new Error('Keyboard resize failed to settle at ' + width)
}

/** Production Preact wrapper plus the selected SVG layer implementation. Each batch
 * includes Preact commit and synchronous SVG work. Layout is forced once per update. */
export async function measureKeyboard() {
  const host = document.createElement('div')
  host.style.cssText = 'position:absolute;left:0;top:0;width:960px'
  document.body.append(host)
  const timings: Record<string, number> = {}
  const snapshots: Record<string, string> = {}
  const draw = (props: KeyboardGuideProps) => render(h(KeyboardGuide, props), host)
  const capture = async (label: string) => {
    snapshots[label] = await snapshot(host.firstElementChild!)
  }
  const replay = async (label: string, inputs: KeyboardGuideProps[]) => {
    const board = host.querySelector('svg')!
    const start = performance.now()
    for (const props of inputs) {
      draw(props)
      board.getBBox()
    }
    timings[label] = (performance.now() - start) / inputs.length
    await capture(label)
  }
  try {
    const start = performance.now()
    draw({ keys: [] })
    await measuredWidth(host, 960)
    timings['mountAndMeasureMs'] = performance.now() - start
    if (host.querySelectorAll('[data-part$="-keys"] > rect').length !== 88) throw new Error('Missing keyboard keys')
    await capture('initial')
    const sparse = Array.from({ length: batch }, (_, i) => chord(i, 3))
    const dense = Array.from({ length: batch }, (_, i) => chord(i, 12))
    await replay('sparseMsPerUpdate', sparse)
    await replay('denseMsPerUpdate', dense)
    const resize = performance.now()
    host.style.width = '375px'
    await measuredWidth(host, 375)
    timings['resizeAndMeasureMs'] = performance.now() - resize
    await capture('resized')
    await replay(
      'compactMsPerUpdate',
      sparse.map((props) => ({ ...props, labels: false })),
    )
    draw({ ...dense[1]!, visible: false })
    if (host.firstElementChild?.getAttribute('aria-hidden') !== 'true') throw new Error('Keyboard visibility mismatch')
    await capture('hidden')
    draw({ keys: [] })
    await capture('cleared')
    if (host.querySelector('[data-part="bar"]')) throw new Error('Retained a released keyboard note')
    return { timings, snapshots }
  } finally {
    render(null, host)
    host.remove()
  }
}
