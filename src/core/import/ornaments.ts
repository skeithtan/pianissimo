/**
 * Ornaments (DECISIONS M6): grace notes, mordents, turns and trills become `ScoreModel.ornaments`,
 * so practice can accept their notes and Listen can play them.
 *
 * - A neighbor is the next written step on the staff, with the key signature, the accidentals
 *   carried in the bar, and any accidental printed with the sign (above = upper, below = lower).
 * - Grace notes belong to the note that starts where they stand, in their voice, else on their
 *   staff. Without one, or on a tied-over note, their bar stays unsupported (M4).
 * - Playback details in the file (steal-time, start-note, trill-step, beats) win over the defaults.
 */
import { type Rational, ZERO, add, key, min, mul, rat } from '../music/rational'
import { STEPS, type Spelling, keyAlter, spellingToMidi } from '../music/pitch'
import type { GraceOrnament, Ornament, OrnamentKind, PerformedNote, SignOrnament } from '../model/score'
import type { UnsupportedMark } from './issues'
import type { RawNote, RawOrnament } from './read/types'

const SIGNS: Readonly<Record<string, { readonly kind: Exclude<OrnamentKind, 'grace'>; readonly delayed?: true }>> = {
  'trill-mark': { kind: 'trill' },
  mordent: { kind: 'mordent' },
  'inverted-mordent': { kind: 'inverted-mordent' },
  turn: { kind: 'turn' },
  'inverted-turn': { kind: 'inverted-turn' },
  'delayed-turn': { kind: 'turn', delayed: true },
  'delayed-inverted-turn': { kind: 'inverted-turn', delayed: true },
}

const ACCIDENTALS: Readonly<Record<string, number>> = {
  natural: 0,
  sharp: 1,
  flat: -1,
  'double-sharp': 2,
  'sharp-sharp': 2,
  'flat-flat': -2,
  'natural-sharp': 1,
  'natural-flat': -1,
}

/** Signs this module resolves; the wavy line only extends a trill sign. */
export function isResolvedOrnament(name: string, all: readonly RawOrnament[], tiedInto: boolean): boolean {
  if (name in SIGNS) return true
  return name === 'wavy-line' && (tiedInto || all.some((o) => o.name === 'trill-mark'))
}

/** The sounding neighbor one written step above or below, `alter` from the sign if it prints one. */
function neighbor(note: PerformedNote, direction: 1 | -1, alter: number | undefined): number {
  const index = STEPS.indexOf(note.written.step) + direction
  const step = STEPS[(index + 7) % 7]!
  const octave = note.written.octave + (index < 0 ? -1 : index > 6 ? 1 : 0)
  const context = note.accidentalContext
  const carried = context.carried.find((c) => c[0] === step && c[1] === octave)?.[2]
  const written: Spelling = { step, octave, alter: alter ?? carried ?? keyAlter(step, context.keyFifths) }
  return note.midi + spellingToMidi(written) - spellingToMidi(note.written)
}

function sign(note: PerformedNote, o: RawOrnament): SignOrnament {
  const { kind, delayed } = SIGNS[o.name]!
  const alter = (mark: string | undefined): number | undefined => (mark === undefined ? undefined : ACCIDENTALS[mark])
  const onlyLower = kind === 'mordent'
  // A mark without a stated side belongs to the neighbor the sign uses, the upper one for a turn.
  const above = alter(o.above ?? (onlyLower ? undefined : o.unplaced))
  const below = alter(o.below ?? (onlyLower ? (o.unplaced ?? o.above) : undefined))
  const out: { -readonly [K in keyof SignOrnament]: SignOrnament[K] } = { kind, note: note.index, pitches: [] }
  if (!onlyLower) {
    const whole = o.trillStep === 'whole' ? 2 : o.trillStep === 'half' ? 1 : undefined
    out.upper = kind === 'trill' && whole !== undefined ? note.midi + whole : neighbor(note, 1, above)
  }
  if (onlyLower || kind === 'turn' || kind === 'inverted-turn') out.lower = neighbor(note, -1, below)
  if (delayed) out.delayed = true
  if (o.long) out.long = true
  if (kind === 'trill') {
    if (o.startNote === 'upper') out.startsUpper = true
    if (o.beats !== undefined && o.beats >= 2 && o.beats <= 512) out.strokes = Math.round(o.beats)
  }
  out.pitches = [out.lower, out.upper].filter((p) => p !== undefined)
  return out
}

