import { msg, messageLanguage } from '../../i18n/messages'
/**
 * Small components subscribed to the session's per-frame stores, so the cursor, the correction
 * cue and the keyboard guide update without re-rendering the whole practice screen.
 */
import { useMemo } from 'preact/hooks'
import type { PracticeSession } from '../../app/session'
import { barLabel } from '../../core/engine'
import type { PassageRange } from '../../core/model/practice'
import type { ScoreModel } from '../../core/model/score'
import type { NamingSettings } from '../../core/model/settings'
import { DOUBLE_FLAT, DOUBLE_SHARP, FLAT, NATURAL, SHARP } from '../../core/naming'
import { KeyboardGuide } from '../../render/keyboard'
import { useFadePresence } from '../../ui/fade'
import { usePhone, usePhoneLandscape } from '../shared/usePhone'
import { overviewNotes } from '../../ui/noteDrawing'
import { overviewMeasures } from '../../ui/overviewMath'
import { ScoreOverview, type OverviewMapSource, type OverviewPositionSource } from '../../ui/ScoreOverview'
import type { StripHandle } from './env'
import { useStore, useStoreValue } from './useStore'
import styles from './practice.module.css'

/**
 * The whole-piece overview, drawn from its notes (U154): its own full-width row with nothing else in it (U11); the loop shows
 * only in Repeat mode. It never recedes (U13): the learner keeps their place while playing.
 * A position chosen on it ends browsing in the score `view`, so the cursor line shows it (U14).
 * In Memorize it draws no notes (their outline would tell the hidden ones), but the memory map: each
 * bar by its latest complete traversal from memory (`session.memoryMap`).
 */
const NO_NOTES: ReturnType<typeof overviewNotes> = []

export function OverviewBar({
  session,
  model,
  range,
  view,
  inline = false,
}: {
  session: PracticeSession
  model: ScoreModel
  range: PassageRange | null
  view: { readonly current: StripHandle | null }
  /** Inside a phone's top bar (U80), between its buttons, instead of a row of its own. */
  inline?: boolean
}) {
  const measures = useMemo(() => overviewMeasures(model), [model, messageLanguage()])
  const notes = useMemo(() => overviewNotes(model, measures), [model, measures])
  const memorize = useStoreValue(session.ui, (u) => u.mode === 'memorize')
  // As long as the marks on the score, whose counterpart they are (U227); Memorize has its map alone.
  const places = useStoreValue(session.ui, (u) => (u.corrections > 0 && !memorize ? u.lastResult?.mistakePlaces : null))
  const bars = places?.map((place) => barLabel(model, place.occ)) ?? []
  const map = useMemo<OverviewMapSource>(
    () => ({ get: () => session.memoryMap.get(), subscribe: (fn) => session.memoryMap.subscribe(fn) }),
    [session],
  )
  // The session publishes progress every frame while playing: the overview follows it without
  // re-rendering (transforms only; a render only when the bar changes).
  const follow = useMemo<OverviewPositionSource>(
    () => ({
      get: () => session.progress.get().position,
      subscribe: (fn) => session.progress.subscribe((p) => fn(p.position)),
    }),
    [session],
  )
  return (
    <div class={inline ? styles.overviewInline : styles.overview}>
      <ScoreOverview
        measures={measures}
        notes={memorize ? NO_NOTES : notes}
        {...(memorize ? { map } : {})}
        follow={follow}
        loop={range}
        onScrub={(occ) => {
          // Seek first: the session sets the new cursor in its frame, which runs before the view's,
          // so the view leaves the browsed place in one motion straight to the new position.
          session.seek(occ)
          view.current?.returnToCurrent()
        }}
        {...(places
          ? {
              marks: places,
              marksText:
                bars.length === 1 ? msg('Mistakes in bar {0}', bars[0]!) : msg('Mistakes in bars {0}', bars.join(', ')),
              onMark: (occ: number) => {
                session.seek(occ, { keepMarks: true })
                view.current?.returnToCurrent()
              },
            }
          : {})}
        onLoopChange={(next) => session.setSelection({ range: next })}
        describe={(occ, count) => msg('Bar {0} of {1}', barLabel(model, occ), count)}
      />
    </div>
  )
}

