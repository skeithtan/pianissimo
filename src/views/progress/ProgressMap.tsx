/**
 * The whole piece as a map (U187): every printed bar drawn from its notes, tinted by how its last
 * passes went. Choosing a bar says so in words and offers to practice it with its neighbors.
 */
import { useMemo, useRef, useState } from 'preact/hooks'
import { createBarLabeler, withContextBars } from '../../core/history'
import { progressMap, type MapBar } from '../../core/history/progressMap'
import type { PieceHistory } from '../../core/history'
import type { ScoreModel } from '../../core/model/score'
import { toNumber } from '../../core/music/rational'
import { msg } from '../../i18n/messages'
import { Button } from '../../ui/controls'
import { notePaths, type DrawnNote } from '../../ui/noteDrawing'
import type { PracticeTarget } from '../shared/suggestions/pieceSuggestions'
import styles from './progress.module.css'

const WIDTH = 60
const HEIGHT = 26

export interface ProgressMapProps {
  readonly model: ScoreModel
  readonly scoreVersionId: string
  readonly history: PieceHistory
  readonly onPractice: (target: PracticeTarget) => void
}

export function ProgressMap({ model, scoreVersionId, history, onPractice }: ProgressMapProps) {
  const bars = useMemo(
    () => progressMap(history, scoreVersionId, model.occurrences),
    [history, scoreVersionId, model.occurrences],
  )
  const drawings = useMemo(() => barDrawings(model), [model])
  const [chosen, setChosen] = useState<number | null>(null)
  const [focus, setFocus] = useState(0)
  const grid = useRef<HTMLDivElement>(null)
  const number = (bar: MapBar) => model.occurrences[bar.occ]!.number
  const count = (state: BarState) => bars.filter((bar) => stateOf(bar) === state).length
  const bar = chosen === null ? undefined : bars[chosen]

  const onKeyDown = (event: KeyboardEvent) => {
    const to = nextCell(event.key, focus, [...(grid.current?.children ?? [])] as HTMLElement[])
    if (to === null) return
    event.preventDefault()
    setFocus(to)
    ;(grid.current?.children[to] as HTMLElement | undefined)?.focus()
  }

  return (
    <>
      <ul class={styles.legend}>
        {(['shaky', 'clean', 'none'] as const).map((state) => (
          <li key={state} data-state={state}>
            <span class={styles.swatch} data-state={state} />
            {STATE_WORDS[state]()} <strong>{count(state)}</strong>
          </li>
        ))}
      </ul>
      <div ref={grid} class={styles.map} role="group" aria-label={msg('The whole piece')} onKeyDown={onKeyDown}>
        {bars.map((b, i) => {
          const drawing = drawings.get(b.sourceMeasure)
          const state = stateOf(b)
          return (
            <button
              key={b.sourceMeasure}
              type="button"
              class={styles.cell}
              data-state={state}
              data-clean={state === 'clean' ? b.passes : undefined}
              aria-pressed={chosen === i}
              aria-label={`${msg('Bar {0}', number(b))}: ${passWords(b)}`}
              tabIndex={focus === i ? 0 : -1}
              onFocus={() => setFocus(i)}
              onClick={() => setChosen(chosen === i ? null : i)}
            >
              <svg viewBox={`0 0 ${WIDTH} ${HEIGHT}`} preserveAspectRatio="none" aria-hidden="true">
                <path class={styles.cellLeft} d={drawing?.left ?? ''} />
                <path class={styles.cellRight} d={drawing?.right ?? ''} />
              </svg>
              <span aria-hidden="true">{number(b)}</span>
            </button>
          )
        })}
      </div>
      <div class={bar ? `glass-bar ${styles.chosen}` : styles.chosen} role="status" data-bar={bar ? '' : undefined}>
        {bar ? (
          <>
            <p>
              <strong>{msg('Bar {0}', number(bar))}</strong> {passWords(bar)}
            </p>
            <Practice bar={bar} model={model} bars={bars} onPractice={onPractice} />
          </>
        ) : (
          <p class={styles.muted}>
            {bars.some((b) => b.passes > 0)
              ? msg('Choose a bar to see how it went and to practice it.')
              : msg('Each bar takes its color once you have played it through.')}
          </p>
        )}
      </div>
    </>
  )
}

