import { msg } from '../../i18n/messages'
/**
 * Blank staves while a score is prepared (U62): the piece's own staves, braces and first clefs where
 * the engraving is about to land, so the music arrives on them. Until then they hold a phrase of the
 * reference piece (`SkeletonNotes`), with light running through all of it. No notation or layout work here.
 */
import type { ClefEvent, ScoreModel, StaffDef } from '../../core/model/score'
import { useFadePresence } from '../../ui/fade'
import type { ScoreViewMode } from './env'
import styles from './scoreSkeleton.module.css'
import { SkeletonNotes } from './SkeletonNotes'
import { BASS_CLEF, BRACE, TREBLE_CLEF } from './skeletonGlyphs'

/** The score's fade over the blank staves. */
const REVEAL_MS = 240
/** Enough systems to pass the bottom of an upright tablet; the stage clips the rest. */
const PAGE_SYSTEMS = 6
/** Between staves and between systems, in score pixels: about what the engraver leaves. */
const GAPS = { strip: { staves: 68, systems: 0 }, page: { staves: 54, systems: 102 } } as const
/** The page's staves within the stage (screen px): the engraving's margins. */
const PAGE_LEFT = 26
const PAGE_RIGHT = 48
const CURSOR_LINE = 1 / 3
/** Before the phrase's first bar: a clef, or a reopened strip's pinned clef and meter. */
const AFTER_CLEF = 30
const AFTER_PINNED = 60
/** From the phrase's bar start to the middle of its first note, which stands where the piece's will. */
const FIRST_NOTE = 23

/** From a staff's left end to its first note, in score pixels: clef and meter, then the key's accidentals. */
function openingWidth(fifths: number): number {
  return 77 + (fifths === 0 ? 0 : 10 + 10.5 * Math.abs(fifths))
}

/** The staves shown, by piano: a part's staves in pairs, each pair under one brace. */
function pianos(model: ScoreModel, onlyPiano: 1 | 2 | undefined): StaffDef[][] {
  const staves = onlyPiano ? model.staves.slice(2 * onlyPiano - 2, 2 * onlyPiano) : model.staves
  const groups: StaffDef[][] = []
  for (const staff of staves) {
    const last = groups[groups.length - 1]
    if (last?.length === 1 && last[0]!.partId === staff.partId) last.push(staff)
    else groups.push([staff])
  }
  return groups
}

function Clef({ clef }: { clef: ClefEvent | undefined }) {
  const outline = clef?.clef.sign === 'G' ? TREBLE_CLEF : clef?.clef.sign === 'F' ? BASS_CLEF : null
  return outline ? (
    <svg class={styles.clef} viewBox="0 -20 40 80">
      <path d={outline} />
    </svg>
  ) : null
}

export interface ScoreSkeletonProps {
  /** Shown while true; then it fades off the score. */
  show: boolean
  mode: ScoreViewMode
  model: ScoreModel
  onlyPiano?: 1 | 2 | undefined
  zoom: number
  /** The stage's width; 0 until it is measured. */
  width: number
  /** The score opens at its beginning, not partway through. */
  fromStart: boolean
}

export function ScoreSkeleton({ show, mode, model, onlyPiano, zoom, width, fromStart }: ScoreSkeletonProps) {
  const presence = useFadePresence(show, REVEAL_MS)
  if (!presence.mounted) return null
  const groups = pianos(model, onlyPiano)
  const staves = groups.reduce((n, group) => n + group.length, 0)
  const page = mode === 'page'
  const midway = !page && !fromStart
  const gaps = GAPS[mode]
  const staffStep = 40 + gaps.staves
  const opening = openingWidth(model.keys[0]?.fifths ?? 0)
  const start = page ? AFTER_CLEF : midway ? AFTER_PINNED : opening - FIRST_NOTE
  const inset = page ? PAGE_LEFT + PAGE_RIGHT : midway ? 0 : width * CURSOR_LINE - opening * zoom
  return (
    <div
      class={styles.root}
      style={{
        ...presence.style,
        '--u': `${zoom}px`,
        '--opening': opening,
        '--between-staves': gaps.staves,
        '--between-systems': gaps.systems,
        '--page-left': `${PAGE_LEFT}px`,
        '--page-right': `${PAGE_RIGHT}px`,
      }}
      data-mode={mode}
      data-midway={midway || undefined}
      data-testid="score-skeleton"
    >
      <div class={styles.music}>
        <p class={styles.status} role="status">
          {msg('Preparing the score…')}
        </p>
        <div class={styles.systems} aria-hidden="true">
          {Array.from({ length: page ? PAGE_SYSTEMS : 1 }, (_, system) => (
            <div class={styles.system} key={system}>
              {groups.map((staves) => (
                <div class={styles.piano} key={staves[0]!.index}>
                  {staves.length === 2 ? (
                    <svg class={styles.brace} viewBox="0 0 14 146" preserveAspectRatio="none">
                      <path d={BRACE} />
                    </svg>
                  ) : null}
                  {staves.map((staff) => (
                    <div class={styles.staff} key={staff.index}>
                      <Clef clef={model.clefs.find((c) => c.staff === staff.index)} />
                    </div>
                  ))}
                </div>
              ))}
            </div>
          ))}
          {width > 0 ? (
            <SkeletonNotes
              start={start}
              room={(width - inset) / zoom - start}
              wrap={page}
              staves={staves}
              staffStep={staffStep}
              systemStep={(staves - 1) * staffStep + 40 + gaps.systems}
            />
          ) : null}
        </div>
      </div>
      <span class={styles.light} data-sweep aria-hidden="true" />
    </div>
  )
}
