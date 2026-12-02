import { substituteScoreFonts } from './scoreFonts'
import type {
  GraphicalMeasure,
  GraphicalNote,
  GraphicalStaffEntry,
  Note,
  OpenSheetMusicDisplay,
  StaffLine,
} from 'opensheetmusicdisplay'
import type { OsmdInstance, OsmdModule } from './osmd-types'

interface FingerMark {
  readonly text: string
  readonly below: boolean
  readonly y?: number
  readonly dx: number
  readonly dy: number
  readonly slurTips: readonly number[]
  readonly bold: boolean
  readonly italic: boolean
  readonly family?: string
  readonly height?: number
}

function numberAttr(el: Element, name: string): number | undefined {
  const value = el.getAttribute(name)?.trim()
  if (!value) return undefined
  const n = Number(value)
  return Number.isFinite(n) ? n : undefined
}

/**
 * OSMD 2.2.1 reads each finger's placement, but its normal piano layout chooses one side
 * for the whole staff and discards the MusicXML coordinates. Keep explicitly placed marks
 * bound to the exact source note while OSMD builds its object model. The short-lived keys
 * only occur in the DOM passed to this engraving. The stored score and practice model keep
 * the original text, including substitutions and repeated digits in the same chord.
 */
export async function loadEngravingScore(instance: OsmdInstance, xml: string, mod: OsmdModule): Promise<void> {
  if (!xml.includes('font-family=') && !/<fingering\b[^>]*\b(?:placement|default-y)=/.test(xml)) {
    await instance.load(xml)
    return
  }
  const doc = new DOMParser().parseFromString(xml, 'application/xml')
  substituteScoreFonts(doc)
  const keyed = new Map<string, FingerMark>()
  const fingers = doc.querySelectorAll('note > notations > technical > fingering')
  const originalValues = new Set(Array.from(fingers, (finger) => finger.textContent?.trim()))
  let nextId = 0
  // A point is 25.4/72 mm. MusicXML's usual staff is 40 tenths high.
  const scale = doc.querySelector('defaults > scaling')
  const millimeters = Number(scale?.querySelector('millimeters')?.textContent)
  const tenths = Number(scale?.querySelector('tenths')?.textContent)
  const spacesPerPoint = ((25.4 / 72) * (millimeters > 0 && tenths > 0 ? tenths / millimeters : 40 / 7)) / 10
  for (const finger of fingers) {
    const note = finger.closest('note')!
    if (note.querySelector('grace, rest') || note.getAttribute('print-object') === 'no') continue
    const placement = finger.getAttribute('placement')
    const y = numberAttr(finger, 'default-y')
    if (placement !== 'above' && placement !== 'below' && y === undefined) continue
    const text = finger.textContent?.trim()
    if (!text) continue
    const size = numberAttr(finger, 'font-size')
    const family = finger.getAttribute('font-family')
    // Use a key that no unmodified fingering in this document can have.
    let key = 'pn-finger-' + nextId++
    while (originalValues.has(key)) key = 'pn-finger-' + nextId++
    keyed.set(key, {
      text,
      // Without a placement, the side of the staff's middle line the printed height is on.
      below: placement === 'below' || (placement !== 'above' && y !== undefined && y < -20),
      ...(y !== undefined ? { y } : {}),
      dx: numberAttr(finger, 'relative-x') ?? 0,
      dy: numberAttr(finger, 'relative-y') ?? 0,
      slurTips: Array.from(
        note.querySelectorAll('notations > slur[default-y]'),
        (slur) => -(numberAttr(slur, 'default-y')! + (numberAttr(slur, 'relative-y') ?? 0)) / 10,
      ).filter(Number.isFinite),
      bold: finger.getAttribute('font-weight') === 'bold',
      italic: finger.getAttribute('font-style') === 'italic',
      ...(family ? { family } : {}),
      ...(size !== undefined && size > 0 ? { height: size * spacesPerPoint } : {}),
    })
    finger.textContent = key
  }
  const osmd = instance as unknown as OpenSheetMusicDisplay
  await osmd.load(doc)
  if (!keyed.size) return

  const marks: { note: Note; mark: FingerMark; order: number }[] = []
  for (const measure of osmd.Sheet.SourceMeasures) {
    for (const column of measure.VerticalSourceStaffEntryContainers) {
      for (const entry of column.StaffEntries) {
        for (const voice of entry?.VoiceEntries ?? []) {
          const instructions = voice.TechnicalInstructions
          for (const instruction of [...instructions]) {
            const mark = keyed.get(instruction.value)
            if (!mark) continue
            instruction.value = mark.text
            // Leave this note's grace/tab path to OSMD.
            if (voice.IsGrace || entry.ParentStaff.isTab) continue
            marks.push({ note: instruction.sourceNote, mark, order: marks.length })
            instructions.splice(instructions.indexOf(instruction), 1)
          }
        }
      }
    }
  }

  // At this layout stage noteheads, beams and accents are placed. Slurs, expressions and
  // staff spacing subsequently read these same labels and the updated ink boundaries.
  const calculator = osmd.GraphicSheet.GetCalculator as unknown as {
    calculateFingerings(): void
    calculateSlurs(): void
  }
  const automatic = calculator.calculateFingerings.bind(calculator)
  const rules = osmd.EngravingRules
  const { Label, GraphicalLabel, TextAlignmentEnum, FontStyles } = mod
  const outsideSlurs: (() => void)[] = []
  const slurs = calculator.calculateSlurs.bind(calculator)
  calculator.calculateSlurs = () => {
    slurs()
    for (const add of outsideSlurs) add()
    outsideSlurs.length = 0
  }
  calculator.calculateFingerings = () => {
    outsideSlurs.length = 0
    automatic()
    const columns = new Map<GraphicalStaffEntry, Placed[][]>()
    for (const { note, mark, order } of marks) {
      const graphical = rules.GNote(note)
      if (!graphical || !note.PrintObject) continue
      const entry = graphical.parentVoiceEntry.parentStaffEntry
      if (entry.parentMeasure.NotesAreAbbreviated) continue
      let sides = columns.get(entry)
      if (!sides) columns.set(entry, (sides = [[], []]))
      sides[mark.below ? 1 : 0]!.push({ note, graphical, mark, order, pitch: note.Pitch?.getHalfTone() ?? 0 })
    }
    const obstacles = new LineObstacles()
    for (const [entry, sides] of columns) {
      for (const side of sides) {
        // From the notes outward: OSMD's chord order for marks without a printed height (the lowest
        // note's finger nearest the staff above it, the highest below it), then the printed heights.
        side.sort((a, b) => {
          if ((a.mark.y === undefined) !== (b.mark.y === undefined)) return a.mark.y === undefined ? -1 : 1
          const sign = a.mark.below ? -1 : 1
          if (a.mark.y !== undefined) return sign * (a.mark.y - b.mark.y!)
          return sign * (a.pitch - b.pitch || a.order - b.order)
        })
        const edges = entry.FingeringEntries.map((l) =>
          side[0]?.mark.below
            ? l.PositionAndShape.RelativePosition.y + l.PositionAndShape.BorderBottom
            : l.PositionAndShape.RelativePosition.y + l.PositionAndShape.BorderTop,
        )
        for (const placed of side) place(entry, placed, edges, obstacles)
      }
    }
  }

  function place(entry: GraphicalStaffEntry, placed: Placed, edges: number[], obstacles: LineObstacles): void {
    const { note, graphical, mark } = placed
    const voice = graphical.parentVoiceEntry
    const measure = entry.parentMeasure
    const line = measure.ParentStaffLine
    const skyline = line.SkyBottomLineCalculator
    const printed = mark.y !== undefined
    // OSMD's own alignments, so unprinted marks keep its spacing. A printed height is a baseline.
    const alignment = printed || mark.below ? TextAlignmentEnum.CenterTop : TextAlignmentEnum.CenterBottom
    const text = new Label(mark.text, alignment)
    if (mark.family) text.fontFamily = mark.family
    if (mark.bold) text.fontStyle = mark.italic ? FontStyles.BoldItalic : FontStyles.Bold
    else if (mark.italic) text.fontStyle = FontStyles.Italic
    const height = mark.height ?? rules.FingeringTextSize
    const label = new GraphicalLabel(text, height, alignment, rules, line.PositionAndShape)
    label.sourceNote = note
    label.setLabelPositionAndShapeBorders()
    const box = label.PositionAndShape
    // The center of the voice's column of noteheads, like OSMD's own fingerings.
    const entryX = measure.PositionAndShape.RelativePosition.x + entry.PositionAndShape.RelativePosition.x
    const x =
      entryX +
      voice.PositionAndShape.RelativePosition.x +
      (voice.noteHeadsCenterX ?? graphical.PositionAndShape.RelativePosition.x) +
      mark.dx / 10
    const left = x + box.BorderLeft
    const right = x + box.BorderRight
    let y: number
    let asPrinted = false
    if (printed) {
      // CenterTop is the top of the text em. OSMD draws its baseline one font height below it.
      // Keep the printed height unless this engraving put ink or another finger there.
      const wanted = -(mark.y! + mark.dy) / 10 - height
      y = clear(wanted, height, left, right, mark.below, obstacles.near(line, measure, left, right, mark.below))
      asPrinted = y === wanted
    } else {
      const marginLeft = x + box.BorderMarginLeft
      const marginRight = x + box.BorderMarginRight
      const edge = mark.below
        ? skyline.getBottomLineMaxInRange(marginLeft, marginRight)
        : skyline.getSkyLineMinInRange(marginLeft, marginRight)
      const shift = edges.includes(edge) ? rules.FingeringPaddingY : rules.FingeringOffsetY + (mark.below ? 0 : 0.1)
      y = mark.below ? edge + shift : edge - shift
      // Only an outward relative-y: an inward one would run into what OSMD placed.
      const nudge = -mark.dy / 10
      if (mark.below ? nudge > 0 : nudge < 0) y += nudge
    }
    box.RelativePosition.x = x
    box.RelativePosition.y = y
    box.calculateBoundingBox()
    const top = y + box.BorderTop
    const bottom = y + box.BorderBottom
    edges.push(mark.below ? bottom : top)
    obstacles.addLabel(line, { left, right, top, bottom })
    const add = () => {
      entry.FingeringEntries.push(label)
      // Only further out on the label's side: the lines keep the larger magnitude.
      if (mark.below && bottom > 0) skyline.updateBottomLineInRange(left, right, bottom)
      else if (!mark.below && top < 0) skyline.updateSkyLineInRange(left, right, top)
    }
    // A printed slur tip can sit between the note and its fingering. Let that curve attach to
    // its note before reserving this outside label for subsequent engraving. A finger this
    // engraving moved is not where the print had it, so the slur goes around it.
    if (rules.RenderSlurs && asPrinted && mark.slurTips.some((tip) => (mark.below ? tip < top : tip > bottom)))
      outsideSlurs.push(add)
    else add()
  }
}

