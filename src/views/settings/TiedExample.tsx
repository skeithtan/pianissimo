/**
 * A note tied over a bar line, named as the score names it now (DECISIONS U216): the first by the
 * mode and its rule, the second only with "Label tied notes".
 */
import { useRef } from 'preact/hooks'
import type { ClefKey } from '../../core/model/score'
import { DISABLED_RULE, type PersistentLabelSettings } from '../../core/model/settings'
import { bandNotes, parseClefKey, ruleLabelsMidi } from '../../core/naming'
import { clefMiddleLineIndex } from '../../core/naming/clef'
import { diatonicIndex, spellingToMidi } from '../../core/music/pitch'
import { settings } from '../../app/state'
import { useElementWidth } from '../../render/keyboard/useElementWidth'
import { CLEF_OUTLINES, HEAD } from './bandOutlines'
import { HEAD_WIDTH, plainName } from './NoteBand'
import styles from './settings.module.css'

const HEIGHT = 86
const BOTTOM = 62
/** The clef's room, and how far each note stands from the bar line at most. */
const START = 42
const REACH = 80

/** The note nearest the middle of the staff that gets its name, or the middle one if none there does. */
function exampleNote(labels: PersistentLabelSettings, clefs: readonly ClefKey[]) {
  const all = clefs.flatMap((clef) => {
    const middle = clefMiddleLineIndex(clef)
    const sign = parseClefKey(clef)
    if (middle === null || !sign || sign.sign === 'C') return []
    return bandNotes(clef, 40)
      .map((note) => {
        const above = diatonicIndex(note) - middle
        const rule = labels.rules[clef] ?? DISABLED_RULE
        const named =
          labels.mode === 'all' || (labels.mode === 'conditional' && ruleLabelsMidi(rule, spellingToMidi(note)))
        return { note, above, named, outline: CLEF_OUTLINES[sign.sign as 'G' | 'F'], line: sign.line }
      })
      .filter(({ above }) => Math.abs(above) <= 4)
      .sort((a, b) => Math.abs(a.above) - Math.abs(b.above))
  })
  return all.find(({ named }) => named) ?? all[0]
}

export function TiedExample({ labels, clefs }: { labels: PersistentLabelSettings; clefs: readonly ClefKey[] }) {
  const box = useRef<HTMLSpanElement>(null)
  const width = useElementWidth(box, 560)
  const example = exampleNote(labels, clefs)
  if (!example) return null
  const { note, above, outline, line } = example
  const bar = Math.round((START + width) / 2)
  const reach = Math.min(REACH, (width - START) / 4)
  const [first, second] = [bar - reach, bar + reach]
  const y = BOTTOM - 20 - 5 * above
  // The name stands clear of the staff's lines, and the tie on the other side of the note.
  const nameBelow = y > BOTTOM - 20
  const side = nameBelow ? -1 : 1
  const tie = y + side * 9
  const name = plainName(note, settings.value.naming)
  return (
    <span ref={box} class={styles.tiedRow}>
      <svg class={styles.tied} viewBox={`0 0 ${width} ${HEIGHT}`} aria-hidden="true">
        <path
          class={styles.staffLines}
          d={`${[0, 1, 2, 3, 4].map((i) => `M0 ${BOTTOM - 10 * i}H${width}`).join('')}M${bar} ${BOTTOM}v-40`}
        />
        <path d={outline.d} transform={`translate(-14 ${BOTTOM - 10 * (line - 1) - outline.line})`} />
        <path
          d={`M${first + 3} ${tie}Q${bar} ${tie + side * 15} ${second - 3} ${tie}Q${bar} ${tie + side * 11} ${first + 3} ${tie}Z`}
        />
        {[first, second].map((x) => (
          <g key={x}>
            <path d={HEAD.d} transform={`translate(${x - HEAD_WIDTH / 2 - HEAD.x} ${y - HEAD.y})`} />
            <text
              class={styles.staffName}
              data-named={x === first || labels.tiedContinuations}
              x={x}
              y={nameBelow ? Math.max(y + 19, BOTTOM + 15) : Math.min(y - 10, BOTTOM - 45)}
              font-size={14}
            >
              {name}
            </text>
          </g>
        ))}
      </svg>
    </span>
  )
}
