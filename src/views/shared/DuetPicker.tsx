import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks'
import { settings } from '../../app/state'
import { pianoForStaff, type DuetSelection, type PerformedNote, type ScoreModel } from '../../core/model/score'
import { eq } from '../../core/music/rational'
import { formatSpelling } from '../../core/naming/spelling-text'
import { msg } from '../../i18n/messages'
import type { PianoPreview } from '../../render/osmd/duetPreview'
import { ScoreOverview, type OverviewPositionSource } from '../../ui/ScoreOverview'
import { overviewNotes } from '../../ui/noteDrawing'
import { overviewMeasures, occAtPosition, type OverviewMeasure } from '../../ui/overviewMath'
import { useDuetPlayback } from './useDuetPlayback'
import { Toggle } from '../../ui/controls'
import { Icon } from '../../ui/icons'
import styles from './DuetPicker.module.css'

interface PickerProps {
  readonly model: ScoreModel
  readonly renderXml: string
  readonly value: DuetSelection
  readonly onChange: (choice: DuetSelection) => void
  readonly followingMic?: boolean
  readonly importing?: boolean
  readonly active: boolean
  readonly onPreview?: () => void
}

// Skip introductory rests and doubled phrases when there is a more useful bar to compare.
function comparisonBar(model: ScoreModel): number {
  let first = -1
  let shared = -1
  let i = 0
  while (i < model.notes.length) {
    const occ = model.notes[i]!.occ
    const upper: PerformedNote[] = []
    const lower: PerformedNote[] = []
    while (i < model.notes.length && model.notes[i]!.occ === occ) {
      const n = model.notes[i++]!
      if (n.grace || n.cue || n.tieContinuation) continue
      if (first < 0) first = occ
      if (pianoForStaff(n.staff) === 1) upper.push(n)
      else lower.push(n)
    }
    if (!upper.length || !lower.length) continue
    if (shared < 0) shared = occ
    if (
      upper.length !== lower.length ||
      upper.some((n, j) => {
        const other = lower[j]!
        return n.midi !== other.midi || !eq(n.onset, other.onset) || !eq(n.duration, other.duration)
      })
    )
      return occ
  }
  return shared >= 0 ? shared : Math.max(0, first)
}

// Keep each printed range contiguous even where a repeat jumps back or skips an ending.
function passageLength(model: ScoreModel, occ: number) {
  const first = model.occurrences[occ]!
  let count = 1
  while (count < 4) {
    const next = model.occurrences[occ + count]
    if (!next || next.pass !== first.pass || next.sourceMeasure !== first.sourceMeasure + count) break
    count++
  }
  return count
}

type Line = { occ: number; width: number; count: number; pair?: readonly PianoPreview[] }

/** Keep only the visible system and, while hearing it, the next one.
 * A page turn can then swap both pianos together without a blank frame. */
function useExcerpt(
  renderXml: string,
  model: ScoreModel,
  measures: readonly OverviewMeasure[],
  occ: number,
  playing: boolean,
) {
  const box = useRef<HTMLSpanElement>(null)
  const [width, setWidth] = useState(0)
  useLayoutEffect(() => {
    if (!box.current || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setWidth(Math.round(entry.contentRect.width))
    })
    observer.observe(box.current)
    return () => observer.disconnect()
  }, [])
  const [pages, setPages] = useState<Line[]>([])
  const source = useMemo(() => {
    let read: ((occ: number, count: number) => string) | undefined
    return async (bar: number, count: number, available: number, signal: AbortSignal) => {
      const { previewSource, engraveExcerpt } = await import('../../render/osmd/duetPreview')
      signal.throwIfAborted()
      read ??= previewSource(renderXml)
      return engraveExcerpt(read(bar, count), measures.slice(bar, bar + count), available, signal)
    }
  }, [renderXml, measures])
  const current = pages.find((page) => page.occ === occ && page.width === width)
  useEffect(() => {
    if (!width || (current && !playing)) return
    const bar = occ + (current?.count ?? 0)
    if (bar >= measures.length || pages.some((page) => page.occ === bar && page.width === width)) return
    const controller = new AbortController()
    const frame = requestAnimationFrame(() => {
      void source(bar, passageLength(model, bar), width, controller.signal)
        .catch(() => ({ count: 1 })) // Pitch names remain available when notation fails.
        .then((result) => {
          if (controller.signal.aborted) return
          const page = { occ: bar, width, ...result }
          setPages(current ? [current, page] : [page])
        })
    })
    return () => {
      cancelAnimationFrame(frame)
      controller.abort()
    }
  }, [width, occ, current, playing, pages, source, model, measures])
  return { box, current }
}

function Excerpt({
  preview,
  description,
  id,
  follow,
}: {
  preview: PianoPreview | undefined
  description: string
  id: string
  follow: OverviewPositionSource | undefined
}) {
  const marks = useRef<SVGGElement>(null)
  const cursor = useRef<SVGRectElement>(null)
  useLayoutEffect(() => {
    if (preview) marks.current?.replaceChildren(...preview.marks)
  }, [preview])
  useLayoutEffect(() => {
    const rect = cursor.current
    if (!rect || !follow || !preview) return
    const move = (position: number) => rect.setAttribute('x', String(preview.xAt(position) - 8))
    move(follow.get())
    return follow.subscribe(move)
  }, [follow, preview])
  return (
    <>
      {preview ? (
        <svg viewBox={preview.viewBox} aria-hidden="true">
          {follow ? (
            <rect
              ref={cursor}
              data-preview-cursor=""
              class={styles.cursor}
              y={preview.top + 4}
              width={16}
              height={preview.height - 8}
              rx={6}
            />
          ) : null}
          <g ref={marks} />
        </svg>
      ) : null}
      <span id={id} hidden={!!preview}>
        {description}
      </span>
    </>
  )
}

