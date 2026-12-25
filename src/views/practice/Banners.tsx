import { msg, messageLanguage } from '../../i18n/messages'
/**
 * Status over the preserved score: a piano disconnect, sound loading, interruptions,
 * Ready/waiting (`Banners`, rendered into the stage's top overlay column, under the Repeat panel;
 * never recedes, U13), and the compact result after each pass (`AttemptResult`, spec
 * "Repeating passages": "After each attempt, show a compact result while preserving the score"; also
 * after a Wait run that reaches the end of the piece, U142), docked at the bottom of the stage, clear
 * of the passage the strip reviews (U97). The pill has no actions: they are in its details (U142).
 *
 * One disconnect notice at a time: while the piano input is gone, its banner shows and nothing
 * else about the disconnect does (no sound-status line for the lost output, no "Piano
 * disconnected" toast: `MidiService` skips it while Practice is on screen, U71); once the piano
 * is back every disconnect message goes away, including the attempt's "disconnected"
 * interruption (the footer's main button offers Resume / Start, user 2026-11-02). There is no
 * end-of-piece banner: the footer's main button offers Start.
 */
import type { ComponentChildren, RefObject } from 'preact'
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks'
import { MIC_DENIED } from '../../app/audio/micListener'
import { repeatedMistakeLine, type AttemptSummary, type SessionUi } from '../../app/session'
import { barsShortText } from '../../core/model/passage'
import type { ScoreModel } from '../../core/model/score'
import type { NamingSettings } from '../../core/model/settings'
import { Button } from '../../ui/controls'
import { useFadePresence, type FadePhase } from '../../ui/fade'
import { Icon, type IconName } from '../../ui/icons'
import notice from '../../ui/notice.module.css'
import { prefersReducedMotion } from '../../ui/motion'
import { formatSpeedPercent } from '../../ui/speed'
import { coverTopEdge } from '../../ui/TopEdge'
import { PeekFacts } from './ResultPeek'
import { memoryText, timingText, wrongText } from './format'
import {
  QUICK_FOLD_MS,
  joinMotion,
  panelOpening,
  pulledBy,
  screenOpening,
  startMotion,
  steerMotion,
  type MotionStep,
} from './resultMotion'
import styles from './practice.module.css'

export { QUICK_FOLD_MS } from './resultMotion'

/** The result card fades and rises in, fades and sinks out (CSS `.result[data-phase]` mirrors it). */
export const RESULT_FADE_MS = 220
/** Played past by the next pass (U101), it slides down out of view in this long (CSS mirrors it). */
export const RESULT_SLIDE_MS = 320

export interface BannersProps {
  readonly ui: SessionUi
  readonly onRestart: () => void
  readonly onResume: () => void
  readonly onConnection: () => void
}

export function Banners(p: BannersProps) {
  const { ui } = p
  // Play-through grades nothing and is never interrupted like an attempt (DECISIONS P12).
  const playing = ui.activity === 'playing'
  const r = playing ? null : ui.lastResult
  const interruption = !playing && ui.interruption && ui.interruption.reason !== 'disconnect' ? ui.interruption : null
  // Each status keeps its last words while it lifts away.
  const sound = useLast(ui.soundStatus && !ui.inputDisconnected ? ui.soundStatus : null)
  const mic = useLast(ui.micStatus || null)
  const stopped = useLast(interruption)
  const waiting = useLast(ui.waiting || null)
  return (
    <>
      <Banner
        show={ui.inputDisconnected}
        tone="warn"
        icon="plug"
        role="alert"
        testId="input-disconnected"
        title={msg('Piano disconnected')}
        detail={msg('Reconnect it to continue.')}
      >
        <Button variant="primary" class={styles.bannerAction} onClick={p.onConnection}>
          {msg('Connect piano')}
        </Button>
      </Banner>
      <Banner show={sound.on} icon="sound" title={sound.value ? msg(sound.value) : ''} />
      {mic.value === MIC_DENIED ? (
        <Banner
          show={mic.on}
          tone="error"
          icon="mic"
          testId="mic-status"
          title={msg('The microphone is blocked')}
          detail={msg('Allow it for this site, then press Start again.')}
        />
      ) : (
        <Banner show={mic.on} icon="mic" testId="mic-status" title={mic.value ? msg(mic.value) : ''} />
      )}
      <Banner
        show={stopped.on}
        tone="warn"
        icon="alert"
        testId="interruption"
        title={stopped.value ? msg(stopped.value.text) : ''}
      >
        <span class={styles.bannerActions}>
          {stopped.value?.canResume ? (
            <>
              <Button variant="primary" class={styles.bannerAction} onClick={p.onResume}>
                {msg('Resume from here')}
              </Button>
              <Button class={`${styles.bannerAction} ${styles.bannerQuiet}`} onClick={p.onRestart}>
                {msg('Restart')}
              </Button>
            </>
          ) : (
            <Button variant="primary" icon="restart" class={styles.bannerAction} onClick={p.onRestart}>
              {msg('Restart passage')}
            </Button>
          )}
        </span>
      </Banner>
      <Banner show={waiting.on} title={waiting.value ?? ''} />
      {/* Keep time counts in instead (`CountIn` over the stage): its clock never waits for a note. */}
      <Banner
        show={ui.phase === 'ready' && ui.activity === 'scored' && !r && ui.mode !== 'time'}
        tone="ready"
        icon="target"
        testId="ready"
        title={msg('Ready')}
        detail={msg('The clock starts with your first note.')}
      />
    </>
  )
}

