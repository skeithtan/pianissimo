import { settings } from '../../app/state'
import { importMessage } from '../../i18n/importMessage'
import { messageLanguage, msg } from '../../i18n/messages'
/**
 * Import summary (spec "MusicXML score import": selected piano parts, hand assignments,
 * numerical tempo, and any missing or unsupported information; the checks before scored
 * practice). The two things the user must settle — hands and tempo — come first; the score
 * check groups the individual findings in a grid.
 *
 * A duet supplies a piano picker with a shared excerpt (DECISIONS L16).
 */
import type { ComponentChildren } from 'preact'
import { useId, useState } from 'preact/hooks'
import { useFadePresence } from '../../ui/fade'
import { ImportDetails, Reveal, ScoreContents, TempoProfile } from './ReviewPanels'
import { ScoreChecks } from './ScoreChecks'
import review from './review.module.css'
import type { ImportSummary as Summary, SummaryVoice } from '../../core/import/summary'
import type { Hand, ScoreModel } from '../../core/model/score'
import { BeatUnitIcon } from '../../ui/BeatUnitIcon'
import { ImportNotice } from './ImportNotice'
import { Button, Segmented } from '../../ui/controls'
import { Icon } from '../../ui/icons'
import { formatBpm } from '../../ui/speed'
import {
  BEAT_UNIT_CHOICES,
  staffName,
  describeStaffUse,
  handLines,
  importIssues,
  parsePracticeBpm,
  type BeatUnitChoice,
  type ReviewDraft,
  type ReviewGate,
} from './review'
import { formatDiagnostic } from './format'
import styles from './library.module.css'
import importStyles from './import.module.css'

const HAND_OPTIONS = [
  { value: 'L', label: 'Left hand' },
  { value: 'R', label: 'Right hand' },
] as const

export function ImportSummaryView({
  model,
  summary,
  draft,
  gate,
  onDraft,
  tempoEntry = !summary.tempo.present,
  editHands = false,
  compact = false,
  children,
}: {
  model: ScoreModel
  summary: Summary
  draft: ReviewDraft
  gate: ReviewGate
  onDraft: (next: ReviewDraft) => void
  /** The practice tempo is typed here (no tempo in the score; also when reviewing a stored piece). */
  tempoEntry?: boolean
  /** Show every voice's hand control from the start (reviewing a stored piece, L5). */
  editHands?: boolean
  /** Import starts with the useful facts; the full report remains available on demand. */
  compact?: boolean
  children?: ComponentChildren
}) {
  const c = summary.counts
  const needsHands = !summary.handsConfirmed
  const assignedHands = handLines(summary.voices, draft.hands).filter((line) => line.notes > 0)
  const facts = <ScoreContents counts={c} />
  const hands = <HandsSection summary={summary} draft={draft} onDraft={onDraft} editHands={editHands} />
  const tempo = (
    <TempoSection model={model} summary={summary} draft={draft} gate={gate} onDraft={onDraft} tempoEntry={tempoEntry} />
  )
  return (
    <div class={styles.summary} data-compact={compact || undefined}>
      <header class={compact ? importStyles.masthead : styles.summaryHead}>
        <div>
          <h3>{summary.title}</h3>
          {summary.composer ? <p class={styles.composer}>{summary.composer}</p> : null}
          {children ? null : (
            <p class={styles.muted}>
              {summary.parts
                .map((p) => `${p.name} (${p.staffCount} ${p.staffCount === 1 ? msg('staff') : msg('staves')})`)
                .join(' + ')}
            </p>
          )}
        </div>
        {compact ? (
          <dl class={importStyles.overview}>
            {!needsHands ? (
              <div>
                <dt>{msg('Hands')}</dt>
                <dd>
                  {draft.duet ? (
                    <svg
                      width="26"
                      height="22"
                      viewBox="0 0 28 24"
                      fill="none"
                      stroke="currentColor"
                      stroke-width="1.8"
                      stroke-linecap="round"
                      aria-hidden="true"
                    >
                      <circle cx="10" cy="8" r="3.6" />
                      <path d="M3 20v-1a7 5 0 0 1 14 0v1M18 5a3.5 3.5 0 0 1 0 7m2 2c3 .5 5 2 5 5v1" />
                    </svg>
                  ) : (
                    <Icon name="hand" size={20} />
                  )}
                  {draft.duet
                    ? msg('Four hands')
                    : assignedHands.length === 2
                      ? msg('Both hands assigned')
                      : assignedHands[0]?.hand === 'R'
                        ? msg('Right hand assigned')
                        : msg('Left hand assigned')}
                </dd>
              </div>
            ) : null}
            <div>
              <dt>{msg('Bars')}</dt>
              <dd>
                <svg
                  width="22"
                  height="22"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="1.75"
                  stroke-linecap="round"
                  aria-hidden="true"
                >
                  <path d="M3 5v14M21 5v14M18 5v14M3 5h18M3 19h18" />
                  <path d="M3 8.5h15M3 12h15M3 15.5h15" stroke-width="1" />
                </svg>
                {c.measures === 1 ? msg('1 bar') : msg('{0} bars', c.measures)}
              </dd>
            </div>
            {!tempoEntry && summary.tempo.initial ? (
              <div title={msg('Tempo from the score')}>
                <dt>{msg('Tempo from the score')}</dt>
                <dd
                  class={importStyles.tempo}
                  aria-label={`${msg(summary.tempo.initial.beatUnitName)} = ${formatBpm(summary.tempo.initial.beatBpm)}`}
                >
                  <BeatUnitIcon unit={summary.tempo.initial.beatUnit} />
                  <span>= {formatBpm(summary.tempo.initial.beatBpm)}</span>
                </dd>
              </div>
            ) : null}
          </dl>
        ) : null}
      </header>
      {children}

      {compact ? (
        <>
          {summary.diagnostics.errors > 0 ? (
            <ImportNotice blocking title={msg('This score needs a correction before it can be added.')}>
              <ul>
                {summary.diagnostics.list
                  .filter((d) => d.severity === 'error')
                  .map((d, i) => (
                    <li key={i}>{formatDiagnostic(d, settings.value.naming)}</li>
                  ))}
              </ul>
            </ImportNotice>
          ) : null}
          {needsHands ? hands : null}
          {tempoEntry ? tempo : null}
          {gate.canSave && !children ? (
            <p class={importStyles.ready}>
              <Icon name="check" size={18} />
              {msg('Ready to open')}
            </p>
          ) : null}
          <ImportIssues summary={summary} />
          <ImportDetails>
            {!needsHands ? hands : null}
            {/* The header already gives a single tempo. */}
            {!tempoEntry && summary.tempo.segments > 1 ? tempo : null}
            {facts}
            <ScoreChecks summary={summary} compact />
          </ImportDetails>
        </>
      ) : (
        <>
          {facts}
          {hands}
          {tempo}
          <ScoreChecks summary={summary} />
        </>
      )}
    </div>
  )
}

