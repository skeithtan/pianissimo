import type { PreparedLayout } from '../../src/render/types'

export interface LayoutFingerprint {
  sha256: string
  fields: Record<string, string>
}

/** Self-contained for page.evaluate(fingerprint) or direct use on an existing prepared layout.
 * The digest covers all fields, including full SVG strings, ordered note mappings, ink and label geometry. */
export async function fingerprint(layout?: PreparedLayout | void): Promise<LayoutFingerprint> {
  const value = layout ?? window.harness.layout()
  if (!value) throw new Error('Prepare a score before fingerprinting it')
  const graphicIds = new Map<string, number>()
  // VexFlow allocates its graphic IDs globally. Keep shared-head/chord relationships across notes.
  const notes = value.notes.map((note) => {
    if (!note || !note.graphic) return note
    if (!graphicIds.has(note.graphic)) graphicIds.set(note.graphic, graphicIds.size)
    return { ...note, graphic: graphicIds.get(note.graphic)! }
  })
  const stable = {
    ...value,
    key: value.key.replace(value.renderer.name + '@' + value.renderer.version, value.renderer.name + '@<version>'),
    renderer: { ...value.renderer, version: '<version>' },
    notes,
    stats: Object.fromEntries(Object.entries(value.stats).filter(([key]) => !key.endsWith('Ms'))),
  }
  async function digest(data: unknown): Promise<string> {
    // Object member order does not affect a prepared layout. Array order and string contents do.
    const json = JSON.stringify(data, (_key, v: unknown) =>
      v && typeof v === 'object' && !Array.isArray(v)
        ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
        : v,
    )
    const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(json))
    return [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, '0')).join('')
  }
  const fields: Record<string, string> = {}
  for (const [name, field] of Object.entries(stable)) fields[name] = await digest(field)
  return { sha256: await digest(fields), fields }
}
