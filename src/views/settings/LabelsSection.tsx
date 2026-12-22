import { msg } from '../../i18n/messages'
/**
 * Note names (spec "Persistent score labels"): Off, All or Conditional with per-clef rules, and
 * whether tie continuations are labeled (U69). Every change applies at once (U189), through the
 * `onBeforeApplyLabels` hook, so a scored attempt is interrupted before new labels appear. A rule
 * that cannot work yet waits until it is fixed.
 */
import { DISABLED_RULE, type PersistentLabelMode } from '../../core/model/settings'
import { Button, Segmented, Toggle } from '../../ui/controls'
import {
  clefKeysOf,
  currentLabels,
  discardLabelDraft,
  isLabelDraftDirty,
  setLabelMode,
  setLabelRule,
  setTiedContinuations,
} from './labelDraft'
import { Group, Help, Setting } from './parts'
import { RuleEditor } from './RuleEditor'
import styles from './settings.module.css'

/** The Conditional rules, which the score's menu opens Settings at (`openNoteRules`). */
export const NOTE_RULES_ID = 'settings-note-rules'

const MODE_HELP: Readonly<Record<PersistentLabelMode, string>> = {
  off: 'No names are shown on the score. Hints still appear after mistakes or when you ask.',
  all: 'Every note on both staves is labeled, including chords and notes ahead of the cursor.',
  conditional: 'Only notes that meet the rules below for their clef are labeled.',
}

export function LabelsSection() {
  const labels = currentLabels()
  const held = isLabelDraftDirty()
  const clefs = clefKeysOf(labels)

  return (
    <>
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
        {labels.mode !== 'off' ? (
          <Toggle
            label={msg('Label tied notes')}
            description={msg('Also name the later notes of a tie, which are held rather than played.')}
            checked={labels.tiedContinuations}
            onChange={setTiedContinuations}
          />
        ) : null}
        <Help>
          {msg(
            'Visible note names count as assistance in your practice results. Changing them during a scored attempt interrupts that attempt.',
          )}
        </Help>
      </Group>

      {labels.mode === 'conditional' ? (
        <div id={NOTE_RULES_ID} class={styles.rules} role="group" aria-label={msg('Choose which notes')} tabIndex={-1}>
          {clefs.map((clef) => (
            <RuleEditor
              key={clef}
              clef={clef}
              rule={labels.rules[clef] ?? DISABLED_RULE}
              onRuleChange={(rule) => setLabelRule(clef, rule)}
            />
          ))}
        </div>
      ) : null}

      <div class={styles.held} role="status" aria-live="polite">
        {held ? (
          <>
            <span>{msg('The score keeps your last rules until the highlighted problems are fixed.')}</span>
            <Button variant="ghost" aria-label={msg('Discard changes')} onClick={discardLabelDraft}>
              {msg('Discard')}
            </Button>
          </>
        ) : null}
      </div>
    </>
  )
}
