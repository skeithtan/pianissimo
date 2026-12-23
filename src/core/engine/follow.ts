/**
 * Follow (DECISIONS P12, P43): keeps the place of a player who is not graded and never held up.
 * What they strike, on a MIDI piano or heard by the microphone's listener, goes to one
 * `ScoreTracker`; this wraps it with the piece's `Timeline`, the held keys and the events the
 * session acts on. Like `PracticeEngine`, it never reads clocks, timers or MIDI itself.
 */
import { CC_ALL_NOTES_OFF, type MidiInputEvent } from '../midi/types'
import { type Rational, toNumber } from '../music/rational'
import { KEYS, KEY_LOW, ScoreTracker, type TrackedGroup } from '../tracking/tracker'
import { PhysicalState } from './physical'
import { type Timeline, groupAtOrAfter } from './timeline'

/** Presses this close together are one strike: the tracker is told more about it, not of another. */
export const STRIKE_MS = 50
/** The listener says all it has to say about a strike within this long after it was struck. */
export const HEARD_MS = 150
export const FOLLOW_WRONG_FEEDBACK_MS = 300
/** After the last note: a player silent this long is done; until then they may go back and play on. */
export const END_REST_MS = 4000
/** Groups at most that playing on moves at once: whoever gets to the last one from further away is not done. */
const END_GROUPS = 6
/** What a pressed key, and a key left alone, say about themselves (log-likelihood ratios). */
const PRESSED = 16
const ALONE = -6

export interface FollowerConfig {
  /** Feedback duration per wrong press (default FOLLOW_WRONG_FEEDBACK_MS). */
  readonly wrongFeedbackMs?: number
  /** Group to start at (default 0). */
  readonly startGroup?: number
}

/** A strike as the microphone's listener reports it. */
export interface HeardStrike {
  /** Real time (ms) it was struck. */
  readonly time: number
  /** Per key (0 = A0) the log-likelihood ratio that it was struck; 0 says nothing. */
  readonly odds: ArrayLike<number>
  /** It says more about the latest strike, rather than being another. */
  readonly more: boolean
}

export interface FollowerState {
  readonly version: number
  /** The group being read: struck in part, or next to be struck; null after the last one. */
  readonly groupIndex: number | null
  readonly position: Rational | null
  /** Where the player is: the group struck last, or the one to start at while none was. */
  readonly place: number
  readonly placePosition: Rational | null
  /** Performed notes of the group being read. */
  readonly targetNotes: readonly number[]
  readonly acceptedPitches: readonly number[]
  readonly heldKeys: readonly number[]
  /** Held keys that belong nowhere near the player's place (the keyboard guide marks them while held). */
  readonly heldWrongKeys: readonly number[]
  /** End of the gentle feedback window after a wrong press. */
  readonly wrongFeedbackUntil: number
  readonly paused: boolean
  /** The last group was struck; playing anything of the piece takes it back. */
  readonly finished: boolean
}

export type FollowerEvent =
  /** The player struck group `to`, having struck `from` before (−1: nothing yet). Either way, any distance. */
  | { readonly type: 'moved'; readonly from: number; readonly to: number; readonly time: number }
  | { readonly type: 'wrong'; readonly pitch: number; readonly time: number; readonly feedbackUntil: number }
  | { readonly type: 'key'; readonly note: number; readonly down: boolean; readonly wrong: boolean }
  /** Silent for a while after the last note. */
  | { readonly type: 'ended' }

function trackedGroups(timeline: Timeline): TrackedGroup[] {
  let occ = -1
  return timeline.groups.map((g) => {
    const bar = g.occ !== occ
    occ = g.occ
    return {
      pitches: g.pitches,
      hands: g.notesByPitch.map((notes) => (timeline.model.notes[notes[0] ?? -1]?.hand === 'R' ? 1 : 0)),
      position: toNumber(g.position),
      bar,
      ornament: g.ornamentPitches,
      running: g.ornamentTail,
    }
  })
}