/** The value while there is one, else the last one, so a leaving status keeps its words. */
function useLast<T>(value: T | null): { readonly on: boolean; readonly value: T | null } {
  const last = useRef<T | null>(value)
  if (value !== null) last.current = value
  return { on: value !== null, value: value ?? last.current }
}

/** How long a status takes to lift away (CSS `.banner[data-phase='leaving']` mirrors it). */
const BANNER_FADE_MS = 250

/**
 * One status over the score, in the brief capsule's form (the piano connecting): a small paper
 * capsule with the icon in a tinted round chip, a short title and a muted second line. It is as
 * wide as its words, never a full-width bar; an action is a small pill at its end. It drops in
 * from the top and lifts back out (translate and opacity), staying mounted while it leaves.
 */
function Banner(p: {
  readonly show: boolean
  readonly tone?: 'warn' | 'error' | 'ready'
  readonly icon?: IconName
  readonly role?: 'alert' | 'status'
  readonly testId?: string
  readonly title: string
  readonly detail?: string
  readonly children?: ComponentChildren
}) {
  const presence = useFadePresence(p.show, BANNER_FADE_MS)
  if (!presence.mounted) return null
  return (
    <div
      class={`glass glass-neutral ${notice.capsule} ${styles.banner}`}
      data-tone={p.tone}
      data-no-icon={p.icon ? undefined : true}
      data-phase={presence.phase}
      role={p.role ?? 'status'}
      data-testid={presence.phase === 'leaving' ? undefined : p.testId}
      inert={presence.phase === 'leaving' || undefined}
    >
      {p.icon ? (
        <span class={notice.chip}>
          <Icon name={p.icon} size={18} />
        </span>
      ) : null}
      <span class={`${notice.copy} ${styles.bannerText}`}>
        <span class={notice.title}>{p.title}</span>
        {p.detail ? <span class={notice.detail}>{p.detail}</span> : null}
      </span>
      {p.children}
    </div>
  )
}

/**
 * What the speed ladder did after an attempt, in one line ("Speed up: next at 65%" or
 * "Goal reached: 100%"), or null. `multiplier` is the current speed (the goal when done).
 */
export function ladderResultText(r: AttemptSummary, multiplier: number): string | null {
  const l = r.ladder
  if (!l) return null
  if (l.climbedTo !== undefined) return msg('Speed up: next at {0}', formatSpeedPercent(l.climbedTo))
  if (l.done) return msg('Goal reached: {0}', formatSpeedPercent(multiplier))
  if (l.held) return msg('Clean, with pauses: staying at {0}', formatSpeedPercent(multiplier))
  return null
}

/**
 * The result card's headline (U97): "Clean pass", else what kept the pass from being clean, the
 * first of: wrong notes ("2 wrong notes"), timing (Keep time); "Completed" otherwise. Help never
 * keeps a pass from being clean and is not mentioned (U144). In Memorize, where a peek does, it
 * counts the bars played from memory ("From memory", "5 of 8 bars from memory").
 */
export function resultTitle(r: AttemptSummary): string {
  const memory = memoryText(r)
  if (memory) return memory
  if (r.passed) return msg('Clean pass')
  if (r.wrongAttacks > 0) return wrongText(r.wrongAttacks)
  if (r.timing && r.timing.onTime < r.timing.groups) return msg('Timing slipped')
  return msg('Completed')
}

export interface AttemptResultProps {
  readonly ui: SessionUi
  /** The practiced score and the naming settings word a repeated mistake (P24) and the Loop action. */
  readonly model: Pick<ScoreModel, 'notes' | 'occurrences'>
  readonly naming: NamingSettings
  /**
   * What the expanded card holds (U99), rendered only while it is expanded; absent: no Details
   * control. Nothing in it may leave Practice. `actions`: what the card offers to do next, for its
   * place under the verdict (U142).
   */
  readonly details?: (r: AttemptSummary, actions: ComponentChildren) => ComponentChildren
  /**
   * What the pill shows of the card (`ResultPeek`, U142); absent: the pass's facts. `marked`: the pass
   * has something to correct; `idle`: nothing is being played, so its excerpt may be drawn.
   */
  readonly peek?: (r: AttemptSummary, state: { marked: boolean; idle: boolean }) => ComponentChildren
  /** Again. */
  readonly onRestart: () => void
  /** Outside Repeat, for a run with mistakes: loop its rough bars (U142); absent: no Loop action. */
  readonly onLoop?: () => void
  readonly onDismiss: () => void
  /** Leave an active spot drill and restore the previous passage and settings. */
  readonly onEndDrill?: () => void
  /**
   * The expanded result, held by the owner so a rotation that moves the dock (strip ↔ page)
   * keeps the card open; absent: the card holds it itself.
   */
  readonly expandedId?: string | null
  readonly onExpandedChange?: (id: string | null) => void
  /**
   * A phone-size screen (`usePhone`): the expanded result is the whole screen with its own header
   * (U99, 17 November 2026), not a card over the score.
   */
  readonly phone?: boolean
}