interface Placed {
  readonly note: Note
  readonly graphical: GraphicalNote
  readonly mark: FingerMark
  readonly order: number
  readonly pitch: number
}

interface Box {
  readonly left: number
  readonly right: number
  readonly top: number
  readonly bottom: number
}

/** `gap` is the distance a finger keeps from the box on its outward side. */
interface Obstacle extends Box {
  readonly gap: number
}

/** A digit's em box has room above the digit, and its baseline is the box's bottom. */
const INK_GAP_BELOW = -0.1
const INK_GAP_ABOVE = 0.1
/** OSMD's FingeringPaddingY: stacked em boxes may overlap this much. */
const LABEL_GAP = -0.2
/** Staff lines are not ink a finger avoids: only what the sky or bottom line has beyond them. */
const STAFF_LINE = 0.15
/** Half a notehead and its stem, in staff spaces. */
const HEAD_HALF_WIDTH = 0.65

/** Moves a box of `height` at `top` outward until it is clear of every obstacle it overlaps. */
function clear(
  top: number,
  height: number,
  left: number,
  right: number,
  below: boolean,
  obstacles: Obstacle[],
): number {
  for (let pass = 0; pass < 64; pass++) {
    let moved = false
    for (const o of obstacles) {
      if (o.right <= left || o.left >= right) continue
      if (top + height <= o.top - o.gap || top >= o.bottom + o.gap) continue
      top = below ? o.bottom + o.gap : o.top - o.gap - height
      moved = true
    }
    if (!moved) break
  }
  return top
}

