/** A grand staff can be one two-staff part or two adjacent single-staff parts.
 * Some exporters put all four staves in one part. Order always comes from the score. */
export function duetLayout(parts: readonly { readonly staves: number }[]): boolean {
  return ['2,2', '4', '1,1,1,1', '1,1,2', '2,1,1'].includes(parts.map((p) => p.staves).join(','))
}
