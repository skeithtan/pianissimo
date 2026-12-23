import { msg } from '../../i18n/messages'
/**
 * Naming style (spec "Mistake feedback and hints"): letter or fixed-do names, si/ti, octave display,
 * "Always show effective accidentals" (default on) and "Simplify enharmonic names" (default off).
 * Naming only changes label text, so every change applies immediately and never interrupts
 * practice; the examples below recompute from the same `core/naming` code the hints use.
 */
import { settings, updateSettings } from '../../app/state'
import { Changed } from '../../ui/Changed'
import { stepName, stepNames } from '../../core/naming'
import { Segmented, Toggle } from '../../ui/controls'
import { Group, Help, Setting } from './parts'
import { exampleLabels } from './namingExamples'
import styles from './settings.module.css'

export function NamingSection() {
  const naming = settings.value.naming
  const middle = stepName('C', naming)
  return (
    <>
      <Group>
        <Setting
          label={msg('Naming system')}
          description={msg('In fixed do, each note keeps the same name in every key.')}
        >
          <Segmented
            label={msg('Naming system')}
            value={naming.system}
            options={[
              { value: 'letter', label: msg('Letter names'), title: stepNames({ ...naming, system: 'letter' }) },
              { value: 'fixed-do', label: msg('Fixed do'), title: stepNames({ ...naming, system: 'fixed-do' }) },
            ]}
            onChange={(system) => updateSettings({ naming: { system } })}
          />
        </Setting>
        {naming.system === 'fixed-do' ? (
          <Setting label={msg('Seventh note')}>
            <Segmented
              label={msg('Seventh note')}
              value={naming.seventh}
              options={[
                { value: 'si', label: 'si' },
                { value: 'ti', label: 'ti' },
              ]}
              onChange={(seventh) => updateSettings({ naming: { seventh } })}
            />
          </Setting>
        ) : null}
        <Toggle
          label={msg('Show octave number')}
          description={msg('{0}4 is middle {0}.', middle)}
          checked={naming.showOctave}
          onChange={(showOctave) => updateSettings({ naming: { showOctave } })}
        />
        <Toggle
          label={msg('Always show effective accidentals')}
          description={msg(
            'Show the accidental even when it comes from the key signature. For example, {0} becomes {0}♯.',
            middle,
          )}
          checked={naming.alwaysShowEffectiveAccidentals}
          onChange={(alwaysShowEffectiveAccidentals) => updateSettings({ naming: { alwaysShowEffectiveAccidentals } })}
        />
        <Toggle
          label={msg('Simplify enharmonic names')}
          description={msg(
            '{0}♯ becomes {1}, {1}♭ becomes {0}, {2}♯ becomes {3}, {3}♭ becomes {2}, and double accidentals are reduced.',
            stepName('B', naming),
            middle,
            stepName('E', naming),
            stepName('F', naming),
          )}
          checked={naming.simplifyEnharmonics}
          onChange={(simplifyEnharmonics) => updateSettings({ naming: { simplifyEnharmonics } })}
        />
      </Group>
      <Group title={msg('Example')}>
        <ul class={styles.examples} aria-label={msg('Example names')}>
          {exampleLabels(naming).map(({ id, description, label }) => (
            <li key={id} class={styles.example}>
              <span class={styles.exampleWritten}>{description}</span>
              <span class={styles.exampleArrow} aria-hidden="true">
                →
              </span>
              <strong class={styles.exampleLabel} data-testid={`example-${id}`}>
                <Changed value={label} />
              </strong>
            </li>
          ))}
        </ul>
        <Help>
          {msg(
            'These preferences only change how names are written. The printed score, matching and which notes are labeled stay the same.',
          )}
        </Help>
      </Group>
    </>
  )
}
