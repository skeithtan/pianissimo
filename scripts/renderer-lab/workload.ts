import '../../tests/harness/main'
import { activate, lastLayoutMs } from './layers'
import { compareCorrectionIndex } from './correction-index'
import { measureEdits } from './edits'
import { measureKeyboard } from './keyboard-workload'
import type { CorrectionMark } from '../../src/render/shared/corrections'

const frame = () => new Promise<number>(requestAnimationFrame)
function duration(work: () => void) {
  const start = performance.now()
  work()
  return performance.now() - start
}

async function scoreWork() {
  const h = window.harness
  const layout = h.layout()!
  const size = layout.mode === 'page' ? { width: 690, height: 750 } : { width: 1150, height: 500 }
  const texts = h.labelTexts()
  const all = new Map(Array.from(texts.keys(), (id) => [id, 1]))
  const none = new Map<number, number>()
  const host = document.querySelector<HTMLElement>('#strip-host')!
  const read = () => host.querySelector('.pn-seg')?.getBoundingClientRect()
  const mountMs = duration(() => {
    h.mount(size, { mountBudget: 1 })
    read()
  })
  const view = h.strip()!
  const commit = () => {
    view.flushNow()
    read()
  }
  view.setLabels(texts)
  const firstOnMs = duration(() => {
    view.setLabelOpacity(all)
    commit()
  })
  const count = view.stats().labelNodes
  if (count < 10) throw new Error('All labels did not appear')
  const offMs = duration(() => {
    view.setLabelOpacity(none)
    commit()
  })
  if (view.stats().labelNodes) throw new Error('Off left labels in the score')

  // Change target, played keys and cursor at real frame boundaries; measure one extra
  // frame so the final action's style, layout and drawing are represented in the gaps.
  const timings: number[] = []
  const gaps: number[] = []
  const onsets = h.onsets()
  const groups = new Map<number, number[]>()
  for (const note of h.input()!.notes) {
    const p = layout.occurrences[note.occ]!.start + note.onsetInMeasure.n / note.onsetInMeasure.d
    const group = groups.get(p) ?? []
    group.push(note.index)
    groups.set(p, group)
  }
  let previous = await frame()
  for (let k = 0; k < 48; k++) {
    // Update every third frame, between score positions advance the playback cursor.
    const idx = Math.floor(k / 3)
    const p = onsets[idx]!
    const next = onsets[idx + 1]!
    timings.push(
      duration(() => {
        if (k % 3 === 0) {
          view.setTargets(groups.get(p)!)
          view.setAccepted(groups.get(onsets[Math.max(0, idx - 1)]!)!)
        }
        view.setCursor(p + ((next - p) * (k % 3)) / 3, { smooth: false })
        view.flushFrame()
      }),
    )
    const now = await frame()
    gaps.push(now - previous)
    previous = now
  }

  view.setLabelOpacity(all)
  commit()
  const seeks: number[] = []
  let maxCached = 0
  let maxMounted = 0
  for (const fraction of [0.1, 0.5, 0.95, 0.5, 0.15, 0]) {
    const pos = layout.occurrences[Math.floor(fraction * layout.occurrences.length)]!.start
    seeks.push(
      duration(() => {
        view.setCursor(pos, { smooth: false })
        commit()
      }),
    )
    const stats = view.stats()
    maxCached = Math.max(maxCached, stats.cachedSegments)
    maxMounted = Math.max(maxMounted, stats.mountedSegments)
  }
  if (maxCached > (layout.mode === 'page' ? 4 : 12) || maxMounted >= layout.segments.length)
    throw new Error('Unbounded traversal')
  // Mistakes cluster in the first 12 bars, with a different mark on 96 notes.
  const kinds = ['wrong', 'missed', 'early', 'late'] as const
  const words = ['Wrong note', 'Missed', 'Too early', 'Too late']
  const marks: CorrectionMark[] = layout.notes
    .filter((n) => n !== null && n.occ < 12)
    .slice(0, 96)
    .map((n, i) => ({ notes: [n!.index], kind: kinds[i % 4]!, text: words[i % 4]! }))
  await frame()
  const before = await frame()
  const drawMs = duration(() => {
    view.setCorrections(marks)
    commit()
  })
  const geometryMs = lastLayoutMs
  const after = await frame()
  const rings = host.querySelectorAll('.pn-corr-ring').length
  if (rings !== marks.length) throw new Error('Missing correction rings: ' + rings)
  const leaveMs = duration(() => {
    view.setCorrections([])
    commit()
  })
  await new Promise((resolve) => setTimeout(resolve, 300))
  if (host.querySelector('.pn-corr')) throw new Error('Correction did not finish leaving')
  const teardownMs = duration(() => view.destroy())
  if (host.children.length) throw new Error('Score remained attached after teardown')
  return {
    mountMs,
    firstOnMs,
    offMs,
    labels: count,
    work: timings,
    gaps,
    seeks,
    maxCached,
    maxMounted,
    drawMs,
    geometryMs,
    reviewFrameMs: after - before,
    marks: marks.length,
    rings,
    leaveMs,
    teardownMs,
  }
}

export const lab = { activate, scoreWork, measureEdits, measureKeyboard, compareCorrectionIndex }
declare global {
  interface Window {
    lab: typeof lab
  }
}
window.lab = lab
