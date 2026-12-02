import { retainGlissandoStyles } from './glissando'
import type { OsmdModule } from './osmd-types'

let pending: Promise<OsmdModule> | undefined

/**
 * Loads OSMD on first use through a dynamic import, so the library view never fetches the
 * notation engine (spec "Deferred assets"). OSMD keeps its bundled VexFlow (spec stack table).
 */
export function loadOsmd(): Promise<OsmdModule> {
  pending ??= import('opensheetmusicdisplay').then((mod: unknown) => {
    type Api = Partial<OsmdModule> & Pick<typeof import('opensheetmusicdisplay'), 'SlurReader'>
    const m = mod as Api & { default?: Api }
    const api = m.OpenSheetMusicDisplay ? m : m.default
    if (
      !api?.OpenSheetMusicDisplay ||
      !api.Label ||
      !api.GraphicalLabel ||
      !api.TextAlignmentEnum ||
      !api.FontStyles ||
      !api.SlurReader
    )
      throw new Error('OpenSheetMusicDisplay engraving exports not found')
    retainGlissandoStyles(api.SlurReader)
    return {
      OpenSheetMusicDisplay: api.OpenSheetMusicDisplay,
      Label: api.Label,
      GraphicalLabel: api.GraphicalLabel,
      TextAlignmentEnum: api.TextAlignmentEnum,
      FontStyles: api.FontStyles,
      ...(api.MusicSheetCalculator ? { MusicSheetCalculator: api.MusicSheetCalculator } : {}),
    }
  })
  pending.catch(() => {
    pending = undefined
  })
  return pending
}

/** True once the module promise has settled successfully (for load-time accounting). */
export function osmdRequested(): boolean {
  return pending !== undefined
}
