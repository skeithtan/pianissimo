/** App: language, theme and score paper in one card (U226), and suggested practice. */
import { LANGUAGES, type Language, type LanguagePreference } from '../../core/model/language'
import { msg } from '../../i18n/messages'
import styles from './settings.module.css'
import { deviceLanguage } from '../../app/language'
import { flushSettings, settings, updateSettings } from '../../app/state'
import { Segmented, Toggle } from '../../ui/controls'
import { Group, Section, Setting } from './parts'

/** A language's own name, with its region only where the app has more than one ("English", "Français, Canada"). */
export function shortLanguageName(language: Language): string {
  const [name = '', region] = LANGUAGES[language].split(/ \(|\)/)
  const shared = Object.values(LANGUAGES).filter((other) => other.startsWith(`${name} (`)).length > 1
  return shared ? `${name}, ${region}` : name
}

export function AppSection() {
  const { suggestions, view } = settings.value
  return (
    <>
      <Section title={msg('Appearance')} intro={msg('Language, colors and score paper.')}>
        <Group>
          <Setting label={msg('Language')}>
            <select
              class={styles.select}
              aria-label={msg('Language')}
              value={view.language}
              onChange={(event) => {
                updateSettings({ view: { language: event.currentTarget.value as LanguagePreference } })
                void flushSettings()
              }}
            >
              <option value="system">
                {msg('Use device language ({0})', shortLanguageName(deviceLanguage.value))}
              </option>
              {Object.entries(LANGUAGES).map(([tag, name]) => (
                <option key={tag} value={tag} lang={tag}>
                  {name}
                </option>
              ))}
            </select>
          </Setting>
          <Setting label={msg('Theme')} description={msg('“System” follows the device’s light or dark setting.')}>
            <Segmented
              label={msg('Theme')}
              value={view.theme}
              options={[
                { value: 'system', label: msg('System') },
                { value: 'light', label: msg('Light') },
                { value: 'dark', label: msg('Dark') },
              ]}
              onChange={(theme) => updateSettings({ view: { theme } })}
            />
          </Setting>
          <Toggle
            label={msg('OLED black')}
            description={msg('Pure black in the dark theme: more contrast, and longer battery life on an OLED screen.')}
            checked={view.oledBlack}
            onChange={(oledBlack) => updateSettings({ view: { oledBlack } })}
          />
          <Setting
            label={msg('Score paper')}
            description={msg('Dark paper with the dark theme, or always the printed page.')}
          >
            <Segmented
              label={msg('Score paper')}
              value={view.scorePaper}
              options={[
                { value: 'theme', label: msg('Match theme') },
                { value: 'light', label: msg('Always light') },
              ]}
              onChange={(scorePaper) => updateSettings({ view: { scorePaper } })}
            />
          </Setting>
        </Group>
      </Section>
      <Section title={msg('Suggested practice')}>
        <Group>
          <Toggle
            label={msg('Suggest passages to practice')}
            description={msg(
              'Offers bars that keep going wrong, in Progress. Suggestions never interrupt a performance.',
            )}
            checked={suggestions.enabled}
            onChange={(enabled) => updateSettings({ suggestions: { enabled } })}
          />
        </Group>
      </Section>
    </>
  )
}
