/** An engraving of just one piano. The full performance, note IDs and score version
 * stay intact so changing the view cannot change scoring, transport or history. */
import { pianoForStaff } from '../core/model/score'
import type { RenderInput } from './types'

/** In a single four-staff part a hidden attack still advances the MusicXML cursor.
 * Keep backups and forwards in place, including when the voices interleave. */
function keepGrandStaff(part: Element, piano: 1 | 2) {
  const offset = piano === 1 ? 0 : 2
  for (const element of part.querySelectorAll('attributes > *')) {
    if (element.localName === 'staves') {
      element.textContent = '2'
      continue
    }
    const number = element.getAttribute('number') ?? (element.localName === 'clef' ? '1' : null)
    if (!number) continue
    const staff = Number(number) - offset
    if (staff < 1 || staff > 2) element.remove()
    else element.setAttribute('number', String(staff))
  }
  for (const item of part.querySelectorAll('note, direction, forward, harmony')) {
    const number = item.querySelector('staff')
    const staff = Number(number?.textContent ?? 1) - offset
    if (staff === 1 || staff === 2) {
      if (number) number.textContent = String(staff)
    } else if (item.localName === 'forward') {
      number?.remove()
      item.querySelector('voice')?.remove()
    } else if (item.localName === 'note' && !item.querySelector('chord, grace') && item.querySelector('duration')) {
      const advance = part.ownerDocument.createElement('forward')
      advance.append(item.querySelector('duration')!)
      item.replaceWith(advance)
    } else item.remove()
  }
}

/** Runs once on a layout cache miss, on Pianissimo's unfolded, normalized score. */
export function pianoView(input: RenderInput, piano: 1 | 2): RenderInput {
  const doc = new DOMParser().parseFromString(input.renderXml, 'application/xml')
  const parts = Array.from(doc.getElementsByTagName('part'))
  if (parts.length === 1) keepGrandStaff(parts[0]!, piano)
  else {
    let first = 0
    const kept = new Set<string>()
    for (const part of parts) {
      if (pianoForStaff(first) === piano) kept.add(part.id)
      else part.remove()
      first += Number(part.querySelector('attributes > staves')?.textContent ?? 1)
    }
    for (const entry of doc.querySelectorAll('part-list > score-part,part-list > part-group')) {
      if (entry.localName === 'part-group' || !kept.has(entry.id)) entry.remove()
    }
  }
  const visible = (item: { staff: number }) => pianoForStaff(item.staff) === piano
  const local = <T extends { staff: number }>(item: T) => ({ ...item, staff: item.staff % 2 })
  return {
    ...input,
    renderXml: new XMLSerializer().serializeToString(doc),
    staves: input.staves.slice(0, 2),
    clefs: input.clefs.filter(visible).map(local),
    ottavas: input.ottavas.filter(visible).map(local),
  }
}
