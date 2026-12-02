/**
 * Renderer feasibility gates (spec "Import mapping", "Ottava scope and visibility", "All-note
 * labels", "Adjacent label layout", "Bounded notation", "Long piece"): every performed note maps
 * to a visible notehead, ottavas map to their brackets, all-note labels never overlap noteheads
 * or each other, and traversal keeps mounted notation bounded. Measurements are attached.
 */
import { expect, test } from '../browser-test'
import { REFERENCE_PIECE, referencePresent, openHarness, overlaps, type Box } from './render-helpers'

const FIXTURES = ['basic', 'ottava', 'voices', 'changes'] as const

async function prepare(page: import('@playwright/test').Page, name: string) {
  return page.evaluate(async (n) => {
    const s = await window.harness.prepare(n)
    const l = window.harness.layout()!
    return {
      summary: s,
      heads: l.notes.filter((g) => g !== null).map((g) => ({ ...g!.head, index: g!.index, label: g!.label })),
      labels: l.labels.map((x) => ({ ...x.box, id: x.id, notes: x.notes, placement: x.placement })),
      numbers: l.occurrences.map((o) => o.labelBox),
      segments: l.segments.map((s) => ({
        x0: s.x0,
        x1: s.x1,
        bytes: s.svg.length,
        unsafe: /<script|foreignObject|\son\w+=|javascript:/i.test(s.svg),
      })),
    }
  }, name)
}

function labelCollisions(
  labels: (Box & { id: number; notes: readonly number[] })[],
  heads: (Box & { index: number })[],
  numbers: Box[],
): string[] {
  const out: string[] = []
  const sorted = [...labels].sort((a, b) => a.x - b.x)
  for (let i = 0; i < sorted.length; i++) {
    const a = sorted[i]!
    for (let j = i + 1; j < sorted.length && sorted[j]!.x < a.x + a.w; j++) {
      if (overlaps(a, sorted[j]!)) out.push(`label ${a.id} × label ${sorted[j]!.id}`)
    }
  }
  const byX = [...heads].sort((a, b) => a.x - b.x)
  for (const l of labels) {
    for (const h of byX) {
      if (h.x > l.x + l.w) break
      if (overlaps(l, h)) out.push(`label ${l.id} × head ${h.index}`)
    }
    for (const n of numbers) if (overlaps(l, n)) out.push(`label ${l.id} × measure number`)
  }
  return out
}

