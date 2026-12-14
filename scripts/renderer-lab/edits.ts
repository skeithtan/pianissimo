import { buildScorePackage, inspectSource } from '../../src/core/import/pipeline'
import { DEFAULT_SETTINGS } from '../../src/core/model/settings'
import { labelText } from '../../src/core/naming'
import { OsmdRenderer } from '../../src/render/osmd/adapter'
import { StripView } from '../../src/render/strip/StripView'
import { generateLongScore } from '../../tests/fixtures/generate-long-score'

const measures = 24

// Each generated measure backs up to the start to write the left hand. Copy its first note's
// duration, staff and voice into an additional chord member. The marker permits an actual
// deletion pass, whose result must match the original source byte for byte.
function fixtures() {
  const original = generateLongScore(measures)
  let insertedNotes = 0
  const inserted = original.replace(/<\/backup>(<note>.*?<\/note>)/g, (match: string, note: string) => {
    const addition = note
      .replace('<note>', `<note id="renderer-lab-added-${++insertedNotes}"><chord/>`)
      .replace(/<step>[CA]<\/step>/, '<step>E</step>')
    return match + addition
  })
  const removed = inserted.replace(/<note id="renderer-lab-added-\d+">.*?<\/note>/g, '')
  if (insertedNotes !== measures || original !== removed) throw new Error('Invalid chord insertion/removal fixture')
  return { original, inserted, removed }
}

async function show(xml: string, host: HTMLElement) {
  const start = performance.now()
  const file = { name: 'edited-score.musicxml', bytes: new TextEncoder().encode(xml) }
  const { candidates } = await inspectSource(file)
  const candidate = candidates[0]
  if (!candidate) throw new Error('Generated edit fixture has no importable part')
  const { package: pkg } = await buildScorePackage(
    file,
    { candidate: candidate.id, partIds: candidate.suggestedParts },
    { now: () => 0 },
  )
  const imported = performance.now()
  const layout = await new OsmdRenderer().prepare(
    { ...pkg.model, renderXml: pkg.renderXml },
    { labels: { maxChars: 3 } },
  )
  const prepared = performance.now()
  const view = new StripView(host, layout)
  try {
    const notes = pkg.model.notes
    const opening = notes.filter((n) => n.occ === 0 && n.onsetInMeasure.n === 0)
    view.setLabels(new Map(notes.map((n) => [n.index, labelText(n, DEFAULT_SETTINGS.naming)])))
    view.setLabelOpacity(new Map(notes.map((n) => [n.index, 1])))
    view.setTargets(opening.map((n) => n.index))
    view.flushNow()
    // Include synchronous layout for the mounted noteheads in mountMs.
    const head = host.querySelector('[data-n].pn-target')
    const bounds = head?.getBoundingClientRect()
    const mounted = performance.now()
    const { report } = layout
    if (report.mapped !== notes.length || report.unmappedNotes.length || report.unmappedGraphics.length) {
      throw new Error(`Incomplete edited-score mapping: ${report.mapped}/${notes.length}`)
    }
    if (!bounds?.width || !bounds.height) throw new Error('No opening notehead was laid out')
    const targets = new Set(
      Array.from(host.querySelectorAll('.pn-target[data-n]')).flatMap((el) => el.getAttribute('data-n')!.split(' ')),
    )
    if (targets.size !== opening.length || opening.some((n) => !targets.has(String(n.index)))) {
      throw new Error('Opening chord highlights do not match the edited score')
    }
    const geometry = JSON.stringify(layout.notes.map((n) => n && [n.index, n.occ, n.head, n.x]))
    return {
      geometry,
      metrics: {
        notes: notes.length,
        mapped: report.mapped,
        openingChord: targets.size,
        mountedHeads: host.querySelectorAll('[data-n]').length,
        importMs: imported - start,
        prepareMs: prepared - imported,
        mountMs: mounted - prepared,
        totalMs: mounted - start,
      },
    }
  } finally {
    view.destroy()
  }
}

/** Reimport and re-engrave each version, bypassing the layout cache. */
export async function measureEdits() {
  const host = document.querySelector<HTMLElement>('#strip-host')!
  const source = fixtures()
  const original = await show(source.original, host)
  const inserted = await show(source.inserted, host)
  const removed = await show(source.removed, host)
  if (
    inserted.metrics.notes !== original.metrics.notes + measures ||
    inserted.metrics.openingChord !== original.metrics.openingChord + 1 ||
    removed.metrics.notes !== original.metrics.notes ||
    removed.metrics.openingChord !== original.metrics.openingChord ||
    removed.metrics.mountedHeads !== original.metrics.mountedHeads ||
    removed.geometry !== original.geometry
  ) {
    throw new Error('Edited or restored score does not match the expected notes and geometry')
  }
  return {
    measures,
    addedNotes: measures,
    original: original.metrics,
    inserted: inserted.metrics,
    removed: removed.metrics,
  }
}