/**
 * The ink a printed finger must not cover, relative to its staff line: each voice's column of
 * noteheads from its farthest head to its stem tip or beam, what the sky or bottom line holds
 * beyond the staff (articulations, ledger lines, ties), and the fingers placed so far.
 */
class LineObstacles {
  private readonly heads = new Map<GraphicalMeasure, Box[]>()
  private readonly labels = new Map<StaffLine, Box[]>()
  private readonly index = new Map<StaffLine, Map<GraphicalMeasure, number>>()

  /** What overlaps `left`…`right`: a finger only moves vertically. */
  near(line: StaffLine, measure: GraphicalMeasure, left: number, right: number, below: boolean): Obstacle[] {
    let index = this.index.get(line)
    if (!index) this.index.set(line, (index = new Map(line.Measures.map((m, i) => [m, i]))))
    const at = index.get(measure) ?? -1
    const gap = below ? INK_GAP_BELOW : INK_GAP_ABOVE
    const out: Obstacle[] = []
    const overlaps = (b: Box) => b.right > left && b.left < right
    for (const m of [line.Measures[at - 1], measure, line.Measures[at + 1]])
      if (m) for (const b of this.columns(m)) if (overlaps(b)) out.push({ ...b, gap })
    for (const b of this.labelsOf(line)) if (overlaps(b)) out.push({ ...b, gap: LABEL_GAP })
    const skyline = line.SkyBottomLineCalculator
    if (below) {
      const edge = skyline.getBottomLineMaxInRange(left, right)
      if (edge > line.StaffHeight + STAFF_LINE) out.push({ left, right, top: line.StaffHeight, bottom: edge, gap })
    } else {
      const edge = skyline.getSkyLineMinInRange(left, right)
      if (edge < -STAFF_LINE) out.push({ left, right, top: edge, bottom: 0, gap })
    }
    return out
  }

