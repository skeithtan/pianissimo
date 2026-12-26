import { messageLanguage, msg } from '../../i18n/messages'
/**
 * The contents of Progress (U148, U187; `ProgressSheet` loads them on the first opening), in three
 * sections: Work on next (the piece's suggestions, and their per-piece switch), The whole piece (a map
 * of its bars) and, folded, Past passes (the stored attempts of its current score version by
 * comparison context, RV1; help is not told apart, U144). Recordings
 * have their own sheet (U164). It starts nothing and opens no screen: what a suggestion's button does is
 * its caller's.
 */
import { useEffect, useId, useMemo, useRef, useState } from 'preact/hooks'
import type { Suggestion } from '../../core/history'
import { progressMap, type MapBar } from '../../core/history/progressMap'
import type { PianissimoStorage } from '../../core/storage'
import { Button } from '../../ui/controls'
import { Icon } from '../../ui/icons'
import { Reveal } from '../../ui/Reveal'
import { HistoryPanel } from '../results/HistoryPanel'
import { ScorecardPanel } from '../results/ScorecardPanel'
import { loadResultsData, type ResultsData } from '../results/data'
import { attemptText, cleanText, handsAndSpeed, modeText, whenText } from '../results/format'
import { deriveResults, passGroups, passageText, type PassGroup } from '../results/model'
import { PieceSuggestionsModel, SuggestionList } from '../shared/suggestions'
import type { PracticeTarget } from '../shared/suggestions/pieceSuggestions'
import { PassageDrawing } from '../shared/suggestions/PassageDrawing'
import type { ScoreModel } from '../../core/model/score'
import { ProgressMap, barTarget } from './ProgressMap'
import styles from './progress.module.css'

/** Contexts listed before "Show all". */
const INITIAL_GROUPS = 5
/** Bars offered while no suggestion is active. */
const SHAKY_BARS = 3

export interface ProgressPanelProps {
  readonly pieceId: string
  readonly storage: () => Promise<PianissimoStorage>
  /** Practice these bars. */
  readonly onPractice: (target: PracticeTarget) => void
  readonly onOpenSettings: () => void
}

export function ProgressPanel({ pieceId, storage, onPractice, onOpenSettings }: ProgressPanelProps) {
  const [score, setScore] = useState<Score | 'loading' | null>('loading')
  useEffect(() => {
    let live = true
    const load = async (): Promise<Score | null> => {
      const s = await storage()
      const [piece, history] = await Promise.all([s.getPiece(pieceId), s.loadPieceHistory(pieceId)])
      const pkg = piece ? await s.getPackage(piece.scoreVersionId) : undefined
      if (!piece || !pkg) return null
      const { occurrences } = pkg.model
      const flagged = history.suggestions.filter(
        (s) => s.status === 'active' && s.context.scoreVersionId === piece.scoreVersionId,
      )
      return {
        model: pkg.model,
        bars: progressMap(history, piece.scoreVersionId, occurrences),
        flagged: new Set(
          flagged.flatMap((s) => occurrences.slice(s.coreFrom, s.coreTo + 1).map((o) => o.sourceMeasure)),
        ),
      }
    }
    // Without it the panel is as it is for a piece whose score is missing: suggestions and passes.
    void load().then(
      (loaded) => live && setScore(loaded),
      () => live && setScore(null),
    )
    return () => {
      live = false
    }
  }, [pieceId, storage])
  const loaded = score === 'loading' ? null : score
  return (
    <div class={styles.panel}>
      <WorkOnNext
        pieceId={pieceId}
        storage={storage}
        score={loaded}
        onPractice={onPractice}
        onOpenSettings={onOpenSettings}
      />
      {score ? (
        <section class={styles.section} aria-labelledby="progress-map">
          <h3 id="progress-map">{msg('The whole piece')}</h3>
          {score === 'loading' ? (
            <p class={styles.muted}>{msg('Loading…')}</p>
          ) : (
            <ProgressMap {...score} onPractice={onPractice} />
          )}
        </section>
      ) : null}
      <PastPasses pieceId={pieceId} storage={storage} mapped={loaded?.bars.some((bar) => bar.passes > 0) ?? false} />
    </div>
  )
}

interface Score {
  readonly model: ScoreModel
  readonly bars: readonly MapBar[]
  /** Printed bars a stored suggestion is about: with no suggestion in the list, all put off with Not now. */
  readonly flagged: ReadonlySet<number>
}

