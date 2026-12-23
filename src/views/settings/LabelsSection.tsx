import { msg } from '../../i18n/messages'
/**
 * Note names (spec "Persistent score labels"): Off, All or Conditional with per-clef rules, and
 * whether tie continuations are labeled (U69). Every change applies at once (U189), through the
 * `onBeforeApplyLabels` hook, so a scored attempt is interrupted before new labels appear.
 */
import { DEFAULT_SETTINGS, DISABLED_RULE, type PersistentLabelMode } from '../../core/model/settings'
import { settings } from '../../app/state'
import { deepEqual } from '../../app/settingsMerge'
import { Button, Segmented, Toggle } from '../../ui/controls'
import { Reveal } from '../../ui/Reveal'
import { clefKeysOf, setLabelMode, setLabelRules, setTiedContinuations } from './labelEdits'
import { NoteBand } from './NoteBand'
import { Group, Help, Setting } from './parts'
import { TiedExample } from './TiedExample'
import styles from './settings.module.css'

/** The staves, which the score's menu opens Settings at (`openNoteRules`). */
export const NOTE_RULES_ID = 'settings-note-rules'

const MODE_HELP: Readonly<Record<PersistentLabelMode, string>> = {
  off: 'No names are shown on the score. Hints still appear after mistakes or when you ask.',
  all: 'Every note on both staves is labeled, including chords and notes ahead of the cursor.',
  conditional: 'Drag either end of a green band. The notes it covers stay plain; the rest get their names.',
}

export function LabelsSection() {
  const { labels } = settings.value
  const clefs = clefKeysOf(labels)
  const banded = labels.mode === 'conditional'
  const defaults = Object.fromEntries(clefs.map((clef) => [clef, DEFAULT_SETTINGS.labels.rules[clef] ?? DISABLED_RULE]))

  return (
    <Group>
      <Setting label={msg('Note names on the score')} description={msg(MODE_HELP[labels.mode])}>
        <Segmented
          label={msg('Note names on the score')}
          value={labels.mode}
          options={[
            { value: 'off', label: msg('Off') },
            { value: 'conditional', label: msg('Conditional') },
            { value: 'all', label: msg('All') },
          ]}
          onChange={setLabelMode}
        />
      </Setting>
      <div
        id={NOTE_RULES_ID}
        class={styles.rules}
        role="group"
        aria-label={banded ? msg('Choose which notes') : msg('Note names on the score')}
        tabIndex={-1}
      >
        <Reveal show={banded} class={styles.foldAbove}>
          <div class={styles.bandHead}>
            <h4 class={styles.settingLabel}>{msg('Cover the notes you know')}</h4>
            <Button
              icon="restart"
              variant="ghost"
              disabled={clefs.every((clef) => deepEqual(labels.rules[clef] ?? DISABLED_RULE, defaults[clef]))}
              onClick={() => setLabelRules(defaults)}
            >
              {msg('Reset')}
            </Button>
          </div>
        </Reveal>
        {clefs.map((clef) => (
          <NoteBand
            key={clef}
            clef={clef}
            mode={labels.mode}
            rule={labels.rules[clef] ?? DISABLED_RULE}
            onRule={(rule) => setLabelRules({ [clef]: rule })}
          />
        ))}
      </div>
      <Reveal show={labels.mode !== 'off'} class={styles.foldBelow}>
        <Toggle
          label={msg('Label tied notes')}
          description={msg('Also name the later notes of a tie, which are held rather than played.')}
          example={<TiedExample labels={labels} clefs={clefs} />}
          checked={labels.tiedContinuations}
          onChange={setTiedContinuations}
        />
      </Reveal>
      <Help>
        {msg(
          'Visible note names count as assistance in your practice results. Changing them during a scored attempt interrupts that attempt.',
        )}
      </Help>
    </Group>
  )
}