export function DuetPicker({
  model,
  renderXml,
  value,
  onChange,
  followingMic = false,
  importing = false,
  active,
  onPreview,
}: PickerProps) {
  const name = useId()
  const other = value.piano === 1 ? 2 : 1
  const [occ, setOcc] = useState(() => comparisonBar(model))
  const measures = useMemo(() => overviewMeasures(model), [model])
  const notes = useMemo(() => overviewNotes(model, measures), [model, measures])
  const audio = useDuetPlayback(model, occ, active, onPreview)
  const playing = audio.preview?.state === 'playing'
  const { box, current } = useExcerpt(renderXml, model, measures, occ, playing)
  const count = current?.count ?? 1
  const first = model.occurrences[occ]!
  const last = model.occurrences[occ + count - 1]!
  const range = count === 1 ? msg('Bar {0}', first.number) : msg('Bars {0}–{1}', first.number, last.number)
  // Keep the entire line in place until the playhead crosses its last barline.
  useLayoutEffect(() => {
    if (!playing) return
    const end = measures[occ + count]?.start
    const turn = (position: number) => {
      if (end !== undefined && position >= end) setOcc(occAtPosition(measures, position))
    }
    turn(audio.follow.get())
    return audio.follow.subscribe(turn)
  }, [playing, occ, count, measures, audio.follow])
  const naming = settings.value.naming
  const descriptions = useMemo(() => {
    const pitches: string[][] = [[], []]
    for (const n of model.notes) {
      if (n.occ >= occ + count) break
      if (n.occ >= occ && !n.cue) pitches[pianoForStaff(n.staff) - 1]!.push(formatSpelling(n.sounding, naming))
    }
    return pitches.map((notes) => notes.join(' · '))
  }, [model, occ, count, naming])
  const title = msg('Choose your piano')
  return (
    <section class={styles.picker} aria-label={title}>
      {importing ? (
        <div class={styles.intro}>
          <h4>{title}</h4>
          <p>{msg('You can switch parts anytime from the Practice menu.')}</p>
        </div>
      ) : null}
      <div class={styles.browse}>
        <span class={styles.range}>{first.pass > 1 ? msg('{0} (pass {1})', range, first.pass) : range}</span>
        <div
          class={styles.timeline}
          onPointerDownCapture={(e) => {
            if (e.button === 0 && e.isPrimary && e.target !== e.currentTarget) audio.beginDrag()
          }}
          onPointerUp={audio.endDrag}
          onPointerCancel={audio.endDrag}
        >
          <ScoreOverview
            measures={measures}
            notes={notes}
            follow={audio.follow}
            loop={null}
            describe={(index) => {
              const bar = model.occurrences[index]!
              const label = msg('Bar {0}', bar.number)
              return bar.pass > 1 ? msg('{0} (pass {1})', label, bar.pass) : label
            }}
            onScrub={(bar) => {
              setOcc(bar)
              audio.seek(bar)
            }}
          />
        </div>
      </div>
      <div class={styles.choices} role="radiogroup" aria-label={title}>
        {([1, 2] as const).map((piano) => {
          const selected = piano === value.piano
          const label = msg('Piano {0}', piano)
          const id = name + '-' + piano
          const listening = audio.preview?.piano === piano
          const pending = listening && audio.preview?.state === 'loading'
          const pause = listening && playing
          const action = pending ? msg('Cancel') : pause ? msg('Pause Piano {0}', piano) : msg('Play Piano {0}', piano)
          return (
            <div key={piano} class={styles.choice} data-selected={selected}>
              <div class={styles.caption}>
                <label class={styles.identity}>
                  <input
                    type="radio"
                    name={name}
                    checked={selected}
                    aria-label={label}
                    aria-describedby={id}
                    onChange={() => onChange({ ...value, piano })}
                  />
                  <span class={styles.check}>{selected ? <Icon name="check" size={14} /> : null}</span>
                  <span class={styles.name}>{label}</span>
                  <span class={styles.register}>{piano === 1 ? msg('Upper two staves') : msg('Lower two staves')}</span>
                </label>
              </div>
              <span class={styles.excerpt} ref={piano === 1 ? box : null}>
                <Excerpt
                  preview={current?.pair?.[piano - 1]}
                  description={descriptions[piano - 1] || msg('No notes')}
                  id={id}
                  follow={listening && !pending ? audio.follow : undefined}
                />
              </span>
              <button
                type="button"
                class={styles.listen}
                data-playing={pause}
                disabled={!audio.timed || !active}
                title={action}
                aria-label={action}
                aria-busy={pending}
                onClick={() => void audio.toggle(piano)}
              >
                <Icon name={pending ? 'stop' : pause ? 'pause' : 'play'} size={22} />
              </button>
            </div>
          )
        })}
      </div>
      {audio.notice ? (
        <p class={styles.notice} role="status">
          {audio.notice}
        </p>
      ) : null}
      <div class={styles.sound}>
        <Icon name={value.partner && !followingMic ? 'sound' : 'mute'} size={22} />
        <Toggle
          label={msg('Hear Piano {0}', other)}
          checked={value.partner && !followingMic}
          description={
            followingMic
              ? msg('Silent while the microphone follows.')
              : msg('Play the other part during practice and Listen.')
          }
          disabled={followingMic}
          onChange={(partner) => onChange({ ...value, partner })}
        />
      </div>
    </section>
  )
}