/** Space kept between the expanded tablet card and the top of the stage it may cover (px). */
export const DETAILS_MARGIN = 16
/** The expanded tablet card's details are at most this tall (px); its own list scrolls beyond. */
export const DETAILS_MAX_HEIGHT = 880
/** Shared duration of the result opening and its reverse. */
export const DETAILS_FOLD_MS = 420
/** The opening's easing (`--ease-standard`). */
const OPEN_EASING = 'cubic-bezier(0.4, 0, 0.2, 1)'
/** As far as the pill can be pulled up (px); the CSS keeps this much more of its peek out of sight. */
const RESULT_REACH_PX = 72
const RESULT_SWIPE_PX = 40
const RESULT_TAP_SLOP_PX = 10

/** The opening under way: its animations, and how to stop following the panel's contents. */
interface ResultMotion {
  readonly opening: ResultOpening
  readonly animations: Animation[]
  readonly unfollow: () => void
}

interface ResultOpening {
  readonly id: string
  readonly phone: boolean
  /** How far it was pulled up (px); `bounds` and `summaryTop` have it. */
  readonly pull: number
  /** The pill's rectangle and corner radius when it was tapped: the opening starts from them. */
  readonly bounds: DOMRect
  readonly radius: number
  /** The top of the summary in it (its badge and headline). */
  readonly summaryTop: number
}

/**
 * The result after a completed attempt (U97, revising U33), docked at the bottom of the stage: it
 * fades and rises in, keeps the last result while it fades out, and shows nothing while playing
 * through (P12). A tap or swipe up opens details above the pill. The dock keeps the same height
 * while it opens. A swipe down dismisses the result. A new result starts folded. Tap the pill or
 * press Escape to fold it again. On the next pass's first correct note, the pill folds and dims
 * (U101). A tap restores it to full strength. Playing past it slides it out of view.
 */
