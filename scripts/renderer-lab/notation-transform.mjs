/** Build-only experiment. Mount after the source SVG leaves the inert template, before the
 * production stores index noteheads and ottavas. Keep ordinary detach/reattach on the bounded LRU. */
export function notationTransform(code, id) {
  if (!/\/src\/render\/(strip|page)\/segments\.ts$/.test(id)) return null
  const insert = (anchor, replacement) => {
    if (code.split(anchor).length !== 2) throw new Error('Review full-notation integration point: ' + anchor)
    code = code.replace(anchor, () => replacement)
  }
  insert('    this.tpl.content.replaceChildren()', '    this.tpl.content.replaceChildren()\n    mountNotation(music)')
  insert(
    '      this.detached.delete(oldest)',
    '      discardNotation(this.detached.get(oldest)!.music)\n      this.detached.delete(oldest)',
  )
  insert(
    '    for (const seg of this.mounted.values()) seg.el.remove()',
    `    for (const seg of this.mounted.values()) {
      discardNotation(seg.music)
      seg.el.remove()
    }
    for (const seg of this.detached.values()) discardNotation(seg.music)`,
  )
  return `import { mountNotation, discardNotation } from '/scripts/renderer-lab/notation.ts'\n` + code
}
