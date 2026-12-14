/** Compile a second copy of the shipping correction geometry. Restrict its obstacle
 * loops to the indexed neighborhood while retaining every original placement predicate. */
export function indexTransform(code, id) {
  if (!id.endsWith('/src/render/shared/corrections.ts?indexed-review')) return null
  const replace = (before, after) => {
    if (code.split(before).length !== 2) throw new Error('Review correction index integration: ' + before)
    code = code.replace(before, () => after)
  }
  const lookup = 'lookup: (system: number, x0: number, x1: number) => Nearby,'
  const signature = 'measurer: TextMeasurer,\n): CorrectionShape[] {'
  for (const name of ['export function layoutCorrections(', 'function placeLabels(']) {
    const start = code.indexOf(name)
    if (start < 0 || !code.slice(start, start + 300).includes(signature)) throw new Error('Missing ' + name)
    code =
      code.slice(0, start) +
      code.slice(start).replace(signature, 'measurer: TextMeasurer,\n  ' + lookup + '\n): CorrectionShape[] {')
  }
  replace('return placeLabels(layout, rings, measurer)', 'return placeLabels(layout, rings, measurer, lookup)')
  replace(
    'bandEdge(layout, staves, side, ring, lx0, lx1)',
    'bandEdge(layout, staves, side, ring, lx0, lx1, lookup(ring.system, lx0 - CORRECTION_GAP, lx1 + CORRECTION_GAP))',
  )
  replace('  lx1: number,\n): number {', '  lx1: number,\n  nearby: Nearby,\n): number {')
  const expected = { notes: 2, labels: 2, occurrences: 1, ottavas: 2 }
  for (const [field, count] of Object.entries(expected)) {
    const before = ' of L.' + field + ')'
    if (code.split(before).length !== count + 1) throw new Error('Review correction obstacle scans of ' + field)
    code = code.replaceAll(before, ' of nearby.' + field + ')')
  }
  return "type Nearby = Pick<PreparedLayout, 'notes' | 'labels' | 'occurrences' | 'ottavas'>\n" + code
}
