/**
 * How a whole piece is going, bar by bar (DECISIONS U187): each printed bar's most recent complete
 * passes, whatever hands, speed or repeat they were played with. Pure, from the stored histories.
 */
import type { MeasureOccurrence } from '../model/score'
import { parseMeasureContextKey } from './contextKey'
import type { MeasureContext, PieceHistory, TraversalSample } from './types'

/** A bar is judged by this many of its latest complete passes. */
export const MAP_PASSES = 3

export interface MapBar {
  readonly sourceMeasure: number
  /** The occurrence to practice: the latest pass with a mistake, else the latest pass, else the first. */
  readonly occ: number
  /** Passes looked at (0 to `MAP_PASSES`), and how many of them had a wrong note. */
  readonly passes: number
  readonly mistakes: number
  /** Hands and speed of the pass `occ` comes from; null without a pass. */
  readonly context: MeasureContext | null
}

interface Pass {
  readonly occ: number
  readonly context: MeasureContext
  readonly sample: TraversalSample
}

/** One entry per printed bar, in the order they are first played. */
export function progressMap(
  history: PieceHistory,
  scoreVersionId: string,
  occurrences: readonly MeasureOccurrence[],
): MapBar[] {
  const passes = new Map<number, Pass[]>()
  for (const o of occurrences) if (!passes.has(o.sourceMeasure)) passes.set(o.sourceMeasure, [])
  const contexts = new Map<string, MeasureContext | null>()
  for (const record of Object.values(history.bars)) {
    const key = record.measureContextKey
    let context = contexts.get(key)
    if (context === undefined) contexts.set(key, (context = parseMeasureContextKey(key)))
    const bar = occurrences[record.occ]
    if (!context || context.scoreVersionId !== scoreVersionId || !bar) continue
    for (const sample of record.recent) passes.get(bar.sourceMeasure)!.push({ occ: record.occ, context, sample })
  }
  return [...passes].map(([sourceMeasure, all]) => {
    const latest = all.sort((a, b) => b.sample.at - a.sample.at).slice(0, MAP_PASSES)
    const wrong = latest.filter((p) => p.sample.errorBearing)
    const from = wrong[0] ?? latest[0]
    return {
      sourceMeasure,
      occ: from?.occ ?? occurrences.findIndex((o) => o.sourceMeasure === sourceMeasure),
      passes: latest.length,
      mistakes: wrong.length,
      context: from?.context ?? null,
    }
  })
}