export function AttemptResult(p: AttemptResultProps) {
  const { ui } = p
  const r = ui.activity === 'playing' ? null : ui.lastResult
  // While it fades out, the card keeps showing the last result it had.
  const last = useRef<AttemptSummary | null>(r)
  if (r) last.current = r
  // Dimmed while the next pass plays (U101), until a tap brings this result back to full strength.
  const [restoredId, setRestoredId] = useState<string | null>(null)
  const lastDimmed = useRef(false)
  if (r) lastDimmed.current = ui.resultDimmed && restoredId !== r.id
  const dimmed = lastDimmed.current
  const exit = r ? null : ui.resultExit
  const shown = r ?? last.current
  // Whether it had something to correct when it came (its marks go with Start or a seek, U39).
  const marked = useRef<{ id: string; marked: boolean } | null>(null)
  if (r && marked.current?.id !== r.id)
    marked.current = { id: r.id, marked: r.wrongAttacks > 0 || (r.timing?.missed ?? 0) > 0 || ui.corrections > 0 }
  // The excerpt is drawn at rest: never while a pass is played or its count-in ends.
  const idle = !!r && ui.phase !== 'running' && !ui.resultDimmed && (ui.countIn === null || ui.countIn > 2)
  // A result that Repeat opening (its Loop action) sends away leaves as it was.
  const inRepeat = useRef(ui.repeat)
  if (r) inRepeat.current = ui.repeat
  // Worded here, on a render, never in the input path; it follows the naming settings live.
  const first = shown?.repeatedMistakes?.[0]
  const note = useMemo(
    () => (first ? repeatedMistakeLine(first, p.model, p.naming) : null),
    [first, p.model, p.naming, messageLanguage()],
  )
  // Expanded for one result only: a new pass (or none) folds it.
  const [ownId, setOwnId] = useState<string | null>(null)
  const expandedId = p.onExpandedChange ? (p.expandedId ?? null) : ownId
  const setExpandedId = p.onExpandedChange ?? setOwnId
  const expanded = !!r && expandedId === r.id && !!p.details
  // The next pass is under way: the details fold, quickly (the pill stays, dimmed).
  const [quickFold, setQuickFold] = useState(false)
  useEffect(() => {
    if (r && ui.resultDimmed && expandedId === r.id) {
      setQuickFold(true)
      setExpandedId(null)
    }
  }, [r?.id, ui.resultDimmed])
  useEffect(() => {
    if (expanded) setQuickFold(false)
  }, [expanded])
  const foldMs = quickFold ? QUICK_FOLD_MS : DETAILS_FOLD_MS
  // The details unfold and fold: they stay mounted while folding.
  const unfold = useFadePresence(expanded, foldMs)
  const presence = useFadePresence(!!r || unfold.mounted, ui.resultExit === 'played' ? RESULT_SLIDE_MS : RESULT_FADE_MS)
  const root = useRef<HTMLDivElement>(null)
  const toggleButton = useRef<HTMLButtonElement>(null)
  const phone = !!p.phone
  const [opening, setOpening] = useState<ResultOpening | null>(null)
  const [maxHeight, setMaxHeight] = useState<number | null>(null)
  // The room above the pill, measured once the card is laid out expanded (before the opening starts).
  useLayoutEffect(() => {
    const card = root.current
    if (expanded && unfold.mounted && !phone && card) setMaxHeight(availableHeight(card))
  }, [expanded, unfold.mounted, phone])

  useEffect(() => {
    if (!expanded) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      event.preventDefault()
      setExpandedId(null)
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [expanded])

  /** `pull`: how far the pill was pulled up when it was let go. */
  const toggle = (pull = 0) => {
    if (!r) return
    if (expanded) {
      setExpandedId(null)
      if (!phone) toggleButton.current?.focus({ preventScroll: true })
      return
    }
    if (unfold.mounted && opening?.id === r.id && opening.phone === phone) {
      setExpandedId(r.id)
      return
    }
    const pill = root.current
    const bounds = pill?.getBoundingClientRect()
    const row = pill?.querySelector(`.${styles.result}`)
    const radius = row ? parseFloat(getComputedStyle(row).borderBottomLeftRadius) : NaN
    setOpening(
      bounds && bounds.width > 0 && !prefersReducedMotion()
        ? {
            id: r.id,
            phone,
            pull,
            bounds: new DOMRect(bounds.x, bounds.y - pull, bounds.width, bounds.height + pull),
            radius: Number.isFinite(radius) ? radius : 22,
            summaryTop:
              (pill?.querySelector(`.${styles.resultSummary}`)?.getBoundingClientRect().top ?? bounds.top) - pull,
          }
        : null,
    )
    setMaxHeight(null)
    setExpandedId(r.id)
  }

  const restore = () => {
    if (r && dimmed) setRestoredId(r.id)
  }

  if (!presence.mounted || !shown) return null
  const actions = (
    <ResultChoices
      bars={shown.rough && p.onLoop ? barsShortText(p.model, shown.rough) : null}
      again={!inRepeat.current || (shown.targetReached && !ui.drill)}
      drill={ui.drill && p.onEndDrill ? ui.drill : null}
      goalReached={shown.targetReached}
      onLoop={p.onLoop}
      onAgain={p.onRestart}
      onEndDrill={p.onEndDrill}
    />
  )
  return (
    <ResultCard
      r={shown}
      note={note}
      phase={presence.phase}
      dimmed={dimmed}
      exit={exit}
      onRestore={restore}
      multiplier={ui.multiplier}
      goal={inRepeat.current ? ui.repeatTarget : null}
      drill={ui.drill}
      expanded={expanded}
      opening={shown.id === opening?.id && opening.phone === phone ? opening : null}
      // The tablet card's height is known: its opening can be laid out and started.
      measured={phone || maxHeight !== null}
      maxHeight={maxHeight ?? DETAILS_MAX_HEIGHT}
      foldMs={foldMs}
      rootRef={root}
      toggleRef={toggleButton}
      phone={phone}
      unfold={unfold.mounted ? unfold.phase : null}
      details={p.details && unfold.mounted ? p.details(shown, actions) : null}
      peek={
        p.details && shown.groupsTotal > 0
          ? (p.peek?.(shown, { marked: marked.current?.id === shown.id && marked.current.marked, idle }) ?? (
              <PeekFacts result={shown} goal={inRepeat.current ? ui.repeatTarget : null} marked={false} />
            ))
          : null
      }
      hasDetails={!!p.details}
      onToggle={toggle}
      onDismiss={p.onDismiss}
    />
  )
}

/**
 * What the expanded card offers to do next, one row under its verdict (U142): loop the run's rough
 * bars, go back from a spot drill (U168), and play it again. Nothing when there is none of them.
 */
function ResultChoices({
  bars,
  again,
  drill,
  goalReached,
  onLoop,
  onAgain,
  onEndDrill,
}: {
  /** The bars Loop loops ("9–12"), or null without it. */
  bars: string | null
  again: boolean
  /** The spot drill to leave, or null. */
  drill: SessionUi['drill']
  /** The drill's goal is reached: going back is the next step. */
  goalReached: boolean
  onLoop: (() => void) | undefined
  onAgain: () => void
  onEndDrill: (() => void) | undefined
}) {
  if (bars === null && !again && drill === null) return null
  const back = drill !== null && goalReached ? 'primary' : 'secondary'
  return (
    <div class={styles.resultChoices} data-testid="result-choices">
      {drill !== null ? (
        <Button variant={back} icon="back" data-testid="drill-back" data-variant={back} onClick={onEndDrill}>
          {msg('Back to {0}', drill.returnText)}
        </Button>
      ) : null}
      {bars !== null ? (
        <Button variant="primary" icon="repeat" data-testid="result-loop" onClick={onLoop}>
          {msg('Loop {0}', bars)}
        </Button>
      ) : null}
      {again ? (
        <Button variant={bars === null ? 'primary' : 'secondary'} icon="restart" onClick={onAgain}>
          {msg('Again')}
        </Button>
      ) : null}
    </div>
  )
}

/**
 * Height the tablet card's details may take above the pill: up to DETAILS_MARGIN under the top
 * of the stage (the score area), at most DETAILS_MAX_HEIGHT. (A phone shows the details full
 * screen: no height to measure.)
 */
function availableHeight(card: HTMLElement | null): number {
  if (!card || typeof window === 'undefined') return DETAILS_MAX_HEIGHT
  const top = card.getBoundingClientRect().top
  const screen = card.closest('[data-activity]')
  // The upright page's stage reaches on under the header (U193).
  const stageTop = Math.max(
    screen?.querySelector('[data-repeat-bounds]')?.getBoundingClientRect().top ?? 0,
    screen?.querySelector('[data-testid="practice-lid"]')?.getBoundingClientRect().bottom ?? 0,
  )
  const room = top - stageTop - DETAILS_MARGIN
  return Math.max(120, Math.min(DETAILS_MAX_HEIGHT, Math.round(room)))
}

/**
 * The details can replace their loading line while the card opens: what appears in `panel` then joins
 * the running motion at its point, so it never shows ahead of the clip. Returns how to stop.
 */
function followContents(panel: Element | null, steps: readonly MotionStep[], animations: Animation[]): () => void {
  const contents = panel ? Array.from(panel.children) : []
  const keyframes = steps.find((step) => contents.includes(step.target))?.keyframes
  if (!panel || !keyframes || typeof MutationObserver === 'undefined') return () => undefined
  const observer = new MutationObserver((records) => {
    for (const record of records)
      for (const node of Array.from(record.addedNodes)) {
        const reference = animations[0]
        if (!(node instanceof Element) || !reference) continue
        const joined = joinMotion(node, keyframes, reference, DETAILS_FOLD_MS, OPEN_EASING)
        if (joined) animations.push(joined)
      }
  })
  observer.observe(panel, { childList: true })
  return () => observer.disconnect()
}

/**
 * How far inside the panel's sides its contents begin: the smallest distance from either side of
 * `section` to the padded edge of any of `content` (0 for none, or for content without padding).
 */
function paddedInset(section: Element, content: readonly Element[]): number {
  const box = section.getBoundingClientRect()
  let inset = Infinity
  for (const el of content) {
    const r = el.getBoundingClientRect()
    const style = getComputedStyle(el)
    inset = Math.min(
      inset,
      r.left + parseFloat(style.paddingLeft) - box.left,
      box.right - r.right + parseFloat(style.paddingRight),
    )
  }
  return Number.isFinite(inset) ? Math.max(0, inset) : 0
}

const FOCUSABLE =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), summary, [tabindex]:not([tabindex="-1"])'

