import { msg } from '../../i18n/messages'
/**
 * The practice footer (DECISIONS U4, U12, U17, U76, U141): the always-visible Speed control on the
 * start side; the hand toggles around the large Start / Pause / Play button in the middle, with the
 * reason it is unavailable under them; the Menu button on the end side (an anchored popover with the
 * mode's rows). Large touch targets within thumb reach of a piano bench. One row on every tablet,
 * upright or on its side (U88): while playing, the tools dim in place (the menu closes), except in
 * Listen. Only a window too narrow for one row (640 px or less) wraps the tools into their own row,
 * which collapses in portrait focus mode (U60). The hand/play row stays available.
 */
import type { ComponentChildren } from 'preact'
import { useRef } from 'preact/hooks'
import { isPractice, type PracticeSession, type SessionUi } from '../../app/session'
import { pushNotice } from '../../app/state'
import type { PersistentLabelMode } from '../../core/model/settings'
import { rat, type Rational } from '../../core/music/rational'
import { useFadePresence } from '../../ui/fade'
import { HandToggles, type HandTogglesProps } from '../../ui/HandToggles'
import { Icon } from '../../ui/icons'
import { Reveal } from '../../ui/Reveal'
import { TempoControl } from '../../ui/TempoControl'
import { FooterMenu, type FooterMenuProps, type MetronomeRow } from './FooterMenu'
import type { RecedeZone } from './recede'
import styles from './practice.module.css'

/** The Peek and a phone's reason fade in and out in this long (`--dur-base`, which the CSS uses). */
const TOOL_FADE_MS = 200

/** The hand toggles' selection and words: the hands the learner plays or, in Listen, hears. */
export function handToggles(
  ui: SessionUi,
  session: PracticeSession,
): Pick<HandTogglesProps, 'hands' | 'onHandsChange' | 'onOnlyHand' | 'onText' | 'offText'> {
  const silent = ui.mode === 'listen' || (ui.mode === 'follow' && ui.follow === 'mic')
  return {
    hands: ui.hands,
    onHandsChange: (hands) => session.setSelection({ hands }),
    onOnlyHand: () => pushNotice({ kind: 'info', text: msg('At least one hand stays on.') }),
    onText: ui.mode === 'listen' ? msg('you hear it') : msg('you play it'),
    offText: silent ? msg('silent') : msg('the piano plays it'),
  }
}

/** Does only a piano (there is none) keep the main button from starting the mode? */
function needsPiano(ui: SessionUi): boolean {
  return !ui.pianoConnected && (isPractice(ui.mode) || (ui.mode === 'follow' && !ui.micSupported))
}

/**
 * Why the main button is unavailable, with Connect piano beside it when a piano is what is missing:
 * under the footer's cluster, or on a phone in a pill over the bottom of the score, so the layout
 * never shifts.
 */
export function StartReason({
  ui,
  phone,
  onConnect,
}: {
  readonly ui: SessionUi
  readonly phone: boolean
  readonly onConnect: () => void
}) {
  const show = !ui.playing && !!ui.startReason
  const presence = useFadePresence(show, TOOL_FADE_MS)
  const words = (
    <>
      <span>{ui.startReason}</span>
      {needsPiano(ui) ? (
        <button type="button" class={styles.connectPiano} onClick={onConnect}>
          {msg('Connect piano')}
        </button>
      ) : null}
    </>
  )
  // It keeps its words while it leaves.
  const kept = useRef(words)
  if (show) kept.current = words
  if (!phone)
    return (
      <Reveal show={show} class={styles.startReasonSlot}>
        <div class={styles.startReason} role="note">
          {words}
        </div>
      </Reveal>
    )
  if (!presence.mounted) return null
  return (
    <div
      class={`glass glass-neutral ${styles.stageNote}`}
      role="note"
      data-phase={presence.phase}
      inert={!show || undefined}
    >
      {kept.current}
    </div>
  )
}

/**
 * Memorize's Peek, its only help: the cover lifts from the current notes for as long as a hint lasts
 * (the engine's hint, as the hint pedal does). Only in Memorize, with a piano to play on.
 */