export class PlayFollower {
  #timeline: Timeline
  #tracker: ScoreTracker
  readonly #wrongMs: number
  readonly #physical = new PhysicalState(64)
  readonly #heldWrong = new Set<number>()
  readonly #odds = new Float32Array(KEYS)
  /** Pitches of the group struck last that were pressed for it. */
  readonly #accepted = new Set<number>()
  #start = 0
  #strikeAt = -Infinity
  /** When the latest strike is complete, while the tracker waits for that. */
  #completeAt: number | null = null
  #lastAt: number | null = null
  /** The place was reached by playing there, not by going there from elsewhere. */
  #playedOn = false
  #pausedAt: number | null = null
  #ended = false
  #wrongUntil = 0
  #lastSeq = -Infinity
  #events: FollowerEvent[] = []
  #version = 0
  #snapshot: FollowerState | null = null

  constructor(timeline: Timeline, config: FollowerConfig = {}) {
    this.#timeline = timeline
    this.#tracker = new ScoreTracker(trackedGroups(timeline))
    this.#wrongMs = config.wrongFeedbackMs ?? FOLLOW_WRONG_FEEDBACK_MS
    this.#place(config.startGroup ?? 0)
  }

  get timeline(): Timeline {
    return this.#timeline
  }

  // ── Input ────────────────────────────────────────────────────────────────────────────