function WorkOnNext({
  pieceId,
  storage,
  score,
  onPractice,
  onOpenSettings,
}: ProgressPanelProps & { score: Score | null }) {
  const suggestions = useMemo(
    () => new PieceSuggestionsModel({ getStorage: storage }, pieceId),
    [pieceId, storage, messageLanguage()],
  )
  const [error, setError] = useState(false)
  useEffect(() => {
    void suggestions.start()
    return () => suggestions.dispose()
  }, [suggestions])
  const state = suggestions.state.value
  if (state.status !== 'ready')
    return (
      <section class={styles.section} aria-labelledby="progress-next">
        <h3 id="progress-next">{msg('Work on next')}</h3>
        {state.status === 'loading' ? (
          <p class={styles.muted}>{msg('Loading…')}</p>
        ) : (
          <>
            <p class={styles.muted}>{state.message}</p>
            <div>
              <Button onClick={() => void suggestions.load()}>{msg('Retry')}</Button>
            </div>
          </>
        )}
      </section>
    )
  const off = state.globallyDisabled
  const shaky = score?.bars.filter((bar) => bar.mistakes > 0 && !score.flagged.has(bar.sourceMeasure)) ?? []
  const turn = (disabled: boolean) => {
    setError(false)
    suggestions.setDisabled(disabled).catch(() => setError(true))
  }
  return (
    <div class={styles.section}>
      <SuggestionList
        compact
        headingLevel={3}
        title={msg('Work on next')}
        suggestions={off ? [] : state.selection.active}
        improved={off ? [] : state.selection.improved}
        disabled={off || state.selection.disabled}
        onPractice={onPractice}
        onDismiss={(s) => suggestions.dismiss(s.id)}
        onDisableSuggestions={() => turn(true)}
        {...(off ? {} : { onEnableSuggestions: () => turn(false) })}
        disableLabel={msg('Turn off suggestions for this piece')}
        {...(score ? { renderPreview: (s: Suggestion) => <PassageDrawing suggestion={s} model={score.model} /> } : {})}
        {...(score && shaky.length > 0
          ? { nothing: <ShakyBars {...score} shaky={shaky} onPractice={onPractice} /> }
          : {})}
      />
      {off ? (
        <p class={styles.muted}>
          {msg('Suggested practice is switched off in Settings.')}{' '}
          <Button variant="ghost" onClick={onOpenSettings}>
            {msg('Open Settings')}
          </Button>
        </p>
      ) : null}
      {error ? <p role="alert">{msg('The suggestion preference could not be saved. Try again.')}</p> : null}
    </div>
  )
}

/**
 * With no suggestion to show, the bars the map marks with a mistake (U226): up to three, those wrong
 * most often, in the piece's order. Each is practiced as from the map.
 */
function ShakyBars({
  model,
  bars,
  flagged,
  shaky,
  onPractice,
}: Score & { shaky: readonly MapBar[] } & Pick<ProgressPanelProps, 'onPractice'>) {
  const id = useId()
  const shown = new Set([...shaky].sort((a, b) => b.mistakes - a.mistakes).slice(0, SHAKY_BARS))
  return (
    <>
      <p class={styles.muted} id={id}>
        {flagged.size > 0 || shaky.some((bar) => bar.mistakes > 1)
          ? msg('The latest mistakes were here:')
          : msg('No mistake has repeated yet. The latest ones were here:')}
      </p>
      <div class={styles.shaky} role="group" aria-labelledby={id}>
        {shaky
          .filter((bar) => shown.has(bar))
          .map((bar) => (
            <Button key={bar.sourceMeasure} onClick={() => onPractice(barTarget(bar, model, bars))}>
              {msg('Bar {0}', model.occurrences[bar.occ]!.number)}
            </Button>
          ))}
      </div>
    </>
  )
}

