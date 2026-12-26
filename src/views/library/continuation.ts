import { msg } from '../../i18n/messages'
import type { ScoreModel } from '../../core/model/score'
import { beatText, describePassage, normalizePassage, positionText } from '../../core/model/passage'
import { cmp, isZero, ZERO, type Rational } from '../../core/music/rational'
import { learnerHands, recordedMode } from '../../app/session/openingMode'
import type { PieceRecord } from '../../core/storage/records'
import { formatSpeedPercent } from '../../ui/speed'
import { modeLabel } from '../shared/modes'
import { formatLastSpeed, formatRelativeTime } from './format'

/**
 * Something to go on with: a loop, or a place past the start. Opening a piece saves a place at the very
 * start, and an import has a last-opened time: neither is practice.
 */
export function hasPracticeContext(piece: PieceRecord): boolean {
  return piece.repeatOpen === true || (piece.resume !== null && !isZero(piece.resume.position))
}

/**
 * The Continue card's piece (U226): the one played last, also when it was finished (which clears its
 * place). While none has a `practicedAt` (older records), the first in the last-opened order with
 * something to go on with.
 */
export function continuingPiece(pieces: readonly PieceRecord[]): PieceRecord | undefined {
  let last: PieceRecord | undefined
  for (const piece of pieces) if ((piece.practicedAt ?? 0) > (last?.practicedAt ?? 0)) last = piece
  return last ?? pieces.find(hasPracticeContext)
}

/**
 * Never opened since it was added: an import (and a copy) stores `lastOpenedAt === createdAt`,
 * the initial pieces store `lastOpenedAt <= createdAt`, and every open (in any mode, a
 * suggestion, Open existing piece, Add score) stores a later time.
 */
export function neverOpened(piece: Pick<PieceRecord, 'createdAt' | 'lastOpenedAt'>): boolean {
  return piece.lastOpenedAt <= piece.createdAt
}

/** Under "In progress" in the Library rather than "Not started" (U188): opened, or with a place kept in it. */
export function started(piece: PieceRecord): boolean {
  return !neverOpened(piece) || hasPracticeContext(piece)
}

/**
 * An ordinary row's status line, from the piece record alone. "Opened", never "practiced":
 * listening updates `lastOpenedAt` too (DECISIONS L9). None for a piece never opened (U188).
 */
export function openedStatus(piece: Pick<PieceRecord, 'createdAt' | 'lastOpenedAt'>, now: number): string | null {
  return neverOpened(piece) ? null : msg('Opened {0}', formatRelativeTime(piece.lastOpenedAt, now))
}

const HANDS = { both: 'both hands', right: 'right hand', left: 'left hand' } as const
const lowerFirst = (text: string): string => text.charAt(0).toLowerCase() + text.slice(1)

/** "Bar 9" on beat 1, else "Bar 9, beat 3" (`positionText` always names the beat). */
function resumeText(score: ScoreModel, position: Rational): string {
  const text = positionText(score, position)
  const beat = beatText(score, position)
  const suffix = msg(', beat {0}', beat)
  return beat === '1' && text.endsWith(suffix) ? text.slice(0, -suffix.length) : text
}

/**
 * The Continue practice card's one context line: the mode unless it is Wait, where it resumes, the
 * hands, and the speed unless it is 100% ("From bar 9 · right hand · 80% speed", "Keep time ·
 * Repeat bars 5–8 · both hands").
 * Printed bar numbers and repeat passes come from the package, never from occurrence indexes.
 */
export function continuationContext(piece: PieceRecord, score: ScoreModel | null): string {
  const hands = learnerHands(piece.lastHands)
  let position: string
  if (piece.repeatOpen) {
    position = piece.lastPassage
      ? score
        ? msg(
            'Repeat {0}',
            lowerFirst(
              describePassage(
                piece.duet ? { ...score, duet: piece.duet } : score,
                normalizePassage(score, piece.lastPassage),
                hands,
              ),
            ),
          )
        : msg('Repeat saved passage')
      : msg('Repeat whole piece')
  } else {
    const resume = piece.resume?.position
    position =
      !resume || isZero(resume)
        ? msg('From the start')
        : score && score.occurrences.length > 0 && cmp(resume, ZERO) > 0 && cmp(resume, score.totalDuration) < 0
          ? msg('From {0}', lowerFirst(resumeText(score, resume)))
          : msg('Saved position')
  }
  const mode = recordedMode(piece)
  const parts = [
    ...(mode && mode !== 'wait' ? [modeLabel(mode)] : []),
    position,
    ...(piece.duet ? [msg('Piano {0}', piece.duet.piano)] : []),
    msg(HANDS[hands]),
  ]
  if (formatSpeedPercent(piece.lastMultiplier) !== formatSpeedPercent(1))
    parts.push(formatLastSpeed(piece.lastMultiplier))
  return parts.join(' · ')
}
