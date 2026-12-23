/**
 * The practice engine: a pure, synchronous state machine following the learner's onset
 * groups (spec: "Score following", "Mistake feedback and hints", "Repeating passages",
 * "Results and timing", transport rules of "Listening and hand practice").
 *
 * Inputs: human MIDI events (`input`, already filtered of app echoes), explicit `now`
 * timestamps (performance.now() timebase, the same as MIDI event times) and session calls.
 * Outputs: a readonly snapshot (`state`) and a drained event queue (`drainEvents`).
 * The engine never reads clocks or timers; per-event work is O(size of one group).
 */
import { CC_ALL_NOTES_OFF, CC_SOSTENUTO, CC_SUSTAIN, type MidiInputEvent } from '../midi/types'
import { samePassage } from '../model/passage'
import { MATCHING_RULES_VERSION, type Hand } from '../model/score'
import {
  USER_ABANDON_REASONS,
  type Completion,
  type InterruptReason,
  type LabelSettingsSnapshot,
  type RhythmParams,
} from '../model/practice'
import { DEFAULT_SETTINGS } from '../model/settings'
import { AttemptLog, buildAbandonEvent, buildAttemptRecord, comparisonContextOf } from './attempt'
import { ActiveClock, HintState, type HintSource } from './hints'
import { PhysicalState } from './physical'
import { type OnsetGroup, type Timeline, groupAtOrAfter } from './timeline'
import type {
  EngineConfig,
  EngineEvent,
  EngineHintSettings,
  EngineReconfigure,
  EngineRestart,
  EngineSettingsPatch,
  EngineState,
  HintPedalDetector,
  Phase,
  PracticeMode,
  ReadyBlocker,
  TransportEta,
  TransportKind,
  WrongReason,
} from './types'

export const DEFAULT_WRONG_FEEDBACK_MS = 300
export const DEFAULT_PEDAL_DOWN_THRESHOLD = 64
/**
 * Early-press grace (user decision): a press up to this many real milliseconds before its
 * moment is not judged too early. Not scaled by the tempo multiplier. Part of the matching
 * rules (`MATCHING_RULES_VERSION`).
 */
export const EARLY_PRESS_GRACE_MS = 120
/**
 * Chord slips (DECISIONS P24): a wrong key within this many real milliseconds after a group's
 * completion, before anything was played in the next group, was pressed with that group and is
 * its wrong attack. Shorter than the gap between notes of a fast run (16ths at ♩ = 200 are 75 ms
 * apart), longer than the usual gap between the keys of one chord. Not tempo-scaled.
 */
export const CHORD_SLIP_MS = 60
/**
 * One strike with a wrong key in it (DECISIONS P33): its right keys come at most this many real
 * milliseconds apart (hands not quite together, a roll). Correcting a key takes longer.
 */
export const STRIKE_GAP_MS = 150
/** The same for a chord marked as a roll, played key after key in either direction. */
export const ROLL_STRIKE_GAP_MS = 300
const LABELS_OFF: LabelSettingsSnapshot = { mode: 'off', rulesJson: '{}' }

/** Matching-rules id for a grace window (the default grace keeps `MATCHING_RULES_VERSION`). */
export function matchingRulesFor(graceMs: number): string {
  return graceMs === EARLY_PRESS_GRACE_MS ? MATCHING_RULES_VERSION : `match-v2-early-grace-${graceMs}ms`
}

/**
 * Rhythm mode (strict transport) default on-time tolerance: a group completed within this many
 * real milliseconds of its scheduled time is on time. Not scaled by the tempo multiplier.
 */
export const DEFAULT_RHYTHM_TOLERANCE_MS = 150

/** Matching-rules id of strict-transport attempts (a different tolerance is a different context). */
export function rhythmMatchingRulesFor(toleranceMs: number): string {
  return `strict-v1-tol-${toleranceMs}ms`
}

function checkRhythm(r: RhythmParams | null | undefined): RhythmParams {
  if (!r) throw new RangeError("Strict transport needs rhythm parameters ('rhythm.toleranceMs')")
  if (!Number.isFinite(r.toleranceMs) || r.toleranceMs < 0) {
    throw new RangeError(`Invalid rhythm tolerance: ${r.toleranceMs}`)
  }
  const delayMs = r.delayMs ?? 0
  if (!Number.isFinite(delayMs)) throw new RangeError(`Invalid rhythm delay: ${delayMs}`)
  return {
    toleranceMs: r.toleranceMs,
    ...(delayMs !== 0 ? { delayMs } : {}),
    ...(r.scorePlayback ? { scorePlayback: true } : {}),
  }
}

function checkStrictMode(mode: PracticeMode): void {
  if (mode !== 'scored') throw new RangeError('Strict transport (rhythm mode) is scored only')
}

/** Whole ms without a negative zero. */
function wholeMs(x: number): number {
  const r = Math.round(x)
  return r === 0 ? 0 : r
}

/** Default to accompaniment whenever another hand or piano plays. */
export function defaultTransport(timeline: Timeline): TransportKind {
  return timeline.hands === 'both' && !timeline.model.duet?.partner ? 'free' : 'accompaniment'
}

function completionFor(reason: InterruptReason): Completion {
  return USER_ABANDON_REASONS.includes(reason) ? 'abandoned' : 'interrupted'
}

function sameStructure(a: Timeline, b: Timeline): boolean {
  return a.model === b.model && a.hands === b.hands && samePassage(a.range, b.range)
}

function assertScored(timeline: Timeline): void {
  if (!timeline.scoredAllowed) {
    throw new RangeError(`Scored practice is unavailable: ${timeline.blockers.map((b) => b.message).join(' ')}`)
  }
}

/** A fresh press of a next-group pitch, awaiting judgment for at most the grace window. */
interface PendingPress {
  readonly pitch: number
  readonly time: number
  /** Group current when pressed ("ahead" errors are attributed here). */
  readonly from: number
  /** The group whose pitch it is: the next one, or in strict a later one within the tolerance. */
  readonly target: number
  deadline: number
  /**
   * An ornament's pitch (M6): 'tail' may instead belong to an ornament still sounding, 'next' only to the
   * ornament of `target`. Neither progresses anything unless `target` requires it.
   */
  readonly ornament?: 'tail' | 'next'
  /** A pitch tied into `target` (not required anywhere): a tie-end press if `target` comes in time. */
  readonly tieEnd?: boolean
}

type PendingOutcome = 'keep' | 'done'

/** Strict: how many groups past gi + 1 a press may look for its group (keeps input O(small)). */
const STRICT_LOOK_AHEAD_GROUPS = 16
/** Maximum undecided wrong presses tracked per group for extra-pitch timing. */
const MAX_UNDECIDED_WRONG = 8
/** Maximum recent right-key strike times retained per group for extra-pitch timing. */
const MAX_RIGHT_STRIKES = 16
/** Longest gap between two strokes of one running ornament. */
const ORNAMENT_STROKE_GAP_MS = 400
/** The same, for a stroke that could also be the next written note. */
const CLOSE_STROKE_GAP_MS = 220

export class PracticeEngine {
  #timeline: Timeline
  #mode: PracticeMode
  #transport: TransportKind
  /** Strict transport parameters (kept across transports once set). */
  #rhythm: RhythmParams | null
  /** Stays true once Playback was enabled during the running pass. */
  #passPlayback = false
  /** Gated passes are played from memory (Memorize): their records say so (`EngineConfig.memory`). */
  #memory: boolean
  readonly #pieceId: string
  #hintSettings: EngineHintSettings
  #labelSettings: LabelSettingsSnapshot
  #hintPedal: HintPedalDetector | null
  #hintPedalAction: 'names' | 'keys'
  #wrongFeedbackMs: number
  #passTimeTolerance: number | null
  #transportEta: TransportEta | null
  readonly #graceMs: number
  /** How long a completed final group stays open for chord slips (P24, `#holdsFinal`); 0 = none. */
  readonly #finalSlipMs: number
  readonly #timeOrigin: number
  readonly #newId: (n: number, createdAt: number) => string

  readonly #physical: PhysicalState
  readonly #clock = new ActiveClock()
  readonly #hints = new HintState()

  #phase: Phase = 'interrupted'
  #prepared = false
  #log: AttemptLog
  #attempts = 0
  #interruptReason: InterruptReason | null = null
  /** The transport ran into this attempt's first gate (lead-in): its first group can be late. */
  #runningStart = false
  /** Group current when the attempt clock started (its press started the clock). */
  #clockGroup: number | null = null