function PastPasses({
  pieceId,
  storage,
  mapped,
}: Pick<ProgressPanelProps, 'pieceId' | 'storage'> & {
  /** The map above shows passes, which this list may not have (U142). */
  mapped: boolean
}) {
  const [data, setData] = useState<ResultsData | 'loading' | 'error'>('loading')
  const [reload, setReload] = useState(0)
  const [all, setAll] = useState(false)
  const [open, setOpen] = useState<string | null>(null)
  const [unfolded, setUnfolded] = useState(false)
  useEffect(() => {
    let live = true
    setData('loading')
    storage()
      .then((s) => loadResultsData(s, { pieceId }))
      .then(
        (loaded) => live && setData(loaded.kind === 'ready' ? loaded.data : 'error'),
        () => live && setData('error'),
      )
    return () => {
      live = false
    }
  }, [pieceId, storage, reload])
  const groups = useMemo(() => (typeof data === 'object' ? passGroups(data.attempts) : []), [data])
  const shown = all ? groups : groups.slice(0, INITIAL_GROUPS)
  const passes = groups.reduce((n, group) => n + group.count, 0)
  return (
    <section class={styles.section} aria-labelledby="progress-passes">
      <h3 id="progress-passes">
        {groups.length === 0 ? (
          msg('Past passes')
        ) : (
          <button
            type="button"
            class={styles.fold}
            aria-expanded={unfolded}
            onClick={() => setUnfolded(!unfolded)}
            data-testid="past-passes"
          >
            <span>{msg('Past passes')}</span>
            <small>{passes}</small>
            <Icon name={unfolded ? 'up' : 'down'} size={18} />
          </button>
        )}
      </h3>
      {data === 'loading' ? (
        <p class={styles.muted}>{msg('Loading earlier passes…')}</p>
      ) : data === 'error' ? (
        <>
          <p class={styles.muted}>{msg('Earlier passes could not be loaded.')}</p>
          <div>
            <Button onClick={() => setReload((n) => n + 1)}>{msg('Retry')}</Button>
          </div>
        </>
      ) : groups.length === 0 ? (
        <p class={styles.muted}>
          {mapped
            ? msg(
                'Full passes count in the map above. Repeat a few bars, and each pass of them is listed here to compare.',
              )
            : msg('No passes yet.')}
        </p>
      ) : (
        <Reveal show={unfolded}>
          <ul class={styles.groups}>
            {shown.map((group) => {
              const key = group.results.contextKey
              return (
                <PassGroupRow
                  key={key}
                  group={group}
                  data={data}
                  open={open === key}
                  onToggle={() => setOpen((old) => (old === key ? null : key))}
                />
              )
            })}
          </ul>
          {groups.length > INITIAL_GROUPS ? (
            <div class={styles.more}>
              <Button variant="ghost" onClick={() => setAll(!all)}>
                {all ? msg('Show fewer') : msg('Show all {0}', groups.length)}
              </Button>
            </div>
          ) : null}
        </Reveal>
      )}
    </section>
  )
}

/** One comparison context: its bars and settings, how many passes, the best clean one and the last. */
function PassGroupRow({
  group,
  data,
  open,
  onToggle,
}: {
  group: PassGroup
  data: ResultsData
  open: boolean
  onToggle: () => void
}) {
  const { results, latest, count } = group
  const { labeler } = useMemo(() => deriveResults({ attempts: [], occurrences: data.occurrences }), [data])
  const bars = passageText(labeler, results.context, data.words)
  const best = results.cleanCompletions[0]
  return (
    <li class={styles.group} data-context={results.contextKey}>
      <button type="button" class={styles.summary} aria-expanded={open} onClick={onToggle}>
        <span class={styles.words}>
          <strong>{bars}</strong>
          <small>
            {modeText(results.context)} · {handsAndSpeed(results.context)}
          </small>
          <small>
            {count === 1 ? msg('1 pass') : msg('{0} passes', count)} ·{' '}
            {best ? msg('Best clean: {0}', cleanText(best)) : msg('No clean pass yet')}
          </small>
          <small>
            {msg('Last: {0}', whenText(latest.createdAt))} · {attemptText(latest)}
          </small>
        </span>
        <span class={styles.chevron} aria-hidden="true">
          <Icon name={open ? 'up' : 'down'} size={18} />
        </span>
      </button>
      <Reveal show={open}>
        <PassGroupDetail group={group} data={data} bars={bars} />
      </Reveal>
    </li>
  )
}

/** The context's history and, from a row of it, that pass's scorecard in its place. */
function PassGroupDetail({ group, data, bars }: { group: PassGroup; data: ResultsData; bars: string }) {
  const [selected, setSelected] = useState<string | null>(null)
  const last = useRef<string | null>(null)
  const root = useRef<HTMLDivElement>(null)
  const shown = useMemo(
    () =>
      selected === null
        ? null
        : deriveResults({ attempts: data.attempts, occurrences: data.occurrences, attemptId: selected }),
    [data, selected],
  )
  // Focus follows what is shown: the way back, then the row it came from.
  useEffect(() => {
    const target = selected === null ? last.current && `[data-attempt="${last.current}"]` : 'button'
    if (target) root.current?.querySelector<HTMLElement>(target)?.focus()
    last.current = selected
  }, [selected])
  return (
    <div class={styles.detail} ref={root}>
      {shown?.attempt && shown.scorecard ? (
        <>
          <div>
            <Button icon="back" onClick={() => setSelected(null)}>
              {msg('Back to these passes')}
            </Button>
          </div>
          <ScorecardPanel
            attempt={shown.attempt}
            scorecard={shown.scorecard}
            isLatest={shown.attempt.id === group.latest.id}
          />
        </>
      ) : null}
      {/* Kept, so that coming back finds it as it was left. */}
      <div hidden={selected !== null}>
        <HistoryPanel
          history={group.results}
          contextText={`${bars} · ${handsAndSpeed(group.results.context)}`}
          selectedId={null}
          onSelect={setSelected}
        />
      </div>
    </div>
  )
}
