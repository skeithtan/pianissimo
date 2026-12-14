import type { ComponentChildren } from 'preact'
import { useId, useState } from 'preact/hooks'
import type { ImportSummary, SummaryTempo } from '../../core/import/summary'
import type { ScoreModel } from '../../core/model/score'
import { toNumber } from '../../core/music/rational'
import { QUARTER } from '../../core/music/tempo'
import { messageLanguage, msg } from '../../i18n/messages'
import { BeatUnitIcon } from '../../ui/BeatUnitIcon'
import { Icon } from '../../ui/icons'
import { prefersReducedMotion } from '../../ui/motion'
import { formatBpm } from '../../ui/speed'
import shared from './library.module.css'
import sheet from './import.module.css'
import styles from './review.module.css'

/** Grid tracks interpolate from their current size even when a second tap reverses the motion.
 * Closing immediately takes the controls out of the focus order. */
export function Reveal({ id, open, children }: { id: string; open: boolean; children: ComponentChildren }) {
  return (
    <div
      id={id}
      class={styles.reveal}
      inert={!open}
      aria-hidden={!open}
      data-open={open}
      onTransitionEnd={(event) => {
        const el = event.currentTarget
        const reduced = prefersReducedMotion()
        if (!open || event.target !== el || event.propertyName !== (reduced ? 'opacity' : 'grid-template-rows')) return
        // At the bottom of the sheet the sticky buttons can hide the entire new panel.
        const footer = el.closest('dialog')?.querySelector('.' + shared.footer)
        if (!footer) return
        const rect = el.getBoundingClientRect()
        const overlap = rect.top + Math.min(264, rect.height) + 12 - footer.getBoundingClientRect().top
        if (overlap > 0)
          footer.parentElement?.parentElement?.scrollBy?.({
            top: overlap,
            behavior: reduced ? 'auto' : 'smooth',
          })
      }}
    >
      <div>{children}</div>
    </div>
  )
}

export function ImportDetails({ children }: { children: ComponentChildren }) {
  const [open, setOpen] = useState(true)
  const id = useId()
  return (
    <div class={sheet.details}>
      <button type="button" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
        <Icon name="list" size={20} />
        <span>{msg('Import details')}</span>
        <Icon name="forward" size={17} />
      </button>
      <Reveal id={id} open={open}>
        <div class={sheet.detailsBody}>{children}</div>
      </Reveal>
    </div>
  )
}

export function ScoreContents({ counts: c }: { counts: ImportSummary['counts'] }) {
  const number = new Intl.NumberFormat(messageLanguage())
  const contents: [string, number][] = [
    [msg('Bars'), c.measures],
    [msg('Notes'), c.performedNotes],
    [msg('Chords'), c.chords],
    [msg('Voices'), c.voices],
    [msg('Ties'), c.tiedContinuations],
    [msg('Tuplet notes'), c.tupletNotes],
    [msg('Pedal marks'), c.pedalMarks],
    [msg('Dynamics'), c.dynamicMarks],
    [msg('Grace notes'), c.graceNotes],
    [msg('Cue notes (not played)'), c.cueNotes],
  ]
  const rows = contents.filter(([, total]) => total > 0)
  const id = useId()
  return (
    <section class={styles.statistics}>
      <div class={styles.heading}>
        <h4 id={id}>{msg('Score contents')}</h4>
        {c.occurrences !== c.measures ? (
          <span class={styles.repeats}>
            <Icon name="repeat" size={16} />
            {msg('{0} bars with repeats', number.format(c.occurrences))}
          </span>
        ) : null}
      </div>
      <dl class={styles.counts} aria-labelledby={id} style={{ '--rows': Math.ceil(rows.length / 2) }}>
        {rows.map(([name, total]) => (
          <div key={name}>
            <dt>{name}</dt>
            <dd>{number.format(total)}</dd>
          </div>
        ))}
      </dl>
    </section>
  )
}

/** An exact step at each tempo change, using score positions including repeats.
 * Normalize to quarter notes so a change in beat unit alone doesn't look like a jump. */
export function TempoProfile({ model, tempo: t }: { model: ScoreModel; tempo: SummaryTempo }) {
  const changes = t.segments - 1
  const start = t.initial!
  const low = t.minQuarterBpm ?? start.quarterBpm
  const high = t.maxQuarterBpm ?? start.quarterBpm
  const total = toNumber(model.totalDuration) || 1
  const gradient = useId()
  const path =
    model.tempo.segments
      .map((seg, i) => {
        const x = (1000 * toNumber(seg.start)) / total
        const y = high > low ? 6 + (48 * (high - seg.quarterBpm)) / (high - low) : 30
        return i ? 'H' + x.toFixed(2) + 'V' + y.toFixed(2) : 'M0 ' + y.toFixed(2)
      })
      .join('') + 'H1000'
  const range = msg(
    '{0} tempo change{1} (quarter note {2}–{3} per minute).',
    changes,
    changes === 1 ? '' : 's',
    formatBpm(low),
    formatBpm(high),
  )
  return (
    <div class={styles.tempo}>
      <div class={styles.speed}>
        <strong>
          <BeatUnitIcon unit={start.beatUnit} />= {formatBpm(start.beatBpm)}
        </strong>
        <span>
          {changes
            ? changes === 1
              ? msg('1 tempo change')
              : msg('{0} tempo changes', changes)
            : msg('One tempo throughout.')}
        </span>
      </div>
      {changes > 0 ? (
        <div class={styles.profile} role="img" aria-label={range}>
          <svg viewBox="0 0 1000 60" fill="none" preserveAspectRatio="none" aria-hidden="true">
            <defs>
              <linearGradient id={gradient} x1="0" x2="0" y1="0" y2="1">
                <stop stop-color="currentColor" stop-opacity=".24" />
                <stop offset="1" stop-color="currentColor" stop-opacity=".025" />
              </linearGradient>
            </defs>
            <path d={path + 'V60H0Z'} fill={'url(#' + gradient + ')'} />
            <path
              d={path}
              stroke="currentColor"
              vector-effect="non-scaling-stroke"
              stroke-linejoin="round"
              stroke-width="2"
            />
          </svg>
          <div aria-hidden="true">
            <span>
              <BeatUnitIcon unit={QUARTER} />
              {formatBpm(high)}
            </span>
            {high !== low ? (
              <span>
                <BeatUnitIcon unit={QUARTER} />
                {formatBpm(low)}
              </span>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  )
}
