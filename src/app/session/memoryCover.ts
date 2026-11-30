/**
 * Memorize (the notes stay hidden): which stretch of the score is shown. Only the notation the
 * learner has just played shows: notes with an onset in [anchor, cursor). Everything before the
 * anchor and from the current group on is covered by empty staves (`StripSink.setMemoryCover`).
 *
 * The anchor is where the cursor was when the pass last began: it is set to the cursor when the pass
 * starts or restarts, on a seek, on a loop wrap or a reset to Ready, on a hands change and on
 * entering the mode. Playing on (the engine's 'advanced') keeps it, and so do Pause and Resume. The
 * reach is the furthest the cursor got by playing since: a step back in free reading (`seek`) that
 * lands inside [anchor, reach] keeps both, so what was played stays shown, ahead of the cursor too,
 * for the learner to find their place (U175); a bar replayed there is not from memory (`replayed`).
 * A peek (the engine's temporary hint) shows the current group too, up to the next onset. A completed
 * pass shows what was played up to the passage end until the next pass is prepared.
 *
 * Pure and O(1): the session calls `follow` from its frame, never from the MIDI input path.
 */

/** Position tolerance (float whole notes). */
const EPS = 1e-9

/** The shown stretch, in float whole-note performance positions. */
export interface MemoryWindow {
  readonly shownFrom: number
  readonly shownTo: number
}

export interface MemoryWindowInput {
  /** Where the shown stretch begins (`MemoryAnchor.follow`). */
  readonly anchor: number
  /** The furthest point played since the anchor (`MemoryAnchor.reach`); absent: the cursor. */
  readonly reach?: number
  /** The onset of the group the learner plays next; null once the pass is complete. */
  readonly cursor: number | null
  /** The passage end: what a completed pass shows up to. */
  readonly end: number
  /** While a peek shows the current group, the next onset after it (any hand); else null. */
  readonly peekTo: number | null
  /**
   * The passage's first onset and its start: once something is played from an anchor at its first
   * onset, what comes before that onset shows too from the start (rests, a tempo mark), never a note.
   * Before the first note everything stays covered. Absent: nothing before the anchor shows.
   */
  readonly opening?: { readonly first: number; readonly start: number }
}

/** The stretch the score shows (see the module doc). Never shows a note before the anchor. */
export function memoryWindow({ anchor, reach, cursor, end, peekTo, opening }: MemoryWindowInput): MemoryWindow {
  const far = cursor === null ? null : Math.max(cursor, reach ?? cursor)
  const played = far === null || far > anchor + 1e-9
  const first = opening && played && Math.abs(anchor - opening.first) < 1e-9 ? Math.min(anchor, opening.start) : anchor
  if (cursor === null || far === null) return { shownFrom: first, shownTo: Math.max(first, end) }
  const from = Math.min(first, cursor)
  const to = peekTo !== null && peekTo > far ? peekTo : far
  return { shownFrom: from, shownTo: to }
}

/** Two windows show the same stretch (null: no cover). */
export function sameWindow(a: MemoryWindow | null, b: MemoryWindow | null): boolean {
  if (a === null || b === null) return a === b
  return a.shownFrom === b.shownFrom && a.shownTo === b.shownTo
}

/**
 * Keeps the anchor and the reach (see the module doc): `reset` when something moves the cursor that
 * is not playing on (the session's restarts, mode and selection changes, seeks outside free
 * reading), `seek` for a seek in free reading, `advanced` for each group the learner completed,
 * `follow` once per frame with where the cursor is now. A cursor that moved without being played
 * there (a loop wrap, the next pass at the loop start) takes the anchor along, unless a `seek` put
 * it inside the shown stretch.
 */
export class MemoryAnchor {
  #anchor: number | null = null
  #reach = 0
  /** Where the stretch shown ahead of the cursor ended when the learner last stepped back into it. */
  #replayTo = -Infinity
  #last: number | null = null
  #advanced = false
  #seek = false

  /** The next `follow` puts the anchor (and the reach) at the cursor. Wins over a `seek`. */
  reset(): void {
    this.#anchor = null
    this.#seek = false
  }

  /**
   * A seek in free reading: the next `follow` keeps the shown stretch when the cursor lands inside
   * it, else acts as `reset`. A pending `reset` stays one.
   */
  seek(): void {
    if (this.#anchor !== null) this.#seek = true
  }

  /** The learner completed a group: the cursor moves on by playing. O(1), from the input path. */
  advanced(): void {
    this.#advanced = true
  }

  /**
   * `at`: where the cursor is (the current group's onset; the passage end once the pass is
   * complete). Returns the anchor.
   */
  follow(at: number): number {
    const last = this.#last
    const a = this.#anchor
    const played = this.#advanced && last !== null && at > last
    const kept = a !== null && (this.#seek ? at >= a - EPS && at <= this.#reach + EPS : at === last || played)
    if (!kept) {
      this.#anchor = at
      this.#reach = at
      this.#replayTo = -Infinity
    } else {
      if (this.#seek && at < this.#reach - EPS) this.#replayTo = Math.max(this.#replayTo, this.#reach)
      if (at > this.#reach) this.#reach = at
    }
    this.#advanced = false
    this.#seek = false
    this.#last = at
    return this.#anchor!
  }

  /** The furthest point the cursor got by playing since the anchor. */
  get reach(): number {
    return this.#reach
  }

  /**
   * A bar starting at `position` was shown before the learner played it, after a step back: playing
   * it is not from memory. O(1), from the input path.
   */
  replayed(position: number): boolean {
    return position < this.#replayTo - EPS
  }
}