const ACCIDENTAL_WORDS: Readonly<Record<string, string>> = {
  [SHARP]: 'sharp',
  [FLAT]: 'flat',
  [NATURAL]: 'natural',
  [DOUBLE_SHARP]: 'double sharp',
  [DOUBLE_FLAT]: 'double flat',
}

/**
 * A correction cue at the learner's eyes (U30 revised): just left of the fixed cursor line, over
 * notes already played and never over the notes still to play. An octave cue is an up / down
 * arrow with "Higher octave" or "Lower octave" beside it (U183); an accidental cue names the target
 * with its accidental emphasized ("F♯4").
 */
export function StageCue({ session }: { session: PracticeSession }) {
  const f = useStore(session.feedback)
  const cue = f.visible ? f.cue : null
  if (!cue) return null
  if (cue.kind === 'once-more') {
    return (
      <div class={`glass glass-neutral ${styles.stageCue}`} data-testid="stage-cue" data-kind="once-more" role="status">
        {msg('Once more')}
      </div>
    )
  }
  if (cue.kind === 'retry') {
    return (
      <div class={`glass glass-neutral ${styles.stageCue}`} data-testid="stage-cue" data-kind="retry" role="status">
        {msg('Try again')}
      </div>
    )
  }
  if (cue.kind === 'octave') {
    return (
      <div
        class={`glass glass-neutral ${styles.stageCue}`}
        data-testid="stage-cue"
        data-kind="octave"
        data-direction={cue.direction}
        role="img"
        aria-label={cue.direction === 'up' ? msg('Play an octave higher') : msg('Play an octave lower')}
      >
        <svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true">
          <path
            d={cue.direction === 'up' ? 'M12 20V4m-7 7 7-7 7 7' : 'M12 4v16m-7-7 7 7 7-7'}
            fill="none"
            stroke="currentColor"
            stroke-width="2.5"
            stroke-linecap="round"
            stroke-linejoin="round"
          />
        </svg>
        <span aria-hidden="true">{cue.direction === 'up' ? msg('Higher octave') : msg('Lower octave')}</span>
      </div>
    )
  }
  const at = cue.text.indexOf(cue.accidental)
  const name = at < 0 ? cue.text : cue.text.slice(0, at)
  const rest = at < 0 ? '' : cue.text.slice(at + cue.accidental.length)
  const word = msg(ACCIDENTAL_WORDS[cue.accidental] ?? '')
  const spoken = [name, word, rest].filter(Boolean).join(' ')
  return (
    <div
      class={`glass glass-neutral ${styles.stageCue}`}
      data-testid="stage-cue"
      data-kind="accidental"
      role="img"
      aria-label={msg('Play {0} instead', spoken)}
    >
      <span aria-hidden="true">
        {name}
        <strong>{cue.accidental}</strong>
        {rest}
      </span>
    </div>
  )
}

/**
 * The keyboard guide in a slot that slides open and closed (its grid row animates 0fr ↔ 1fr), so
 * the stage above follows smoothly. The guide stays mounted while the slot closes and fades out
 * at the same time (`useFadePresence`); a closed slot holds nothing. On a phone-size screen the
 * guide is about three octaves of keys and their highlights, no note names (DECISIONS U75, U228); a phone on its
 * side has no guide at all, whatever the setting: the score gets every pixel of height (U80).
 */
export function GuidePanel({
  session,
  fadeMs,
  naming,
}: {
  session: PracticeSession
  fadeMs: number
  naming: NamingSettings
}) {
  const ui = useStore(session.ui)
  const guide = useStore(session.guide)
  const phone = usePhone()
  const sideways = usePhoneLandscape()
  const open = ui.keyboardVisible && !sideways
  const presence = useFadePresence(open, fadeMs)
  return (
    <div class={styles.guideSlot} data-open={open ? 'true' : 'false'} data-testid="guide-slot">
      <div class={styles.guideSlotInner}>
        {presence.mounted ? (
          <section class={styles.guide} aria-label={msg('Keyboard guide')} data-compact={phone ? 'true' : undefined}>
            <KeyboardGuide
              keys={guide.keys}
              rollDirection={guide.rollDirection}
              visible={open}
              fadeMs={fadeMs}
              naming={naming}
              labels={!phone}
              windowed={phone}
            />
          </section>
        ) : null}
      </div>
    </div>
  )
}
