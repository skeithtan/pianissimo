import { duetLayout } from '../../core/import/duet'
import { msg } from '../../i18n/messages'
/**
 * Score / movement and piano-part choice before building (spec "MusicXML score import": if an
 * import contains several scores or movements, let the user select one; DECISIONS I8: solo piano or duet). Pure. The importer validates the selection
 * again in the worker (`validateSelection`); this mirror only keeps the button honest without
 * pulling the XML reader into the Library bundle.
 */
import type { CandidatePart, ImportCandidate } from '../../core/import/candidates'

export { needsChoice, playableParts } from '../../core/import/choice'

/** A readable reason the selection cannot be built, or null when it can. */
export function selectionProblem(candidate: ImportCandidate, partIds: readonly string[]): string | null {
  const chosen = candidate.parts.filter((p) => partIds.includes(p.id))
  if (chosen.length === 0) return msg('Choose the piano part to practice.')
  if (!duetLayout(chosen)) {
    if (chosen.length === 1 && chosen[0]!.staves > 2)
      return msg('“{0}” has {1} staves. Choose one, two or four staves.', chosen[0]!.name, chosen[0]!.staves)
    if (chosen.length > 2 || (chosen.length === 2 && chosen.some((p) => p.staves !== 1)))
      return msg('Choose one or two staves for a solo, or four staves for a duet.')
  }
  if (chosen.every((p) => p.notes === 0)) return msg('The chosen part has no notes to practice.')
  return null
}

/** Toggle a part in the selection, keeping score order. */
export function togglePart(candidate: ImportCandidate, partIds: readonly string[], id: string): string[] {
  const next = new Set(partIds)
  if (next.has(id)) next.delete(id)
  else next.add(id)
  return candidate.parts.filter((p) => next.has(p.id)).map((p) => p.id)
}

/** "Piano · 2 staves · 412 notes". */
export function describePart(part: CandidatePart): string {
  const bits = [`${part.staves} ${part.staves === 1 ? msg('staff') : msg('staves')}`, msg('{0} notes', part.notes)]
  if (part.instrument && part.instrument !== part.name) bits.unshift(part.instrument)
  return bits.join(' · ')
}

/** Heading for a candidate: movement title, title and subtitle as available. */
export function candidateTitle(candidate: ImportCandidate): string {
  const main =
    candidate.movementTitle && candidate.movementTitle !== candidate.title
      ? `${candidate.title} — ${candidate.movementTitle}`
      : candidate.title
  return candidate.subtitle ? `${main} (${candidate.subtitle})` : main
}
