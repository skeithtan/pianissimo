/** A suggestion's bars drawn from their own notes: the difficult ones on a ground, the context bars faint. */
import type { Suggestion } from '../../../core/history'
import type { ScoreModel } from '../../../core/model/score'
import { toNumber } from '../../../core/music/rational'
import { notePaths, type DrawnNote } from '../../../ui/noteDrawing'
import styles from './suggestions.module.css'

const HEIGHT = 62

export function PassageDrawing({ suggestion, model }: { suggestion: Suggestion; model: ScoreModel }) {
  const occs = suggestion.bars.map((bar) => model.occurrences[bar.occ]!)
  const first = toNumber(occs[0]!.start)
  const last = occs.at(-1)!
  const total = toNumber(last.start) + toNumber(last.duration) - first
  const width = 460
  const cells = occs.map((o) => ({ at: toNumber(o.start), length: toNumber(o.duration) }))
  const inset = 11 / width
  const notes: DrawnNote[] = model.notes
    .filter((n) => !n.tieContinuation && !n.cue)
    .flatMap((n) => {
      const at = toNumber(n.onset)
      const cell = cells.find((c) => at >= c.at - 1e-6 && at < c.at + c.length - 1e-6)
      if (!cell) return []
      const left = (cell.at - first) / total + inset
      const room = cell.length / total - 2 * inset
      const x = (t: number) => left + room * Math.min(1, (t - cell.at) / cell.length)
      return [{ from: x(at), to: x(at + toNumber(n.soundingDuration)), midi: n.midi, left: n.hand === 'L' }]
    })
  const paths = notePaths(notes, { width, height: HEIGHT, thickness: 8, shortest: 8 })
  return (
    <div class={styles.passage} aria-hidden="true">
      <svg viewBox={`0 0 ${width} ${HEIGHT}`} preserveAspectRatio="none">
        <path class={styles.passageLeft} d={paths.left} />
        <path class={styles.passageRight} d={paths.right} />
      </svg>
      <ol>
        {suggestion.bars.map((bar, i) => (
          <li key={bar.occ} data-role={bar.role} style={{ flexGrow: toNumber(occs[i]!.duration) }}>
            <span>{bar.label}</span>
          </li>
        ))}
      </ol>
    </div>
  )
}