/** Report anything that changes what the player can practice before the optional technical report. */
function ImportIssues({ summary }: { summary: Summary }) {
  const { warnings, unsupported, timingIssues, any } = importIssues(summary)
  if (!any) return null
  const bars = [...new Set(timingIssues.map((issue) => issue.bar))]
  const fermata = bars.length === 1 && timingIssues.every((issue) => issue.kind === 'fermata')
  return (
    <ImportNotice title={msg('Before you play')}>
      <ul>
        {unsupported.map((passage, i) => (
          <li key={`unsupported-${i}`}>
            <span class={importStyles.location}>
              {passage.bars.includes('–') ? msg('Bars') : msg('Bar')} {passage.bars}
            </span>
            {importMessage(passage.message)}
          </li>
        ))}
        {unsupported.length ? (
          <li>
            {unsupported.length === 1
              ? msg('You can view this passage, but it cannot be scored.')
              : msg('You can view these passages, but they cannot be scored.')}
          </li>
        ) : null}
        {fermata ? (
          <li>
            <span class={importStyles.location}>{msg('Bar {0}', bars[0]!)}</span>{' '}
            {msg(
              'Hold the fermata as long as you like. Pianissimo checks your notes and skips timing across the pause.',
            )}
          </li>
        ) : bars.length ? (
          <li>
            {msg(
              bars.length === 1
                ? 'Timing is not scored across the timing mark in bar {0}.'
                : 'Timing is not scored across the timing marks in bars {0}.',
              bars.join(', '),
            )}
          </li>
        ) : null}
        {warnings.map((warning, i) => (
          <li key={`warning-${i}`}>{formatDiagnostic(warning, settings.value.naming)}</li>
        ))}
      </ul>
    </ImportNotice>
  )
}

function StateTag({ ok, okText, needsText }: { ok: boolean; okText: string; needsText: string }) {
  return (
    <span class={styles.tag} data-tone={ok ? 'success' : 'warning'}>
      <Icon name={ok ? 'check' : 'alert'} size={14} />
      {ok ? okText : needsText}
    </span>
  )
}

function voiceTitle(v: SummaryVoice, multiPart: boolean): string {
  return multiPart ? msg('Voice {0} · {1}', v.voice, v.partName) : msg('Voice {0}', v.voice)
}