function Practice({
  bar,
  model,
  bars,
  onPractice,
}: {
  bar: MapBar
  model: ScoreModel
  bars: readonly MapBar[]
  onPractice: ProgressMapProps['onPractice']
}) {
  const passage = withContextBars({ fromOcc: bar.occ, toOcc: bar.occ }, model.occurrences.length)
  const { label } = createBarLabeler(model.occurrences)
  // As the bar was last played; a bar without a pass, as any other bar was.
  const context = bar.context ?? bars.find((b) => b.context)?.context
  return (
    <Button
      variant="primary"
      icon="target"
      onClick={() =>
        onPractice({
          passage,
          hands: context?.hands ?? 'both',
          multiplier: context?.multiplier ?? 1,
          context: context?.duet ? { duet: context.duet } : {},
        })
      }
    >
      {passage.fromOcc === passage.toOcc
        ? msg('Work on bar {0}', label(passage.fromOcc))
        : msg('Work on bars {0}–{1}', label(passage.fromOcc), label(passage.toOcc))}
    </Button>
  )
}

type BarState = 'shaky' | 'clean' | 'none'

const stateOf = (bar: MapBar): BarState => (bar.passes === 0 ? 'none' : bar.mistakes > 0 ? 'shaky' : 'clean')

const STATE_WORDS: Readonly<Record<BarState, () => string>> = {
  shaky: () => msg('Mistakes lately'),
  clean: () => msg('Clean lately'),
  none: () => msg('No full pass yet'),
}

/** The bar's last passes in words. */
function passWords(bar: MapBar): string {
  if (bar.passes === 0) return msg('No full pass yet')
  if (bar.passes === 1) return bar.mistakes ? msg('Mistakes in its only pass') : msg('Clean in its only pass')
  return bar.mistakes
    ? msg('Mistakes in {0} of its last {1} passes', bar.mistakes, bar.passes)
    : msg('Clean in its last {0} passes', bar.passes)
}

/** Where an arrow key goes from cell `at`: along the row, or to the nearest cell of the next one. */
function nextCell(key: string, at: number, cells: readonly HTMLElement[]): number | null {
  const last = cells.length - 1
  if (key === 'Home') return 0
  if (key === 'End') return last
  if (key === 'ArrowRight') return Math.min(last, at + 1)
  if (key === 'ArrowLeft') return Math.max(0, at - 1)
  if (key !== 'ArrowDown' && key !== 'ArrowUp') return null
  const top = cells[0]?.offsetTop
  const columns = Math.max(1, cells.filter((c) => c.offsetTop === top).length)
  const to = key === 'ArrowDown' ? at + columns : at - columns
  return to < 0 || to > last ? at : to
}

/** Each printed bar's own notes, from its first occurrence. */
function barDrawings(model: ScoreModel): Map<number, { left: string; right: string }> {
  const first = new Map<number, number>()
  for (const o of model.occurrences) if (!first.has(o.sourceMeasure)) first.set(o.sourceMeasure, o.index)
  const notes = new Map<number, DrawnNote[]>()
  for (const n of model.notes) {
    if (n.tieContinuation || n.cue) continue
    const o = model.occurrences[n.occ]!
    if (first.get(o.sourceMeasure) !== n.occ) continue
    const length = toNumber(o.duration)
    const from = toNumber(n.onsetInMeasure) / length
    const list = notes.get(o.sourceMeasure) ?? []
    list.push({
      from,
      to: Math.min(1, from + toNumber(n.soundingDuration) / length),
      midi: n.midi,
      left: n.hand === 'L',
    })
    notes.set(o.sourceMeasure, list)
  }
  const options = { width: WIDTH, height: HEIGHT, thickness: 4.5, shortest: 4.5 }
  return new Map([...notes].map(([bar, list]) => [bar, notePaths(list, options)]))
}
