import { duetXml } from '../../../tests/fixtures/generate-duet'
import { describe, expect, it } from 'vitest'
import {
  fixtureExists,
  importBytes,
  importFixture,
  inspectFixture,
  SCORES,
  utf8,
} from '../../../tests/unit/import/fixtures'
import { secondsAt } from '../music/tempo'
import { buildTimeline, defaultTransport } from '../engine'
import { buildPerformance } from '../playback/performance'
import { measureContextKey } from '../model/practice'
import { parseMeasureContextKey } from '../history/contextKey'
import type { ScoreModel } from '../model/score'

const both = { hands: 'both', multiplier: 1, range: null } as const
const onsets = (model: ScoreModel, hands: 'both' | 'right' | 'none') =>
  buildPerformance(model, { hands, sendPedals: true })
    .filter((e) => e.kind === 'on')
    .map((e) => e.note)
    .sort((a, b) => a - b)

describe('one learner in a duet', async () => {
  const {
    package: { model },
  } = await importFixture('duet.musicxml')
  const lower = { ...model, duet: { piano: 2, partner: true } } as const
  const muted = { ...model, duet: { piano: 1, partner: false } } as const
  it.each([[4], [2, 2], [1, 1, 1, 1], [1, 1, 2], [2, 1, 1]].map((layout) => ({ layout })))(
    'accepts staff layout $layout with independent hands even for repeated voice numbers',
    async ({ layout }) => {
      const {
        package: { model },
      } = await importBytes('duo.xml', utf8(duetXml(layout)))
      expect(model.duet).toEqual({ piano: 1, partner: true })
      expect(model.notes.map((n) => [n.staff, n.hand]).sort()).toEqual([
        [0, 'R'],
        [1, 'L'],
        [2, 'R'],
        [3, 'L'],
      ])
      expect(onsets(model, 'both')).toEqual([64, 65])
    },
  )
  it('separates staff dynamics and implicit lower voices in a four-staff part', async () => {
    const directions = [1, 3]
      .map(
        (staff) =>
          `<direction><direction-type><dynamics><${staff === 1 ? 'p' : 'f'}/></dynamics></direction-type><staff>${staff}</staff><sound dynamics="${staff === 1 ? 50 : 100}"/></direction>`,
      )
      .join('')
    const xml = duetXml([4])
      .replace('</attributes>', '</attributes>' + directions)
      .replace('<voice>1</voice>', '<voice>9</voice>')
      .replace('<voice>1</voice>', '')
    const result = await importBytes('duo.musicxml', utf8(xml))
    const { notes, dynamics } = result.package.model
    expect(notes.map((n) => n.velocity)).toEqual([45, 45, 90, 90])
    expect(notes[0]!.voice).not.toEqual(notes[2]!.voice)
    expect(dynamics.map((d) => d.staff)).toEqual([0, 2])
  })
  it('keeps solos unchanged, including a single grand staff extracted from an ensemble', async () => {
    expect((await inspectFixture('duet.musicxml')).candidates[0]?.suggestedParts).toEqual(['A', 'B'])
    const solo = await importFixture('duet.musicxml', { partIds: ['B'] })
    expect(solo.package.model.duet).toBeUndefined()
    expect(onsets(solo.package.model, 'both')).toEqual([])
    expect((await importBytes('solo.xml', utf8(duetXml([1, 1])))).package.model.duet).toBeUndefined()
  })
  it('defaults the engine to gated accompaniment only when another part plays', () => {
    expect(defaultTransport(buildTimeline(model, both))).toBe('accompaniment')
    expect(defaultTransport(buildTimeline(muted, both))).toBe('free')
    expect(defaultTransport(buildTimeline(muted, { ...both, hands: 'left' }))).toBe('accompaniment')
  })
  it('uses the chosen keyboard for targets, suppresses learner unisons, and keeps each hand independent', () => {
    const a = buildTimeline(model, both)
    const b = buildTimeline(lower, both)
    expect(a.groups.map((g) => [...g.pitches].sort())).toEqual([[60, 76], [79]])
    expect(b.groups.map((g) => [...g.pitches].sort())).toEqual([[36, 60], [59], [57], [43, 55]])
    expect(onsets(model, 'both')).toEqual([36, 43, 55, 57, 59])
    expect(onsets(lower, 'both')).toEqual([76, 79])
    expect(buildPerformance(lower, { hands: 'both', sendPedals: true }).some((e) => e.kind === 'cc')).toBe(false)
    expect(onsets(lower, 'right')).toEqual([36, 43, 76, 79])
    expect(buildTimeline(model, { ...both, range: { fromOcc: 1, toOcc: 1 } }).scoredAllowed).toBe(false)
    expect(buildTimeline(lower, { ...both, range: { fromOcc: 1, toOcc: 1 } }).scoredAllowed).toBe(true)
  })
  it('mutes only the partner including its pedal, leaving Listen and one-hand accompaniment usable', () => {
    expect(onsets(model, 'none')).toEqual([36, 43, 55, 57, 59, 60, 76, 79])
    expect(onsets(muted, 'none')).toEqual([60, 76, 79])
    expect(onsets(muted, 'right')).toEqual([60])
    expect(buildPerformance(muted, { hands: 'both', sendPedals: true })).toEqual([])
    expect(buildPerformance(muted, { hands: 'none', sendPedals: true }).some((e) => e.kind === 'cc')).toBe(false)
    expect(buildPerformance(model, { hands: 'none', sendPedals: true }).some((e) => e.kind === 'cc')).toBe(true)
    expect(buildTimeline(muted, both).automatic).toEqual([])
  })
  it('keeps the piano and accompaniment in separate comparison and suggestion histories', () => {
    const keys = [model, lower, muted].map((m) => {
      const context = { ...buildTimeline(m, both).context, transport: 'accompaniment' as const }
      const key = measureContextKey(context)
      expect(parseMeasureContextKey(key)?.duet).toEqual(m.duet)
      return key
    })
    expect(new Set(keys).size).toBe(3)
  })
})