/** Draw the home and destination staves. The arrow shows direction, never a particular pitch. */
function StaffCrossing({
  voice: v,
  staffCount,
  multiPart,
}: {
  voice: SummaryVoice
  staffCount: number
  multiPart: boolean
}) {
  const away = Object.entries(v.notesPerStaff).filter(([staff, count]) => Number(staff) !== v.homeStaff && count > 0)
  const staves = [v.homeStaff, ...away.map(([staff]) => Number(staff))].sort((a, b) => a - b)
  const y = (staff: number) => 10 + staves.indexOf(staff) * 23
  const start = y(v.homeStaff)
  const bars = v.crossStaffBars
  return (
    <div class={review.crossing}>
      <svg viewBox={'0 0 62 ' + (staves.length * 23 - 3)} width="62" aria-hidden="true">
        {staves.map((staff) => (
          <path
            key={staff}
            d={[-8, -4, 0, 4, 8].map((offset) => 'M1 ' + (y(staff) + offset) + 'h60').join('')}
            stroke="currentColor"
            opacity=".36"
            stroke-width=".85"
          />
        ))}
        <ellipse cx="9" cy={start} rx="4.3" ry="3" fill="currentColor" />
        {away.map(([staff]) => {
          const end = y(Number(staff))
          return (
            <g key={staff}>
              <path
                d={'M15 ' + start + 'C30 ' + start + ' 29 ' + end + ' 44 ' + end + 'm-4 -4 4 4 -4 4'}
                stroke="currentColor"
                stroke-width="1.8"
                fill="none"
                stroke-linecap="round"
                stroke-linejoin="round"
              />
              <ellipse cx="54" cy={end} rx="4.3" ry="3" fill="currentColor" />
            </g>
          )
        })}
      </svg>
      <div>
        <strong>{voiceTitle(v, multiPart)}</strong>
        {away.map(([staff, count]) => (
          <span key={staff}>
            {msg(count === 1 ? '{0} note on {1}' : '{0} notes on {1}', count, staffName(Number(staff), staffCount))}
          </span>
        ))}
        <span class={review.bars} title={bars.join(', ')}>
          {bars.length === 1 ? msg('Bar') : msg('Bars')}
          {bars.slice(0, 6).map((b) => (
            <b key={b}>{b}</b>
          ))}
          {bars.length > 6 ? msg('…and {0} more', bars.length - 6) : null}
        </span>
      </div>
    </div>
  )
}

function HandsSection({
  summary,
  draft,
  onDraft,
  editHands,
}: {
  summary: Summary
  draft: ReviewDraft
  onDraft: (d: ReviewDraft) => void
  editHands: boolean
}) {
  const ambiguous = summary.voices.filter((v) => v.ambiguous)
  const multiPart = summary.parts.length > 1
  const staffCount = summary.counts.staves
  const crossStaff = summary.voices.filter((v) => v.crossStaffBars.length > 0 && !v.ambiguous)
  const [opened, setOpened] = useState(false)
  const expanded = !draft.handsConfirmed || editHands || opened
  const id = useId()
  const changed = summary.voices.some((v) => (draft.hands[v.key] ?? v.hand) !== v.hand)
  const setHand = (key: string, hand: Hand) => onDraft({ ...draft, hands: { ...draft.hands, [key]: hand } })
  const number = new Intl.NumberFormat(messageLanguage())
  const presence = useFadePresence(expanded, 300)
  return (
    <section class={review.hands} aria-labelledby="import-hands">
      <div class={review.heading}>
        <h4 id="import-hands">{msg('Hands')}</h4>
        {draft.handsConfirmed ? (
          <span class={review.origin}>
            <Icon name="check" size={14} />
            {changed ? msg('Hands reassigned') : msg('From the score')}
          </span>
        ) : null}
        {!draft.handsConfirmed ? (
          <StateTag ok={false} okText="" needsText={msg('Needs your confirmation')} />
        ) : !editHands ? (
          <button
            type="button"
            class={review.edit}
            aria-controls={id}
            aria-expanded={opened}
            onClick={() => setOpened(!opened)}
          >
            <Icon name={opened ? 'check' : 'pencil'} size={17} />
            {opened ? msg('Done') : msg('Change hands')}
          </button>
        ) : null}
      </div>
      {!draft.handsConfirmed ? (
        <p class={styles.muted}>
          {ambiguous.length === 1
            ? msg(
                'One voice has notes on both staves in similar numbers, so the file does not say which hand plays it. Choose a hand, then confirm.',
              )
            : msg(
                'Some voices have notes on both staves in similar numbers, so the file does not say which hand plays them. Choose a hand, then confirm.',
              )}
        </p>
      ) : null}
      <ul class={review.handPair} aria-label={msg('Hands')}>
        {handLines(summary.voices, draft.hands).map((line) => (
          <li key={line.hand} data-hand={line.hand}>
            <div class={review.handTitle}>
              <Icon name={line.hand === 'R' ? 'hand' : 'handLeft'} size={22} />
              <strong>{line.hand === 'R' ? msg('Right hand') : msg('Left hand')}</strong>
              <span>{msg(line.notes === 1 ? '{0} note' : '{0} notes', number.format(line.notes))}</span>
            </div>
            <span class={review.assigned} aria-live="polite">
              {line.voices ? line.voices[0]!.toUpperCase() + line.voices.slice(1) : msg('No voices')}
            </span>
            {crossStaff
              .filter((v) => (draft.hands[v.key] ?? v.hand) === line.hand)
              .map((v) => (
                <StaffCrossing key={v.key} voice={v} staffCount={staffCount} multiPart={multiPart} />
              ))}
          </li>
        ))}
      </ul>
      <Reveal open={expanded} id={id}>
        {expanded || presence.mounted ? (
          <ul class={review.voices}>
            {summary.voices.map((v) => (
              <li key={v.key} class={review.voice} data-hand={draft.hands[v.key] ?? v.hand}>
                <div>
                  <strong>{voiceTitle(v, multiPart)}</strong>
                  {v.ambiguous ? (
                    <span class={styles.tag} data-tone="warning">
                      {msg('Split between staves')}
                    </span>
                  ) : null}
                  <small>
                    {msg('Notes:')} {describeStaffUse(v.notesPerStaff, staffCount) || msg('none')}
                  </small>
                </div>
                <Segmented
                  compact
                  label={msg('Hand for {0}', voiceTitle(v, multiPart))}
                  value={draft.hands[v.key] ?? v.hand}
                  options={HAND_OPTIONS.map((o) => ({ ...o, label: msg(o.label) }))}
                  onChange={(hand) => setHand(v.key, hand)}
                />
              </li>
            ))}
          </ul>
        ) : null}
      </Reveal>
      {!draft.handsConfirmed ? (
        <Button variant="primary" icon="check" onClick={() => onDraft({ ...draft, handsConfirmed: true })}>
          {msg('Confirm hands')}
        </Button>
      ) : null}
    </section>
  )
}