test.describe('renderer layout gates', () => {
  test.beforeEach(async ({ page }) => {
    await openHarness(page)
  })

  for (const name of FIXTURES) {
    test(`fixture ${name}: complete mapping and collision-free labels`, async ({ page }) => {
      const r = await prepare(page, name)
      const rep = r.summary.report
      expect(rep.unmappedNotes).toEqual([])
      expect(rep.unmappedGraphics).toEqual([])
      expect(rep.mapped).toBe(rep.modelNotes)
      expect(rep.ottavasUnmapped).toEqual([])
      expect(r.labels).toHaveLength(r.heads.length - rep.sharedHeads)
      expect(labelCollisions(r.labels, r.heads, r.numbers)).toEqual([])
      expect(r.segments.some((s) => s.unsafe)).toBe(false)
      if (name === 'ottava') expect(r.summary.ottavas.map((o) => o?.text)).toEqual(['8va', '8vb', '15ma'])
      if (name === 'voices') expect(rep.sharedHeads).toBe(1)
      if (name === 'changes') expect(r.summary.contexts).toBeGreaterThanOrEqual(3)
    })
  }

  test('importer fixtures: every performed note maps to a visible notehead', async ({ page }) => {
    const names = await page.evaluate(() =>
      window.harness.importerFixtures.filter((n) => !/malformed|unrelated/.test(n)),
    )
    expect(names.length).toBeGreaterThan(15)
    for (const name of names) {
      const r = await prepare(page, name)
      const rep = r.summary.report
      expect(rep.unmappedNotes, name).toEqual([])
      expect(rep.unmappedGraphics, name).toEqual([])
      expect(rep.ottavasUnmapped, name).toEqual([])
      expect(labelCollisions(r.labels, r.heads, r.numbers), name).toEqual([])
    }
  })

  test('importer generateLongScore(500): complete mapping and bounded traversal', async ({ page }) => {
    const r = await prepare(page, 'generated-500')
    expect(r.summary.params.iterations).toBeLessThanOrEqual(2)
    expect(r.summary.stats.placements.callout).toBe(0)
    expect(labelCollisions(r.labels, r.heads, r.numbers)).toEqual([])
    expect(r.summary.report.unmappedNotes).toEqual([])
    expect(r.summary.report.unmappedGraphics).toEqual([])
    expect(r.summary.report.ottavasUnmapped).toEqual([])
    const traversal = await page.evaluate(() => {
      window.harness.mount({ width: 1180, height: 360 })
      window.harness.showAllLabels()
      return window.harness.traverse(1, 1)
    })
    // Viewport ± one viewport (old and new view while scrolling) over measure-sized segments.
    expect(traversal.maxMountedSegments).toBeLessThanOrEqual(14)
    expect(traversal.maxMountedNodes).toBeLessThan(8000)
  })

  test('reference piece: 0 unmapped notes, 8va mapped, labels beside every note', async ({ page }, info) => {
    test.skip(!referencePresent, 'private reference-piece fixture absent')
    const r = await prepare(page, REFERENCE_PIECE)
    const rep = r.summary.report
    expect(r.summary.notes).toBeGreaterThan(1300)
    expect(rep.unmappedNotes).toEqual([])
    expect(rep.unmappedGraphics).toEqual([])
    expect(rep.ottavasMapped).toBe(2)
    expect(r.summary.ottavas[0]).toMatchObject({ staff: 0, text: '8va', engraved: true })
    expect(labelCollisions(r.labels, r.heads, r.numbers)).toEqual([])
    expect(r.summary.stats.placements.callout).toBeLessThanOrEqual(Math.ceil(r.labels.length * 0.005))
    await info.attach('reference-prepare.json', {
      body: JSON.stringify(r.summary.stats, null, 2),
      contentType: 'application/json',
    })
  })

  test('500 measures: complete mapping, single staffline, bounded traversal with all labels', async ({
    page,
  }, info) => {
    const r = await prepare(page, 'long-500')
    const rep = r.summary.report
    expect(r.summary.params.iterations).toBeLessThanOrEqual(3)
    expect(rep.unmappedNotes).toEqual([])
    expect(rep.unmappedGraphics).toEqual([])
    expect(rep.ottavasUnmapped).toEqual([])
    expect(r.summary.height).toBeLessThan(400)
    expect(labelCollisions(r.labels, r.heads, r.numbers)).toEqual([])

    const traversal = await page.evaluate(() => {
      window.harness.mount({ width: 1180, height: 360 })
      window.harness.showAllLabels()
      return window.harness.traverse(2, 1)
    })
    // Viewport ± one viewport (old and new view while scrolling) over measure-sized segments.
    expect(traversal.maxMountedSegments).toBeLessThanOrEqual(14)
    expect(traversal.maxCachedSegments).toBeLessThanOrEqual(12)
    expect(traversal.maxLabelNodes).toBeLessThan(600)
    expect(traversal.maxMountedNodes).toBeLessThan(8000)
    expect(traversal.final.mountedNodes).toBeLessThan(8000)
    await info.attach('long-500.json', {
      body: JSON.stringify({ prepare: r.summary.stats, traversal }, null, 2),
      contentType: 'application/json',
    })
  })
})

test('printed tuplet numbers and glissando lines survive engraving', async ({ page }) => {
  await openHarness(page)
  const marks = await page.evaluate(async () => {
    function triplet(element: 'glissando' | 'slide', lineType: string, showNumber = 'actual'): string {
      const style = lineType ? ` line-type="${lineType}"` : ''
      const notations = [
        `<tuplet type="start" bracket="no" show-number="${showNumber}"/><${element} type="start"${style}/>`,
        `<${element} type="stop"/>`,
        '<tuplet type="stop"/>',
      ]
      return ['C', 'G', 'E']
        .map(
          (step, i) => `<note><pitch><step>${step}</step><octave>4</octave></pitch><duration>1</duration>
            <voice>1</voice><type>eighth</type><time-modification><actual-notes>3</actual-notes>
            <normal-notes>2</normal-notes></time-modification><beam number="1">${['begin', 'continue', 'end'][i]}</beam>
            <notations>${notations[i]}</notations></note>`,
        )
        .join('')
    }
    const xml = `<score-partwise version="4.0"><part-list><score-part id="P1"><part-name>Piano</part-name></score-part></part-list>
      <part id="P1"><measure number="1"><attributes><divisions>3</divisions><time><beats>4</beats><beat-type>4</beat-type></time>
      <clef><sign>G</sign><line>2</line></clef></attributes>${triplet('glissando', 'wavy')}${triplet('glissando', 'solid')}
      ${triplet('glissando', '')}${triplet('slide', '', 'none')}</measure></part></score-partwise>`
    await window.harness.prepareXml('engraved tuplets and glissandos', xml, 3, { room: 'hints' })
    const segment = window.harness.layout()!.segments[0]!
    const svg = new DOMParser().parseFromString(segment.svg, 'image/svg+xml')
    return {
      // On this single staff the ungrouped measure paths are staff lines and numeral glyphs.
      digits: svg.querySelectorAll('.vf-measure > path[d*="C"]').length,
      wavy: Array.from(svg.querySelectorAll('.vf-glissando path'), (path) => path.getAttribute('d')?.includes('Q')),
    }
  })
  expect(marks.digits).toBe(3)
  expect(marks.wavy).toEqual([true, false, true, false])
})

