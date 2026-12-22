/** Four engraved bars that show the note names as they are set now: which notes carry one, and how it is written (U189). */
import { settings } from '../../app/state'
import { ruleLabelsMidi } from '../../core/naming/eligibility'
import { labelText, spellMidi } from '../../core/naming'
import { DISABLED_RULE } from '../../core/model/settings'
import { ENGRAVED_NOTES, ENGRAVING } from '../library/guideDrawings'
import { currentLabels } from './labelDraft'
import styles from './settings.module.css'

const WIDTH = 812
/** Staff steps from C0, for the vertical place of a natural note. */
const STEP: Readonly<Record<number, number>> = { 0: 0, 2: 1, 4: 2, 5: 3, 7: 4, 9: 5, 11: 6 }
const line = (midi: number) => 7 * Math.floor(midi / 12) + STEP[midi % 12]!
/** From a notehead's left edge to its name: wider past a whole note, and past the one dotted quarter. */
const nameGap = (n: (typeof ENGRAVED_NOTES)[number]) => (n.left ? 21 : n.from === 0.8025 ? 25 : 17)

export function NameSpecimen() {
  const labels = currentLabels()
  const naming = settings.value.naming
  const shown = (midi: number, left: boolean) =>
    labels.mode === 'all' ||
    (labels.mode === 'conditional' && ruleLabelsMidi(labels.rules[left ? 'F4' : 'G2'] ?? DISABLED_RULE, midi))
  return (
    <div class={styles.specimen}>
      <div class={styles.specimenView}>
        <svg viewBox={`-4 -8 ${WIDTH + 8} 172`} aria-hidden="true">
          <path class={styles.specimenLines} d={ENGRAVING.lines} />
          <path d={ENGRAVING.ink} />
          <path d={ENGRAVING.right} />
          <path class={styles.specimenStems} d={ENGRAVING.stemsR} />
          <path d={ENGRAVING.left} />
          {ENGRAVED_NOTES.map((n) => {
            // Bottom lines: E4 on the upper staff, G2 on the lower.
            const y = n.left ? 148.5 - 5 * (line(n.midi) - line(43)) : 58.5 - 5 * (line(n.midi) - line(64))
            return shown(n.midi, n.left) ? (
              <text key={`${n.from}${n.left}`} class={styles.specimenName} x={n.from * WIDTH + nameGap(n)} y={y + 5}>
                {labelText(
                  { sounding: spellMidi(n.midi), ottavaShift: 0, accidentalContext: { keyFifths: 0, carried: [] } },
                  naming,
                )}
              </text>
            ) : null
          })}
        </svg>
      </div>
    </div>
  )
}