export function PeekButton({
  ui,
  session,
  class: cls,
  raised = false,
}: {
  readonly ui: SessionUi
  readonly session: PracticeSession
  readonly class: string
  /** Floating over the score: a result pill takes the bottom, so it sits above it. */
  readonly raised?: boolean
}) {
  const show = ui.mode === 'memorize' && ui.pianoConnected
  const presence = useFadePresence(show, TOOL_FADE_MS)
  if (!presence.mounted) return null
  return (
    <button
      type="button"
      class={cls}
      title={msg('Show the next notes')}
      disabled={!ui.canHint}
      data-testid={show ? 'peek' : undefined}
      data-phase={presence.phase}
      data-raised={raised || undefined}
      inert={!show || undefined}
      onClick={() => session.requestHint()}
    >
      <Icon name="peek" size={22} />
      <span>{msg('Peek')}</span>
    </button>
  )
}

const QUARTER = rat(1, 4)

export interface FooterProps {
  readonly onProgress?: (() => void) | undefined
  readonly onRecord?: (() => void) | undefined
  readonly onRecordings?: (() => void) | undefined
  readonly recordingOpen?: boolean | undefined
  readonly recordDisabled?: boolean | undefined
  readonly onStopRecording?: (() => void) | undefined
  readonly onDiscardRecording?: (() => void) | undefined
  readonly onDuet?: (() => void) | undefined
  readonly ui: SessionUi
  readonly session: PracticeSession
  readonly zone: RecedeZone
  readonly receded?: boolean
  readonly onPlayPause: () => void
  readonly playLabel: string
  readonly playDisabled: boolean
  /** Why the main button is unavailable (`StartReason`), under the cluster. */
  readonly startReason: ComponentChildren
  /** Source tempo at the passage start; null when the score has none. */
  readonly tempo: { readonly beatBpm: number; readonly beatUnit: Rational } | null
  readonly labels: PersistentLabelMode
  readonly onLabels: (mode: PersistentLabelMode) => void
  readonly onNoteRules: () => void
  readonly onRequestTempo: () => void
  readonly scorePlayback: FooterMenuProps['scorePlayback']
  /** The menu's Metronome row (U87) and its handler. */
  readonly metronome: MetronomeRow
  readonly onMetronome: (on: boolean) => void
}

export function Footer({
  onProgress,
  onRecord,
  onRecordings,
  recordingOpen,
  recordDisabled,
  onStopRecording,
  onDiscardRecording,
  onDuet,
  ui,
  session,
  zone,
  receded = false,
  onPlayPause,
  playLabel,
  playDisabled,
  startReason,
  tempo,
  labels,
  onLabels,
  onNoteRules,
  onRequestTempo,
  scorePlayback,
  metronome,
  onMetronome,
}: FooterProps) {
  const memorize = ui.mode === 'memorize'
  return (
    <footer class={styles.footer} {...zone}>
      {/* Memorize's Peek stays live in focus mode (as a take's controls do): only the other tools recede. */}
      <div class={styles.footerToolsSlot} data-testid="footer-tools-slot" inert={receded && !memorize}>
        <div class={styles.footerToolsClip}>
          <div class={styles.footerTools}>
            <div class={styles.footerSide} inert={receded && memorize}>
              <TempoControl
                multiplier={ui.multiplier}
                sourceBeatBpm={tempo?.beatBpm ?? 0}
                beatUnit={tempo?.beatUnit ?? QUARTER}
                onChange={(multiplier) => session.setSelection({ multiplier })}
                noTempo={tempo === null}
                onRequestTempo={onRequestTempo}
                placement="up"
                filled
              />
            </div>
            <div class={`${styles.footerSide} ${styles.footerEnd}`} data-peek={memorize || undefined}>
              <PeekButton ui={ui} session={session} class={`glass ${styles.tool} ${styles.peek}`} />
              <div class={styles.menuSlot} inert={receded && memorize}>
                <FooterMenu
                  onProgress={onProgress}
                  onRecord={onRecord}
                  onRecordings={onRecordings}
                  recordingOpen={recordingOpen}
                  recordDisabled={recordDisabled}
                  onStopRecording={onStopRecording}
                  onDiscardRecording={onDiscardRecording}
                  onDuet={onDuet}
                  ui={ui}
                  session={session}
                  receded={receded}
                  labels={labels}
                  onLabels={onLabels}
                  onNoteRules={onNoteRules}
                  hasTempo={tempo !== null}
                  scorePlayback={scorePlayback}
                  metronome={metronome}
                  onMetronome={onMetronome}
                />
              </div>
            </div>
          </div>
        </div>
      </div>
      <div class={styles.footerCenter}>
        <HandToggles
          {...handToggles(ui, session)}
          playing={ui.playing}
          onPlayPause={onPlayPause}
          playLabel={playLabel}
          playDisabled={playDisabled}
          handClass={styles.recedes}
        />
        {startReason}
      </div>
    </footer>
  )
}