/**
 * Keeps keyboard focus inside the full-screen panel (a modal region while it covers the screen):
 * Tab wraps from the last control to the first and Shift+Tab the other way. Returns true when it
 * moved focus (the caller prevents the default).
 */
export function wrapTab(panel: HTMLElement, event: { shiftKey: boolean }, active: Element | null): boolean {
  const items = Array.from(panel.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((el) => !el.closest('[inert]'))
  if (items.length === 0) return false
  const first = items[0]!
  const last = items[items.length - 1]!
  if (event.shiftKey && (active === first || !panel.contains(active))) {
    last.focus()
    return true
  }
  if (!event.shiftKey && (active === last || !panel.contains(active))) {
    first.focus()
    return true
  }
  return false
}

/**
 * One slim row: a badge (a check for a clean pass, else the number of wrong notes), the headline
 * with the Repeat goal as dots, one status line (Keep time's timing, the streak, what the speed
 * ladder did, the goal reached), an optional second line (`note`: the latest pass's most repeated
 * mistake (P24), and Hide. No other action (U142): under it the pill shows the top of its card, fading
 * out (`ResultPeek`), and all of it opens the card.
 * The summary is one large expand control and stays in place when the details open above it.
 */
function ResultCard({
  r,
  note,
  phase,
  dimmed,
  exit,
  onRestore,
  multiplier,
  goal,
  drill,
  expanded,
  opening,
  measured,
  unfold,
  maxHeight,
  foldMs,
  rootRef,
  toggleRef,
  phone,
  details,
  peek,
  hasDetails,
  onToggle,
  onDismiss,
}: {
  r: AttemptSummary
  /** A repeated mistake, worded (P24), or null. */
  note: string | null
  phase: FadePhase
  /** The next pass is under way (U101): the pill recedes; a tap (or focus) brings it back. */
  dimmed: boolean
  /** How it leaves once gone: 'played' slides down out of view (U101), else it fades. */
  exit: 'played' | 'dismissed' | null
  onRestore: () => void
  multiplier: number
  /** The Repeat target ("until N clean") shown as dots, or null. */
  goal: number | null
  /** A spot drill is on (U168): its goal does not turn Repeat off. */
  drill: SessionUi['drill']
  expanded: boolean
  /** Where the pill was when it was tapped (null: no motion, as with reduced motion). */
  opening: ResultOpening | null
  /** The expanded layout is final (the tablet card's height is set): the opening may start. */
  measured: boolean
  /** The details while unfolded or folding (their fade phase), else null. */
  unfold: FadePhase | null
  maxHeight: number
  /** How long the current fold takes (a quick one when the next pass starts). */
  foldMs: number
  rootRef: RefObject<HTMLDivElement | null>
  toggleRef: RefObject<HTMLButtonElement | null>
  /** Phone-size screen: the expanded result is full screen with its own header. */
  phone: boolean
  details: ComponentChildren
  /** The top of the card, fading toward the pill's bottom edge (null: none). */
  peek: ComponentChildren
  hasDetails: boolean
  onToggle: (pull?: number) => void
  onDismiss: () => void
}) {
  const detailsId = useId()
  const panel = useRef<HTMLElement>(null)
  const hide = useRef<HTMLButtonElement>(null)
  // Full screen on a phone: the pill underneath is covered, so it is inert; focus moves into the
  // panel on opening and returns to the pill on closing; Tab stays inside.
  const full = phone && expanded
  const wasFull = useRef(false)
  const open = unfold !== null
  const row = useRef<HTMLDivElement>(null)
  const outline = useRef<HTMLDivElement>(null)
  const motion = useRef<ResultMotion | null>(null)
  // The pill grows into the card once the expanded layout is final; a fold (or a quick second tap)
  // plays the same motion from wherever it is (U130), faster when the next pass starts.
  useLayoutEffect(() => {
    const card = rootRef.current
    const closing = unfold === 'leaving'
    if (motion.current && (!open || motion.current.opening !== opening)) {
      motion.current.unfollow()
      for (const animation of motion.current.animations) animation.cancel()
      motion.current = null
    }
    if (!card || !open) return
    if (!motion.current && opening && measured && !closing) {
      const steps = openingSteps(card, opening)
      const animations = startMotion(steps, DETAILS_FOLD_MS, OPEN_EASING)
      motion.current = { opening, animations, unfollow: followContents(panel.current, steps, animations) }
    }
    if (motion.current) {
      steerMotion(motion.current.animations, closing, DETAILS_FOLD_MS / foldMs)
      return
    }
    // No pill to grow from (reduced motion): the details' own unfold, reversed from where it is.
    for (const animation of panel.current?.getAnimations?.() ?? []) {
      const reversing = animation.playbackRate < 0
      if ('animationName' in animation && closing !== reversing) animation.reverse()
    }
  }, [unfold, opening, measured, foldMs])
  useEffect(() => () => motion.current?.unfollow(), [])
  const openingSteps = (card: HTMLElement, from: ResultOpening): MotionStep[] => {
    const section = panel.current
    if (!section) return []
    // The contents (a phone's header and the details, or their loading line) fade in once the
    // growing clip is clear of their padding. Measured once, here.
    const content = Array.from(section.children)
    const inset = paddedInset(section, content)
    const summary = row.current?.querySelector(`.${styles.resultSummary}`) ?? null
    const peeked = row.current?.querySelector(`.${styles.resultWindow}`) ?? null
    const starts = [`.${styles.resultBadge}`, `.${styles.resultText}`].map((q) => summary?.querySelector(q))
    if (from.phone)
      return screenOpening(section, from.bounds, section.getBoundingClientRect(), from.radius, content, inset, peeked)
    const box = (row.current ?? card).getBoundingClientRect()
    const panelTop = section.getBoundingClientRect().top
    // The outline spans the expanded card, from the panel's top to the row's bottom.
    if (outline.current) outline.current.style.top = `${panelTop - box.top}px`
    return panelOpening(
      {
        card,
        panel: section,
        content,
        row: row.current,
        summary,
        start: starts.filter((el): el is Element => !!el),
        end: summary?.querySelector(`.${styles.resultActions}`) ?? null,
        peek: peeked,
        outline: Array.from(outline.current?.children ?? []),
      },
      from.bounds,
      box,
      panelTop,
      { height: window.innerHeight },
      inset,
      (summary?.getBoundingClientRect().top ?? box.top) - from.summaryTop,
    )
  }
  useLayoutEffect(() => {
    if (full && open) {
      hide.current?.focus({ preventScroll: true })
      wasFull.current = true
    } else if (!full && wasFull.current) {
      wasFull.current = false
      const active = document.activeElement
      if (!active || active === document.body || panel.current?.contains(active)) toggleRef.current?.focus()
    }
  }, [full, open])
  useEffect(() => {
    if (!full) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Tab' || !panel.current) return
      if (wrapTab(panel.current, event, document.activeElement)) event.preventDefault()
    }
    const onFocusIn = (event: FocusEvent) => {
      // The layout effect hands focus back to the pill as the panel closes.
      if (!wasFull.current) return
      const target = event.target as Node | null
      if (target && panel.current && !panel.current.contains(target)) hide.current?.focus()
    }
    document.addEventListener('keydown', onKey)
    document.addEventListener('focusin', onFocusIn)
    return () => {
      document.removeEventListener('keydown', onKey)
      document.removeEventListener('focusin', onFocusIn)
    }
  }, [full])
  const gesture = useRef<{ pointerId: number; x: number; y: number; dragging: boolean; pull: number } | null>(null)
  // The pill follows the finger, drawn without a render: up, more of its card comes into sight; down,
  // it goes along. Let go, it settles, opens or leaves from where it is.
  const follow = (dy: number): number => {
    const card = rootRef.current
    if (!card) return 0
    const pull = hasPreview ? pulledBy(-dy, RESULT_REACH_PX) : 0
    card.dataset['pulling'] = ''
    card.style.setProperty('--result-pull', `${-pull}px`)
    card.toggleAttribute('data-dropped', dy > 0)
    card.style.setProperty('--result-drop', `${Math.max(0, dy)}px`)
    return pull
  }
  /** Let go: `keep` where it is (it opens, or leaves, from there), else back to rest. */
  const letGo = (keep: boolean) => {
    const card = rootRef.current
    if (!card) return
    delete card.dataset['pulling']
    if (keep) return
    card.style.removeProperty('--result-pull')
    card.removeAttribute('data-dropped')
  }
  // Folded, the motion ends where it began, as high as the pill had been pulled: from there it settles.
  useLayoutEffect(() => {
    if (open) return
    rootRef.current?.getBoundingClientRect()
    letGo(false)
  }, [open, r.id])
  // After a drag, the click a mouse sends on release must not also toggle; a touch drag sends none,
  // so the flag lasts only until the next task and covers only the element the drag started on.
  const skipClick = useRef<Element | null>(null)
  const skipTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const clearSkip = () => {
    if (skipTimer.current !== null) clearTimeout(skipTimer.current)
    skipTimer.current = null
    skipClick.current = null
  }
  useEffect(() => clearSkip, [])
  // A phone's details cover the header: the status bar takes their color (U219).
  const covers = phone && open && unfold !== 'leaving'
  useEffect(() => (covers ? coverTopEdge('var(--bg-elevated)') : undefined), [covers])
  // The phone header takes swipes while the details below it scroll normally.
  const swipe = {
    onPointerDown(event: PointerEvent) {
      if (event.button !== 0 || !event.isPrimary || gesture.current) return
      clearSkip()
      const target = event.target as Element
      const button = target.closest('button')
      if (button && button !== toggleRef.current) return
      gesture.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY, dragging: false, pull: 0 }
      // Capture on the original target so a tap still clicks the native summary button.
      target.setPointerCapture?.(event.pointerId)
    },
    onPointerMove(event: PointerEvent) {
      const start = gesture.current
      if (!start || start.pointerId !== event.pointerId || open) return
      const dx = Math.abs(event.clientX - start.x)
      const dy = event.clientY - start.y
      if (!start.dragging) {
        if (Math.abs(dy) < RESULT_TAP_SLOP_PX || Math.abs(dy) <= dx * 1.2) return
        start.dragging = true
        onRestore()
      }
      start.pull = follow(dy)
    },
    onPointerUp(event: PointerEvent) {
      const start = gesture.current
      if (!start || start.pointerId !== event.pointerId) return
      gesture.current = null
      const dx = Math.abs(event.clientX - start.x)
      const dy = event.clientY - start.y
      const swiped = Math.abs(dy) >= RESULT_SWIPE_PX && Math.abs(dy) > dx * 1.2
      if (start.dragging) letGo(swiped && (dy > 0 || (!expanded && hasDetails)))
      // Pulled and brought back is no tap either.
      if (
        (start.dragging || Math.max(dx, Math.abs(dy)) >= RESULT_TAP_SLOP_PX) &&
        event.currentTarget instanceof Element
      ) {
        clearSkip()
        skipClick.current = event.currentTarget
        skipTimer.current = setTimeout(clearSkip, 0)
      }
      if (!swiped) return
      if (dy > 0) onDismiss()
      else if (!expanded && hasDetails) {
        onRestore()
        onToggle(start.pull)
      }
    },
    // Capture lost before the release (the element went away): no click follows this drag.
    onLostPointerCapture(event: PointerEvent) {
      if (gesture.current?.pointerId !== event.pointerId) return
      if (gesture.current.dragging) letGo(false)
      gesture.current = null
      clearSkip()
    },
    onPointerCancel(event: PointerEvent) {
      if (gesture.current?.pointerId === event.pointerId) {
        if (gesture.current.dragging) letGo(false)
        gesture.current = null
      }
      clearSkip()
    },
  }
  const timing = r.timing ? timingText(r.timing) : null
  const ladder = ladderResultText(r, multiplier)
  const dots = goal !== null && goal > 1 ? goal : null
  const filled = dots === null ? 0 : r.targetReached ? dots : Math.min(r.streak, dots)
  const tone = r.passed ? 'clean' : r.wrongAttacks > 0 ? 'wrong' : 'plain'
  const hasPreview = peek !== null
  // Grown from the pill, the peek stays a moment where it was and fades (under the panel on a phone).
  const ghost = open && !!opening
  const status = [
    timing ? (
      <span key="timing" data-testid="timing-result">
        {timing}
      </span>
    ) : null,
    r.streak > 1 ? <span key="streak">{msg('{0} clean in a row', r.streak)}</span> : null,
    ladder ? (
      <span key="ladder" data-testid="ladder-result">
        {ladder}
      </span>
    ) : null,
    r.targetReached && !drill ? <span key="goal">{msg('Goal reached. Repeat is off.')}</span> : null,
  ].filter((part) => part !== null)
  return (
    <div
      ref={rootRef}
      class={styles.resultCard}
      data-testid="attempt-result"
      data-passed={r.passed}
      data-tone={tone}
      data-phase={phase}
      data-expanded={open || undefined}
      data-preview={hasPreview || undefined}
      data-opening={(open && !!opening) || undefined}
      data-layout={phone ? 'screen' : 'panel'}
      data-dimmed={dimmed || undefined}
      data-exit={exit ?? undefined}
      style={{
        '--result-open-duration': `${DETAILS_FOLD_MS}ms`,
        '--result-details-max': `${maxHeight}px`,
        '--result-reach': `${RESULT_REACH_PX}px`,
        '--result-pill-width': opening ? `${opening.bounds.width}px` : undefined,
        '--result-pulled': opening ? `${opening.pull}px` : undefined,
      }}
      // Dimmed, the first tap only brings the pill back: its controls do not act on it.
      onClickCapture={(event) => {
        const dragged = skipClick.current
        if (dragged && event.detail > 0 && event.target instanceof Node && dragged.contains(event.target)) {
          clearSkip()
          event.preventDefault()
          event.stopPropagation()
          return
        }
        if (!dimmed) return
        event.preventDefault()
        event.stopPropagation()
        onRestore()
      }}
      onFocusIn={onRestore}
    >
      {unfold !== null ? (
        <section
          ref={panel}
          id={detailsId}
          class={styles.resultDetails}
          // A phone: the panel covers the whole screen, so it is a modal dialog (focus stays in it,
          // the rest is not reachable). A tablet: a plain labeled region over the score.
          role={phone ? 'dialog' : undefined}
          aria-modal={phone ? 'true' : undefined}
          aria-label={msg('Details of this pass')}
          inert={unfold === 'leaving' || undefined}
          data-testid="result-details"
          data-layout={phone ? 'screen' : 'panel'}
          data-tone={tone}
          data-phase={unfold}
        >
          {phone ? (
            <header class={`glass-bar glass-top ${styles.screenHeader}`} data-testid="result-screen-header" {...swipe}>
              <button
                ref={hide}
                type="button"
                class={styles.screenBack}
                aria-label={msg('Hide details')}
                title={msg('Hide details')}
                data-testid="result-details-hide"
                onClick={() => onToggle()}
              >
                <Icon name="down" size={24} />
              </button>
              <h2 class={styles.screenTitle}>
                <span>{resultTitle(r)}</span>
                {dots !== null ? (
                  <span
                    class={styles.resultGoal}
                    role="img"
                    aria-label={msg('{0} of {1} clean toward the goal', filled, dots)}
                  >
                    {Array.from({ length: dots }, (_, i) => (
                      <span key={i} class={styles.resultDot} data-on={i < filled || undefined} />
                    ))}
                  </span>
                ) : null}
              </h2>
              <button
                type="button"
                class={styles.resultIconButton}
                aria-label={msg('Hide result')}
                title={msg('Hide')}
                onClick={onDismiss}
              >
                <Icon name="close" size={20} />
              </button>
            </header>
          ) : null}
          {details}
        </section>
      ) : null}
      {open && opening && !phone ? (
        // The edges the growing card's clips cut, drawn while it grows (`resultMotion.ts`).
        <div ref={outline} class={styles.resultOutline} aria-hidden="true">
          {(['tl', 'tr', 'bl', 'br', 'l', 'r'] as const).map((edge) => (
            <span key={edge} data-edge={edge} />
          ))}
        </div>
      ) : null}
      <div
        ref={row}
        class={open || hasPreview ? styles.result : `glass glass-neutral ${styles.result}`}
        role="status"
        inert={full || phase === 'leaving' || undefined}
        data-expandable={hasDetails || undefined}
        {...swipe}
      >
        <div class={styles.resultSummary}>
          <span class={styles.resultBadge} aria-hidden="true">
            {tone === 'clean' ? (
              <Icon name="check" size={22} />
            ) : tone === 'wrong' ? (
              <span class={styles.resultCount}>{r.wrongAttacks > 99 ? '99+' : r.wrongAttacks}</span>
            ) : (
              <Icon name="restart" size={20} />
            )}
          </span>
          <div class={styles.resultText}>
            <p class={styles.resultTitle}>
              <span>{resultTitle(r)}</span>
              {dots !== null ? (
                <span
                  class={styles.resultGoal}
                  role="img"
                  aria-label={msg('{0} of {1} clean toward the goal', filled, dots)}
                >
                  {Array.from({ length: dots }, (_, i) => (
                    <span key={i} class={styles.resultDot} data-on={i < filled || undefined} />
                  ))}
                </span>
              ) : null}
            </p>
            {status.length ? (
              <p class={styles.resultStatus}>{status.flatMap((part, i) => (i ? [' · ', part] : [part]))}</p>
            ) : null}
            {note ? (
              <p class={styles.resultNote} data-testid="result-note">
                {note}
              </p>
            ) : null}
          </div>
          <div class={styles.resultActions}>
            {hasDetails ? (
              <button
                ref={toggleRef}
                type="button"
                class={open ? styles.resultDetailsButton : styles.resultSurface}
                aria-expanded={expanded}
                aria-controls={expanded ? detailsId : undefined}
                aria-label={expanded ? msg('Hide details') : msg('Show details of this pass')}
                title={expanded ? msg('Hide details') : undefined}
                data-testid="result-details-toggle"
                onClick={() => onToggle()}
              >
                {open ? (
                  <>
                    <Icon name="down" size={20} />
                    <span class={styles.resultDetailsLabel} aria-hidden="true">
                      {msg('Details')}
                    </span>
                  </>
                ) : (
                  <span class={styles.resultLift} aria-hidden="true">
                    <Icon name="up" size={24} />
                  </span>
                )}
              </button>
            ) : null}
            <button
              type="button"
              class={styles.resultIconButton}
              aria-label={msg('Hide result')}
              title={msg('Hide')}
              onClick={onDismiss}
            >
              <Icon name="close" size={20} />
            </button>
          </div>
        </div>
        {hasPreview && (!open || ghost) ? (
          <div class={styles.resultWindow} data-ghost={ghost || undefined} aria-hidden="true">
            <div class={`glass glass-neutral ${styles.resultSheet}`} />
            <div class={styles.resultFade}>
              <div class={styles.resultPeek} data-testid={open ? undefined : 'result-details-preview'}>
                {peek}
              </div>
            </div>
          </div>
        ) : null}
      </div>
    </div>
  )
}
