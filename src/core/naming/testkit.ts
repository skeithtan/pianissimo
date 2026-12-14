/** Naming fixtures for tests. Not imported by application code. */
import { DEFAULT_SETTINGS, type NamingSettings } from '../model/settings'

/** Letter names with octave numbers (C♯4), unlike the default fixed do without octaves. */
export const LETTER_NAMING: NamingSettings = { ...DEFAULT_SETTINGS.naming, system: 'letter', showOctave: true }
