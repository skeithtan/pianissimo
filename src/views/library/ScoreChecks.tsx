import type { ComponentChildren } from 'preact'
import { useId, useState } from 'preact/hooks'
import { settings } from '../../app/state'
import type { ImportSummary as Summary } from '../../core/import/summary'
import { importMessage } from '../../i18n/importMessage'
import { msg } from '../../i18n/messages'
import { Icon } from '../../ui/icons'
import { formatDiagnostic } from './format'
import { importIssues } from './review'
import { Reveal } from './ReviewPanels'
import styles from './library.module.css'
import review from './review.module.css'

type CheckKind = 'errors' | 'unsupported' | 'timing' | 'ottava' | 'rolls' | 'repeats' | 'changes' | 'warnings' | 'info'

function CheckMark({ kind }: { kind: CheckKind }) {
  if (kind === 'info') return <Icon name="info" size={24} />
  if (kind === 'errors' || kind === 'warnings') return <Icon name="alert" size={24} />
  return (
    <svg
      width="30"
      height="26"
      viewBox="0 0 32 28"
      stroke="currentColor"
      fill="none"
      stroke-width="1.8"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
    >
      {kind === 'timing' ? (
        <>
          <path d="M3 19a13 13 0 0 1 26 0C25 6 7 6 3 19Z" fill="currentColor" stroke-width=".8" />
          <circle cx="16" cy="17.5" r="3.1" fill="currentColor" stroke="none" />
        </>
      ) : kind === 'repeats' ? (
        <>
          <path d="M8 4v20" stroke-width="4" />
          <path d="M13 4v20" />
          <path d="M3 4h26M3 9h26M3 14h26M3 19h26M3 24h26" stroke-width=".85" opacity=".55" />
          <g fill="currentColor" stroke="none">
            <circle cx="19" cy="11.5" r="1.8" />
            <circle cx="19" cy="16.5" r="1.8" />
          </g>
        </>
      ) : kind === 'ottava' ? (
        <>
          <path d="M5 25h5m4 0h5m4 0h6v-5" stroke-width="1.4" />
          <path d="M4 15c0-4 9-5 9-9 0-5-8-4-8 0 0 5 9 5 9 9 0 6-10 6-10 0Zm13-5 2 7 4-7m7 0-2 7m1-6c-4-3-7 7-4 6 1 0 2-1 3-3" />
        </>
      ) : kind === 'rolls' ? (
        <>
          <path d="M9 2c-7 6 4 5-2 11s4 6-2 12M23 20V3" />
          {[9, 15, 21].map((y) => (
            <ellipse
              key={y}
              cx="19.5"
              cy={y}
              rx="4.3"
              ry="2.55"
              transform={'rotate(-18 19.5 ' + y + ')'}
              stroke="none"
              fill="currentColor"
            />
          ))}
        </>
      ) : kind === 'changes' ? (
        <path d="M12 5v19M20 3v19M7 12l18-5M7 20l18-5" stroke-width="2.2" />
      ) : (
        <>
          <path d="M3 4h26M3 9h26M3 14h26M3 19h26M3 24h26" stroke-width="1.3" opacity=".55" />
          <path d="M5 4v20M27 4v20M10 18l12-8" stroke-width="2" />
        </>
      )}
    </svg>
  )
}

function Check({
  kind,
  title,
  counts,
  tone,
  children,
  selected,
  select,
}: {
  kind: CheckKind
  title: string
  counts: Record<CheckKind, number>
  tone?: 'warning' | 'danger'
  selected: CheckKind | null
  select: (value: CheckKind | null) => void
  children: ComponentChildren
}) {
  const open = selected === kind
  const id = useId()
  const count = counts[kind]
  if (!count) return null
  return (
    <>
      <button
        type="button"
        class={review.check}
        aria-expanded={open}
        aria-controls={id}
        onClick={() => select(open ? null : kind)}
        data-tone={tone}
      >
        <span class={review.checkName}>{title}</span>
        <span class={review.mark}>
          <CheckMark kind={kind} />
        </span>
        <span class={review.total}>{count}</span>
        <Icon name="down" size={16} />
      </button>
      <Reveal id={id} open={open}>
        <div class={review.report} data-tone={tone} role="region" aria-label={title}>
          {children}
        </div>
      </Reveal>
    </>
  )
}

