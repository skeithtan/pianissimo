/**
 * An Easter egg (U62): the notes on the blank staves are the opening of the reference piece,
 * whatever piece is being prepared. Spacing, beam slopes and heights are the engraver's own for these
 * bars, in score pixels (10 to a staff space), so the phrase can be spaced again for any width.
 */

/** Notes under one beam: its outer edge at the first and last stem, then each note's beat and height. */
export type PhraseGroup = readonly [
  beamStart: number,
  beamEnd: number,
  ...notes: (readonly [beat: number, y: number])[],
]

export interface PhraseBar {
  readonly width: number
  /** Where a stem on each beat stands, from the bar's start. */
  readonly stems: Readonly<Record<number, number>>
  /** Heights are from the staff's top line. A group of one is a half note. */
  readonly upper: readonly PhraseGroup[]
  readonly lower: readonly PhraseGroup[]
  /** The beat of an eighth rest in the upper staff. */
  readonly rest?: number
  /** The beats an 8va mark covers in the upper staff. */
  readonly ottava?: readonly [number, number]
}

export const PHRASE: readonly PhraseBar[] = [
  {
    width: 407,
    // prettier-ignore
    stems: { 0: 17.7, 0.5: 63, 0.75: 91.6, 1: 120.2, 1.5: 159.5, 1.75: 188.1, 2: 216.7, 2.5: 256, 2.75: 284.6, 3: 313.2, 3.5: 352.5, 3.75: 381.1 },
    upper: [
      [30, 30, [0, -5], [0.75, -5]],
      [30, 30, [1, -5], [1.5, -5], [1.75, -5]],
      [35, 40, [2, -5], [2.5, 5]],
      [46.6, 50, [3, 10], [3.5, 10], [3.75, 15]],
    ],
    lower: [
      [35.3, 18.7, [0, 0], [0.5, -10], [0.75, -30]],
      [15, 24.8, [1, -30], [1.5, -10]],
      [45.2, 28.2, [2, 10], [2.5, -10], [2.75, -30]],
      [15, 24.8, [3, -30], [3.5, -10]],
    ],
  },
  {
    width: 361,
    // prettier-ignore
    stems: { 0: 17.7, 0.5: 54.1, 0.75: 81.3, 1: 108.5, 1.5: 144.9, 2: 181.2, 2.5: 217.6, 2.75: 244.8, 3: 272, 3.25: 299.2, 3.5: 326.4 },
    upper: [
      [40, 40, [0, 5]],
      [30.2, 23.4, [2.5, -5], [2.75, -20]],
      [24.5, 29.9, [3, -15], [3.25, -20], [3.5, -5]],
    ],
    lower: [
      [60.2, 44.3, [0, 25], [0.5, -10], [0.75, -30]],
      [15.7, 24.8, [1, -30], [1.5, -10]],
      [60.2, 44.3, [2, 25], [2.5, -10], [2.75, -30]],
      [14, 24.9, [3, -30], [3.5, -10]],
    ],
    rest: 2,
    ottava: [2.5, 3.5],
  },
  {
    width: 411,
    // prettier-ignore
    stems: { 0: 17.7, 0.5: 63.5, 0.75: 92.3, 1: 121.2, 1.5: 161, 1.75: 189.8, 2: 218.7, 2.5: 258.5, 2.75: 287.3, 3: 316.2, 3.5: 356, 3.75: 384.8 },
    upper: [
      [30, 30, [0, -5], [0.75, -5]],
      [30, 30, [1, -5], [1.5, -5], [1.75, -5]],
      [19.8, 24.9, [2, -20], [2.5, -15], [2.75, -10]],
      [31, 29.3, [3, -5], [3.5, -5], [3.75, -10]],
    ],
    lower: [
      [70.2, 51.5, [0, 35], [0.5, -10], [0.75, -30]],
      [14.9, 24.8, [1, -30], [1.5, -10]],
      [45.2, 28, [2, 10], [2.5, -10], [2.75, -30]],
      [14.9, 24.8, [3, -30], [3.5, -10]],
    ],
  },
]

export interface PlacedBar {
  readonly bar: PhraseBar
  readonly line: number
  /** What its stems and width are multiplied by. */
  readonly spacing: number
  /** From where the line's music starts, already respaced. */
  readonly x: number
}

/** Closest the notes are set to fit one more bar on a line. */
const TIGHTEST = 0.72
/** A line is set this much wider than the closest one to reach the edge; a shorter line stays short. */
const LOOSEST = 1.2

/** The phrase in `room` score pixels: on one line that runs off the edge, or wrapped into full lines. */
export function placePhrase(room: number, wrap: boolean): readonly PlacedBar[] {
  const linesOf = (size: number): PhraseBar[][] =>
    PHRASE.flatMap((_, i) => (i % size ? [] : [PHRASE.slice(i, i + size)]))
  const closest = (size: number): number => Math.min(...linesOf(size).map((bars) => room / widthOf(bars)))
  let size = PHRASE.length
  if (wrap) while (size > 1 && closest(size) < TIGHTEST) size--
  const tight = wrap ? Math.min(1, closest(size)) : 1
  return linesOf(size)
    .flatMap((bars, line) => {
      const full = room / widthOf(bars)
      const spacing = wrap && full <= tight * LOOSEST ? full : tight
      return bars.map((bar, i) => ({
        bar,
        line,
        spacing,
        x: widthOf(bars.slice(0, i)) * spacing,
      }))
    })
    .filter((placed) => placed.x < room)
}

function widthOf(bars: readonly PhraseBar[]): number {
  return bars.reduce((sum, bar) => sum + bar.width, 0)
}
