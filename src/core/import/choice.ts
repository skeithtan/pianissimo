import type { CandidatePart, ImportCandidate } from './candidates'
import type { InspectResult } from './pipeline'

/** Parts with notes, in score order. */
export function playableParts(candidate: ImportCandidate): CandidatePart[] {
  return candidate.parts.filter((p) => p.notes > 0)
}

/**
 * Whether the user must choose: several scores, no suggested selection, or more playable
 * parts than the suggestion uses (a piano part next to other instruments).
 */
export function needsChoice(inspect: InspectResult): boolean {
  if (inspect.candidates.length !== 1) return true
  const only = inspect.candidates[0]!
  if (only.suggestedParts.length === 0) return true
  const playable = playableParts(only).map((p) => p.id)
  return playable.length !== only.suggestedParts.length || playable.some((id) => !only.suggestedParts.includes(id))
}