/** `compact`: the import review already lists errors, warnings, unsupported passages and timing above. */
export function ScoreChecks({ summary, compact = false }: { summary: Summary; compact?: boolean }) {
  const [selected, select] = useState<CheckKind | null>(null)
  const d = summary.diagnostics
  const errors = d.list.filter((x) => x.severity === 'error')
  const { warnings } = importIssues(summary)
  // Hand assignments can change here. Their diagrams already show the current
  // staff crossings, whereas the importer's original wording is fixed.
  const infos = d.list.filter((x) => x.severity === 'info' && x.code !== 'hand-cross-staff')
  // List each distinct timing note once per printed bar across parts and passes.
  const timing = [...new Map(summary.timingIssues.map((t) => [JSON.stringify([t.bar, t.kind, t.text]), t])).values()]
  const r = summary.repeats
  const ch = summary.changes
  // The missing tempo and hand confirmation already have their own controls.
  const counts = {
    errors: compact ? 0 : errors.length,
    warnings: compact ? 0 : warnings.length,
    unsupported: compact ? 0 : summary.unsupported.length,
    timing: compact ? 0 : timing.length,
    ottava: summary.ottavas.length,
    rolls: summary.rolls.length,
    repeats: r.repeatedBars.length,
    changes: ch.keys + ch.meters + ch.clefs,
    info: infos.length,
  }
  const size = Object.values(counts).filter(Boolean).length
  if (!size) return null
  const controls = { selected, select, counts }
  const columns = size === 5 || size === 6 || size === 9 ? 3 : Math.min(size, 4)
  return (
    <section class={review.checks} aria-labelledby="import-checks" style={{ '--columns': columns }} data-size={size}>
      <h4 id="import-checks">{msg('Score check')}</h4>
      <Check {...controls} kind="errors" title={msg('Errors')} tone="danger">
        <ul>
          {errors.map((x, i) => (
            <li key={i}>{formatDiagnostic(x, settings.value.naming)}</li>
          ))}
        </ul>
      </Check>
      <Check {...controls} kind="warnings" title={msg('Warnings')} tone="warning">
        <ul>
          {warnings.map((x, i) => (
            <li key={i}>{formatDiagnostic(x, settings.value.naming)}</li>
          ))}
        </ul>
      </Check>
      <Check {...controls} kind="unsupported" title={msg('Unsupported passages')} tone="warning">
        <>
          <p class={styles.muted}>
            {msg('You can view these bars, but they are left out of scored practice. No notes are dropped.')}
          </p>
          <ul>
            {summary.unsupported.map((u, i) => (
              <li key={i}>
                {u.bars.includes('–') ? msg('Bars') : msg('Bar')} {u.bars}: {importMessage(u.message)}
              </li>
            ))}
          </ul>
        </>
      </Check>
      <Check {...controls} kind="timing" title={msg('Timing issues')} tone="warning">
        <>
          <p class={styles.muted}>
            {msg('Fermatas, rit. and similar marks have no exact duration, so timing is not scored across them.')}
          </p>
          <ul>
            {timing.map((t, i) => (
              <li key={i}>
                {msg('Bar')} {t.bar}: {importMessage(t.text)}
              </li>
            ))}
          </ul>
        </>
      </Check>
      <Check {...controls} kind="ottava" title={msg('Ottava lines')}>
        <ul>
          {summary.ottavas.map((o) => (
            <li key={o.index}>
              {msg(
                o.staff === 0 ? '{0} on the upper staff, {1} ({2})' : '{0} on the lower staff, {1} ({2})',
                o.label,
                o.fromBar === o.toBar ? msg('bar {0}', o.fromBar) : msg('bars {0}–{1}', o.fromBar, o.toBar),
                msg(o.notes === 1 ? '{0} note' : '{0} notes', o.notes),
              )}
            </li>
          ))}
        </ul>
      </Check>
      <Check {...controls} kind="rolls" title={msg('Rolled chords')}>
        <ul>
          {summary.rolls.map((g) => (
            <li key={g.index}>
              {msg('Bar')} {g.bar}: {g.pitches} {msg('notes, rolled')} {msg(g.direction)}
              {g.directionDefaulted ? msg(' (direction not marked)') : ''}
              {g.crossStaff ? msg(', across both staves') : ''}
            </li>
          ))}
        </ul>
      </Check>
      <Check {...controls} kind="repeats" title={msg('Repeats')}>
        <>
          <p class={styles.muted}>
            {msg('{0} bars repeat', r.repeatedBars.length)}
            {' · '}
            {msg('Repeats are played out in order. A repeated bar shows as, for example, “12 (pass 2)”.')}
          </p>
          <ul>
            {r.repeatedBars.slice(0, 12).map((b) => (
              <li key={b.bar}>
                {msg('Bar')} {b.bar}: {b.passes} {msg('passes')}
              </li>
            ))}
            {r.repeatedBars.length > 12 ? <li>{msg('…and {0} more', r.repeatedBars.length - 12)}</li> : null}
          </ul>
          {r.endings.length ? (
            <p class={styles.muted}>
              {msg('Endings:')} {r.endings.join(', ')}
            </p>
          ) : null}
        </>
      </Check>
      <Check {...controls} kind="changes" title={msg('Key, meter and clef changes')}>
        <ul>
          {ch.keys ? (
            <li>
              {msg('Key changes:')} {ch.keys}
            </li>
          ) : null}
          {ch.meters ? (
            <li>
              {msg('Meter changes:')} {ch.meters}
            </li>
          ) : null}
          {ch.clefs ? (
            <li>
              {msg('Clef changes:')} {ch.clefs}
            </li>
          ) : null}
        </ul>
      </Check>
      <Check {...controls} kind="info" title={msg('Notes from the importer')}>
        <ul>
          {infos.map((x, i) => (
            <li key={i}>{formatDiagnostic(x, settings.value.naming)}</li>
          ))}
        </ul>
      </Check>
    </section>
  )
}