const reference = '../private/reference-duet.musicxml'
describe.skipIf(!fixtureExists(SCORES + '/' + reference))('private reference duet', () => {
  it('unfolds both parts and plays the repeats, pause and ending in three minutes', async () => {
    const {
      package: { model },
    } = await importFixture(reference)
    const { tempo, totalDuration, sourceNotes, notes, occurrences, ottavas, arpeggios, diagnostics, unsupported } =
      model
    expect(model.sourceMeasures).toHaveLength(89)
    expect(sourceNotes).toHaveLength(2302)
    expect(notes).toHaveLength(2344)
    expect(occurrences).toHaveLength(92)
    expect(ottavas).toHaveLength(6)
    expect(arpeggios).toHaveLength(2)
    expect(unsupported).toEqual([])
    expect(notes.filter((n) => n.tieContinuation)).toHaveLength(62)
    expect(diagnostics.every((d) => d.severity === 'info')).toBe(true)
    expect(secondsAt(tempo, totalDuration)).toBeCloseTo(180, 3)
    expect(notes.at(-1)!.velocity).toBeLessThan(notes[0]!.velocity)
    for (const piano of [1, 2] as const) {
      const t = buildTimeline({ ...model, duet: { piano, partner: true } }, both)
      expect(t.groups).toHaveLength(piano === 1 ? 854 : 688)
      expect(t.scoredAllowed).toBe(true)
    }
  })
})

const source = '../private/reference-duet-source.mxl'
it.skipIf(!fixtureExists(SCORES + '/' + source))(
  'retains the printed grace in the compressed source edition',
  async () => {
    const {
      package: { model },
    } = await importFixture(source)
    expect(model.sourceNotes.filter((note) => note.grace)).toHaveLength(1)
    expect(model.notes).toHaveLength(2344)
    expect(model.ornaments?.map((o) => o.kind)).toEqual(['grace'])
    expect(model.unsupported).toEqual([])
  },
)