  addLabel(line: StaffLine, box: Box): void {
    this.labelsOf(line).push(box)
  }

  private labelsOf(line: StaffLine): Box[] {
    let boxes = this.labels.get(line)
    if (!boxes) {
      boxes = []
      for (const measure of line.Measures)
        for (const entry of measure.staffEntries)
          for (const l of entry.FingeringEntries) {
            const b = l.PositionAndShape
            const x = b.RelativePosition.x
            const y = b.RelativePosition.y
            boxes.push({
              left: x + b.BorderLeft,
              right: x + b.BorderRight,
              top: y + b.BorderTop,
              bottom: y + b.BorderBottom,
            })
          }
      this.labels.set(line, boxes)
    }
    return boxes
  }

  private columns(measure: GraphicalMeasure): Box[] {
    let boxes = this.heads.get(measure)
    if (!boxes) {
      boxes = []
      const mx = measure.PositionAndShape.RelativePosition.x
      const my = measure.PositionAndShape.RelativePosition.y
      for (const entry of measure.staffEntries) {
        const ex = mx + entry.PositionAndShape.RelativePosition.x
        const ey = my + entry.PositionAndShape.RelativePosition.y
        for (const voice of entry.graphicalVoiceEntries) {
          const b = voice.PositionAndShape
          const vx = ex + b.RelativePosition.x
          const vy = ey + b.RelativePosition.y
          // The heads' own width, not the voice's box, which spans its accidentals and flag.
          const xs = voice.notes
            .filter((n) => !n.sourceNote.isRest())
            .map((n) => vx + n.PositionAndShape.RelativePosition.x)
          const left = xs.length ? Math.min(...xs) - HEAD_HALF_WIDTH : vx + b.BorderLeft
          const right = xs.length ? Math.max(...xs) + HEAD_HALF_WIDTH : vx + b.BorderRight
          const top = vy + b.BorderTop
          const bottom = vy + b.BorderBottom
          if ([left, right, top, bottom].every(Number.isFinite)) boxes.push({ left, right, top, bottom })
        }
      }
      this.heads.set(measure, boxes)
    }
    return boxes
  }
}