  #group: number | null = null
  /** Accepted pitches of the current group and the latest attack of each. */
  readonly #accepted = new Map<number, number>()
  /** Wrong pitches at the current group (P33). */
  readonly #groupMistakes = new Set<number>()
  /** When the current strike, which has a wrong key in it, ends (P33); Infinity without one. */
  #strikeUntil = Infinity
  /** The current group's latest strike, right and wrong keys alike: its first and last press. */
  #strikeStart = -Infinity
  #strikeLast = -Infinity
  /**
   * Keys the player may still be striking again: a group that had a wrong key completed, but these were
   * accepted in an earlier strike. One press of each until then is a replay, not the next group's (P33).
   */
  readonly #restrikes = new Set<number>()
  #restrikesUntil = -Infinity
  #inputComplete = false
  #previousWrongKeys: ReadonlyMap<number, ReadonlySet<number>> | null = null
  #guard: ReadonlyMap<number, ReadonlySet<number>> | null = null
  /** Fully played at a previously mistaken onset, with time for an extra key in the same stroke. */
  #confirmation: { readonly attack: number; readonly openedAt: number; readonly until: number } | null = null
  /** Accompaniment: delay added by the previous group's confirmation hold, credited to the next group's grace. */
  #holdCredit: { readonly group: number; readonly ms: number } | null = null
  /** A repeated extra invalidated this stroke. Discard attacks from the remainder of the stroke. */
  #retryAfter = -Infinity
  /** Press time of the wrong key that triggered/reset retry while awaiting a nearby right strike. */
  #retryTriggerAt: number | null = null
  /** True when the retry was triggered by a lone wrong key and the first clean stroke must be taken back. */
  #needsTakeBack = false
  /** True from when the first clean stroke is taken back until the group completes (or a wrong key resets). */
  #onceMore = false
  #transportGate = -1
  /** Time the latest gate (`#transportGate`) was reached. */
  #gateAt = -Infinity
  /**
   * Arrival time per gate reached in this attempt/traversal (for per-group lateness); the current
   * group's moves with a pause of ordinary reading.
   */
  readonly #arrivedAt = new Map<number, number>()
  /** When ordinary reading last paused. */
  #pausedAt = 0
  /** Time of the latest group input completion (keeps completion times monotonic). */
  #lastCompleteAt = -Infinity
  /** The group whose input completed last in this attempt/traversal (chord slips, P24); null after a new log. */
  #lastCompletedGroup: number | null = null
  /** The completed final group is held open until then for chord slips (`finalSlipMs`). */
  #finishAt: number | null = null
  /** The time the held final group would have ended the attempt (its advance time). */
  #finishFrom = 0
  /** Earliest and latest accepted attack of the current group (chord spread). */
  #firstAcceptAt = Infinity
  #lastAcceptAt = -Infinity
  /** Earliest and latest accepted attack per hand of the current group (for `lateHand`). */
  #leftFirst = Infinity
  #leftLast = -Infinity
  #rightFirst = Infinity
  #rightLast = -Infinity
  /** True when a required pitch of the current group is shared by notes of both hands. */
  #sharedHandPitch = false
  /** Recent right-key strike times of the current group (extra-pitch timing, capped). */
  #rightStrikes: number[] = []
  /** Non-early wrong presses of the current group awaiting a nearby right strike (capped at 8). */
  #undecidedWrong: { readonly pitch: number; readonly time: number }[] = []
  #pending: PendingPress[] = []
  /** Strict: close time per gate reached (arrival + delay + tolerance; a skipped gate closes at the arrival that skipped it). */
  readonly #closeAt = new Map<number, number>()
  /** Strict: the group that most recently closed as missed (late-slip detection, O(1)). */
  #lastClosed: { readonly group: number; readonly pitches: readonly number[]; readonly at: number } | null = null
  /** Strict: offset of the most recently completed group. */
  #lastOffsetMs: number | null = null
  #groupWrong = 0
  /** Wrong attacks counting toward the automatic hint threshold (re-armed on show and expiry). */
  #sinceArm = 0
  #groupHasError = false
  #lastWrongReason: WrongReason | null = null
  #ottava: readonly number[] = []
  readonly #heldWrong = new Set<number>()
  #wrongUntil = 0
  #keyboard = false

  #lastSeq = -Infinity
  #lastNow: number
  /** The ornament being played: its pitches and its last stroke (M6). */
  #ornament: { pitches: readonly number[]; at: number } | null = null
  #events: EngineEvent[] = []
  #version = 0
  #snapshot: EngineState | null = null

  constructor(timeline: Timeline, config: EngineConfig, now: number) {
    if (config.mode === 'scored') assertScored(timeline)
    this.#timeline = timeline
    this.#mode = config.mode
    this.#transport = config.transport ?? defaultTransport(timeline)
    this.#rhythm = config.rhythm ? checkRhythm(config.rhythm) : null
    if (this.#transport === 'strict') {
      checkStrictMode(config.mode)
      this.#rhythm = checkRhythm(config.rhythm)
    }
    this.#pieceId = config.pieceId
    this.#memory = config.memory === true
    this.#hintSettings = config.hints ?? DEFAULT_SETTINGS.hints
    this.#labelSettings = config.labelSettings ?? LABELS_OFF
    this.#hintPedal = config.hintPedal ?? null
    this.#hintPedalAction = config.hintPedalAction ?? 'names'
    this.#wrongFeedbackMs = config.wrongFeedbackMs ?? DEFAULT_WRONG_FEEDBACK_MS
    this.#passTimeTolerance = config.passTimeTolerance ?? null
    this.#transportEta = config.transportEta ?? null
    this.#graceMs = config.earlyGraceMs ?? EARLY_PRESS_GRACE_MS
    this.#finalSlipMs = Math.max(0, config.finalSlipMs ?? 0)
    this.#timeOrigin = config.timeOrigin ?? 0
    const pieceId = config.pieceId
    this.#newId = config.newId ?? ((n, createdAt) => `${pieceId}-${createdAt}-${n}`)
    this.#physical = new PhysicalState(config.pedalDownThreshold ?? DEFAULT_PEDAL_DOWN_THRESHOLD)
    this.#lastNow = now
    this.#log = new AttemptLog('', 0)
    if (this.#mode === 'scored') {
      this.#begin(now, 0, 'preparing')
      if (config.prepared) this.markPrepared(now)
    } else {
      this.#begin(now, config.startGroup ?? 0, config.startPaused ? 'paused' : 'running')
    }
  }

  get timeline(): Timeline {
    return this.#timeline
  }

  get mode(): PracticeMode {
    return this.#mode
  }

  get transport(): TransportKind {
    return this.#transport
  }

  /** Matching-rules id recorded in comparison contexts. */
  get matchingRules(): string {
    if (this.#strict) return rhythmMatchingRulesFor(this.#rhythm!.toleranceMs)
    return matchingRulesFor(this.#graceMs)
  }

  get #strict(): boolean {
    return this.#transport === 'strict'
  }

  /** Strict: the rhythm tolerance; otherwise the early-press grace (pending-press window). */
  get #windowMs(): number {
    return this.#strict ? this.#rhythm!.toleranceMs : this.#graceMs
  }

  /** Strict: how much later than the transport plays a beat the learner's press for it arrives (P45). */
  get #delayMs(): number {
    return (this.#strict && this.#rhythm!.delayMs) || 0
  }

