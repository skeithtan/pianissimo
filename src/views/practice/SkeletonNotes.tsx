/** The phrase on the blank staves (U62), as one still drawing: the light over the staves is what moves. */
import styles from './scoreSkeleton.module.css'
import { EIGHTH_REST, HALF_NOTEHEAD, NOTEHEAD } from './skeletonGlyphs'
import { placePhrase, type PhraseBar, type PhraseGroup } from './skeletonPhrase'

const BEAM = 5
/** From a beam's outer edge to the second beam's. */
const SECOND_BEAM = 7.5
const OTTAVA_LINE = -52
/** As faint as the staves of the system they are on. */
const LINE_OPACITY = [1, 0.75, 0.5]

const round = (n: number): number => Math.round(n * 10) / 10

type Notes = readonly (readonly [beat: number, y: number])[]

const isSixteenth = (notes: Notes, i: number): boolean =>
  notes[i] !== undefined &&
  (notes[i][0] % 0.5 !== 0 || (notes[i + 1] !== undefined && notes[i + 1]![0] - notes[i][0] === 0.25))

/** Notes under one beam, from their bar's start and their staff's top line. */
function Group({
  bar,
  group,
  spacing,
  lower,
}: {
  bar: PhraseBar
  group: PhraseGroup
  spacing: number
  lower: boolean
}) {
  const [start, end, ...notes] = group
  const xOf = (beat: number): number => bar.stems[beat]! * spacing
  const first = xOf(notes[0]![0])
  const span = xOf(notes[notes.length - 1]![0]) - first || 1
  const edgeAt = (x: number): number => start + ((end - start) * (x - first)) / span
  const beam = (from: number, to: number, drop: number): string => {
    const a = round(edgeAt(from) - drop)
    const b = round(edgeAt(to) - drop)
    return `M${round(from - 0.7)} ${a}L${round(to + 0.7)} ${b}V${round(b - BEAM)}L${round(from - 0.7)} ${round(a - BEAM)}Z`
  }
  let beams = notes.length > 1 ? beam(first, first + span, 0) : ''
  let stems = ''
  let ledgers = ''
  notes.forEach(([beat, y], i) => {
    const x = round(xOf(beat))
    stems += `M${x} ${y}V${round(edgeAt(x) - 0.7)}`
    for (let line = -10; line >= y; line -= 10) ledgers += `M${round(x - 3.8)} ${line}h18`
    if (i === 0 || !isSixteenth(notes, i)) return
    if (isSixteenth(notes, i - 1)) beams += beam(xOf(notes[i - 1]![0]), x, SECOND_BEAM)
    else if (!isSixteenth(notes, i + 1)) beams += beam(x - 8.5, x, SECOND_BEAM)
  })
  return (
    <>
      {notes.map(([beat, y], i) => (
        <g key={beat} transform={`translate(${round(xOf(beat))} ${y})`}>
          <path d={notes.length === 1 ? HALF_NOTEHEAD : NOTEHEAD} />
          {notes[i + 1] && notes[i + 1]![0] - beat === 0.75 ? <circle cx="16.3" r="2" /> : null}
          {/* The left hand's on-beat notes are held over from the note just before. */}
          {lower && beat % 2 === 1 ? <Tie from={xOf(beat - 0.25) - xOf(beat) + 11.3} /> : null}
        </g>
      ))}
      <path d={beams} />
      <path class={styles.stem} d={stems} />
      <path class={styles.thin} d={ledgers} />
    </>
  )
}

function Tie({ from }: { from: number }) {
  const middle = round((from - 0.7) / 2)
  return from < -2 ? <path d={`M${round(from)} -7Q${middle} -15 -0.7 -7Q${middle} -19 ${round(from)} -7Z`} /> : null
}

function Ottava({ from, to }: { from: number; to: number }) {
  return (
    <>
      <text class={styles.ottava} x={round(from - 0.8)} y="-40">
        8
        <tspan x={round(from + 10.3)} y="-47.6">
          va
        </tspan>
      </text>
      <path class={styles.dashed} d={`M${round(to + 13)} ${OTTAVA_LINE + 5}V${OTTAVA_LINE}H${round(from + 26)}`} />
    </>
  )
}

export interface SkeletonNotesProps {
  /** Score pixels from the staves' start to the first bar, and from there to the edge. */
  start: number
  room: number
  wrap: boolean
  staves: number
  /** Score pixels from one staff to the next, and from one system to the next. */
  staffStep: number
  systemStep: number
}

export function SkeletonNotes({ start, room, wrap, staves, staffStep, systemStep }: SkeletonNotesProps) {
  const lastStaff = (staves - 1) * staffStep
  return (
    <svg class={styles.notes} viewBox="0 0 1 1">
      {placePhrase(room, wrap).map(({ bar, line, x, spacing }) => {
        const width = bar.width * spacing
        return (
          <g
            key={`${line}-${round(x)}`}
            transform={`translate(${round(start + x)} ${line * systemStep})`}
            opacity={LINE_OPACITY[line]}
          >
            {bar.upper.map((group, i) => (
              <Group key={i} bar={bar} group={group} spacing={spacing} lower={false} />
            ))}
            {bar.rest !== undefined ? (
              <path d={EIGHTH_REST} transform={`translate(${round(bar.stems[bar.rest]! * spacing)} 0)`} />
            ) : null}
            {bar.ottava ? (
              <Ottava from={bar.stems[bar.ottava[0]]! * spacing} to={bar.stems[bar.ottava[1]]! * spacing} />
            ) : null}
            {/* The accompaniment goes to the last staff: a four-hand score has it in the lower piano. */}
            {staves > 1 ? (
              <g transform={`translate(0 ${lastStaff})`}>
                {bar.lower.map((group, i) => (
                  <Group key={i} bar={bar} group={group} spacing={spacing} lower />
                ))}
              </g>
            ) : null}
            {/* A full line ends on the staves' own last line. */}
            {x + width < room - 2 ? <path class={styles.thin} d={`M${round(width)} 0V${lastStaff + 40}`} /> : null}
          </g>
        )
      })}
    </svg>
  )
}
