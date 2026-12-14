import { msg } from '../../i18n/messages'
/**
 * One clef's conditional label rule (spec "Persistent score labels"): independent Show below and
 * Show above conditions with strict comparisons, validation, a plain-language summary and a live
 * sample of which pitches would be labeled. Editing stages the rule; nothing applies until the
 * Note names section's Apply button.
 */
import type { ClefKey } from '../../core/model/score'
import { TREBLE_PRESET, type ClefLabelRule, type LabelCondition } from '../../core/model/settings'
import { clefDisplayName, describeRule, formatSpelling, sampleRule, validateRule } from '../../core/naming'
import { settings } from '../../app/state'
import { deepEqual } from '../../app/settingsMerge'
import { Button, Toggle } from '../../ui/controls'
import { PitchInput } from './PitchInput'
import styles from './settings.module.css'

type ConditionKey = 'below' | 'above'

const CONDITION_COPY: Readonly<Record<ConditionKey, { title: string; wording: string }>> = {
  below: { title: 'Show below', wording: 'lower than' },
  above: { title: 'Show above', wording: 'higher than' },
}

function Condition({
  clef,
  which,
  condition,
  error,
  onChange,
}: {
  clef: ClefKey
  which: ConditionKey
  condition: LabelCondition
  error: string | null
  onChange: (next: LabelCondition) => void
}) {
  const naming = settings.value.naming
  const copy = CONDITION_COPY[which]
  const pitch = condition.threshold ? formatSpelling(condition.threshold, naming) : null
  return (
    <div class={styles.condition}>
      <Toggle
        label={msg(copy.title)}
        description={msg('Label notes {0} a pitch you choose.', msg(copy.wording))}
        checked={condition.enabled}
        onChange={(enabled) => onChange({ ...condition, enabled })}
      />
      <div class={styles.conditionPitch}>
        <PitchInput
          label={msg('{0} {1} pitch', clefDisplayName(clef, naming), msg(copy.title).toLowerCase())}
          value={condition.threshold}
          disabled={!condition.enabled}
          error={condition.enabled ? error : null}
          naming={naming}
          onEdit={(threshold) => {
            if (!deepEqual(threshold, condition.threshold)) onChange({ ...condition, threshold })
          }}
        />
        {condition.enabled && pitch && !error ? (
          <span class={styles.strict}>
            {which === 'below'
              ? msg('Notes lower than {0} are labeled. {0} itself is not.', pitch)
              : msg('Notes higher than {0} are labeled. {0} itself is not.', pitch)}
          </span>
        ) : null}
      </div>
    </div>
  )
}

export function RuleEditor({
  clef,
  rule,
  onRuleChange,
}: {
  clef: ClefKey
  rule: ClefLabelRule
  onRuleChange: (rule: ClefLabelRule) => void
}) {
  const naming = settings.value.naming
  const validation = validateRule(rule, naming)
  const issueFor = (field: ConditionKey): string | null =>
    validation.issues.find((i) => i.field === field)?.message ?? null
  const rangeIssue = validation.issues.find((i) => i.field === 'range')?.message ?? null
  const isTreble = clef === 'G2'
  return (
    <div class={styles.rule} role="group" aria-label={msg('{0} note name rule', clefDisplayName(clef, naming))}>
      <h4 class={styles.groupTitle}>{clefDisplayName(clef, naming)}</h4>
      <Condition
        clef={clef}
        which="below"
        condition={rule.below}
        error={issueFor('below')}
        onChange={(below) => onRuleChange({ ...rule, below })}
      />
      <Condition
        clef={clef}
        which="above"
        condition={rule.above}
        error={issueFor('above')}
        onChange={(above) => onRuleChange({ ...rule, above })}
      />
      {rangeIssue ? (
        <p class={styles.error} role="alert">
          {rangeIssue}
        </p>
      ) : null}
      {isTreble && !deepEqual(rule, TREBLE_PRESET) ? (
        <div>
          <Button variant="ghost" onClick={() => onRuleChange(TREBLE_PRESET)}>
            {msg(
              'Use preset: below {0} or above {1}',
              formatSpelling(TREBLE_PRESET.below.threshold!, naming),
              formatSpelling(TREBLE_PRESET.above.threshold!, naming),
            )}
          </Button>
        </div>
      ) : null}
      {clef === 'F4' && !rule.below.enabled && !rule.above.enabled ? (
        <p class={styles.help}>
          {msg('Bass thresholds stay unset until you choose them. Treble settings are never copied here.')}
        </p>
      ) : null}
      <p class={styles.summary} data-testid={`summary-${clef}`}>
        {describeRule(rule, clef, naming)}
      </p>
      <Sample clef={clef} rule={rule} />
    </div>
  )
}

function Sample({ clef, rule }: { clef: ClefKey; rule: ClefLabelRule }) {
  const naming = settings.value.naming
  const pitches = sampleRule(rule, clef, naming)
  return (
    <div>
      <ol class={styles.sample} aria-label={msg('Sample notes for {0}', clefDisplayName(clef, naming))}>
        {pitches.map((p) => (
          <li
            key={p.midi}
            class={styles.samplePitch}
            data-labeled={p.labeled}
            data-threshold={p.isThreshold || undefined}
            title={p.isThreshold ? msg('Boundary pitch') : undefined}
          >
            <span aria-hidden="true">{p.labeled ? '●' : '○'}</span>
            <span>{p.text}</span>
            <span class="visually-hidden"> {p.labeled ? msg('labeled') : msg('not labeled')}</span>
          </li>
        ))}
      </ol>
      <p class={styles.legend}>
        <span aria-hidden="true">{'●'}</span> {msg('labeled ·')} <span aria-hidden="true">{'○'}</span>{' '}
        {msg('not labeled')}
      </p>
    </div>
  )
}
