import type { ComponentType } from 'preact'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'
import styles from './recordingControl.module.css'
import { msg } from '../../i18n/messages'
import { connectionStatus, pushNotice, settings } from '../../app/state'
import type { RecordingSettings } from '../../core/model/settings'
import { hasRememberedInput } from '../../core/recording/input'
import { fadeDuration } from '../../ui/motion'
import type { TakeTarget } from './take'
import type { RecordingStorage } from './History'

/**
 * What the recorder is doing: its setup sheet, a one-tap take opening its input, the take, its
 * saving, the saved take's pill, or the Recordings list.
 */
export type TakePhase = 'setup' | 'opening' | 'recording' | 'saving' | 'saved' | 'list'

/** What the menus can do with the running take. */
export interface TakeActions {
  readonly stop: () => void
  readonly discard: () => void
}

/** Start a take at once from the remembered input (DECISIONS D20). */
export interface OneTap {
  readonly input: RecordingSettings
  /** Started inside the tap: iPadOS starts an AudioContext only during a gesture. */
  readonly context: AudioContext | undefined
}

/** A take's pill fades in and out (the CSS `--dur-base`). */
export const TAKE_FADE_MS = 200

/**
 * Where the header draws a take: the running one (its timer, Stop and Discard) in the center, the saved
 * one's pill at the end (DECISIONS U192). A phone has one place for `both`.
 */
export type TakePlace = 'running' | 'saved' | 'both'

type PanelProps = {
  onClose: () => void
  onPhase: (phase: TakePhase) => void
  controlsHost: HTMLElement | null
  savedHost: HTMLElement | null
  covered: boolean
  /** Set while the recorder is up: stops and saves, or discards, the running take. */
  takeActions: { current: TakeActions | null }
}

/** The remembered input, when Record performance can use it at once: a piano must be connected. */
function oneTapTake(): OneTap | null {
  const input = settings.peek().recording
  if (!hasRememberedInput(input) || connectionStatus.peek().state !== 'connected') return null
  if (typeof AudioContext === 'undefined') return { input, context: undefined }
  const context = new AudioContext()
  void context.resume().catch(() => {})
  return { input, context }
}

/**
 * `playing`: the score plays. A saved take's pill goes when it starts. `covered`: Progress or
 * Recordings is open over the score, and the pill plays nothing meanwhile.
 */
export function useRecordingDialog(playing = false, covered = false) {
  const [controlsHost, setControlsHost] = useState<HTMLElement | null>(null)
  const [savedHost, setSavedHost] = useState<HTMLElement | null>(null)
  const setBothHosts = useCallback((el: HTMLElement | null) => {
    setControlsHost(el)
    setSavedHost(el)
  }, [])
  const [Panel, setPanel] = useState<ComponentType<PanelProps> | null>(null)
  const [phase, setPhase] = useState<TakePhase | null>(null)
  /** The take is over and its pill, already inert, still fades out. */
  const [leaving, setLeaving] = useState(false)
  const leave = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const now = useRef<TakePhase | null>(null)
  const generation = useRef(0)
  const takeActions = useRef<TakeActions | null>(null)
  // A layout effect: its cleanup runs as the screen goes, an effect's only after the next paint.
  useLayoutEffect(
    () => () => {
      generation.current++
      clearTimeout(leave.current)
    },
    [],
  )
  const enter = (next: TakePhase | null) => {
    now.current = next
    setPhase(next)
  }
  const gone = () => {
    clearTimeout(leave.current)
    setLeaving(false)
  }
  const close = () => {
    generation.current++
    const pill = now.current !== null && PILL.has(now.current)
    enter(null)
    if (pill) {
      setLeaving(true)
      leave.current = setTimeout(() => {
        setPanel(null)
        setLeaving(false)
      }, fadeDuration(TAKE_FADE_MS))
    } else if (!leaving) setPanel(null)
  }
  useEffect(() => {
    if (playing && now.current === 'saved') close()
  }, [playing])
  /** Record a take of `target`, or show the Recordings list without one. */
  async function open(storage: RecordingStorage, target?: TakeTarget) {
    if (now.current !== null && BUSY.has(now.current)) return
    const request = ++generation.current
    const oneTap = target ? oneTapTake() : null
    // The last take's pill goes when another starts.
    if (target || leaving) setPanel(null)
    gone()
    enter(oneTap ? 'opening' : target ? 'setup' : 'list')
    try {
      if (target) {
        const { Recorder } = await import('./Recorder')
        if (request !== generation.current) {
          void oneTap?.context?.close().catch(() => {})
          return
        }
        setPanel(() => (panel: PanelProps) => <Recorder target={target} oneTap={oneTap} {...panel} />)
      } else {
        const { RecordingHistory } = await import('./History')
        if (request === generation.current)
          setPanel(() => ({ onClose }: PanelProps) => <RecordingHistory storage={storage} onClose={onClose} />)
      }
    } catch {
      void oneTap?.context?.close().catch(() => {})
      if (request === generation.current) enter(null)
      pushNotice({
        kind: 'warning',
        text: msg('This screen could not be loaded. Check your connection and try again.'),
      })
    }
  }
  /**
   * A place in the header for a take: its busy state while the input opens, its status light, timer,
   * Stop and Discard, then the saved take's pill. Otherwise it renders nothing (no space, nothing to
   * focus); a take is started from the menus' Record performance button. An upright phone shows the
   * take in `phoneFooter` instead.
   */
  function controls(place: TakePlace) {
    if (!Panel) return null
    return (
      <div
        class={styles.control}
        data-recording-control={place}
        data-words={phase === 'opening' || phase === 'saved' ? '' : undefined}
        data-leaving={leaving || undefined}
        inert={leaving}
      >
        <span
          class={styles.slot}
          ref={place === 'running' ? setControlsHost : place === 'saved' ? setSavedHost : setBothHosts}
        />
      </div>
    )
  }
  const busy = phase !== null && BUSY.has(phase)
  return {
    open,
    /** Stop and save the running take, as the header's Stop does. Nothing without one. */
    stop: () => takeActions.current?.stop(),
    /** Stop the running take and drop it, with Undo. Nothing without one. */
    discard: () => takeActions.current?.discard(),
    controls,
    phoneFooter: Panel ? (
      <footer class={styles.phoneFooter} ref={setBothHosts} data-leaving={leaving || undefined} inert={leaving} />
    ) : null,
    dialog: Panel ? (
      <Panel
        onClose={close}
        onPhase={(next) => {
          if (!leaving) enter(next)
        }}
        controlsHost={controlsHost}
        savedHost={savedHost}
        // Fading out, the pill is silent at once.
        covered={covered || leaving}
        takeActions={takeActions}
      />
    ) : null,
    /** A take is opening, recording or saving: no other can start. */
    busy,
    /** A take is recording: the menus offer Stop recording and Discard recording. */
    recording: phase === 'recording',
    /** A take or the last one's pill holds the place `controls` (or `phoneFooter`) gives it. */
    showing: busy || phase === 'saved',
    /** Its place is still taken: it shows, or fades out. */
    holding: busy || phase === 'saved' || leaving,
    /** The recorder has the learner's attention (the menu that opened it closes): all but the pill. */
    isOpen: phase !== null && phase !== 'saved',
  }
}

const BUSY: ReadonlySet<TakePhase> = new Set(['opening', 'recording', 'saving'])
/** Something of the take is drawn on the screen. */
const PILL: ReadonlySet<TakePhase> = new Set([...BUSY, 'saved'])