function TempoSection({
  model,
  summary,
  draft,
  gate,
  onDraft,
  tempoEntry,
}: {
  model: ScoreModel
  summary: Summary
  draft: ReviewDraft
  gate: ReviewGate
  onDraft: (d: ReviewDraft) => void
  tempoEntry: boolean
}) {
  const t = summary.tempo
  if (!tempoEntry && t.present && t.initial) {
    return (
      <section aria-labelledby="import-tempo">
        <div class={review.heading}>
          <h4 id="import-tempo">{msg('Tempo')}</h4>
          <span class={review.origin}>
            <Icon name="check" size={14} />
            {msg('From the score')}
          </span>
        </div>
        <TempoProfile tempo={t} model={model} />
      </section>
    )
  }
  const error = gate.tempoError
  return (
    <section
      class={styles.section}
      data-state={typeof parsePracticeBpm(draft.bpmText) === 'string' ? 'needs' : 'ok'}
      aria-labelledby="import-tempo"
    >
      <div class={styles.sectionHead}>
        <h4 id="import-tempo">{msg('Practice tempo')}</h4>
        <StateTag
          ok={typeof parsePracticeBpm(draft.bpmText) !== 'string'}
          okText={msg('Tempo set')}
          needsText={msg('Required')}
        />
      </div>
      <p class={styles.muted}>
        {msg(
          'This score has no numerical tempo. Choose a tempo and beat unit to begin. You can adjust the speed in Practice.',
        )}
      </p>
      <div class={styles.tempoEntry}>
        <Segmented<BeatUnitChoice>
          compact
          label={msg('Beat unit')}
          value={draft.beatUnit}
          options={BEAT_UNIT_CHOICES.map((c) => ({ value: c.value, label: msg(c.label) }))}
          onChange={(beatUnit) => onDraft({ ...draft, beatUnit })}
        />
        <label class={styles.bpmRow}>
          <input
            type="text"
            inputMode="decimal"
            autoComplete="off"
            placeholder="80"
            value={draft.bpmText}
            aria-label={msg('Beats per minute')}
            aria-invalid={error ? 'true' : undefined}
            onInput={(e) => onDraft({ ...draft, bpmText: (e.currentTarget as HTMLInputElement).value })}
          />
          <span>{msg('beats per minute')}</span>
        </label>
        {error ? (
          <p class={styles.error} role="alert">
            {error}
          </p>
        ) : null}
      </div>
    </section>
  )
}
