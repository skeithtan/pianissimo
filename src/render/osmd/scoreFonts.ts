import type { OsmdInstance } from './osmd-types'

/** Engraved prose and digits. Music symbols use the engraver's music glyphs. */
const fallback = ['Palatino', 'Palatino Linotype', 'Book Antiqua', 'DejaVu Serif', 'Helvetica', 'Arial', 'sans-serif']
export const SCORE_SERIF = fallback.join(', ')

/**
 * VexFlow measures each part of an octave mark by inserting SVG text and calling getBBox().
 * That can force layout of the growing page on every system. Reuse widths within one SVG
 * backend only (a fresh one per pass). Keep x in the key: WebKit rounds glyph widths
 * differently at different horizontal positions. Only the baseline y can vary freely.
 */
export function cachePageTextWidths(osmd: Pick<OsmdInstance, 'createBackend'>): void {
  const create = osmd.createBackend.bind(osmd)
  osmd.createBackend = (...args) => {
    const backend = create(...args)
    const context = backend.getContext()
    const measure = context.measureText.bind(context)
    const widths = new Map<string, number>()
    context.measureText = (text, useTextLength = false) => {
      const { y: _, ...attributes } = context.attributes
      const key = JSON.stringify([text, useTextLength, attributes])
      const width = widths.get(key)
      if (width !== undefined) return { width }
      const result = measure(text, useTextLength)
      widths.set(key, result.width)
      return result
    }
    return backend
  }
}

function familyName(name: string): string {
  return name
    .trim()
    .replace(/^["']|["']$/g, '')
    .toLowerCase()
}

const timesFamily =
  /^(?:serif|times(?:[- ]roman)?|times[ -]*new[ -]*roman(?:ps)?(?:[- ]?(?:bold[ -]?italic|bold|italic|regular))?(?:mt)?)$/

/** Handles MusicXML font lists and the legacy Times overrides in VexFlow's generated SVG. */
export function substituteScoreFonts(root: ParentNode): void {
  for (const el of root.querySelectorAll('[font-family]')) {
    const family = el.getAttribute('font-family')!
    if (!/times|\bserif\b/i.test(family)) continue
    const names = family.match(/(?:"[^"]*"|'[^']*'|[^,])+/g)?.map((name) => name.trim()) ?? []
    if (!names.some((name) => timesFamily.test(familyName(name)))) continue
    const resolved = names.map((name) => (timesFamily.test(familyName(name)) ? fallback[0]! : name))
    const unique = new Map<string, string>()
    for (const name of [...resolved, ...fallback]) {
      const key = familyName(name)
      if (!unique.has(key)) unique.set(key, name)
    }
    el.setAttribute('font-family', [...unique.values()].join(', '))
  }
}
