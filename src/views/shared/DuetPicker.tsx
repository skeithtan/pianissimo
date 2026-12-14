import { useId, useMemo } from 'preact/hooks'
import { pianoForStaff, type DuetSelection, type ScoreModel } from '../../core/model/score'
import { toNumber } from '../../core/music/rational'
import { msg } from '../../i18n/messages'
import { Toggle } from '../../ui/controls'
import { Icon } from '../../ui/icons'
import styles from './DuetPicker.module.css'

interface PickerProps {
  readonly model: ScoreModel
  readonly value: DuetSelection
  readonly onChange: (choice: DuetSelection) => void
  readonly followingMic?: boolean
}

/** A miniature piano roll of each player's first phrase, without loading the engraver in Library. */
function Phrase({ model, piano }: { model: ScoreModel; piano: 1 | 2 }) {
  const notes = useMemo(() => {
    const phrase = []
    let first = -1
    for (const n of model.notes) {
      if (n.grace || n.cue || n.tieContinuation || pianoForStaff(n.staff) !== piano) continue
      if (first === -1) first = n.occ
      if (n.occ >= first + 3 || phrase.length >= 96) break
      phrase.push(n)
    }
    if (!phrase.length) return []
    const pitches = phrase.map((n) => n.midi)
    const low = Math.min(...pitches)
    const high = Math.max(...pitches)
    const step = Math.min(3.2, 46 / Math.max(1, high - low))
    const start = toNumber(phrase[0]!.onset)
    const end = Math.max(...phrase.map((n) => toNumber(n.onset) + toNumber(n.soundingDuration)))
    const scale = 224 / Math.max(0.001, end - start)
    return phrase.map((n) => ({
      x: scale * (toNumber(n.onset) - start),
      y: 27 - step * (n.midi - (high + low) / 2),
      width: Math.max(1.6, scale * toNumber(n.soundingDuration) - 1.4),
      opacity: n.hand === 'R' ? 1 : 0.76,
    }))
  }, [model, piano])
  return (
    <svg class={styles.phrase} viewBox="0 0 224 58" aria-hidden="true" preserveAspectRatio="none">
      <path d="M0 5H224M0 17H224M0 29H224M0 41H224M0 53H224" stroke="currentColor" opacity=".16" />
      {notes.map((n, i) => (
        <rect key={i} {...n} height="4" rx="1.5" fill="currentColor" />
      ))}
    </svg>
  )
}

export function DuetPicker({ model, value, onChange, followingMic = false }: PickerProps) {
  const name = useId()
  const other = value.piano === 1 ? 2 : 1
  return (
    <div class={styles.picker}>
      <div class={styles.choices} role="radiogroup" aria-label={msg('Choose your piano')}>
        {([1, 2] as const).map((piano) => {
          const selected = piano === value.piano
          const label = msg('Piano {0}', piano)
          return (
            <label key={piano} class={styles.choice} data-selected={selected}>
              <input
                type="radio"
                name={name}
                checked={selected}
                aria-label={label}
                onChange={() => onChange({ ...value, piano })}
              />
              <span class={styles.name}>
                {label}
                <span class={styles.check}>{selected ? <Icon name="check" size={16} /> : null}</span>
              </span>
              <span class={styles.register}>{piano === 1 ? msg('Upper two staves') : msg('Lower two staves')}</span>
              <Phrase model={model} piano={piano} />
            </label>
          )
        })}
      </div>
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
    </div>
  )
}