  /**
   * One human MIDI event, consumed once by `seq`. Positive Note On is the only attack; Note Off
   * and zero-velocity Note On release keys; CC 123 releases the channel's keys; everything else
   * is ignored. While paused only held keys change.
   */
  input(ev: MidiInputEvent): void {
    if (ev.seq <= this.#lastSeq) return
    this.#lastSeq = ev.seq
    if (ev.kind === 'noteon' && ev.velocity > 0) this.#press(ev.note, ev.channel, ev.time)
    else if (ev.kind === 'cc') {
      if (ev.controller !== CC_ALL_NOTES_OFF) return
      for (const note of this.#physical.releaseChannel(ev.channel)) this.#keyUp(note)
    } else {
      if (!this.#physical.isHeld(ev.note)) return
      this.#physical.keyUp(ev.note)
      this.#keyUp(ev.note)
    }
    this.#touch()
  }

  #keyUp(note: number): void {
    this.#emit({ type: 'key', note, down: false, wrong: this.#heldWrong.has(note) })
    this.#heldWrong.delete(note)
  }

  #press(note: number, channel: number, time: number): void {
    this.#physical.keyDown(note, channel)
    this.#heldWrong.delete(note)
    let wrong = false
    if (this.#pausedAt === null) {
      const more = time - this.#strikeAt <= STRIKE_MS
      if (!more) {
        this.#strikeAt = time
        this.#odds.fill(ALONE)
      }
      const k = note - KEY_LOW
      if (k >= 0 && k < KEYS) this.#odds[k] = PRESSED
      this.#strike(time, this.#odds, more, this.#strikeAt + STRIKE_MS)
      wrong = !this.#belongs(note)
      if (wrong) {
        this.#heldWrong.add(note)
        this.#wrongUntil = Math.max(this.#wrongUntil, time + this.#wrongMs)
        this.#emit({ type: 'wrong', pitch: note, time, feedbackUntil: this.#wrongUntil })
      } else if (this.#timeline.groups[this.#tracker.group]?.pitches.includes(note)) this.#accepted.add(note)
    }
    this.#emit({ type: 'key', note, down: true, wrong })
  }

  /** The microphone's listener heard a strike (ignored while paused). */
  heard(strike: HeardStrike): void {
    if (this.#pausedAt !== null) return
    this.#strike(strike.time, strike.odds, strike.more, strike.time + HEARD_MS)
    this.#touch()
  }

  #strike(time: number, odds: ArrayLike<number>, more: boolean, completeAt: number): void {
    const from = this.#tracker.group
    this.#lastAt = time
    this.#ended = false
    if (this.#tracker.strike(time / 1000, odds, more)) this.#moved(from, time)
    this.#completeAt = this.#tracker.waiting ? completeAt : null
  }

  #moved(from: number, time: number): void {
    const to = this.#tracker.group
    this.#playedOn = to > from && to - from <= END_GROUPS
    this.#accepted.clear()
    this.#emit({ type: 'moved', from, to, time })
  }

  /** The key is a note or ornament of the place, of a neighbor, or sounds through: nobody calls it wrong. */
  #belongs(note: number): boolean {
    const at = Math.max(this.#tracker.group, this.#start - 1)
    for (let g = at - 1; g <= at + 2; g++) {
      const group = this.#timeline.groups[g]
      if (!group) continue
      const { pitches, tiedPitches, ornamentPitches, ornamentTail } = group
      if ([pitches, tiedPitches, ornamentPitches, ornamentTail].some((x) => x.includes(note))) return true
    }
    return false
  }

  // ── Time ─────────────────────────────────────────────────────────────────────────────

  /**
   * Goes to a far place once the strike that asks for it is complete, and reports the end once a
   * player who played up to the last group has been silent long enough.
   */
  tick(now: number): void {
    const deadline = this.nextDeadline()
    if (deadline === null || now < deadline) return
    if (this.#completeAt !== null) {
      this.#completeAt = null
      const from = this.#tracker.group
      if (this.#tracker.complete()) this.#moved(from, now)
    } else {
      this.#ended = true
      this.#emit({ type: 'ended' })
    }
    this.#touch()
  }

  nextDeadline(): number | null {
    if (this.#pausedAt !== null) return null
    if (this.#completeAt !== null) return this.#completeAt
    if (this.#ended || this.#lastAt === null || !this.#playedOn || !this.#finished()) return null
    return this.#lastAt + END_REST_MS
  }

  /** Presses only change held keys until `resume`. */
  pause(now: number): void {
    if (this.#pausedAt !== null) return
    this.#pausedAt = now
    this.#touch()
  }

  resume(now: number): void {
    if (this.#pausedAt === null) return
    // Paused time is no rest after the last note.
    if (this.#lastAt !== null) this.#lastAt = now
    this.#pausedAt = null
    this.#touch()
  }

  /** The player will play `group` next (held keys and pause kept). */
  seek(group: number): void {
    this.#place(group)
    this.#touch()
  }

  /** New timeline: a new speed keeps everything; other hands go on at the first group at or after the place. */
  reconfigure(timeline: Timeline): void {
    const old = this.#timeline
    this.#timeline = timeline
    const same =
      old.groups.length === timeline.groups.length &&
      old.groups.every((g, i) => toNumber(g.position) === toNumber(timeline.groups[i]!.position))
    if (!same) {
      const at = old.groups[this.state.groupIndex ?? -1]
      this.#tracker = new ScoreTracker(trackedGroups(timeline))
      this.#place(at ? groupAtOrAfter(timeline, at.position) : timeline.groups.length)
    }
    this.#touch()
  }

  /** Forget held keys (disconnect: releases sent while absent are lost). */
  resetPhysical(): void {
    this.#physical.reset()
    this.#heldWrong.clear()
    this.#touch()
  }

  drainEvents(): FollowerEvent[] {
    const out = this.#events
    this.#events = []
    return out
  }

  get state(): FollowerState {
    if (this.#snapshot && this.#snapshot.version === this.#version) return this.#snapshot
    const groups = this.#timeline.groups
    const struck = this.#tracker.group
    // A chord pressed in part is still being read.
    const part = this.#accepted.size > 0 && struck >= 0 && !groups[struck]!.pitches.every((p) => this.#accepted.has(p))
    const next = part ? struck : struck + 1
    const g = groups[next] ?? null
    const place =
      groups.length === 0 ? -1 : Math.min(groups.length - 1, this.#lastAt === null ? this.#start : Math.max(0, struck))
    this.#snapshot = {
      version: this.#version,
      groupIndex: g ? next : null,
      position: g?.position ?? null,
      place,
      placePosition: groups[place]?.position ?? null,
      targetNotes: g?.notes ?? [],
      acceptedPitches: part ? [...this.#accepted] : [],
      heldKeys: this.#physical.heldKeys(),
      heldWrongKeys: [...this.#heldWrong].sort((a, b) => a - b),
      wrongFeedbackUntil: this.#wrongUntil,
      paused: this.#pausedAt !== null,
      finished: this.#finished(),
    }
    return this.#snapshot
  }

  // ── Internals ────────────────────────────────────────────────────────────────────────

  #finished(): boolean {
    return this.#tracker.group >= this.#timeline.groups.length - 1
  }

  #place(group: number): void {
    this.#start = Math.min(Math.max(0, group), this.#timeline.groups.length)
    this.#tracker.seek(this.#start)
    this.#accepted.clear()
    this.#strikeAt = -Infinity
    this.#completeAt = null
    this.#lastAt = null
    this.#ended = false
  }

  #touch(): void {
    this.#version++
  }

  #emit(e: FollowerEvent): void {
    this.#events.push(e)
  }
}