  /** Milliseconds from `time` until group `gi` is due, before its gate is reached; null when unknown. */
  #dueIn(gi: number, time: number): number | null {
    const eta = this.#transportEta?.(gi, time) ?? null
    return eta === null ? null : eta + this.#delayMs
  }

  // ── Input ────────────────────────────────────────────────────────────────────────────

  /**
   * Process one human MIDI event, in order, exactly once (events with a `seq` at or below the
   * last processed one are ignored). Note On with positive velocity is the only attack; Note
   * Off and zero-velocity Note On are releases; controllers never attack. Pending next-group
   * presses whose grace window ended before this event are judged first.
   */
  input(ev: MidiInputEvent): void {
    if (ev.seq <= this.#lastSeq) return
    this.#lastSeq = ev.seq
    this.#now(ev.time)
    if (this.#finishAt !== null && ev.time > this.#finishAt) this.#finishHeld()
    this.#confirmPlayedGroup(ev.time, false)
    if (this.#strict) this.#runDue(ev.time, false)
    else this.#expirePending(ev.time)
    this.#endFailedStrike(ev.time, false)
    if (ev.kind === 'noteon' && ev.velocity > 0) this.#press(ev.note, ev.channel, ev.time)
    else if (ev.kind === 'cc') this.#controller(ev)
    else this.#release(ev.note, ev.time)
    // Strict: a group made current by this press may already be past its close (a skipped gate).
    if (this.#strict) this.#runDue(ev.time, false)
    this.#touch()
  }

  #press(note: number, channel: number, time: number): void {
    this.#physical.keyDown(note, channel)
    let wrong = false
    // Strict: the clock starts at the end of the count-in (`startRunning`), never with a press.
    if (this.#phase === 'ready' && !this.#strict) {
      this.#startClock(time)
      this.#setPhase('running', time)
    }
    if (this.#phase === 'running' && this.#group !== null) {
      if (!this.#log.started) this.#startClock(time)
      wrong = this.#attack(note, time)
    }
    this.#emit({ type: 'key', note, down: true, wrong })
  }

  #startClock(time: number): void {
    this.#log.clockStart = time
    this.#clockGroup = this.#group
    this.#emit({ type: 'clock-started', time })
  }

  #release(note: number, time: number): void {
    if (this.#physical.keyUp(note)) this.#emit({ type: 'key', note, down: false, wrong: this.#heldWrong.has(note) })
    this.#heldWrong.delete(note)
    this.#checkReady(time)
  }

  #controller(ev: Extract<MidiInputEvent, { kind: 'cc' }>): void {
    if (this.#hintPedal?.matches(ev)) {
      if (this.#hintPedal.feed(ev)) {
        if (this.#hintPedalAction === 'keys') this.setKeyboardVisible(true, ev.time)
        else this.requestHint(ev.time)
      }
      return
    }
    if (ev.controller === CC_ALL_NOTES_OFF) {
      for (const note of this.#physical.releaseChannel(ev.channel)) {
        this.#emit({ type: 'key', note, down: false, wrong: this.#heldWrong.has(note) })
        this.#heldWrong.delete(note)
      }
      this.#checkReady(ev.time)
      return
    }
    const sustainBefore = this.#physical.sustainDown
    const sostenutoBefore = this.#physical.sostenutoDown
    if (!this.#physical.pedal(ev.controller, ev.value)) return
    if (sustainBefore !== this.#physical.sustainDown) {
      this.#emit({ type: 'pedal', controller: CC_SUSTAIN, down: this.#physical.sustainDown })
    }
    if (sostenutoBefore !== this.#physical.sostenutoDown) {
      this.#emit({ type: 'pedal', controller: CC_SOSTENUTO, down: this.#physical.sostenutoDown })
    }
    this.#checkReady(ev.time)
  }

  /**
   * Judge one fresh attack against the current group i. Returns true when it was wrong now.
   * - Pitch of i already accepted → replay (no progress, no error, never prefills i+1).
   * - Pitch of i → accepted, unless (accompaniment) its gate is more than the grace away → 'early'.
   * - Pitch of i+1 only → pending for the grace window (applied to i+1 if i advances in time).
   * - Strict: pitch of a later group within the tolerance of its scheduled time → pending for the
   *   nearest such group.
   * - Pitch tied into i → tie-end press (E16); tied into i+1 → pending, a tie-end press of i+1
   *   if i advances in time, else 'pitch'.
   * - Strict: a pitch of the group that just closed as missed, before the music reaches the
   *   current group or within the tolerance of its close → 'late' (gentle, not a wrong attack).
   *   Strict windows use the tolerance instead of the grace.
   * - Otherwise → 'pitch'.
   */
  #attack(pitch: number, time: number): boolean {
    const gi = this.#group!
    const groups = this.#timeline.groups
    const g = groups[gi]!
    const k = g.pitches.indexOf(pitch)
    if (this.#lastCompletedGroup === gi - 1 && time <= this.#restrikesUntil && this.#restrikes.delete(pitch)) {
      this.#restrikesUntil = time + this.#strikeGap(groups[gi - 1]!)
      this.#emit({ type: 'replay', group: gi - 1, pitch, time })
      return false
    }
    if (k >= 0) {
      if (this.#accepted.has(pitch)) {
        this.#accepted.set(pitch, time)
        this.#inStrike(g, time)
        this.#recordRightStrike(gi, time)
        this.#emit({ type: 'replay', group: gi, pitch, time })
        return false
      }
      if (g.ornamentTail.includes(pitch)) {
        if (this.#isStillOrnament(gi, time)) return this.#ornamentStroke(gi, g.ornamentTail, pitch, time)
        this.#ornament = { pitches: g.ornamentTail, at: time }
      }
      if (this.#tooEarly(gi, time)) {
        this.#recordRightStrike(gi, time)
        this.#wrong(gi, g, pitch, time, 'early')
        return true
      }
      this.#accept(gi, g, k, time)
      return false
    }
    const closed = this.#lastClosed
    if (
      closed !== null &&
      closed.pitches.includes(pitch) &&
      ((closed.group === gi - 1 && this.#transportGate < gi) || time - closed.at <= this.#windowMs)
    ) {
      const scheduledAt = this.#arrivedAt.get(closed.group)
      this.#log.lateSlip(
        closed.group,
        pitch,
        scheduledAt !== undefined ? Math.max(0, wholeMs(time - scheduledAt)) : undefined,
      )
      this.#emit({ type: 'wrong', group: closed.group, pitch, time, feedbackUntil: this.#wrongUntil, reason: 'late' })
      return false
    }
    const next = groups[gi + 1]
    const canBuffer = time >= this.#retryAfter
    if (g.ornamentPitches.includes(pitch))
      return this.#ornamentStroke(gi, [...g.pitches, ...g.ornamentPitches], pitch, time)
    const tail = g.ornamentTail.includes(pitch) ? g.ornamentTail : this.#runningOrnament(pitch, time)
    if (tail) {
      // The next group may want the same pitch: it takes this press if it becomes current in time.
      if (!canBuffer || !next?.pitches.includes(pitch)) return this.#ornamentStroke(gi, tail, pitch, time)
      this.#pending.push({ pitch, time, from: gi, target: gi + 1, deadline: time + this.#windowMs, ornament: 'tail' })
      return false
    }
    if (canBuffer && next?.pitches.includes(pitch)) {
      this.#pending.push({ pitch, time, from: gi, target: gi + 1, deadline: time + this.#windowMs })
      return false
    }
    if (next?.ornamentPitches.includes(pitch)) {
      if (this.#inputComplete || !canBuffer) return this.#ornamentStroke(gi, next.ornamentPitches, pitch, time)
      this.#pending.push({ pitch, time, from: gi, target: gi + 1, deadline: time + this.#windowMs, ornament: 'next' })
      return false
    }
    const later = this.#strict ? this.#laterGroupWithin(gi, pitch, time) : null
    if (later !== null) {
      this.#pending.push({ pitch, time, from: gi, target: later, deadline: time + this.#windowMs })
      return false
    }
    if (g.tiedPitches.includes(pitch)) {
      this.#tieEnd(gi, pitch, time)
      return false
    }
    if (!canBuffer && (next?.pitches.includes(pitch) || next?.tiedPitches.includes(pitch))) return false
    if (canBuffer && next?.tiedPitches.includes(pitch)) {
      this.#pending.push({ pitch, time, from: gi, target: gi + 1, deadline: time + this.#windowMs, tieEnd: true })
      return false
    }
    if (this.#isChordSlip(gi, time)) {
      this.#chordSlip(gi - 1, pitch, time)
      return true
    }
    this.#wrong(gi, g, pitch, time, 'pitch')
    return true
  }

  /** An accepted ornament note (M6): no progress and no error. Returns false, "not wrong". */
  #ornamentStroke(gi: number, pitches: readonly number[], pitch: number, time: number): false {
    this.#ornament = { pitches, at: time }
    this.#emit({ type: 'replay', group: gi, pitch, time })
    return false
  }

  /** The pitches of an ornament that is still running at `time`, past its written end. */
  #runningOrnament(pitch: number, time: number): readonly number[] | null {
    const o = this.#ornament
    return o && time - o.at <= ORNAMENT_STROKE_GAP_MS && o.pitches.includes(pitch) ? o.pitches : null
  }

  /**
   * A pitch group `gi` requires that an earlier ornament also uses: still the ornament while the group's
   * moment is far. With a transport that is any press that would be too early. Without one the learner sets
   * the pace, so it must also follow the last stroke closely, and the last quarter of the gap belongs to
   * the group.
   */
  #isStillOrnament(gi: number, time: number): boolean {
    if (this.#transport !== 'free') return this.#tooEarly(gi, time)
    if (this.#lastCompletedGroup !== gi - 1) return false
    if (time - Math.max(this.#lastCompleteAt, this.#ornament?.at ?? -Infinity) > CLOSE_STROKE_GAP_MS) return false
    const since = time - this.#lastCompleteAt
    const until = this.#untilMoment(gi, time, since)
    return until !== null && until > (since + until) / 4
  }

  /**
   * A wrong key pressed together with the group that just completed (P24): within
   * `CHORD_SLIP_MS` of group gi − 1's completion and nearer to it than to gi's own moment (so a
   * fast run's next note is never taken for it), before anything was played in gi. MIDI sends a
   * chord's keys one by one in no set order, so an extra key that arrives just after the chord's
   * last right key belongs to that chord, not to the next one.
   */
  #isChordSlip(gi: number, time: number): boolean {
    if (gi === 0 || this.#lastCompletedGroup !== gi - 1 || this.#accepted.size > 0 || this.#groupWrong > 0) return false
    const since = time - this.#lastCompleteAt
    if (since > CHORD_SLIP_MS) return false
    const until = this.#untilMoment(gi, time, since)
    return until === null || since < until
  }

  /**
   * Milliseconds from `time` to group gi's moment: its gate's arrival (accompaniment, strict) or
   * ETA, else the previous group's completion plus the notated gap at the practice speed; null
   * when unknown (no tempo, no transport).
   */
  #untilMoment(gi: number, time: number, since: number): number | null {
    if (this.#transport !== 'free') {
      if (this.#transportGate >= gi) return (this.#arrivedAt.get(gi) ?? time) - time
      const eta = this.#dueIn(gi, time)
      if (eta !== null) return eta
    }
    const groups = this.#timeline.groups
    const a = groups[gi - 1]!.onsetSec
    const b = groups[gi]!.onsetSec
    return a === null || b === null ? null : (b - a) * 1000 - since
  }

  /**
   * A chord slip: a wrong attack of the completed group `prev` (its outcome and wrong pitches, its
   * first pass retracted; its bar, or the current bar when `prev`'s bar has already closed). The
   * red wash and wrong-key marking show as for any wrong key; the current group gets no error,
   * marker, hint count or ottava warning.
   */
  #chordSlip(prev: number, pitch: number, time: number): void {
    const groups = this.#timeline.groups
    const p = groups[prev]!
    const cur = groups[this.#group!]!
    this.#log.wrong(prev, p.occ, p.synthetic, false, pitch, {
      group: cur.index,
      occ: cur.occ,
      synthetic: cur.synthetic,
    })
    this.#log.markExtra(prev, pitch)
    this.#wrongUntil = Math.max(this.#wrongUntil, time + this.#wrongFeedbackMs)
    this.#lastWrongReason = 'pitch'
    if (this.#physical.isHeld(pitch)) this.#heldWrong.add(pitch)
    this.#emit({ type: 'wrong', group: prev, pitch, time, feedbackUntil: this.#wrongUntil, reason: 'pitch' })
  }

  /**
   * Strict: the nearest group j ≥ gi + 2 that requires `pitch` and whose scheduled time is within
   * the tolerance of `time`, else null. Without it, a slip on a group closer than half the
   * tolerance to the next ones spends the on-time press of gi + 2 as a wrong attack, and every
   * second group after it is missed. An unknown time or one beyond the tolerance ends the search,
   * later gates being further.
   */
  #laterGroupWithin(gi: number, pitch: number, time: number): number | null {
    const groups = this.#timeline.groups
    const tol = this.#rhythm!.toleranceMs
    const end = Math.min(groups.length, gi + 2 + STRICT_LOOK_AHEAD_GROUPS)
    for (let j = gi + 2; j < end; j++) {
      const due = this.#transportGate < j ? this.#dueIn(j, time) : (this.#arrivedAt.get(j) ?? time) - time
      if (due === null || due > tol) return null
      if (groups[j]!.pitches.includes(pitch)) return j
    }
    return null
  }

  /**
   * A re-attack of a pitch tied into group `gi` (E16): counted as the group's tie-end press only.
   * Not a wrong attack: no totals, red wash, local marker, wrong-key marking, hint count or
   * ottava warning, and `lastWrongReason` is kept. The event lets the session react gently.
   */
  #tieEnd(gi: number, pitch: number, time: number): void {
    this.#log.tieEnd(gi)
    this.#emit({ type: 'wrong', group: gi, pitch, time, feedbackUntil: this.#wrongUntil, reason: 'tie-end' })
  }

  #graceFor(gi: number): number {
    return this.#graceMs + (this.#holdCredit?.group === gi ? this.#holdCredit.ms : 0)
  }

  /**
   * Accompaniment: the gate of group `gi` is not reached within the grace of `time`. Strict: it is
   * more than the tolerance away (unknown counts as too far).
   */
  #tooEarly(gi: number, time: number): boolean {
    if (this.#strict) {
      // A reached gate: only a press stamped before its arrival can be early (a count-in press, a
      // late delivery), judged as it would have been then.
      if (this.#transportGate >= gi) return (this.#arrivedAt.get(gi) ?? -Infinity) - time > this.#rhythm!.toleranceMs
      const eta = this.#dueIn(gi, time)
      return eta === null || eta > this.#rhythm!.toleranceMs
    }
    if (this.#transport === 'free' || this.#transportEta === null || this.#transportGate >= gi) return false
    const eta = this.#transportEta(gi, time)
    return eta === null || eta >= this.#graceFor(gi)
  }

  #recordRightStrike(gi: number, time: number): void {
    if (this.#rightStrikes.length >= MAX_RIGHT_STRIKES) this.#rightStrikes.shift()
    this.#rightStrikes.push(time)
    if (
      this.#retryTriggerAt !== null &&
      Math.abs(time - this.#retryTriggerAt) <= this.#strikeRest(this.#timeline.groups[gi]!)
    ) {
      this.#retryTriggerAt = null
      this.#needsTakeBack = false
    }
    if (this.#undecidedWrong.length === 0) return
    let write = 0
    for (let i = 0; i < this.#undecidedWrong.length; i++) {
      const u = this.#undecidedWrong[i]!
      if (Math.abs(time - u.time) <= CHORD_SLIP_MS) {
        this.#log.markExtra(gi, u.pitch)
      } else if (time - u.time <= CHORD_SLIP_MS) {
        this.#undecidedWrong[write++] = u
      }
    }
    this.#undecidedWrong.length = write
  }

  #hasRightStrikeNear(time: number, within: number): boolean {
    for (let i = this.#rightStrikes.length - 1; i >= 0; i--) {
      if (Math.abs(time - this.#rightStrikes[i]!) <= within) return true
    }
    return false
  }

  #resetAcceptTiming(): void {
    this.#firstAcceptAt = Infinity
    this.#lastAcceptAt = -Infinity
    this.#leftFirst = Infinity
    this.#leftLast = -Infinity
    this.#rightFirst = Infinity
    this.#rightLast = -Infinity
    this.#sharedHandPitch = false
  }

  #recordAcceptHand(g: OnsetGroup, k: number, time: number): void {
    if (this.#sharedHandPitch) return
    let hand: Hand | 'both' | null = null
    const notes = this.#timeline.model.notes
    for (const ni of g.notesByPitch[k] ?? []) {
      const h = notes[ni]!.hand
      if (hand === null) hand = h
      else if (hand !== h) {
        hand = 'both'
        break
      }
    }
    if (hand === 'both') {
      this.#sharedHandPitch = true
    } else if (hand === 'L') {
      if (time < this.#leftFirst) this.#leftFirst = time
      if (time > this.#leftLast) this.#leftLast = time
    } else if (hand === 'R') {
      if (time < this.#rightFirst) this.#rightFirst = time
      if (time > this.#rightLast) this.#rightLast = time
    }
  }

  #lateHand(): Hand | undefined {
    if (this.#sharedHandPitch || this.#leftFirst === Infinity || this.#rightFirst === Infinity) return undefined
    if (this.#rightLast < this.#leftFirst) return 'L'
    if (this.#leftLast < this.#rightFirst) return 'R'
    return undefined
  }

  #accept(gi: number, g: OnsetGroup, k: number, time: number): void {
    this.#recordRightStrike(gi, time)
    if (time < this.#retryAfter) {
      if (g.pitches.length > 1) this.#retryAfter = Math.max(this.#retryAfter, time + this.#strikeGap(g))
      return
    }
    const pitch = g.pitches[k]!
    this.#accepted.set(pitch, time)
    this.#inStrike(g, time)
    this.#extendStrike(g, time)
    if (time < this.#firstAcceptAt) this.#firstAcceptAt = time
    if (time > this.#lastAcceptAt) this.#lastAcceptAt = time
    this.#recordAcceptHand(g, k, time)
    this.#emit({ type: 'accepted', group: gi, pitch, notes: g.notesByPitch[k] ?? [], time })
    if (this.#accepted.size !== g.pitches.length) return
    if (this.#needsTakeBack) {
      this.#needsTakeBack = false
      this.#retryTriggerAt = null
      this.#onceMore = true
      this.#accepted.clear()
      this.#resetAcceptTiming()
      return
    }
    const attack = Math.max(time, this.#lastCompleteAt)
    if (this.#isGuarded(gi)) {
      const window = this.#mistakeWindow(gi, attack)
      if (window > 0) {
        this.#confirmation = { attack, openedAt: this.#lastNow, until: attack + window }
        for (const p of this.#pending) p.deadline += window
        return
      }
    }
    this.#complete(gi, g, attack)
  }

  /**
   * A correct press at `time` (P33): it keeps a strike that went wrong going, and starts another
   * one while a wrong key of the group is still down.
   */
  #extendStrike(g: OnsetGroup, time: number): void {
    if (this.#strict || (this.#strikeUntil === Infinity && !this.#mistakeHeld())) return
    this.#strikeUntil = time + this.#strikeGap(g)
  }

  #strikeGap(g: OnsetGroup): number {
    return g.rolled ? ROLL_STRIKE_GAP_MS : STRIKE_GAP_MS
  }

  /** The rest of a strike around a wrong key: both hands' worth for a chord, a grazed key for one note. */
  #strikeRest(g: OnsetGroup): number {
    return g.pitches.length > 1 ? this.#strikeGap(g) : CHORD_SLIP_MS
  }

  #inStrike(g: OnsetGroup, time: number): void {
    if (time - this.#strikeLast > this.#strikeGap(g)) this.#strikeStart = time
    this.#strikeLast = Math.max(this.#strikeLast, time)
  }

  #mistakeHeld(): boolean {
    for (const p of this.#groupMistakes) if (this.#heldWrong.has(p)) return true
    return false
  }

  /**
   * A wrong key at `time` erases nothing: the strike it belongs to can still complete the group, with
   * the right keys before and after it (P33). It only bounds that strike; more wrong keys do not
   * extend it. Keep time's groups close by the clock and never ask for another strike.
   */
  #boundStrike(g: OnsetGroup, pitch: number, time: number): void {
    this.#groupMistakes.add(pitch)
    this.#inStrike(g, time)
    if (this.#strict || this.#inputComplete || this.#confirmation !== null) return
    if (this.#strikeUntil === Infinity) this.#strikeUntil = Math.max(time, this.#lastAcceptAt) + this.#strikeGap(g)
  }

  /** A strike with a wrong key ended by `now` without completing its group: the next one needs every key (P33). */
  #endFailedStrike(now: number, inclusive: boolean): boolean {
    if (this.#inputComplete || this.#confirmation !== null) return false
    if (inclusive ? this.#strikeUntil > now : this.#strikeUntil >= now) return false
    this.#strikeUntil = Infinity
    this.#accepted.clear()
    this.#resetAcceptTiming()
    return true
  }

  #isGuarded(gi: number): boolean {
    if (this.#mode !== 'scored' || this.#strict) return false
    return Boolean(this.#previousWrongKeys?.has(gi) || (this.#guard?.get(gi)?.size ?? 0) > 0)
  }

  #isGuardedPitch(gi: number, pitch: number): boolean {
    if (this.#mode !== 'scored' || this.#strict) return false
    return Boolean(this.#previousWrongKeys?.get(gi)?.has(pitch) || this.#guard?.get(gi)?.has(pitch))
  }

  /** Same short window as chord-slip attribution, cut off halfway to the next onset. */
  #mistakeWindow(gi: number, time: number): number {
    const untilNext = gi + 1 < this.#timeline.groups.length ? this.#untilMoment(gi + 1, time, 0) : null
    return Math.min(CHORD_SLIP_MS, (untilNext ?? Infinity) / 2)
  }

  #confirmPlayedGroup(now: number, inclusive: boolean): boolean {
    const confirmation = this.#confirmation
    if (!confirmation || now < confirmation.until || (!inclusive && now === confirmation.until)) return false
    const expired = this.#expirePending(confirmation.until)
    if (this.#confirmation !== confirmation) return expired
    this.#confirmation = null
    const gi = this.#group!
    if (this.#transport === 'accompaniment') {
      const delay = Math.max(0, now - confirmation.openedAt)
      this.#holdCredit = { group: gi + 1, ms: delay }
      for (const p of this.#pending) {
        if (p.target === gi + 1) p.deadline = Math.max(p.deadline, p.time + this.#graceMs + delay)
      }
    }
    this.#complete(gi, this.#timeline.groups[gi]!, confirmation.attack, true)
    return true
  }

  #wrong(gi: number, g: OnsetGroup, pitch: number, time: number, reason: WrongReason): void {
    this.#groupWrong++
    this.#log.wrong(gi, g.occ, g.synthetic, reason === 'early', pitch)
    this.#wrongUntil = Math.max(this.#wrongUntil, time + this.#wrongFeedbackMs)
    this.#groupHasError = true
    this.#lastWrongReason = reason
    this.#emit({ type: 'wrong', group: gi, pitch, time, feedbackUntil: this.#wrongUntil, reason })
    // A too-early press had the right pitch: no wrong-key marking, ottava emphasis or hint count.
    if (reason === 'early') return
    const together = this.#hasRightStrikeNear(time, CHORD_SLIP_MS)
    if (together) {
      this.#log.markExtra(gi, pitch)
    } else {
      let write = 0
      for (let i = 0; i < this.#undecidedWrong.length; i++) {
        const u = this.#undecidedWrong[i]!
        if (time - u.time <= CHORD_SLIP_MS) this.#undecidedWrong[write++] = u
      }
      this.#undecidedWrong.length = write
      if (this.#undecidedWrong.length < MAX_UNDECIDED_WRONG) {
        this.#undecidedWrong.push({ pitch, time })
      }
    }
    if (!this.#inputComplete && (this.#retryAfter !== -Infinity || this.#isGuardedPitch(gi, pitch))) {
      this.#confirmation = null
      this.#accepted.clear()
      this.#resetAcceptTiming()
      this.#retryAfter = Math.max(this.#retryAfter, time + this.#strikeRest(g))
      this.#pending = []
      this.#onceMore = false
      // A guarded key in the same strike as right keys (P33) asks for one retry; alone, for Once more (P39).
      if (this.#hasRightStrikeNear(time, this.#strikeRest(g))) {
        this.#needsTakeBack = false
        this.#retryTriggerAt = null
      } else {
        this.#needsTakeBack = true
        this.#retryTriggerAt = time
      }
    }
    if (this.#physical.isHeld(pitch)) this.#heldWrong.add(pitch)
    this.#boundStrike(g, pitch, time)
    const spans = this.#octaveOttavas(g, pitch)
    if (spans.some((s) => !this.#ottava.includes(s))) {
      this.#ottava = [...new Set([...this.#ottava, ...spans])].sort((a, b) => a - b)
      this.#emit({ type: 'ottava-warning', group: gi, spans: this.#ottava })
    }
    if (this.#inputComplete || this.#hints.isActive(gi)) return
    this.#sinceArm++
    const threshold = this.#hintSettings.autoThreshold
    if (threshold !== null && threshold > 0 && this.#sinceArm >= threshold)
      this.#showHint('auto', Math.max(time, this.#lastNow))
  }

  /**
   * The spans displacing a still-missing pitch of `g` that `pitch` names in another octave: only a
   * wrong octave points at an ottava, any other wrong key has the ordinary feedback (U182).
   */
  #octaveOttavas(g: OnsetGroup, pitch: number): readonly number[] {
    const out: number[] = []
    for (let i = 0; i < g.pitches.length; i++) {
      const required = g.pitches[i]!
      if (required === pitch || (required - pitch) % 12 !== 0 || this.#accepted.has(required)) continue
      for (const s of g.ottavasByPitch[i]!) if (!out.includes(s)) out.push(s)
    }
    return out
  }

  #complete(gi: number, g: OnsetGroup, time: number, slipChecked = false): void {
    this.#inputComplete = true
    this.#retryAfter = -Infinity
    this.#retryTriggerAt = null
    this.#needsTakeBack = false
    this.#onceMore = false
    this.#lastCompleteAt = time
    this.#lastCompletedGroup = gi
    this.#restrikes.clear()
    if (!this.#strict && this.#groupMistakes.size > 0) {
      const gap = this.#strikeGap(g)
      for (const [p, at] of this.#accepted) if (at < this.#strikeStart) this.#restrikes.add(p)
      this.#restrikesUntil = time + gap
    }
    const leadMs = g.ornamentLeadSec * 1000
    const spread = g.pitches.length > 1 ? Math.max(0, Math.round(this.#lastAcceptAt - this.#firstAcceptAt)) : 0
    const spreadMs = leadMs > 0 ? Math.max(0, Math.round(spread - leadMs)) : spread
    const lateHand = leadMs > 0 && spreadMs === 0 ? undefined : this.#lateHand()
    const offsetMs = this.#strict ? this.#offsetMs(gi, time) : null
    const onsetOffsetMs =
      !this.#strict || this.#firstAcceptAt === time ? offsetMs : this.#offsetMs(gi, this.#firstAcceptAt)
    if (offsetMs !== null) this.#lastOffsetMs = offsetMs
    this.#log.groupComplete(gi, g.occ, time, this.#groupWrong === 0, {
      lateMs: this.#lateMs(gi, time),
      spreadMs,
      ...(offsetMs !== null ? { offsetMs } : {}),
      ...(onsetOffsetMs !== null && onsetOffsetMs !== offsetMs ? { onsetOffsetMs } : {}),
      ...(lateHand !== undefined ? { lateHand } : {}),
    })
    if (gi === this.#timeline.groups.length - 1) this.#log.finalAttack = time
    this.#emit({
      type: 'input-complete',
      group: gi,
      time,
      ...(onsetOffsetMs !== null ? { onsetOffsetMs } : {}),
    })
    this.#groupHasError = false
    this.#clearOttava()
    this.#retireHint(time, 'completed')
    // Strict never waits for the transport: a completed group advances at once.
    if (this.#transport !== 'accompaniment' || this.#transportGate >= gi) this.#advance(time, slipChecked)
    else this.#emit({ type: 'waiting-for-transport', group: gi })
  }

  /**
   * Strict: whole ms from group `gi`'s scheduled time to `time` (negative = early). The scheduled
   * time is the gate's arrival, or `time` + ETA before it; null when unknown.
   */
  #offsetMs(gi: number, time: number): number | null {
    const at = this.#transportGate >= gi ? this.#arrivedAt.get(gi) : undefined
    if (at !== undefined) return wholeMs(this.#afterLead(gi, time - at))
    const eta = this.#dueIn(gi, time)
    return eta === null ? null : wholeMs(-eta)
  }

  /** Lateness without the time the group's ornament may take before its main note (M6). */
  #afterLead(gi: number, late: number): number {
    return late > 0 ? Math.max(0, late - this.#timeline.groups[gi]!.ornamentLeadSec * 1000) : late
  }

  /**
   * How long after its gate's arrival group `gi` completed at `time` (0 when not after arrival).
   * The group whose press started the clock is never late: the transport waited at its gate for
   * that press (P9), unless it was already running into it (`runningStart`, a lead-in).
   */
  #lateMs(gi: number, time: number): number {
    // Strict: the first group is judged like every other (the never-late rule is gated-only).
    if (gi === this.#clockGroup && !this.#runningStart && !this.#strict) return 0
    if (this.#transport === 'free' || this.#transportGate < gi) return 0
    const at = this.#arrivedAt.get(gi)
    return at === undefined ? 0 : Math.max(0, Math.round(this.#afterLead(gi, time - at)))
  }

  #advance(now: number, slipChecked = false): void {
    const from = this.#group!
    const groups = this.#timeline.groups
    // A completed final group stays current a moment longer: a key pressed with that chord is
    // still its wrong attack (P24). Its completion time is already recorded.
    if (
      !slipChecked &&
      this.#finalSlipMs > 0 &&
      from === groups.length - 1 &&
      this.#holdsFinal &&
      this.#inputComplete
    ) {
      this.#finishAt = now + this.#finalSlipMs
      this.#finishFrom = now
      return
    }
    const occ = groups[from]!.occ
    const to = from + 1 < groups.length ? from + 1 : null
    if (to === null || groups[to]!.occ !== occ) this.#closeMeasure(occ)
    this.#emit({ type: 'advanced', from, to })
    this.#enterGroup(to, now)
    if (to === null) {
      this.#pending = []
      this.#setPhase('completed', now)
      this.#end('completed', null, now)
      return
    }
    this.#settlePending(Math.max(now, this.#lastNow), false)
  }

  /** A pass whose final chord stays open for slips: scored, or a reading of the whole piece (U142). */
  get #holdsFinal(): boolean {
    return this.#mode === 'scored' || !this.#timeline.rangeSelected
  }

  /** End the attempt the held final group was holding open (see `finalSlipMs`). */
  #finishHeld(): void {
    if (this.#finishAt === null) return
    this.#finishAt = null
    this.#advance(this.#finishFrom, true)
  }

  // ── Early-press grace ────────────────────────────────────────────────────────────────

  /** Judge pending presses whose grace window has ended by `now`. */
  #expirePending(now: number): boolean {
    if (this.#pending.length === 0 || !this.#pending.some((p) => now >= p.deadline)) return false
    this.#settlePending(now, true)
    return true
  }

  /**
   * Re-examine pending presses in press order. With `expiring`, presses past their deadline
   * get a final verdict; others are decided as soon as the outcome is known.
   */
  #settlePending(now: number, expiring: boolean): void {
    if (this.#pending.length === 0) return
    for (const p of [...this.#pending].sort((a, b) => a.time - b.time)) {
      const i = this.#pending.indexOf(p)
      if (i < 0) continue
      // Taken out while deciding: an acceptance can complete and advance, re-entering here.
      this.#pending.splice(i, 1)
      if (this.#decidePending(p, expiring && now >= p.deadline) === 'keep') this.#pending.push(p)
    }
  }

  #decidePending(p: PendingPress, expired: boolean): PendingOutcome {
    const cur = this.#group
    if (cur === null || p.target < cur || !this.#attemptActive()) return 'done'
    const groups = this.#timeline.groups
    if (p.target > cur) {
      if (!expired) return 'keep'
      const g = groups[cur]!
      if (p.ornament === 'tail') this.#ornamentStroke(cur, this.#ornament?.pitches ?? [p.pitch], p.pitch, p.time)
      else if (p.tieEnd || p.ornament) this.#wrong(cur, g, p.pitch, p.time, 'pitch')
      else if (g.tiedPitches.includes(p.pitch)) this.#tieEnd(cur, p.pitch, p.time)
      else this.#wrong(cur, g, p.pitch, p.time, 'ahead')
      return 'done'
    }
    // The pressed group is now current.
    if (p.tieEnd) {
      this.#tieEnd(cur, p.pitch, p.time)
      return 'done'
    }
    const g = groups[cur]!
    if (p.ornament === 'next') {
      this.#ornamentStroke(cur, [...g.pitches, ...g.ornamentPitches], p.pitch, p.time)
      return 'done'
    }
    const k = g.pitches.indexOf(p.pitch)
    if (k < 0) return 'done'
    if (this.#accepted.has(p.pitch)) {
      this.#recordRightStrike(cur, p.time)
      this.#emit({ type: 'replay', group: cur, pitch: p.pitch, time: p.time })
      return 'done'
    }
    let verdict: 'accept' | 'early' | 'keep'
    if (this.#strict) {
      const tol = this.#rhythm!.toleranceMs
      if (this.#transportGate >= cur) {
        verdict = (this.#arrivedAt.get(cur) ?? -Infinity) - p.time <= tol ? 'accept' : 'early'
      } else if (expired || this.#transportEta === null) {
        verdict = 'early'
      } else {
        const eta = this.#dueIn(cur, p.time)
        verdict = eta === null ? 'keep' : eta <= tol ? 'accept' : 'early'
      }
    } else if (this.#transport === 'free' || this.#transportEta === null) {
      verdict = 'accept'
    } else if (this.#transportGate >= cur) {
      const arrivedAt = this.#transportGate === cur ? this.#gateAt : -Infinity
      verdict = arrivedAt - p.time < this.#graceFor(cur) ? 'accept' : 'early'
    } else if (expired) {
      verdict = 'early'
    } else {
      const eta = this.#transportEta(cur, p.time)
      verdict = eta === null ? 'keep' : eta < this.#graceFor(cur) ? 'accept' : 'early'
    }
    if (verdict === 'keep') return 'keep'
    if (verdict === 'accept') this.#accept(cur, g, k, p.time)
    else {
      this.#recordRightStrike(cur, p.time)
      this.#wrong(cur, g, p.pitch, p.time, 'early')
    }
    return 'done'
  }

  // ── Transport seam ───────────────────────────────────────────────────────────────────

  /**
   * The transport reached gate `group` at `now` (it emitted the automatic events due there).
   * In accompaniment the engine passes a group only after both input completion and arrival;
   * gates count as reached in order. Ignored in free (both-hands) mode.
   */
  transportArrived(group: number, now: number = this.#lastNow): void {
    if (this.#transport === 'free') return
    if (this.#strict) {
      this.#strictArrived(group, now)
      return
    }
    this.#now(now)
    const confirmed = this.#confirmPlayedGroup(now, true)
    const expired = this.#expirePending(now)
    if (group <= this.#transportGate) {
      if (confirmed || expired) this.#touch()
      return
    }
    for (let g = this.#transportGate + 1; g <= group; g++) this.#arrivedAt.set(g, now)
    this.#transportGate = group
    this.#gateAt = now
    const gi = this.#group
    if (gi !== null && this.#inputComplete && this.#transportGate >= gi && this.#attemptActive()) this.#advance(now)
    this.#settlePending(now, false)
    this.#touch()
  }

  /**
   * Strict: record the arrival (gates in between count as reached at the same time and close at
   * once: the clock is ahead), then close what is due. Arrivals at gates already reached or groups
   * already left change nothing else.
   */
  #strictArrived(group: number, now: number): void {
    this.#now(now)
    if (group > this.#transportGate) {
      const due = now + this.#delayMs
      const tol = this.#rhythm!.toleranceMs
      for (let g = this.#transportGate + 1; g <= group; g++) {
        this.#arrivedAt.set(g, due)
        const lead = this.#timeline.groups[g]?.ornamentLeadSec ?? 0
        this.#closeAt.set(g, g < group ? now : Math.max(now, due + tol + lead * 1000))
      }
      this.#transportGate = group
      this.#gateAt = now
    }
    this.#runDue(this.#lastNow, true)
    this.#settlePending(this.#lastNow, false)
    this.#touch()
  }

  /**
   * Strict: process time-driven changes due by `now` in time order: the current group's close by
   * the clock (inclusive of its close time when `inclusive`, so a press exactly at the close is
   * still on time) and pending-press deadlines. Closes run only while Running.
   */
  #runDue(now: number, inclusive: boolean): boolean {
    let changed = false
    for (;;) {
      const close = this.#dueClose()
      let pending = Infinity
      for (const p of this.#pending) if (p.deadline < pending) pending = p.deadline
      const closeDue = close !== null && (inclusive ? close <= now : close < now)
      if (closeDue && close <= pending) {
        this.#closeMissed(close)
      } else if (pending <= now) {
        this.#settlePending(pending, true)
      } else {
        return changed
      }
      changed = true
    }
  }

  /** Strict: close time of the current group, null when none (not Running, not reached yet). */
  #dueClose(): number | null {
    if (!this.#strict || this.#phase !== 'running' || this.#group === null || this.#inputComplete) return null
    const at = this.#closeAt.get(this.#group)
    return at === undefined ? null : Math.max(at, this.#log.clockStart ?? at)
  }

  /** Strict: the clock passed the current group's close while it was incomplete. */
  #closeMissed(at: number): void {
    const gi = this.#group!
    const g = this.#timeline.groups[gi]!
    this.#log.groupMissed(gi, g.occ, g.synthetic)
    if (gi === this.#timeline.groups.length - 1) this.#log.finalAttack = at
    this.#emit({ type: 'missed', group: gi, notes: g.notes, time: at })
    this.#lastClosed = { group: gi, pitches: g.pitches, at }
    this.#groupHasError = false
    this.#retireHint(at, 'dismissed')
    this.#advance(at)
  }

  // ── Session controls ─────────────────────────────────────────────────────────────────

  /**
   * Strict transport, scored: the count-in ended, the transport runs from `now`. Ready → Running,
   * the attempt clock starts on the beat the learner hears (`now` plus the delay, P45; event
   * `clock-started`). A no-op in any other transport or
   * phase (e.g. still Preparing, already Running).
   */
  startRunning(now: number): void {
    this.#now(now)
    if (!this.#strict || this.#mode !== 'scored' || this.#phase !== 'ready') return
    this.#passPlayback = !!this.#rhythm?.scorePlayback
    this.#startClock(now + this.#delayMs)
    this.#setPhase('running', now)
    this.#runDue(this.#lastNow, true)
    this.#touch()
  }

  /**
   * Strict transport, Running: a key pressed while Ready in the count-in's last stretch (from the
   * first downbeat minus the tolerance, or after the downbeat but before the count-in's end reached
   * the session), judged now at its own time exactly as a press at that moment of the pass: the same
   * acceptance window, signed offset and wrong-key treatment. Its key state was taken in Ready
   * (`input`). The session chooses the presses and calls this in time order once the transport
   * plays (so the first gate's arrival or ETA is known). A no-op in any other transport or phase.
   */
  countInPress(note: number, time: number): void {
    if (!this.#strict || this.#phase !== 'running' || this.#group === null) return
    this.#runDue(time, false)
    if (this.#phase === 'running' && this.#group !== null) this.#attack(note, time)
    this.#runDue(time, false)
    this.#touch()
  }

  /** Scored: preparation finished (score ready, automatic tail done, output released, transport at start). */
  markPrepared(now: number): void {
    this.#now(now)
    if (this.#mode !== 'scored' || this.#phase !== 'preparing') return
    this.#prepared = true
    this.#checkReady(now)
    this.#touch()
  }

  /**
   * Manual hint request: reveals the current group's names, restarting the
   * lifetime and canceling a fade of the same labels. Never skips notes, never starts the
   * clock or cancels Ready. Returns false when there is nothing to reveal.
   */
  requestHint(now: number): boolean {
    this.#now(now)
    if (!this.#attemptActive() || this.#group === null || this.#inputComplete) return false
    this.#showHint('manual', now)
    this.#touch()
    return true
  }

  /** Explicit dismissal: the hint fades from now, attached to its notes. */
  dismissHint(now: number): void {
    this.#now(now)
    if (this.#retireHint(now, 'dismissed')) this.#touch()
  }

  /** Keyboard guide shown/hidden. Showing marks the attempt (and the bars it is shown in) keyboard-assisted. */
  setKeyboardVisible(visible: boolean, now: number): void {
    this.#now(now)
    if (visible === this.#keyboard) return
    this.#keyboard = visible
    this.#emit({ type: 'keyboard', visible })
    if (visible && this.#attemptActive()) this.#markKeyboard()
    this.#touch()
  }

  /**
   * Persistent labels currently visible (performed note indices, any order, may repeat).
   * Exposure of a learner note not yet played in this attempt/traversal marks its own group
   * and bar assisted (read-ahead included); other notes are ignored. Returns the number of
   * newly recorded notes. Distinct from hint requests.
   */
  recordPersistentLabelExposure(notes: Iterable<number>, now: number): number {
    this.#now(now)
    if (!this.#attemptActive()) return 0
    let added = 0
    const map = this.#timeline.labelToGroup
    for (const note of notes) {
      const g = map.get(note)
      if (g === undefined || this.#log.isCompleted(g)) continue
      if (this.#log.expose(note, g)) added++
    }
    if (added > 0) this.#touch()
    return added
  }

  /** Reading: pause keeps progress and freezes hint timers and fades. Scored: interrupts the attempt. */
  pause(now: number): void {
    this.#now(now)
    this.#finishHeld()
    if (this.#mode === 'scored') {
      this.interrupt('pause', now)
      return
    }
    if (this.#phase === 'running') {
      this.#pending = []
      this.#setPhase('paused', now)
    }
    this.#touch()
  }

  /** Reading: resume a pause, or start a new traversal at the same position after an interruption. */
  resume(now: number): void {
    this.#now(now)
    if (this.#mode !== 'reading') return
    if (this.#phase === 'paused') this.#setPhase('running', now)
    else if (this.#phase === 'interrupted') this.#begin(now, this.#group ?? 0, 'running')
    this.#touch()
  }

  /**
   * End the active attempt/traversal. user-stop/user-restart are 'abandoned' (and report an
   * `AbandonEvent` after wrong notes in the current bar); every other reason is 'interrupted'
   * and never yields a completed or failed result. A disconnect also forgets physical state.
   * Pending presses are dropped without errors. Reading-mode 'pause' is an ordinary pause.
   */
  interrupt(reason: InterruptReason, now: number): void {
    this.#now(now)
    this.#finishHeld()
    if (reason === 'pause' && this.#mode === 'reading') {
      this.pause(now)
      return
    }
    if (reason === 'disconnect') {
      this.#physical.reset()
      this.#heldWrong.clear()
    }
    if (this.#attemptActive()) {
      this.#pending = []
      this.#end(completionFor(reason), reason, now)
      this.#clearGroupState(now)
      this.#setPhase('interrupted', now)
    }
    this.#touch()
  }

  /**
   * Repeat reset / Restart passage. Scored: a new attempt enters Preparing and becomes Ready
   * once `markPrepared` was called, keys are released and label fades finished (held pedals
   * never block). Reading: a new traversal from the first group. An attempt in progress is
   * abandoned ('user-restart').
   */
  restart(now: number, options: EngineRestart = {}): void {
    this.#now(now)
    this.#finishHeld()
    this.#pending = []
    if (this.#attemptActive()) this.#end('abandoned', 'user-restart', now)
    const previous =
      options.continueRepeat && this.#mode === 'scored' && this.#phase === 'completed' && !this.#strict
        ? this.#log.wrongKeys
        : null
    this.#clearGroupState(now)
    if (this.#mode === 'scored') {
      this.#begin(now, 0, 'preparing', options.runningStart)
      this.#previousWrongKeys = previous
      this.#checkReady(now)
    } else {
      this.#begin(now, 0, 'running')
    }
    this.#touch()
  }

  /**
   * Move the score position. Scored: interrupts an active attempt ('seek'; the next attempt
   * restarts at the passage start). Reading: ends the traversal and starts a new one at
   * `group`, keeping running/paused. Gates before the new position count as passed.
   */
  seek(group: number, now: number): void {
    this.#now(now)
    this.#finishHeld()
    if (this.#mode === 'scored') {
      if (this.#attemptActive()) this.interrupt('seek', now)
      return
    }
    this.#pending = []
    const phase: Phase = this.#phase === 'running' ? 'running' : 'paused'
    if (this.#attemptActive()) this.#end('interrupted', 'seek', now)
    this.#clearGroupState(now)
    this.#begin(now, group, phase)
    this.#touch()
  }

  /**
   * Hands, range, tempo, multiplier, transport or mode changed. The active attempt/traversal
   * ends with `reason`. Ordinary reading with the same groups (tempo or speed only) keeps the
   * current target and its progress and continues in a new traversal (new comparison context).
   * A scored attempt starts over in Preparing.
   */
  reconfigure(change: EngineReconfigure, now: number): void {
    this.#now(now)
    this.#finishHeld()
    const timeline = change.timeline ?? this.#timeline
    const mode = change.mode ?? this.#mode
    let transport = change.transport ?? (change.timeline ? defaultTransport(timeline) : this.#transport)
    // A kept strict transport does not follow into ordinary reading; an explicit one throws below.
    if (transport === 'strict' && mode === 'reading' && change.transport === undefined) {
      transport = defaultTransport(timeline)
    }
    const rhythm = change.rhythm ? checkRhythm(change.rhythm) : this.#rhythm
    if (transport === 'strict') {
      checkStrictMode(mode)
      checkRhythm(rhythm)
    }
    if (mode === 'scored') assertScored(timeline)
    this.#pending = []
    const keep =
      this.#mode === 'reading' &&
      mode === 'reading' &&
      transport === this.#transport &&
      sameStructure(this.#timeline, timeline)
    if (keep) {
      const active = this.#attemptActive()
      if (active) this.#end('interrupted', change.reason, now)
      if (timeline !== this.#timeline) this.#guard = null
      this.#timeline = timeline
      if (active) this.#continueTraversal(now)
      this.#touch()
      return
    }
    const wasRunning = this.#phase === 'running'
    const oldPosition = this.#currentGroup()?.position ?? null
    if (this.#attemptActive()) this.#end(completionFor(change.reason), change.reason, now)
    this.#clearGroupState(now)
    if (timeline !== this.#timeline) this.#guard = null
    this.#timeline = timeline
    this.#mode = mode
    this.#transport = transport
    this.#rhythm = rhythm
    if (mode === 'scored') {
      this.#begin(now, 0, 'preparing', change.runningStart)
      this.#checkReady(now)
    } else {
      const start = change.startGroup ?? (oldPosition ? groupAtOrAfter(timeline, oldPosition) : 0)
      this.#begin(now, start, wasRunning ? 'running' : 'paused')
    }
    this.#touch()
  }

  /**
   * Wrong keys to guard per group index of `timeline` (P38), beside the previous automatic pass's
   * own (`continueRepeat`, P26). At a guarded group, completion waits for the confirmation hold,
   * and pressing a guarded key again clears the stroke for a retry. Ignored unless `timeline` is
   * the engine's current timeline object; stored regardless of mode so clears and updates made in
   * reading mode apply when switching to scored on the same timeline. It has no effect in reading
   * mode or strict transport. Pass null to clear. `restart` keeps the guard; a `reconfigure` that
   * brings a new timeline drops it (its group indices no longer apply).
   */
  setGuard(guard: ReadonlyMap<number, ReadonlySet<number>> | null, timeline: Timeline): void {
    if (timeline !== this.#timeline) return
    this.#guard = guard
  }

  /**
   * Whether the passes that end from now on were played from memory (Memorize): a comparison
   * context of their own. The caller ends the attempt in progress first (a mode change does).
   */
  setMemory(memory: boolean): void {
    this.#memory = memory
  }

  /** Settings that do not change the comparison context. A changed label setting interrupts a scored attempt. */
  updateSettings(patch: EngineSettingsPatch, now: number): void {
    this.#now(now)
    const labels = patch.labelSettings
    if (
      labels &&
      (labels.mode !== this.#labelSettings.mode ||
        labels.rulesJson !== this.#labelSettings.rulesJson ||
        labels.tiedContinuations !== this.#labelSettings.tiedContinuations)
    ) {
      if (this.#mode === 'scored' && this.#attemptActive()) this.interrupt('setting-change', now)
      this.#labelSettings = labels
    }
    if (patch.rhythm) {
      const rhythm = checkRhythm(patch.rhythm)
      const { toleranceMs, delayMs } = this.#rhythm ?? {}
      if ((rhythm.toleranceMs !== toleranceMs || rhythm.delayMs !== delayMs) && this.#strict && this.#attemptActive())
        this.interrupt('setting-change', now)
      this.#rhythm = rhythm
      if (this.#phase === 'running' && rhythm.scorePlayback) this.#passPlayback = true
    }
    if (patch.hints) this.#hintSettings = patch.hints
    if (patch.hintPedal !== undefined) this.#hintPedal = patch.hintPedal
    if (patch.hintPedalAction) this.#hintPedalAction = patch.hintPedalAction
    if (patch.passTimeTolerance !== undefined) this.#passTimeTolerance = patch.passTimeTolerance
    if (patch.wrongFeedbackMs !== undefined) this.#wrongFeedbackMs = patch.wrongFeedbackMs
    if (patch.transportEta !== undefined) this.#transportEta = patch.transportEta
    this.#touch()
  }

  /** Forget physical key/pedal state (e.g. after reconnecting or changing the input port). */
  resetPhysical(now: number): void {
    this.#now(now)
    this.#physical.reset()
    this.#heldWrong.clear()
    this.#checkReady(now)
    this.#touch()
  }

  /**
   * Time-driven changes: pending presses whose grace window ended, a failed strike's end (P33), hint expiry (re-arms the
   * automatic threshold), finished fades, Ready.
   */
  tick(now: number): void {
    this.#now(now)
    const held = this.#finishAt !== null && this.#lastNow >= this.#finishAt
    if (held) this.#finishHeld()
    const confirmed = this.#confirmPlayedGroup(this.#lastNow, true)
    let changed = this.#strict ? this.#runDue(this.#lastNow, true) : this.#expirePending(this.#lastNow)
    if (this.#endFailedStrike(this.#lastNow, true)) changed = true
    const t = this.#clock.active(this.#lastNow)
    const expired = this.#hints.expire(t)
    if (expired !== null) {
      this.#emit({ type: 'hint-expired', group: expired })
      if (expired === this.#group) this.#sinceArm = 0
      changed = true
    }
    if (this.#hints.prune(t)) changed = true
    const phase = this.#phase
    this.#checkReady(this.#lastNow)
    if (held || confirmed || changed || phase !== this.#phase) this.#touch()
  }

  /**
   * Real time of the next time-driven change (pending-press deadline, a failed strike's end, strict close of
   * the current group, hint expiry or fade end); null when none. Hint deadlines are absent while an ordinary
   * reading pause freezes them.
   */
  nextDeadline(): number | null {
    let next: number | null = this.#finishAt ?? this.#confirmation?.until ?? this.#dueClose()
    for (const p of this.#pending) if (next === null || p.deadline < next) next = p.deadline
    if (!this.#inputComplete && this.#confirmation === null && this.#strikeUntil < (next ?? Infinity))
      next = this.#strikeUntil
    const d = this.#hints.nextDeadline()
    const hint = d === null ? null : this.#clock.toReal(d)
    if (hint !== null && (next === null || hint < next)) next = hint
    return next
  }

  /**
   * Temporary-hint label opacity per performed note (eased, in (0, 1]; absent = no temporary
   * reason to show). Cheap enough per animation frame; frozen during an ordinary pause.
   * Combine with persistent labels by taking the maximum (one label per note).
   */
  temporaryLabelOpacity(now: number): ReadonlyMap<number, number> {
    return this.#hints.opacities(this.#clock.active(Math.max(now, this.#lastNow)))
  }

  drainEvents(): EngineEvent[] {
    const out = this.#events
    this.#events = []
    return out
  }

  get state(): EngineState {
    if (this.#snapshot && this.#snapshot.version === this.#version) return this.#snapshot
    const g = this.#currentGroup()
    const accepted: number[] = []
    const acceptedNotes: number[] = []
    const missing: number[] = []
    if (g) {
      g.pitches.forEach((p, i) => {
        if (this.#accepted.has(p)) {
          accepted.push(p)
          acceptedNotes.push(...(g.notesByPitch[i] ?? []))
        } else {
          missing.push(p)
        }
      })
    }
    const h = this.#hints.hint
    this.#snapshot = {
      version: this.#version,
      mode: this.#mode,
      transport: this.#transport,
      phase: this.#phase,
      readyBlockers: this.#mode === 'scored' && this.#phase === 'preparing' ? this.#blockers(this.#lastNow) : [],
      groupIndex: this.#group,
      position: g?.position ?? null,
      targetNotes: g?.notes ?? [],
      acceptedPitches: accepted,
      acceptedNotes,
      missingPitches: missing,
      inputComplete: this.#inputComplete,
      retryGroup: this.#retryAfter !== -Infinity,
      onceMore: this.#onceMore,
      waitingForTransport: this.#waitingForTransport(),
      transportGate: this.#transportGate,
      heldKeys: this.#physical.heldKeys(),
      heldWrongKeys: [...this.#heldWrong].sort((a, b) => a - b),
      sustain: this.#physical.sustain,
      sostenuto: this.#physical.sostenuto,
      sustainDown: this.#physical.sustainDown,
      sostenutoDown: this.#physical.sostenutoDown,
      wrongFeedbackUntil: this.#wrongUntil,
      groupHasError: this.#groupHasError,
      groupWrongAttacks: this.#groupWrong,
      lastWrongReason: this.#lastWrongReason,
      pendingPitches: this.#pending.map((p) => p.pitch),
      ottavaWarning: this.#ottava,
      hint: h
        ? {
            group: h.group,
            notes: h.notes,
            source: h.source,
            untilCorrect: h.expiresAt === null,
            expiresAt: h.expiresAt === null ? null : this.#clock.toReal(h.expiresAt),
          }
        : null,
      keyboardVisible: this.#keyboard,
      assistance: this.#log.assistanceLevel,
      wrongAttacks: this.#log.wrongAttacks,
      missedGroups: this.#log.missedGroups,
      lastOffsetMs: this.#lastOffsetMs,
      clockStartedAt: this.#log.clockStart,
      attemptId: this.#log.id,
      interruptReason: this.#interruptReason,
    }
    return this.#snapshot
  }

  // ── Internals ────────────────────────────────────────────────────────────────────────

  #now(now: number): void {
    if (now > this.#lastNow) this.#lastNow = now
  }

  #touch(): void {
    this.#version++
  }

  #emit(e: EngineEvent): void {
    this.#events.push(e)
  }

  #setPhase(phase: Phase, now: number): void {
    if (this.#phase === phase) return
    // Only ordinary reading pauses; the active clock (hint lifetimes, fades) is frozen exactly then.
    const at = Math.max(now, this.#lastNow)
    if (phase === 'paused') {
      this.#clock.pause(at)
      this.#pausedAt = at
    } else if (this.#phase === 'paused') {
      this.#clock.resume(at)
      this.#excludePause(at - this.#pausedAt)
    }
    this.#phase = phase
    this.#emit({ type: 'phase', phase })
  }

  /** O(1): a pause is neither lateness nor spread of the group it interrupted (its outcome, E15). */
  #excludePause(ms: number): void {
    const at = this.#group === null ? undefined : this.#arrivedAt.get(this.#group)
    if (at !== undefined) this.#arrivedAt.set(this.#group!, at + ms)
    this.#firstAcceptAt += ms
    this.#lastAcceptAt += ms
    this.#leftFirst += ms
    this.#leftLast += ms
    this.#rightFirst += ms
    this.#rightLast += ms
  }

  /** An attempt or traversal is in progress (its log can still change). */
  #attemptActive(): boolean {
    const p = this.#phase
    return p === 'preparing' || p === 'ready' || p === 'running' || p === 'paused'
  }

  #currentGroup(): OnsetGroup | null {
    return this.#group === null ? null : (this.#timeline.groups[this.#group] ?? null)
  }

  #waitingForTransport(): boolean {
    return (
      this.#transport === 'accompaniment' &&
      this.#inputComplete &&
      this.#group !== null &&
      this.#transportGate < this.#group
    )
  }

  #blockers(now: number): ReadyBlocker[] {
    const out: ReadyBlocker[] = []
    if (!this.#prepared) out.push('not-prepared')
    if (this.#physical.anyKeyHeld) out.push('keys-held')
    // A held sustain/sostenuto pedal never blocks Ready (user, 31 October 2026): 'pedals-held' is not emitted.
    if (this.#hints.fadingUntil() > this.#clock.active(now)) out.push('label-fade')
    return out
  }

  #checkReady(now: number): void {
    if (this.#mode !== 'scored' || this.#phase !== 'preparing') return
    if (this.#blockers(Math.max(now, this.#lastNow)).length === 0) this.#setPhase('ready', now)
  }

  /** Start a new attempt/traversal at `startGroup` in `phase`. */
  #begin(now: number, startGroup: number, phase: Phase, runningStart = false): void {
    this.#passPlayback = false
    this.#newLog(now)
    this.#runningStart = runningStart
    this.#prepared = false
    this.#pending = []
    this.#finishAt = null
    this.#previousWrongKeys = null
    this.#holdCredit = null
    this.#lastCompleteAt = -Infinity
    this.#lastWrongReason = null
    // A traversal that begins paused shows no label of the one before: the pause would freeze its fade.
    if (phase === 'paused') this.#hints.clear()
    this.#setPhase(phase, now)
    const n = this.#timeline.groups.length
    const start = n === 0 ? null : Math.max(0, Math.min(Math.trunc(startGroup), n - 1))
    this.#transportGate = (start ?? 0) - 1
    this.#gateAt = -Infinity
    this.#arrivedAt.clear()
    this.#closeAt.clear()
    this.#lastClosed = null
    this.#lastOffsetMs = null
    this.#enterGroup(start, now)
  }

  #newLog(now: number): void {
    this.#attempts++
    const createdAt = this.#timeOrigin + now
    this.#log = new AttemptLog(this.#newId(this.#attempts, createdAt), createdAt)
    this.#clockGroup = null
    this.#interruptReason = null
    this.#lastCompletedGroup = null
    this.#emit({ type: 'exposure-reset', attemptId: this.#log.id })
  }

  /** Reading: a tempo/speed change splits the traversal but keeps the target and its progress. */
  #continueTraversal(now: number): void {
    this.#newLog(now)
    if (this.#group !== null && !this.#inputComplete) this.#log.reach(this.#group)
    if (this.#keyboard) this.#markKeyboard()
    const h = this.#hints.hint
    const g = this.#currentGroup()
    if (h && g && h.group === this.#group) this.#log.hint(h.group, g.occ, h.source)
  }

  #enterGroup(group: number | null, now: number): void {
    const h = this.#hints.hint
    if (h && h.group !== group) this.#retireHint(now, 'dismissed')
    this.#group = group
    this.#accepted.clear()
    this.#resetAcceptTiming()
    this.#rightStrikes.length = 0
    this.#undecidedWrong.length = 0
    this.#inputComplete = false
    this.#confirmation = null
    if (this.#holdCredit?.group !== group) this.#holdCredit = null
    this.#retryAfter = -Infinity
    this.#groupMistakes.clear()
    this.#strikeUntil = Infinity
    this.#strikeStart = -Infinity
    this.#strikeLast = -Infinity
    this.#retryTriggerAt = null
    this.#needsTakeBack = false
    this.#onceMore = false
    this.#groupWrong = 0
    this.#sinceArm = 0
    this.#groupHasError = false
    this.#clearOttava()
    if (group !== null && this.#attemptActive()) this.#log.reach(group)
    if (this.#keyboard && group !== null && this.#attemptActive()) this.#markKeyboard()
  }

  /** Clear the current group's matching and feedback state (seek, restart, interruption, hands). */
  #clearGroupState(now: number): void {
    this.#retireHint(now, 'dismissed')
    this.#pending = []
    this.#accepted.clear()
    this.#resetAcceptTiming()
    this.#rightStrikes.length = 0
    this.#undecidedWrong.length = 0
    this.#inputComplete = false
    this.#confirmation = null
    this.#holdCredit = null
    this.#retryAfter = -Infinity
    this.#groupMistakes.clear()
    this.#strikeUntil = Infinity
    this.#strikeStart = -Infinity
    this.#strikeLast = -Infinity
    this.#retryTriggerAt = null
    this.#needsTakeBack = false
    this.#onceMore = false
    this.#groupWrong = 0
    this.#sinceArm = 0
    this.#groupHasError = false
    this.#clearOttava()
    this.#heldWrong.clear()
  }

  #clearOttava(): void {
    if (this.#ottava.length === 0) return
    this.#ottava = []
    this.#emit({ type: 'ottava-cleared' })
  }

  #markKeyboard(): void {
    this.#log.keyboard(this.#currentGroup()?.occ ?? null)
  }

  #showHint(source: HintSource, now: number): void {
    const gi = this.#group!
    const g = this.#timeline.groups[gi]!
    const lifetime = this.#hintSettings.lifetime
    this.#hints.show(
      gi,
      g.notes,
      source,
      this.#clock.active(Math.max(now, this.#lastNow)),
      lifetime === 'until-correct' ? null : lifetime * 1000,
      this.#hintSettings.fadeMs,
    )
    this.#sinceArm = 0
    this.#log.hint(gi, g.occ, source)
    this.#emit({ type: 'hint-shown', group: gi, source, notes: g.notes })
  }

  #retireHint(now: number, reason: 'completed' | 'dismissed'): boolean {
    const group = this.#hints.retire(this.#clock.active(Math.max(now, this.#lastNow)), this.#hintSettings.fadeMs)
    if (group === null) return false
    this.#emit({ type: 'hint-retired', group, reason })
    return true
  }

  #closeMeasure(occ: number): void {
    const m = this.#timeline.measureByOcc.get(occ)
    if (!m) return
    const t = this.#log.closeMeasure(m)
    if (t) this.#emit({ type: 'measure', traversal: t })
  }

  /** Finish the current log: close the open bar, report abandonment, emit the record. */
  #end(completion: Completion, reason: InterruptReason | null, now: number): void {
    const log = this.#log
    const g = this.#currentGroup()
    const context = comparisonContextOf(
      this.#timeline,
      this.#transport,
      this.matchingRules,
      this.#strict && this.#passPlayback,
      this.#memory && !this.#strict,
    )
    if (completion === 'abandoned' && reason !== null && log.started && g && log.measureWrong(g.occ) > 0) {
      this.#emit({
        type: 'abandon',
        event: buildAbandonEvent(this.#pieceId, context, g.occ, this.#timeOrigin + now, reason),
      })
    }
    if (g && completion !== 'completed') this.#closeMeasure(g.occ)
    this.#interruptReason = reason
    if (!log.started) {
      this.#emit({ type: 'attempt-discarded', attemptId: log.id, reason: reason ?? 'user-stop' })
      return
    }
    this.#emit({
      type: 'attempt-ended',
      record: buildAttemptRecord({
        log,
        kind: this.#mode,
        timeline: this.#timeline,
        transport: this.#transport,
        pieceId: this.#pieceId,
        labelSettings: this.#labelSettings,
        completion,
        reason,
        timeTolerance: this.#passTimeTolerance,
        matchingRules: this.matchingRules,
        rhythm: this.#strict
          ? { toleranceMs: this.#rhythm!.toleranceMs, ...(this.#passPlayback ? { scorePlayback: true } : {}) }
          : null,
        memory: this.#memory,
      }),
    })
  }
}