test('fingerings keep their printed heights and sides, clear of notes and each other', async ({ page }) => {
  await openHarness(page)
  const result = await page.evaluate(async () => {
    const note = (step: string, marks: string, chord = '', type = 'quarter') =>
      `<note>${chord}<pitch><step>${step}</step><octave>4</octave></pitch><duration>${type === 'half' ? 2 : 1}</duration><voice>1</voice><type>${type}</type><notations><technical>${marks}</technical></notations></note>`
    const xml = `<score-partwise version="4.0"><part-list><score-part id="P1"><part-name>Piano</part-name></score-part></part-list><part id="P1"><measure number="1"><attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time><clef><sign>G</sign><line>2</line></clef></attributes>
      <direction><direction-type><words font-family="TimesNewRomanPSMT">dolce</words></direction-type></direction>
      ${note('C', '<fingering placement="below" default-y="-68" relative-y="-3" font-family="Times New Roman">1</fingering>')}
      ${note('G', '<fingering placement="above" default-y="16">5</fingering>', '<chord/>')}
      ${note('D', '<fingering placement="below">2</fingering>')}
      ${note('E', '<fingering>3</fingering>')}
      ${note('F', '<fingering placement="below" default-y="-50">2</fingering>')}
      </measure><measure number="2">
      ${note('C', '<fingering placement="below">1</fingering>', '', 'half')}
      ${note('E', '<fingering placement="below">3</fingering>', '<chord/>', 'half')}
      ${note('G', '<fingering placement="below">5</fingering>', '<chord/>', 'half')}
      ${note('A', '<fingering placement="above" default-y="30">1</fingering><fingering placement="above" default-y="33">2</fingering>', '', 'half')}
      </measure></part></score-partwise>`
    const summary = await window.harness.prepareXml('printed fingerings', xml, 3, { room: 'hints' })
    const layout = window.harness.layout()!
    const staffTop = layout.staves[0]!.top
    const words = layout.segments.flatMap((segment) => [
      ...new DOMParser().parseFromString(segment.svg, 'image/svg+xml').querySelectorAll('text'),
    ])
    const marks = new Map<string, { value: string; x: number; y: number }>()
    for (const text of words) {
      const value = text.textContent ?? ''
      if (!/^[1-5]$/.test(value)) continue
      const x = Number(text.getAttribute('x'))
      const y = Number(text.getAttribute('y')) - staffTop
      marks.set(`${value} ${x} ${y}`, { value, x, y })
    }
    // One column per note (or chord), left to right.
    const columns: { value: string; x: number; y: number }[][] = []
    for (const mark of [...marks.values()].sort((a, b) => a.x - b.x)) {
      const last = columns.at(-1)
      if (last && mark.x - last[0]!.x < 2) last.push(mark)
      else columns.push([mark])
    }
    return {
      columns: columns.map((column) => Object.fromEntries(column.map((mark) => [mark.value, mark.y]))),
      mapped: summary.report.mapped,
      fonts: words.map((el) => el.getAttribute('font-family')),
      expression: words.find((el) => el.textContent === 'dolce')?.getAttribute('font-family'),
    }
  })
  expect(result.mapped).toBe(9)
  expect(result.expression).toContain('Palatino')
  expect(result.fonts.every((font) => !/times/i.test(font ?? ''))).toBe(true)
  const [chord, below, auto, onHead, stack, close] = result.columns
  expect(result.columns.map((column) => Object.keys(column).sort().join(''))).toEqual([
    '15',
    '2',
    '3',
    '2',
    '135',
    '12',
  ])
  // Printed heights where they are clear; the printed side otherwise.
  expect(chord!['1']).toBeCloseTo(71, 1)
  expect(chord!['5']).toBeCloseTo(-16, 1)
  expect(below!['2']).toBeGreaterThan(40)
  expect(auto!['3']).toBeLessThan(0)
  // Printed on the notehead: moved below it.
  expect(onHead!['2']).toBeGreaterThan(52)
  // A chord's fingers stack like its notes: the highest note's finger nearest the staff below.
  expect(stack!['5']).toBeGreaterThan(40)
  expect(stack!['3']).toBeGreaterThan(stack!['5']! + 10)
  expect(stack!['1']).toBeGreaterThan(stack!['3']! + 10)
  // Printed 0.3 staff spaces apart: the second is moved above the first instead of overprinting it.
  expect(close!['1']).toBeCloseTo(-30, 1)
  expect(close!['2']).toBeLessThan(close!['1']! - 10)
})