const percent = (value: number): Rational => rat(Math.round(Math.min(100, value)), 100)

export function resolveOrnaments(
  notes: readonly PerformedNote[],
  raw: readonly RawNote[],
): { readonly ornaments: Ornament[]; readonly unsupported: UnsupportedMark[] } {
  const ornaments: Ornament[] = []
  const unsupported: UnsupportedMark[] = []
  const mains = new Map<string, PerformedNote[]>()
  const endings = new Map<string, Rational>()
  const graces = new Map<string, PerformedNote[]>()
  const push = (map: Map<string, PerformedNote[]>, k: string, n: PerformedNote): void => {
    const list = map.get(k)
    if (list) list.push(n)
    else map.set(k, [n])
  }
  for (const n of notes) {
    if (n.cue) continue
    const at = key(n.onset)
    if (n.grace) {
      push(graces, `${n.partId}|${n.staff}|${n.voice}|${at}`, n)
      continue
    }
    if (n.tieContinuation) continue
    push(mains, `${n.partId}|${n.staff}|${n.voice}|${at}`, n)
    push(mains, `${n.partId}|${n.staff}|${at}`, n)
  }
  for (const n of notes)
    if (!n.cue && !n.grace) endings.set(`${n.partId}|${n.voice}|${key(add(n.onset, n.duration))}`, n.duration)

  for (const [k, members] of graces) {
    const first = members[0]!
    const chord = mains.get(k) ?? mains.get(`${first.partId}|${first.staff}|${key(first.onset)}`)
    if (!chord) {
      for (const n of members) unsupported.push({ m: raw[n.src]!.m, kind: 'grace', detail: '' })
      continue
    }
    // Written order; notes of a grace chord are struck together.
    const ordered = [...members].sort((a, b) => a.occ - b.occ || raw[a.src]!.docOrder - raw[b.src]!.docOrder)
    const strokes: number[][] = []
    let written = ZERO
    for (const n of ordered) {
      const r = raw[n.src]!
      if (r.chord && strokes.length > 0) strokes[strokes.length - 1]!.push(n.index)
      else {
        strokes.push([n.index])
        written = add(written, r.graceValue ?? rat(1, 8))
      }
    }
    const head = raw[ordered[0]!.src]!
    const top = chord[chord.length - 1]!
    const out: { -readonly [K in keyof GraceOrnament]: GraceOrnament[K] } = {
      kind: 'grace',
      note: top.index,
      chord: chord.map((n) => n.index),
      pitches: [...new Set(members.map((n) => n.midi))].sort((a, b) => a - b),
      strokes,
      placement: head.graceSlash || head.stealPrevious !== undefined ? 'before' : 'on',
    }
    const previous = endings.get(`${first.partId}|${first.voice}|${key(first.onset)}`)
    if (head.stealFollowing !== undefined) {
      out.placement = 'on'
      out.length = mul(top.duration, percent(head.stealFollowing))
    } else if (head.stealPrevious !== undefined) {
      if (previous) out.length = mul(previous, percent(head.stealPrevious))
    } else if (!head.graceSlash) out.length = min(written, mul(top.soundingDuration, rat(1, 2)))
    ornaments.push(out)
  }

  const signed = new Set<number>()
  for (const n of notes) {
    if (n.grace || n.cue) continue
    const o = raw[n.src]!.ornaments.find((x) => x.name in SIGNS)
    if (!o) continue
    if (!n.tieContinuation) {
      ornaments.push(sign(n, o))
      signed.add(n.index)
    } else if (!signed.has(n.tieHead)) unsupported.push({ m: raw[n.src]!.m, kind: 'ornament', detail: o.name })
  }
  return { ornaments, unsupported }
}
