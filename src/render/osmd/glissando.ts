import type { Glissando, Note, OpenSheetMusicDisplay, SlurReader } from 'opensheetmusicdisplay'
import type { OsmdInstance } from './osmd-types'

const wavy = new WeakSet<Glissando>()

/**
 * OSMD 2.2.1 pairs glissando and slide endpoints correctly, but drops their line type. Capture
 * it while the XML and the corresponding notes are together. Keep the style on the span, so
 * chords, overlapping numbers and system breaks use the engraver's own pair of notes.
 */
export function retainGlissandoStyles(Reader: typeof SlurReader): void {
  const starts = new WeakMap<Note, Map<number, string | undefined>>()
  const read = Reader.prototype.addSlur
  Reader.prototype.addSlur = function (nodes, note) {
    // OSMD passes slurs, slides and glissandos in separate calls. Preserve its handling of a
    // group of slurs, which includes stop-before-start and cross-staff cases.
    if (nodes[0]?.name !== 'glissando' && nodes[0]?.name !== 'slide') return read.call(this, nodes, note)
    // A note may end one line and start another with the same number. OSMD processes stops first.
    const ordered =
      nodes.length === 1
        ? nodes
        : [...nodes].sort(
            (a, b) => Number(b.attribute('type')?.value === 'stop') - Number(a.attribute('type')?.value === 'stop'),
          )
    for (const node of ordered) {
      const type = node.attribute('type')?.value
      const number = Number(node.attribute('number')?.value ?? 1)
      const style = node.attribute('line-type')?.value
      const previous = note.NoteGlissando
      read.call(this, [node], note)
      if (type === 'start') {
        let numbers = starts.get(note)
        if (!numbers) starts.set(note, (numbers = new Map()))
        numbers.set(number, style)
      } else if (type === 'stop') {
        const span = note.NoteGlissando
        if (!span || span === previous || span.EndNote !== note) continue
        const numbers = starts.get(span.StartNote)
        if (!numbers?.has(number)) continue
        const lineType = numbers.get(number) ?? style ?? (node.name === 'glissando' ? 'wavy' : 'solid')
        if (lineType === 'wavy') wavy.add(span)
        numbers.delete(number)
      }
    }
  }
}

/** Replace just the straight stroke, after engraving and before measuring or partitioning its ink. */
export function drawWavyGlissandos(instance: OsmdInstance): void {
  const osmd = instance as unknown as OpenSheetMusicDisplay
  for (const page of osmd.GraphicSheet.MusicPages) {
    for (const system of page.MusicSystems) {
      for (const staff of system.StaffLines) {
        for (const segment of staff.GraphicalGlissandi) {
          if (!wavy.has(segment.Glissando)) continue
          // Each side of a system break has its own graphical line and SVG group.
          const group = segment.Line?.SVGElement
          const path = group instanceof Element ? group.querySelector('path') : null
          if (!path) continue
          drawWave(path)
        }
      }
    }
  }
}

function drawWave(path: SVGPathElement): void {
  const length = path.getTotalLength()
  if (length < 1) return
  const start = path.getPointAtLength(0)
  const end = path.getPointAtLength(length)
  const dx = end.x - start.x
  const dy = end.y - start.y
  // One wave per 8 px, a little under a staff space. Equal half waves meet smoothly and
  // end exactly at the note clearances that OSMD chose, even for a steep descent.
  const halves = 2 * Math.max(1, Math.round(length / 8))
  const offset = Math.min(3.4, length / halves)
  const nx = (-dy / length) * offset
  const ny = (dx / length) * offset
  let d = `M${start.x} ${start.y}`
  for (let i = 0; i < halves; i++) {
    const middle = (i + 0.5) / halves
    const stop = (i + 1) / halves
    const side = i % 2 === 0 ? 1 : -1
    d += ` Q${start.x + dx * middle + side * nx} ${start.y + dy * middle + side * ny} ${start.x + dx * stop} ${start.y + dy * stop}`
  }
  path.setAttribute('d', d)
  // A thin wave looks fainter than a straight line, so thicken the engraver's own stroke.
  const width = Number(path.getAttribute('stroke-width')) || 1
  path.setAttribute('stroke-width', String(width * 1.65))
}
